import './support/dom'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test, type TestContext } from 'node:test'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom'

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

async function editor(t: TestContext, extraLesson = false) {
  const data: CourseDetail = JSON.parse(readFileSync(new URL('./fixtures/course-completeness-low3.detail.json', import.meta.url), 'utf8'))
  data.id = crypto.randomUUID()
  data.revision = 6
  data.learningMode = 'VIDEO_ONLY'
  const lesson = data.lessons[0]
  if (extraLesson) data.lessons.push({ ...structuredClone(lesson), id: 'second', code: 'L002', sortOrder: 2 })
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
  server.on('GET', base + '/lessons/second/video-segments', { data: { videoRevision: 'v2', segments: [] } })
  server.on('PUT', videos, async () => {
    data.revision = 7
    english.videoSegments = [original[1], original[0]]
    await reply.promise
    return { data: { courseId: data.id, revision: 7, videoRevision: 'list-7', segments: english.videoSegments } }
  })
  server.on('POST', publish, call => call.ifMatch === '"r' + data.revision + '"'
    ? { data: { versionLabel: '1.0' } }
    : { status: 409, error: 'COURSE_STALE', details: { revision: data.revision, updatedBy: 'emp-1' } })
  const page = (employeeId: string) => (
    <MemoryRouter initialEntries={['/en-GB/course/' + data.id]}>
      <EmployeeContext.Provider value={{ ...employee('ADMIN'), employeeId }}>
        <Link to={'/en-GB/course/' + data.id}>Return to first course</Link>
        <Link to="/en-GB/course/other">Change course</Link>
        <Routes><Route path="/:locale/course/:courseId" element={<CourseEditorPage />} /></Routes>
      </EmployeeContext.Provider>
    </MemoryRouter>
  )
  const { rerender } = render(page('emp-1'))
  const switchOwner = () => rerender(page('emp-2'))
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
  return { server, base, data, switchOwner, reorder, reply, readback, detail, publishByHand }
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

async function transferring(t: TestContext, complete: boolean | 'late' = false) {
  const { server, base, data, switchOwner } = await editor(t, true)
  const originalXhr = Object.getOwnPropertyDescriptor(globalThis, 'XMLHttpRequest')!
  const interrupted = deferred<void>()
  let transfers = 0
  const url = base + '/media/sessions/synthetic-session'
  server.on('POST', base + '/media/session', { data: { sessionId: 'synthetic-session', chunkSize: 64 } })
  server.on('DELETE', url, async () => { await interrupted.promise; return { status: 503, error: 'UPLOAD_MAINTENANCE' } })
  server.on('POST', url + '/complete', async () => { await interrupted.promise; return complete === 'late' ? { data: { id: 'new-asset' } } : { status: 503, error: 'UPLOAD_MAINTENANCE' } })
  class Transfer {
    upload = {}
    status = 200
    responseText = JSON.stringify({ success: true, data: {} })
    onload!: () => void
    onabort!: () => void
    onloadend!: () => void
    open() {}
    send() { transfers++; if (complete) { this.onload(); this.onloadend() } }
    abort() { this.onabort(); this.onloadend() }
  }
  t.after(() => {
    interrupted.resolve()
    Object.defineProperty(globalThis, 'XMLHttpRequest', originalXhr)
  })
  Object.defineProperty(globalThis, 'XMLHttpRequest', { configurable: true, value: Transfer })
  const input = screen.getByTestId('add-lesson-videos')
  fireEvent.change(input, { target: { files: [new File(['abcd'], 'private-draft.mp4', { type: 'video/mp4' })] } })
  await waitFor(() => assert.equal(transfers, 1))
  return { server, base, data, url, interrupted, transferCount: () => transfers, switchOwner }
}

for (const navigation of ['lesson', 'language', 'tab'] as const) {
  test('a pending cleanup survives a ' + navigation + ' change without sending the file again', async t => {
    const { server, url, interrupted, transferCount } = await transferring(t)
    if (navigation !== 'lesson') fireEvent.click(screen.getByRole('button', { name: 'Cancel upload' }))
    const change = (away: boolean) => {
      if (navigation === 'tab') click(away ? 'course-tab-info' : 'course-tab-content')
      else if (navigation === 'lesson') fireEvent.click(within(screen.getAllByTestId('lesson-row')[away ? 1 : 0]).getByRole('button'))
      else fireEvent.change(document.getElementById('course-content-language')!, { target: { value: away ? 'zh-CN' : 'en-GB' } })
    }
    change(true)
    await waitFor(() => assert.equal(server.callsTo('DELETE', url).length, 1))
    assert.ok(!screen.queryByTestId('lesson-video-upload'))
    if (navigation === 'language') change(false)
    await act(async () => { interrupted.resolve() })
    if (navigation !== 'language') change(false)
    await screen.findAllByTestId('lesson-video-row')
    const row = screen.queryByTestId('lesson-video-upload')
    assert.ok(row, 'missing cleanup after returning to ' + navigation)
    assert.match(row.textContent ?? '', /cleanup is unconfirmed/i)
    server.on('DELETE', url, { data: { cancelled: true, cleanupConfirmed: true } })
    fireEvent.click(within(row).getByRole('button', { name: 'Retry cleanup' }))
    await waitFor(() => assert.match(row.textContent ?? '', /Cancelled/))
    assert.equal(server.callsTo('DELETE', url).length, 2)
    assert.equal(transferCount(), 1)
    assert.equal(server.callsTo('POST', url + '/complete').length, 0)
    for (const storage of [window.sessionStorage, window.localStorage])
      assert.doesNotMatch(JSON.stringify(storage), /synthetic-session|private-draft\.mp4/)
  })
}

test('switching employee while cleanup is pending never exposes the old handle', async t => {
  const { interrupted, switchOwner } = await transferring(t)
  fireEvent.click(screen.getByRole('button', { name: 'Cancel upload' }))
  await screen.findByText(/Checking server/)
  switchOwner()
  await act(async () => { interrupted.resolve() })
  await screen.findAllByTestId('lesson-video-row')
  assert.ok(!screen.queryByTestId('lesson-video-upload'), 'prior employee upload visible')
})

test('an interrupted completion can be confirmed on return without a new transfer', async t => {
  const { server, url, interrupted, transferCount } = await transferring(t, true)
  await waitFor(() => assert.equal(server.callsTo('POST', url + '/complete').length, 1))
  click('course-tab-info')
  await act(async () => { interrupted.resolve() })
  click('course-tab-content')
  await screen.findAllByTestId('lesson-video-row')
  const row = screen.queryByTestId('lesson-video-upload')
  assert.ok(row, 'missing confirmation after returning')
  fireEvent.click(within(row).getByRole('button', { name: 'Retry confirmation' }))
  await waitFor(() => assert.equal(server.callsTo('POST', url + '/complete').length, 2))
  assert.equal(transferCount(), 1)
})

test('a delayed completion is linked only on request in the original lesson', async t => {
  const { server, base, data, url, interrupted, transferCount } = await transferring(t, 'late')
  const videos = base + '/lessons/' + data.lessons[0].id + '/video-segments'
  const english = data.lessons[0].localizations.find(row => row.language === 'en-GB')!
  server.on('PUT', videos, () => {
    data.revision++
    english.videoSegments = [...(english.videoSegments ?? []), { id: 'extra', assetId: 'new-asset', durationSeconds: 3, originalName: 'extra.mp4' }]
    return { data: { courseId: data.id, revision: data.revision, videoRevision: 'list-' + data.revision, segments: english.videoSegments } }
  })
  await waitFor(() => assert.equal(server.callsTo('POST', url + '/complete').length, 1))
  click('course-tab-info')
  await act(async () => { interrupted.resolve() })
  click('course-tab-content')
  await screen.findAllByTestId('lesson-video-row')
  assert.equal(server.callsTo('PUT', videos).length, 0)
  const row = screen.queryByTestId('lesson-video-upload')
  assert.ok(row, 'missing receipt after delayed success')
  assert.match(row.textContent ?? '', /Check this lesson/)
  await act(async () => { fireEvent.click(within(row).getByRole('button', { name: 'Retry saving to lesson' })) })
  assert.deepEqual(server.callsTo('PUT', videos).map(call => call.body), [{
    language: 'en-GB', expectedVideoRevision: 'list-6',
    segments: [{ id: 'a', assetId: 'asset-a' }, { id: 'b', assetId: 'asset-b' }, { assetId: 'new-asset' }],
  }])
  assert.equal(transferCount(), 1)
  assert.equal(server.callsTo('POST', url + '/complete').length, 1)
  assert.equal(screen.getAllByTestId('lesson-video-row').length, 3)
  assert.ok(!screen.queryByTestId('lesson-video-upload'))
})

test('same lesson id on a different course cannot expose prior cleanup', async t => {
  const { server, data, url, interrupted, transferCount } = await transferring(t)
  const base = '/api/backoffice/courses/other'
  const other = { ...structuredClone(data), id: 'other', code: 'C_2' }
  server.on('GET', base, { data: other })
  server.on('GET', base + '/trial', { data: { enabled: false, learningMode: other.learningMode, learningLanguages: other.learningLanguages, rows: [] } })
  server.on('GET', base + '/versions', { data: [] })
  server.on('GET', base + '/history', { data: { items: [], total: 0, page: 1, pages: 1 } })
  server.on('GET', base + '/lessons/' + other.lessons[0].id + '/video-segments', { data: { videoRevision: 'v2', segments: [{ id:'other-id', assetId:'another', durationSeconds: 10, originalName:'other.mp4' }] } })
  fireEvent.click(screen.getByRole('button', { name: 'Cancel upload' }))
  await screen.findByText(/Checking server/)
  fireEvent.click(screen.getByText('Change course'))
  await screen.findByText(/other.mp4/)
  await act(async () => { interrupted.resolve() })
  assert.ok(!screen.queryByTestId('lesson-video-upload'))
  fireEvent.click(screen.getByText('Return to first course'))
  await screen.findByText(/a\.mp4/)
  assert.ok(!screen.queryByTestId('lesson-video-upload'))
  assert.equal(server.callsTo('DELETE', url).length, 1)
  assert.equal(server.callsTo('POST', url + '/complete').length, 0)
  assert.equal(transferCount(), 1)
})
