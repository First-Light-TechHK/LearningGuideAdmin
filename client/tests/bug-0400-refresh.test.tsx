import './support/dom'

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, test } from 'node:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import type { CourseDetail, TrialSettings } from '../src/backoffice/contracts/course'
import { EmployeeContext } from '../src/backoffice/employeeSession'
import { CourseEditorPage } from '../src/backoffice/pages/CourseEditorPage'
import { employee, installFakeServer, type FakeServer } from './support/helpdesk-fake'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const baseDetail = JSON.parse(read('./fixtures/course-completeness-low3.detail.json')) as CourseDetail

beforeEach(() => window.sessionStorage.clear())
afterEach(cleanup)

function renderEditorWithTrial(detail: CourseDetail, trial: TrialSettings): FakeServer {
  const server = installFakeServer()
  const id = detail.id
  server.on('GET', `/api/backoffice/courses/${id}`, { data: detail })
  server.on('GET', `/api/backoffice/courses/${id}/trial`, { data: trial })
  server.on('GET', `/api/backoffice/courses/${id}/versions`, { data: [] })
  server.on('GET', `/api/backoffice/courses/${id}/history`, { data: { items: [], total: 0, page: 1, pages: 1 } })
  server.on('GET', '/api/backoffice/courses/categories', { data: [] })
  render(
    <MemoryRouter initialEntries={[`/en-GB/course/${id}`]}>
      <EmployeeContext.Provider value={employee('ADMIN')}>
        <Routes><Route path="/:locale/course/:courseId" element={<CourseEditorPage />} /></Routes>
      </EmployeeContext.Provider>
    </MemoryRouter>,
  )
  return server
}

test('BUG-0400: keep partial upload and refresh outcomes clear through recovery', { timeout: 8_000 }, async () => {
  const detail = structuredClone(baseDetail)
  detail.lessons[0].exhibits = []
  detail.lessons.push({ ...structuredClone(detail.lessons[0]), id: 'lesson-2', code: 'L002', sortOrder: 2 })
  const trial: TrialSettings = { enabled: false, learningMode: detail.learningMode, learningLanguages: detail.learningLanguages, defaultContentLanguage: detail.defaultContentLanguage, rows: [] }
  const OriginalXHR = globalThis.XMLHttpRequest
  class FakeXHR {
    status = 201
    statusText = 'Created'
    responseText = JSON.stringify({ success: true, data: { id: 'uploaded-img', kind: 'IMAGE', originalName: 'test.png' } })
    upload = { onprogress: null }
    onload: (() => void) | null = null
    open() {}
    abort() {}
    getResponseHeader() { return null }
    send() { setTimeout(() => this.onload?.(), 0) }
  }
  Object.defineProperty(globalThis, 'XMLHttpRequest', { configurable: true, writable: true, value: FakeXHR })
  const server = renderEditorWithTrial(detail, trial)
  try {
    fireEvent.click(await screen.findByTestId('course-tab-content'))
    const base = `/api/backoffice/courses/${detail.id}`
    const lesson = `${base}/lessons/${detail.lessons[0].id}`
    server.on('POST', `${lesson}/exhibits`, () =>
      server.callsTo('POST', `${lesson}/exhibits`).length === 1
        ? { status: 201, data: { id: 'created-exhibit', mediaAssetId: 'uploaded-img', thumbnailAssetId: 'uploaded-img' } }
        : { status: 500, error: 'FAILED_EXHIBIT_WRITE' },
    )
    server.on('GET', base, { status: 503, error: 'SERVICE_UNAVAILABLE' })
    const file = new File([new Uint8Array([137, 80, 78, 71])], 'test.png', { type: 'image/png' })
    fireEvent.change(document.querySelector('input[type="file"][multiple]'), { target: { files: [file, new File([1], 'failed.png', { type: 'image/png' })] } })

    const savedNotice = await screen.findByTestId('exhibit-upload-saved')
    const toast = await screen.findByTestId('course-toast')
    assert.match(savedNotice.textContent ?? '', /saved|不要重复上传/i)
    assert.ok(screen.queryByTestId('course-failure'), 'the failed detail refresh must remain visible')
    assert.match(document.body.textContent ?? '', /reload|重新加载/i)
    assert.match(screen.getByTestId('exhibit-upload-saved').textContent ?? '', /saved|不要重复上传/i)
    assert.doesNotMatch(toast.textContent ?? '', /click Complete to finish details/i)
    assert.ok(screen.getByRole('button', { name: 'Reload' }))
    assert.match(document.body.textContent ?? '', /failed[.]png/)
    assert.equal(server.callsTo('POST', `${lesson}/exhibits`).length, 2)
    assert.equal(server.callsTo('GET', base).length, 2)

    const lessons = screen.getByTestId('content-lessons')
    const lessonButtons = Array.from(lessons.querySelectorAll('button'))
    const secondLesson = lessonButtons.find((button) => button.textContent?.trim().startsWith('2.'))
    assert.ok(secondLesson)
    fireEvent.click(secondLesson)
    assert.equal((screen.getByTestId('lesson-id') as HTMLInputElement).value, 'L002')
    assert.equal(Boolean(screen.queryByTestId('exhibit-upload-saved')), false, 'upload message is hidden on another lesson')
    fireEvent.click(lessonButtons.find((button) => button.textContent?.trim().startsWith('1.'))!)
    assert.ok(screen.queryByTestId('exhibit-upload-saved'), 'message remains attached to the lesson that received the upload')

    const refreshed = structuredClone(detail)
    refreshed.lessons[0].exhibits = [{ id: 'created-exhibit', code: 'E001', type: 'IMAGE', localized: { 'en-GB': { title: 'Recovered exhibit' } }, media: { id: 'uploaded-img' }, thumbnail: null }]
    server.on('GET', base, { data: refreshed })
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }))
    const exhibit = await screen.findByTestId('exhibit-row')
    assert.match(exhibit.textContent ?? '', /Recovered exhibit/)
    assert.equal(screen.queryByTestId('course-failure'), null)
    assert.equal(Boolean(screen.queryByTestId('exhibit-upload-saved')), false, 'successful manual Reload clears the stale-list instruction')
    assert.equal(server.callsTo('POST', `${lesson}/exhibits`).length, 2)
    assert.equal(server.callsTo('GET', base).length, 3)
  } finally {
    Object.defineProperty(globalThis, 'XMLHttpRequest', { configurable: true, writable: true, value: OriginalXHR })
    server.restore()
  }
})
