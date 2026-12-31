import './support/dom'
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { LessonVideoList } from '../src/backoffice/pages/course-editor/LessonVideoList'

const originalXhr = Object.getOwnPropertyDescriptor(globalThis, 'XMLHttpRequest')!
const originalFetch = globalThis.fetch
afterEach(() => {
  cleanup()
  Object.defineProperty(globalThis, 'XMLHttpRequest', originalXhr)
  globalThis.fetch = originalFetch
})

const ok = (data: unknown) => Response.json({ success: true, data })
const failure = (status: number, code: string) => Response.json(
  { success: false, error: { code, message: 'private stack /tmp/db-secret' } },
  { status, headers: { 'x-request-id': 'trace-video-123' } },
)

async function video({
  locale = 'en-GB',
  stop,
  chunkStatus = 200,
  replace = false,
  complete = () => ok({ id: 'asset' }),
  bind,
  reload = async () => true,
}: {
  locale?: string
  stop?: () => Promise<Response>
  chunkStatus?: number
  replace?: boolean
  complete?: () => Response | Promise<Response>
  bind?: () => Response
  reload?: () => Promise<boolean>
} = {}) {
  const calls = { init: 0, transfer: 0, complete: 0, bind: 0, reload: 0, reads: 0 }
  const empty = { videoRevision: 'v1', segments: [] }
  const saved = { videoRevision: 'v2', segments: [{ id: 's', assetId: 'asset', originalName: 'linked.mp4', durationSeconds: 3 }] }
  let current = replace ? { videoRevision: 'v1', segments: [{ ...saved.segments[0], assetId: 'original' }] } : empty
  class UploadRequest {
    upload = {}
    status = chunkStatus
    responseText = JSON.stringify(chunkStatus === 200
      ? { success: true, data: {} }
      : { success: false, error: { code: 'UPLOAD_SESSION_NOT_FOUND', message: 'private stack' } })
    onload!: () => void
    onloadend!: () => void
    open() {}
    getResponseHeader(key: string) { return key === 'x-request-id' ? 'trace-chunk-123' : null }
    onabort!: () => void
    abort() { this.onabort(); this.onloadend() }
    send() { calls.transfer++; if (!stop || calls.transfer > 1) { this.onload(); this.onloadend() } }
  }
  Object.defineProperty(globalThis, 'XMLHttpRequest', { configurable: true, value: UploadRequest })
  globalThis.fetch = async (url, opts) => {
    const path = String(url)
    if (path.endsWith('/media/session')) {
      calls.init++
      return ok({ sessionId: 'session-1', chunkSize: 64 })
    }
    if (path.endsWith('/sessions/session-1/complete')) {
      calls.complete++
      return complete()
    }
    if (opts?.method === 'DELETE') return stop ? stop() : ok({})
    if (path.endsWith('/video-segments?language=zh-CN') || path.endsWith('/video-segments?language=en-GB')) {
      calls.reads++
      return ok(current)
    }
    if (path.endsWith('/video-segments') && opts?.method === 'PUT') {
      calls.bind++
      const response = bind ? bind() : ok(saved)
      if (response.ok) current = saved
      return response
    }
    throw new Error('unexpected request')
  }
  const content = (lesson: string, language: string) => <MemoryRouter><LessonVideoList
    key={['c', lesson, language].join(':')}
    courseId="c" lessonId={lesson} lessonCode="L003" language={language} locale={locale} disabled={false}
    onChange={() => {}} onReload={async () => { calls.reload++; return reload() }}
  /></MemoryRouter>
  const { rerender } = render(content('l', 'en-GB'))
  const input = screen.getByTestId('add-lesson-videos') as HTMLInputElement
  await waitFor(() => assert.equal(input.disabled, false))
  const target = replace ? screen.getByLabelText('Replace video') : input
  fireEvent.change(target, { target: { files: [new File(['abcd'], 'Lesson1视频课件.mp4', { type: 'video/mp4' })] } })
  return {
    calls,
    commit: (assetId = 'asset') => { current = { ...saved, segments: [{ ...saved.segments[0], assetId }] } },
    switchTo: (lesson: string, language: string) => rerender(content(lesson, language)),
  }
}

