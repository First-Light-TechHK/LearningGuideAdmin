import './support/dom'

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, test } from 'node:test'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import type { CourseDetail, CourseIssue } from '../src/backoffice/contracts/course'
import { EmployeeContext } from '../src/backoffice/employeeSession'
import { CourseEditorPage } from '../src/backoffice/pages/CourseEditorPage'
import { absent, employee, installFakeServer, type FakeServer } from './support/helpdesk-fake'

// LOW-3 (verify-takeover-20261116): the editor Basics used to keep its own required-field
// rule, so it could show Incomplete while the completeness API said
// courseInformation.complete = true / canPublish = true. The fixtures below are real
// GET /api/backoffice/courses/:id responses captured on 2026-11-20 from a fresh database
// (branch fix/learning-point-identity): one fully complete bilingual course, one
// single-language en-GB course. The UI must copy the server's verdict, never re-derive it.
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const complete = JSON.parse(read('./fixtures/course-completeness-low3.detail.json')) as CourseDetail
const incomplete = JSON.parse(read('./fixtures/course-completeness-low3-incomplete.detail.json')) as CourseDetail

beforeEach(() => {
  window.sessionStorage.clear()
})

afterEach(cleanup)

function renderEditor(detail: CourseDetail, locale: 'en-GB' | 'zh-CN' = 'en-GB'): FakeServer {
  const server = installFakeServer()
  const id = detail.id
  server.on('GET', `/api/backoffice/courses/${id}`, { data: detail })
  server.on('GET', `/api/backoffice/courses/${id}/trial`, {
    data: { enabled: false, learningMode: detail.learningMode, learningLanguages: detail.learningLanguages, rows: [] },
  })
  server.on('GET', `/api/backoffice/courses/${id}/versions`, { data: [] })
  server.on('GET', `/api/backoffice/courses/${id}/history`, { data: { items: [], total: 0, page: 1, pages: 1 } })
  server.on('GET', '/api/backoffice/courses/categories', { data: [] })
  render(
    <MemoryRouter initialEntries={[`/${locale}/course/${id}`]}>
      <EmployeeContext.Provider value={employee('ADMIN')}>
        <Routes>
          <Route path="/:locale/course/:courseId" element={<CourseEditorPage />} />
        </Routes>
      </EmployeeContext.Provider>
    </MemoryRouter>,
  )
  return server
}

function basics(detail: CourseDetail) {
  const tab = screen.getByRole('button', { name: /Course Information/ })
  return {
    chip: screen.getByTestId('info-complete').textContent?.trim(),
    // 新布局把完成标记放在 tab 内的 .course-ui-tabMark 上（aria-label/title）；
    // 断言意图不变：标记必须反映服务端的 complete 判定。
    tab: tab.querySelector('.course-ui-tabMark')?.getAttribute('aria-label')?.trim(),
    step: detail.completeness.steps.courseInformation.complete,
  }
}

test('Basics shows the server verdict when the API says Course Information is complete', async () => {
  const server = renderEditor(complete)
  try {
    await screen.findByTestId('info-complete')
    const shown = basics(complete)
    assert.equal(complete.completeness.steps.courseInformation.complete, true)
    assert.equal(complete.completeness.canPublish, true)
    assert.equal(shown.chip, 'Complete')
    assert.ok(shown.tab?.endsWith('Complete'), `step label: ${shown.tab}`)
  } finally {
    server.restore()
  }
})

test('Basics does not keep its own required rules: a single-language payload the server calls complete shows Complete', async () => {
  // The old chip required a Chinese title and a fully bilingual learn/provides list on its
  // own. This fixture is that shape (only English filled) while the server still says
  // complete = true; the page must follow the server (LOW-3).
  const single: CourseDetail = structuredClone(complete)
  single.learningLanguages = ['en-GB']
  single.localizations = single.localizations
    .filter((row) => row.language === 'en-GB')
    .map((row) => ({ ...row, title: 'Single language course' }))
  single.completeness.steps.courseInformation = { complete: true, missing: [] }
  single.completeness.issues = []
  const server = renderEditor(single)
  try {
    await screen.findByTestId('info-complete')
    assert.equal(basics(single).chip, 'Complete')
    assert.equal(screen.queryAllByTestId('field-issue').length, 0)
  } finally {
    server.restore()
  }
})

test('Basics shows Incomplete and places the server issues when the API says it is incomplete', async () => {
  const server = renderEditor(incomplete)
  try {
    await screen.findByTestId('info-complete')
    const shown = basics(incomplete)
    assert.equal(incomplete.completeness.steps.courseInformation.complete, false)
    assert.equal(shown.chip, 'Incomplete')
    assert.ok(shown.tab?.endsWith('Incomplete'), `step label: ${shown.tab}`)
    const issues = screen.getAllByTestId('field-issue').map((node) => node.textContent?.trim())
    assert.ok(issues.length > 0)
    assert.ok(issues.includes('Required'))
  } finally {
    server.restore()
  }
})

