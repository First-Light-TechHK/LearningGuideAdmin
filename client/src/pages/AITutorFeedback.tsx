import { useContext, useEffect, useState } from 'react'
import { Alert, App, Button, Drawer, Input, Table, Tag, Tabs } from 'antd'
import { OverflowSelect as Select } from '../components/ui'
import { emptyFeedbackFilters, feedbackApi, feedbackModes, feedbackSource, filterFeedback, type FeedbackFilters, type FeedbackRecord } from '../api/feedback'
import { useAiText } from '../components/ai/i18n'
import { useLocale } from '../backoffice/lib/navigation'
import { useWorkspace } from '../stores/workspaceSession'
import { tokens } from '../theme/tokens'

import { EmployeeContext } from '../backoffice/employeeSession'
import { WorkspaceAccessContext } from '../backoffice/lib/workspaceAccessState'
import { loadTriage, saveTriage, type TriageState, type TriageStore } from '../api/feedbackTriage'
import { FeedbackTriage } from '../components/ai/FeedbackTriage'
import { FeedbackExpertForm } from '../components/ai/FeedbackExpertForm'
import { FeedbackSelection, LegacyTurnLog } from '../components/ai/FeedbackSelection'

const statusColors = { New: 'blue', Triaged: 'gold', Applied: 'green', Dismissed: 'default' } as const

export function AITutorFeedback({ demo = false }: { demo?: boolean }) {
  const employee = useContext(EmployeeContext)
  const access = useContext(WorkspaceAccessContext)
  return <FeedbackContent key={employee?.employeeId ?? 'readonly'} owner={employee?.employeeId ?? ''} canEdit={access?.canEdit ?? false} demo={demo} />
}

