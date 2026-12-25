// PRD 12.2：Lesson 列表支持拖拽排序；非 Sandbox 与 Sandbox 都把 Lesson ID/编号跟着新顺序重排。
// 这里用 CourseEditorPage + 假 BackOffice Server 模拟浏览器原生拖拽事件：
// 拖起某行手柄放到目标行上，应把完整的新顺序提交给 PUT /lessons/reorder，
// 重载后列表顺序、列表序号、Lesson ID 与详情标题都来自服务器。
import './support/dom'

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, test } from 'node:test'

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import type { CourseDetail } from '../src/backoffice/contracts/course'
import { EmployeeContext } from '../src/backoffice/employeeSession'
import { rememberEnvironment } from '../src/backoffice/lib/capabilities'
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
    lesson.lessonNumber = index + 1
    for (const localization of lesson.localizations) {
      localization.lessonId = lesson.id
      localization.title = localization.language === 'zh-CN' ? title.zh : title.en
    }
    return lesson
  })
  return detail
}

function sandboxThreeLessonCourse(): CourseDetail {
  const detail = threeLessonCourse()
  detail.code = 'S001'
  for (const [index, lesson] of detail.lessons.entries()) {
    lesson.code = `S001-L0${index + 1}`
    lesson.sortOrder = index + 1
    lesson.lessonNumber = index + 1
  }
  return detail
}

type EditorServer = {
  fake: FakeServer
  reorderPath: string
  current: () => CourseDetail
  restore: () => void
  setReorderNoop: (value: boolean) => void
}

function installEditorServer(initial: CourseDetail, sandbox: boolean): EditorServer {
  const fake = installFakeServer()
  let current = structuredClone(initial)
  let reorderNoop = false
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
    // 同顺序且编号已对齐时服务端不升 revision，直接返回当前详情。
    if (reorderNoop) return { data: structuredClone(current) }
    const { lessonIds } = call.body as { lessonIds: string[] }
    const byId = new Map(current.lessons.map((lesson) => [lesson.id, lesson]))
    if (sandbox) {
      const active = [...current.lessons].sort((a, b) => (a.lessonNumber ?? 0) - (b.lessonNumber ?? 0))
      const slots = active.map((lesson) => lesson.lessonNumber ?? 0)
      const reordered = lessonIds.map((id, index) => {
        const lesson = byId.get(id)
        if (!lesson) throw new Error(`unknown lesson id ${id}`)
        const number = slots[index]
        return { ...lesson, lessonNumber: number, code: `S001-L${String(number).padStart(2, '0')}`, sortOrder: number }
      })
      current = { ...current, revision: (current.revision ?? 0) + 1, lessons: reordered }
      return { data: structuredClone(current) }
    }
    const active = [...current.lessons].sort((a, b) => a.sortOrder - b.sortOrder)
    const slotCodes = active.map((lesson) => lesson.code)
    const reordered = lessonIds.map((id, index) => {
      const lesson = byId.get(id)
      if (!lesson) throw new Error(`unknown lesson id ${id}`)
      return { ...lesson, code: slotCodes[index], sortOrder: index + 1, lessonNumber: index + 1 }
    })
    current = { ...current, revision: (current.revision ?? 0) + 1, lessons: reordered }
    return { data: structuredClone(current) }
  })
  return {
    fake,
    reorderPath,
    current: () => current,
    restore: () => fake.restore(),
    setReorderNoop: (value: boolean) => { reorderNoop = value },
  }
}

let server: EditorServer | null = null

beforeEach(() => {
  window.sessionStorage.clear()
  rememberEnvironment(null)
})

afterEach(() => {
  cleanup()
  server?.restore()
  server = null
  rememberEnvironment(null)
})

