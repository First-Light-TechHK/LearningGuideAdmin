import { useEffect, useRef, useState } from 'react'
import { useActionLock } from '../../lib/useActionLock'
import { Alert, Button, Card, Empty, Input, Modal, Space, Spin, Tag } from 'antd'
import { OverflowSegmented as Segmented } from '../ui'
import { Link } from 'react-router-dom'
import { boRequest, postJson, type ApiFailure } from '../../backoffice/lib/api'
import { useWorkspaceAccess } from '../../backoffice/lib/workspaceAccessState'
import type { CoursewareUsages, CoursewareVersion } from '../../api/courseware'
import { useKText } from './i18n'
import { useFileTransfer } from './FileTransfer'
import { isRetryableUploadError, uploadFileWithProgress } from '../../backoffice/lib/upload'

type ConfirmAction = 'withdraw' | 'archive' | 'delete'

const COURSEWARE_ID_EXAMPLE = 'st-slider'

function CoursewareReferences({ references }: { references: CoursewareUsages }) {
  const { locale, text } = useKText()
  return <ul style={{ paddingInlineStart: 20 }}>
    {(['drafts', 'live'] as const).map((kind) => <li key={kind}>{text(`courseware.${kind}`)} ({references[kind].length})<ul>
      {references[kind].map((item) => <li key={`${item.courseId}:${item.id}`}>
        {item.courseTitle} · {item.code}{item.liveStatus ? ` · ${text(`courseware.courseStatus.${item.liveStatus}`)}` : ''}{' '}
        <Link to={`/${locale}/course/${encodeURIComponent(item.courseId)}?tab=content&lessonId=${encodeURIComponent(item.id)}#lesson-courseware`}>{text('courseware.editLesson')}</Link>
      </li>)}
    </ul></li>)}
  </ul>
}

function CoursewarePreview({ version }: { version: CoursewareVersion }) {
  const { text } = useKText()
  const channel = useRef<MessagePort>(null)
  const [events, setEvents] = useState<unknown[]>([])
  const [src, setSrc] = useState('')
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => () => channel.current?.close(), [])
  const manifest = version.manifest
  useEffect(() => {
    const controller = new AbortController()
    void boRequest<{ url: string }>(`/api/courseware/${version.id}/preview-link`, { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return
      if (result.success) setSrc(result.data.url)
      else setError(result.message || text('courseware.failed'))
    })
    return () => controller.abort()
  }, [version.id, manifest, text, attempt])
  return <div style={{ display: 'grid', gap: 12 }}>
    {error && <Alert type="error" message={error} action={<Button onClick={() => { setError(''); setAttempt((value) => value + 1) }}>{text('courseware.retry')}</Button>} />}
    {!src && !error && <Spin />}
    {src && <iframe
      title={manifest.title}
      src={src}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      style={{ border: '1px solid #e8edf5', borderRadius: 8, width: '100%', height: 680 }}
      onLoad={(event) => {
        if (manifest.protocol !== 1) return
        channel.current?.close()
        const { port1, port2 } = new MessageChannel()
        channel.current = port1
        port1.onmessage = ({ data }) => {
          if (data?.type !== 'state') return
          try {
            const snapshot = JSON.stringify(data.state)
            if (snapshot && snapshot.length <= 12000) setEvents((previous) => [JSON.parse(snapshot), ...previous].slice(0, 5))
          } catch {
            setEvents([])
          }
        }
        event.currentTarget.contentWindow?.postMessage({ type: 'courseware:init', protocol: 1, inputs: Object.fromEntries(Object.entries(manifest.inputs).flatMap(([key, field]) => field.default === undefined ? [] : [[key, field.default]])) }, '*', [port2])
      }}
    />}
    {manifest.protocol === 1 && <details open><summary>{text('courseware.diagnostics')}</summary>
      <pre style={{ whiteSpace: 'pre-wrap', maxHeight: 240, overflow: 'auto' }}>{events.length ? JSON.stringify(events, null, 2) : text('courseware.waiting')}</pre>
    </details>}
  </div>
}

