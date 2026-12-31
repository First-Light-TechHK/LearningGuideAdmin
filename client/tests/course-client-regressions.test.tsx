import { acceptStudy } from './support/study-fixture'
import './support/dom'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, test } from 'node:test'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { EmployeeContext } from '../src/backoffice/employeeSession'
import { CourseEditorPage } from '../src/backoffice/pages/CourseEditorPage'
import { employee, installFakeServer, deferred } from './support/helpdesk-fake'

const fixture = () => JSON.parse(readFileSync(new URL('./fixtures/course-completeness-low3.detail.json', import.meta.url), 'utf8'))
let server
let scrolled
beforeEach(() => {
  window.sessionStorage.clear()
  scrolled = []
  window.HTMLElement.prototype.scrollIntoView = function() { scrolled.push(this) }
})
afterEach(() => { cleanup(); server?.restore() })
function renderEditor(course, trial = {}) {
  server = installFakeServer()
  const base = '/api/backoffice/courses/' + course.id
  server.on('GET', base, { data: course })
  server.on('GET', base + '/trial', { data: { enabled: false, learningMode: course.learningMode, defaultContentLanguage: course.defaultContentLanguage, learningLanguages: course.learningLanguages, rows: [], ...trial } })
  server.on('GET', base + '/versions', { data: [] })
  server.on('GET', base + '/history', { data: { items: [], total: 0, page: 1, pages: 1 } })
  server.on('GET', '/api/backoffice/courses/categories', { data: [] })
  render(<MemoryRouter initialEntries={['/en-GB/course/' + course.id]}>
    <EmployeeContext.Provider value={employee('ADMIN')}><Routes>
      <Route path="/:locale/course/:courseId" element={<CourseEditorPage />} />
    </Routes></EmployeeContext.Provider>
  </MemoryRouter>)
  return base
}
function text() { return screen.getByTestId('text-editor') }
function input(html) { text().innerHTML = html; fireEvent.input(text()) }
function textLoc(lesson, language) { return lesson.localizations.find(row => row.language === language) }
function reviewFixture() {
  const course = fixture()
  const lesson1 = course.lessons[0]
  course.defaultContentLanguage = 'en-GB'
  course.learningMode = 'TEXT_ONLY'
  const lesson2 = structuredClone(lesson1)
  lesson2.id = 'probe-review-lesson-2'
  lesson2.code = 'L002'
  lesson2.sortOrder = 2
  course.lessons = [lesson1, lesson2]
  return course
}
async function openContent() {
  fireEvent.click(await screen.findByTestId('course-tab-content'))
  await screen.findByTestId('text-editor')
}
function allowSave(course, base, pendingText) {
  const lesson = course.lessons[0]
  const path = base + '/lessons/' + lesson.id + '/study'
  server.on('PUT', path, async call => {
    const reply = acceptStudy(course,call,call.body.patch.textHtml !== undefined ?
      {textHtml:'<h1 data-lp="T1">SAVED_STAMP_EN</h1><p>sent before edits</p>'} : {})
    if (pendingText) await pendingText.promise
    return reply
  })
  return path
}
for (const scenario of ['language-switch', 'lesson-switch', 'new-input', 'language-switch-no-edit']) {
  test('save race ' + scenario, async () => {
    const course = fixture()
    const lesson1 = course.lessons[0]
    course.defaultContentLanguage = 'en-GB'
    course.learningMode = 'TEXT_ONLY'
    textLoc(lesson1, 'en-GB').textHtml = '<h1>BASE_EN</h1>'
    textLoc(lesson1, 'zh-CN').textHtml = '<h1>BASE_ZH</h1>'
    const lesson2 = structuredClone(lesson1)
    lesson2.id = 'probe-lesson-2'
    lesson2.code = 'L002'
    lesson2.sortOrder = 2
    textLoc(lesson2, 'en-GB').textHtml = '<h1>BASE_LESSON_2</h1>'
    course.lessons = [lesson1, lesson2]
    const base = renderEditor(course)
    const pendingText = deferred()
    const holdRefresh = deferred()
    const path = allowSave(course, base, pendingText)
    await openContent()
    server.on('GET', base, () => holdRefresh.promise)
    input('<h1>SENT_EN</h1>')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => assert.ok(server.callsTo('PUT', path).some(c => c.body.patch.textHtml?.includes('SENT_EN'))))
    if (scenario.startsWith('language-switch')) fireEvent.change(screen.getByRole('combobox', { name: 'Content language' }), { target: { value: 'zh-CN' } })
    if (scenario === 'lesson-switch') fireEvent.click(screen.getByRole('button', { name: /^2\. / }))
    if (scenario !== 'language-switch-no-edit') input('<h1>NEW_USER_INPUT</h1>')
    else await waitFor(() => assert.match(text().innerHTML, /BASE_ZH/))
    const before = text().innerHTML
    await act(async () => { pendingText.resolve({ data: course }) })
    const beforeRefresh = text().innerHTML
    await act(async () => { holdRefresh.resolve({ data: course }) })
    const after = text().innerHTML
    const saveStatus = screen.queryByTestId('content-save-status')?.textContent
    if (scenario === 'language-switch-no-edit') {
      assert.match(before, /BASE_ZH/)
      assert.match(beforeRefresh, /BASE_ZH/)
    } else {
      assert.match(before, /NEW_USER_INPUT/)
      assert.match(beforeRefresh, /NEW_USER_INPUT/)
    }
    if (scenario === 'language-switch-no-edit') assert.match(after, /BASE_ZH/)
    else assert.match(after, /NEW_USER_INPUT/)
    assert.doesNotMatch(after, /SAVED_STAMP_EN/)
    if (scenario === 'language-switch-no-edit') assert.equal(saveStatus, undefined)
    else assert.match(saveStatus, /Unsaved changes/)
  })
}
test('save refresh null reports successful completeness while old missing issue remains', async () => {
  const course = fixture()
  course.learningMode = 'TEXT_ONLY'
  course.completeness.issues = [{ code: 'TEXT_REQUIRED', step: 'COURSE_CONTENT', part: 'STUDY', lessonId: course.lessons[0].id, language: 'zh-CN', field: 'text', message: 'Text is required' }]
  const base = renderEditor(course)
  allowSave(course, base)
  await openContent()
  server.on('GET', base, { status: 503, error: 'SERVICE_UNAVAILABLE' })
  fireEvent.change(screen.getByTestId('lesson-title-en'),{target:{value:'Edited'}})
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => assert.equal(screen.getByTestId('content-save-status').dataset.state, 'saved'))
  const actual = {
    inline: screen.getByTestId('content-save-status').textContent,
    pageFailure: screen.queryByTestId('course-failure')?.textContent ?? null,
    toast: (await screen.findByTestId('course-toast')).textContent,
    missingCount: screen.getByTestId('course-tab-content').dataset.missingCount,
  }
  assert.match(actual.inline, /^Saved \d\d:\d\d/)
  assert.doesNotMatch(actual.inline, /need attention/)
  assert.notEqual(actual.pageFailure, null)
  assert.match(actual.toast, /Could not load course/)
  assert.equal(actual.missingCount, '1')
})
async function navigateIssue() {
  fireEvent.click(await screen.findByTestId('course-tab-versions'))
  fireEvent.click(await screen.findByTestId('publish-open'))
  fireEvent.click(screen.getAllByTestId('publish-issue-detail')[0])
  await act(async () => { await new Promise(r => setTimeout(r, 80)) })
}
test('unscoped default-language trial cutoff issue opens previously chosen language', async () => {
  const course = fixture()
  const lesson = course.lessons[0]
  course.defaultContentLanguage = 'en-GB'
  course.learningMode = 'VIDEO_ONLY'
  course.completeness.issues = [{ code: 'TRIAL_VIDEO_CUTOFF', step: 'TRIAL', lessonId: lesson.id, lessonCode: lesson.code, lessonPosition: 1, field: 'trial.cutoff.video', message: 'Video trial cut-off is required.' }]
  renderEditor(course, { enabled: true, rows: [{
    lessonId: lesson.id, code: lesson.code, index: 1, title: 'Trial', inTrial: true, status: 'READY', videoCutoffSeconds: null,
    videoCutoffByLanguage: { 'en-GB': null, 'zh-CN': 60 }, localizations: [
      { language: 'en-GB', title: 'EN', videoDurationSeconds: 120 },
      { language: 'zh-CN', title: 'ZH', videoDurationSeconds: 300 },
    ], learningPoints: [],
  }] })
  fireEvent.change(await screen.findByRole('combobox', { name: 'Content language' }), { target: { value: 'zh-CN' } })
  await navigateIssue()
  const actual = { en: screen.getByTestId('trial-lang-en-GB').getAttribute('aria-pressed'), zh: screen.getByTestId('trial-lang-zh-CN').getAttribute('aria-pressed'), field: document.activeElement?.getAttribute('data-issue-field'), value: document.activeElement?.value }
  assert.deepEqual(actual, { en: 'true', zh: 'false', field: 'trial.cutoff.video', value: '' })
})
test('recognition rows keep an imported numbered heading verbatim when it moves to another position', async () => {
  const course = reviewFixture()
  const [first, second] = course.lessons
  const intro = '<h1 data-lp="T7"><b>Intro</b>duction</h1><p>Body</p><h2>Detail</h2>'
  const conclusion = '<h1 data-lp="T2">1.2 Conclusion</h1><p>Wrap up</p>'
  const numbers = '<h1 data-lp="T9">2026 Outlook</h1><h1 data-lp="T10">3.14 radians</h1>'
  textLoc(first, 'en-GB').textHtml = intro + conclusion + numbers
  textLoc(second, 'zh-CN').textHtml = '<h1 data-lp="T7">第二课主题</h1><p>正文</p>'
  const base = renderEditor(course)
  const path = base + '/lessons/' + first.id + '/study'
  server.on('PUT', path, call => acceptStudy(course, call))
  await openContent()
  const labels = () => screen.getAllByTestId('text-point-label').map(label => label.textContent)
  assert.deepEqual(labels(), ['1.1 Introduction', '1.2 Conclusion', '1.3 2026 Outlook', '3.14 radians'])

  input(conclusion + intro + numbers)
  assert.deepEqual(labels(), ['1.2 Conclusion', '1.2 Introduction', '1.3 2026 Outlook', '3.14 radians'])
  assert.equal(screen.getAllByTestId('text-point')[0].querySelector('[data-testid="text-point-position"]')?.textContent, '1.1')
  assert.deepEqual(screen.getAllByTestId('text-point-code').map(code => code.textContent), ['T2', 'T7', 'T9', 'T10'])
  assert.equal(text().querySelector('h1[data-lp="T2"]')?.outerHTML, '<h1 data-lp="T2">1.2 Conclusion</h1>')

  fireEvent.click(screen.getByTestId('save-study'))
  await waitFor(() => assert.equal(server.callsTo('PUT', path)[0]?.body.patch.textHtml, conclusion + intro + numbers))
  fireEvent.click(screen.getByRole('button', { name: /^2\. / }))
  fireEvent.change(screen.getByRole('combobox', { name: 'Content language' }), { target: { value: 'zh-CN' } })
  assert.deepEqual(labels(), ['2.1 第二课主题'])
})

