import { boRequest, type ApiFailure } from './api'
import { uploadFileWithProgress, type UploadResult } from './upload'

/**
 * 直传请求还要等待服务端解压校验。超过一块就异步上传，避免网关在校验完成前断开。
 */
export const PACKAGE_CHUNK_BYTES = 5 * 1024 * 1024
export const PACKAGE_DIRECT_UPLOAD_BYTES = PACKAGE_CHUNK_BYTES

function importErrorCode(failure: ApiFailure) {
  return failure.code ?? (failure.status ? `HTTP_${failure.status}` : failure.error)
}

type ChunkSession = { jobId: string; chunkSize?: number }

/** 导入作业里轮询需要的最小字段（直传与分块 complete 返回同一个作业视图）。 */
export type ImportJobStatus = {
  jobId: string
  status: string
  stage?: string | null
  progress?: number | null
  error?: string | null
}

/** 到了这些状态就不再轮询：可以确认 / 已失败 / 已取消。 */
export const IMPORT_TERMINAL_STATUSES: ReadonlySet<string> = new Set([
  'AWAITING_CONFIRM',
  'FAILED',
  'CANCELLED',
])

export const IMPORT_POLL_INTERVAL_MS = 1500
const IMPORT_POLL_MAX_ATTEMPTS = 600

export type ImportPollOutcome<T> =
  | { ok: true; job: T }
  | { ok: false; job: T; reason: 'status-unavailable'; code?: string; message?: string }
  | { ok: false; job: T; reason: 'timeout' }

/**
 * 轮询导入作业直到终态（AWAITING_CONFIRM / FAILED / CANCELLED）。
 *
 * 直传服务端同步校验，返回时通常已是终态；
 * 分块通道 complete 只返回 PACKAGE_QUEUED / VALIDATING，后台才拼包校验，
 * 确认按钮与 confirm 都必须等到 AWAITING_CONFIRM，否则服务端按 PACKAGE_CONFLICT(409) 拒绝。
 */
export async function waitForImportJob<T extends ImportJobStatus>(
  initial: T,
  onUpdate?: (job: T) => void,
  signal?: AbortSignal,
): Promise<ImportPollOutcome<T>> {
  let job = initial
  for (
    let attempt = 0;
    attempt < IMPORT_POLL_MAX_ATTEMPTS && !IMPORT_TERMINAL_STATUSES.has(job.status);
    attempt += 1
  ) {
    await new Promise((resolve) => setTimeout(resolve, IMPORT_POLL_INTERVAL_MS))
    if (signal?.aborted) return { ok: false, job, reason: 'status-unavailable', code: 'REQUEST_ABORTED' }
    const poll = await boRequest<T>(`/api/backoffice/courses/import/${job.jobId}`, { signal })
    if (signal?.aborted) return { ok: false, job, reason: 'status-unavailable', code: 'REQUEST_ABORTED' }
    if (poll.success && poll.data?.jobId !== initial.jobId) {
      return { ok: false, job, reason: 'status-unavailable', code: 'INVALID_RESPONSE' }
    }
    if (!poll.success) {
      return { ok: false, job, reason: 'status-unavailable', code: importErrorCode(poll), message: poll.message }
    }
    job = poll.data
    onUpdate?.(job)
  }
  if (!IMPORT_TERMINAL_STATUSES.has(job.status)) return { ok: false, job, reason: 'timeout' }
  return { ok: true, job }
}

// Cancellation needs an explicit acknowledgement. Accept older status-only replies.
export async function cancelImportJob(jobId: string): Promise<ApiFailure | null> {
  const result = await boRequest<{ status: string; jobId?: string }>(
    '/api/backoffice/courses/import/' + encodeURIComponent(jobId) + '/cancel',
    { method: 'POST' },
  )
  if (!result.success) return result
  if (result.data?.status === 'CANCELLED' && (result.data.jobId === undefined || result.data.jobId === jobId)) return null
  return { success: false, data: null, error: 'INTERNAL_ERROR', code: 'INVALID_RESPONSE' }
}

export async function uploadCoursePackage<T>(
  file: File,
  onProgress?: (pct: number) => void,
  targetCourseId?: string,
  control?: { signal: AbortSignal; onSession: (jobId: string) => void },
): Promise<UploadResult<T>> {
  if (file.size <= PACKAGE_DIRECT_UPLOAD_BYTES) {
    const url = targetCourseId
      ? `/api/backoffice/courses/${targetCourseId}/import`
      : '/api/backoffice/courses/import'
    return uploadFileWithProgress<T>(url, file, onProgress)
  }

  const session = await boRequest<ChunkSession>('/api/backoffice/courses/import/package/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      fileName: file.name,
      bytesTotal: file.size,
      ...(targetCourseId ? { courseId: targetCourseId } : {}),
    }),
  })
  if (!session.success) {
    return { success: false, error: importErrorCode(session), errorMessage: session.message }
  }
  const jobId = session.data?.jobId
  if (typeof jobId !== 'string' || !jobId) return { success: false, error: 'INVALID_RESPONSE' }
  control?.onSession(jobId)
  if (control?.signal.aborted) return { success: false, error: 'ABORTED' }
  const chunkSize = Math.max(1, session.data.chunkSize ?? PACKAGE_CHUNK_BYTES)
  const count = Math.ceil(file.size / chunkSize)
  let uploadedBytes = 0
  for (let index = 0; index < count; index++) {
    const start = index * chunkSize
    const blob = file.slice(start, Math.min(file.size, start + chunkSize))
    const result = await uploadFileWithProgress<{ progress: number }>(
      `/api/backoffice/courses/import/package/${jobId}/chunk?index=${index}`,
      blob,
      (_pct, loaded) => onProgress?.(Math.min(99, Math.round(((uploadedBytes + loaded) / file.size) * 100))),
      { field: 'chunk', method: 'PUT', signal: control?.signal },
    )
    if (control?.signal.aborted) return { success: false, error: 'ABORTED' }
    if (!result.success) return result
    uploadedBytes += blob.size
    onProgress?.(Math.min(99, Math.round((uploadedBytes / file.size) * 100)))
  }
  const completed = await boRequest<T>(`/api/backoffice/courses/import/package/${jobId}/complete`, { method: 'POST', signal: control?.signal })
  if (!completed.success) {
    return { success: false, error: importErrorCode(completed), errorMessage: completed.message }
  }
  onProgress?.(100)
  return { success: true, data: completed.data }
}
