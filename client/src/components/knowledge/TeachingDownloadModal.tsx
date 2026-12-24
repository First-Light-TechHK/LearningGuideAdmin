import { useState } from 'react'
import { useActionLock } from '../../lib/useActionLock'
import { Button, Input, Space, Tabs } from '../ui'
import { teachingCardsApi, teachingSheetNames, type TeachingSheetKind } from '../../api/teachingCards'
import { useFileTransfer } from './FileTransfer'
import { useKText } from './i18n'
import { teachingImportErrors } from './teachingImportMessages'
import { TEACHING_TRANSFER_PAGE_SIZE, TeachingTransferPagination, TeachingTransferSection, TeachingTransferStep, type TransferContentProps } from './TeachingTransferStep'

type EntryGroup = { kind: TeachingSheetKind; entries: { id: string; title: string }[] }
type Props = TransferContentProps & { courseId: string; groups: EntryGroup[] }

export function TeachingDownload({ courseId, groups, close, stage, busy, setBusy, back, confirm }: Props) {
  const { text, locale } = useKText()
  const entries = groups.flatMap(group => group.entries)
  const [selected, setSelected] = useState(() => new Set(entries.map(entry => entry.id)))
  const [error, setError] = useState('')
  const [includeRelated, setIncludeRelated] = useState(false)
  const [plan, setPlan] = useState<Awaited<ReturnType<typeof teachingCardsApi.previewDownload>>>()
  const [activeKind, setActiveKind] = useState<TeachingSheetKind | undefined>(() => (groups.find(group => group.entries.length) ?? groups[0])?.kind)
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const transfer = useFileTransfer(courseId)
  const actions = useActionLock()
  const selectedEntries = entries.filter(entry => selected.has(entry.id))
  const group = groups.find(group => group.kind === activeKind)
  const groupEntries = group?.entries ?? []
  const query = search.trim().normalize('NFKC').toLocaleLowerCase(locale)
  const filtered = groupEntries.filter(entry => entry.title.normalize('NFKC').toLocaleLowerCase(locale).includes(query))
  const pageCount = Math.max(1, Math.ceil(filtered.length / TEACHING_TRANSFER_PAGE_SIZE))
  const currentPage = Math.min(page, pageCount)
  const visible = filtered.slice((currentPage - 1) * TEACHING_TRANSFER_PAGE_SIZE, currentPage * TEACHING_TRANSFER_PAGE_SIZE)
  const sheets = groups.map(({ kind, entries }) => ({ kind, ids: entries.filter(entry => selected.has(entry.id)).map(entry => entry.id) }))

  const total = plan ? plan.groups.reduce((sum, item) => sum + item.count, 0) : selectedEntries.length
  function resetFiles() {
    setError('')
    setPlan(undefined)
  }

  async function prepare() {
    resetFiles()
    if (!includeRelated || !sheets.some(item => item.kind === 'misunderstanding' && item.ids.length)) return confirm()
    const unlock = actions.acquire()
    if (!unlock) return
    setBusy(true)
    const job = transfer.begin('Teaching Entries.xlsx', 'planning')
    try {
      const result = await teachingCardsApi.previewDownload(courseId, sheets)
      if (!job.current()) return
      setPlan(result)
      confirm()
    } catch (cause) {
      setError(teachingImportErrors(text, cause).join('\n'))
    } finally {
      job.finish()
      setBusy(false)
      unlock()
    }
  }

  function changeSelection(ids: string[], checked: boolean) {
    resetFiles()
    setSelected(current => {
      const next = new Set(current)
      for (const id of ids) {
        if (checked) next.add(id)
        else next.delete(id)
      }
      return next
    })
  }

  async function download() {
    if (!selectedEntries.length || busy) return
    const unlock = actions.acquire()
    if (!unlock) return
    setBusy(true)
    setError('')
    try {
      if (await transfer.download('Teaching Entries.xlsx',
        options => teachingCardsApi.downloadWorkbook(courseId, sheets, plan?.digest, options))) close()
    } catch (cause) {
      setError(teachingImportErrors(text, cause).join('\n'))
    } finally {
      setBusy(false)
      unlock()
    }
  }


  if (stage === 'prepare') return <TeachingTransferStep progress={transfer.progress} back={back} close={close} busy={busy} scrollBody={false}
    action={() => void prepare()} disabled={!selectedEntries.length} label={text('batchTeaching.stepNext')}>
    <TeachingTransferSection title={text('batchTeaching.downloadableEntries')} actions={entries.length > 0 && <Space wrap>
      <span className="teaching-transfer-muted" role="status">{text('batchTeaching.selectedEntries', { count: selectedEntries.length, total: entries.length })}</span>
      <Button size="small" disabled={busy} onClick={() => { setSelected(new Set(entries.map(entry => entry.id))); resetFiles() }}>{text('batchTeaching.selectAll')}</Button>
      <Button size="small" disabled={busy} onClick={() => { setSelected(new Set()); resetFiles() }}>{text('refImport.clear')}</Button>
    </Space>}>
      {groups.some(item => item.kind === 'misunderstanding') && <label className="teaching-transfer-choice">
        <input type="checkbox" disabled={busy} checked={includeRelated} onChange={event => { resetFiles(); setIncludeRelated(event.target.checked) }} />
        {text('batchTeaching.includeRelated')}
      </label>}
      {error && <p role="alert">{error}</p>}
      <fieldset className="teaching-transfer-input" disabled={busy}>
      {entries.length ? <Tabs className="teaching-download-tabs" activeKey={activeKind}
        onChange={key => {
          setActiveKind(groups.find(group => group.kind === key)?.kind)
          setPage(1)
          setSearch('')
        }} items={groups.map(({ kind: groupKind, entries }) => ({
          key: groupKind,
          label: `${text('batchTeaching.kind.' + groupKind)} (${entries.filter(entry => selected.has(entry.id)).length}/${entries.length})`,
          children: groupKind === activeKind && <>
            {groupEntries.length ? <>
              <div className="teaching-download-controls">
                <Input allowClear value={search} aria-label={text('batchTeaching.search.' + groupKind)}
                  placeholder={text('batchTeaching.search.' + groupKind)} onChange={event => { setSearch(event.target.value); setPage(1) }} />
                <Space wrap>
                  <Button size="small" onClick={() => changeSelection(groupEntries.map(entry => entry.id), true)}>{text('batchTeaching.selectCategory')}</Button>
                  {query && <Button size="small" disabled={!filtered.length} onClick={() => changeSelection(filtered.map(entry => entry.id), true)}>{text('batchTeaching.selectMatches')}</Button>}
                  <Button size="small" onClick={() => changeSelection(groupEntries.map(entry => entry.id), false)}>{text('batchTeaching.clearCategory')}</Button>
                </Space>
              </div>
              <fieldset key={currentPage + ':' + query} className="teaching-transfer-input teaching-download-list"
                aria-label={text('batchTeaching.kind.' + groupKind)}>
                {visible.map(entry => <label key={entry.id} className="teaching-transfer-row teaching-transfer-choice">
                  <input type="checkbox" checked={selected.has(entry.id)} onChange={event => changeSelection([entry.id], event.target.checked)} />
                  <span>{entry.title}</span>
                </label>)}
                {!visible.length && <p className="teaching-transfer-inset">{text('batchTeaching.noMatches')}</p>}
              </fieldset>
              {pageCount > 1 && <TeachingTransferPagination page={currentPage} total={filtered.length} setPage={setPage} />}
            </> : <p className="teaching-transfer-inset">{text('batchTeaching.noSavedEntries')}</p>}
          </>,
        }))} /> : <p className="teaching-transfer-inset">{text('batchTeaching.noSavedEntries')}</p>}
      </fieldset>
    </TeachingTransferSection>
  </TeachingTransferStep>

  return <TeachingTransferStep progress={transfer.progress} back={back} close={close} busy={busy} action={() => void download()}
    label={text('batchTeaching.downloadCount', { count: total })} disabled={!selectedEntries.length}>
    <TeachingTransferSection title={text('batchTeaching.downloadContent')}>
      <dl className="teaching-transfer-inset teaching-transfer-summary">
        <div><dt className="teaching-transfer-muted">{text('batchTeaching.fileFormat')}</dt><dd>{text('batchTeaching.excelFormat')}</dd></div>
        <div><dt className="teaching-transfer-muted">{text('batchTeaching.entryCount')}</dt><dd>{total}</dd></div>
      </dl>
      {plan ? <ul>{plan.groups.map(item => <li key={item.kind}>
        {teachingSheetNames[item.kind]} · {text('batchTeaching.relatedCount', { manual: item.manual, auto: item.count - item.manual })}
      </li>)}</ul> : !!sheets.length && <div className="teaching-transfer-inset">
        <p>{text('batchTeaching.workbookFileCount', { count: sheets.length })}</p>
        <ul>{sheets.map(({ kind, ids }) => <li key={kind}>{teachingSheetNames[kind]} · {text('batchTeaching.sheetRows', { count: ids.length })}</li>)}</ul>
      </div>}
      {error && <p className="teaching-transfer-inset" role="alert" style={{ whiteSpace: 'pre-line' }}>{error}</p>}
    </TeachingTransferSection>
  </TeachingTransferStep>
}