test('bilingual video issues stay in their language pane and save/reload keeps English rows under en-GB', async () => {
  const sample: CourseDetail = structuredClone(complete)
  sample.learningMode = 'VIDEO_AND_TEXT'
  sample.completeness.canPublish = false
  sample.completeness.issues = [
    { code: 'VIDEO_REQUIRED', step: 'COURSE_CONTENT', part: 'STUDY', lessonId: sample.lessons[0].id, lessonCode: 'L001', lessonPosition: 1, language: 'zh-CN', field: 'video', message: 'Video is required' },
    { code: 'LEARNING_POINT_REQUIRED', step: 'COURSE_CONTENT', part: 'STUDY', lessonId: sample.lessons[0].id, lessonCode: 'L001', lessonPosition: 1, language: 'zh-CN', field: 'videoLearningPoints', message: 'At least 1 learning point' },
  ]
  const lesson = sample.lessons[0]
  const en = lesson.localizations.find((row) => row.language === 'en-GB')!
  const zh = lesson.localizations.find((row) => row.language === 'zh-CN')!
  en.video = { id: 'synthetic-video-en', originalName: 'demo-en.mp4', size: 123, extension: 'mp4', createdAt: '2026-12-01T00:00:00Z' }
  en.videoAssetId = en.video.id
  en.videoDurationSeconds = 497
  zh.video = null
  zh.videoAssetId = null
  zh.videoDurationSeconds = null
  lesson.learningPoints = lesson.learningPoints.filter((point) => point.source !== 'VIDEO')
  lesson.learningPoints.push(
    { id: 'video-point-1', lessonId: lesson.id, language: 'en-GB', code: 'V1', title: 'English title', source: 'VIDEO', timeSeconds: 17, anchorHeading: null, sortOrder: 0 },
    { id: 'video-point-2', lessonId: lesson.id, language: 'en-GB', code: 'V2', title: '中文标题', source: 'VIDEO', timeSeconds: 17, anchorHeading: null, sortOrder: 1 },
  )
  const server = renderEditor(sample)
  try {
    fireEvent.click(await screen.findByTestId('course-tab-content'))
    await screen.findByTestId('video-study-panel')
    assert.match(screen.getByTestId('video-learning-points-title').textContent ?? '', /Video learning points.*English/)
    assert.doesNotMatch(screen.getByTestId('video-study-panel').textContent ?? '', /Video is required|At least 1 learning point/)

    server.on('PUT', `/api/backoffice/courses/${sample.id}/lessons/${lesson.id}`, { data: sample })
    server.on('PUT', `/api/backoffice/courses/${sample.id}/lessons/${lesson.id}/learning-points`, { data: { points: [{ id: 'video-point-1', code: 'V1' }, { id: 'video-point-2', code: 'V2' }] } })
    server.on('PUT', `/api/backoffice/courses/${sample.id}/lessons/${lesson.id}/triggers`, { data: { triggers: [] } })
    server.on('PUT', `/api/backoffice/courses/${sample.id}/lessons/${lesson.id}/readings`, { data: { readings: [] } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => assert.equal(server.callsTo('PUT', `/api/backoffice/courses/${sample.id}/lessons/${lesson.id}/learning-points`).length, 1))
    const saved = server.callsTo('PUT', `/api/backoffice/courses/${sample.id}/lessons/${lesson.id}/learning-points`)[0].body as { language: string; points: Array<{ title: string; timeSeconds: number }> }
    assert.equal(saved.language, 'en-GB')
    assert.deepEqual(saved.points.map(({ title, timeSeconds }) => ({ title, timeSeconds })), [
      { title: 'English title', timeSeconds: 17 },
      { title: '中文标题', timeSeconds: 17 },
    ])
    assert.equal(server.callsTo('GET', `/api/backoffice/courses/${sample.id}`).length, 2, 'save reloads the course detail')

    fireEvent.change(screen.getByRole('combobox', { name: 'Content language' }), { target: { value: 'zh-CN' } })
    await waitFor(() => assert.match(screen.getByTestId('video-learning-points-title').textContent ?? '', /Video learning points.*Chinese/))
    const content = screen.getByTestId('video-study-panel').textContent ?? ''
    assert.match(content, /Video is required/)
    assert.match(content, /At least 1 learning point/)
  } finally {
    server.restore()
  }
})

test('publish issue action closes the yellow confirmation, selects the issue language and focuses its video time input', async () => {
  const sample: CourseDetail = structuredClone(complete)
  sample.learningMode = 'VIDEO_AND_TEXT'
  const lesson = sample.lessons[0]
  const zh = lesson.localizations.find((row) => row.language === 'zh-CN')!
  zh.video = { id: 'synthetic-video-zh', originalName: 'synthetic.mp4', size: 1200, mimeType: 'video/mp4' }
  zh.videoAssetId = 'synthetic-video-zh'
  zh.videoDurationSeconds = 497
  lesson.learningPoints.push({ id: 'synthetic-point-zh', lessonId: lesson.id, language: 'zh-CN', code: 'V1', title: '中文视频点', source: 'VIDEO', timeSeconds: 498, sortOrder: 1 })
  sample.completeness.canPublish = true
  sample.completeness.publishBlockerCodes = []
  sample.completeness.incompleteLessons = [{ lessonId: lesson.id, code: 'L001', position: 1, parts: ['STUDY'] }]
  sample.completeness.issues = [{
    code: 'BEYOND_VIDEO_LENGTH', step: 'COURSE_CONTENT', part: 'STUDY', lessonId: lesson.id,
    lessonCode: 'L001', lessonPosition: 1, language: 'zh-CN',
    field: 'videoLearningPoints[V1].timeSeconds', rowKey: 'V1', message: 'Beyond video length (8:17)',
  }]
  const server = renderEditor(sample)
  try {
    fireEvent.click(await screen.findByTestId('course-tab-versions'))
    await screen.findByTestId('versions-current-draft')
    fireEvent.click(screen.getByTestId('publish-open'))
    assert.ok(screen.getByText('Some course content needs attention'))
    fireEvent.click(screen.getByTestId('publish-issue-detail'))
    await screen.findByTestId('video-learning-points-title')
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)) })
    assert.equal(document.activeElement, screen.getByTestId('point-time'))
    assert.match(screen.getByTestId('video-learning-points-title').textContent ?? '', /Chinese/)
    const pointTime = screen.getByTestId('point-time')
    assert.equal(pointTime.getAttribute('aria-invalid'), 'true')
    const errorId = pointTime.getAttribute('aria-describedby')
    assert.ok(errorId)
    assert.match(document.getElementById(errorId!)?.textContent ?? '', /Entered 8:18 exceeds the video length of 8:17/)
    assert.match(document.body.textContent ?? '', /Time format mm:ss; allowed range 0:00–8:17/)
  } finally {
    server.restore()
  }
})

