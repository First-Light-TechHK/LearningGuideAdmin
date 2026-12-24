import { afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'

import { boRequest } from '../src/backoffice/lib/api'
import { courseFailureNotice } from '../src/backoffice/lib/courseErrors'

const realFetch = globalThis.fetch

beforeEach(() => {
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({ success: false, data: null, error: { code: 'COURSE_STALE', message: 'changed', details: { updatedByName: 'Wei' } } }),
      { status: 409, headers: { 'content-type': 'application/json' } },
    )) as typeof fetch
})

afterEach(() => {
  globalThis.fetch = realFetch
})

test('a failed request keeps the server code, details and status', async () => {
  const result = await boRequest('/api/backoffice/courses/c1/lessons/l1', { method: 'PUT' })
  assert.equal(result.success, false)
  if (result.success) return
  assert.equal(result.code, 'COURSE_STALE')
  assert.equal(result.status, 409)
  assert.deepEqual(result.details, { updatedByName: 'Wei' })
})

test('course errors can be traced to the server without displaying internal diagnostics', async () => {
  globalThis.fetch = async () => Response.json({
    success: false, error: { code: 'SCHEMA_NOT_READY', message: 'internal SQL /var/data' },
  }, { status: 503, headers: { 'x-request-id': '909bc61c-a8bb-42e8-8dd7-18ee48b50d41' } })
  const result = await boRequest('/api/backoffice/courses/c1')
  assert.equal(result.success, false)
  if (result.success) return
  const text = courseFailureNotice('en-GB', 'Could not load course', result)
  assert.match(text, /database/i)
  assert.match(text, /SCHEMA_NOT_READY.*HTTP 503.*909bc61c-a8bb-42e8-8dd7-18ee48b50d41/)
  assert.doesNotMatch(text, /internal SQL|var\/data|Something went wrong/)
})

test('a gateway response is distinguished from malformed success and connection failure', async () => {
  for (const [status, reason] of [[413, /too large/i], [504, /timed out/i], [200, /invalid response/i]] as const) {
    globalThis.fetch = async () => new Response('<html>private gateway output</html>', { status })
    const result = await boRequest('/api/backoffice/courses/c1/information', { method: 'PUT' })
    assert.equal(result.success, false)
    if (result.success) return
    const text = courseFailureNotice('en-GB', 'Save failed', result)
    assert.match(text, reason)
    assert.match(text, new RegExp('HTTP ' + status))
    assert.doesNotMatch(text, /private gateway output|INTERNAL_ERROR/)
  }
  for (const [name, code] of [['TypeError', 'NETWORK_ERROR'], ['AbortError', 'REQUEST_ABORTED'], ['TimeoutError', 'REQUEST_TIMEOUT']]) {
    globalThis.fetch = async () => { throw Object.assign(new Error('private URL'), { name }) }
    const result = await boRequest('/api/backoffice/courses/c1')
    assert.equal(result.success, false)
    if (result.success) return
    assert.equal(result.code, code)
    const text = courseFailureNotice('zh-CN', '加载课程失败', result)
    assert.ok(text.includes(code))
    assert.doesNotMatch(text, /private URL|HTTP|INTERNAL_ERROR/)
  }
})
