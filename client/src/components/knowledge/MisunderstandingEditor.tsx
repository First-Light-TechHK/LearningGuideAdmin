import { useEffect, useRef, useState } from 'react'
import { definitionBody, definitionFields, followUpDepths, type TeachingDraft, type TeachingEntry } from '../../api/teachingCards'
import { Alert, Button, Input, Modal, OverflowSelect as Select, Space } from '../ui'
import { CourseReferencePicker } from './CourseReferencePicker'
import { DefinitionEditor } from './DefinitionEditor'
import { useKText } from './i18n'

type LinkType = 'concept' | 'professor_qa' | 'misunderstanding'

function FollowUpAnswer({ value, label }: { value: string; label: (key: string) => string }) {
  const ref = useRef<HTMLParagraphElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [overflow, setOverflow] = useState(false)
  useEffect(() => {
    const element = ref.current
    if (!element || expanded) return
    const measure = () => setOverflow(element.scrollHeight > element.clientHeight)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [value, expanded])
  return <>
    <p ref={ref} className={expanded ? 'teaching-follow-up-answer' : 'teaching-follow-up-answer is-collapsed'}>A · {value.replace(/\[([^\]]+)\]\(refobj:[^)]+\)/g, '[$1]')}</p>
    {(overflow || expanded) && <Button type="link" size="small" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{label(expanded ? 'collapseAnswer' : 'expandAnswer')}</Button>}
  </>
}