test('red publish blocker issue action navigates to its lesson language and field', async () => {
  const sample: CourseDetail = structuredClone(complete)
  sample.learningMode = 'VIDEO_AND_TEXT'
  const lesson = sample.lessons[0]
  const zh = lesson.localizations.find((row) => row.language === 'zh-CN')!
  zh.video = { id: 'synthetic-video-zh', originalName: 'synthetic.mp4', size: 1200, mimeType: 'video/mp4' }
  zh.videoAssetId = 'synthetic-video-zh'
  zh.videoDurationSeconds = 497
  lesson.learningPoints.push({ id: 'synthetic-point-zh', lessonId: lesson.id, language: 'zh-CN', code: 'V1', title: '中文视频点', source: 'VIDEO', timeSeconds: 498, sortOrder: 1 })
  sample.completeness.canPublish = false
  sample.completeness.publishBlockerCodes = ['LESSON_STUDY']
  sample.completeness.incompleteLessons = [{ lessonId: lesson.id, code: 'L001', position: 1, parts: ['STUDY'] }]
  sample.completeness.issues = [{
    code: 'BEYOND_VIDEO_LENGTH', step: 'COURSE_CONTENT', part: 'STUDY', lessonId: lesson.id,
    lessonCode: 'L001', lessonPosition: 1, language: 'zh-CN',
    field: 'videoLearningPoints[V1].timeSeconds', rowKey: 'V1', message: 'Beyond video length (8:17)',
  }]
  const server = renderEditor(sample)
  try {
    fireEvent.click(await screen.findByTestId('course-tab-versions'))
    await screen.findByTestId('versions-current-draft')
    fireEvent.click(screen.getByTestId('publish-open'))
    fireEvent.click(screen.getByTestId('publish-blocked-issue'))
    await screen.findByTestId('video-learning-points-title')
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)) })
    assert.equal(document.activeElement, screen.getByTestId('point-time'))
    assert.match(screen.getByTestId('video-learning-points-title').textContent ?? '', /Chinese/)
    assert.equal(screen.queryByRole('dialog'), null)
  } finally {
    server.restore()
  }
})

test('Bug 1: zh-CN without localization entry or video does not inherit en-GB video or duration in panel or sidebar', async () => {
  const sample: CourseDetail = structuredClone(complete)
  sample.learningMode = 'VIDEO_AND_TEXT'
  const lesson = sample.lessons[0]
  const en = lesson.localizations.find((row) => row.language === 'en-GB')!
  en.video = { id: 'video-en', originalName: 'demo-en.mp4', size: 123, extension: 'mp4', createdAt: '2026-12-01T00:00:00Z' }
  en.videoAssetId = 'video-en'
  en.videoDurationSeconds = 497
  lesson.localizations = lesson.localizations.filter((row) => row.language !== 'zh-CN')
  const server = renderEditor(sample)
  try {
    fireEvent.click(await screen.findByTestId('course-tab-content'))
    await screen.findByTestId('video-study-panel')
    assert.match(screen.getByTestId('video-study-panel').textContent ?? '', /demo-en\.mp4/)
    assert.match(screen.getByTestId('content-lessons').textContent ?? '', /8:17/)

    fireEvent.change(screen.getByRole('combobox', { name: 'Content language' }), { target: { value: 'zh-CN' } })
    await waitFor(() => assert.match(screen.getByTestId('video-study-panel').textContent ?? '', /No video yet/))
    assert.doesNotMatch(screen.getByTestId('video-study-panel').textContent ?? '', /demo-en\.mp4/)
    assert.doesNotMatch(screen.getByTestId('content-lessons').textContent ?? '', /8:17/)
    assert.doesNotMatch(screen.getByTestId('content-detail').textContent ?? '', /Course length 8:17/)
  } finally {
    server.restore()
  }
})

