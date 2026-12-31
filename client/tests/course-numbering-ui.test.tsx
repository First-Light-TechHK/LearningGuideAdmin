import './support/dom'

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, test } from 'node:test'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import type { CourseDetail } from '../src/backoffice/contracts/course'
import { EmployeeContext } from '../src/backoffice/employeeSession'
import { rememberEnvironment } from '../src/backoffice/lib/capabilities'
import { CourseEditorPage } from '../src/backoffice/pages/CourseEditorPage'
import { CourseManagementPage } from '../src/backoffice/pages/CourseManagementPage'
import { employee, installFakeServer, type FakeServer } from './support/helpdesk-fake'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const fixture = () => JSON.parse(read('./fixtures/course-completeness-low3.detail.json')) as CourseDetail
const realPrompt = window.prompt

beforeEach(() => {
  window.sessionStorage.clear()
  rememberEnvironment(null)
})

afterEach(() => {
  cleanup()
  window.prompt = realPrompt
  rememberEnvironment(null)
})

function sandboxCourse(): CourseDetail {
  const detail = fixture()
  detail.code = 'S001'
  const third = detail.lessons[0]
  const one = structuredClone(third)
  third.code = 'S001-L03'
  third.sortOrder = 3
  third.lessonNumber = 3
  for (const localization of third.localizations) {
    if (localization.language === 'en-GB') localization.title = 'Lesson three'
  }
  one.id = 'lesson-one-id'
  one.code = 'S001-L01'
  one.sortOrder = 1
  one.lessonNumber = 1
  for (const localization of one.localizations) {
    if (localization.language === 'en-GB') localization.title = 'Lesson one'
  }
  // Deliberately unsorted: the Sandbox list must follow Lesson Number.
  detail.lessons = [third, one]
  return detail
}

type EditorServer = {
  fake: FakeServer
  current: () => CourseDetail
  setCurrent: (course: CourseDetail) => void
}

function renderEditor(detail: CourseDetail): EditorServer {
  const fake = installFakeServer()
  let current = structuredClone(detail)
  const id = detail.id
  fake.on('GET', `/api/backoffice/courses/${id}`, () => ({ data: structuredClone(current) }))
  fake.on('GET', `/api/backoffice/courses/${id}/trial`, () => ({
    data: { enabled: false, learningMode: current.learningMode, learningLanguages: current.learningLanguages, rows: [] },
  }))
  fake.on('GET', `/api/backoffice/courses/${id}/versions`, { data: [] })
  fake.on('GET', `/api/backoffice/courses/${id}/history`, { data: { items: [], total: 0, page: 1, pages: 1 } })
  fake.on('GET', '/api/backoffice/courses/categories', {
    data: [{ id: detail.categoryId ?? 'cat-science', name: 'Science' }],
  })
  fake.on('GET', '/api/backoffice/courses/media-limits', {
    data: { imageBytes: 20_000_000, videoBytes: 500_000_000, audioBytes: 10_000_000, pdfBytes: 20_000_000, modelBytes: 25_000_000, chunkSize: 5_000_000 },
  })
  render(
    <MemoryRouter initialEntries={[`/en-GB/course/${id}`]}>
      <EmployeeContext.Provider value={employee('ADMIN')}>
        <Routes>
          <Route path="/:locale/course/:courseId" element={<CourseEditorPage />} />
        </Routes>
      </EmployeeContext.Provider>
    </MemoryRouter>,
  )
  return { fake, current: () => current, setCurrent: (course) => { current = course } }
}

async function openContent() {
  fireEvent.click(await screen.findByRole('button', { name: /Course Content/ }))
  await screen.findByTestId('content-root')
}

function stubPrompts(answers: Array<string | null>) {
  let index = 0
  window.prompt = (() => answers[index++] ?? null) as typeof window.prompt
}

