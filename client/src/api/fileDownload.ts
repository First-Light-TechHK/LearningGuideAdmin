import { notifySessionChanged } from '../backoffice/lib/navigation'
import { serverText } from '../backoffice/lib/i18n/serverText'

export type FileDownload = { blob: Blob; filename: string }

export class DownloadResponseError extends Error {
  readonly status: number
  readonly details?: Record<string, unknown>

  constructor(message: string, status: number, details?: Record<string, unknown>) {
    super(message)
    this.status = status
    this.details = details
  }
}

export type DownloadOptions = {
  signal: AbortSignal
  progress: (filename: string, loaded: number, total?: number) => void
}

export async function fetchFileDownload(url: string, fallback: string, request?: RequestInit, options?: DownloadOptions): Promise<FileDownload> {
  if (!options) return readDownload(url, fallback, request)
  const timeout = new AbortController()
  const signal = AbortSignal.any([options.signal, timeout.signal])
  const expire = () => timeout.abort(new DOMException('Timeout', 'TimeoutError'))
  let timer = setTimeout(expire, 180000)
  try {
    return await readDownload(url, fallback, { ...request, signal }, (name, loaded, total) => {
      clearTimeout(timer)
      timer = setTimeout(expire, 180000)
      options.progress(name, loaded, total)
    })
  } finally {
    clearTimeout(timer)
  }
}

async function readDownload(url: string, fallback: string, request?: RequestInit, progress?: DownloadOptions['progress']): Promise<FileDownload> {
  const response = await fetch(url, { ...request, credentials: 'include' })
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) notifySessionChanged()
    const body = await response.json().catch(() => null) as { error?: { message?: string; details?: Record<string, unknown> } } | null
    throw new DownloadResponseError(serverText(body?.error?.message), response.status, body?.error?.details)
  }
  const disposition = response.headers.get('Content-Disposition') ?? ''
  const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1]
  const plain = disposition.match(/filename="?([^";]+)"?/i)?.[1]
  let filename = plain ?? fallback
  if (encoded) {
    try { filename = decodeURIComponent(encoded) } catch { /* Fall back to the plain filename. */ }
  }
  if (!progress || !response.body) return { blob: await response.blob(), filename }
  // Fetch decodes compressed bodies, but Content-Length describes the encoded bytes.
  const encoding = response.headers.get('Content-Encoding')
  const length = Number(response.headers.get('Content-Length'))
  const total = (!encoding || encoding === 'identity') && Number.isSafeInteger(length) && length > 0 ? length : undefined
  const reader = response.body.getReader()
  let loaded = 0
  const parts: BlobPart[] = []
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      loaded += value.byteLength
      parts.push(value)
      progress(filename, loaded, total && loaded <= total ? total : undefined)
    }
  } finally {
    reader.releaseLock()
  }
  if (total && loaded < total) throw new Error(serverText(null))
  return { blob: new Blob(parts, { type: response.headers.get('Content-Type') ?? '' }), filename }
}

export function saveFileDownload({ blob, filename }: FileDownload) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.append(link)
  try {
    link.click()
  } finally {
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}
