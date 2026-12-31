import { boRequest, rememberCourseRevision, withCourseRevision, type ApiFailure } from './api'
import { notifySessionChanged } from './navigation'
import { serverText } from './i18n/serverText'

export type UploadResult<T> =
  | { success: true; data: T }
  | ({ success: false; error: string; errorMessage?: string } & Pick<ApiFailure, 'status' | 'details' | 'requestId'>)

export type UploadProgress = { pct: number; loaded: number; total: number }

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000

/**
 * 带上传进度的单次上传（fetch 无法拿到上传进度，用 XHR 的 upload.onprogress）。
 * 超时/断网都收敛成稳定错误码，页面可以给出「可重试」的明确提示。
 */
export function uploadFileWithProgress<T>(
  url: string,
  file: Blob,
  onProgress?: (pct: number, loaded: number, total: number) => void,
  opts?: {
    field?: string
    fields?: Record<string, string>
    method?: 'POST' | 'PUT'
    signal?: AbortSignal
    timeoutMs?: number
  },
): Promise<UploadResult<T>> {
  return new Promise((resolve) => {
    if (opts?.signal?.aborted) {
      resolve({ success: false, error: 'ABORTED' })
      return
    }
    const xhr = new XMLHttpRequest()
    xhr.open(opts?.method ?? 'POST', url)
    // Cover binding changes the course draft. Byte uploads alone do not.
    if (/\/cover(?:\?|$)/.test(url)) {
      const revision = new Headers(withCourseRevision(url, { method: opts?.method ?? 'POST' })?.headers).get('if-match')
      if (revision) xhr.setRequestHeader('If-Match', revision)
    }
    xhr.withCredentials = true
    xhr.timeout = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        onProgress?.(
          Math.round((event.loaded / event.total) * 100),
          event.loaded,
          event.total,
        )
      }
    }
    xhr.onload = () => {
      if (xhr.status === 401 || xhr.status === 403) notifySessionChanged()
      const requestId = xhr.getResponseHeader?.('x-request-id') || undefined
      try {
        const body = JSON.parse(xhr.responseText) as {
          success?: boolean
          data?: T
          error?: { code?: string; message?: string; details?: unknown } | null
        } | null
        if (xhr.status >= 200 && xhr.status < 300 && body?.success === true) {
          rememberCourseRevision(url, xhr.getResponseHeader?.('etag') ?? null)
          resolve({ success: true, data: body.data as T })
        } else
          resolve({
            success: false,
            error: typeof body?.error?.code === 'string' ? body.error.code : `HTTP_${xhr.status}`,
            errorMessage: serverText(body?.error?.message),
            status: xhr.status,
            requestId,
            ...(body?.error?.details && typeof body.error.details === 'object' && !Array.isArray(body.error.details)
              ? { details: body.error.details as Record<string, unknown> } : {}),
          })
      } catch {
        // 响应体不是 JSON 信封（多为网关 5xx/504 或单请求被边缘切断），带上真实状态码便于定位
        resolve({
          success: false,
          status: xhr.status,
          requestId,
          error: `HTTP_${xhr.status}`,
          errorMessage: `HTTP ${xhr.status}${xhr.statusText ? ` ${xhr.statusText}` : ''}`,
        })
      }
    }
    xhr.onerror = () => resolve({ success: false, error: 'NETWORK_ERROR' })
    xhr.ontimeout = () => resolve({ success: false, error: 'TIMEOUT' })
    xhr.onabort = () => resolve({ success: false, error: 'ABORTED' })
    const onSignalAbort = () => xhr.abort()
    opts?.signal?.addEventListener('abort', onSignalAbort, { once: true })
    const form = new FormData()
    form.append(opts?.field ?? 'file', file)
    for (const [key, value] of Object.entries(opts?.fields ?? {})) form.append(key, value)
    xhr.onloadend = () => opts?.signal?.removeEventListener('abort', onSignalAbort)
    xhr.send(form)
  })
}

/** 可重试的错误：网络、超时、网关 5xx；4xx 业务错误不重试，直接把原因给用户。 */
export function isRetryableUploadError(code: string): boolean {
  if (code === 'NETWORK_ERROR' || code === 'TIMEOUT') return true
  const match = /^HTTP_(\d{3})$/.exec(code)
  return Boolean(match && Number(match[1]) >= 500)
}

export function formatBytes(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value >= 100 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
}

export type ChunkedUploadResult<T> =
  | { success: true; data: T }
  | { success: false; cancelled: true; sessionId: string; confirmation: Promise<boolean> }
  | { success: false; cancelled?: false; failure: ApiFailure; stage: 'start' | 'chunk' | 'complete'; resumeSessionId?: string }

