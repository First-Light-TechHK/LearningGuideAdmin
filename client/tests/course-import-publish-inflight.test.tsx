import './support/dom'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test, type TestContext } from 'node:test'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import type { CourseDetail } from '../src/backoffice/contracts/course'
import { EmployeeContext } from '../src/backoffice/employeeSession'
import { CourseEditorPage } from '../src/backoffice/pages/CourseEditorPage'
import { deferred, employee, installFakeServer } from './support/helpdesk-fake'

const click = (id: string) => fireEvent.click(screen.getByTestId(id))

async function editor(t: TestContext) {
  const data: CourseDetail = JSON.parse(readFileSync(new URL('./fixtures/course-completeness-low3.detail.json', import.meta.url), 'utf8'))
  data.id = crypto.randomUUID()
  data.revision = 6
  data.learningMode = 'TEXT_ONLY'
  data.lessons.push({ ...structuredClone(data.lessons[0]), id: crypto.randomUUID(), code: 'L002', sortOrder: 2 })
  const base = '/api/backoffice/courses/' + data.id
  const server = installFakeServer()
  const receipt = deferred<void>()
  const readback = deferred<void>()
  t.after(() => {
    cleanup()
    server.restore()
    receipt.resolve()
    readback.resolve()
    window.sessionStorage.clear()
  })
  const response = (body: unknown) => Response.json({ success: true, data: body }, { headers: { etag: '"r' + data.revision + '"' } })
  server.on('GET', base, async () => {
    if (data.revision === 7) await readback.promise
    return response(data)
  })
  server.on('GET', base + '/trial', { data: { enabled: false, learningMode: data.learningMode, learningLanguages: data.learningLanguages, rows: [] } })
  server.on('GET', base + '/versions', { data: [] })
  server.on('GET', base + '/history', { data: { items: [], total: 0, page: 1, pages: 1 } })
  server.on('GET', '/api/backoffice/courses/categories', { data: [] })
  const stale = { status: 409, error: 'COURSE_STALE', details: { revision: 7, updatedBy: 'emp-1' } }
  server.on('POST', base + '/publish', call => call.ifMatch === '"r7"' ? response({ versionLabel: '1.0' }) : stale)
  server.on('PUT', base + '/information', call => call.ifMatch === '"r7"' ? response(data) : stale)
  render(
    <MemoryRouter initialEntries={['/en-GB/course/' + data.id]}>
      <EmployeeContext.Provider value={employee('ADMIN')}>
        <Routes><Route path="/:locale/course/:courseId" element={<CourseEditorPage />} /></Routes>
      </EmployeeContext.Provider>
    </MemoryRouter>,
  )
  fireEvent.click(await screen.findByTestId('course-tab-content'))
  const writes = () => server.calls.filter(call => call.method !== 'GET').map(call => [call.method, call.path, call.ifMatch])
  return { server, data, base, receipt, readback, response, writes }
}

async function tryPublish() {
  fireEvent.keyDown(document, { key: 'Escape' })
  if (screen.queryByRole('dialog')) return
  click('course-tab-versions')
  const publish = screen.queryByTestId('publish-open')
  if (!publish || publish.hasAttribute('disabled')) return
  fireEvent.click(publish)
  const confirm = within(screen.getByRole('dialog')).getByRole('button', { name: 'Publish' })
  await act(async () => { fireEvent.click(confirm) })
}

test('Escape during readings import cannot publish the previous revision before receipt and readback', async t => {
  const { server, data, base, receipt, readback, response, writes } = await editor(t)
  const path = base + '/readings/import'
  const imported = [['POST', path, '"r6"']]
  server.on('POST', path, async () => {
    data.revision = 7
    data.lessons[0].readings.push({ type: 'BOOK', title: 'Test', author: 'A', whyRecommended: 'B', language: 'en-GB' })
    await receipt.promise
    return response({ rowsRead: 1, added: 1, byLesson: [{ lessonCode: 'L001', added: 1 }], errors: [] })
  })
  click('readings-import-open')
  const dialog = screen.getByRole('dialog')
  const csv = 'Course ID,Lesson ID,Type,Title,Author,Why we recommend it\nC001,L001,Book,Test,A,B'
  fireEvent.change(dialog.querySelector('input[type=file]')!, { target: { files: [new File([csv], 'readings.csv', { type: 'text/csv' })] } })
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Import' })) })
  assert.equal(data.revision, 7)
  await tryPublish()
  assert.deepEqual(writes(), imported)
  await act(async () => { receipt.resolve() })
  assert.equal(server.callsTo('GET', base).length, 2)
  await tryPublish()
  assert.deepEqual(writes(), imported)
  await act(async () => { readback.resolve() })
  assert.deepEqual(writes(), imported)
  await tryPublish()
  assert.deepEqual(writes(), [...imported, ['POST', base + '/publish', '"r7"']])
  assert.ok(!screen.queryByTestId('course-failure'))
})

async function trySaveTitle(title: string) {
  click('course-tab-info')
  const input = screen.queryByTestId('info-title-en')
  if (!input || input.hasAttribute('disabled')) return
  fireEvent.change(input, { target: { value: title } })
  const save = screen.getByRole('button', { name: 'Save' })
  await act(async () => { fireEvent.click(save) })
}

test('a deleted lesson awaiting detail readback cannot race a stale information save', async t => {
  const { server, data, base, readback, response, writes } = await editor(t)
  const path = base + '/lessons/' + data.lessons[0].id
  const removed = [['DELETE', path, '"r6"']]
  server.on('DELETE', path, () => {
    data.lessons.shift()
    data.revision = 7
    return response(data)
  })
  t.mock.method(window, 'confirm', () => true)
  const remove = screen.getByText('Remove', { selector: 'button' })
  await act(async () => { fireEvent.click(remove) })
  assert.equal(data.revision, 7)
  assert.equal(server.callsTo('GET', base).length, 2)
  await trySaveTitle('Edited before readback')
  assert.deepEqual(writes(), removed)
  await act(async () => { readback.resolve() })
  assert.deepEqual(writes(), removed)
  await trySaveTitle('Edited after readback')
  assert.deepEqual(writes(), [...removed, ['PUT', base + '/information', '"r7"']])
  assert.ok(!screen.queryByTestId('course-failure'))
})
