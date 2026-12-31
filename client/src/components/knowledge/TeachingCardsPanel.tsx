import { CourseApplicationLinks } from './CourseApplicationLinks'
import { useStore } from 'zustand'
import { useContext, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { DownloadOutlined, UploadOutlined } from '@ant-design/icons'
import { Alert, App, Button, Empty, Input, Modal, Panel, OverflowSelect as Select, Space, Spin, Tag, Tooltip, Typography } from '../ui'
import { useWorkspace, useWorkspaceScroll, useWorkspaceValue } from '../../stores/workspaceSession'
import { useKnowledgeStore } from '../../stores/knowledgeStore'
import { useActionLock } from '../../lib/useActionLock'
import { useWorkspaceAccess } from '../../backoffice/lib/workspaceAccessState'
import { EmployeeContext } from '../../backoffice/employeeSession'
import { knowledgeApi, type PageNode } from '../../api/knowledge'
import { definitionBody, definitionFields, followUpDepths, referenceNamePreview, teachingCardsApi, type DeleteBlocker, type TeachingDraft, type TeachingEntry, type TeachingRef } from '../../api/teachingCards'
import { TutorMarkdown } from '../ai/TutorMarkdown'
import { useKText } from './i18n'
import { useFileTransfer } from './FileTransfer'
import { feedbackApi, type FeedbackRecord } from '../../api/feedback'
import { TeachingFeedbackReplay } from './TeachingFeedbackReplay'
import { DefinitionEditor } from './DefinitionEditor'
import { assessmentRows } from './assessmentRows'
import { MisunderstandingEditor } from './MisunderstandingEditor'
import { CourseReferencePicker } from './CourseReferencePicker'
import { TeachingTransferModal } from './TeachingTransferModal'
import type { TeachingSheetKind } from '../../api/teachingCards'

import { color } from '../../theme/tokens'
import { CourseIdentityLabel } from './CourseIdentityLabel'
import { courseLabelText, inactiveCourse } from './courseIdentity'
import './TeachingCardsPanel.css'

const types = ['concept', 'misunderstanding', 'professor_qa', 'ref_obj']
import { FormulaReview } from './FormulaReview'
import { formulaError } from './formulaRepair'
import { ReferenceTableEditor, ReferenceImpact } from './ReferenceTableEditor'
import { validTable } from './referenceTable'

const referenceKinds = ['image', 'latex', 'book', 'table'] as const
const referenceLabels = { image: 'image', latex: 'formula', book: 'book', table: 'table' } as const
const categories = ['*', 'factual_recall', 'concept_framework', 'interpretive_application']

type CreationType = { type: string; kind?: TeachingRef['kind'] }

function blankDraft({ type, kind }: CreationType = { type: 'concept' }): TeachingDraft {
  return {
    type, topic: '*', conceptId: '', canonicalPoint: '',
    bilingual: { conceptLabel: { en: '', zh: '' }, summary: { en: '', zh: '' }, triggers: { en: [], zh: [] } },
    approvedPayload: { answerMd: '', ...(type === 'professor_qa' ? { question: '' } : {}),
      refObjects: type === 'ref_obj' ? [{ id: '', label: '', kind: kind ?? 'latex', value: '', requires: [] }] : [] },
    useWhen: ['*'], doNotUseWhen: [], evidence: [''], links: [], priority: 10,
  }
}

const splitLines = (value: string) => value.split('\n')

function listGroup({ draft }: TeachingEntry) {
  if (draft.type === 'misreading') return 'misunderstanding'
  if (draft.type === 'ref_obj') {
    const kind = draft.approvedPayload.refObjects?.[0]?.kind
    return kind ?? 'ref_obj'
  }
  return types.includes(draft.type) ? draft.type : 'concept'
}

function entryTitle(draft: TeachingDraft, locale: string) {
  if (draft.type === 'misunderstanding') return draft.approvedPayload.misunderstandingName || draft.conceptId
  if (draft.type === 'concept' && draft.approvedPayload.definitionName) return draft.approvedPayload.definitionName
  if (draft.type === 'ref_obj') return draft.approvedPayload.refObjects?.[0]?.title || draft.approvedPayload.refObjects?.[0]?.label ||
    referenceNamePreview(draft.approvedPayload.code ?? '', draft.bilingual.conceptLabel.en || draft.bilingual.conceptLabel.zh)
  if (draft.type === 'professor_qa') {
    const qa = editableDraft(draft)
    if (qa.approvedPayload.question) return qa.approvedPayload.question
  }
  const { zh, en } = draft.bilingual.conceptLabel
  return (locale === 'zh-CN' ? zh || en : en || zh) || draft.conceptId
}

function editableDraft(next: TeachingDraft): TeachingDraft {
  if (next.type === 'ref_obj') {
    const { bilingual } = next
    const { conceptLabel, summary } = bilingual
    if ((!conceptLabel.en && conceptLabel.zh) || (!summary.en && summary.zh)) {
      return { ...next, bilingual: { ...bilingual,
        conceptLabel: { ...conceptLabel, en: conceptLabel.en || conceptLabel.zh },
        summary: { ...summary, en: summary.en || summary.zh },
      } }
    }
  }
  if (next.type !== 'professor_qa' || next.approvedPayload.question !== undefined) return next
  const questions = [...next.bilingual.triggers.zh, ...next.bilingual.triggers.en]
  return { ...next, approvedPayload: { ...next.approvedPayload, question: questions[0] ?? '' } }
}

function requiredFields(draft: TeachingDraft): Record<string, string> {
  if (draft.type === 'concept') return definitionFields(draft)
  const data = draft.approvedPayload
  if (draft.type === 'misunderstanding') return {
    misunderstandingName: data.misunderstandingName ?? '',
    correction: data.answerMd,
    socraticFollowUps: !data.followUps?.length || data.followUps.every(item => item.depth && followUpDepths.includes(item.depth)) ? 'valid' : '',
  }
  const ref = data.refObjects?.[0]
  if (draft.type === 'ref_obj' && ref?.kind === 'book') return {
    bookTitle: draft.bilingual.conceptLabel.en, bookAuthor: ref.author ?? '', bookReason: ref.value,
  }
  if (draft.type === 'ref_obj') return {
    code: data.code ?? '', referenceName: draft.bilingual.conceptLabel.en,
    referenceSummary: draft.bilingual.summary.en,
    [ref?.kind === 'table' ? 'table' : ref?.kind === 'image' ? 'image' : 'formula']: data.refObjects?.[0]?.value ?? '',
  }
  if (draft.type === 'professor_qa') return { studentQuestion: data.question ?? '', professorAnswer: data.answerMd }
  const fields: Record<string, string> = {
    kind: draft.type,
    useWhen: draft.useWhen.join(''),
    topic: draft.topic,
    conceptId: draft.conceptId,
    'concept.en': draft.bilingual.conceptLabel.en,
    'summary.en': draft.bilingual.summary.en,
    canonicalPoint: draft.canonicalPoint,
    evidence: draft.evidence.join('').trim(),
  }

  return fields
}

function EntryButton({ title, selected, disabled, onSelect, detail, unsaved, status }: {
  title: string; selected: boolean; disabled: boolean; onSelect: () => void; detail?: string; unsaved: boolean; status: string
}) {
  const titleElement = useRef<HTMLSpanElement>(null)
  const [open, setOpen] = useState(false)
  return <Tooltip title={title} placement="right" trigger={['hover', 'focus']} open={open}
    mouseEnterDelay={0.45} mouseLeaveDelay={0} getPopupContainer={trigger => trigger.ownerDocument.body}
    styles={{ root: { position: 'fixed', pointerEvents: 'none', maxWidth: 'min(320px, calc(100vw - 24px))' } }}
    onOpenChange={requested => {
      const el = titleElement.current
      setOpen(!!(requested && el && (el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth)))
    }}>
    <Button type={selected ? 'primary' : 'default'} aria-pressed={selected} disabled={disabled}
      onKeyDown={event => { if (event.key === 'Escape') setOpen(false) }}
      onClick={() => { setOpen(false); onSelect() }} className="teaching-list-entry">
      <span className="teaching-entry-text">
        <span ref={titleElement} className="teaching-entry-title">{title}</span>
        {detail && <small>{detail}</small>}
      </span>
      <Tag color={unsaved ? 'orange' : 'green'}>{status}</Tag>
    </Button>
  </Tooltip>
}

export function TeachingCardsPanel() {
  const session = useWorkspace()
  const [params, setParams] = useSearchParams()
  const courses = useKnowledgeStore(state => state.courses)
  const catalogueId = params.get('catalogueId')
  const requested = params.get('courseId') ?? session.read<string>('teaching.course')
  const activeCourses = courses.filter(course => !inactiveCourse(course))
  const courseId = catalogueId ? '' : activeCourses.find(course => course.id === requested)?.id
    ?? (params.has('courseId') ? '' : activeCourses[0]?.id ?? '')
  useEffect(() => {
    if (courseId && !params.has('courseId') && !catalogueId) {
      const next = new URLSearchParams(params)
      next.set('courseId', courseId)
      setParams(next, { replace: true })
    }
  }, [catalogueId, courseId, params, setParams])
  const changeCourse = (id?: string) => {
    setParams({ tab: 'teaching', courseId: id ?? '' })
  }
  return <CourseTeachingPanel key={courseId} courseId={courseId} changeCourse={changeCourse} session={session} />
}

type WorkingCopy = { stamp?: string; draft: TeachingDraft; revision: number | null }

function hasUnsavedChanges(entry: TeachingEntry | null, copy: WorkingCopy | undefined) {
  return !!copy && (!entry || copy.revision !== entry.revision ||
    JSON.stringify(copy.draft) !== JSON.stringify(editableDraft(entry.draft)))
}
function CourseTeachingPanel({ courseId, changeCourse, session }: {
  courseId: string; changeCourse: (id?: string) => void; session: ReturnType<typeof useWorkspace>
}) {
  const { locale, text } = useKText()
  const label = (key: string) => text(`teaching.${key}`)
  const { message } = App.useApp()
  const access = useWorkspaceAccess()
  const [params, setParams] = useSearchParams()
  const feedbackId = params.get('feedbackId')
  const requestedCourseId = params.get('courseId')
  const courses = useKnowledgeStore((state) => state.courses)
  const scope = 'teaching.' + courseId + '.'
  const owner = useContext(EmployeeContext)?.employeeId
  const preferenceKey = owner && 'teaching.newType.' + JSON.stringify([owner, courseId])
  function lastCreationType(): CreationType {
    let pref = session.read<CreationType>(scope + 'newType')
    try {
      if (preferenceKey) pref = JSON.parse(localStorage.getItem(preferenceKey) ?? 'null') ?? pref
    } catch { /* The workspace preference also works without browser storage. */ }
    return pref && types.includes(pref.type) ? { type: pref.type, kind: pref.kind ?? 'latex' } : { type: 'concept' }
  }
  const savedPrefix = scope + 'saved.'
  const previousSlots = new Map<string, string[]>()
  for (const [name, value] of Object.entries(session.store.getState())) {
    if (name.startsWith(savedPrefix) && typeof value === 'string') {
      const entrySlots = previousSlots.get(value) ?? []
      entrySlots.push(name.slice(savedPrefix.length))
      previousSlots.set(value, entrySlots)
    }
  }
  const workingSlots = (id: string) => ['entry:' + id, ...(previousSlots.get(id) ?? [])]
  const remembered = session.read<string>(scope + 'selection')
  const slot = params.get('entryId') ? 'entry:' + params.get('entryId')
    : feedbackId ? 'feedback:' + feedbackId
    : params.get('draftId') ? 'new:' + params.get('draftId') : remembered ?? ''
  const savedId = useWorkspaceValue<string>(session, scope + 'saved.' + slot)
  const entryId = savedId ?? (slot.startsWith('entry:') ? slot.slice(6) : null)
  // The URL can still point to the creation draft when the new entry is already editable.
  const copySlot = entryId
    ? workingSlots(entryId).find(candidate => session.read<WorkingCopy>(scope + 'copy.' + candidate)) ?? 'entry:' + entryId
    : slot
  const key = scope + 'copy.' + copySlot
  const localCopy = useWorkspaceValue<WorkingCopy>(session, key)
  const copy = (entryId ? access.canEdit : access.canCreate) ? localCopy : undefined
  const [stamp, setStamp] = useState<string>()
  const [entries, setEntries] = useState<TeachingEntry[]>([])
  const [transferMode, setTransferMode] = useState<'import' | 'download' | null>(null)
  const [batchMode, setBatchMode] = useState(false)
  const [checked, setChecked] = useState<string[]>([])
  const [deletion, setDeletion] = useState<{ rows: TeachingEntry[]; blockers: DeleteBlocker[] } | null>(null)
  const [reverseSlot, setReverseSlot] = useState('')
  const [reverseTarget, setReverseTarget] = useState<string>()
  const selected = entries.find(row => row.id === entryId) ?? null
  const [latestSlot, setLatestSlot] = useState('')
  const conflict = !!(copy && ((stamp && copy.stamp !== stamp) || (selected && copy.revision !== selected.revision)))
  const showLatest = conflict && latestSlot === slot
  const hasForm = courseId && (selected || (!entryId && slot && access.canCreate))
  const draft = hasForm ? ((!showLatest && copy?.draft) || (selected ? editableDraft(selected.draft) : blankDraft(lastCreationType()))) : null
  const setDraft = (next: TeachingDraft | ((current: TeachingDraft | null) => TeachingDraft | null)) => {
    const value = typeof next === 'function' ? next(draft) : next
    if (slot && value) session.write(key, { draft: value, stamp: copy ? copy.stamp : stamp, revision: copy?.revision ?? selected?.revision ?? null })
  }
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; session.flush() }
  }, [session])
  const [reference, setReference] = useState<TeachingRef | null>(null)
  const [showMissing, setShowMissing] = useState(false)
  const required = draft ? requiredFields(draft) : {}
  const missing = Object.keys(required).filter((key) => !required[key]?.trim())
  const [operating, setBusy] = useState(false)
  const actions = useActionLock()
  const assetTransfer = useFileTransfer(courseId)
  const referenceTransfer = useFileTransfer(reference?.id)

  async function uploadImage(input: HTMLInputElement, transfer: typeof assetTransfer, apply: (value: string) => void) {
    const file = input.files?.[0]
    input.value = ''
    if (!file) return
    const unlock = actions.acquire()
    if (!unlock) return
    setBusy(true)
    const job = transfer.begin(file.name, 'uploading')
    try {
      const asset = await knowledgeApi.uploadImage(file, courseId, job.upload('processing'))
      if (job.current()) apply(asset.url.split('/').at(-1) ?? '')
    } catch (error) { if (job.current()) message.error((error as Error).message) }
    finally { job.finish(); setBusy(false); unlock() }
  }
  const pendingSave = useStore(session.saving, state => state[key] === true)
  const busy = operating || pendingSave
  const [listResult, setListResult] = useState<{ courseId: string; error?: string } | null>(null)
  const [listRetry, setListRetry] = useState(0)
  const loading = !!courseId && listResult?.courseId !== courseId
  const loadError = loading ? undefined : listResult?.error
  const [feedback, setFeedback] = useState<FeedbackRecord | null>(null)
  const [pages, setPages] = useState<PageNode[]>([])
  const [applications, setApplications] = useState<{ courseId: string; result: Awaited<ReturnType<typeof teachingCardsApi.applications>> }>()
  const applicationChoices = applications?.courseId === courseId ? applications.result : undefined
  const [assessmentSearch, setAssessmentSearch] = useState('')
  const [pageScope, setPageScope] = useState('')
  const [sourcePageId, setSourcePageId] = useState('')

  useEffect(() => {
    if (courseId) session.write('teaching.course', courseId)
    if (courseId && slot && (!feedbackId || feedback)) session.write(scope + 'selection', slot)
  }, [session, courseId, slot, scope, feedbackId, feedback])

  useEffect(() => {
    if (!feedbackId || !courseId || requestedCourseId !== courseId || loading) return
    const controller = new AbortController()
    feedbackApi.detail(feedbackId, controller.signal).then((record) => {
      if (controller.signal.aborted || record.courseId !== courseId || record.mode !== 'LECTURE' || record.scope === 'selection') return
      setFeedback(record)
      if (access.canCreate && !entryId && !session.read(key)) {
        const next = blankDraft({ type: 'professor_qa' })
        const language = /\p{Script=Han}/u.test(record.question) ? 'zh' : 'en'
        next.bilingual.triggers[language] = [record.question]
        next.approvedPayload.question = record.question
        next.approvedPayload.answerMd = record.suggestedAnswer ?? ''
        session.write(key, { draft: next, stamp, revision: null })
      }
    }).catch((error: Error) => { if (!controller.signal.aborted) message.error(error.message) })
    return () => controller.abort()
  }, [access.canCreate, courseId, feedbackId, message, requestedCourseId, entryId, session, key, stamp, loading])

  useEffect(() => {
    if (!courseId) return
    let active = true
    teachingCardsApi.list(courseId, value => { if (active) setStamp(value) }).then((rows) => {
      if (!active) return
      setEntries(rows)
      setListResult({ courseId })
    }).catch((error: Error) => {
      if (active) setListResult({ courseId, error: error.message })
    })
    return () => { active = false }
  }, [courseId, listRetry])

  const loadSourcePages = async (forAssessments = false) => {
    const unlock = actions.acquire()
    if (!unlock) return
    setBusy(true)
    try {
      const result = forAssessments ? await teachingCardsApi.applications(courseId) : undefined
      if (result?.source !== 'commerce') setPages((await knowledgeApi.getCourse(courseId)).pages)
      if (result) setApplications({ courseId, result })
      setPageScope(courseId)
    }
    catch (error) { message.error((error as Error).message) }
    finally { setBusy(false); unlock() }
  }

  const toggleAssessment = async (page: PageNode, title: string, remove: boolean) => {
    if (!selected || !access.canEdit || pageScope !== courseId || busy) return
    const unlock = actions.acquire()
    if (!unlock) return
    setBusy(true)
    try {
      const fresh = await knowledgeApi.getCourse(courseId)
      const source = fresh.pages.find(item => item.id === page.id)
      const row = source && assessmentRows(source.contentMd, source.sectionTags ?? {}).find(q => !q.invalid && q.title === title)
      if (!source || !row || source.contentMd !== page.contentMd || JSON.stringify(source.sectionTags) !== JSON.stringify(page.sectionTags)) {
        setPages(fresh.pages)
        message.warning(label('reviewQuestionLinks'))
        return
      }
      const ids = row.ids.filter(id => id !== selected.id)
      if (!remove) ids.push(selected.id)
      const sectionTags = { ...source.sectionTags, [row.key || 'application:' + crypto.randomUUID()]: [title, ...ids] }
      const store = useKnowledgeStore.getState()
      if (store.draft?.pageId === page.id) {
        if (store.draft.contentMd !== source.contentMd || JSON.stringify(store.draft.sectionTags) !== JSON.stringify(source.sectionTags ?? {})) {
          message.warning(label('syncPageFirst'))
          return
        }
        store.editDraft({ sectionTags })
        if (!(await store.flushSave())) return
      } else {
        await knowledgeApi.updatePage(page.id, { sectionTags }, fresh.updatedAt, source.editStamp)
        await store.refreshDetail(courseId, true)
      }
      setPages((await knowledgeApi.getCourse(courseId)).pages)
      setListRetry(value => value + 1)
    } catch (error) { message.error((error as Error).message) }
    finally { setBusy(false); unlock() }
  }

  const selectEntry = (entry: TeachingEntry | null) => {
    setShowMissing(false)
    setLatestSlot('')
    if (entry) {
      setParams({ tab: 'teaching', courseId, entryId: entry.id })
    } else {
      const id = session.read<string>(scope + 'newId') ?? crypto.randomUUID()
      session.write(scope + 'newId', id)
      const newKey = scope + 'copy.new:' + id
      if (!session.read(newKey)) session.write(newKey, { draft: blankDraft(lastCreationType()), stamp, revision: null })
      setParams({ tab: 'teaching', courseId, draftId: id })
    }
  }

  const linksToSelected = (entry: TeachingEntry) => !!selected && (selected.draft.type === 'misunderstanding'
    ? entry.draft.approvedPayload.parentId === selected.id
    : selected.draft.type === 'concept'
    ? entry.draft.approvedPayload.definitionIds?.includes(selected.id)
    : entry.draft.approvedPayload.followUps?.some(item => item.cardId === selected.id))
  const misunderstandings = entries.filter(entry => entry.draft.type === 'misunderstanding')
  const relatedMisunderstandings = misunderstandings.filter(linksToSelected)

  function editReverseLink(entry?: TeachingEntry, remove = false) {
    if (!selected || busy || (entry ? !access.canEdit : !access.canCreate)) return
    const id = entry?.id ?? crypto.randomUUID()
    const slotKey = entry ? workingSlots(id).find(value => session.read(scope + 'copy.' + value)) ?? 'entry:' + id : 'new:' + id
    const workKey = scope + 'copy.' + slotKey
    const work = session.read<WorkingCopy>(workKey)
    const current = work?.draft ?? entry?.draft ?? blankDraft({ type: 'misunderstanding' })
    if (current.type !== 'misunderstanding') return
    const payload = current.approvedPayload
    const definitions = payload.definitionIds ?? []
    const followUps = payload.followUps ?? []
    const definition = selected.draft.type === 'concept'
    const successor = selected.draft.type === 'misunderstanding'
    if (successor && payload.parentId && payload.parentId !== selected.id) return
    session.write(workKey, { stamp: work?.stamp ?? stamp, revision: work?.revision ?? entry?.revision ?? null, draft: {
      ...current, approvedPayload: { ...payload, ...(successor ? { parentId: remove ? undefined : selected.id } : definition
        ? { definitionIds: remove ? definitions.filter(item => item !== selected.id) : [...new Set([...definitions, selected.id])] }
        : { followUps: remove ? followUps.filter(item => item.cardId !== selected.id)
          : followUps.some(item => item.cardId === selected.id) ? followUps : [...followUps, { cardId: selected.id, depth: '' }] }) },
    } } satisfies WorkingCopy)
    setReverseSlot('')
    if (entry) selectEntry(entry)
    else {
      setShowMissing(false)
      setLatestSlot('')
      setParams({ tab: 'teaching', courseId, draftId: id })
    }
  }

  const receiveEntry = (entry: TeachingEntry) => {
    session.write(key, undefined)
    if (!selected) {
      if (slot.startsWith('new:')) {
        const type = entry.draft.type
        const pref: CreationType = type === 'ref_obj' ? { type, kind: entry.draft.approvedPayload.refObjects?.[0]?.kind } : { type }
        session.write(scope + 'newType', pref)
        try { if (preferenceKey) localStorage.setItem(preferenceKey, JSON.stringify(pref)) } catch { /* session fallback */ }
      }
      const group = listGroup(entry)
      const folded = session.read<string[]>(scope + 'collapsed') ?? []
      session.write(scope + 'collapsed', folded.filter(item => item !== group && !(entry.draft.type === 'ref_obj' && item === 'ref_obj')))
      session.write(scope + 'search', '')
      session.write(scope + 'saved.' + slot, entry.id)
      if (slot === 'new:' + session.read<string>(scope + 'newId')) session.write(scope + 'newId', undefined)
    }
    if (session.read(scope + 'selection') === slot) session.write(scope + 'selection', 'entry:' + entry.id)
    if (!mounted.current) return
    setEntries(rows => rows.some(row => row.id === entry.id) ? rows.map(row => row.id === entry.id ? entry : row) : [entry, ...rows].sort((a, b) =>
      (b.createdAt ?? '').localeCompare(a.createdAt ?? '') || a.additionPosition - b.additionPosition || a.id.localeCompare(b.id)))
    const current = session.read(scope + 'selection')
    if (!current || current === slot || current === 'entry:' + entry.id)
      setParams({ tab: 'teaching', courseId, entryId: entry.id }, { replace: true })
  }

  const update = (patch: Partial<TeachingDraft>) => {
    setDraft((value) => value ? { ...value, ...patch } : null)
  }

  const save = async () => {
    if (!courseId || !draft || busy || actions.isLocked() || session.saving.getState()[key] || conflict || loading || loadError) return
    if (missing.length) {
      setShowMissing(true)
      return
    }
    if (draft.type === 'ref_obj' && asset?.kind === 'table' && !validTable(asset.value)) {
      message.error(text('batchTeaching.issues.tableInvalid'))
      return
    }
    if (draft.type === 'ref_obj' && asset?.kind === 'latex' && formulaError(asset.value)) {
      message.error(text('batchTeaching.formulaRender'))
      return
    }
    const items = (lines: string[]) => lines.map((line) => line.trim()).filter(Boolean)
    const prepared: TeachingDraft = {
      ...draft,
      approvedPayload: draft.type === 'professor_qa' ? {
        question: draft.approvedPayload.question,
        similarQuestions: items(draft.approvedPayload.similarQuestions ?? []),
        answerMd: draft.approvedPayload.answerMd, refObjects: draft.approvedPayload.refObjects,
        ...(draft.approvedPayload.socraticOnly && { socraticOnly: true }),
      } : draft.type === 'concept' ? { ...draft.approvedPayload, definitionName: required.definitionName,
        answerMd: definitionBody(draft),
      } : draft.approvedPayload,
      evidence: items(draft.evidence),
      doNotUseWhen: items(draft.doNotUseWhen),
      bilingual: {
        ...draft.bilingual,
        triggers: { en: items(draft.bilingual.triggers.en), zh: items(draft.bilingual.triggers.zh) },
      },
    }
    if (draft.type === 'ref_obj') {
      const ref = draft.approvedPayload.refObjects?.[0]
      prepared.approvedPayload = { ...draft.approvedPayload,
        name: ref?.kind === 'book' ? required.bookTitle : required.referenceName,
        explanation: ref?.kind === 'book' ? required.bookReason : required.referenceSummary,
        kind: ref?.kind, value: ref?.value,
        ...(ref?.kind === 'book' && { code: draft.approvedPayload.code ?? '', author: ref.author, sourceUrl: ref.sourceUrl }),
      }
      delete prepared.approvedPayload.displayName
    }
    session.saving.setState({ [key]: true })
    try {
      const related = prepared.type === 'misunderstanding' && !!prepared.relatedCreates?.length
      receiveEntry(related ? await teachingCardsApi.saveWithRelated(courseId, prepared, selected, stamp) : selected
        ? await teachingCardsApi.update(courseId, selected.id, selected.revision, prepared, stamp)
        : await teachingCardsApi.create(courseId, prepared, stamp))
      if (related) setListRetry(value => value + 1)
      message.success(label('saved'))
    } catch (error) {
      if ((error as { code?: string }).code === 'CONFLICT' || (error as { code?: string }).code === 'TEACHING_CARD_REVISION_CHANGED') setListRetry(value => value + 1)
      message.error((error as Error).message)
    } finally { session.saving.setState({ [key]: false }) }
  }

  const search = useWorkspaceValue<string>(session, scope + 'search') ?? ''
  const listScroll = useWorkspaceScroll(session, scope + 'listScroll', !loading && !loadError)
  const editorReady = !!draft && !loading && !loadError
  const editorScroll = useWorkspaceScroll(session, scope + 'scroll.' + slot, editorReady)
  const compactScroll = useWorkspaceScroll(session, scope + 'compactScroll.' + slot, editorReady)
  const [pickerSlot, setPickerSlot] = useState<string | null>(null)
  const payload = draft?.approvedPayload
  const asset = payload?.refObjects?.[0]
  const book = asset?.kind === 'book'
  const savedKind = selected?.draft.approvedPayload.refObjects?.[0]?.kind
  const setPayload = (patch: Partial<TeachingDraft['approvedPayload']>) =>
    setDraft((current) => current && ({ ...current, approvedPayload: { ...current.approvedPayload, ...patch } }))
  const setAsset = (patch: Partial<TeachingRef>) => setPayload({ refObjects: [{
    id: '', label: '', kind: 'latex', value: '', requires: [], ...asset, ...patch,
  }] })
  const dirty = hasUnsavedChanges(selected, copy)
  const needsResave = selected && (selected.approvedRevision == null || selected.revision > selected.approvedRevision + 1)
  const editable = !showLatest && (selected ? access.canEdit : access.canCreate)
  const caption = (key: string, mandatory = true) => <span>{label(key)}{mandatory && (
    <span aria-hidden="true" style={{ color: color.error, marginInlineStart: 3 }}>*</span>
  )}</span>
  const field = (key: string, value: string, change: (value: string) => void, rows?: number, instance = key) => {
    const mandatory = key === 'evidence' ? draft?.evidence.length === 1
      : Object.hasOwn(required, key) || key === 'formula' || key === 'referenceLabel'
    const invalid = showMissing && (missing.includes(key))
    const attrs = { 'aria-label': label(key), required: mandatory, 'aria-invalid': invalid || undefined, status: invalid ? 'error' as const : undefined }
    const hint = key === 'formula' || key === 'similarQuestions' ? key + 'Hint' : undefined
    const hintId = hint ? `teaching-${key}-hint` : undefined
    return (
    <label key={instance} style={{ display: 'grid', gap: 4 }}>
      {caption(key, mandatory)}
      {hint && <Typography.Text type="secondary" id={hintId}>{label(hint)}</Typography.Text>}
      {rows ? <Input.TextArea {...attrs} aria-describedby={hintId} rows={rows} value={value} onChange={(event) => change(event.target.value)} disabled={!editable || busy} />
        : <Input {...attrs} value={value} onChange={(event) => change(event.target.value)} disabled={!editable || busy} />}
    </label>
    )
  }

  const insertReference = () => {
    if (!draft || !reference || !reference.label.trim() || !reference.value.trim()) return
    const objects = draft.approvedPayload.refObjects ?? []
    update({ approvedPayload: {
      ...draft.approvedPayload,
      answerMd: `${draft.approvedPayload.answerMd}\n\n[${reference.label}](refobj:${reference.id})`,
      refObjects: [...objects, { ...reference, requires: reference.requires.filter((term) => term.trim()) }],
    } })
    setReference(null)
  }

  const clearEditor = () => {
    session.write(scope + 'selection', undefined)
    setParams({ tab: 'teaching', courseId }, { replace: true })
  }
  const deleteRows = async (rows: TeachingEntry[], commit = false) => {
    if (!access.canDelete || busy || !rows.length) return
    const unlock = actions.acquire()
    if (!unlock) return
    setBusy(true)
    try {
      const items = rows.map(({ id, revision }) => ({ id, revision }))
      const { blockers } = await (commit ? teachingCardsApi.deleteSelection : teachingCardsApi.deletionPreview)(courseId, items, stamp)
      if (!mounted.current) return
      if (!commit || blockers.length) {
        if (rows.some(row => row.draft.type === 'misunderstanding')) {
          try {
            setPages((await knowledgeApi.getCourse(courseId)).pages)
            setPageScope(courseId)
          } catch (error) { message.warning((error as Error).message) }
        }
        setDeletion({ rows, blockers })
        if (blockers.some(block => block.kind === 'changed')) setListRetry(n => n + 1)
        return
      }
      const removed = new Set(rows.map(row => row.id))
      for (const id of removed) {
        for (const workingSlot of workingSlots(id)) {
          session.write(scope + 'copy.' + workingSlot, undefined)
          session.write(scope + 'saved.' + workingSlot, undefined)
        }
      }
      if (entryId && removed.has(entryId)) clearEditor()
      setEntries(current => current.filter(row => !removed.has(row.id)))
      setChecked([])
      setDeletion(null)
      setListRetry(n => n + 1)
      message.success(label('deleted'))
    } catch (error) {
      message.error((error as Error).message)
    } finally { if (mounted.current) setBusy(false); unlock() }
  }
  const eligible = deletion?.rows.filter(row => !deletion.blockers.some(block => block.id === row.id)) ?? []
  const collapsed = useWorkspaceValue<string[]>(session, scope + 'collapsed') ?? []
  const searching = !!search.trim()
  const isOpen = (group: string) => searching || !collapsed.includes(group)
  const matching = entries.filter(({ draft: row }) => [
    entryTitle(row, locale), row.bilingual.conceptLabel.zh, row.bilingual.conceptLabel.en, row.approvedPayload.code,
    row.approvedPayload.refObjects?.[0]?.author,
    ...(row.approvedPayload.aliases ?? []),
  ].join(' ').toLowerCase().includes(search.trim().toLowerCase()))
  const groups = new Map<string, TeachingEntry[]>()
  for (const row of matching) {
    const key = listGroup(row)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(row)
  }
  const visibleEntries = matching.filter(row => isOpen(listGroup(row)) && (row.draft.type !== 'ref_obj' || isOpen('ref_obj')))
  const selectedRows = visibleEntries.filter(row => checked.includes(row.id))
  function renderEntry(entry: TeachingEntry) {
    const row = entry.draft
    const title = entryTitle(row, locale)
    const unsaved = access.canEdit && workingSlots(entry.id).some(workingSlot =>
      hasUnsavedChanges(entry, session.read<WorkingCopy>(scope + 'copy.' + workingSlot)))
    if (batchMode && access.canDelete) return <label key={entry.id} className="teaching-batch-entry">
      <input type="checkbox" checked={checked.includes(entry.id)} disabled={busy}
        onChange={event => setChecked(event.target.checked ? [...checked, entry.id] : checked.filter(id => id !== entry.id))} />
      <span>{title}</span>
    </label>
    return <EntryButton key={entry.id} title={title} selected={selected?.id === entry.id} disabled={busy}
      onSelect={() => selectEntry(entry)} detail={types.includes(row.type) ? undefined : label('type.' + row.type)}
      unsaved={unsaved} status={label(unsaved ? 'statusUnsaved' : 'statusSaved')} />
  }
  const currentCourse = courses.find(course => course.id === courseId)
  const entriesForTransfer = (kind: TeachingSheetKind) => entries.filter(({ draft: row }) =>
    kind === 'concept' || kind === 'professor_qa' || kind === 'misunderstanding'
      ? row.type === kind
      : row.type === 'ref_obj' && row.approvedPayload.refObjects?.[0]?.kind === kind,
  ).map(entry => ({ id: entry.id, title: entryTitle(entry.draft, locale) }))
  const closeTransfer = () => setTransferMode(null)
  const refreshAfterImport = (close = true) => {
    if (close) closeTransfer()
    setListRetry(value => value + 1)
  }

  function renderGroup(key: string, title: string, rows: TeachingEntry[], children?: React.ReactNode) {
    if (searching && !rows.length) return null
    const open = isOpen(key)
    return <section key={key} className="teaching-group">
      <button type="button" className="teaching-group-toggle" aria-expanded={open} disabled={busy || searching || !rows.length}
        onClick={() => {
          session.write(scope + 'collapsed', open ? [...collapsed, key] : collapsed.filter(item => item !== key))
          if (open) {
            const hidden = new Set(rows.map(row => row.id))
            setChecked(ids => ids.filter(id => !hidden.has(id)))
          }
        }}>
        <span aria-hidden="true">{open ? '▾' : '▸'}</span> {title} <small>{rows.length}</small>
      </button>
      {open && rows.length > 0 && <div className="teaching-group-content">{children ?? rows.map(renderEntry)}</div>}
    </section>
  }
  return <div className="teaching-workspace"><div ref={compactScroll} className="teaching-columns">
    <Panel className="teaching-sidebar">
      <div style={{display:'flex',flexWrap:'wrap',alignItems:'center',justifyContent:'space-between',gap:4}}>
        {caption('course')}
        <Space size={4} wrap>
          {access.canEdit && <Tooltip title={text('batchTeaching.importAction')}>
            <Button type="text" size="small" aria-label={text('batchTeaching.importAction')} icon={<UploadOutlined />}
              disabled={!courseId || busy || loading || !!loadError} onClick={() => setTransferMode('import')} />
          </Tooltip>}
          <Tooltip title={text('batchTeaching.downloadAction')}>
            <Button type="text" size="small" aria-label={text('batchTeaching.downloadAction')} icon={<DownloadOutlined />}
              disabled={!courseId || busy || loading || !!loadError} onClick={() => setTransferMode('download')} />
          </Tooltip>
        </Space>
      </div>
      <Select aria-required aria-label={label('course')} value={courseId || undefined}
        allowClear placeholder={text('common.selectCourse')}
        disabled={busy} showSearch optionFilterProp="label"
        options={courses.filter(course => !inactiveCourse(course)).map(course => ({ value: course.id, label: courseLabelText(course), course }))}
        optionRender={({ data }) => <CourseIdentityLabel course={data.course} focusable={false} />}
        labelRender={({ label }) => currentCourse ? <CourseIdentityLabel course={currentCourse} focusable={false} /> : label}
        onChange={changeCourse} />
      <Input aria-label={label('searchEntries')} placeholder={label('searchEntries')} value={search} disabled={busy || !courseId} onChange={(e) => { setChecked([]); session.write(scope + 'search', e.target.value) }} />
      {batchMode && access.canDelete && <Space wrap>
        <label><input type="checkbox" disabled={busy || !visibleEntries.length}
          checked={visibleEntries.length > 0 && visibleEntries.every(row => checked.includes(row.id))}
          onChange={event => setChecked(event.target.checked ? visibleEntries.map(row => row.id) : [])} />{label('selectVisible')}</label>
        <Button danger disabled={busy || !selectedRows.length} onClick={() => void deleteRows(selectedRows)}>
          {text('teaching.deleteSelected', { count: selectedRows.length })}
        </Button>
      </Space>}
      <div ref={listScroll} aria-busy={loading} className="teaching-list">
        {!courseId ? null : loading ? <Spin /> : loadError ? <Alert type="error" showIcon message={loadError}
          action={<Button size="small" onClick={() => {
            setListResult(null)
            setListRetry((value) => value + 1)
          }}>{text('common.retry')}</Button>} />
          : !matching.length && search.trim()
          ? <Empty description={label('noMatches')}><Button onClick={() => session.write(scope + 'search', '')}>{label('clearSearch')}</Button></Empty>
          : types.map(type => {
            if (type !== 'ref_obj') return renderGroup(type, label('type.' + type), groups.get(type) ?? [])
            const refs = matching.filter(row => row.draft.type === 'ref_obj')
            return renderGroup(type, label('type.ref_obj'), refs, <>
              {referenceKinds.map(kind => {
                const items = groups.get(kind)
                return (items || kind === 'book') &&
                  renderGroup(kind, label(kind === 'book' ? 'readingList' : referenceLabels[kind]), items ?? [])
              })}
              {groups.get('ref_obj')?.map(renderEntry)}
            </>)
          })}
        {!loading && !loadError && courseId && !entries.length && !searching && <Empty description={label('entriesEmpty')} />}
      </div>
    </Panel>
    <Panel className="teaching-editor">
      <header className="teaching-header">
        <Typography.Title level={4} style={{ margin: 0 }}>{label('title')}</Typography.Title>
        <Space wrap>
          {access.canCreate && <Button type="primary" disabled={!courseId || busy || loading || !!loadError} onClick={() => selectEntry(null)}>{label('add')}</Button>}
          {access.canDelete && <Button disabled={busy || loading || !!loadError || !courseId} onClick={() => { setChecked([]); setBatchMode(!batchMode) }}>
            {label(batchMode ? 'endBatch' : 'batchManage')}
          </Button>}
        </Space>
      </header>
      {batchMode && access.canDelete && selectedRows.length > 0 && <details open className="teaching-selected-entries">
        <summary>{text('teaching.selectedEntries', { count: selectedRows.length })}</summary>
        <ul>{selectedRows.map(row => <li key={row.id}>{entryTitle(row.draft, locale)}</li>)}</ul>
      </details>}
      <div ref={editorScroll} className="teaching-editor-body">
      {feedback && feedback.id === feedbackId && <TeachingFeedbackReplay key={feedback.id} feedback={feedback} />}
      {!draft && !feedback && <Empty description={courseId ? label('selectEntry')
        : params.get('catalogueId') || requestedCourseId ? text('tree.emptyCourse') : text('common.selectCourse')} />}
      {entryId && !selected && !loading && !loadError && <Alert type="warning" message={label('entryUnavailable')} />}
      {conflict && <Alert type="warning" showIcon message={label('localConflict')} action={<Space wrap>
        <Button onClick={() => setLatestSlot(showLatest ? '' : slot)}>{label(showLatest ? 'viewLocal' : 'viewLatest')}</Button>
        {showLatest && <Button onClick={() => { session.write(key, undefined); setLatestSlot('') }}>{label('discardLocal')}</Button>}
      </Space>} />}
      {draft && !loading && !loadError && <div className="teaching-form">
        {editable && needsResave && <Alert type="info" showIcon message={label('resaveForRelease')} />}
        <div className="teaching-select-row">
          <label style={{ display: 'grid', gap: 4 }}>{caption('kind')}
          <Select aria-required aria-label={label('kind')} value={draft.type} disabled={!editable || busy || selected?.draft.type === 'ref_obj'}
            labelRender={() => label(`type.${draft.type}`)}
            onChange={(type) => { if (selected) update({ type }); else setDraft(blankDraft({ type, kind: type === 'ref_obj' ? lastCreationType().kind : undefined })) }} options={types.filter(type => type !== 'ref_obj' || !selected || selected.draft.type === type).map((type) => ({ value: type, label: label(`type.${type}`) }))} /></label>
          {draft.type === 'ref_obj' && <label className="teaching-select-field">{caption('referenceType')}
            <Select aria-required aria-label={label('referenceType')} disabled={!editable || busy || savedKind === 'book'}
              value={asset?.kind ?? 'latex'} options={referenceKinds.filter(kind => !savedKind || savedKind === 'book' || kind !== 'book')
                .map(kind => ({ value: kind, label: label(referenceLabels[kind]) }))}
              onChange={kind => setAsset({ kind: kind as TeachingRef['kind'], value: '', author: '', sourceUrl: '' })} />
          </label>}
          {!types.includes(draft.type) && <label style={{ display: 'grid', gap: 4 }}>{caption('useWhen')}
          <Select aria-required status={showMissing && missing.includes('useWhen') ? 'error' : undefined} aria-label={label('useWhen')} mode="multiple" value={draft.useWhen} disabled={!editable || busy}
            onChange={(useWhen) => update({ useWhen })} options={categories.map((value) => ({ value, label: label(`category.${value}`) }))} /></label>}
        </div>
        {draft.type === 'misunderstanding' ? <MisunderstandingEditor key={slot} courseId={courseId} draft={draft} entries={entries}
          selectedId={selected?.id} disabled={!editable || busy} canCreate={access.canCreate} missing={showMissing ? missing : []}
          title={value => entryTitle(value, locale)} update={update} open={selectEntry} makeDraft={type => blankDraft({ type })} insertReference={() => setPickerSlot(slot)} />
          : draft.type === 'concept' ? <DefinitionEditor key={slot} courseId={courseId} draft={draft}
          disabled={!editable || busy} missing={showMissing ? missing : []} update={update} />
          : draft.type === 'professor_qa' ? <>
          {field('studentQuestion', payload?.question ?? '', question => setPayload({ question }))}
          {field('similarQuestions', payload?.similarQuestions?.join('\n') ?? '', value => setPayload({ similarQuestions: splitLines(value) }), 2)}
          {field('professorAnswer', payload?.answerMd ?? '', answerMd => setPayload({ answerMd }), 5)}
          {editable && <Button className="teaching-answer-insert" disabled={busy} onClick={() => setPickerSlot(slot)}>{label('insert')}</Button>}
        </> : draft.type === 'ref_obj' ? <>
          {book ? <>
            {field('bookTitle', draft.bilingual.conceptLabel.en, en =>
              update({ bilingual: { ...draft.bilingual, conceptLabel: { ...draft.bilingual.conceptLabel, en } } }))}
            {field('bookAuthor', asset.author ?? '', author => setAsset({ author }))}
            {field('bookReason', asset.value, value => setAsset({ value }), 5)}
            {field('bookSource', asset.sourceUrl ?? '', sourceUrl => setAsset({ sourceUrl }))}
          </> : <>
          <div>
            <Typography.Text type="secondary" id="teaching-reference-preview">{label('referenceNamePreview')}</Typography.Text>
            <br />
            <output aria-labelledby="teaching-reference-preview">{referenceNamePreview(payload?.code ?? '', draft.bilingual.conceptLabel.en) || '—'}</output>
          </div>
          {field('code', payload?.code ?? '', code => setPayload({ code }))}
          {field('referenceName', draft.bilingual.conceptLabel.en, en =>
            update({ bilingual: { ...draft.bilingual, conceptLabel: { ...draft.bilingual.conceptLabel, en } } }))}
          {field('referenceSummary', draft.bilingual.summary.en, en =>
            update({ bilingual: { ...draft.bilingual, summary: { ...draft.bilingual.summary, en } } }), 2)}
          {asset?.kind === 'table' ? <ReferenceTableEditor value={asset.value} disabled={!editable || busy} change={value => setAsset({ value })} />
            : asset?.kind === 'image' ? <label>{caption('image')} <input aria-label={label('image')} type="file" disabled={!editable || busy}
            accept="image/png,image/jpeg,image/gif,image/webp" onChange={event =>
              void uploadImage(event.target, assetTransfer, value => setAsset({ value }))} /></label> : field('formula', asset?.value ?? '', value => setAsset({ value }), 3)}
          {asset?.kind === 'latex' && <FormulaReview key={slot + selected?.revision} value={asset.value}
            original={selected?.draft.approvedPayload.refObjects?.[0]?.kind === 'latex' ? selected.draft.approvedPayload.refObjects[0].value : undefined}
            change={value => setAsset({ value })} disabled={!editable || busy} />}
          {selected && (asset?.kind === 'table' || asset?.kind === 'latex') && <ReferenceImpact key={selected.id} courseId={courseId} entry={selected} />}
          {assetTransfer.progress}
          {asset?.kind !== 'table' && asset?.value && <TutorMarkdown courseId={courseId} content={asset.kind === 'latex'
            ? `$$\n${asset.value}\n$$` : `![${asset.label}](/api/files/images/${courseId}/${asset.value})`} />}
          </>}
        </> : <>
        {field('topic', draft.topic, (topic) => update({ topic }))}
        {field('conceptId', draft.conceptId, (conceptId) => update({ conceptId }))}
        {(['zh', 'en'] as const).map((lang) => field(`concept.${lang}`, draft.bilingual.conceptLabel[lang], (value) =>
          update({ bilingual: { ...draft.bilingual, conceptLabel: { ...draft.bilingual.conceptLabel, [lang]: value } } })))}
        {(['zh', 'en'] as const).map((lang) => field(`summary.${lang}`, draft.bilingual.summary[lang], (value) =>
          update({ bilingual: { ...draft.bilingual, summary: { ...draft.bilingual.summary, [lang]: value } } }), 2))}
        {(['zh', 'en'] as const).map((lang) => field(`triggers.${lang}`, draft.bilingual.triggers[lang].join('\n'), (value) =>
          update({ bilingual: { ...draft.bilingual, triggers: { ...draft.bilingual.triggers, [lang]: splitLines(value) } } }), 3))}
        {field('canonicalPoint', draft.canonicalPoint, (canonicalPoint) => update({ canonicalPoint }))}
        {field('answer', draft.approvedPayload.answerMd, (answerMd) => update({ approvedPayload: { ...draft.approvedPayload, answerMd } }), 5)}
        {editable && <Space wrap>
          <Button disabled={busy} onClick={() => setReference({ id: crypto.randomUUID(), kind: 'latex', label: '', value: '', requires: [] })}>{label('addRef')}</Button>
          {(draft.approvedPayload.refObjects ?? []).map((object) => (
            <Tag key={object.id} closable={!busy} onClose={() => update({ approvedPayload: {
              ...draft.approvedPayload,
              answerMd: draft.approvedPayload.answerMd.replaceAll(`[${object.label}](refobj:${object.id})`, ''),
              refObjects: (draft.approvedPayload.refObjects ?? []).filter((ref) => ref.id !== object.id),
            } })}>{object.label}</Tag>
          ))}
        </Space>}
        {field('excluded', draft.doNotUseWhen.join('\n'), (value) => update({ doNotUseWhen: splitLines(value) }), 2)}
        {editable && <Space wrap>
          <Button disabled={busy} onClick={() => void loadSourcePages()}>{label('browseSources')}</Button>
          {pages.length > 0 && <Select aria-label={label('sourcePage')} style={{ minWidth: 220 }}
            value={sourcePageId || undefined} onChange={setSourcePageId}
            options={pages.map((page) => ({ value: page.id, label: page.title }))} />}
        </Space>}
        {sourcePageId && <Input.TextArea readOnly rows={5} aria-label={label('sourcePage')}
          value={pages.find((page) => page.id === sourcePageId)?.contentMd ?? ''} />}
        {draft.evidence.length > 1 && caption('evidenceGroup')}
        {draft.evidence.map((excerpt, index) => field(`evidence`, excerpt, (value) =>
          update({ evidence: draft.evidence.map((item, current) => current === index ? value : item) }), 3, `evidence-${index}`))}
        {editable && draft.evidence.length < 8 && <Button disabled={busy} onClick={() => update({ evidence: [...draft.evidence, ''] })}>{label('addEvidence')}</Button>}
        <Select aria-label={label('links')} mode="multiple" value={draft.links} disabled={!editable || busy}
          onChange={(links) => update({ links })}
          options={entries.filter((entry) => entry.id !== selected?.id).map((entry) => ({
            value: entry.id, label: entryTitle(entry.draft, locale),
          }))} />
        </>}
        {draft.type === 'misunderstanding' && <section>
          <Button onClick={() => void loadSourcePages(true)} disabled={busy}>{label('manageAssessments')}</Button>
          <p>{label('optionalAssessmentLink')}</p>
          {applicationChoices && <Input placeholder={label('searchAssessments')}
            value={assessmentSearch} onChange={event => setAssessmentSearch(event.target.value)} />}
          {applicationChoices?.source === 'commerce' && <CourseApplicationLinks items={applicationChoices.items}
            links={payload?.applicationLinks ?? []} search={assessmentSearch} disabled={!editable || busy}
            zh={locale.startsWith('zh')} change={applicationLinks => setPayload({ applicationLinks })} />}
          {applicationChoices?.source === 'legacy' && !selected && <p>{label('saveBeforeLinking')}</p>}
          {applicationChoices?.source === 'legacy' && selected && pages.filter(page => page.title.trim().toLowerCase() === 'application assessment').flatMap(page =>
            assessmentRows(page.contentMd, page.sectionTags ?? {}).filter(row => !row.invalid &&
              row.title.toLowerCase().includes(assessmentSearch.toLowerCase())).map(row => {
              const linked = row.ids.includes(selected.id)
              return <div key={page.id + ':' + row.number} className="teaching-link-row">
                <span>Q{row.number} · {row.title}</span>
                {access.canEdit && <Button disabled={busy} onClick={() => void toggleAssessment(page, row.title, linked)}>
                  {label(linked ? 'unlinkEntry' : 'linkEntry')}
                </Button>}
              </div>
            }))}
        </section>}
        {selected && (draft.type === 'concept' || draft.type === 'professor_qa' || draft.type === 'misunderstanding') && <section>
          <div className="teaching-link-heading"><h4>{draft.type === 'misunderstanding' ? label('subsequentMisunderstandings') : label('relatedMisunderstandings')}</h4>
            <Space wrap>
              {access.canEdit && <Button disabled={busy} onClick={() => { setReverseTarget(undefined); setReverseSlot(slot) }}>{label('linkEntry')}</Button>}
              {access.canCreate && <Button disabled={busy} onClick={() => editReverseLink()}>{label('createLinkedEntry')}</Button>}
            </Space>
          </div>
          {relatedMisunderstandings.map(entry => <div className="teaching-link-row" key={entry.id}>
            <Button type="link" onClick={() => selectEntry(entry)}>{entryTitle(entry.draft, locale)}</Button>
            {access.canEdit && <Button disabled={busy} onClick={() => editReverseLink(entry, true)}>{label('unlinkEntry')}</Button>}
          </div>)}
        </section>}
        {showMissing && missing.length > 0 && <Alert type="error" showIcon
          message={text('teaching.missingFields', { fields: new Intl.ListFormat(locale).format(missing.map(label)) })} />}
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
          {!selected && <Tag color="orange">{label('statusUnsaved')}</Tag>}
          {dirty && <Typography.Text type="secondary">{label('localDraft')}</Typography.Text>}
          {editable && <Button type="primary" disabled={conflict} loading={busy} onClick={() => void save()}>{label('save')}</Button>}
          {!selected && editable && <Button disabled={busy} onClick={() => {
            session.write(key, undefined)
            session.write(scope + 'newId', undefined)
            clearEditor()
          }}>{label('discardDraft')}</Button>}
          {selected && access.canDelete && <Button danger style={{ marginInlineStart: 'auto' }} disabled={busy}
            onClick={() => void deleteRows([selected])}>{label('deleteEntry')}</Button>}
        </div>
      </div>}
      </div>
    </Panel>
    </div>
    {reverseSlot === slot && selected && <Modal open title={label('relatedMisunderstandings')} okText={label('linkEntry')}
      onCancel={() => setReverseSlot('')} okButtonProps={{ disabled: !reverseTarget }} onOk={() => {
        const entry = misunderstandings.find(item => item.id === reverseTarget)
        if (entry) editReverseLink(entry)
      }}>
      <Select aria-label={label('relatedMisunderstandings')} showSearch optionFilterProp="label" value={reverseTarget} onChange={setReverseTarget} style={{ width: '100%' }}
        options={misunderstandings.filter(entry => !linksToSelected(entry) && (selected.draft.type !== 'misunderstanding' ||
          (entry.id !== selected.id && !entry.draft.approvedPayload.parentId && entry.id !== selected.draft.approvedPayload.parentId))).map(entry => ({ value: entry.id, label: entryTitle(entry.draft, locale) }))} />
    </Modal>}
    {pickerSlot === slot && editable && (draft?.type === 'professor_qa' || draft?.type === 'misunderstanding') && payload &&
      <CourseReferencePicker courseId={courseId} onCancel={() => setPickerSlot(null)} onInsert={item => {
        setPayload({ answerMd: [payload.answerMd, `[${item.label}](refobj:${item.id})`].filter(Boolean).join('\n\n') })
        setPickerSlot(null)
      }} />}
    {courseId && transferMode && (access.canEdit || transferMode === 'download') &&
      <TeachingTransferModal key={courseId + transferMode} mode={transferMode} courseId={courseId} courseTitle={currentCourse ? <CourseIdentityLabel course={currentCourse} /> : ''}
        canCreate={access.canCreate} legacyCount={entries.filter(entry => entry.draft.type === 'misreading').length} entriesFor={entriesForTransfer} close={closeTransfer} saved={refreshAfterImport} />}
    <Modal open={!!deletion} title={label('confirmDelete')} cancelText={text('common.cancel')} okText={label('deleteEntry')}
      confirmLoading={busy} okButtonProps={{ danger: true, disabled: !deletion || !!deletion.blockers.length }}
      onCancel={() => { if (!busy && !actions.isLocked()) setDeletion(null) }} onOk={() => deletion && void deleteRows(deletion.rows, true)}>
      <ul>{deletion?.rows.map(row => {
        const title = entryTitle(row.draft, locale)
        const code = row.draft.approvedPayload.code
        return <li key={row.id}>
        {title} {code && !title.includes(code) && code}
        {pageScope === courseId && pages.filter(page => page.title.trim().toLowerCase() === 'application assessment').flatMap(page =>
          assessmentRows(page.contentMd, page.sectionTags ?? {}).filter(q => q.ids.includes(row.id)).map(q =>
            <div key={page.id + ':' + q.number}>{label('applicationAssessment')} · Q{q.number} · {q.title}</div>))}
        {workingSlots(row.id).some(s => session.read(scope + 'copy.' + s)) && <strong> · {label('discardLocalHint')}</strong>}
        {deletion.blockers.filter(block => block.id === row.id).map((block, index) =>
          <div key={index}>{label('block_' + block.kind)} · {block.source}</div>)}
      </li>})}</ul>
      {deletion?.rows.some(row => row.approved) && <p>{label('deletePublishHint')}</p>}
      {!!deletion?.blockers.length && !!eligible.length && <Button disabled={busy} onClick={() => void deleteRows(eligible)}>{label('selectEligible')}</Button>}
    </Modal>
    <Modal open={!!reference} title={label('addRef')} cancelText={text('common.cancel')} okText={label('insert')} okButtonProps={{ disabled: busy || !reference?.label.trim() || !reference.value.trim() }} onOk={insertReference}
      onCancel={() => { if (!actions.isLocked()) setReference(null) }}>
      {reference && <div style={{ display: 'grid', gap: 12 }}>
        <label style={{ display: 'grid', gap: 4 }}>{caption('referenceType')}
          <Select disabled={busy} aria-required aria-label={label('referenceType')} value={reference.kind} options={[
          { value: 'latex', label: label('formula') }, { value: 'image', label: label('image') },
        ]} onChange={(kind) => setReference({ ...reference, kind, value: '' })} /></label>
        {field('referenceLabel', reference.label, (value) => setReference({ ...reference, label: value }))}
        {reference.kind === 'latex' ? field('formula', reference.value, (value) => setReference({ ...reference, value }), 3)
          : <label>{caption('image')} <input disabled={busy} required type="file" aria-label={label('image')} accept="image/png,image/jpeg,image/gif,image/webp"
              onChange={event => void uploadImage(event.target, referenceTransfer, value =>
                setReference(current => current?.id === reference.id ? { ...current, value } : current))} /></label>}
        {reference.kind === 'latex' && <FormulaReview key={reference.id} value={reference.value} change={value => setReference({ ...reference, value })} disabled={busy} />}
        {referenceTransfer.progress}
        {reference.value && <TutorMarkdown courseId={courseId} content={reference.kind === 'latex'
          ? `$$\n${reference.value}\n$$` : `![${reference.label}](/api/files/images/${courseId}/${reference.value})`} />}
        {field('requires', reference.requires.join('\n'), (value) => setReference({ ...reference, requires: splitLines(value) }), 2)}
      </div>}
    </Modal>
  </div>
}