test('Sandbox UI sorts and labels lessons by Lesson Number, exposes reorder controls, and creates with lessonNumber', async () => {
  rememberEnvironment({ customLessonNumberingEnabled: true })
  const detail = sandboxCourse()
  const server = renderEditor(detail)
  try {
    server.fake.on('POST', `/api/backoffice/courses/${detail.id}/lessons`, (call) => {
      const body = call.body as { titles: Record<string, string>; lessonNumber?: number }
      const next = structuredClone(server.current())
      const created = structuredClone(next.lessons[0])
      created.id = 'lesson-two-id'
      created.code = `S001-L0${body.lessonNumber}`
      created.sortOrder = body.lessonNumber ?? 0
      created.lessonNumber = body.lessonNumber
      for (const localization of created.localizations) {
        if (localization.language === 'en-GB') localization.title = body.titles['en-GB'] ?? ''
      }
      next.lessons.push(created)
      next.revision += 1
      server.setCurrent(next)
      return { data: structuredClone(next) }
    })
    stubPrompts(['2', 'Lesson two'])
    await openContent()

    const rows = await screen.findAllByTestId('lesson-row')
    assert.match(rows[0].textContent ?? '', /^1\. Lesson one/)
    assert.match(rows[1].textContent ?? '', /^3\. Lesson three/)
    assert.equal(screen.getAllByTestId('lesson-drag-handle').length, rows.length)
    assert.ok(screen.getByTestId('lesson-move-up'))
    assert.ok(screen.getByTestId('lesson-move-down'))
    const saveLessonNumber = screen.getByTestId('save-lesson-number')
    assert.equal(saveLessonNumber.style.whiteSpace, 'nowrap', 'Save Lesson Number must stay on one line')
    assert.equal(saveLessonNumber.style.flexShrink, '0', 'Save Lesson Number must not shrink into wrapped text')

    // Active lesson starts at the first item in the server array (Lesson 3).
    assert.match(screen.getByRole('heading', { level: 2 }).textContent ?? '', /Lesson 3 · Lesson three/)
    assert.equal(screen.getByTestId('lesson-id').getAttribute('value'), 'S001-L03')
    assert.equal(screen.getByTestId('lesson-number-input').getAttribute('value'), '3')
    assert.ok(screen.getByText('Generated from the Course ID and Lesson Number.'))

    fireEvent.click(screen.getByTestId('add-lesson'))
    await waitFor(() => {
      assert.equal(server.fake.callsTo('POST', `/api/backoffice/courses/${detail.id}/lessons`).length, 1)
    })
    const call = server.fake.callsTo('POST', `/api/backoffice/courses/${detail.id}/lessons`)[0]
    assert.deepEqual(call.body, { titles: { 'en-GB': 'Lesson two' }, lessonNumber: 2 })
    await waitFor(() => {
      assert.match(screen.getByRole('heading', { level: 2 }).textContent ?? '', /Lesson 2 · Lesson two/)
    })
  } finally {
    server.fake.restore()
  }
})

test('Sandbox UI saves Lesson Number with If-Match, shows duplicate errors, and refreshes the Lesson ID', async () => {
  rememberEnvironment({ customLessonNumberingEnabled: true })
  const detail = sandboxCourse()
  const lessonId = detail.lessons[0].id
  const server = renderEditor(detail)
  try {
    server.fake.on('PUT', new RegExp(`^/api/backoffice/courses/${detail.id}/lessons/${lessonId}$`), (call) => {
      const body = call.body as { lessonNumber: number }
      if (body.lessonNumber === 1) {
        return { status: 409, error: 'LESSON_NUMBER_DUPLICATE', details: { field: 'lessonNumber' } }
      }
      const next = structuredClone(server.current())
      const lesson = next.lessons.find((item) => item.id === lessonId)!
      lesson.code = `S001-L0${body.lessonNumber}`
      lesson.sortOrder = body.lessonNumber
      lesson.lessonNumber = body.lessonNumber
      next.revision += 1
      server.setCurrent(next)
      return { data: structuredClone(next) }
    })
    await openContent()

    const input = screen.getByTestId('lesson-number-input')
    fireEvent.change(input, { target: { value: '1' } })
    fireEvent.click(screen.getByTestId('save-lesson-number'))
    await waitFor(() => {
      assert.equal(
        screen.getByTestId('lesson-number-error').textContent,
        'This Lesson Number is already used in this course (including deleted lessons). Choose a different number.',
      )
    })
    const failed = server.fake.callsTo('PUT', new RegExp(`lessons/${lessonId}$`))[0]
    assert.deepEqual(failed.body, { lessonNumber: 1 })
    assert.equal(failed.ifMatch, '"r6"')
    assert.equal(screen.getByTestId('lesson-id').getAttribute('value'), 'S001-L03')

    fireEvent.change(screen.getByTestId('lesson-number-input'), { target: { value: '2' } })
    fireEvent.click(screen.getByTestId('save-lesson-number'))
    await waitFor(() => {
      assert.equal(screen.getByTestId('lesson-id').getAttribute('value'), 'S001-L02')
    })
    assert.match(screen.getByRole('heading', { level: 2 }).textContent ?? '', /Lesson 2 · Lesson three/)
    assert.equal(screen.getByTestId('lesson-number-input').getAttribute('value'), '2')
    const saved = server.fake.callsTo('PUT', new RegExp(`lessons/${lessonId}$`))[1]
    assert.deepEqual(saved.body, { lessonNumber: 2 })
    const rows = screen.getAllByTestId('lesson-row')
    assert.match(rows[0].textContent ?? '', /^1\. Lesson one/)
    assert.match(rows[1].textContent ?? '', /^2\. Lesson three/)
  } finally {
    server.fake.restore()
  }
})

