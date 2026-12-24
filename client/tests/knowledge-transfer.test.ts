import './support/dom'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { act, renderHook } from '@testing-library/react'
import { useFileTransfer } from '../src/components/knowledge/FileTransfer'
import { http } from '../src/api/client'
import { DownloadResponseError, fetchFileDownload } from '../src/api/fileDownload'
import { teachingCardsApi } from '../src/api/teachingCards'
import { SESSION_CHANGED_EVENT } from '../src/backoffice/lib/navigation'

test('stream bytes match the file, using only comparable lengths and the encoded filename', async t => {
  for (const mode of ['known', 'unknown', 'compressed']) {
    const headers = new Headers({ 'Content-Disposition': "attachment; filename=plain.xlsx; filename*=UTF-8''%E8%AF%BE.xlsx" })
    if (mode !== 'unknown') headers.set('Content-Length', '4')
    if (mode === 'compressed') headers.set('Content-Encoding', 'gzip')
    const mock = t.mock.method(globalThis, 'fetch', async (_, init: RequestInit) => {
      assert.equal(init.credentials, 'include')
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(Uint8Array.of(1, 2))
          controller.enqueue(Uint8Array.of(3, 4))
          controller.close()
        },
      }), { headers })
    })
    const events: unknown[][] = []
    const file = await fetchFileDownload('/api/template', 'fallback', undefined, {
      signal: new AbortController().signal, progress: (...args) => events.push(args),
    })
    const total = mode === 'known' ? 4 : undefined
    assert.deepEqual(events, [['课.xlsx', 2, total], ['课.xlsx', 4, total]])
    assert.equal(file.filename, '课.xlsx')
    assert.deepEqual(new Uint8Array(await file.blob.arrayBuffer()), Uint8Array.of(1, 2, 3, 4))
    mock.mock.restore()
  }
})

test('denied downloads retain details and invalidate the session, broken streams reject', async t => {
  let notices = 0
  const listener = () => { notices++ }
  window.addEventListener(SESSION_CHANGED_EVENT, listener)
  t.after(() => window.removeEventListener(SESSION_CHANGED_EVENT, listener))
  const options = { signal: new AbortController().signal, progress() { assert.fail('no progress') } }
  for (const status of [401, 403]) {
    const mock = t.mock.method(globalThis, 'fetch', async () =>
      Response.json({ error: { message: 'Forbidden', details: { id: 1 } } }, { status }))
    await assert.rejects(fetchFileDownload('/api/export', 'file', undefined, options),
      (e: unknown) => e instanceof DownloadResponseError && e.status === status && e.details?.id === 1)
    mock.mock.restore()
  }
  assert.equal(notices, 2)
  t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({
    start(controller) { controller.error(new TypeError('offline')) },
  })))
  await assert.rejects(fetchFileDownload('/api/export', 'file', undefined, options), /offline/)
})

test('switching courses prevents late progress or completion from affecting the next file', () => {
  const hook = renderHook(course => useFileTransfer(course), { initialProps: 'first' })
  let old!: ReturnType<typeof hook.result.current.begin>
  act(() => { old = hook.result.current.begin('first.xlsx', 'uploading') })
  hook.rerender('second')
  assert.equal(old.signal.aborted, true)
  assert.equal(hook.result.current.progress, undefined)
  act(() => { hook.result.current.begin('second.xlsx', 'reading') })
  const progress = hook.result.current.progress
  act(() => {
    old.update('uploading', 3, 4)
    old.finish()
  })
  assert.ok(progress)
  assert.equal(hook.result.current.progress, progress)
  hook.unmount()
})

test('a download with no response times out, and a later retry can complete', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const options = { signal: new AbortController().signal, progress() {} }
  const stalled = t.mock.method(globalThis, 'fetch', (_, init: RequestInit) => new Promise((_, reject) => {
    init.signal!.addEventListener('abort', () => reject(init.signal!.reason))
  }))
  const pending = fetchFileDownload('/api/example', 'example.xlsx', undefined, options)
  t.mock.timers.tick(180000)
  await assert.rejects(pending, { name: 'TimeoutError' })
  stalled.mock.restore()
  t.mock.method(globalThis, 'fetch', async () => new Response('data'))
  const file = await fetchFileDownload('/api/example', 'example.xlsx', undefined, options)
  assert.equal(await file.blob.text(), 'data')
})

test('multipart bytes and retries count each workbook chunk only once before reading', async t => {
  const chunks: number[] = []
  t.mock.method(http, 'post', async () => ({ data: { id: 'one', chunkSize: 4 } }))
  t.mock.method(http, 'get', async () => ({ data: { state: 'ready', review: { sheets: [] } } }))
  t.mock.method(XMLHttpRequest.prototype, 'open', function (_, url) { chunks.push(Number(url.split('/').pop())) })
  t.mock.method(XMLHttpRequest.prototype, 'send', function (this: XMLHttpRequest) {
    const fire = (loaded: number) => this.upload.dispatchEvent(new window.ProgressEvent('progress', { lengthComputable: true, loaded, total: 100 }))
    fire(50)
    fire(100)
    if (chunks.length === 1) return this.dispatchEvent(new window.ProgressEvent('error'))
    Object.defineProperties(this, { status: { value: 200 }, responseText: { value: '{"success":true}' } })
    this.dispatchEvent(new window.ProgressEvent('load'))
  })
  const bytes: number[] = []
  const result = await teachingCardsApi.previewWorkbook('one', new File(['12345678'], 'sample.xlsx'), ['concept'], {
    signal: new AbortController().signal, session() {},
    progress: value => {
      if (value.phase === 'reading') assert.equal(bytes.at(-1), 8)
      else {
        assert.ok(value.percent! < 100)
        bytes.push(value.loaded!)
      }
    },
  })
  assert.equal(result.sessionId, 'one')
  assert.deepEqual(chunks, [0, 0, 1])
  assert.deepEqual(bytes, [2, 4, 4, 4, 6, 8])
})