test('Bug 2 & BUG-0399: Content tab keeps the top language dropdown and in-card language pills reflect STUDY state', async () => {
  const sample: CourseDetail = structuredClone(complete)
  sample.learningMode = 'VIDEO_AND_TEXT'
  const lesson = sample.lessons[0]
  const en = lesson.localizations.find((row) => row.language === 'en-GB')!
  const zh = lesson.localizations.find((row) => row.language === 'zh-CN')!
  en.video = { id: 'video-en', originalName: 'demo-en.mp4', size: 123, extension: 'mp4', createdAt: '2026-12-01T00:00:00Z' }
  en.videoAssetId = 'video-en'
  en.videoDurationSeconds = 497
  zh.video = null
  zh.videoAssetId = null
  zh.videoDurationSeconds = null
  lesson.learningPoints.push({ id: 'vp-en', lessonId: lesson.id, language: 'en-GB', code: 'V1', title: 'EN VP', source: 'VIDEO', timeSeconds: 10, sortOrder: 0 })
  sample.completeness.steps.content.lessons = [{
    lessonId: lesson.id,
    code: lesson.code,
    position: 1,
    infoComplete: true,
    studyComplete: false,
    understandingComplete: true,
    missing: [],
    issues: [
      { code: 'VIDEO_REQUIRED', step: 'COURSE_CONTENT', part: 'STUDY', lessonId: lesson.id, lessonCode: lesson.code, lessonPosition: 1, language: 'zh-CN', field: 'video', message: 'Video is required' },
      { code: 'TEXT_REQUIRED', step: 'COURSE_CONTENT', part: 'STUDY', lessonId: lesson.id, lessonCode: lesson.code, lessonPosition: 1, language: 'zh-CN', field: 'text', message: 'Text is required' },
    ],
  }]
  sample.completeness.issues = sample.completeness.steps.content.lessons[0].issues

  const server = renderEditor(sample)
  try {
    fireEvent.click(await screen.findByTestId('course-tab-content'))
    await screen.findByTestId('study-lang-en-GB')

    // The shared language selector stays available in the page header on Course Content.
    assert.equal(screen.getAllByRole('combobox', { name: 'Content language' }).length, 1)

    const enPill = screen.getByTestId('study-lang-en-GB')
    const zhPill = screen.getByTestId('study-lang-zh-CN')
    assert.equal(enPill.getAttribute('aria-current'), 'true')
    assert.equal(zhPill.getAttribute('aria-current'), null)
    assert.equal(enPill.tagName, 'SPAN')
    assert.equal(zhPill.tagName, 'SPAN')
    fireEvent.click(zhPill)
    assert.equal(enPill.getAttribute('aria-current'), 'true')
    assert.match(enPill.textContent ?? '', /English.*✓/)
    assert.match(zhPill.textContent ?? '', /Chinese.*!/)

    const videoBtn = screen.getByTestId('study-tab-video')
    const textBtn = screen.getByTestId('study-tab-text')
    assert.match(videoBtn.textContent ?? '', /Video.*✓/)
    assert.match(textBtn.textContent ?? '', /Text.*✓/)

    // Edit EN video LP title so EN becomes dirty, then switch to ZH via top selector
    fireEvent.change(screen.getByTestId('point-title'), { target: { value: 'Dirty EN LP' } })
    fireEvent.change(screen.getByRole('combobox', { name: 'Content language' }), { target: { value: 'zh-CN' } })

    assert.equal(screen.getByTestId('study-lang-zh-CN').getAttribute('aria-current'), 'true')
    assert.match(screen.getByTestId('study-tab-video').textContent ?? '', /Video.*!/)
    assert.match(screen.getByTestId('study-tab-text').textContent ?? '', /Text.*!/)
    await waitFor(() => {
      assert.ok(screen.getByTestId('study-lang-dirty-en-GB'))
    })

    // Switch back via top selector and verify dirty dot disappears on active pill
    fireEvent.change(screen.getByRole('combobox', { name: 'Content language' }), { target: { value: 'en-GB' } })
    assert.equal(screen.getByTestId('study-lang-en-GB').getAttribute('aria-current'), 'true')
    absent(screen.queryByTestId('study-lang-dirty-en-GB'))
  } finally {
    server.restore()
  }
})

