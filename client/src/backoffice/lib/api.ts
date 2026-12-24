import type { ErrorCode } from '../contracts/envelope'
import { serverText } from './i18n/serverText'
import { notifySessionChanged } from './navigation'

const KNOWN_ERRORS: ReadonlySet<string> = new Set<ErrorCode>([
  'INVALID_INPUT',
  'INVALID_EMPLOYEE_ACCOUNT',
  'INVALID_CREDENTIALS',
  'ACCOUNT_NOT_ACTIVE',
  'EMAIL_NOT_VERIFIED',
  'NOT_AUTHORISED',
  'RATE_LIMITED',
  'PROTECTED_ADMIN_ACCOUNT',
  'INVALID_TOKEN',
  'TOKEN_EXPIRED',
  'TOKEN_ALREADY_USED',
  'DUPLICATE_EMAIL',
  'PASSWORD_TOO_WEAK',
  'PASSWORD_MISMATCH',
  'PASSWORD_SAME_AS_CURRENT',
  'INTERNAL_ERROR',
])

/**
 * 失败结果：`error` 仍是收敛后的 ErrorCode（旧页面照用），
 * `code` 是服务器原样的错误码，`details` 是服务器的 error.details（行号、名字、冲突项……），
 * 课程页面靠这两项告诉用户具体哪里出了问题（lib/courseErrors.ts）。
 */
export type ApiFailure = {
  success: false
  data: null
  error: ErrorCode
  message?: string
  code?: string
  details?: Record<string, unknown>
  status?: number
  requestId?: string
}

export type ApiResult<T> = { success: true; data: T; error: null } | ApiFailure

/**
 * 后端统一信封是 { success, data, error: { code, message } }；
 * 页面只关心稳定错误码，这里收敛成 ErrorCode，未知错误一律 INTERNAL_ERROR。
 */
/**
 * 课程草稿乐观并发（PRD §23）：服务端在课程读写响应里给 `ETag: "r<revision>"`，
 * 这里按课程记住最新的一个，之后对同一课程的写请求自动带 `If-Match`。
 * 别人在你打开之后改过课程时，服务端返回 409 COURSE_STALE，页面显示"请刷新"。
 */
const COURSE_URL = /^\/api\/backoffice\/courses\/([0-9a-f-]{36})(?:[/?]|$)/i
const COURSE_ETAG = /^(?:W\/)?"r(\d+)"$/
const courseRevisions = new Map<string, string>()

export function withCourseRevision(url: string, init?: RequestInit): RequestInit | undefined {
  const courseId = url.match(COURSE_URL)?.[1]
  const method = (init?.method ?? 'GET').toUpperCase()
  const etag = courseId ? courseRevisions.get(courseId) : undefined
  if (!etag || method === 'GET' || method === 'HEAD') return init
  const headers = new Headers(init?.headers)
  if (!headers.has('if-match')) headers.set('if-match', etag)
  return { ...init, headers }
}

// Only our draft validator carries a revision. Ordinary HTTP content hashes
// (including Express weak tags) are unrelated to the editor's If-Match.
function draftTag(etag: string | null): string | null {
  const match = etag?.trim().match(COURSE_ETAG)
  return match && Number.isSafeInteger(Number(match[1])) ? `"r${Number(match[1])}"` : null
}

export function rememberCourseRevision(url: string, header: string | null): void {
  const courseId = url.match(COURSE_URL)?.[1]
  const etag = draftTag(header)
  if (!courseId || !etag) return
  const previous = courseRevisions.get(courseId)
  if (!previous || Number(etag.slice(2, -1)) >= Number(previous.slice(2, -1))) courseRevisions.set(courseId, etag)
}

export async function boRequest<T>(
  url: string,
  init?: RequestInit,
  acceptRevision: (commit: () => void) => void = commit => commit(),
): Promise<ApiResult<T>> {
  try {
    // The revision ETag tracks draft writes, while plans can change independently.
    // Never reuse a cached course detail body based on that partial revision.
    const courseDetail = /^\/api\/backoffice\/courses\/[0-9a-f-]{36}(?:\?.*)?$/i.test(url)
    const request = withCourseRevision(url, init)
    const id = url.match(COURSE_URL)?.[1]
    const before = id && courseRevisions.get(id)
    const response = await fetch(url, { credentials: 'same-origin', ...request, ...(courseDetail && (!request?.method || request.method.toUpperCase() === 'GET') ? { cache: 'no-store' } : {}) })
    // 401 / 403 可能是会话失效或角色刚被改：让外壳重读 /api/session 刷新菜单。
    // /api/session 自己就是外壳读取会话的请求，排除掉以免循环。
    if ((response.status === 401 || response.status === 403) && !url.startsWith('/api/session')) {
      notifySessionChanged()
    }
    const body = (await response.json().catch(() => null)) as {
      success?: boolean
      data?: T
      error?: { code?: string; message?: string; details?: unknown } | null
    } | null
    if (response.ok && body?.success === true) {
      if (id) {
        const read = courseDetail && (!request?.method || request.method.toUpperCase() === 'GET')
        const data = body.data as { id?: unknown; courseId?: unknown; revision?: unknown } | undefined
        // A successful read/write can return the complete course even when
        // a proxy strips or weakens the ETag. Only trust the matching course.
        if (read && data?.id != null && data.id !== id) {
          return {success:false, data:null, error:'INTERNAL_ERROR', code:'INVALID_RESPONSE', status:response.status}
        }
        const revision = data?.revision
        const videoWrite = request?.method?.toUpperCase() === 'PUT' && /\/lessons\/[^/]+\/video-segments$/.test(url)
        const matches = videoWrite ? data?.courseId === id : data?.id === id
        const etag = matches && typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0
          ? `"r${revision}"` : draftTag(response.headers.get('etag'))
        // A fresh detail may reconcile a rolled-back legacy claim. An older
        // GET or a replayed write must never undo a later acknowledgement.
        acceptRevision(() => {
          if (read && etag && courseRevisions.get(id) === before) courseRevisions.set(id, etag)
          else rememberCourseRevision(url, etag)
        })
      }
      return { success: true, data: body.data as T, error: null }
    }
    const requestId = response.headers.get('x-request-id')
    const code = typeof body?.error?.code === 'string' ? body.error.code : response.ok ? 'INVALID_RESPONSE' : undefined
    const details = body?.error?.details
    return {
      success: false,
      data: null,
      error: code && KNOWN_ERRORS.has(code) ? (code as ErrorCode) : 'INTERNAL_ERROR',
      message: typeof body?.error?.message === 'string' ? serverText(body.error.message) : undefined,
      status: response.status,
      ...(requestId ? { requestId } : {}),
      ...(code ? { code } : {}),
      ...(details && typeof details === 'object' && !Array.isArray(details) ? { details: details as Record<string, unknown> } : {}),
    }
  } catch (cause) {
    const name = cause instanceof Error ? cause.name : ''
    const code = name === 'TimeoutError' ? 'REQUEST_TIMEOUT'
      : name === 'AbortError' ? 'REQUEST_ABORTED' : 'NETWORK_ERROR'
    return { success: false, data: null, error: 'INTERNAL_ERROR', code }
  }
}

export function postJson<T>(url: string, body: unknown): Promise<ApiResult<T>> {
  return boRequest<T>(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

/** 保持原页面 `const res = await fetch(); await res.json()` 的写法，json() 返回收敛后的信封。 */
export async function boFetch(url: string, init?: RequestInit): Promise<{ json: () => Promise<ApiResult<unknown>> }> {
  const result = await boRequest<unknown>(url, init)
  return { json: async () => result }
}
