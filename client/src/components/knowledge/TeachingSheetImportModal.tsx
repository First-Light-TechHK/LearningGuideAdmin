import { useEffect, useMemo, useRef, useState } from 'react'
import { FormulaReview } from './FormulaReview'
import { formulaError } from './formulaRepair'
import { TablePreview, ReferenceImpact } from './ReferenceTableEditor'
import type { FormulaCorrection } from '../../api/teachingCards'
import { useActionLock } from '../../lib/useActionLock'
import { App, Button, OverflowSelect as Select, Space, Tag } from '../ui'
import { teachingCardsApi, type SheetPick, type TeachingSheetKind } from '../../api/teachingCards'
import { useKText } from './i18n'
import { uncertainWrite, useFileTransfer } from './FileTransfer'
import { fetchFileDownload } from '../../api/fileDownload'
import { KnowledgeMarkdown } from './KnowledgeMarkdown'
import { teachingImportErrors, teachingImportMessage } from './teachingImportMessages'
import { TEACHING_TRANSFER_PAGE_SIZE, TeachingTransferFile, TeachingTransferPagination, TeachingTransferSection, TeachingTransferStep, type TransferContentProps } from './TeachingTransferStep'

type Props = TransferContentProps & {
  courseId: string
  kinds: TeachingSheetKind[]
  canCreate: boolean
  saved: () => void
}