export function CoursewarePanel() {
  const { text } = useKText()
  const access = useWorkspaceAccess()
  const [versions, setVersions] = useState<CoursewareVersion[] | null>(null)
  const [selected, setSelected] = useState('')
  const [file, setFile] = useState<File>()
  const fileInput = useRef<HTMLInputElement>(null)
  const transfer = useFileTransfer()
  const [slug, setSlug] = useState('')
  const [label, setLabel] = useState('v1')
  const [draft, setDraft] = useState<string | null>(null)
  const [filter, setFilter] = useState<'active' | 'archived'>('active')
  const [usages, setUsages] = useState<{ id: string; data: CoursewareUsages } | null>(null)
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null)
  const [confirmError, setConfirmError] = useState('')
  const [busy, setBusy] = useState(false)
  const actions = useActionLock()
  const usageRequests = useRef(new Map<string, Promise<void>>())
  const usageVersion = useRef(0)
  const [error, setError] = useState('')
  const visibleVersions = versions?.filter((item) => Boolean(item.archivedAt) === (filter === 'archived'))
  const version = visibleVersions?.find((item) => item.id === selected)
  const references = usages?.id === selected ? usages.data : null
  const needsReferences = confirmAction === 'delete' || confirmAction === 'withdraw'
  const blocked = references && (confirmAction === 'delete'
    ? references.drafts.length > 0 || references.live.length > 0
    : confirmAction === 'withdraw' && references.live.some((record) => record.liveStatus === 'ONLINE'))

  useEffect(() => {
    let active = true
    void boRequest<CoursewareVersion[]>('/api/courseware').then((result) => {
      if (!active) return
      setVersions(result.data ?? [])
      if (!result.success) setError(result.message || text('courseware.failed'))
    })
    return () => { active = false }
  }, [text])

  async function refresh(action: () => Promise<{ success: true } | ApiFailure>, onError?: (failure: ApiFailure) => void) {
    const unlock = actions.acquire()
    if (!unlock) return false
    setBusy(true)
    setError('')
    try {
      const result = await action()
      if (!result.success) {
        if (onError) onError(result)
        else setError(result.message || text('courseware.failed'))
        return false
      }
      const refreshed = await boRequest<CoursewareVersion[]>('/api/courseware')
      if (refreshed.success) setVersions(refreshed.data)
      else setError(refreshed.message || text('courseware.failed'))
      setDraft(null)
      return true
    } finally { setBusy(false); unlock() }
  }

  async function loadReferences(id: string, forConfirmation = false) {
    const key = `${id}:${forConfirmation}`
    if (usageRequests.current.has(key)) return usageRequests.current.get(key)
    const version = ++usageVersion.current
    setUsages(null)
    const request = boRequest<CoursewareUsages>(`/api/courseware/${id}/usages`).then((result) => {
      if (usageVersion.current !== version) return
      if (result.success) setUsages({ id, data: result.data })
      else if (forConfirmation) setConfirmError(result.message || text('courseware.failed'))
      else setError(result.message || text('courseware.failed'))
    }).finally(() => {
      if (usageRequests.current.get(key) === request) usageRequests.current.delete(key)
    })
    usageRequests.current.set(key, request)
    return request
  }

  function requestAction(action: ConfirmAction) {
    if (!version || actions.isLocked()) return
    setConfirmAction(action)
    setConfirmError('')
    if (action !== 'archive') void loadReferences(version.id, true)
  }

  async function confirmChange() {
    if (!version || !confirmAction || actions.isLocked()) return
    const id = version.id
    const action = confirmAction
    setConfirmError('')
    const changed = await refresh(
      () => action === 'delete'
        ? boRequest(`/api/courseware/${id}`, { method: 'DELETE' })
        : postJson(`/api/courseware/${id}/${action}`, {}),
      (failure) => {
        setConfirmError(failure.message || text('courseware.failed'))
        if (failure.code === 'COURSEWARE_IN_USE' && Array.isArray(failure.details?.drafts) && Array.isArray(failure.details?.live)) {
          setUsages({ id, data: failure.details as CoursewareUsages })
        }
      },
    )
    if (changed) {
      setConfirmAction(null)
      if (action !== 'withdraw') setSelected('')
      setUsages(null)
    }
  }

  async function upload() {
    if (!file || actions.isLocked()) return
    const job = transfer.begin(file.name, 'uploading')
    const { signal, onUploadProgress } = job.upload('processing')
    try {
      await refresh(async () => {
        const result = await uploadFileWithProgress<CoursewareVersion>('/api/courseware', file,
          (_, loaded, total) => onUploadProgress({ loaded, total }), { fields: { coursewareId: slug, label }, signal })
        if (!result.success) {
          let reason = result.errorMessage || text('courseware.failed')
          if (isRetryableUploadError(result.error) && job.current()) {
            job.update('checking')
            const latest = await boRequest<CoursewareVersion[]>('/api/courseware')
            if (latest.success) {
              setVersions(latest.data)
              const match = latest.data.find(item => item.coursewareId === slug.trim().toLowerCase() && item.label === label.trim())
              if (match) {
                setFilter(match.archivedAt ? 'archived' : 'active')
                setSelected(match.id)
              }
            }
            reason = text('transfer.uncertain')
          }
          return { success: false, data: null, error: 'INTERNAL_ERROR', message: reason }
        }
        job.update('refreshing')
        setFilter('active')
        setSelected(result.data.id)
        setUsages(null)
        setFile(undefined)
        if (fileInput.current) fileInput.current.value = ''
        return { success: true }
      })
    } catch (cause) {
      if (job.current()) setError((cause as Error).message)
    } finally { job.finish() }
  }

  return <section style={{ padding: 24, overflow: 'auto', height: '100%', display: 'grid', gap: 16, alignContent: 'start' }}>
    <h2 style={{ margin: 0 }}>{text('tabs.courseware')}</h2>
    {error && <Alert type="error" showIcon message={error} />}
    {access.canCreate && <Card size="small" title={text('courseware.upload')}>
      <Space wrap>
        <Input disabled={busy} aria-label={text('courseware.id')} placeholder={COURSEWARE_ID_EXAMPLE} value={slug} onChange={(event) => setSlug(event.target.value)} />
        <Input disabled={busy} aria-label={text('courseware.version')} placeholder="v1" value={label} onChange={(event) => setLabel(event.target.value)} />
        <input disabled={busy} ref={fileInput} aria-label={text('courseware.upload')} type="file" accept=".html,.zip" onChange={(event) => setFile(event.target.files?.[0])} />
        <Button type="primary" disabled={!file || !slug || !label} loading={busy} onClick={upload}>{text('courseware.upload')}</Button>
      </Space>
      {transfer.progress}
    </Card>}
    <div><Segmented value={filter} disabled={busy} onChange={(value) => {
      if (actions.isLocked()) return
      usageVersion.current++
      usageRequests.current.clear()
      setFilter(value === 'archived' ? 'archived' : 'active')
      setSelected('')
      setDraft(null)
      setUsages(null)
    }} options={[
      { value: 'active', label: text('courseware.activeList') },
      { value: 'archived', label: text('courseware.ARCHIVED') },
    ]} /></div>
    {!visibleVersions ? <Spin /> : visibleVersions.length === 0 ? <Empty description={text(filter === 'archived' ? 'courseware.emptyArchived' : 'courseware.empty')} /> : <Card size="small">
      <div style={{ display: 'grid', gap: 8 }}>
        {visibleVersions.map((item) => <Space key={item.id} wrap>
          <Button type={selected === item.id ? 'primary' : 'default'} disabled={busy} onClick={() => {
            if (actions.isLocked() || selected === item.id) return
            usageVersion.current++
            usageRequests.current.clear()
            setSelected(item.id)
            setDraft(null)
            setUsages(null)
          }}>{item.manifest.title} · {item.label}</Button>
          <Tag>{text(`courseware.${item.status}`)}</Tag>
          {item.archivedAt && <Tag>{text('courseware.ARCHIVED')}</Tag>}
          {item.manifest.protocol === 1 && <Tag color="blue">{text('courseware.aiTutor')}</Tag>}
        </Space>)}
      </div>
    </Card>}
    {version && <Card size="small" title={version.manifest.title}>
      <Space wrap style={{ marginBottom: 12 }}>
        {access.canEdit && version.status === 'DRAFT' && <Button disabled={busy} onClick={() => setDraft(JSON.stringify(version.manifest, null, 2))}>{text('courseware.edit')}</Button>}
        {access.canPublish && !version.archivedAt && version.status !== 'PUBLISHED' && <Button type="primary" loading={busy} onClick={() => void refresh(() => postJson(`/api/courseware/${version.id}/publish`, {}))}>{text(version.status === 'DRAFT' ? 'courseware.publish' : 'courseware.republish')}</Button>}
        {access.canPublish && !version.archivedAt && version.status === 'PUBLISHED' && <Button disabled={busy} onClick={() => requestAction('withdraw')}>{text('courseware.withdraw')}</Button>}
        {access.canPublish && !version.archivedAt && version.status !== 'DRAFT' && <Button disabled={busy} onClick={() => requestAction('archive')}>{text('courseware.archive')}</Button>}
        {access.canPublish && version.archivedAt && <Button type="primary" loading={busy} onClick={() => void refresh(() => postJson(`/api/courseware/${version.id}/unarchive`, {})).then((changed) => {
          if (changed) setFilter('active')
        })}>{text('courseware.unarchive')}</Button>}
        <Button disabled={busy} onClick={() => void loadReferences(version.id)}>{text('courseware.usages')}</Button>
        {access.canDelete && <Button danger disabled={busy} onClick={() => requestAction('delete')}>{text('courseware.delete')}</Button>}
      </Space>
      {references && !confirmAction && <CoursewareReferences references={references} />}
      {confirmAction && <Modal
        open
        title={text(`courseware.${confirmAction}`)}
        okText={text(`courseware.${confirmAction}`)}
        cancelText={text('courseware.cancel')}
        confirmLoading={busy}
        okButtonProps={{ disabled: Boolean(blocked || (needsReferences && !references)), danger: confirmAction === 'delete' }}
        onOk={() => void confirmChange()}
        onCancel={() => {
          if (actions.isLocked()) return
          usageVersion.current++
          usageRequests.current.clear()
          setConfirmAction(null)
        }}
      >
        <strong>{version.manifest.title} · {version.label}</strong>
        <p>{text(`courseware.confirm.${confirmAction}`)}</p>
        {blocked && <Alert type="warning" message={text(confirmAction === 'delete' ? 'courseware.deleteBlocked' : 'courseware.withdrawBlocked')} />}
        {confirmError && <Alert type="error" message={confirmError} />}
        {needsReferences && (references
          ? <CoursewareReferences references={references} />
          : !confirmError && <Spin />)}
      </Modal>}
      {draft !== null && <div style={{ marginBottom: 12 }}>
        <Input.TextArea aria-label={text('courseware.edit')} rows={10} value={draft} onChange={(event) => setDraft(event.target.value)} />
        <Space style={{ marginTop: 8 }}>
          <Button loading={busy} onClick={() => {
            try { JSON.parse(draft) } catch { setError(text('courseware.invalidJson')); return }
            void refresh(() => boRequest(`/api/courseware/${version.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: draft }))
          }}>{text('courseware.save')}</Button>
          <Button onClick={() => setDraft(null)}>{text('courseware.cancel')}</Button>
        </Space>
      </div>}
      <CoursewarePreview key={version.id} version={version} />
    </Card>}
  </section>
}
