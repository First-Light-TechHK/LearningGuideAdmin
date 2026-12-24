import { useLayoutEffect, useRef, useState } from 'react'
import type { AxiosProgressEvent } from 'axios'
import { App, Button } from '../ui'
import { saveFileDownload, type DownloadOptions, type FileDownload } from '../../api/fileDownload'
import { formatBytes } from '../../backoffice/lib/upload'
import { tokens } from '../../theme/tokens'
import { useKText } from './i18n'

type Phase = 'uploading' | 'uploadPreview' | 'uploadApply' | 'converting' | 'processing' | 'validating'
  | 'reading' | 'reviewing' | 'writing' | 'generating' | 'receiving' | 'planning' | 'checking' | 'refreshing'
type Progress = { name: string; phase: Phase; loaded?: number; total?: number; cancel?: () => void; ordinal?: string }

export function uncertainWrite(error: unknown) {
  return (error as { uncertain?: boolean })?.uncertain === true
}

function renderProgress({ name, phase, loaded, total, cancel, ordinal }: Progress, text: ReturnType<typeof useKText>['text']) {
  const label = text('transfer.' + phase)
  const percent = total && loaded != null ? Math.min(99, Math.floor(100 * loaded / total)) : undefined
  return <div style={{ marginBlock: 10, minWidth: 0, width: '100%', fontSize: 13 }}>
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      <span role="status" style={{ flex: '1 1 160px', overflowWrap: 'anywhere' }}>
        <strong>{ordinal}{label}</strong> · {name}
      </span>
      {loaded != null && <span style={{ fontVariantNumeric: 'tabular-nums' }}>
        {formatBytes(loaded)}{total ? ' / ' + formatBytes(total) + ' · ' + percent + '%' : ''}
      </span>}
      {cancel && <Button size="small" onClick={cancel}>{text('transfer.cancel')}</Button>}
    </div>
    <progress aria-label={label + ' · ' + name} max={100} value={percent}
      style={{ display: 'block', width: '100%', height: 12, accentColor: tokens.color.primary, marginTop: 4 }} />
  </div>
}

export function useFileTransfer(scope?: string | null) {
  const { text } = useKText()
  const { message } = App.useApp()
  const active = useRef<AbortController | null>(null)
  const [state, setState] = useState<(Progress & { scope?: string | null })>()
  if (state && state.scope !== scope) setState(undefined)
  useLayoutEffect(() => {
    return () => {
      active.current?.abort()
      active.current = null
    }
  }, [scope])

  function begin(name: string, phase: Phase, cancel?: () => void, ordinal?: string) {
    active.current?.abort()
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    const current = () => active.current === controller && !signal.aborted
    const update = (next: Phase, loaded?: number, total?: number, filename = name) => {
      if (current()) setState({ scope, name: filename, phase: next, loaded, total, cancel, ordinal })
    }
    update(phase)
    const finish = () => {
      if (active.current !== controller) return
      active.current = null
      setState(undefined)
    }
    const upload = (processing: Phase) => ({
      signal,
      onUploadProgress: ({ loaded, total }: Pick<AxiosProgressEvent, 'loaded' | 'total'>) => {
        if (total && loaded >= total) update(processing)
        else update(phase, loaded, total)
      },
    })
    return { signal, current, update, finish, upload, abort: () => controller.abort() }
  }

  async function download(name: string, fetchFile: (options: DownloadOptions) => Promise<FileDownload>, ordinal?: string) {
    const job = begin(name, 'generating', () => {
      job.abort()
      message.info(text('transfer.cancelled'))
    }, ordinal)
    try {
      const file = await fetchFile({
        signal: job.signal,
        progress: (filename, loaded, total) => job.update('receiving', loaded, total, filename),
      })
      if (!job.current()) return false
      saveFileDownload(file)
      message.success(text('transfer.handed', { name: file.filename }))
      return true
    } catch (error) {
      if (!job.current()) return false
      if (error instanceof TypeError || (error as Error).name === 'TimeoutError') throw new Error(text('transfer.interrupted'))
      throw error
    } finally {
      job.finish()
    }
  }

  return { begin, download, progress: state && renderProgress(state, text) }
}