test('recognition controls locate, rename and demote the exact H1 through the existing study save', async () => {
  const course = reviewFixture()
  const [lesson, second] = course.lessons
  const first = '<h1 data-lp="T7" id="first-anchor"><em>Shared</em> title</h1><p>Keep this body.</p>'
  const duplicate = '<h1 data-lp="T2"><em>Shared</em> title</h1><p>Second body.</p>'
  textLoc(lesson, 'en-GB').textHtml = first + duplicate
  textLoc(second, 'en-GB').textHtml = '<h1 data-lp="T2">Another lesson</h1><p>Keep.</p>'
  const base = renderEditor(course)
  const path = base + '/lessons/' + lesson.id + '/study'
  server.on('PUT', path, call => acceptStudy(course, call))
  await openContent()
  const rows = () => screen.getAllByTestId('text-point')
  const target = (code: string) => text().querySelector('h1[data-lp="' + code + '"]')!
  const editor = text()
  assert.ok(rows()[0].compareDocumentPosition(editor) & Node.DOCUMENT_POSITION_FOLLOWING)

  fireEvent.click(within(rows()[1]).getByTestId('text-point-jump'))
  assert.ok(document.activeElement === editor, 'locating a point should focus the editor')
  assert.ok(scrolled.at(-1) === target('T2'), 'locating a duplicate title should scroll its own H1')
  assert.ok(target('T2').contains(window.getSelection()?.anchorNode ?? null))
  assert.equal(editor.innerHTML, first + duplicate)

  fireEvent.click(within(rows()[1]).getByTestId('text-point-edit'))
  const title = screen.getByTestId('text-point-title-input')
  fireEvent.change(title, { target: { value: 'Shared heading & <draft>' } })
  assert.equal(target('T2').textContent, 'Shared title')
  fireEvent.click(screen.getByTestId('text-point-apply'))
  assert.equal(target('T2').innerHTML, '<em>Shared</em> heading &amp; &lt;draft&gt;')
  assert.equal(target('T7').innerHTML, '<em>Shared</em> title')
  assert.equal(within(rows()[1]).getByTestId('text-point-code').textContent, 'T2')
  assert.equal(server.callsTo('PUT', path).length, 0)

  fireEvent.click(within(rows()[0]).getByTestId('text-point-demote'))
  assert.equal(rows().length, 1)
  assert.equal(within(rows()[0]).getByTestId('text-point-label').textContent, '1.1 Shared heading & <draft>')
  assert.equal(editor.querySelector('#first-anchor')?.outerHTML, '<h2 id="first-anchor"><em>Shared</em> title</h2>')
  assert.equal(editor.querySelector('#first-anchor')?.nextElementSibling?.textContent, 'Keep this body.')
  assert.equal(target('T2').getAttribute('data-lp'), 'T2')

  fireEvent.keyDown(editor, { key: 'z', ctrlKey: true })
  assert.equal(target('T7').id, 'first-anchor')
  assert.equal(rows().length, 2)
  fireEvent.keyDown(editor, { key: 'z', ctrlKey: true, shiftKey: true })
  assert.equal(editor.querySelector('h2#first-anchor')?.hasAttribute('data-lp'), false)
  assert.equal(rows().length, 1)

  const expected = '<h2 id="first-anchor"><em>Shared</em> title</h2><p>Keep this body.</p>' +
    '<h1 data-lp="T2"><em>Shared</em> heading &amp; &lt;draft&gt;</h1><p>Second body.</p>'
  fireEvent.click(screen.getByTestId('save-study'))
  await waitFor(() => assert.equal(server.callsTo('PUT', path)[0]?.body.patch.textHtml, expected))
  await waitFor(() => assert.equal(screen.getByTestId('save-study').disabled, true))
  assert.equal(textLoc(lesson, 'en-GB').textHtml, expected)
  assert.equal(editor.innerHTML, expected)

  fireEvent.click(within(rows()[0]).getByTestId('text-point-edit'))
  fireEvent.change(screen.getByTestId('text-point-title-input'), { target: { value: 'Do not carry this draft' } })
  fireEvent.click(screen.getByRole('button', { name: /^2\. / }))
  assert.equal(screen.queryByTestId('text-point-title-input'), null)
  assert.equal(target('T2').textContent, 'Another lesson')
  assert.equal(server.callsTo('PUT', path).length, 1)
})

