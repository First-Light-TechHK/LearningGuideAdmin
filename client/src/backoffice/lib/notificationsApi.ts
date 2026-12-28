import type { ApiResult } from './api'
import { boRequest, postJson } from './api'
import type {
  AudienceResponse,
  BroadcastDetailResponse,
  BroadcastDraftInput,
  BroadcastListResponse,
  NotificationChannel,
  NotificationCopy,
  NotificationLanguage,
  SendLogDetailResponse,
  SendLogResponse,
  TemplateUpdateInput,
  TemplatesResponse,
} from '../contracts/notifications'

const BASE = '/api/backoffice/notifications'
const SEND_LOG_SCOPE = { category: 'subscription', channel: 'in_app' } as const

function patchJson<T>(url: string, body: unknown): Promise<ApiResult<T>> {
  return boRequest<T>(url, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

export const notificationsApi = {
  templates(): Promise<ApiResult<TemplatesResponse>> {
    return boRequest<TemplatesResponse>(`${BASE}/templates`)
  },

  updateTemplate(id: string, input: TemplateUpdateInput): Promise<ApiResult<{ ok: true; template: TemplatesResponse['templates'][number] }>> {
    return boRequest(`${BASE}/templates/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    })
  },

  testTemplate(
    id: string,
    input: {
      channel: NotificationChannel
      language: NotificationLanguage
      copy?: Partial<Record<NotificationLanguage, NotificationCopy>>
    },
  ): Promise<ApiResult<Record<string, unknown>>> {
    return postJson(`${BASE}/templates/${encodeURIComponent(id)}/test`, input)
  },

  audiences(): Promise<ApiResult<AudienceResponse>> {
    return boRequest<AudienceResponse>(`${BASE}/audiences`)
  },

  broadcasts(page = 1): Promise<ApiResult<BroadcastListResponse>> {
    return boRequest<BroadcastListResponse>(`${BASE}/broadcasts?page=${page}`)
  },

  createBroadcast(input: BroadcastDraftInput & { creationId?: string }): Promise<ApiResult<{ ok: true; broadcast: unknown }>> {
    return postJson(`${BASE}/broadcasts`, input)
  },

  testBroadcast(
    input: BroadcastDraftInput & { language: NotificationLanguage },
  ): Promise<ApiResult<{ ok: true; sentTo?: string }>> {
    return postJson(`${BASE}/broadcasts/test`, input)
  },

  broadcast(id: string): Promise<ApiResult<BroadcastDetailResponse>> {
    return boRequest<BroadcastDetailResponse>(`${BASE}/broadcasts/${encodeURIComponent(id)}`)
  },

  patchBroadcast(
    id: string,
    body: Record<string, unknown>,
  ): Promise<ApiResult<{ ok: true; broadcast?: unknown; recipients?: number; withdrawn?: number }>> {
    return patchJson(`${BASE}/broadcasts/${encodeURIComponent(id)}`, body)
  },

  sendLog(query: Record<string, string | number | undefined>): Promise<ApiResult<SendLogResponse>> {
    const params = new URLSearchParams(SEND_LOG_SCOPE)
    for (const [key, value] of Object.entries(query)) {
      if (key in SEND_LOG_SCOPE || value === undefined || value === '') continue
      params.set(key, String(value))
    }
    return boRequest<SendLogResponse>(`${BASE}/send-log?${params.toString()}`)
  },

  sendLogDetail(id: string): Promise<ApiResult<SendLogDetailResponse>> {
    return boRequest<SendLogDetailResponse>(`${BASE}/send-log/${encodeURIComponent(id)}?${new URLSearchParams(SEND_LOG_SCOPE).toString()}`)
  },
}
