import { acceptStudy } from './support/study-fixture'
import './support/dom'

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, test } from 'node:test'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import type { CourseDetail } from '../src/backoffice/contracts/course'
import { EmployeeContext } from '../src/backoffice/employeeSession'
import { CourseEditorPage } from '../src/backoffice/pages/CourseEditorPage'
import { absent, deferred, employee, installFakeServer, type FakeServer } from './support/helpdesk-fake'

// 保存反馈：成功/失败必须出现在"保存"按钮旁（页面底部），
// 未完成的步骤要能说明缺什么（页签 title + 缺项数），不能只在页面顶部提示。
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const detail = JSON.parse(read('./fixtures/course-completeness-low3.detail.json')) as CourseDetail
const lesson = detail.lessons[0]
const base = `/api/backoffice/courses/${detail.id}`

beforeEach(() => {
  window.sessionStorage.clear()
})

afterEach(cleanup)

function renderEditor(data: CourseDetail, locale = 'en-GB', setup?: (server: FakeServer) => void): FakeServer {
  const server = installFakeServer()
  server.on('GET', base, { data })
  server.on('GET', `${base}/trial`, { data: { enabled: false, learningMode: data.learningMode, learningLanguages: data.learningLanguages, rows: [] } })
  server.on('GET', `${base}/versions`, { data: [] })
  server.on('GET', `${base}/history`, { data: { items: [], total: 0, page: 1, pages: 1 } })
  server.on('GET', '/api/backoffice/courses/categories', { data: [] })
  setup?.(server)
  render(
    <MemoryRouter initialEntries={[`/${locale}/course/${detail.id}`]}>
      <EmployeeContext.Provider value={employee('ADMIN')}>
        <Routes>
          <Route path="/:locale/course/:courseId" element={<CourseEditorPage />} />
        </Routes>
      </EmployeeContext.Provider>
    </MemoryRouter>,
  )
  return server
}

test('Course ID edits keep the slug, preserve input on duplicate and save under the original UUID', async () => {
  const course = { ...structuredClone(detail), code: 'S001', slug: 's001', revision: 0 }
  const server = renderEditor(course)
  const path = base + '/information'
  server.on('PUT', path, call => {
    const { code } = call.body as { code?: string }
    if (code === 'S002') return { status: 409, error: 'COURSE_CODE_DUPLICATE', details: { field: 'code' } }
    if (code) course.code = code
    course.revision++
    return { data: course }
  })
  try {
    const input = await screen.findByTestId('info-course-id') as HTMLInputElement
    const save = screen.getByRole('button', { name: 'Save' })
    assert.equal(input.readOnly, false)
    assert.equal((screen.getByTestId('info-slug') as HTMLInputElement).readOnly, true)
    fireEvent.change(input, { target: { value: '  ' } })
    fireEvent.click(save)
    assert.equal(input.getAttribute('aria-invalid'), 'true')
    assert.equal(server.callsTo('PUT', path).length, 0)
    fireEvent.change(input, { target: { value: ' s002 ' } })
    fireEvent.click(save)
    assert.match((await screen.findByTestId('course-failure')).textContent ?? '', /COURSE_CODE_DUPLICATE/)
    assert.equal(input.value.trim().toUpperCase(), 'S002')
    assert.equal(course.code, 'S001')
    fireEvent.change(input, { target: { value: ' e-008 ' } })
    fireEvent.click(save)
    await waitFor(() => assert.equal(input.value, 'E-008'))
    assert.equal(course.code, 'E-008')
    assert.equal((screen.getByTestId('info-slug') as HTMLInputElement).value, 's001')
    assert.equal(server.callsTo('PUT', path).length, 2)
    for (const { body } of server.callsTo('PUT', path)) assert.ok(!('slug' in (body as object)))
    fireEvent.click(save)
    await waitFor(() => assert.equal(server.callsTo('PUT', path).length, 3))
    assert.ok(!('code' in (server.callsTo('PUT', path)[2].body as object)))
  } finally {
    server.restore()
  }
})