const report = () => screen.getByTestId('lesson-video-upload').textContent ?? ''
const retry = async () => {
  const button = await screen.findByRole('button', { name: /Retry|重试/ })
  await waitFor(() => assert.equal((button as HTMLButtonElement).disabled, false))
  fireEvent.click(button)
}

test('completion timed out after the last chunk, retry only confirms that same upload', async () => {
  let pending = true
  const { calls } = await video({ complete: () => pending ? failure(504, 'INTERNAL_ERROR') : ok({ id: 'asset' }) })
  await screen.findByRole('button', { name: /Retry/ })
  assert.match(report(), /processing/i)
  assert.match(report(), /HTTP 504/)
  assert.match(report(), /trace-video-123/)
  assert.doesNotMatch(report(), /100%|private stack/)
  pending = false
  await retry()
  await waitFor(() => assert.equal(calls.reload, 1))
  assert.deepEqual([calls.init, calls.transfer, calls.complete, calls.bind], [1, 1, 2, 1])
})

test('the failing chunk reports its own request id, without processing or binding', async () => {
  const { calls } = await video({ locale: 'zh-CN', chunkStatus: 404 })
  await waitFor(() => assert.match(report(), /trace-chunk-123/))
  assert.match(report(), /分片.*会话/)
  assert.match(report(), /UPLOAD_SESSION_NOT_FOUND/)
  assert.doesNotMatch(report(), /100%|private stack/)
  assert.equal(calls.complete + calls.bind, 0)
})

test('unreadable duration explains the specific binding rejection in Chinese', async () => {
  await video({ locale: 'zh-CN', bind: () => failure(400, 'VIDEO_DURATION_UNREADABLE') })
  await waitFor(() => assert.match(report(), /VIDEO_DURATION_UNREADABLE/))
  assert.match(report(), /L003.*英文.*时长/)
  assert.doesNotMatch(report(), /100%|private stack/)
})

test('retry checks the lesson after an ambiguous response and never binds twice', async () => {
  const { calls, commit } = await video({ bind: () => { throw new TypeError('offline') } })
  await screen.findByRole('button', { name: /Retry/ })
  assert.match(report(), /NETWORK_ERROR/)
  commit()
  await retry()
  await screen.findByTestId('lesson-video-row')
  assert.deepEqual([calls.init, calls.transfer, calls.complete, calls.bind], [1, 1, 1, 1])
})

test('a failed course refresh after save retries only the read', async () => {
  let loaded = false
  const { calls } = await video({ reload: async () => loaded })
  await screen.findByTestId('lesson-video-row')
  await waitFor(() => assert.match(screen.getByRole('alert').textContent ?? '', /saved.*refresh/i))
  assert.ok(!screen.queryByTestId('lesson-video-upload'))
  loaded = true
  fireEvent.click(screen.getByRole('button', { name: /Refresh course/i }))
  await waitFor(() => assert.ok(!screen.queryByRole('alert')))
  assert.deepEqual([calls.reload, calls.complete, calls.bind], [2, 1, 1])
})

test('a retry never overwrites another editor’s replacement on the same segment', async () => {
  const { calls, commit } = await video({ replace: true, bind: () => failure(409, 'LESSON_VIDEO_STALE') })
  await screen.findByRole('button', { name: /Retry/ })
  assert.match(report(), /LESSON_VIDEO_STALE/)
  commit('another-editor-asset')
  await retry()
  await waitFor(() => assert.match(report(), /videos changed/i))
  assert.equal(calls.bind, 1)
  assert.equal(calls.transfer, 1)
})

test('a missing asset identifier is an invalid completion response, not an empty lesson write', async () => {
  const { calls } = await video({ complete: () => ok({}) })
  await waitFor(() => assert.match(report(), /INVALID_RESPONSE/))
  assert.equal(calls.bind, 0)
  await retry()
  await waitFor(() => assert.equal(calls.complete, 2))
  assert.equal(calls.transfer, 1)
})

