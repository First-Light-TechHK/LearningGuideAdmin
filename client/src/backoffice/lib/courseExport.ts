import { boRequest, type ApiFailure, type ApiResult } from './api'

type Job = { status: string; error?: string }
type Outcome =
  | { kind: 'ready'; download: string; at: string; versionId?: string }
  | { kind: 'error'; failure: ApiFailure }
  | { kind: 'timeout' | 'cancelled' }
  | { kind: 'failed'; detail?: string }

const interval = 1500
const attempts = 120

function pause(signal: AbortSignal) {
  return new Promise<void>(resolve => {
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, interval)
    signal.addEventListener('abort', done, { once: true })
    if (signal.aborted) done()
  })
}

type Transport = {
  start: (id: string, signal: AbortSignal) => Promise<ApiResult<{ jobId: string; versionId?: string }>>
  poll: (path: string, signal: AbortSignal) => Promise<ApiResult<Job>>
  pause: (signal: AbortSignal) => Promise<void>
}

const http: Transport = {
  start: (id, signal) => boRequest(`/api/backoffice/courses/${encodeURIComponent(id)}/export`, {
    method: 'POST', signal, headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ version: 'live' }),
  }),
  poll: (path, signal) => boRequest(path, { signal, cache: 'no-store' }),
  pause,
}

// Never automatically resubmit a write. Only status reads can be retried.
export async function exportLiveCourse(id: string, owner: AbortSignal, transport = http): Promise<Outcome> {
  const lifetime = new AbortController()
  const cancel = () => lifetime.abort()
  const timer = setTimeout(cancel, interval * attempts)
  owner.addEventListener('abort', cancel, { once: true })
  const { signal } = lifetime
  const stopped = (): Outcome => ({ kind: owner.aborted ? 'cancelled' : 'timeout' })
  try {
    if (owner.aborted) return stopped()
    const start = await transport.start(id, signal)
    if (signal.aborted) return stopped()
    if (!start.success) return { kind: 'error', failure: start }
    const job = start.data?.jobId
    if (typeof job !== 'string' || !job.trim() || job === '.' || job === '..') return { kind: 'failed' }
    const path = '/api/backoffice/courses/export/' + encodeURIComponent(job)
    for (let i = 0; i < attempts; i++) {
      await transport.pause(signal)
      if (signal.aborted) return stopped()
      const result = await transport.poll(path, signal)
      if (signal.aborted) return stopped()
      if (!result.success) {
        if (result.status === 404 || result.code === 'PACKAGE_JOB_NOT_FOUND') return { kind: 'error', failure: { ...result, code: 'PACKAGE_JOB_NOT_FOUND' } }
        const status = result.status
        if (!status || status === 408 || status === 429 || status >= 500) continue
        return { kind: 'error', failure: result }
      }
      const state = result.data?.status
      if (state === 'READY') return { kind: 'ready', download: path + '/download', at: new Date().toISOString(), versionId: start.data.versionId }
      if (state !== 'EXPORTING') return { kind: 'failed', detail: result.data?.error }
    }
    return { kind: 'timeout' }
  } finally {
    clearTimeout(timer)
    owner.removeEventListener('abort', cancel)
  }
}