test('T2 problem selects its heading without adding editor markup', async () => {
  const course = fixture()
  const lesson = course.lessons[0]
  course.defaultContentLanguage = 'en-GB'
  course.learningMode = 'TEXT_ONLY'
  textLoc(lesson, 'en-GB').textHtml = '<h1 data-lp="T1">FIRST POINT</h1><p>First body</p><h1 data-lp="T2">SECOND POINT</h1>'
  course.completeness.issues = [{ code: 'REQUIRED', step: 'COURSE_CONTENT', part: 'STUDY', lessonId: lesson.id, lessonCode: lesson.code, lessonPosition: 1, language: 'en-GB', field: 'textLearningPoints[T2].body', rowKey: 'T2', message: 'Required' }]
  const base = renderEditor(course)
  const path = allowSave(course, base)
  await navigateIssue()
  const target = text().querySelector('[data-lp="T2"]')
  const actual = { targetedHeading: target?.textContent, focusedEditor: document.activeElement === text(), scrolledHeading: scrolled.includes(target), scrolledEditor: scrolled.includes(text()), tabIndex: target?.getAttribute('tabindex') }
  input(text().innerHTML + '<p>Edited</p>')
  assert.deepEqual(actual, { targetedHeading: 'SECOND POINT', focusedEditor: true, scrolledHeading: true, scrolledEditor: false, tabIndex: null })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => assert.ok(server.callsTo('PUT', path).some(call => call.body.patch.textHtml !== undefined)))
  const savedHtml = server.callsTo('PUT', path).find(call => call.body.patch.textHtml !== undefined).body.patch.textHtml
  assert.doesNotMatch(savedHtml, /tabindex=/i)
})
test('content tab keeps the top language selector in study and understanding', async () => {
  renderEditor(fixture())
  const before = (await screen.findByRole('combobox', { name: 'Content language' })).value
  await openContent()
  const study = { globalSelect: !!screen.queryByRole('combobox', { name: 'Content language' }), inline: !!screen.queryByTestId('study-lang-en-GB') }
  fireEvent.click(screen.getByRole('button', { name: /Understanding/ }))
  const understanding = { globalSelect: !!screen.queryByRole('combobox', { name: 'Content language' }), studyInline: !!screen.queryByTestId('study-lang-en-GB') }
  assert.equal(study.globalSelect, true)
  assert.equal(study.inline, true)
  assert.equal(understanding.globalSelect, true)
  assert.equal(screen.getByRole('combobox', { name: 'Content language' }).value, before)
})