function FeedbackContent({ owner, canEdit, demo }: { owner: string; canEdit: boolean; demo: boolean }) {
  const { modal } = App.useApp()
  const { text } = useAiText()
  const locale = useLocale()
  const [loaded] = useState(() => { try { return { store: demo && owner ? loadTriage(owner) : {}, error: false } } catch { return { store: {}, error: true } } })
  const [store, setStore] = useState<TriageStore>(loaded.store)
  const [dirty, setDirty] = useState(false)
  const [expertDirty, setExpertDirty] = useState(false)
  const [storageError, setStorageError] = useState(loaded.error)
  const records = demo ? feedbackSource.list().map((record) => store[record.id] ? { ...record, status: store[record.id].status, resolvedAt: store[record.id].resolvedAt } : record) : []
  const workspace = useWorkspace()
  const [filters, setFilters] = useState<FeedbackFilters>(() =>
    (!demo && workspace.read<FeedbackFilters>('ai.feedback.filters')) || { ...emptyFeedbackFilters })
  const [page, setPage] = useState(() => (!demo && workspace.read<number>('ai.feedback.page')) || 1)
  useEffect(() => {
    if (demo) return
    workspace.write('ai.feedback.filters', filters)
    workspace.write('ai.feedback.page', page)
  }, [workspace, filters, page, demo])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [result, setResult] = useState<{ items: FeedbackRecord[]; total: number; courses: { id: string; title: string }[] }>({ items: [], total: 0, courses: [] })
  const [detail, setDetail] = useState<FeedbackRecord | null>(null)
  const [listError, setListError] = useState(false)
  const [detailError, setDetailError] = useState(false)
  const [loading, setLoading] = useState(!demo)
  const [saving, setSaving] = useState(false)
  const [reload, setReload] = useState(0)
  const selected = demo ? records.find((record) => record.id === selectedId) ?? null : detail?.id === selectedId ? detail : null
  const selection = selected?.scope === 'selection' && selected.type === 'Student' && !selected.scenario
  useEffect(() => {
    if (demo) return
    const request = new AbortController()
    const timer = window.setTimeout(() => {
      setLoading(true)
      setListError(false)
      feedbackApi.list(filters, page, request.signal).then((next) => {
        if (request.signal.aborted) return
        if (page > 1 && next.items.length === 0) setPage(1)
        setResult(next)
      }).catch(() => { if (!request.signal.aborted) setListError(true) })
        .finally(() => { if (!request.signal.aborted) setLoading(false) })
    }, 200)
    return () => { clearTimeout(timer); request.abort() }
  }, [demo, filters, page, reload])
  useEffect(() => {
    if (demo || !selectedId) return
    const request = new AbortController()
    feedbackApi.detail(selectedId, request.signal).then((row) => {
      if (!request.signal.aborted) setDetail(row)
    }).catch(() => { if (!request.signal.aborted) setDetailError(true) })
    return () => request.abort()
  }, [demo, selectedId])
  const close = () => {
    if (saving) return
    const discard = () => { setDirty(false); setExpertDirty(false); setSelectedId(null); setDetail(null) }
    if (dirty || expertDirty) modal.confirm({ title: text('feedback.triage.unsaved'), onOk: discard })
    else discard()
  }
  const saveLive = async (data: object) => {
    if (!selected || !canEdit || saving) throw new Error('storage')
    setSaving(true)
    try {
      const next = await feedbackApi.save(selected.id, { ...data, revision: selected.revision })
      setDetail(next)
      setReload((value) => value + 1)
    } catch (error) {
      throw new Error((error as { code?: string }).code === 'CONFLICT' ? 'conflict' : 'storage')
    } finally { setSaving(false) }
  }
  const save = (state: TriageState) => {
    if (!owner || !canEdit || storageError || !selected) throw new Error('storage')
    if (!demo) return saveLive({
      ...state,
      suggestedAnswer: selected.suggestedAnswer,
      knowledgeUsage: selected.knowledgeUsage,
      expertNote: selected.review?.expertNote,
    })
    const next = { ...store, [selected.id]: state }
    try { saveTriage(owner, next) } catch { setStorageError(true); throw new Error('storage') }
    setStore(next)
  }
  const rows = demo ? filterFeedback(records, filters) : result.items
  const total = demo ? rows.length : result.total
  const courses = demo ? [...new Map(records.map((record) => [record.courseId, record.course])).entries()] : result.courses.map(({ id, title }) => [id, title])
  const update = (patch: Partial<FeedbackFilters>) => { setFilters((current) => ({ ...current, ...patch })); setPage(1) }
  const reset = () => { setFilters({ ...emptyFeedbackFilters }); setPage(1) }
  const options = (key: string, values: string[]) => [
    { value: '', label: text(`feedback.${key}.all`) },
    ...values.map((value) => ({ value, label: text(`feedback.${key}.${value}`) })),
  ]

  return (
    <section aria-label={text('feedback.title')} style={{ height: '100%', overflow: 'auto', padding: tokens.spacing.lg }}>
      <h1 style={{ margin: '0 0 8px', fontSize: tokens.fontSize['3xl'] }}>{text('feedback.title')}</h1>
      <p style={{ color: tokens.color.text.secondary }}>{text('feedback.description')}</p>
      {demo && <p style={{ color: tokens.color.text.secondary }}>{text('feedback.demo')}</p>}
      {storageError && <Alert role="alert" type="error" message={text('feedback.triage.errors.storage')} />}
      {demo && <p>{text('feedback.triage.localOnly')}</p>}
      {listError && <Alert type="error" message={text('feedback.loadError')} action={<Button onClick={() => setReload((value) => value + 1)}>{text('feedback.reload')}</Button>} />}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: tokens.spacing.md, margin: '24px 0' }}>
        <Select aria-label={text('feedback.course')} style={{ width: 180 }} value={filters.courseId}
          options={[{ value: '', label: text('feedback.allCourses') }, ...courses.map(([value, label]) => ({ value, label }))]}
          onChange={(courseId) => update({ courseId })} />
        {demo && <Select aria-label={text('feedback.type.label')} style={{ width: 155 }} value={filters.type}
          options={options('type', ['Student', 'Expert'])} onChange={(type) => update({ type })} />}
        <Select aria-label={text('feedback.mode.label')} style={{ width: 155 }} value={filters.mode}
          options={options('mode', demo ? ['LECTURE', 'SOCRATIC'] : ['LECTURE', 'SOCRATIC', 'ASSESSMENT'])} onChange={(mode) => update({ mode })} />
        <Select aria-label={text('feedback.status.label')} style={{ width: 155 }} value={filters.status}
          options={options('status', ['New', 'Triaged', 'Applied', 'Dismissed'])} onChange={(status) => update({ status })} />
        <Select aria-label={text('feedback.period')} style={{ width: 155 }} value={filters.days}
          options={[0, 7, 30].map((value) => ({ value, label: text(`feedback.days${value}`) }))} onChange={(days) => update({ days })} />
        <Input aria-label={text('feedback.search')} placeholder={text('feedback.search')} value={filters.search} maxLength={200}
          style={{ flex: '1 1 260px' }} onChange={(event) => update({ search: event.target.value })} />
        <Button onClick={reset}>{text('feedback.reset')}</Button>
      </div>
      <div style={{ background: tokens.color.bg.container, border: `1px solid ${tokens.color.border}`, borderRadius: tokens.radius.md, padding: tokens.spacing.lg }}>
        <h2 style={{ fontSize: tokens.fontSize.xl, marginTop: 0 }}>{text('feedback.records', { count: total })}</h2>
        <Table<FeedbackRecord> rowKey="id" dataSource={rows} loading={loading} scroll={{ x: 1250 }}
          locale={{ emptyText: <div><p>{text('feedback.empty')}</p><Button onClick={reset}>{text('feedback.reset')}</Button></div> }}
          pagination={{ current: Math.min(page, Math.max(1, Math.ceil(total / 5))), pageSize: 5, total, showSizeChanger: false, onChange: setPage }}
          columns={[
            { title: text('feedback.id'), dataIndex: 'id', width: 115, render: (id: string) => <Button type="link" title={id.length > 8 && !demo ? id : undefined} onClick={() => { setDirty(false); setDetailError(false); setSelectedId(id) }}>{demo ? id : id.slice(0, 8)}</Button> },
            { title: text('feedback.type.label'), dataIndex: 'type', width: 100, render: (value: string) => <Tag color={value === 'Expert' ? 'purple' : 'blue'}>{text(`feedback.type.${value}`)}</Tag> },
            { title: text('feedback.courseLesson'), width: 185, render: (_, record) => <><div>{record.course}</div><small style={{ color: tokens.color.text.secondary }}>{record.lesson ?? text('feedback.noLesson')}</small></> },
            { title: text('feedback.message'), width: 260, render: (_, row) => <div style={{ overflowWrap: 'anywhere' }}>{row.reason && <Tag>{text(`feedback.reason.${row.reason}`)}</Tag>}{row.feedback}{row.turnCount && <div>{text('feedback.turnCount', { count: row.turnCount })}
              {row.scope === 'selection' && <> · {feedbackModes(row).map((mode) => text(`feedback.mode.${mode}`)).join(' / ')}</>}</div>}</div> },
            { title: text('feedback.reporter'), dataIndex: 'reportedBy', width: 145 },
            { title: text('feedback.submitted'), dataIndex: 'submittedAt', width: 170, render: (value: string) => new Date(value).toLocaleString(locale, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) },
            { title: text('feedback.status.label'), dataIndex: 'status', width: 115, render: (value: FeedbackRecord['status']) => <Tag color={statusColors[value]}>{text(`feedback.status.${value}`)}</Tag> },
            { title: text('feedback.resolvedOn'), dataIndex: 'resolvedAt', width: 145, render: (value: string | null) => value ? new Date(value).toLocaleString(locale) : '—' },
          ]} />
      </div>
      <Drawer title={selected ? `${text('feedback.details')} · ${selected.id}` : text('feedback.details')} open={selectedId !== null} onClose={close} loading={!selected && !detailError}
        width={selection ? 'min(1180px, 100vw)' : 'min(960px, 100vw)'} destroyOnHidden
        closable={!selection} extra={selection && <Button onClick={close}>{text('feedback.log.back')}</Button>}>
        {detailError && <Alert type="error" message={text('feedback.loadError')} />}
        {selection ? <FeedbackSelection key={selected.id} record={selected} /> : selected && <>
          {demo && <p>{text('feedback.demo')}</p>}
          <p>{selected.course} / {selected.lesson ?? text('feedback.noLesson')} · {text(`feedback.mode.${selected.mode}`)} {selected.scenario === 'assessment' && <Tag>{text('feedback.mode.ASSESSMENT')} · {selected.evaluationId}</Tag>} · {text(`feedback.status.${selected.status}`)}</p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))', gap: 24 }}>
            <div>
              <h2>{text('feedback.conversation')}</h2>
              <h3>{text('feedback.context')}</h3>
              {selected.turns && <p>{text('feedback.turnCount', { count: selected.turns.length })} · {text(`feedback.scope.${selected.scope}`)}</p>}
              {selected.turns && selected.turns.length > 1
                ? selected.turns.slice(0, -1).map((turn) => <div key={turn.id} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}><p>{turn.question}</p><p>{turn.answer}</p></div>)
                : !selected.turns && <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{selected.context ?? text('feedback.notCaptured')}</p>}
              <h3>{text('feedback.question')}</h3><p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{selected.question}</p>
              <div style={{ background: '#FFFBE6', border: '1px solid #FFE58F', borderRadius: 8, padding: 16 }}><h3>{text('feedback.targetAnswer')}</h3><p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{selected.answer}</p></div>
            </div>
            <div>
              <h2>{text('feedback.message')}</h2>{selected.reason && <Tag>{text(`feedback.reason.${selected.reason}`)}</Tag>}<p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{selected.feedback}</p>
              <p>{text(`feedback.type.${selected.type}`)} · {selected.reportedBy}</p>
              <h3>{text('feedback.suggestion')}</h3><p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{selected.suggestedAnswer ?? text('feedback.notProvided')}</p>
              <h3>{text('feedback.usage')}</h3><p>{selected.knowledgeUsage ?? text('feedback.notProvided')}</p>
              {!demo && canEdit && !dirty && !expertDirty && selected.mode === 'LECTURE' && (
                <Button href={`/${locale}/knowledge?${new URLSearchParams({
                  tab: 'teaching', courseId: selected.courseId, feedbackId: selected.id,
                })}`}>{text('feedback.openTeaching')}</Button>
              )}
              {!demo && <FeedbackExpertForm key={selected.id} record={selected} disabled={!canEdit || saving} save={saveLive} dirty={setExpertDirty} />}
              <FeedbackTriage key={selected.id} record={selected} state={demo ? store[selected.id] : selected.review ?? undefined} actor={owner} canEdit={canEdit} disabled={storageError || saving} save={save} dirty={setDirty} />
              <Tabs items={[{ key: 'trace', label: text('feedback.trace'), children: <LegacyTurnLog key={selected.id} record={selected} /> }]} />
            </div>
          </div>
        </>}
      </Drawer>
    </section>
  )
}