export function MisunderstandingEditor({ courseId, draft, entries, selectedId, disabled, canCreate, missing, title, update, open, makeDraft, insertReference }: {
  courseId: string; draft: TeachingDraft; entries: TeachingEntry[]; selectedId?: string; disabled: boolean; canCreate: boolean;
  missing: string[]; title: (draft: TeachingDraft) => string; update: (patch: Partial<TeachingDraft>) => void;
  open: (entry: TeachingEntry) => void; makeDraft: (type: LinkType) => TeachingDraft; insertReference: () => void;
}) {
  const { text } = useKText()
  const label = (key: string) => text('teaching.' + key)
  const requiredMark = <span className="teaching-required" aria-hidden="true"> *</span>
  const payload = draft.approvedPayload
  const definitions = payload.definitionIds ?? []
  const followUps = payload.followUps ?? []
  const pending = draft.relatedCreates ?? []
  const [picker, setPicker] = useState<LinkType>()
  const [target, setTarget] = useState<string>()
  const [depth, setDepth] = useState<typeof followUpDepths[number]>()
  const [creating, setCreating] = useState<TeachingDraft>()
  const [editingPending, setEditingPending] = useState<string>()
  const [reference, setReference] = useState(false)
  const [notice, setNotice] = useState('')
  const patch = (patch: Partial<TeachingDraft['approvedPayload']>) => update({ approvedPayload: { ...payload, ...patch } })
  const choices = followUpDepths.map(value => ({ value, label: label('depth.' + value) }))
  const byId = new Map(entries.map(entry => [entry.id, entry]))
  const content = (id: string) => byId.get(id)?.draft ?? pending.find(item => item.key === id)?.draft
  const name = (id: string) => { const item = content(id); return item ? title(item) : id }
  function validParent(id: string) {
    const seen = new Set([selectedId])
    let candidate: string | undefined = id
    while (candidate) {
      if (seen.has(candidate)) return false
      seen.add(candidate)
      candidate = byId.get(candidate)?.draft.approvedPayload.parentId
    }
    return true
  }
  function addLink(kind: LinkType, id: string, depth?: typeof followUpDepths[number], created?: TeachingDraft) {
    const links: Partial<TeachingDraft['approvedPayload']> = kind === 'concept' ? { definitionIds: [...definitions, id] }
      : kind === 'professor_qa' ? { followUps: [...followUps, { cardId: id, depth: depth ?? '' }] }
        : { parentId: id }
    update({ approvedPayload: { ...payload, ...links }, ...(created && { relatedCreates: [...pending, { key: id, draft: created }] }) })
    setNotice('')
  }
  function unlink(kind: LinkType, id: string) {
    if ((kind === 'concept' && definitions.length === 1) || (kind === 'professor_qa' && followUps.length === 1)) {
      setNotice(label(kind === 'concept' ? 'lastDefinition' : 'lastFollowUp'))
      return
    }
    const links = kind === 'concept' ? { definitionIds: definitions.filter(value => value !== id) }
      : kind === 'professor_qa' ? { followUps: followUps.filter(value => value.cardId !== id) } : { parentId: undefined }
    update({ approvedPayload: { ...payload, ...links }, relatedCreates: pending.filter(item => item.key !== id) })
    setNotice('')
  }
  const linkHeading = (kind: LinkType, key: string, required = true) => <div className="teaching-link-heading">
    <h4>{label(key)}{required && requiredMark}</h4>
    {!disabled && <Space wrap>
      <Button onClick={() => { setTarget(undefined); setDepth(undefined); setPicker(kind) }}>{label(kind === 'misunderstanding' && payload.parentId ? 'changeLink' : 'linkEntry')}</Button>
      {canCreate && kind !== 'misunderstanding' && <Button onClick={() => { setDepth(undefined); setCreating(makeDraft(kind)) }}>{label('createLinkedEntry')}</Button>}
    </Space>}
  </div>
  const editLink = (kind: 'concept' | 'professor_qa', id: string) => <Button onClick={() => {
    const entry = byId.get(id)
    if (entry) { open(entry); return }
    const item = content(id)
    if (!item) return
    setEditingPending(id)
    setDepth(followUps.find(link => link.cardId === id)?.depth || undefined)
    setCreating(item)
  }}>{label(kind === 'concept' ? 'editLinkedDefinition' : 'editLinkedQa')}</Button>
  const link = (kind: LinkType, id: string) => <>
    <Button type="link" disabled={!byId.has(id)} onClick={() => { const entry = byId.get(id); if (entry) open(entry) }}>{name(id)}</Button>
    {!disabled && kind === 'concept' && editLink(kind, id)}
    {!disabled && <Button onClick={() => unlink(kind, id)}>{label('unlinkEntry')}</Button>}
  </>
  const createPayload = creating?.approvedPayload
  const createValid = creating?.type === 'concept' ? Object.values(definitionFields(creating)).every(Boolean)
    : !!(createPayload?.question?.trim() && createPayload.answerMd.trim() && depth)
  const createPatch = (data: Partial<TeachingDraft['approvedPayload']>) => setCreating(current => current && ({ ...current, approvedPayload: { ...current.approvedPayload, ...data } }))
  const closeCreate = () => { setReference(false); setEditingPending(undefined); setCreating(undefined) }
  return <>
    <label>{label('misunderstandingName')}{requiredMark}<Input aria-label={label('misunderstandingName')} maxLength={200} required disabled={disabled} aria-invalid={missing.includes('misunderstandingName') || undefined}
      value={payload.misunderstandingName ?? ''} onChange={event => patch({ misunderstandingName: event.target.value })} /></label>
    <section>{linkHeading('concept', 'relatedDefinitions')}
      {definitions.map(id => <div className="teaching-link-row" key={id}>{link('concept', id)}</div>)}
    </section>
    <label>{label('misunderstandingDescription')}{requiredMark}<Input.TextArea aria-label={label('misunderstandingDescription')} maxLength={4000} rows={3} required disabled={disabled}
      value={payload.misunderstandingDescription ?? ''} onChange={event => patch({ misunderstandingDescription: event.target.value })} /></label>
    <label>{label('correction')}{requiredMark}<Input.TextArea aria-label={label('correction')} maxLength={12000} rows={3} required disabled={disabled} value={payload.answerMd}
      onChange={event => patch({ answerMd: event.target.value })} /></label>
    {!disabled && <Button className="teaching-answer-insert" onClick={insertReference}>{label('insert')}</Button>}
    <section>{linkHeading('professor_qa', 'socraticFollowUps')}
      <small>{label('socraticFollowUpsHint')}</small>
      {followUps.map(item => <div className="teaching-link-row" key={item.cardId}>
        <div className="teaching-link-content">
          <Button type="link" disabled={!byId.has(item.cardId)} onClick={() => { const entry = byId.get(item.cardId); if (entry) open(entry) }}>Q · {name(item.cardId)}</Button>
          <FollowUpAnswer value={content(item.cardId)?.approvedPayload.answerMd ?? ''} label={label} />
        </div>
        <Select aria-label={label('followUpDepth')} value={item.depth || undefined} style={{ minWidth: 100 }} placeholder={label('followUpDepth')} disabled={disabled} options={choices}
          onChange={value => patch({ followUps: followUps.map(link => link.cardId === item.cardId ? { ...link, depth: value } : link) })} />
        {!disabled && editLink('professor_qa', item.cardId)}
        {!disabled && <Button onClick={() => unlink('professor_qa', item.cardId)}>{label('unlinkEntry')}</Button>}
      </div>)}
    </section>
    <section>{linkHeading('misunderstanding', 'relatedMisunderstanding', false)}
      {payload.parentId && <div className="teaching-link-row">{link('misunderstanding', payload.parentId)}</div>}
    </section>
    {notice && <Alert type="warning" message={notice} />}
    {picker && !disabled && <Modal open title={label('linkEntry')} okText={label('linkEntry')} onCancel={() => setPicker(undefined)}
      okButtonProps={{ disabled: !target || (picker === 'professor_qa' && !depth) }} onOk={() => { if (target) addLink(picker, target, depth); setPicker(undefined) }}>
      <Select aria-label={label('linkEntry')} showSearch optionFilterProp="label" value={target} style={{ width: '100%' }} onChange={setTarget}
        options={entries.filter(entry => entry.draft.type === picker && (picker === 'concept' ? !definitions.includes(entry.id)
          : picker === 'professor_qa' ? !followUps.some(item => item.cardId === entry.id) : entry.id !== payload.parentId && validParent(entry.id)))
          .map(entry => ({ value: entry.id, label: title(entry.draft) }))} />
      {picker === 'professor_qa' && <Select aria-label={label('followUpDepth')} placeholder={label('followUpDepth')} value={depth} options={choices} onChange={setDepth} />}
    </Modal>}
    {creating && createPayload && !disabled && <Modal open title={label(editingPending ? creating.type === 'concept' ? 'editLinkedDefinition' : 'editLinkedQa' : 'createLinkedEntry')}
      okText={label(editingPending ? 'save' : 'createLinkedEntry')} onCancel={closeCreate}
      okButtonProps={{ disabled: !createValid }} onOk={() => {
        const kind = creating.type === 'concept' ? 'concept' : 'professor_qa'
        const next = kind === 'concept' ? { ...creating, approvedPayload: { ...createPayload, answerMd: definitionBody(creating) } } : creating
        if (editingPending) update({ relatedCreates: pending.map(item => item.key === editingPending ? { ...item, draft: next } : item),
          ...(kind === 'professor_qa' && depth && { approvedPayload: { ...payload, followUps: followUps.map(item => item.cardId === editingPending ? { ...item, depth } : item) } }) })
        else addLink(kind, `new:${crypto.randomUUID()}`, depth, next)
        closeCreate()
      }}>
      {creating.type === 'concept' ? <DefinitionEditor courseId={courseId} draft={creating} disabled={disabled} missing={[]} update={data => setCreating({ ...creating, ...data })} /> : <>
        <label>{label('studentQuestion')}{requiredMark}<Input aria-label={label('studentQuestion')} required maxLength={400} value={createPayload.question} onChange={event => createPatch({ question: event.target.value })} /></label>
        <label>{label('professorAnswer')}{requiredMark}<Input.TextArea aria-label={label('professorAnswer')} required rows={4} value={createPayload.answerMd} onChange={event => createPatch({ answerMd: event.target.value })} /></label>
        <Button onClick={() => setReference(true)}>{label('insert')}</Button>
        <Select aria-label={label('followUpDepth')} placeholder={label('followUpDepth')} value={depth} options={choices} onChange={setDepth} />
        {reference && <CourseReferencePicker courseId={courseId} onCancel={() => setReference(false)} onInsert={item => {
          createPatch({ answerMd: [createPayload.answerMd, `[${item.label}](refobj:${item.id})`].filter(Boolean).join('\n\n') }); setReference(false)
        }} />}
      </>}
    </Modal>}
  </>
}