test('a new reading keeps its server ID when its title is edited during save', async () => {
  const course = reviewFixture()
  const base = renderEditor(course)
  const holdReadings = deferred()
  const path = allowSave(course, base)
  let observed
  server.on('PUT', path, async call => {
    if (observed === undefined) {
      observed = call.body.patch.readings
      const reply = await holdReadings.promise
      return acceptStudy(course,call,{readings:observed.map((row,i)=>({...row,...reply.data.readings[i]}))})
    }
    return acceptStudy(course,call)
  })
  await openContent()
  fireEvent.click(screen.getByTestId('add-reading'))
  const title = () => screen.getAllByTestId('reading-title')[1]
  fireEvent.change(title(), { target: { value: 'Initial title' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => assert.equal(observed?.[1].title, 'Initial title'))
  fireEvent.change(title(), { target: { value: 'Edited while saving' } })
  course.lessons[0].readings.push({ id: 'reading-new-1', type: 'BOOK', title: 'Initial title', author: '', whyRecommended: '' })
  await act(async () => { holdReadings.resolve({ data: { readings: [{ id: observed[0].id }, { id: 'reading-new-1' }] } }) })
  assert.equal(title().value, 'Edited while saving')
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => assert.equal(server.callsTo('PUT', path).length, 2))
  assert.equal(server.callsTo('PUT', path)[1].body.patch.readings[1].id, 'reading-new-1')
})

test('a replacement reading does not inherit the deleted pending row ID', async () => {
  const course = reviewFixture()
  const base = renderEditor(course)
  const holdReadings = deferred()
  const path = allowSave(course, base)
  let observed
  server.on('PUT', path, async call => {
    if (observed === undefined) {
      observed = call.body.patch.readings
      const reply = await holdReadings.promise
      return acceptStudy(course,call,{readings:observed.map((row,i)=>({...row,...reply.data.readings[i]}))})
    }
    return acceptStudy(course,call)
  })
  await openContent()
  function addReading(title) {
    fireEvent.click(screen.getByTestId('add-reading'))
    fireEvent.change(screen.getAllByTestId('reading-title').at(-1), { target: { value: title } })
  }
  addReading('Pending reading')
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => assert.equal(observed?.[1].title, 'Pending reading'))
  fireEvent.click(within(screen.getAllByTestId('reading-row').at(-1)).getByRole('button', { name: '×' }))
  addReading('Replacement reading')
  course.lessons[0].readings.push({ id: 'reading-pending', type: 'BOOK', title: 'Pending reading', author: '', whyRecommended: '' })
  await act(async () => { holdReadings.resolve({ data: { readings: [{ id: observed[0].id }, { id: 'reading-pending' }] } }) })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => assert.equal(server.callsTo('PUT', path).length, 2))
  const replacement = server.callsTo('PUT', path)[1].body.patch.readings[1]
  assert.equal(replacement.title, 'Replacement reading')
  assert.equal(replacement.id, undefined)
})

test('returning to the saved language shows server stamps without an old draft warning', async () => {
  const course = reviewFixture()
  const pendingText = deferred()
  const holdRefresh = deferred()
  const base = renderEditor(course)
  const path = allowSave(course, base, pendingText)
  await openContent()
  server.on('GET', base, () => holdRefresh.promise)
  input('<h1>SENT_EN</h1>')
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => assert.ok(server.callsTo('PUT', path).some(call => call.body.patch.textHtml?.includes('SENT_EN'))))
  fireEvent.change(screen.getByRole('combobox', { name: 'Content language' }), { target: { value: 'zh-CN' } })
  await act(async () => { pendingText.resolve({ data: course }) })
  await act(async () => { holdRefresh.resolve({ data: course }) })
  fireEvent.change(screen.getByRole('combobox', { name: 'Content language' }), { target: { value: 'en-GB' } })
  await waitFor(() => assert.match(text().innerHTML, /data-lp="T1"/))
  assert.doesNotMatch(screen.queryByTestId('content-save-status')?.textContent ?? '', /Unsaved changes/)
})

test('a failed atomic save stays with its origin language and retains the entire draft', async () => {
  const course = fixture()
  course.learningMode = 'TEXT_ONLY'
  const pendingReadings = deferred()
  const holdRefresh = deferred()
  const base = renderEditor(course)
  const path = allowSave(course, base)
  server.on('GET', base, () => holdRefresh.promise)
  server.on('PUT', path, () => pendingReadings.promise)
  await openContent()
  input('<h1>SENT_EN</h1>')
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => assert.equal(server.callsTo('PUT', path).length, 1))
  fireEvent.change(screen.getByRole('combobox', { name: 'Content language' }), { target: { value: 'zh-CN' } })
  await act(async () => { pendingReadings.resolve({ status: 500, error: 'INTERNAL_ERROR' }) })
  assert.equal(screen.queryByTestId('content-save-status'), null)
  assert.equal(screen.queryByTestId('course-failure'), null)
  await act(async () => { holdRefresh.resolve({ data: course }) })
  fireEvent.change(screen.getByRole('combobox', { name: 'Content language' }), { target: { value: 'en-GB' } })
  await waitFor(() => assert.match(text().innerHTML, /SENT_EN/))
  assert.doesNotMatch(text().innerHTML,/data-lp="T1"/)
  assert.match(screen.getByTestId('content-save-status').textContent,/Could not confirm this save/)
  assert.doesNotMatch(screen.getByTestId('content-save-status').textContent,/Partially saved/)
  assert.equal(server.callsTo('GET',base).length,1)
})

test('412 readback requires a choice across remount, then sends a new operation with the new baseline', async () => {
  const course = reviewFixture()
  const base = renderEditor(course)
  const path = base + '/lessons/' + course.lessons[0].id + '/study'
  let first = true
  server.on('PUT',path,call => {
    if(first) {
      first=false
      course.revision++
      textLoc(course.lessons[0],'en-GB').title='Remote title'
      return {status:412,error:'COURSE_STALE',details:{revision:course.revision}}
    }
    return acceptStudy(course,call)
  })
  await openContent()
  assert.equal(screen.getByTestId('save-study').disabled,true)
  fireEvent.change(screen.getByTestId('lesson-title-en'),{target:{value:'My title'}})
  fireEvent.click(screen.getByTestId('save-study'))
  await screen.findByTestId('study-conflict-titleEn')
  assert.equal(screen.getByTestId('save-study').disabled,true)
  assert.equal(screen.getByTestId('lesson-title-en').value,'My title')
  fireEvent.click(screen.getByTestId('course-tab-info'))
  await openContent()
  assert.ok(screen.getByTestId('study-conflict-titleEn'))
  assert.equal(screen.getByTestId('save-study').disabled,true)
  fireEvent.click(screen.getByTestId('keep-local-titleEn'))
  fireEvent.click(screen.getByTestId('save-study'))
  await waitFor(()=>assert.equal(screen.getByTestId('content-save-status').dataset.state,'saved'))
  const calls=server.callsTo('PUT',path)
  assert.equal(calls.length,2)
  assert.notEqual(calls[0].body.requestId,calls[1].body.requestId)
  assert.deepEqual(calls.map(call=>call.ifMatch),['"r6"','"r7"'])
  assert.equal(textLoc(course.lessons[0],'en-GB').title,'My title')
})