function renderEditor(detail: CourseDetail, sandbox = false): EditorServer {
  server = installEditorServer(detail, sandbox)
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
const ids = () => rows().map((row) => row.getAttribute('data-lesson-id'))
const labels = () => rows().map((row) => row.querySelector('button')?.textContent ?? '')

test('dragging a lesson onto another row submits the complete new order and reassigns Lesson IDs outside Sandbox', async () => {
  const editor = renderEditor(threeLessonCourse())
  fireEvent.click(await screen.findByTestId('course-tab-content'))
  await waitFor(() => assert.equal(rows().length, 3))
  assert.deepEqual(ids(), ['lesson-1', 'lesson-2', 'lesson-3'])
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

  await waitFor(() => assert.deepEqual(ids(), ['lesson-3', 'lesson-1', 'lesson-2']), 'the list comes back in the server order')
  await waitFor(() => assert.deepEqual(codes(), ['L001', 'L002', 'L003']), 'Lesson IDs follow the new slot order')
  const rowLabels = labels()
  assert.match(rowLabels[0], /^1\. Third lesson/, 'numbering is regenerated from the new order')
  assert.match(rowLabels[1], /^2\. First lesson/)
  assert.match(rowLabels[2], /^3\. Second lesson/)

  // 原来选中的 lesson-1 现在排第 2，详情标题与 Lesson ID 输入框同步刷新。
  assert.match(screen.getByRole('heading', { level: 2 }).textContent ?? '', /Lesson 2 · First lesson/)
  assert.equal(screen.getByTestId('lesson-id').getAttribute('value'), 'L002')
})

test('the up/down buttons still reorder lessons and realign Lesson IDs after the drag-aware refactor', async () => {
  const editor = renderEditor(threeLessonCourse())
  fireEvent.click(await screen.findByTestId('course-tab-content'))
  await waitFor(() => assert.equal(rows().length, 3))

  // 当前选中第一课，点 ↓ 把它和第二节换位。
  fireEvent.click(screen.getByRole('button', { name: '↓' }))
  await waitFor(() => assert.equal(editor.fake.callsTo('PUT', editor.reorderPath).length, 1))
  const [reorder] = editor.fake.callsTo('PUT', editor.reorderPath)
  assert.deepEqual(reorder.body, { lessonIds: ['lesson-2', 'lesson-1', 'lesson-3'] })
  await waitFor(() => assert.deepEqual(ids(), ['lesson-2', 'lesson-1', 'lesson-3']))
  await waitFor(() => assert.deepEqual(codes(), ['L001', 'L002', 'L003']))
  assert.match(labels()[0], /^1\. Second lesson/)
  assert.match(labels()[1], /^2\. First lesson/)
  assert.match(screen.getByRole('heading', { level: 2 }).textContent ?? '', /Lesson 2 · First lesson/)
  assert.equal(screen.getByTestId('lesson-id').getAttribute('value'), 'L002')
})

test('a reorder that leaves the revision unchanged does not lock the editor in review, and later moves still commit', async () => {
  const editor = renderEditor(threeLessonCourse())
  fireEvent.click(await screen.findByTestId('course-tab-content'))
  await waitFor(() => assert.equal(rows().length, 3))

  // 服务端判定为 no-op：返回当前详情，revision 不前进。
  editor.setReorderNoop(true)
  fireEvent.dragStart(handles()[2])
  fireEvent.dragOver(rows()[0])
  fireEvent.drop(rows()[0])
  await waitFor(() => assert.equal(editor.fake.callsTo('PUT', editor.reorderPath).length, 1))

  // 没有 revision 前进就不该确认写入：不挂待复核态，Versions 入口保持可用。
  await waitFor(() => assert.equal(screen.queryByTestId('course-publication-guard'), null))
  assert.equal(screen.getByTestId('course-tab-versions').hasAttribute('disabled'), false)
  assert.equal(screen.getByText(/Go to Versions/, { selector: 'button' }).hasAttribute('disabled'), false)
  assert.deepEqual(ids(), ['lesson-1', 'lesson-2', 'lesson-3'])

  // 之后 ↑↓ 仍能正常提交并接受新 revision 的详情。
  editor.setReorderNoop(false)
  fireEvent.click(screen.getByTestId('lesson-move-down'))
  await waitFor(() => assert.equal(editor.fake.callsTo('PUT', editor.reorderPath).length, 2))
  assert.deepEqual(editor.fake.callsTo('PUT', editor.reorderPath)[1].body, { lessonIds: ['lesson-2', 'lesson-1', 'lesson-3'] })
  await waitFor(() => assert.deepEqual(ids(), ['lesson-2', 'lesson-1', 'lesson-3']))
  await waitFor(() => assert.deepEqual(codes(), ['L001', 'L002', 'L003']))
  await waitFor(() => assert.equal(screen.queryByTestId('course-publication-guard'), null))
  assert.match(screen.getByRole('heading', { level: 2 }).textContent ?? '', /Lesson 2 · First lesson/)
  assert.equal(screen.getByTestId('lesson-id').getAttribute('value'), 'L002')
})

test('Sandbox exposes drag and up/down reorder, rotates Lesson Numbers and Lesson IDs, and keeps the Lesson Number editor', async () => {
  rememberEnvironment({ customLessonNumberingEnabled: true })
  const editor = renderEditor(sandboxThreeLessonCourse(), true)
  fireEvent.click(await screen.findByTestId('course-tab-content'))
  await waitFor(() => assert.equal(rows().length, 3))
  assert.equal(handles().length, 3, 'Sandbox renders a drag handle on every row')
  assert.ok(screen.getByTestId('lesson-move-up'))
  assert.ok(screen.getByTestId('lesson-move-down'))
  assert.ok(screen.getByTestId('lesson-number-editor'))
  assert.deepEqual(codes(), ['S001-L01', 'S001-L02', 'S001-L03'])
  assert.match(labels()[0], /^1\. First lesson/)

  // 拖到自己身上不提交请求。
  fireEvent.dragStart(handles()[2])
  fireEvent.dragOver(rows()[2])
  fireEvent.drop(rows()[2])
  assert.equal(editor.fake.callsTo('PUT', editor.reorderPath).length, 0)

  // 把最后一课拖到第一行：槽位 1,2,3 按新顺序重新分配。
  fireEvent.dragStart(handles()[2])
  fireEvent.dragOver(rows()[0])
  fireEvent.drop(rows()[0])
  await waitFor(() => assert.equal(editor.fake.callsTo('PUT', editor.reorderPath).length, 1))
  const [reorder] = editor.fake.callsTo('PUT', editor.reorderPath)
  assert.deepEqual(reorder.body, { lessonIds: ['lesson-3', 'lesson-1', 'lesson-2'] })
  await waitFor(() => assert.deepEqual(ids(), ['lesson-3', 'lesson-1', 'lesson-2']))
  await waitFor(() => assert.deepEqual(codes(), ['S001-L01', 'S001-L02', 'S001-L03']))
  assert.match(labels()[0], /^1\. Third lesson/)
  assert.match(labels()[1], /^2\. First lesson/)
  assert.match(labels()[2], /^3\. Second lesson/)
  assert.match(screen.getByRole('heading', { level: 2 }).textContent ?? '', /Lesson 2 · First lesson/)
  assert.equal(screen.getByTestId('lesson-id').getAttribute('value'), 'S001-L02')
  assert.equal(screen.getByTestId('lesson-number-input').getAttribute('value'), '2')
  assert.ok(screen.getByTestId('lesson-number-editor'), 'Lesson Number editing remains available in Sandbox')

  // ↑↓ 走同一个 reorder 接口；当前选中的 lesson-1 再往下移一位。
  fireEvent.click(screen.getByTestId('lesson-move-down'))
  await waitFor(() => assert.equal(editor.fake.callsTo('PUT', editor.reorderPath).length, 2))
  const down = editor.fake.callsTo('PUT', editor.reorderPath)[1]
  assert.deepEqual(down.body, { lessonIds: ['lesson-3', 'lesson-2', 'lesson-1'] })
  await waitFor(() => assert.deepEqual(ids(), ['lesson-3', 'lesson-2', 'lesson-1']))
  await waitFor(() => assert.deepEqual(codes(), ['S001-L01', 'S001-L02', 'S001-L03']))
  assert.match(labels()[0], /^1\. Third lesson/)
  assert.match(labels()[1], /^2\. Second lesson/)
  assert.match(labels()[2], /^3\. First lesson/)
  assert.match(screen.getByRole('heading', { level: 2 }).textContent ?? '', /Lesson 3 · First lesson/)
  assert.equal(screen.getByTestId('lesson-id').getAttribute('value'), 'S001-L03')
  assert.equal(screen.getByTestId('lesson-number-input').getAttribute('value'), '3')
})