test('Without the Sandbox capability the editor keeps old ordering, reorder buttons, hint, and request body', async () => {
  rememberEnvironment({ customLessonNumberingEnabled: false })
  const detail = fixture()
  detail.lessons[0].lessonNumber = 3
  detail.lessons[0].sortOrder = 2
  const server = renderEditor(detail)
  try {
    server.fake.on('POST', `/api/backoffice/courses/${detail.id}/lessons`, () => ({ data: structuredClone(server.current()) }))
    stubPrompts(['New lesson'])
    await openContent()

    assert.ok(screen.getByTestId('lesson-move-up'))
    assert.ok(screen.getByTestId('lesson-move-down'))
    assert.equal(screen.queryByTestId('lesson-number-editor'), null)
    assert.ok(screen.getByText('Assigned automatically; it cannot be changed.'))
    assert.match(screen.getByRole('heading', { level: 2 }).textContent ?? '', /Lesson 2 · /)
    assert.match(screen.getAllByTestId('lesson-row')[0].textContent ?? '', /^2\. /)

    fireEvent.click(screen.getByTestId('add-lesson'))
    await waitFor(() => {
      assert.equal(server.fake.callsTo('POST', `/api/backoffice/courses/${detail.id}/lessons`).length, 1)
    })
    const call = server.fake.callsTo('POST', `/api/backoffice/courses/${detail.id}/lessons`)[0]
    assert.deepEqual(call.body, { titles: { 'en-GB': 'New lesson' } })
  } finally {
    server.fake.restore()
  }
})

test('Sandbox Course Information validates the category prefix and shows duplicate errors', async () => {
  rememberEnvironment({ customLessonNumberingEnabled: true })
  const detail = fixture()
  const server = renderEditor(detail)
  try {
    server.fake.on('PUT', `/api/backoffice/courses/${detail.id}/information`, {
      status: 409,
      error: 'COURSE_CODE_DUPLICATE',
      details: { field: 'code' },
    })
    await screen.findByTestId('info-course-id')

    const codeInput = screen.getByTestId('info-course-id') as HTMLInputElement
    fireEvent.change(codeInput, { target: { value: 'S01' } })
    assert.equal(
      document.getElementById('course-id-error')?.textContent,
      'Course ID must be S followed by 3 digits for Science.',
    )
    // The UA focus ring must not cover the red error border (screenshot A5 invalid format).
    fireEvent.focus(codeInput)
    assert.equal(codeInput.style.outline, 'none', 'error input must suppress the default blue focus ring')
    assert.match(codeInput.style.borderColor, /#b42318|rgb\(180, 35, 24\)/i)
    assert.match(codeInput.style.boxShadow, /rgba\(180,\s*35,\s*24,\s*0\.12\)/)
    fireEvent.blur(codeInput)
    assert.equal(codeInput.style.outline, 'none', 'error border stays red and unringed when blurred')
    assert.equal(codeInput.style.boxShadow, '', 'error glow is only shown while focused')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    assert.equal(server.fake.callsTo('PUT', `/api/backoffice/courses/${detail.id}/information`).length, 0)

    fireEvent.change(codeInput, { target: { value: 'S002' } })
    assert.equal(document.getElementById('course-id-error'), null)
    assert.equal(codeInput.style.outline, '', 'valid input returns to the default focus style')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      assert.equal(server.fake.callsTo('PUT', `/api/backoffice/courses/${detail.id}/information`).length, 1)
    })
    await waitFor(() => {
      assert.equal(
        document.getElementById('course-id-error')?.textContent,
        'This Course ID is already in use. Choose a different ID.',
      )
    })
  } finally {
    server.fake.restore()
  }
})