test('lost reply retries exactly the original request; further editing starts a different command', async()=>{
  const course=reviewFixture()
  const base=renderEditor(course)
  const path=base+'/lessons/'+course.lessons[0].id+'/study'
  let committed
  server.on('PUT',path,call=>{
    if(!committed) {
      committed=acceptStudy(course,call)
      throw new TypeError('lost response')
    }
    return call.body.requestId===committed.data.requestId ? committed : acceptStudy(course,call)
  })
  await openContent()
  fireEvent.change(screen.getByTestId('lesson-title-en'),{target:{value:'First'}})
  fireEvent.click(screen.getByTestId('save-study'))
  await waitFor(()=>assert.equal(screen.getByTestId('content-save-status').dataset.state,'error'))
  fireEvent.click(screen.getByTestId('save-study'))
  await waitFor(()=>assert.equal(screen.getByTestId('content-save-status').dataset.state,'saved'))
  fireEvent.change(screen.getByTestId('lesson-title-en'),{target:{value:'Second'}})
  fireEvent.click(screen.getByTestId('save-study'))
  await waitFor(()=>assert.equal(screen.getByTestId('content-save-status').dataset.state,'saved'))
  const calls=server.callsTo('PUT',path)
  assert.equal(calls.length,3)
  assert.deepEqual(calls[0].body,calls[1].body)
  assert.deepEqual(calls.map(call=>call.ifMatch),['"r6"','"r6"','"r7"'])
  assert.notEqual(calls[2].body.requestId,calls[0].body.requestId)
})

test('readback permits r9 while the r8 response is held; the late response does not lower the baseline or clobber other input',async()=>{
  const course=reviewFixture()
  course.revision=7
  const base=renderEditor(course)
  const path=base+'/lessons/'+course.lessons[0].id+'/study'
  const hold=deferred()
  server.on('PUT',path,async call=>{
    const result=acceptStudy(course,call)
    if(result.data.revision===8) await hold.promise
    return result
  })
  await openContent()
  const edit=value=>fireEvent.change(screen.getByTestId('lesson-title-en'),{target:{value}})
  const save=()=>fireEvent.click(screen.getByTestId('save-study'))
  edit('A')
  save()
  assert.equal(screen.getByTestId('save-study').disabled,true)
  save()
  assert.equal(server.callsTo('PUT',path).length,1)
  fireEvent.click(screen.getByRole('button',{name:'Reload'}))
  await waitFor(()=>assert.equal(Boolean(screen.queryByTestId('content-save-status')),false))
  edit('B')
  save()
  await waitFor(()=>assert.equal(screen.getByTestId('content-save-status').dataset.state,'saved'))
  edit('C')
  fireEvent.change(screen.getByRole('combobox',{name:'Content language'}),{target:{value:'zh-CN'}})
  input('<h1>Later edit</h1>')
  await act(async()=>{hold.resolve()})
  assert.equal(screen.getByTestId('lesson-title-en').value,'C')
  assert.match(text().innerHTML,/Later edit/)
  assert.equal(screen.getByTestId('content-save-status').dataset.state,'dirty')
  save()
  await waitFor(()=>assert.equal(server.callsTo('PUT',path).length,3))
  const calls=server.callsTo('PUT',path)
  assert.deepEqual(calls.map(call=>call.ifMatch),['"r7"','"r8"','"r9"'])
  assert.equal(calls[2].body.language,'zh-CN')
  assert.equal(calls[2].body.patch.titleEn,'C')
  assert.match(calls[2].body.patch.textHtml,/Later edit/)
})

test('remote reading choice explains the whole list replacement and keeps other unsaved fields',async()=>{
  const course=reviewFixture()
  const base=renderEditor(course)
  await openContent()
  fireEvent.change(screen.getByTestId('lesson-title-en'),{target:{value:'Other unsaved edit'}})
  fireEvent.click(within(screen.getByTestId('reading-row')).getByRole('button',{name:'×'}))
  course.lessons[0].readings[0].title='Other editor'
  course.revision++
  fireEvent.click(screen.getByRole('button',{name:'Reload'}))
  const remote=await screen.findByTestId('use-remote-readingRows')
  assert.match(remote.textContent,/entire server reading list and discard all local edits/)
  assert.equal(screen.getByTestId('save-study').disabled,true)
  fireEvent.click(remote)
  assert.equal(screen.getByTestId('reading-title').value,'Other editor')
  assert.equal(screen.getByTestId('lesson-title-en').value,'Other unsaved edit')
  assert.equal(screen.getByTestId('save-study').disabled,false)
  assert.equal(server.callsTo('PUT',base+'/lessons/'+course.lessons[0].id+'/study').length,0)
})

const titleField = () => screen.getByTestId('lesson-title-en')
const changeTitle = value => fireEvent.change(titleField(), {target: {value}})
const chooseLanguage = value => fireEvent.change(screen.getByRole('combobox', {name: 'Content language'}), {target: {value}})
const saveStudy = () => fireEvent.click(screen.getByTestId('save-study'))
const reloadCourse = () => fireEvent.click(screen.getByRole('button', {name: 'Reload'}))