test('Bug 3: learning point counts match between left sidebar and right summary chips in TEXT_ONLY and VIDEO_AND_TEXT', async () => {
  // TEXT_ONLY with 2 TEXT LPs
  const textOnly: CourseDetail = structuredClone(complete)
  textOnly.learningMode = 'TEXT_ONLY'
  textOnly.lessons[0].learningPoints.push({
    id: 'tp-2',
    language: 'en-GB',
    code: 'T2',
    title: 'Second heading',
    source: 'TEXT',
    timeSeconds: null,
    sortOrder: 1,
  })
  const server1 = renderEditor(textOnly)
  try {
    fireEvent.click(await screen.findByTestId('course-tab-content'))
    await screen.findByTestId('content-lessons')
    assert.match(screen.getByTestId('content-lessons').textContent ?? '', /2/)
    assert.match(screen.getByTestId('content-detail').textContent ?? '', /Text LPs 2|LPs 2/)
    assert.doesNotMatch(screen.getByTestId('content-lessons').textContent ?? '', /0 LPs/)
  } finally {
    server1.restore()
    cleanup()
  }

  // VIDEO_AND_TEXT with 1 VIDEO LP and 2 TEXT LPs
  const dual: CourseDetail = structuredClone(textOnly)
  dual.learningMode = 'VIDEO_AND_TEXT'
  dual.lessons[0].learningPoints.push({
    id: 'vp-1',
    language: 'en-GB',
    code: 'V1',
    title: 'Video point 1',
    source: 'VIDEO',
    timeSeconds: 10,
    sortOrder: 0,
  })
  const server2 = renderEditor(dual)
  try {
    fireEvent.click(await screen.findByTestId('course-tab-content'))
    await screen.findByTestId('content-lessons')
    const sidebar = screen.getByTestId('content-lessons').textContent ?? ''
    const detail = screen.getByTestId('content-detail').textContent ?? ''
    assert.match(sidebar, /Video LPs 1.*Text LPs 2/)
    assert.match(detail, /Video LPs 1/)
    assert.match(detail, /Text LPs 2/)
  } finally {
    server2.restore()
  }
})