async function openContent(): Promise<void> {
  fireEvent.click(await screen.findByTestId('course-tab-content'))
  await screen.findByRole('button', { name: 'Save' })
}

function allowSaves(server: FakeServer, data: CourseDetail): void {
  server.on('PUT', `${base}/lessons/${lesson.id}/study`, call => acceptStudy(data,call))
}

test('C016: after Save & next, Add uses the returned revision even if response headers disappear', async () => {
  const data = {...structuredClone(detail), code:'C016', lessons:[], revision:0, learningLanguages:['en-GB']}
  const prior = window.prompt
  window.prompt = () => 'Introduction'
  const server = renderEditor(data, 'en-GB', fake => {
    fake.on('GET', base, () => Response.json({success:true, data}, data.revision ? {} : {headers:{etag:'"r0"'}}))
    fake.on('PUT', base + '/information', () => {
      data.revision = 1
      return {data}
    })
    fake.on('POST', base + '/lessons', call => call.ifMatch === '"r1"'
      ? {data:{...data, lessons:[lesson]}}
      : {status:409, error:'COURSE_STALE', details:{revision:1, updatedBy:'emp-1', updatedByName:'Agent Smith'}})
  })
  try {
    fireEvent.click(await screen.findByRole('button',{name:'Save & next'}))
    fireEvent.click(await screen.findByTestId('add-lesson'))
    await waitFor(() => assert.equal(server.callsTo('POST', base + '/lessons').length, 1))
    assert.equal(server.callsTo('POST', base + '/lessons')[0].ifMatch, '"r1"')
    assert.ok(!screen.queryByTestId('course-failure'))
  } finally {
    window.prompt = prior
    server.restore()
  }
})

test('C016: Save & next stays on the form if the detail refresh fails', async () => {
  const server = renderEditor({...structuredClone(detail), lessons:[]})
  try {
    const button = await screen.findByRole('button', {name:'Save & next'})
    server.on('PUT', base + '/information', {data:detail})
    server.on('GET', base, {status:503, error:'INTERNAL_ERROR'})
    fireEvent.click(button)
    const failure = await screen.findByTestId('course-failure')
    assert.match(failure.textContent ?? '', /HTTP 503/)
    assert.ok(!screen.queryByTestId('add-lesson'))
    assert.ok(!button.hasAttribute('disabled'))
    assert.equal(server.callsTo('PUT', base + '/information').length, 1)
  } finally {
    server.restore()
  }
})

test('C016: a second Add cannot race the first and a real conflict preserves the title without retrying', async () => {
  const server = renderEditor({...structuredClone(detail), lessons:[]})
  const hold = deferred<{status:number,error:string,details:Record<string,unknown>}>()
  const prior = window.prompt
  const defaults: (string | undefined)[] = []
  window.prompt = (_message, value) => {
    defaults.push(value)
    return defaults.length === 1 ? 'Introduction' : null
  }
  server.on('POST', base + '/lessons', () => hold.promise)
  try {
    fireEvent.click(await screen.findByTestId('course-tab-content'))
    const add = await screen.findByTestId('add-lesson')
    fireEvent.click(add)
    fireEvent.click(add)
    assert.equal(defaults.length, 1)
    hold.resolve({status:409, error:'COURSE_STALE', details:{revision:2,updatedBy:'emp-1',updatedByName:'Agent Smith'}})
    const alert = await screen.findByTestId('course-failure')
    assert.match(alert.textContent ?? '', /your account/i)
    assert.match(alert.textContent ?? '', /COURSE_STALE/)
    fireEvent.click(screen.getByTestId('course-failure-reload'))
    await waitFor(() => assert.ok(!screen.queryByTestId('course-failure')))
    fireEvent.click(screen.getByTestId('add-lesson'))
    assert.equal(defaults[1], 'Introduction')
    assert.equal(server.callsTo('POST', base + '/lessons').length, 1)
  } finally {
    window.prompt = prior
    server.restore()
  }
})