for (const readBeforeReply of [false, true]) test('study receipt retains a deliberate return to the original title after switching languages, early GET ' + readBeforeReply, async () => {
  const course = reviewFixture()
  course.revision = 7
  const base = renderEditor(course)
  const hold = deferred()
  const path = allowSave(course, base, hold)
  await openContent()
  const original = titleField().value
  changeTitle('Sent title')
  saveStudy()
  await waitFor(() => assert.equal(server.callsTo('PUT', path).length, 1))
  chooseLanguage('zh-CN')
  changeTitle(original)
  if (readBeforeReply) await act(async () => { reloadCourse() })
  await act(async () => { hold.resolve() })
  assert.equal(titleField().value, original)
  assert.equal(screen.getByTestId('save-study').disabled, false)
  saveStudy()
  await waitFor(() => assert.equal(server.callsTo('PUT', path).length, 2))
  const second = server.callsTo('PUT', path)[1]
  assert.equal(second.ifMatch, '"r8"')
  assert.deepEqual(second.body.patch, {titleEn: original})
})

for (const switchTo of ['language', 'lesson']) {
  test('study receipt survives failed GET and switching ' + switchTo + ' until detail recovers', async () => {
    const course = reviewFixture()
    course.revision = 7
    const base = renderEditor(course)
    const path = allowSave(course, base)
    await openContent()
    server.on('GET', base, {status: 500, error: 'SERVICE_UNAVAILABLE'})
    changeTitle('Sent title')
    saveStudy()
    await waitFor(() => assert.equal(screen.getByTestId('content-save-status').dataset.state, 'saved'))
    assert.equal(titleField().value, 'Sent title')
    if (switchTo === 'language') chooseLanguage('zh-CN')
    else {
      fireEvent.click(screen.getByRole('button', {name: /^2\. /}))
      assert.notEqual(titleField().value, 'Sent title')
      fireEvent.click(screen.getByRole('button', {name: /^1\. .*Text LP/}))
    }
    assert.equal(titleField().value, 'Sent title')
    assert.equal(screen.getByTestId('save-study').disabled, true)
    changeTitle('Still editing')
    server.on('GET', base, {data: course})
    await act(async () => { reloadCourse() })
    assert.equal(titleField().value, 'Still editing')
    saveStudy()
    await waitFor(() => assert.equal(server.callsTo('PUT', path).length, 2))
    assert.equal(server.callsTo('PUT', path)[1].ifMatch, '"r8"')
  })
}

test('study receipt associates the generated ID when a readback arrives before the new reading response', async () => {
  const course = reviewFixture()
  course.revision = 7
  course.lessons[0].readingListVersion = 'v7'
  const base = renderEditor(course)
  const hold = deferred()
  const path = base + '/lessons/' + course.lessons[0].id + '/study'
  server.on('PUT', path, async call => {
    const result = acceptStudy(course, call)
    if (course.revision === 8) {
      course.lessons[0].readingListVersion = result.data.readingVersion = 'v8'
      await hold.promise
    }
    return result
  })
  await openContent()
  fireEvent.click(screen.getByTestId('add-reading'))
  fireEvent.change(screen.getAllByTestId('reading-title').at(-1), {target: {value: 'Pending reading'}})
  saveStudy()
  await waitFor(() => assert.equal(course.revision, 8))
  await act(async () => { reloadCourse() })
  assert.deepEqual(screen.getAllByTestId('reading-title').map(field => field.value), ['A Good Book', 'Pending reading'])
  changeTitle('Another edit')
  saveStudy()
  assert.equal(server.callsTo('PUT', path).length, 1)
  await act(async () => { hold.resolve() })
  assert.deepEqual(screen.getAllByTestId('reading-title').map(field => field.value), ['A Good Book', 'Pending reading'])
  saveStudy()
  await waitFor(() => assert.equal(server.callsTo('PUT', path).length, 2))
  const second = server.callsTo('PUT', path)[1]
  assert.deepEqual(second.body.patch, {titleEn: 'Another edit'})
  assert.equal(second.ifMatch, '"r8"')
})

for (const receipt of [
  'lost response',
  'truncated JSON',
  'invalid JSON body',
  'empty body',
  'missing data',
  'missing accepted patch',
  'other request ID',
  'wrong revision',
  'missing reading version',
  'broken row',
  'duplicate row ID',
]) {
  test(`study receipt with ${receipt} retries the original after readback without a second insertion`, async () => {
    const course = reviewFixture()
    course.revision = 7
    course.lessons[0].readingListVersion = 'v7'
    const base = renderEditor(course)
    const path = base + '/lessons/' + course.lessons[0].id + '/study'
    let committed
    server.on('PUT', path, call => {
      if (!committed) {
        committed = acceptStudy(course, call)
        course.lessons[0].readingListVersion = committed.data.readingVersion = 'v8'
        const headers = { 'content-type': 'application/json', etag: '"r8"' }
        if (receipt === 'lost response') throw new TypeError('lost response')
        if (receipt === 'truncated JSON') {
          const stream = new ReadableStream<Uint8Array>({
            start(controller) { controller.enqueue(new TextEncoder().encode('{"success":true,"data":')) },
            pull(controller) { controller.error(new TypeError('body stream interrupted')) },
          })
          return new Response(stream, { status: 200, headers })
        }
        if (receipt === 'empty body' || receipt === 'invalid JSON body') {
          return new Response(receipt === 'empty body' ? null : '{"success":true,"data":', { status: 200, headers })
        }
        const damaged = structuredClone(committed.data)
        const body = { success: true, data: damaged }
        if (receipt === 'missing data') delete body.data
        if (receipt === 'missing accepted patch') delete damaged.accepted.readings
        if (receipt === 'other request ID') damaged.requestId = crypto.randomUUID()
        if (receipt === 'wrong revision') damaged.revision = 999
        if (receipt === 'missing reading version') delete damaged.readingVersion
        if (receipt === 'broken row') damaged.accepted.readings[1] = null
        if (receipt === 'duplicate row ID') damaged.accepted.readings[1].id = damaged.accepted.readings[0].id
        return new Response(JSON.stringify(body), { status: 200, headers })
      }
      if (call.body.requestId === committed.data.requestId) return committed
      return acceptStudy(course, call)
    })
    await openContent()
    fireEvent.click(screen.getByTestId('add-reading'))
    const reading = () => screen.getAllByTestId('reading-title').at(-1)
    fireEvent.change(reading(), {target: {value: 'First'}})
    saveStudy()
    await waitFor(() => assert.equal(screen.getByTestId('content-save-status').dataset.state, 'error'))
    const notice = screen.getByTestId('content-save-status').textContent
    fireEvent.change(reading(), {target: {value: 'Further edit'}})
    await act(async () => { reloadCourse() })
    assert.deepEqual(screen.getAllByTestId('reading-title').map(field => field.value), ['A Good Book', 'Further edit'])
    assert.match(notice, /Could not confirm this save/)
    assert.equal(server.callsTo('PUT', path).length, 1)
    saveStudy()
    await waitFor(() => assert.equal(server.callsTo('PUT', path).length, 2))
    assert.deepEqual(server.callsTo('PUT', path)[0].body, server.callsTo('PUT', path)[1].body)
    assert.equal(server.callsTo('PUT', path)[1].ifMatch, '"r7"')
    assert.equal(course.revision, 8)
    await waitFor(() => assert.equal(screen.getByTestId('save-study').disabled, false))
    assert.deepEqual(screen.getAllByTestId('reading-title').map(field => field.value), ['A Good Book', 'Further edit'])
    saveStudy()
    await waitFor(() => assert.equal(server.callsTo('PUT', path).length, 3))
    const next = server.callsTo('PUT', path)[2]
    assert.equal(next.ifMatch, '"r8"')
    assert.equal(next.body.expectedVersion, 'v8')
    assert.equal(next.body.patch.readings.length, 2)
    assert.equal(next.body.patch.readings[1].id, committed.data.accepted.readings[1].id)
    assert.equal(next.body.patch.readings[1].title, 'Further edit')
    assert.notEqual(next.body.requestId, committed.data.requestId)
    assert.equal(course.lessons[0].readings.length, 2)
  })
}

