import assert from 'node:assert/strict'
import { test } from 'node:test'
import { exportLiveCourse } from '../src/backoffice/lib/courseExport'
import type { ApiResult, ApiFailure } from '../src/backoffice/lib/api'

const ok = <T>(data: T) => ({ success: true, data, error: null }) as const
const fail = (status?: number): ApiFailure => ({ success: false, data: null, status, error: 'INTERNAL_ERROR' })

function fixture(...results: ApiResult<{ status: string }>[]) {
  const owner = new AbortController()
  let starts = 0, reads = 0
  const transport = {
    start: async () => { starts++; return ok({ jobId: 'abc', versionId: 'v2' }) },
    pause: async () => {},
    poll: async (path: string) => {
      assert.equal(path, '/api/backoffice/courses/export/abc')
      return results[reads++] ?? ok({ status: 'EXPORTING' })
    },
  }
  return { owner, transport, run: () => exportLiveCourse('c', owner.signal, transport), counts: () => [starts, reads] }
}

for (const status of [400, 401, 403, 404, 409, 410, 422]) {
  test('permanent export status ' + status + ' stops after one read', async () => {
    const state = fixture(fail(status), ok({ status: 'READY' }))
    const result = await state.run()
    assert.equal(result.kind, 'error')
    assert.equal(result.failure.status, status)
    if (status === 404) assert.equal(result.failure.code, 'PACKAGE_JOB_NOT_FOUND')
    assert.deepEqual(state.counts(), [1, 1])
  })
}

test('an unavailable worker does not start a second export or lose the source version', async () => {
  const state = fixture(fail(), fail(408), fail(429), fail(503), ok({ status: 'EXPORTING' }), ok({ status: 'READY' }))
  const result = await state.run()
  assert.equal(result.kind, 'ready')
  assert.equal(result.versionId, 'v2')
  assert.equal(result.download, '/api/backoffice/courses/export/abc/download')
  assert.deepEqual(state.counts(), [1, 6])
})

test('a delayed READY result after navigation is dropped', async () => {
  const state = fixture()
  state.transport.poll = async () => { state.owner.abort(); return ok({ status: 'READY' }) }
  assert.equal((await state.run()).kind, 'cancelled')
})

test('abort during wait performs no status read', async () => {
  const state = fixture()
  state.transport.pause = async () => state.owner.abort()
  assert.equal((await state.run()).kind, 'cancelled')
  assert.deepEqual(state.counts(), [1, 0])
})

test('never resubmit a failed write, even on a transient response', async () => {
  const state = fixture()
  const result = await exportLiveCourse('c', state.owner.signal, { ...state.transport, start: async () => fail(503) })
  assert.equal(result.kind, 'error')
  assert.deepEqual(state.counts(), [0, 0])
})

test('a pending worker times out without extending the poll budget', async () => {
  const state = fixture()
  assert.equal((await state.run()).kind, 'timeout')
  assert.deepEqual(state.counts(), [1, 120])
})

for (const status of ['FAILED', 'CANCELLED', 'unexpected']) {
  test('a terminal or unknown worker state does not download or poll forever: ' + status, async () => {
    const state = fixture(ok({ status }))
    assert.equal((await state.run()).kind, 'failed')
    assert.deepEqual(state.counts(), [1, 1])
  })
}
