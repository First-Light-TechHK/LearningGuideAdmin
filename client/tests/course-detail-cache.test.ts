import { test } from 'node:test'
import assert from 'node:assert/strict'
import { boRequest, rememberCourseRevision } from '../src/backoffice/lib/api.ts'

test('course detail is fetched fresh while draft ETag remains available for writes', async () => {
  const original = globalThis.fetch
  const calls: RequestInit[] = []
  globalThis.fetch = async (_url, init) => {
    calls.push(init ?? {})
    return new Response(JSON.stringify({ success: true, data: {}, error: null }), { headers: { 'content-type': 'application/json', etag: '"r7"' } })
  }
  try {
    const url = '/api/backoffice/courses/11111111-1111-4111-8111-111111111111'
    rememberCourseRevision(url, '"r7"')
    await boRequest(url)
    await boRequest(url, { method: 'PUT' })
    assert.equal(calls[0].cache, 'no-store')
    assert.equal(new Headers(calls[1].headers).get('if-match'), '"r7"')
    assert.notEqual(calls[1].cache, 'no-store')
  } finally {
    globalThis.fetch = original
  }
})

test('a delayed GET or replayed write cannot undo r9, and a later clean GET can reconcile a released legacy claim', async () => {
  const original = globalThis.fetch
  const url = '/api/backoffice/courses/22222222-2222-4222-8222-222222222222'
  const observed: (string | null)[] = []
  const reply = (tag: string) => new Response(JSON.stringify({success:true,data:{},error:null}), {headers:{etag:tag}})
  let release: (response: Response) => void
  const held = new Promise<Response>(resolve => { release = resolve })
  let first = true
  globalThis.fetch = async (_input, init) => {
    if(first) {first=false; return held}
    if (init?.method === 'PUT') observed.push(new Headers(init.headers).get('if-match'))
    return reply('"r8"')
  }
  try {
    rememberCourseRevision(url,'"r7"')
    const earlier = boRequest(url)
    rememberCourseRevision(url,'"r9"')
    release!(reply('"r8"'))
    await earlier
    await boRequest(url+'/lessons/l/study',{method:'PUT',headers:{'If-Match':'"r7"'}})
    await boRequest(url,{method:'PUT'})
    await boRequest(url)
    await boRequest(url,{method:'PUT'})
    assert.deepEqual(observed,['"r7"','"r9"','"r8"'])
  } finally { globalThis.fetch = original }
})