for (const editAgain of [false, true]) {
  test('stamped readback waits for the matching receipt, edit after readback ' + editAgain, async () => {
    const course = reviewFixture()
    course.revision = 7
    const base = renderEditor(course)
    const path = base + '/lessons/' + course.lessons[0].id + '/study'
    const hold = deferred()
    const stamped = '<h1 data-lp="T1">New heading</h1>'
    server.on('PUT', path, async call => {
      const result = acceptStudy(course, call, {textHtml: stamped})
      await hold.promise
      return result
    })
    await openContent()
    input('<h1>New heading</h1>')
    saveStudy()
    await waitFor(() => assert.equal(course.revision, 8))
    await act(async () => { reloadCourse() })
    assert.equal(server.callsTo('GET', base).length, 2)
    if (editAgain) input('<h1>Still editing</h1>')
    await act(async () => { hold.resolve() })
    assert.equal(Boolean(screen.queryByTestId('study-conflict-textHtml')), false)
    assert.equal(text().innerHTML, editAgain ? '<h1>Still editing</h1>' : stamped)
    assert.equal(screen.getByTestId('content-save-status').dataset.state, editAgain ? 'dirty' : 'saved')
    assert.equal(screen.getByTestId('save-study').disabled, !editAgain)
    assert.equal(server.callsTo('PUT', path).length, 1)
  })
}

test('released legacy claim rechecks r8 against r7 before resubmitting the local draft', async () => {
  const course = reviewFixture()
  course.revision = 8
  const base = renderEditor(course)
  const path = base + '/lessons/' + course.lessons[0].id + '/study'
  server.on('PUT', path, call => {
    if (server.callsTo('PUT', path).length === 1) {
      course.revision = 7
      return {status: 412, error: 'COURSE_STALE', details: {revision: 7}}
    }
    return acceptStudy(course, call)
  })
  await openContent()
  changeTitle('Draft retained after rollback')
  await act(async () => { saveStudy() })
  assert.equal(server.callsTo('GET', base).length, 2)
  assert.equal(titleField().value, 'Draft retained after rollback')
  assert.equal(screen.getByTestId('save-study').disabled, false)
  await act(async () => { saveStudy() })
  const calls = server.callsTo('PUT', path)
  assert.deepEqual(calls.map(call => call.ifMatch), ['"r8"', '"r7"'])
  assert.notEqual(calls[0].body.requestId, calls[1].body.requestId)
  assert.deepEqual(calls[1].body.patch, {titleEn: 'Draft retained after rollback'})
  assert.equal(screen.getByTestId('content-save-status').dataset.state, 'saved')
})

test('stamped readback merges genuine later edits against the confirmed text', async () => {
  const course = reviewFixture()
  course.revision = 7
  const base = renderEditor(course)
  const path = base + '/lessons/' + course.lessons[0].id + '/study'
  const hold = deferred()
  server.on('PUT', path, async call => {
    const result = acceptStudy(course, call, {textHtml: '<h1 data-lp="T1">Accepted</h1>'})
    await hold.promise
    return result
  })
  await openContent()
  input('<h1>Accepted</h1>')
  saveStudy()
  await waitFor(() => assert.equal(course.revision, 8))
  input('<h1>Local continuation</h1>')
  course.revision = 9
  const remote = textLoc(course.lessons[0], 'en-GB')
  remote.title = 'Parallel title'
  remote.textHtml = '<h1 data-lp="T1">Parallel change</h1>'
  await act(async () => { reloadCourse() })
  await act(async () => { hold.resolve() })
  assert.equal(titleField().value, 'Parallel title')
  assert.equal(text().innerHTML, '<h1>Local continuation</h1>')
  assert.equal(Boolean(screen.queryByTestId('study-conflict-textHtml')), true)
  assert.equal(screen.getByTestId('save-study').disabled, true)
  fireEvent.click(screen.getByTestId('use-remote-textHtml'))
  assert.equal(text().innerHTML, remote.textHtml)
})

