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

function locked(phase: string) {
  const tab = screen.getByTestId('course-tab-versions')
  const shortcut = screen.getByText(/Go to Versions/, { selector: 'button' })
  assert.ok(tab.hasAttribute('disabled'), 'Versions tab open during ' + phase)
  assert.ok(shortcut.hasAttribute('disabled'), 'Versions shortcut open during ' + phase)
  fireEvent.click(tab)
  fireEvent.click(shortcut)
  assert.ok(!screen.queryByTestId('publish-open'))
}

async function editor(t: TestContext) {
  const data: CourseDetail = JSON.parse(readFileSync(new URL('./fixtures/course-completeness-low3.detail.json', import.meta.url), 'utf8'))
  data.id = crypto.randomUUID()
  data.revision = 6
  data.learningMode = 'VIDEO_ONLY'
  const lesson = data.lessons[0]
  const english = lesson.localizations.find(row => row.language === 'en-GB')!
  const original = ['a', 'b'].map(id => ({ id, assetId: 'asset-' + id, durationSeconds: 10, originalName: id + '.mp4' }))
  english.videoSegments = original
  const base = '/api/backoffice/courses/' + data.id
  const videos = base + '/lessons/' + lesson.id + '/video-segments'
  const publish = base + '/publish'
  const server = installFakeServer()
  const reply = deferred<void>()
  const readback = deferred<void>()
  t.after(() => {
    cleanup()
    server.restore()
    reply.resolve()
    readback.resolve()
    window.sessionStorage.clear()
  })
  const detail = () => ({ data })
  server.on('GET', base, detail)
  server.on('GET', base + '/trial', { data: { enabled: false, learningMode: data.learningMode, learningLanguages: data.learningLanguages, rows: [] } })
  server.on('GET', base + '/versions', { data: [] })
  server.on('GET', base + '/history', { data: { items: [], total: 0, page: 1, pages: 1 } })
  server.on('GET', '/api/backoffice/courses/categories', { data: [] })
  server.on('GET', videos, () => ({ data: { videoRevision: 'list-' + data.revision, segments: english.videoSegments } }))
  server.on('PUT', videos, async () => {
    data.revision = 7
    english.videoSegments = [original[1], original[0]]
    await reply.promise
    return { data: { courseId: data.id, revision: 7, videoRevision: 'list-7', segments: english.videoSegments } }
  })
  server.on('POST', publish, call => call.ifMatch === '"r' + data.revision + '"'
    ? { data: { versionLabel: '1.0' } }
    : { status: 409, error: 'COURSE_STALE', details: { revision: data.revision, updatedBy: 'emp-1' } })
  render(
    <MemoryRouter initialEntries={['/en-GB/course/' + data.id]}>
      <EmployeeContext.Provider value={employee('ADMIN')}>
        <Routes><Route path="/:locale/course/:courseId" element={<CourseEditorPage />} /></Routes>
      </EmployeeContext.Provider>
    </MemoryRouter>,
  )
  fireEvent.click(await screen.findByTestId('course-tab-content'))
  const [first] = await screen.findAllByTestId('lesson-video-row')
  const writes = () => server.callsTo('PUT', videos)
  const publications = () => server.callsTo('POST', publish)
  async function reorder() {
    await act(async () => { fireEvent.click(within(first).getByText('Move down', { selector: 'button' })) })
    assert.equal(data.revision, 7)
    assert.deepEqual(writes().map(call => call.ifMatch), ['"r6"'])
    assert.deepEqual(writes()[0].body, {
      language: 'en-GB', expectedVideoRevision: 'list-6',
      segments: [{ id: 'b', assetId: 'asset-b' }, { id: 'a', assetId: 'asset-a' }],
    })
  }
  async function publishByHand() {
    assert.equal(publications().length, 0)
    click('course-tab-versions')
    click('publish-open')
    await act(async () => { fireEvent.click(screen.getAllByText('Publish', { selector: 'button' }).at(-1)!) })
    assert.deepEqual(publications().map(call => call.ifMatch), ['"r7"'])
    assert.equal(writes().length, 1)
    assert.ok(!screen.queryByTestId('course-failure'))
  }
  return { server, base, data, reorder, reply, readback, detail, publishByHand }
}

test('a video reorder locks both Versions entries through its delayed receipt and matching detail read', async t => {
  const { server, base, reorder, reply, readback, detail, publishByHand } = await editor(t)
  server.on('GET', base, async () => { await readback.promise; return detail() })
  await reorder()
  locked('video receipt')
  await act(async () => { reply.resolve() })
  assert.equal(server.callsTo('GET', base).length, 2)
  locked('video readback')
  await act(async () => { readback.resolve() })
  assert.match(screen.getAllByTestId('lesson-video-row')[0].textContent ?? '', /b\.mp4/)
  await publishByHand()
})

for (const failure of ['failed readback', 'obsolete readback'] as const) {
  test('video reorder with ' + failure + ' requires explicit review before publishing without repeating the PUT', async t => {
    const { server, base, data, reorder, reply, detail, publishByHand } = await editor(t)
    const old = structuredClone(data)
    server.on('GET', base, () => failure === 'failed readback' ? { status: 503, error: 'INTERNAL_ERROR' } : { data: old })
    reply.resolve()
    await reorder()
    assert.equal(server.callsTo('GET', base).length, 2)
    locked(failure)
    server.on('GET', base, detail)
    await act(async () => { fireEvent.click(screen.getByText('Reload', { selector: 'button' })) })
    assert.equal(server.callsTo('GET', base).length, 3)
    await publishByHand()
  })
}