test('Create course dialog asks next-code with categoryId and refreshes when the category changes in Sandbox', async () => {
  rememberEnvironment({ customLessonNumberingEnabled: true })
  const fake = installFakeServer()
  try {
    fake.on('GET', '/api/backoffice/courses', { data: { courses: [], total: 0, page: 1, pageSize: 10, pages: 0 } })
    fake.on('GET', '/api/backoffice/courses/categories', {
      data: [{ id: 'cat-science', name: 'Science' }, { id: 'cat-society', name: 'Society' }],
    })
    fake.on('GET', '/api/backoffice/courses/next-code', (call) => ({
      data: { code: call.query.get('categoryId') === 'cat-science' ? 'S001' : 'C001' },
    }))
    render(
      <MemoryRouter initialEntries={['/en-GB/course']}>
        <EmployeeContext.Provider value={employee('ADMIN')}>
          <Routes>
            <Route path="/:locale/course" element={<CourseManagementPage />} />
          </Routes>
        </EmployeeContext.Provider>
      </MemoryRouter>,
    )
    fireEvent.click(await screen.findByRole('button', { name: /Create course/ }))
    const dialog = await screen.findByRole('dialog')
    assert.equal(fake.callsTo('GET', '/api/backoffice/courses/next-code').length, 0)
    assert.equal(
      within(dialog).getByTestId('create-course-id').getAttribute('value'),
      'Select a category',
      'without a category the Sandbox preview must not stay on Loading…',
    )
    const select = dialog.querySelector<HTMLSelectElement>('select[required]')
    assert.ok(select, 'category select should be rendered')
    fireEvent.change(select, { target: { value: 'cat-science' } })
    await waitFor(() => {
      const calls = fake.callsTo('GET', '/api/backoffice/courses/next-code')
      assert.equal(calls.length, 1)
      assert.equal(calls[0].query.get('categoryId'), 'cat-science')
    })
    await waitFor(() => {
      assert.equal(within(dialog).getByTestId('create-course-id').getAttribute('value'), 'S001')
    })
    fireEvent.change(select, { target: { value: 'cat-society' } })
    await waitFor(() => {
      const calls = fake.callsTo('GET', '/api/backoffice/courses/next-code')
      assert.equal(calls.length, 2)
      assert.equal(calls[1].query.get('categoryId'), 'cat-society')
    })
    await waitFor(() => {
      assert.equal(within(dialog).getByTestId('create-course-id').getAttribute('value'), 'C001')
    })
  } finally {
    fake.restore()
  }
})

test('Without the Sandbox capability the create dialog keeps the original one-time next-code request', async () => {
  rememberEnvironment({ customLessonNumberingEnabled: false })
  const fake = installFakeServer()
  try {
    fake.on('GET', '/api/backoffice/courses', { data: { courses: [], total: 0, page: 1, pageSize: 10, pages: 0 } })
    fake.on('GET', '/api/backoffice/courses/categories', {
      data: [{ id: 'cat-science', name: 'Science' }],
    })
    fake.on('GET', '/api/backoffice/courses/next-code', { data: { code: 'C001' } })
    render(
      <MemoryRouter initialEntries={['/en-GB/course']}>
        <EmployeeContext.Provider value={employee('ADMIN')}>
          <Routes>
            <Route path="/:locale/course" element={<CourseManagementPage />} />
          </Routes>
        </EmployeeContext.Provider>
      </MemoryRouter>,
    )
    fireEvent.click(await screen.findByRole('button', { name: /Create course/ }))
    const dialog = await screen.findByRole('dialog')
    await waitFor(() => {
      assert.equal(fake.callsTo('GET', '/api/backoffice/courses/next-code').length, 1)
    })
    const first = fake.callsTo('GET', '/api/backoffice/courses/next-code')[0]
    assert.equal(first.query.get('categoryId'), null)
    assert.equal(within(dialog).getByTestId('create-course-id').getAttribute('value'), 'C001')
    const select = dialog.querySelector<HTMLSelectElement>('select[required]')
    assert.ok(select, 'category select should be rendered')
    fireEvent.change(select, { target: { value: 'cat-science' } })
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(fake.callsTo('GET', '/api/backoffice/courses/next-code').length, 1)
    assert.equal(within(dialog).getByTestId('create-course-id').getAttribute('value'), 'C001')
  } finally {
    fake.restore()
  }
})
