import './support/dom'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import type { CourseDetail } from '../src/backoffice/contracts/course'
import { EmployeeContext } from '../src/backoffice/employeeSession'
import { CourseEditorPage } from '../src/backoffice/pages/CourseEditorPage'
import { deferred, employee, installFakeServer } from './support/helpdesk-fake'

test('Reload cannot lend an unseen revision to a still-visible information form while history is pending', async () => {
  const data: CourseDetail = JSON.parse(readFileSync(new URL('./fixtures/course-completeness-low3.detail.json', import.meta.url), 'utf8'))
  data.revision = 0
  const base = '/api/backoffice/courses/' + data.id
  const english = data.localizations.find(row => row.language === 'en-GB')!
  const history = { data: { items: [], total: 0, page: 1, pages: 1 } }
  const heldHistory = deferred<typeof history>()
  const server = installFakeServer()
  const writes: Array<{ tag?: string; title: string; overview: string }> = []
  server.on('GET', base, { data })
  server.on('GET', base + '/trial', { data: { enabled: false, learningMode: data.learningMode, learningLanguages: data.learningLanguages, rows: [] } })
  server.on('GET', base + '/versions', { data: [] })
  server.on('GET', base + '/history', history)
  server.on('GET', '/api/backoffice/courses/categories', { data: [] })
  server.on('PUT', base + '/information', call => {
    const { localizations } = call.body as { localizations: Record<string, { title: string; overview: string }> }
    const { title, overview } = localizations['en-GB']
    writes.push({ tag: call.ifMatch, title, overview })
    if (call.ifMatch !== '"r1"') return { status: 409, error: 'COURSE_STALE', details: { revision: 1, updatedBy: 'emp-1' } }
    Object.assign(english, { title, overview })
    data.revision = 2
    return { data }
  })
  try {
    render(
      <MemoryRouter initialEntries={['/en-GB/course/' + data.id]}>
        <EmployeeContext.Provider value={employee('ADMIN')}>
          <Routes><Route path="/:locale/course/:courseId" element={<CourseEditorPage />} /></Routes>
        </EmployeeContext.Provider>
      </MemoryRouter>,
    )
    fireEvent.change(await screen.findByTestId('info-title-en'), { target: { value: 'Tab one' } })
    // Tab two changes a different field. The detail response has no ETag.
    data.revision = 1
    english.overview = 'Tab two'
    server.on('GET', base + '/history', () => heldHistory.promise)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Reload' })) })
    assert.equal(server.callsTo('GET', base).length, 2)
    assert.equal(server.callsTo('GET', base + '/history').length, 2)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
    assert.ok(writes.every(write => write.tag === '"r0"' || (write.tag === '"r1"' && write.overview === 'Tab two')),
      'An r0 form must not overwrite the newer overview: ' + JSON.stringify(writes))
    assert.equal(english.overview, 'Tab two')
    await act(async () => { heldHistory.resolve(history) })
    await waitFor(() => assert.equal((screen.getByTestId('info-overview-en') as HTMLTextAreaElement).value, 'Tab two'))
    assert.equal((screen.getByTestId('info-title-en') as HTMLInputElement).value, 'Tab one')
    if (data.revision === 1) {
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
    }
    assert.deepEqual(writes.at(-1), { tag: '"r1"', title: 'Tab one', overview: 'Tab two' })
  } finally {
    heldHistory.resolve(history)
    cleanup()
    server.restore()
  }
})