export function TeachingSheetImport({ courseId, kinds, canCreate, close, saved, stage, busy, setBusy, back, confirm }: Props) {
  const { text } = useKText()
  const { message } = App.useApp()
  const t = (key: string, values?: Record<string, string | number>) => text('batchTeaching.' + key, values)
  const [pending, setPending] = useState<{ file: File; review: Awaited<ReturnType<typeof teachingCardsApi.previewWorkbook>> } | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [targets, setTargets] = useState<Record<string, string>>({})
  const [expanded, setExpanded] = useState<Record<string,boolean>>({})
  const [edits, setEdits] = useState<Record<number,string>>({})
  const editing = Object.keys(edits).length > 0
  const [overrides, setOverrides] = useState<Record<string, string>>({})
  const [checked, setChecked] = useState<string[]>([])
  const [pages, setPages] = useState<Partial<Record<TeachingSheetKind, number>>>({})
  const [error, setError] = useState('')
  type UploadOptions = Parameters<typeof teachingCardsApi.previewWorkbook>[3]
  const transfer = useFileTransfer(courseId)
  const [checkOnly, setCheckOnly] = useState(false)
  const upload = useRef<UploadOptions['resume']>(undefined)
  const cancelUpload = () => {
    const id = upload.current?.id
    upload.current = undefined
    if (id) void teachingCardsApi.cancelWorkbook(courseId, id).catch(() => undefined)
  }
  useEffect(() => () => {
    if (upload.current?.id) void teachingCardsApi.cancelWorkbook(courseId, upload.current.id).catch(() => undefined)
  }, [courseId])
  const actions = useActionLock()
  const sheets = pending?.review.sheets ?? []
  const selectedKeys = new Set(checked)
  const invalidFormulas = useMemo(() => new Set((pending?.review.sheets.find(sheet => sheet.kind === 'latex')?.rows ?? [])
    .filter(row => {
      if (row.status === 'invalid' || !row.values[3]) return false
      return !!formulaError(row.values[3])
    }).map(row => row.row)), [pending])
  const rowsByKey = new Map(sheets.flatMap(sheet => sheet.rows.map(row => [sheet.kind + ':' + row.row, row] as const)))
  const available = new Map<string, boolean>()
  function isRequired({ key }: { key: string }): boolean {
    if (available.has(key)) return !available.get(key)
    available.set(key, false)
    const row = rowsByKey.get(key)
    if (!row || !selectedKeys.has(key) || (key.startsWith('latex:') && invalidFormulas.has(row.row)) ||
      row.requires?.some(isRequired)) return true
    available.set(key, true)
    return false
  }
  const picks = sheets.flatMap(({ kind, rows, targets: choices }) => rows.flatMap<SheetPick>(row => {
    const key = kind + ':' + row.row
    if (!selectedKeys.has(key) || (kind === 'latex' && invalidFormulas.has(row.row)) || row.requires?.some(isRequired)) return []
    const target = choices.find(item => item.id === targets[key])
    const pick = { kind, row: row.row, ...(row.binding ? { binding: row.binding } : {}) }
    if (target) return [{ ...pick, id: target.id, revision: target.revision }]
    return ['new', 'rename', 'recreate'].includes(row.status) && canCreate ? [pick] : []
  }))
  const duplicated = picks.some((pick, index) => pick.id && picks.findIndex(item => item.id === pick.id) !== index)

  async function template(kind: 'workbook' | 'example') {
    const unlock = actions.acquire()
    if (!unlock) return
    setBusy(true)
    setError('')
    try {
      const name = t(kind === 'workbook' ? 'template' : 'workbookExample') + '.xlsx'
      await transfer.download(name, options => fetchFileDownload(
        teachingCardsApi.workbookTemplate(courseId, kind, kinds), name, undefined, options))
    } catch (cause) {
      setError((cause as Error).message)
    } finally {
      setBusy(false)
      unlock()
    }
  }

  const preview = async (file: File) => {
    const unlock = actions.acquire()
    if (!unlock) return
    setBusy(true)
    setError('')
    setPending(null)
    setChecked([])
    setPages({})
    setOverrides({})
    setEdits({})
    setExpanded({})
    const abort = transfer.begin(file.name, 'uploading', () => {
      abort.abort()
      cancelUpload()
      message.info(text('transfer.cancelled'))
    })
    try {
      const review = await teachingCardsApi.previewWorkbook(courseId, file, kinds, {
        signal: abort.signal, resume: upload.current,
        progress: value => abort.update(value.phase, value.loaded, value.phase === 'uploading' ? file.size : undefined),
        session: value => { if (!abort.signal.aborted) upload.current = value },
      })
      if (abort.signal.aborted) return
      setPending({ file, review })
      setTargets(Object.fromEntries(review.sheets.flatMap(({ kind, rows }) => rows.map(row => [kind + ':' + row.row, row.targetId ?? '']))))
      setChecked(canCreate ? review.sheets.flatMap(({ kind, rows }) =>
        rows.filter(row => row.status === 'new').map(row => kind + ':' + row.row)) : [])
      confirm()
    } catch (cause) {
      if (!abort.signal.aborted) {
        const interrupted = cause instanceof Error && ['TIMEOUT', 'NETWORK_ERROR'].includes(cause.message)
        setError(interrupted ? text('transfer.interrupted') : teachingImportErrors(text, cause, file.name).join('\n'))
      }
      if ((cause as { details?: { issues?: unknown } })?.details?.issues) cancelUpload()
    } finally {
      abort.finish()
      setBusy(false)
      unlock()
    }
  }

  async function choose(key: string, id: string, correction?: FormulaCorrection) {
    if (!pending || busy) return
    const next = correction ? overrides : { ...overrides, [key]: id }
    const unlock = actions.acquire()
    if (!unlock) return
    setBusy(true)
    setError('')
    const job = transfer.begin(pending.file.name, 'reviewing')
    try {
      const { sessionId } = pending.review
      const review = await teachingCardsApi.reviewWorkbook(courseId, sessionId, next, pending.review.version, correction)
      if (!job.current()) return
      if (correction) setEdits(old => { const copy = {...old}; delete copy[correction.row]; return copy })
      setOverrides(next)
      setPending({ file: pending.file, review: { ...review, sessionId } })
      setTargets(Object.fromEntries(review.sheets.flatMap(sheet => sheet.rows.map(row => [sheet.kind + ':' + row.row, row.targetId ?? '']))))
      const reviewed = new Map(review.sheets.flatMap(sheet => sheet.rows.map(row => [sheet.kind + ':' + row.row, row] as const)))
      setChecked(current => current.filter(k => {
        const row = reviewed.get(k)
        return row && k !== key && row.status === rowsByKey.get(k)?.status && row.binding === rowsByKey.get(k)?.binding
      }))
    } catch (cause) {
      setError(teachingImportErrors(text, cause, pending.file.name).join('\n'))
    } finally {
      job.finish()
      setBusy(false)
      unlock()
    }
  }

  const apply = async () => {
    if (!pending || !picks.length || busy || duplicated || editing) return
    const unlock = actions.acquire()
    if (!unlock) return
    setBusy(true)
    setError('')
    const job = transfer.begin(pending.file.name, checkOnly ? 'checking' : 'writing')
    try {
      const id = pending.review.sessionId
      let result
      if (!checkOnly) {
        try {
          result = await teachingCardsApi.applyWorkbook(courseId, id, picks, ...(pending.review.version === undefined ? [] : [pending.review.version]))
        } catch (cause) {
          if (!uncertainWrite(cause)) throw cause
        }
      }
      if (!result && job.current()) {
        job.update('checking')
        const status = await teachingCardsApi.workbookStatus(courseId, id).catch(() => null)
        if (status?.state !== 'saved' || typeof status.saved !== 'number') {
          setCheckOnly(status?.state !== 'ready')
          setError(status?.saveUnconfirmed
            ? t('issues.workbookSaveUnconfirmed')
            : text(status?.state === 'ready' ? 'transfer.interrupted' : 'transfer.uncertain'))
          return
        }
        result = { saved: status.saved }
      }
      if (!result || !job.current()) return
      upload.current = undefined
      message.success(t('saved', { count: result.saved }))
      saved()
    } catch (cause) {
      setError(teachingImportErrors(text, cause, pending.file.name).join('\n'))
      setChecked([])
    } finally {
      job.finish()
      setBusy(false)
      unlock()
    }
  }

  if (stage === 'prepare') return <TeachingTransferStep progress={transfer.progress} back={back} close={close} busy={busy}
    label={t('stepPreview')} disabled={!file} action={() => {
      if (file && pending?.file === file) confirm()
      else if (file) void preview(file)
    }}>
    <TeachingTransferSection title={t('templateFormat')}
      actions={<Space wrap><Button size="small" disabled={busy} onClick={() => void template('workbook')}>{t('template')}</Button>
        <Button size="small" disabled={busy} onClick={() => void template('example')}>{t('workbookExample')}</Button></Space>}>
      <div className="teaching-transfer-inset">
        <p>{t('fileFormat')} · {t('excelFormat')}</p>
        {kinds.some(kind => kind !== 'misunderstanding') && <p>{t('workbookHint')}</p>}
        {kinds.includes('misunderstanding') && <p>{t('misunderstandingHint')}</p>}
        {kinds.includes('book') && <p>{t('readingListHint')}</p>}
        <p>{t('referenceHint', { example: kinds.includes('book') ? '{{ref:BK-01}}' : '{{ref:L3-F01}}' })}</p>
        <p>{t('workbookSize', { size: 100, image: 8 })}</p>
      </div>
    </TeachingTransferSection>
    <TeachingTransferSection title={t('stepFile')}>
      <TeachingTransferFile label={t('file')} accept=".xlsx" busy={busy} files={file ? [file] : []} format={t('excelFormat')}
        onSelect={([selected]) => { cancelUpload(); setFile(selected ?? null); setPending(null); setChecked([]); setTargets({}); setError('') }}>
        {error && <p role="alert" style={{ whiteSpace: 'pre-line' }}>{error}</p>}
      </TeachingTransferFile>
    </TeachingTransferSection>
  </TeachingTransferStep>

  return <TeachingTransferStep progress={transfer.progress} back={checkOnly ? undefined : back} close={close} busy={busy} action={() => void apply()}
    label={checkOnly ? text('transfer.check') : t('confirm', { count: picks.length })} disabled={!picks.length || duplicated || editing}>
    <TeachingTransferSection title={t('importPreview')}
      actions={<span className="teaching-transfer-muted" role="status">{t('importSelected', { count: picks.length })}</span>}>
      <fieldset disabled={busy || checkOnly} className="teaching-transfer-input">
        <div className="teaching-transfer-inset">
          {file && <Space wrap>{file.name}<Button size="small" onClick={() => { cancelUpload(); void preview(file) }}>{t('refresh')}</Button></Space>}
          {error && <p role="alert" style={{ whiteSpace: 'pre-line' }}>{error}</p>}
          {pending && <p role="status">{t('previewCounts', {
            ready: sheets.flatMap(sheet => sheet.rows).filter(row => row.status === 'update' || row.status === 'choose' ||
              (canCreate && (row.status === 'new' || row.status === 'rename'))).length,
            conflicts: sheets.reduce((count, sheet) => count + (sheet.invalid ? 1 : sheet.rows.filter(row => row.status === 'invalid' || row.status === 'duplicate').length), 0),
          })}</p>}
          {editing && <p role="status">{text('teaching.dirtyFormula')}</p>}
          {duplicated && <p role="alert">{t('duplicateTarget')}</p>}
          {!!pending?.review.skippedSheets.length && <p role="status">{t('skippedSheets', { names: pending.review.skippedSheets.join(' · ') })}</p>}
        </div>
      </fieldset>
    </TeachingTransferSection>
    {sheets.map(({ kind, name, invalid, issues, rows, targets: choices }) => {
      const misunderstanding = kind === 'misunderstanding'
      const reference = kind === 'image' || kind === 'latex' || kind === 'book' || kind === 'table'
      const columns = misunderstanding ? ['misunderstandingName', 'misunderstandingDescription', 'correction', 'relatedDefinitions', 'low', 'medium', 'high', 'parent']
        : kind === 'book' ? ['code', 'bookTitle', 'bookAuthor', 'bookReason', 'bookSource']
        : reference ? ['code', 'referenceName', 'referenceSummary', kind === 'table' ? 'table' : kind === 'image' ? 'image' : 'formula']
          : kind === 'concept' ? ['definitionName', '', 'definitionBody'] : ['studentQuestion', 'similarQuestions', 'professorAnswer']
      const displayColumns = reference || misunderstanding ? columns.map((_, column) => column) : kind === 'concept' ? [0, 2] : [0, 2, 1]
      const fieldLabel = (column: number) => {
        if (kind === 'concept' && column === 2) return t('definitionColumn')
        if (misunderstanding && column >= 4 && column <= 7) return t('column.' + columns[column])
        if (kind === 'professor_qa' && column === 3) return t('purpose')
        if (!columns[column]) return t('metadata')
        const field = text('teaching.' + columns[column])
        const optional = (kind === 'professor_qa' && column === 1) || (kind === 'book' && (column === 0 || column === 4))
        return optional ? t('optionalField', { field }) : field
      }
      const selected = picks.filter(pick => pick.kind === kind)
      const add = selected.filter(pick => !pick.id).length
      const conflicts = rows.filter(row => row.status === 'invalid' || row.status === 'duplicate').length
      const page = pages[kind] ?? 1
      const visible = rows.slice((page - 1) * TEACHING_TRANSFER_PAGE_SIZE, page * TEACHING_TRANSFER_PAGE_SIZE)
      const options = choices.map(item => ({ value: item.id, label: `${item.title} · v${item.revision} · ${item.values[2]?.slice(0, 60)} · ${item.id.slice(0, 8)}` }))
      return <TeachingTransferSection key={kind} title={name}>
        <fieldset disabled={busy || checkOnly} className="teaching-transfer-input">
          <div className="teaching-transfer-inset">
            {issues?.map((issue, index) => <p key={index} role="alert">{teachingImportMessage(text, issue)}</p>)}
            {invalid ? !issues?.length && <p role="alert">{t('invalidSheet')}</p> : rows.length
              ? <p>{t('summary', { add, update: selected.length - add, skip: rows.length - selected.length - conflicts, conflicts })}</p>
              : <p>{t('empty')}</p>}
          </div>
          {visible.map(row => {
            const key = kind + ':' + row.row
            const formula = kind === 'latex' && pending?.review.formulas?.find(f => f.row === row.row)
            const raw = edits[row.row] ?? row.values[3]
            const updateFormula = (value: string) => setEdits(old => {
              const copy = {...old}
              if (value === row.values[3]) delete copy[row.row]
              else copy[row.row] = value
              return copy
            })
            const invalidFormula = kind === 'latex' && invalidFormulas.has(row.row)
            const missing = row.requires?.filter(isRequired) ?? []
            const selectable = !invalidFormula && !missing.length && ['new', 'update', 'choose','rename', 'recreate'].includes(row.status)
            const target = choices.find(item => item.id === targets[key])
            const canAdd = ['new','rename','recreate'].includes(row.status) && canCreate
            const status = target && ['new','rename'].includes(row.status) ? 'update' : row.status
            const statusColor = status === 'new' ? 'success' : status === 'update' ? 'processing' : status === 'invalid' || status === 'duplicate' ? 'error' : undefined
            return <section key={key} className="teaching-transfer-row">
              <label className="teaching-transfer-choice"><input type="checkbox" checked={selectedKeys.has(key) && selectable} disabled={!selectable || (!target && !canAdd)} onChange={event => {
                const selected = event.target.checked
                setChecked(current => selected ? [...current, key] : current.filter(value => value !== key))
                }} /><span>{t('row', { row: row.row })} · {kind === 'book' ? row.values[1] || row.values[0] : row.values[0]}</span><Tag color={statusColor}>{t(status)}</Tag></label>
              {row.issues.map((issue, index) => <div key={index} role="alert">
                {[issue.cell, fieldLabel(issue.column), t(reference && !['required', 'length', 'textOnly'].includes(issue.code) ? 'issues.' + issue.code : issue.code, { detail: issue.detail ?? '', actual: issue.detail ?? '', limit: Number(issue.detail ?? 8) })].filter(Boolean).join(' · ')}
              </div>)}
              {invalidFormula && <div role="alert">{row.cells?.[3] ? row.cells[3] + ' · ' : ''}{fieldLabel(3)} · {t('formulaRender')}</div>}
              {missing.map(required => <div key={required.key} role="alert">{t('issues.workbookReferenceSelection', { actual: required.code })}</div>)}
              {misunderstanding && <>
                <p className="teaching-transfer-muted">{t('linkSummary', {
                  definitions: row.values[3].split('\n').filter(Boolean).length,
                  low: row.values[4].split('\n').filter(Boolean).length, medium: row.values[5].split('\n').filter(Boolean).length,
                  high: row.values[6].split('\n').filter(Boolean).length, parent: row.values[7] || '—',
                })}</p>
                {row.warning && !row.issues.length && <p>{t('coverageWarning')}</p>}
                {!!row.removed && <strong>{t('removedLinks', { count: row.removed })}</strong>}
              </>}
              {row.checkAssessment && <p>{t('checkAssessment')}</p>}
              {row.choosePurpose && <label>{t('choosePurpose')} <Select disabled={busy} value={row.socraticOnly ? 'dedicated' : 'general'}
                onChange={id => void choose('purpose:' + row.row, id)} options={[{value:'general',label:t('general')},{value:'dedicated',label:t('purpose')}]} /></label>}
              {row.socraticOnly && <Tag>{t('purpose')}</Tag>}
              {row.choices?.map(choice => <label key={choice.key}>{choice.label}
                <Select<string> className="teaching-import-target" disabled={busy || checkOnly} aria-label={choice.label} showSearch optionFilterProp="label"
                  value={choice.selected} placeholder={t('chooseLink')} onChange={id => void choose(choice.key, id)}
                  options={choice.options.map(item => ({ value: item.id, label: item.title }))} />
              </label>)}
              {!reference && !row.fixed && !!choices.length && (selectable || (row.choices && overrides[key])) && <Space wrap>
                <span>{t('target')}</span>
                <Select<string> className="teaching-import-target" aria-label={t('target')} disabled={busy || checkOnly} size="small" showSearch
                  optionFilterProp="label" value={target?.id ?? ''} onChange={id => {
                  if (row.choices) { void choose(key, id); return }
                  setTargets(current => ({ ...current, [key]: id }))
                  setChecked(current => current.filter(value => value !== key))
                }} options={[
                  { value: '', label: t(canAdd ? 'new' : 'choose'), disabled: !canAdd },
                  ...options.map(option => row.suggestedIds?.includes(option.value)
                    ? { ...option, label: option.label + ' · ' + t('suggestedTarget') } : option),
                ]} />
              </Space>}
              {!reference && target && target.title !== row.values[0] && <p>{target.title} → {row.values[0]}</p>}
              <details onToggle={event => {
                const open = event.currentTarget.open
                setExpanded(old => ({ ...old, [key]:open }))
              }}>
                <summary>{text('refImport.details')}</summary>
                {!!row.references?.length && <>
                  <strong>{t('resolvedReferences')}</strong>
                  <KnowledgeMarkdown courseId={courseId} references={row.references}
                    source={row.references.map(ref=>'['+ref.label+'](refobj:'+ref.id+')').join('\n\n')} />
                </>}
                {expanded[key] && target && reference && (kind === 'table' || kind === 'latex') && <ReferenceImpact key={target.id} courseId={courseId} entry={target} />}
                {displayColumns.map(column => {
                  const value = row.values[column]
                  return <div key={column}>
                    <strong>{fieldLabel(column)}</strong>
                    {target && target.values[column] !== value && (column === 3 && kind === 'table'
                      ? expanded[key] && <>{text('refImport.existing')}<TablePreview value={target.values[column]} /></> : <p style={{whiteSpace:'pre-wrap'}}>{text('refImport.existing')} · {target.values[column]}</p>)}
                    {column === 3 && kind === 'table' ? expanded[key] && !row.issues.length && <>{target && text('teaching.revised')}<TablePreview value={value} /></> : column === 3 && formula ?
                      formula.locked ? <p>{value} · {text('teaching.objectError')}</p> : <>
                        <label>{name} · {row.cells?.[3]} · {formula.code}
                          <textarea aria-label={fieldLabel(3) + ' ' + formula.code} style={{width:'100%'}} disabled={busy} value={raw}
                            onChange={e => updateFormula(e.target.value)} /></label>
                        <FormulaReview original={formula.original} value={raw} change={updateFormula} disabled={busy}
                          recheck={() => void choose(key,'',{kind:'latex',row:row.row,code:formula.code,digest:formula.digest,value:raw})} />
                      </> : <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{value}</p>}
                    {column === 3 && kind === 'latex' && raw && !formulaError(raw) && <KnowledgeMarkdown courseId={courseId} source={'$$\n' + raw + '\n$$'} />}
                    {column === 3 && kind === 'image' && row.hasImage && pending && <img src={teachingCardsApi.workbookImage(courseId, pending.review.sessionId, row.row)} alt={row.values[1]} loading="lazy" width={160} />}
                  </div>
                })}
              </details>
            </section>
          })}
        </fieldset>
        {rows.length > TEACHING_TRANSFER_PAGE_SIZE && <TeachingTransferPagination page={page} total={rows.length}
          setPage={page => setPages(current => ({ ...current, [kind]: page }))} />}
      </TeachingTransferSection>
    })}
  </TeachingTransferStep>
}