test('Bug 4 & 5: exhibit missing summary, empty readings issue, trigger split, lesson info invalid borders, localized tooltips, and BEYOND_VIDEO_LENGTH live-edit + 0:00', async () => {
  const sample: CourseDetail = structuredClone(complete)
  sample.learningMode = 'VIDEO_AND_TEXT'
  const lesson = sample.lessons[0]
  const en = lesson.localizations.find((row) => row.language === 'en-GB')!
  en.video = { id: 'video-en', originalName: 'demo-en.mp4', size: 123, extension: 'mp4', createdAt: '2026-12-01T00:00:00Z' }
  en.videoAssetId = 'video-en'
  en.videoDurationSeconds = 497
  en.title = ''
  lesson.exhibits = [
    { id: 'ex-1', code: 'E001', type: 'IMAGE', media: null, thumbnail: { id: 'th-1' }, localized: { 'en-GB': { title: 'Exhibit One', description: '' }, 'zh-CN': { title: '展品一', description: '说明' } } },
  ]
  lesson.readings = []
  lesson.learningPoints = [
    { id: 'vp-1', language: 'en-GB', code: 'V1', title: 'VP 1', source: 'VIDEO', timeSeconds: 498, sortOrder: 0 },
  ]
  lesson.triggers = [
    { id: 'tr-1', language: 'en-GB', exhibitId: '', timeSeconds: 10 },
    { id: 'tr-2', language: 'en-GB', exhibitId: 'ex-1', timeSeconds: 500 },
  ]
  const issues: CourseIssue[] = [
    { code: 'REQUIRED', step: 'COURSE_CONTENT', part: 'LESSON_INFO', lessonId: lesson.id, lessonCode: lesson.code, lessonPosition: 1, language: 'en-GB', field: 'title', message: 'Required' },
    { code: 'REQUIRED', step: 'COURSE_CONTENT', part: 'STUDY', lessonId: lesson.id, lessonCode: lesson.code, lessonPosition: 1, field: 'exhibits[E001].media', rowKey: 'E001', message: 'Required' },
    { code: 'REQUIRED', step: 'COURSE_CONTENT', part: 'STUDY', lessonId: lesson.id, lessonCode: lesson.code, lessonPosition: 1, language: 'en-GB', field: 'exhibits[E001].description', rowKey: 'E001', message: 'Required' },
    { code: 'REQUIRED', step: 'COURSE_CONTENT', part: 'STUDY', lessonId: lesson.id, lessonCode: lesson.code, lessonPosition: 1, field: 'readings', message: 'Required' },
    { code: 'BEYOND_VIDEO_LENGTH', step: 'COURSE_CONTENT', part: 'STUDY', lessonId: lesson.id, lessonCode: lesson.code, lessonPosition: 1, language: 'en-GB', field: 'videoLearningPoints[V1].timeSeconds', rowKey: 'V1', message: 'Beyond video length (8:17)' },
    { code: 'CHOOSE_EXHIBIT', step: 'COURSE_CONTENT', part: 'STUDY', lessonId: lesson.id, lessonCode: lesson.code, lessonPosition: 1, language: 'en-GB', field: 'triggers[0].exhibitId', rowKey: '0', message: 'Choose an exhibit' },
    { code: 'BEYOND_VIDEO_LENGTH', step: 'COURSE_CONTENT', part: 'STUDY', lessonId: lesson.id, lessonCode: lesson.code, lessonPosition: 1, language: 'en-GB', field: 'triggers[1].timeSeconds', rowKey: '1', message: 'Beyond video length (8:17)' },
  ]
  sample.completeness.canPublish = false
  sample.completeness.issues = issues
  sample.completeness.steps.content.lessons = [{
    lessonId: lesson.id,
    code: lesson.code,
    position: 1,
    infoComplete: false,
    studyComplete: false,
    understandingComplete: true,
    missing: ['Lesson L001: title is required (en-GB)'],
    issues,
  }]

  const server = renderEditor(sample)
  try {
    fireEvent.click(await screen.findByTestId('course-tab-content'))
    await screen.findByTestId('exhibit-row')

    // Lesson info red border + aria-invalid
    const titleEn = screen.getByTestId('lesson-title-en')
    assert.equal(titleEn.getAttribute('aria-invalid'), 'true')
    assert.equal(titleEn.style.borderColor, 'rgb(180, 35, 24)')

    // Exhibit row inline missing summary + data-issue-row + exhibit-action
    const exhibitRow = screen.getByTestId('exhibit-row')
    assert.equal(exhibitRow.getAttribute('data-issue-row'), 'E001')
    assert.ok(within(exhibitRow).getByTestId('exhibit-action'))
    assert.ok(within(exhibitRow).getByTestId('field-issue').textContent?.trim())

    // Empty readings shows <IssueText>
    const readingCard = screen.getByTestId('add-reading').closest('div[style]')!.parentElement!.parentElement!
    assert.match(within(readingCard).getByTestId('field-issue').textContent ?? '', /Required/)

    // Trigger split: row 0 exhibitId invalid only on select; row 1 timeSeconds invalid only on time input
    const triggerRows = screen.getAllByTestId('trigger-row')
    assert.equal(triggerRows[0].getAttribute('data-issue-row'), '0')
    const select0 = triggerRows[0].querySelector<HTMLSelectElement>('[data-issue-field="exhibitId"]')!
    const time0 = triggerRows[0].querySelector<HTMLInputElement>('[data-issue-field="timeSeconds"]')!
    assert.equal(select0.getAttribute('aria-invalid'), 'true')
    assert.equal(time0.getAttribute('aria-invalid'), null)

    const select1 = triggerRows[1].querySelector<HTMLSelectElement>('[data-issue-field="exhibitId"]')!
    const time1 = triggerRows[1].querySelector<HTMLInputElement>('[data-issue-field="timeSeconds"]')!
    assert.equal(select1.getAttribute('aria-invalid'), null)
    assert.equal(time1.getAttribute('aria-invalid'), 'true')
    assert.match(triggerRows[1].textContent ?? '', /Entered 8:20 exceeds the video length of 8:17/)

    // BEYOND_VIDEO_LENGTH live-edit to 3:00 and 0:00 on video point
    const pointTime = screen.getByTestId('point-time')
    assert.match(screen.getByTestId('point-row').textContent ?? '', /Entered 8:18 exceeds the video length of 8:17/)
    fireEvent.change(pointTime, { target: { value: '3:00' } })
    assert.doesNotMatch(screen.getByTestId('point-row').textContent ?? '', /Entered 3:00 exceeds/)
    assert.match(screen.getByTestId('point-row').textContent ?? '', /3:00/)
    assert.equal(pointTime.getAttribute('aria-invalid'), null)

    fireEvent.change(pointTime, { target: { value: '0:00' } })
    assert.doesNotMatch(screen.getByTestId('point-row').textContent ?? '', /Entered 0:00 exceeds/)
    assert.match(screen.getByTestId('point-row').textContent ?? '', /0:00/)
    assert.doesNotMatch(screen.getByTestId('point-row').textContent ?? '', /—/)
  } finally {
    server.restore()
  }

  cleanup()
  const zhServer = renderEditor(sample, 'zh-CN')
  try {
    const contentTab = await screen.findByTestId('course-tab-content')
    const tabTitle = contentTab.getAttribute('title') ?? ''
    assert.match(tabTitle, /第 1 课|第1课|L001/)
    assert.match(tabTitle, /推荐阅读/)
    assert.doesNotMatch(tabTitle, /Lesson L001/)

    fireEvent.click(contentTab)
    await screen.findByTestId('content-lessons')
    const lessonBtn = within(screen.getByTestId('content-lessons')).getByRole('button', { name: /第一课/ })
    const lessonBtnTitle = lessonBtn.getAttribute('title') ?? ''
    assert.match(lessonBtnTitle, /课时标题/)
    assert.match(lessonBtnTitle, /推荐阅读/)
    assert.doesNotMatch(lessonBtnTitle, /Lesson L001/)

    const studyBtnTitle = screen.getByRole('button', { name: /学习与探索/ }).getAttribute('title') ?? ''
    assert.match(studyBtnTitle, /推荐阅读/)
    assert.match(studyBtnTitle, /课时标题/)
    assert.doesNotMatch(studyBtnTitle, /Lesson L001/)
  } finally {
    zhServer.restore()
  }
})

