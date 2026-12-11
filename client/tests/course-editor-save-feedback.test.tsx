import './support/dom'

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, test } from 'node:test'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import type { CourseDetail } from '../src/backoffice/contracts/course'
import { EmployeeContext } from '../src/backoffice/employeeSession'
import { CourseEditorPage } from '../src/backoffice/pages/CourseEditorPage'
import { absent, employee, installFakeServer, type FakeServer } from './support/helpdesk-fake'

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

async function openContent(): Promise<void> {
  fireEvent.click(await screen.findByTestId('course-tab-content'))
  await screen.findByRole('button', { name: 'Save' })
}

function allowSaves(server: FakeServer, data: CourseDetail): void {
  server.on('PUT', `${base}/lessons/${lesson.id}`, { data })
  server.on('PUT', `${base}/lessons/${lesson.id}/learning-points`, { data: { points: [] } })
  server.on('PUT', `${base}/lessons/${lesson.id}/triggers`, { data: {} })
  server.on('PUT', `${base}/lessons/${lesson.id}/readings`, { data: { readings: [] } })
}

test('保存成功后，结果出现在保存按钮旁并弹出 toast', async () => {
  const server = renderEditor(detail)
  try {
    allowSaves(server, detail)
    await openContent()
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

test('保存失败时，错误显示在保存按钮旁并弹出 alert，不用滚到顶部才能看到', async () => {
  const server = renderEditor(detail)
  try {
    allowSaves(server, detail)
    server.on('PUT', `${base}/lessons/${lesson.id}`, { status: 400, error: 'VALIDATION_ERROR' })
    await openContent()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    const status = await screen.findByTestId('content-save-status')
    assert.equal(status.getAttribute('data-state'), 'error')
    assert.match(status.textContent ?? '', /Lesson info could not be saved/)
    const toast = await screen.findByTestId('course-toast')
    assert.equal(toast.getAttribute('role'), 'alert')
    assert.match(toast.textContent ?? '', /Lesson info could not be saved/)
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
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => assert.equal(screen.getByTestId('content-save-status').getAttribute('data-state'), 'saved'))
    fireEvent.click(screen.getByRole('button', { name: /2\. / }))
    absent(screen.queryByTestId('content-save-status'))
  } finally {
    server.restore()
  }
})

test('Bug 6: 部分保存失败时列出已保存部分与本地化错误原因，且重载后保留行级错误与未保存输入', async () => {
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
    server.on('PUT', `${base}/lessons/${lesson.id}`, (call) => {
      const body = call.body as { language: string; title?: string; textHtml?: string }
      const loc = sample.lessons[0].localizations.find((item) => item.language === body.language)
      if (loc) {
        if (body.title !== undefined) loc.title = body.title
        if (body.textHtml !== undefined) loc.textHtml = body.textHtml
      }
      return { data: structuredClone(sample) }
    })
    server.on('PUT', `${base}/lessons/${lesson.id}/learning-points`, {
      status: 400,
      error: 'INVALID_TIME',
      details: { row: 1 },
    })

    await openContent()
    fireEvent.change(screen.getByTestId('lesson-title-en'), { target: { value: 'Updated EN Title' } })
    fireEvent.change(screen.getByTestId('point-time'), { target: { value: 'bad-time' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      const status = screen.getByTestId('content-save-status')
      assert.equal(status.getAttribute('data-state'), 'error')
      assert.match(status.textContent ?? '', /Partially saved/)
      assert.match(status.textContent ?? '', /Lesson info/)
      assert.match(status.textContent ?? '', /Text/)
      assert.match(status.textContent ?? '', /Row 1: enter the time as mm:ss/)
    })
    // Wait until reload completed and verify row error and user input survived reload!
    await waitFor(() => assert.ok(server.callsTo('GET', base).length >= 2))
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