test('保存成功后，结果出现在保存按钮旁并弹出 toast', async () => {
  const server = renderEditor(detail)
  try {
    allowSaves(server, structuredClone(detail))
    await openContent()
    fireEvent.change(screen.getByTestId('lesson-title-en'), {target:{value:'First persisted title'}})
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    const status = await screen.findByTestId('content-save-status')
    assert.equal(status.getAttribute('data-state'), 'saved')
    assert.match(status.textContent ?? '', /Saved \d{2}:\d{2}/)
    const toast = await screen.findByTestId('course-toast')
    assert.equal(toast.getAttribute('role'), 'status')
    assert.match(toast.textContent ?? '', /Study & Exploration saved/)
  } finally {
    server.restore()
  }
})

test('a lost study acknowledgement shows the actual cause and keeps the same command for recovery', async () => {
  const server = renderEditor(detail)
  const path = `${base}/lessons/${lesson.id}/study`
  try {
    allowSaves(server, structuredClone(detail))
    server.on('PUT', path, { status: 503, error: 'SANDBOX_MAINTENANCE_UNAVAILABLE' })
    await openContent()
    fireEvent.change(screen.getByTestId('lesson-title-en'), { target: { value: 'Unconfirmed title' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      const text = screen.getByTestId('content-save-status').textContent ?? ''
      assert.match(text, /confirm this save/i)
      assert.match(text, /maintenance.*SANDBOX_MAINTENANCE_UNAVAILABLE.*HTTP 503/i)
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => assert.equal(server.callsTo('PUT', path).length, 2))
    const calls = server.callsTo('PUT', path)
    assert.deepEqual(calls[1].body, calls[0].body)
  } finally {
    server.restore()
  }
})

test('保存失败时，错误显示在保存按钮旁并弹出 alert，不用滚到顶部才能看到', async () => {
  const server = renderEditor(detail)
  try {
    allowSaves(server, structuredClone(detail))
    server.on('PUT', `${base}/lessons/${lesson.id}/study`, { status: 400, error: 'VALIDATION_ERROR' })
    await openContent()
    fireEvent.change(screen.getByTestId('lesson-title-en'), {target:{value:'Unconfirmed title'}})
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    const status = await screen.findByTestId('content-save-status')
    assert.equal(status.getAttribute('data-state'), 'error')
    assert.match(status.textContent ?? '', /Study & Exploration could not be saved/)
    const toast = await screen.findByTestId('course-toast')
    assert.equal(toast.getAttribute('role'), 'alert')
    assert.match(toast.textContent ?? '', /Study & Exploration could not be saved/)
  } finally {
    server.restore()
  }
})

test('未完成的步骤在页签上显示缺项数，title 列出具体缺什么', async () => {
  const withIssues: CourseDetail = structuredClone(detail)
  withIssues.completeness.steps.content.complete = false
  withIssues.completeness.issues = [
    {
      code: 'DURATION_UNREADABLE',
      step: 'COURSE_CONTENT',
      part: 'STUDY',
      lessonId: lesson.id,
      lessonCode: lesson.code,
      lessonPosition: 1,
      language: 'en-GB',
      field: 'video.duration',
      message: 'The video length could not be read. Upload the video again.',
    },
  ]
  const server = renderEditor(withIssues)
  try {
    const tab = await screen.findByTestId('course-tab-content')
    assert.equal(tab.getAttribute('data-missing-count'), '1')
    assert.match(tab.getAttribute('title') ?? '', /Video duration/)
    assert.match(tab.getAttribute('title') ?? '', /video length could not be read/i)
    assert.equal(screen.getByTestId('course-tab-missing-content').textContent, '1')
  } finally {
    server.restore()
  }
})

test('Bug 6: 编辑后不显示过期的 Saved 状态，切语言/课时重置 saveStatus，保存后若仍有未完项则诚实提示', async () => {
  const sample: CourseDetail = structuredClone(detail)
  const secondLesson = structuredClone(lesson)
  secondLesson.id = 'lesson-2'
  secondLesson.code = 'L002'
  secondLesson.sortOrder = 2
  sample.lessons.push(secondLesson)
  sample.completeness.issues = [
    {
      code: 'TEXT_REQUIRED',
      step: 'COURSE_CONTENT',
      part: 'STUDY',
      lessonId: lesson.id,
      lessonCode: lesson.code,
      lessonPosition: 1,
      language: 'zh-CN',
      field: 'text',
      message: 'Text is required',
    },
  ]
  const server = renderEditor(sample)
  try {
    allowSaves(server, sample)
    await openContent()

    // Save when other language (zh-CN) still has an issue
    fireEvent.change(screen.getByTestId('lesson-title-en'), {target:{value:'Saved despite remaining issue'}})
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => assert.equal(screen.getByTestId('content-save-status').getAttribute('data-state'), 'saved'))
    const savedText = screen.getByTestId('content-save-status').textContent ?? ''
    assert.match(savedText, /Saved \d{2}:\d{2}/)
    assert.match(savedText, /still need attention/i)

    // Subsequent edit on language-specific text replaces stale green Saved with dirty status
    const editor = document.querySelector<HTMLDivElement>('[data-testid="text-editor"]')!
    editor.innerHTML = '<h1>Edited EN</h1><p>Body</p>'
    fireEvent.input(editor)
    const dirtyStatus = screen.getByTestId('content-save-status')
    assert.equal(dirtyStatus.getAttribute('data-state'), 'dirty')
    assert.match(dirtyStatus.textContent ?? '', /Unsaved changes \(English\)/)
    assert.doesNotMatch(dirtyStatus.textContent ?? '', /Saved \d{2}:\d{2}/)

    // Switching language clears saveStatus (zh-CN is clean) and notes EN dirty draft gently
    fireEvent.change(screen.getByRole('combobox', { name: 'Content language' }), { target: { value: 'zh-CN' } })
    await waitFor(() => {
      const note = screen.queryByTestId('content-other-draft-note')
      assert.ok(note)
      assert.match(note.textContent ?? '', /English/)
    })
    absent(screen.queryByTestId('content-save-status'))

    // Save in zh-CN then switch lesson -> saveStatus resets on lesson change
    fireEvent.change(screen.getByTestId('lesson-title-en'), {target:{value:'Updated from Chinese view'}})
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => assert.equal(screen.getByTestId('content-save-status').getAttribute('data-state'), 'saved'))
    fireEvent.click(screen.getByRole('button', { name: /2\. / }))
    absent(screen.queryByTestId('content-save-status'))
  } finally {
    server.restore()
  }
})