// Older servers acknowledge unknown sessions as cancelled. A transport
// abort or a bare HTTP 200 cannot confirm server-side cleanup.
export async function cancelMediaUpload(courseId: string, sessionId: string): Promise<boolean> {
  const result = await boRequest<{ cancelled: boolean; cleanupConfirmed?: boolean }>(
    `/api/backoffice/courses/${courseId}/media/sessions/${sessionId}`,
    { method: 'DELETE', signal: AbortSignal.timeout(10_000) },
  )
  return result.success && result.data?.cancelled === true && result.data.cleanupConfirmed === true
}

export interface ChunkedUploadCallbacks {
  /** 分块上传进度（附带整体已传字节，用于显示 MB 与剩余时间） */
  onProgress?: (progress: UploadProgress) => void
  /** 所有分块传完、服务端正在合并/校验 */
  onProcessing?: () => void
  signal?: AbortSignal
}

/**
 * 大文件分块上传：先开会话拿 chunkSize，再逐块 PUT，最后 complete。
 * 每块失败自动重试（最多 3 次），用户取消时主动释放服务端会话。
 * 用于视频等 100MB+ 文件：单请求会被 CloudFront/App Runner 中途切断。
 */
export async function uploadMediaInChunks<T extends { id: string }>(
  params: { courseId: string; file: File; callbacks?: ChunkedUploadCallbacks; resumeSessionId?: string },
): Promise<ChunkedUploadResult<T>> {
  const { courseId, file, callbacks } = params
  const signal = callbacks?.signal
  const invalid: ApiFailure = { success: false, data: null, error: 'INTERNAL_ERROR', code: 'INVALID_RESPONSE' }
  const base = `/api/backoffice/courses/${courseId}/media`
  const chunkUrl = (sessionId: string, index: number) =>
    `${base}/sessions/${sessionId}/chunk?index=${index}`

  async function complete(sessionId: string): Promise<ChunkedUploadResult<T>> {
    callbacks?.onProcessing?.()
    const done = await boRequest<T>(`${base}/sessions/${sessionId}/complete`, { method: 'POST' })
    if (done.success) {
      if (typeof done.data?.id === 'string' && done.data.id.trim()) return done
      return { success: false, stage: 'complete', failure: invalid, resumeSessionId: sessionId }
    }
    // On a lost response, confirm the original session instead of sending all
    // bytes again. A definitive rejection (e.g. expired session) ends recovery.
    const uncertain = !done.status || done.status >= 500 || done.status < 400 ||
      done.status === 408 || done.status === 429 || done.code === 'UPLOAD_NOT_ACTIVE'
    return { success: false, stage: 'complete', failure: done, resumeSessionId: uncertain ? sessionId : undefined }
  }

  if (params.resumeSessionId) return complete(params.resumeSessionId)
  const init = await boRequest<{ sessionId: string; chunkSize: number }>(`${base}/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ fileName: file.name, bytesTotal: file.size }),
  })
  if (!init.success) {
    return { success: false, stage: 'start', failure: init }
  }
  if (typeof init.data?.sessionId !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(init.data.sessionId) ||
    !Number.isSafeInteger(init.data.chunkSize) || init.data.chunkSize < 1) {
    return { success: false, stage: 'start', failure: invalid }
  }
  const { sessionId, chunkSize } = init.data
  const total = file.size
  let sent = 0

  const stopped = () => ({
    success: false, cancelled: true, sessionId,
    confirmation: cancelMediaUpload(courseId, sessionId),
  } as const)

  for (let index = 0; sent < total; index++) {
    if (signal?.aborted) return stopped()
    const start = index * chunkSize
    const blob = file.slice(start, Math.min(start + chunkSize, total))
    let attempt = 0
    let chunkResult: UploadResult<unknown> = { success: false, error: 'NETWORK_ERROR' }
    while (attempt < 3) {
      chunkResult = await uploadFileWithProgress(
        chunkUrl(sessionId, index),
        blob,
        (pct, loaded) => {
          callbacks?.onProgress?.({
            pct: Math.min(99, Math.round(((sent + (blob.size * pct) / 100) / total) * 100)),
            loaded: sent + loaded,
            total,
          })
        },
        { field: 'chunk', method: 'PUT', signal },
      )
      if (chunkResult.success) break
      if (chunkResult.error === 'ABORTED' || !isRetryableUploadError(chunkResult.error)) break
      attempt += 1
      if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 600 * attempt))
    }
    if (!chunkResult.success) {
      if (chunkResult.error === 'ABORTED') return stopped()
      void cancelMediaUpload(courseId, sessionId)
      const { error, status, requestId, details } = chunkResult
      return {
        success: false, stage: 'chunk',
        failure: {
          success: false, data: null, error: 'INTERNAL_ERROR', status, requestId, details,
          code: error === 'TIMEOUT' ? 'REQUEST_TIMEOUT' : error,
        },
      }
    }
    sent += blob.size
    callbacks?.onProgress?.({ pct: Math.min(99, Math.round((sent / total) * 100)), loaded: sent, total })
  }

  if (signal?.aborted) return stopped()
  return complete(sessionId)
}