test('released legacy claim ignores an older recheck after a newer GET and preserves the local draft', async () => {
  const course = reviewFixture()
  course.revision = 8
  const base = renderEditor(course)
  const path = base + '/lessons/' + course.lessons[0].id + '/study'
  const delayed = deferred()
  server.on('PUT', path, call => server.callsTo('PUT', path).length === 1
    ? {status: 412, error: 'COURSE_STALE', details: {revision: 7}}
    : acceptStudy(course, call))
  await openContent()
  server.on('GET', base, () => delayed.promise)
  changeTitle('Local title')
  saveStudy()
  await waitFor(() => assert.equal(server.callsTo('GET', base).length, 2))
  const old = {...structuredClone(course), revision: 7}
  course.revision = 9
  server.on('GET', base, {data: course})
  await act(async () => { reloadCourse() })
  await act(async () => { delayed.resolve({data: old}) })
  assert.equal(titleField().value, 'Local title')
  await act(async () => { saveStudy() })
  assert.deepEqual(server.callsTo('PUT', path).map(call => call.ifMatch), ['"r8"', '"r9"'])
})

test('released legacy claim cannot lower the revision of a confirmed study save', async () => {
  const course = reviewFixture()
  course.revision = 7
  const before = structuredClone(course)
  const base = renderEditor(course)
  const path = base + '/lessons/' + course.lessons[0].id + '/study'
  const hold = deferred()
  server.on('PUT', path, async call => {
    if (server.callsTo('PUT', path).length === 2) return {status: 412, error: 'COURSE_STALE', details: {revision: 7}}
    const result = acceptStudy(course, call)
    await hold.promise
    return result
  })
  await openContent()
  changeTitle('Confirmed')
  saveStudy()
  await waitFor(() => assert.equal(course.revision, 8))
  await act(async () => { reloadCourse() })
  await act(async () => { hold.resolve() })
  server.on('GET', base, {data: before})
  input('<h1>Independent change</h1>')
  await act(async () => { saveStudy() })
  assert.equal(titleField().value, 'Confirmed')
  assert.equal(text().innerHTML, '<h1>Independent change</h1>')
  server.on('GET', base, {data: course})
  await act(async () => { saveStudy() })
  assert.deepEqual(server.callsTo('PUT', path).map(call => call.ifMatch), ['"r7"', '"r8"', '"r8"'])
})

test('released legacy claim from an earlier editor cannot override a new request after remount', async () => {
  const course = reviewFixture()
  course.revision = 8
  const base = renderEditor(course)
  const path = base + '/lessons/' + course.lessons[0].id + '/study'
  const previous = deferred()
  const current = deferred()
  server.on('PUT', path, async call => {
    if (server.callsTo('PUT', path).length === 1) return previous.promise
    await current.promise
    return acceptStudy(course, call)
  })
  await openContent()
  changeTitle('First title')
  saveStudy()
  fireEvent.click(screen.getByTestId('course-tab-info'))
  await openContent()
  changeTitle('Second title')
  saveStudy()
  await waitFor(() => assert.equal(server.callsTo('PUT', path).length, 2))
  await act(async () => { previous.resolve({status: 412, error: 'COURSE_STALE', details: {revision: 7}}) })
  assert.equal(server.callsTo('GET', base).length, 1)
  await act(async () => { current.resolve() })
  assert.equal(titleField().value, 'Second title')
  assert.equal(screen.getByTestId('content-save-status').dataset.state, 'saved')
})

test('an ignored old course read cannot switch lesson or language or clear a newer failure', async () => {
  const course = reviewFixture()
  course.revision = 8
  const base = renderEditor(course)
  await openContent()
  chooseLanguage('zh-CN')
  fireEvent.click(screen.getByRole('button', {name: /^2\. /}))
  changeTitle('Lesson two draft')
  server.on('GET', base, {status: 500, error: 'SERVICE_UNAVAILABLE'})
  await act(async () => { reloadCourse() })
  assert.equal(Boolean(screen.queryByTestId('course-failure')), true)
  server.on('GET', base, {data: {
    ...course, revision: 7, learningLanguages: ['en-GB'], lessons: [course.lessons[0]],
  }})
  await act(async () => { reloadCourse() })
  assert.equal(screen.getByRole('combobox', {name: 'Content language'}).value, 'zh-CN')
  assert.equal(titleField().value, 'Lesson two draft')
  assert.equal(Boolean(screen.queryByTestId('course-failure')), true)
  const path = base + '/lessons/' + course.lessons[1].id + '/study'
  server.on('GET', base, {data: course})
  server.on('PUT', path, call => acceptStudy(course, call))
  await act(async () => { saveStudy() })
  const [call] = server.callsTo('PUT', path)
  assert.equal(call.ifMatch, '"r8"')
  assert.equal(call.body.language, 'zh-CN')
  assert.deepEqual(call.body.patch, {titleEn: 'Lesson two draft'})
})

test('learning point display follows lesson and H1 order without writing display numbers into the editor', async () => {
  const course = reviewFixture()
  const [first, second] = course.lessons
  textLoc(first, 'en-GB').textHtml = '<h1 data-lp="T7"><b>Intro</b>duction</h1><p>Body</p><h2>Extra</h2><h1 data-lp="T2">1.2 Conclusion</h1><p>Wrap up</p>'
  textLoc(second, 'en-GB').textHtml = '<h1>Next</h1><p>Body</p>'
  textLoc(second, 'zh-CN').textHtml = '<h1 data-lp="T3">第二课主题</h1><p>正文</p>'
  renderEditor(course)
  await openContent()
  const labels = () => screen.getAllByTestId('text-point-label').map(label => label.textContent)
  assert.deepEqual(labels(), ['1.1 Introduction', '1.2 Conclusion'])
  assert.deepEqual(screen.getAllByTestId('text-point-code').map(code => code.textContent), ['T7', 'T2'])
  assert.equal(text().querySelector('h1[data-lp="T7"]')?.textContent, 'Introduction')
  input('<h1 data-lp="T2">Conclusion</h1><p>Wrap up</p><h1 data-lp="T7">Introduction</h1><p>Body</p>')
  assert.deepEqual(labels(), ['1.1 Conclusion', '1.2 Introduction'])
  assert.deepEqual([...text().querySelectorAll('h1')].map(node => node.getAttribute('data-lp')), ['T2', 'T7'])
  fireEvent.click(screen.getByRole('button', { name: /^2\. / }))
  assert.deepEqual(labels(), ['2.1 Next'])
  fireEvent.change(screen.getByRole('combobox', { name: 'Content language' }), { target: { value: 'zh-CN' } })
  assert.deepEqual(labels(), ['2.1 第二课主题'])
})
