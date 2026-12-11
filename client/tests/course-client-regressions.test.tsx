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
  const path = base + '/lessons/' + lesson.id
  server.on('PUT', path, call => {
    if (call.body.textHtml !== undefined) {
      textLoc(lesson, call.body.language).textHtml = '<h1 data-lp="T1">SAVED_STAMP_EN</h1><p>sent before edits</p>'
      if (pendingText) return pendingText.promise
    }
    return { data: course }
  })
  server.on('PUT', path + '/readings', { data: { readings: [] } })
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
    await waitFor(() => assert.ok(server.callsTo('PUT', path).some(c => c.body.textHtml?.includes('SENT_EN'))))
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
  assert.deepEqual(actual, { targetedHeading: 'SECOND POINT', focusedEditor: true, scrolledHeading: true, scrolledEditor: false, tabIndex: null })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => assert.ok(server.callsTo('PUT', path).some(call => call.body.textHtml !== undefined)))
  const savedHtml = server.callsTo('PUT', path).find(call => call.body.textHtml !== undefined).body.textHtml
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
})

test('a new reading keeps its server ID when its title is edited during save', async () => {
  const course = reviewFixture()
  const base = renderEditor(course)
  const holdReadings = deferred()
  const path = allowSave(course, base)
  let observed
  server.on('PUT', path + '/readings', call => {
    if (observed === undefined) {
      observed = call.body.readings
      return holdReadings.promise
    }
    return { data: { readings: [{ id: observed[0].id }, { id: 'reading-new-2' }] } }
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
  await waitFor(() => assert.equal(server.callsTo('PUT', path + '/readings').length, 2))
  assert.equal(server.callsTo('PUT', path + '/readings')[1].body.readings[1].id, 'reading-new-1')
})

test('a replacement reading does not inherit the deleted pending row ID', async () => {
  const course = reviewFixture()
  const base = renderEditor(course)
  const holdReadings = deferred()
  const path = allowSave(course, base)
  let observed
  server.on('PUT', path + '/readings', call => {
    if (observed === undefined) {
      observed = call.body.readings
      return holdReadings.promise
    }
    return { data: { readings: [{ id: observed[0].id }, { id: 'reading-replacement' }] } }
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
  await waitFor(() => assert.equal(server.callsTo('PUT', path + '/readings').length, 2))
  const replacement = server.callsTo('PUT', path + '/readings')[1].body.readings[1]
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
  await waitFor(() => assert.ok(server.callsTo('PUT', path).some(call => call.body.textHtml?.includes('SENT_EN'))))
  fireEvent.change(screen.getByRole('combobox', { name: 'Content language' }), { target: { value: 'zh-CN' } })
  await act(async () => { pendingText.resolve({ data: course }) })
  await act(async () => { holdRefresh.resolve({ data: course }) })
  fireEvent.change(screen.getByRole('combobox', { name: 'Content language' }), { target: { value: 'en-GB' } })
  await waitFor(() => assert.match(text().innerHTML, /data-lp="T1"/))
  assert.doesNotMatch(screen.queryByTestId('content-save-status')?.textContent ?? '', /Unsaved changes/)
})

test('a partial failure stays with its origin language and retains acknowledged fields', async () => {
  const course = fixture()
  course.learningMode = 'TEXT_ONLY'
  const pendingReadings = deferred()
  const holdRefresh = deferred()
  const base = renderEditor(course)
  const path = allowSave(course, base)
  server.on('GET', base, () => holdRefresh.promise)
  server.on('PUT', path + '/readings', () => pendingReadings.promise)
  await openContent()
  input('<h1>SENT_EN</h1>')
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => assert.equal(server.callsTo('PUT', path + '/readings').length, 1))
  fireEvent.change(screen.getByRole('combobox', { name: 'Content language' }), { target: { value: 'zh-CN' } })
  await act(async () => { pendingReadings.resolve({ status: 500, error: 'INTERNAL_ERROR' }) })
  assert.equal(screen.queryByTestId('content-save-status'), null)
  assert.equal(screen.queryByTestId('course-failure'), null)
  await act(async () => { holdRefresh.resolve({ data: course }) })
  fireEvent.change(screen.getByRole('combobox', { name: 'Content language' }), { target: { value: 'en-GB' } })
  await waitFor(() => assert.match(text().innerHTML, /data-lp="T1"/))
  assert.match(screen.getByTestId('content-save-status').textContent, /Partially saved/)
  assert.doesNotMatch(screen.getByTestId('content-save-status').textContent, /Unsaved changes/)
})
