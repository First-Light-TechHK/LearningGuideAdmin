// PRD 12.2：Lesson 列表支持拖拽排序，序号按新顺序自动生成。
// 这里用 CourseEditorPage + 假 BackOffice Server 模拟浏览器原生拖拽事件：
// 拖起某行手柄放到目标行上，应把完整的新顺序提交给 PUT /lessons/reorder，
// 重载后列表顺序与 1..N 序号都来自服务器。
import './support/dom'

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, test } from 'node:test'

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import type { CourseDetail } from '../src/backoffice/contracts/course'
import { EmployeeContext } from '../src/backoffice/employeeSession'
import { CourseEditorPage } from '../src/backoffice/pages/CourseEditorPage'
import { employee, installFakeServer, type FakeServer } from './support/helpdesk-fake'

function threeLessonCourse(): CourseDetail {
  const detail = JSON.parse(readFileSync(new URL('./fixtures/course-completeness-low3.detail.json', import.meta.url), 'utf8')) as CourseDetail
  const base = detail.lessons[0]
  const titles = [
    { en: 'First lesson', zh: '第一课' },
    { en: 'Second lesson', zh: '第二课' },
    { en: 'Third lesson', zh: '第三课' },
  ]
  detail.lessons = titles.map((title, index) => {
    const lesson = structuredClone(base)
    lesson.id = `lesson-${index + 1}`
    lesson.code = `L00${index + 1}`
    lesson.sortOrder = index + 1
    for (const localization of lesson.localizations) {
      localization.lessonId = lesson.id
      localization.title = localization.language === 'zh-CN' ? title.zh : title.en
    }
    return lesson
  })
  return detail
}

type EditorServer = {
  fake: FakeServer
  reorderPath: string
  current: () => CourseDetail
  restore: () => void
}

function installEditorServer(initial: CourseDetail): EditorServer {
  const fake = installFakeServer()
  let current = structuredClone(initial)
  const base = `/api/backoffice/courses/${initial.id}`
  const reorderPath = `${base}/lessons/reorder`

  fake.on('GET', base, () => ({ data: structuredClone(current) }))
  fake.on('GET', `${base}/trial`, {
    data: { enabled: false, learningMode: initial.learningMode, defaultContentLanguage: initial.defaultContentLanguage, learningLanguages: initial.learningLanguages, rows: [] },
  })
  fake.on('GET', `${base}/versions`, { data: [] })
  fake.on('GET', `${base}/history`, { data: { items: [], total: 0, page: 1, pages: 1 } })
  fake.on('GET', '/api/backoffice/courses/categories', { data: [] })
  fake.on('GET', '/api/backoffice/courses/media-limits', {
    data: { imageBytes: 20_000_000, videoBytes: 500_000_000, audioBytes: 10_000_000, pdfBytes: 20_000_000, modelBytes: 25_000_000, chunkSize: 5_000_000 },
  })
  fake.on('PUT', reorderPath, (call) => {
    const { lessonIds } = call.body as { lessonIds: string[] }
    const byId = new Map(current.lessons.map((lesson) => [lesson.id, lesson]))
    const reordered = lessonIds.map((id, index) => {
      const lesson = byId.get(id)
      if (!lesson) throw new Error(`unknown lesson id ${id}`)
      return { ...lesson, sortOrder: index + 1 }
    })
    current = { ...current, revision: (current.revision ?? 0) + 1, lessons: reordered }
    return { data: structuredClone(current) }
  })
  return { fake, reorderPath, current: () => current, restore: () => fake.restore() }
}

let server: EditorServer | null = null

beforeEach(() => {
  window.sessionStorage.clear()
})

afterEach(() => {
  cleanup()
  server?.restore()
  server = null
})

function renderEditor(detail: CourseDetail): EditorServer {
  server = installEditorServer(detail)
  render(
    <MemoryRouter initialEntries={[`/en-GB/course/${detail.id}`]}>
      <EmployeeContext.Provider value={employee('ADMIN')}>
        <Routes>
          <Route path="/:locale/course/:courseId" element={<CourseEditorPage />} />
        </Routes>
      </EmployeeContext.Provider>
    </MemoryRouter>,
  )
  return server
}

const rows = () => screen.getAllByTestId('lesson-row')
const handles = () => screen.getAllByTestId('lesson-drag-handle')
const codes = () => rows().map((row) => row.getAttribute('data-lesson-code'))

test('dragging a lesson onto another row submits the complete new order and reloads the numbering', async () => {
  const editor = renderEditor(threeLessonCourse())
  fireEvent.click(await screen.findByTestId('course-tab-content'))
  await waitFor(() => assert.equal(rows().length, 3))
  assert.deepEqual(codes(), ['L001', 'L002', 'L003'])

  // 拖到自己身上不提交请求。
  fireEvent.dragStart(handles()[2])
  fireEvent.dragOver(rows()[2])
  fireEvent.drop(rows()[2])
  assert.equal(editor.fake.callsTo('PUT', editor.reorderPath).length, 0, 'dropping a lesson on itself must not send a request')

  // 把最后一课拖到第一行。
  fireEvent.dragStart(handles()[2])
  fireEvent.dragOver(rows()[0])
  fireEvent.drop(rows()[0])

  await waitFor(() => assert.equal(editor.fake.callsTo('PUT', editor.reorderPath).length, 1))
  const [reorder] = editor.fake.callsTo('PUT', editor.reorderPath)
  assert.deepEqual(reorder.body, { lessonIds: ['lesson-3', 'lesson-1', 'lesson-2'] }, 'the reorder API receives every lesson id exactly once')

  await waitFor(() => assert.deepEqual(codes(), ['L003', 'L001', 'L002']), 'the list comes back in the server order')
  const labels = rows().map((row) => row.querySelector('button')?.textContent ?? '')
  assert.match(labels[0], /^1\. Third lesson/, 'numbering is regenerated from the new order')
  assert.match(labels[1], /^2\. First lesson/)
  assert.match(labels[2], /^3\. Second lesson/)
})

test('the up/down buttons still reorder lessons after the drag-aware refactor', async () => {
  const editor = renderEditor(threeLessonCourse())
  fireEvent.click(await screen.findByTestId('course-tab-content'))
  await waitFor(() => assert.equal(rows().length, 3))

  // 当前选中第一课，点 ↓ 把它和第二节换位。
  fireEvent.click(screen.getByRole('button', { name: '↓' }))
  await waitFor(() => assert.equal(editor.fake.callsTo('PUT', editor.reorderPath).length, 1))
  const [reorder] = editor.fake.callsTo('PUT', editor.reorderPath)
  assert.deepEqual(reorder.body, { lessonIds: ['lesson-2', 'lesson-1', 'lesson-3'] })
  await waitFor(() => assert.deepEqual(codes(), ['L002', 'L001', 'L003']))
})