test('Bug 7: click-to-focus deterministically targets non-text fields, readings, exhibits, triggers, lesson info, empty lessons, and trial rows', async () => {
  const sample: CourseDetail = structuredClone(complete)
  sample.learningMode = 'VIDEO_AND_TEXT'
  sample.trialEnabled = true
  const lesson = sample.lessons[0]
  const en = lesson.localizations.find((row) => row.language === 'en-GB')!
  en.video = { id: 'video-en', originalName: 'demo-en.mp4', size: 123, extension: 'mp4', createdAt: '2026-12-01T00:00:00Z' }
  en.videoAssetId = 'video-en'
  en.videoDurationSeconds = 497
  lesson.exhibits = [
    { id: 'ex-1', code: 'E001', type: 'IMAGE', media: { id: 'm1' }, thumbnail: { id: 't1' }, localized: { 'en-GB': { title: 'Ex1', description: '' }, 'zh-CN': { title: '展品1', description: '描述' } } },
  ]
  lesson.readings = [
    { id: 'r-1', type: 'BOOK', title: 'Book 1', author: '', whyRecommended: 'Good' },
  ]
  lesson.triggers = [{ id: 'tr-1', language: 'en-GB', exhibitId: '', timeSeconds: 10 }]
  lesson.questions = [{ id: 'q-1', code: 'K-0001', question: 'What?', referenceAnswer: '' }]
  const allIssues: CourseIssue[] = [
    { code: 'VIDEO_REQUIRED', step: 'COURSE_CONTENT', part: 'STUDY', lessonId: lesson.id, lessonCode: 'L001', lessonPosition: 1, language: 'zh-CN', field: 'video', message: 'Video is required' },
    { code: 'LEARNING_POINT_REQUIRED', step: 'COURSE_CONTENT', part: 'STUDY', lessonId: lesson.id, lessonCode: 'L001', lessonPosition: 1, language: 'en-GB', field: 'videoLearningPoints', message: 'At least 1 learning point' },
    { code: 'CHOOSE_EXHIBIT', step: 'COURSE_CONTENT', part: 'STUDY', lessonId: lesson.id, lessonCode: 'L001', lessonPosition: 1, language: 'en-GB', field: 'triggers[0].exhibitId', rowKey: '0', message: 'Choose an exhibit' },
    { code: 'TEXT_REQUIRED', step: 'COURSE_CONTENT', part: 'STUDY', lessonId: lesson.id, lessonCode: 'L001', lessonPosition: 1, language: 'en-GB', field: 'text', message: 'Text is required' },
    { code: 'REQUIRED', step: 'COURSE_CONTENT', part: 'STUDY', lessonId: lesson.id, lessonCode: 'L001', lessonPosition: 1, language: 'en-GB', field: 'exhibits[E001].description', rowKey: 'E001', message: 'Required' },
    { code: 'REQUIRED', step: 'COURSE_CONTENT', part: 'STUDY', lessonId: lesson.id, lessonCode: 'L001', lessonPosition: 1, field: 'readings[0].author', rowKey: '0', message: 'Required' },
    { code: 'REQUIRED', step: 'COURSE_CONTENT', part: 'LESSON_INFO', lessonId: lesson.id, lessonCode: 'L001', lessonPosition: 1, language: 'zh-CN', field: 'description', message: 'Required' },
    { code: 'REFERENCE_ANSWER_MISSING', step: 'COURSE_CONTENT', part: 'UNDERSTANDING', lessonId: lesson.id, lessonCode: 'L001', lessonPosition: 1, field: 'knowledge[K-0001].referenceAnswer', rowKey: 'K-0001', message: 'Reference answer missing' },
    { code: 'TRIAL_VIDEO_CUTOFF', step: 'TRIAL', lessonId: lesson.id, lessonCode: 'L001', lessonPosition: 1, field: 'trial.cutoff.video', message: 'Video trial cut-off is required.' },
  ]
  sample.completeness.canPublish = true
  sample.completeness.issues = allIssues

  const server = installFakeServer()
  const id = sample.id
  server.on('GET', `/api/backoffice/courses/${id}`, { data: sample })
  server.on('GET', `/api/backoffice/courses/${id}/trial`, {
    data: {
      enabled: true,
      learningMode: 'VIDEO_AND_TEXT',
      learningLanguages: ['en-GB', 'zh-CN'],
      rows: [{
        lessonId: lesson.id,
        code: lesson.code,
        index: 1,
        title: 'Lesson one',
        videoDurationSeconds: 497,
        inTrial: true,
        videoCutoffSeconds: null,
        textCutoffLearningPointId: null,
        textCutoffCode: null,
        status: 'LOCKED',
        learningPoints: [],
      }],
    },
  })
  server.on('GET', `/api/backoffice/courses/${id}/versions`, { data: [] })
  server.on('GET', `/api/backoffice/courses/${id}/history`, { data: { items: [], total: 0, page: 1, pages: 1 } })
  server.on('GET', '/api/backoffice/courses/categories', { data: [] })
  render(
    <MemoryRouter initialEntries={[`/en-GB/course/${id}`]}>
      <EmployeeContext.Provider value={employee('ADMIN')}>
        <Routes>
          <Route path="/:locale/course/:courseId" element={<CourseEditorPage />} />
        </Routes>
      </EmployeeContext.Provider>
    </MemoryRouter>,
  )
  try {
    const clickIssueAt = async (idx: number, expectedCheck: () => void) => {
      fireEvent.click(await screen.findByTestId('course-tab-versions'))
      await screen.findByTestId('versions-current-draft')
      fireEvent.click(screen.getByTestId('publish-open'))
      const items = screen.getAllByTestId('publish-issue-detail')
      fireEvent.click(items[idx])
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)) })
      expectedCheck()
    }

    const describeEl = (el: Element | null) =>
      el ? `<${el.tagName.toLowerCase()} data-testid="${el.getAttribute('data-testid') ?? ''}" data-issue-field="${el.getAttribute('data-issue-field') ?? ''}">` : 'null'
    const assertFocused = (expected: Element | null, label: string) => {
      assert.ok(expected, `expected target ${label} to exist`)
      assert.equal(describeEl(document.activeElement), describeEl(expected), `focus mismatch for ${label}`)
      assert.ok(document.activeElement === expected, `activeElement identity mismatch for ${label}`)
    }

    await clickIssueAt(0, () => assertFocused(screen.getByTestId('video-upload-trigger'), 'video'))
    await clickIssueAt(1, () => assertFocused(screen.getByTestId('add-point'), 'videoLearningPoints'))
    await clickIssueAt(2, () => assertFocused(screen.getByTestId('trigger-row').querySelector('[data-issue-field="exhibitId"]'), 'triggers[0].exhibitId'))
    await clickIssueAt(3, () => assertFocused(screen.getByTestId('text-editor'), 'text'))
    await clickIssueAt(4, () => assertFocused(screen.getByTestId('exhibit-action'), 'exhibits[E001]'))
    await clickIssueAt(5, () => assertFocused(screen.getByTestId('reading-row').querySelector('[data-issue-field="author"]'), 'readings[0].author'))
    await clickIssueAt(6, () => assertFocused(screen.getByTestId('lesson-desc-zh'), 'description zh'))
    await clickIssueAt(7, () => {
      const row = document.querySelector('[data-issue-row="K-0001"]')
      assert.ok(row)
      assertFocused(row.querySelector('[data-issue-field="referenceAnswer"]'), 'knowledge[K-0001].referenceAnswer')
    })
    await clickIssueAt(8, () => {
      const row = document.querySelector(`[data-trial-lesson="${lesson.id}"]`)
      assert.ok(row)
      assertFocused(row.querySelector('[data-issue-field="trial.cutoff.video"]'), 'trial.cutoff.video')
    })
  } finally {
    server.restore()
  }
})

