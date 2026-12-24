import test, { afterEach, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

import { boRequest } from '../src/backoffice/lib/api'
import { uploadFileWithProgress } from '../src/backoffice/lib/upload'

const COURSE = '0b1c2d3e-4f50-4617-8293-a4b5c6d7e8f9'
const OTHER = '9f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a'

let calls: Array<{ url: string; headers: Headers }> = []
let etag: string | null = null
const realFetch = globalThis.fetch

beforeEach(() => {
  calls = []
  etag = null
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    calls.push({ url, headers: new Headers(init.headers) })
    const headers = new Headers({ 'content-type': 'application/json' })
    if (etag) headers.set('etag', etag)
    return new Response(JSON.stringify({ success: true, data: {}, error: null }), { status: 200, headers })
  }) as typeof fetch
})

afterEach(() => {
  globalThis.fetch = realFetch
})

test('sends the revision it last read with every write to that course', async () => {
  etag = '"r4"'
  await boRequest(`/api/backoffice/courses/${COURSE}`)
  etag = '"r5"'
  await boRequest(`/api/backoffice/courses/${COURSE}/lessons/x`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  })
  await boRequest(`/api/backoffice/courses/${COURSE}/publish`, { method: 'POST' })

  assert.equal(calls[0].headers.get('if-match'), null)
  assert.equal(calls[1].headers.get('if-match'), '"r4"')
  assert.equal(calls[1].headers.get('content-type'), 'application/json')
  assert.equal(calls[2].headers.get('if-match'), '"r5"')
})

test('ignores other courses and Express weak ETags', async () => {
  etag = '"r9"'
  await boRequest(`/api/backoffice/courses/${COURSE}`)
  etag = 'W/"9c-abc"'
  await boRequest(`/api/backoffice/courses/${COURSE}/trial`)
  await boRequest(`/api/backoffice/courses/${OTHER}/lessons`, { method: 'POST' })
  await boRequest(`/api/backoffice/courses/${COURSE}/lessons`, { method: 'POST' })

  assert.equal(calls[2].headers.get('if-match'), null)
  assert.equal(calls[3].headers.get('if-match'), '"r9"')
})

test('a weak draft tag advances the revision without treating ordinary HTTP validators as drafts', async () => {
  const url = '/api/backoffice/courses/0865d2a0-b120-458a-929c-049e63ecb09b'
  etag = 'W/"r0"'
  await boRequest(url)
  etag = 'W/"r1"'
  await boRequest(url + '/information', {method: 'PUT'})
  await boRequest(url + '/lessons', {method: 'POST'})
  assert.deepEqual(calls.map(c => c.headers.get('if-match')), [null, '"r0"', '"r1"'])
})

test('only a successful detail for the requested course can supply its missing revision header', async () => {
  const id = '9480d2b6-f1e0-4fbe-ba8c-a793910b4286'
  const url = '/api/backoffice/courses/' + id
  const responses = [
    {success:true, data:{id,revision:1}},
    {success:true, data:{id:OTHER,revision:9}},
    {success:false, data:{id,revision:10}},
    {success:true, data:{id,revision:-2}},
    {success:true, data:{id,revision:1.5}},
  ]
  let observed: string | null = null
  globalThis.fetch = async (_url, init) => {
    const next = responses.shift()
    if (!next) observed = new Headers(init?.headers).get('if-match')
    return Response.json(next ?? {success:true,data:null}, {
      headers: next?.success === false ? {etag:'"r10"'} : {},
    })
  }
  while (responses.length) await boRequest(url)
  await boRequest(url + '/lessons', {method:'POST'})
  assert.equal(observed, '"r1"')
})

test('a cover uses the same draft condition as the form, while uploading media bytes leaves the draft alone', async () => {
  const url = '/api/backoffice/courses/e41e1e70-a3a0-40c3-a259-a164dca07f67'
  const original = globalThis.XMLHttpRequest
  const seen: Array<string | null> = []
  class Upload {
    upload = {}
    headers = new Headers()
    status = 200
    responseText = JSON.stringify({success:true, data:{}})
    onload?: () => void
    open() {}
    setRequestHeader(name: string, value: string) { this.headers.set(name, value) }
    getResponseHeader(name: string) { return name === 'etag' ? 'W/"r5"' : null }
    send() { seen.push(this.headers.get('if-match')); this.onload?.() }
  }
  try {
    globalThis.XMLHttpRequest = Upload as unknown as typeof XMLHttpRequest
    etag = '"r4"'
    await boRequest(url)
    await uploadFileWithProgress(url + '/cover', new Blob(['image']))
    await uploadFileWithProgress(url + '/media', new Blob(['bytes']))
    await boRequest(url + '/lessons', {method:'POST'})
    assert.deepEqual(seen, ['"r4"', null])
    assert.equal(calls.at(-1)?.headers.get('if-match'), '"r5"')
  } finally {
    globalThis.XMLHttpRequest = original
  }
})