test('Bug 6: 整次保存失败时标题与行编辑均保留，不显示部分成功，并显示本地化行级错误', async () => {
  const sample: CourseDetail = structuredClone(detail)
  sample.learningMode = 'VIDEO_AND_TEXT'
  const en = sample.lessons[0].localizations.find((item) => item.language === 'en-GB')!
  en.video = { id: 'v1', originalName: 'demo.mp4', size: 100, extension: 'mp4' }
  en.videoAssetId = 'v1'
  en.videoDurationSeconds = 300
  sample.lessons[0].learningPoints.push({
    id: 'vp-1',
    language: 'en-GB',
    code: 'V1',
    title: 'Old title',
    source: 'VIDEO',
    timeSeconds: 10,
    sortOrder: 0,
  })
  const server = renderEditor(sample)
  try {
    allowSaves(server, sample)
    const originalTitle = en.title
    server.on('PUT', `${base}/lessons/${lesson.id}/study`, {
      status: 400,
      error: 'INVALID_TIME',
      details: { row: 1, studyField: 'points' },
    })

    await openContent()
    fireEvent.change(screen.getByTestId('lesson-title-en'), { target: { value: 'Updated EN Title' } })
    fireEvent.change(screen.getByTestId('point-time'), { target: { value: 'bad-time' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      const status = screen.getByTestId('content-save-status')
      assert.equal(status.getAttribute('data-state'), 'error')
      assert.doesNotMatch(status.textContent ?? '', /Partially saved/)
      assert.match(status.textContent ?? '', /Study & Exploration could not be saved/)
      assert.match(status.textContent ?? '', /Row 1: enter the time as mm:ss/)
    })
    assert.equal(server.callsTo('GET',base).length,1)
    assert.equal(en.title,originalTitle)
    assert.equal((screen.getByTestId('lesson-title-en') as HTMLInputElement).value, 'Updated EN Title')
    assert.equal((screen.getByTestId('point-time') as HTMLInputElement).value, 'bad-time')
    assert.match(screen.getByTestId('point-row').textContent ?? '', /Row 1: enter the time as mm:ss/)
  } finally {
    server.restore()
  }
})

for (const [locale, loading, error, retry] of [
  ['en-GB', 'Loading…', /This course no longer exists/, 'Try again'],
  ['zh-CN', '加载中…', /课程已不存在/, '重试'],
] as const) {
  test(`course load failure exits the loading state and can recover in ${locale}`, async () => {
    let releaseFailure!: () => void
    const blocked = new Promise<void>((resolve) => { releaseFailure = resolve })
    const server = renderEditor(detail, locale, (routes) => {
      routes.on('GET', base, async () => {
        await blocked
        return { status: 404, error: 'COURSE_NOT_FOUND' }
      })
    })
    try {
      assert.ok(screen.getByText(loading))
      releaseFailure()
      await screen.findByText(error)
      assert.ok(!screen.queryByText(loading), 'Loading must stop after the detail request fails')
      assert.ok(!screen.queryByTestId('course-editor-page'), 'Failure must not expose the editor')
      server.on('GET', base, { data: detail })
      fireEvent.click(screen.getByRole('button', { name: retry }))
      await screen.findByTestId('course-editor-page')
      assert.ok(!screen.queryByText(error), 'Successful retry must clear stale load errors')
      assert.equal(server.callsTo('GET', base).length, 2)
    } finally {
      server.restore()
    }
  })
}

for (const [locale, importLabel, allLessons, submit, close, summaries, invalidCode] of [
  ['en-GB', 'Import ▾', 'Understanding (all lessons)', 'Import', 'Done', ['Imported 0 questions', 'Imported 1 question', 'Imported 2 questions'], /Row 2.*Lesson ID L999/],
  ['zh-CN', '导入 ▾', '理解测试（全部课时）', '导入', '完成', ['已导入 0 题', '已导入 1 题', '已导入 2 题'], /第 2 行.*课时 ID L999/],
] as const) {
  test(`Understanding import shows the precise count and actionable row error in ${locale}`, async () => {
    const server = renderEditor(detail, locale)
    const modal = () => document.querySelector('.modalBackdrop') as HTMLElement
    function buttonWithin(container: ParentNode, name: string) {
      const button = [...container.querySelectorAll('button')].find((item) => item.textContent?.trim() === name)
      assert.ok(button, name)
      return button
    }
    try {
      fireEvent.click(await screen.findByTestId('course-tab-content'))
      for (const [added, summary] of summaries.entries()) {
        server.on('POST', `${base}/understanding/import`, {
          data: { added, errors: added === 0 ? [{ row: 2, message: "Lesson ID L999 doesn't exist" }] : [] },
        })
        fireEvent.click(buttonWithin(document, importLabel))
        fireEvent.click(buttonWithin(document, allLessons))
        const file = new File(['Lesson ID,Type,Question,Reference answer\n'], 'questions.csv', { type: 'text/csv' })
        const picker = modal().querySelector('input[type="file"]')
        assert.ok(picker)
        fireEvent.change(picker, { target: { files: [file] } })
        fireEvent.click(buttonWithin(modal(), submit))
        assert.ok(await screen.findByText(summary))
        if (added === 0) assert.ok(screen.getByText(invalidCode))
        fireEvent.click(buttonWithin(modal(), close))
      }
      assert.equal(server.callsTo('POST', `${base}/understanding/import`).length, 3)
    } finally {
      server.restore()
    }
  })
}