test('Bug 7: 0 lessons issue focuses add-lesson button and empty readings focuses add-reading button', async () => {
  const emptyLessons: CourseDetail = structuredClone(incomplete)
  emptyLessons.completeness.canPublish = true
  emptyLessons.completeness.issues = [
    { code: 'LESSON_REQUIRED', step: 'COURSE_CONTENT', field: 'lessons', message: 'Add at least 1 lesson.' },
  ]
  const server = renderEditor(emptyLessons)
  try {
    fireEvent.click(await screen.findByTestId('course-tab-versions'))
    await screen.findByTestId('versions-current-draft')
    fireEvent.click(screen.getByTestId('publish-open'))
    fireEvent.click(screen.getByTestId('publish-issue-detail'))
    await screen.findByTestId('add-lesson')
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)) })
    assert.ok(document.activeElement === screen.getByTestId('add-lesson'))
  } finally {
    server.restore()
  }

  cleanup()
  const emptyReadings: CourseDetail = structuredClone(complete)
  const lesson = emptyReadings.lessons[0]
  lesson.readings = []
  emptyReadings.completeness.canPublish = true
  emptyReadings.completeness.issues = [
    { code: 'REQUIRED', step: 'COURSE_CONTENT', part: 'STUDY', lessonId: lesson.id, lessonCode: lesson.code, lessonPosition: 1, field: 'readings', message: 'Add at least 1 reading.' },
  ]
  const readingsServer = renderEditor(emptyReadings)
  try {
    fireEvent.click(await screen.findByTestId('course-tab-versions'))
    await screen.findByTestId('versions-current-draft')
    fireEvent.click(screen.getByTestId('publish-open'))
    fireEvent.click(screen.getByTestId('publish-issue-detail'))
    await screen.findByTestId('add-reading')
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)) })
    assert.ok(document.activeElement === screen.getByTestId('add-reading'))
  } finally {
    readingsServer.restore()
  }
})