for (const [lesson, language] of [['another', 'en-GB'], ['l', 'zh-CN']]) {
  test('an old completion cannot attach after switching to ' + lesson + '/' + language, async () => {
    let resolve!: (response: Response) => void
    const pending = new Promise<Response>(done => { resolve = done })
    const { calls, switchTo } = await video({ complete: () => pending })
    await waitFor(() => assert.match(report(), /processing/i))
    assert.doesNotMatch(report(), /100%/)
    switchTo(lesson, language)
    await waitFor(() => assert.equal(calls.reads, 2))
    await act(async () => { resolve(ok({ id: 'previous' })) })
    assert.equal(calls.bind, 0)
    assert.equal(calls.reload, 0)
    assert.ok(!screen.queryByTestId('lesson-video-upload'))
    assert.ok(!screen.queryByTestId('lesson-video-row'))
  })
}

for (const [locale, stopLabel, checking, unconfirmed, retryCleanup, cancelled] of [
  ['zh-CN', '取消上传', '正在确认服务器', '服务器尚未确认清理', '重试清理', '已取消'],
  ['en-GB', 'Cancel upload', 'Checking server', 'Server cleanup is unconfirmed', 'Retry cleanup', 'Cancelled'],
]) {
  test('a stopped transfer keeps a distinct cleanup retry in ' + locale, async () => {
    let resolve!: (reply: Response) => void
    const first = new Promise<Response>(done => { resolve = done })
    let attempts = 0
    const { calls } = await video({ locale, stop: async () => {
      attempts++
      if (attempts === 1) return first
      if (attempts === 2) return ok({ cancelled: true })
      if (attempts === 3) return ok({ cancelled: true, cleanupConfirmed: false })
      return ok({ cancelled: true, cleanupConfirmed: true })
    } })
    await waitFor(() => assert.equal(calls.transfer, 1))
    fireEvent.click(await screen.findByRole('button', { name: stopLabel }))
    await waitFor(() => assert.ok(report().includes(checking)))
    assert.ok(!report().includes(cancelled))
    await act(async () => { resolve(failure(503, 'UPLOAD_ROUTE_UNAVAILABLE')); await first })
    for (let n = 1; n <= 3; n++) {
      await waitFor(() => assert.ok(report().includes(unconfirmed)))
      assert.equal(attempts, n)
      fireEvent.click(await screen.findByRole('button', { name: retryCleanup }))
    }
    await waitFor(() => assert.ok(report().includes(cancelled)))
    assert.deepEqual([attempts, calls.init, calls.transfer, calls.complete, calls.bind], [4, 1, 1, 0, 0])
  })
}

test('late cleanup of the previous upload cannot overwrite a successful restart', async () => {
  let resolve!: (reply: Response) => void
  const first = new Promise<Response>(done => { resolve = done })
  const { calls } = await video({ stop: () => first })
  await waitFor(() => assert.equal(calls.transfer, 1))
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel upload' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Upload again' }))
  await screen.findByTestId('lesson-video-row')
  await act(async () => { resolve(failure(503, 'UPLOAD_ROUTE_UNAVAILABLE')); await first })
  assert.ok(!screen.queryByTestId('lesson-video-upload'))
  assert.deepEqual([calls.init, calls.transfer, calls.complete, calls.bind], [2, 2, 1, 1])
})

for (const [locale, notice] of [
  ['zh-CN', '视频上传正在维护'],
  ['en-GB', 'Video upload is paused for maintenance'],
]) {
  test('explains paused uploads and preserves the confirmation handle in ' + locale, async () => {
    const { calls } = await video({ locale, complete: () => failure(503, 'UPLOAD_MAINTENANCE') })
    await waitFor(() => assert.ok(report().includes(notice)))
    assert.ok(!report().includes('private stack'))
    assert.deepEqual([calls.init, calls.transfer, calls.complete, calls.bind], [1, 1, 1, 0])
  })
}
