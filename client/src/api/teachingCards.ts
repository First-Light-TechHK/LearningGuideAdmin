import { http } from './client'
import { DownloadResponseError, fetchFileDownload, type DownloadOptions } from './fileDownload'
import { isRetryableUploadError, uploadFileWithProgress } from '../backoffice/lib/upload'

export type TeachingText = { en: string; zh: string }
export type TeachingList = { en: string[]; zh: string[] }
export type TeachingRef = { id: string; kind: 'image' | 'latex' | 'book' | 'table'; label: string; value: string; requires: string[]; code?: string; title?: string; author?: string; sourceUrl?: string }
export const followUpDepths = ['low', 'medium', 'high'] as const
export type FollowUp = { cardId: string; depth: typeof followUpDepths[number] | '' }
type ReferenceContent = { name?: string; explanation?: string; kind?: TeachingRef['kind']; value?: string; author?: string; sourceUrl?: string }
export type ApplicationLink = { courseId: string; lessonId: string; language: string; questionHash: string; assessmentId?: string }
export type CourseApplication = ApplicationLink & { code: string; title: string }
export type TeachingDraft = {
  type: string
  topic: string
  conceptId: string
  canonicalPoint: string
  bilingual: { conceptLabel: TeachingText; summary: TeachingText; triggers: TeachingList }
  approvedPayload: ReferenceContent & { definitionName?: string; sourcePageId?: string; question?: string; similarQuestions?: string[]; code?: string; aliases?: string[]; displayName?: string; answerMd: string; refObjects?: TeachingRef[]; misunderstandingName?: string; misunderstandingDescription?: string; definitionIds?: string[]; followUps?: FollowUp[]; parentId?: string; applicationLinks?: ApplicationLink[]; socraticOnly?: boolean }
  relatedCreates?: { key: string; draft: TeachingDraft }[]
  useWhen: string[]
  doNotUseWhen: string[]
  evidence: string[]
  links: string[]
  priority: number
  wordMathFingerprint?: string
}

export function definitionBody(draft: TeachingDraft) {
  if (draft.approvedPayload.definitionName !== undefined) return draft.approvedPayload.answerMd
  return draft.approvedPayload.answerMd || draft.canonicalPoint || draft.bilingual.summary.en || draft.bilingual.summary.zh
}

export function definitionFields(draft: TeachingDraft) {
  const prose = definitionBody(draft).replace(/!?\[[^\]]*\]\([^)]*\)|\$\$[\s\S]*?\$\$|\$[^$\n]+\$/g, '')
  return {
    definitionName: draft.approvedPayload.definitionName ?? (draft.bilingual.conceptLabel.en || draft.bilingual.conceptLabel.zh),
    definitionBody: /\p{L}/u.test(prose) ? prose : '',
  }
}

export function referenceNamePreview(code: string, name: string) {
  return [code.trim().normalize('NFKC'), name.trim()].filter(Boolean).join(' · ')
}

export type TeachingEntry = {
  id: string
  createdAt: string | null
  additionPosition: number
  revision: number
  draft: TeachingDraft
  approved: TeachingDraft | null
  approvedRevision: number | null
}

export type ReferenceDraft = {
  type: 'ref_obj'
  bilingual: Pick<TeachingDraft['bilingual'], 'conceptLabel' | 'summary'>
  approvedPayload: ReferenceContent & { code: string; displayName?: string; aliases?: string[]; refObjects: Pick<TeachingRef, 'kind' | 'value'>[] }
}

export type DeleteBlocker = { id: string; source: string; kind: 'draft' | 'approved' | 'changed' | 'wiki' | 'base' }
type DeleteItem = Pick<TeachingEntry, 'id' | 'revision'>
export const teachingSheetNames = { concept: 'Definitions', misunderstanding: 'Misunderstandings', professor_qa: 'Professor Q&A', image: 'Image References', latex: 'Formula References', book: 'Reading List', table: 'Table References' } as const
export type TeachingSheetKind = keyof typeof teachingSheetNames
export type TeachingImportKind = Exclude<TeachingSheetKind, 'book' | 'table' | 'misunderstanding'>
export type TeachingTransferKind = 'workbook' | 'image' | 'latex'
export type TeachingSheetSelection = { kind: TeachingSheetKind; ids: string[] }
export type TeachingImportIssue = {
  code: string
  sheet?: string
  cell?: string
  reference?: string
  paragraph?: number
  field?: string
  expected?: string
  actual?: string
  limit?: number
}
export type TeachingSheetReview = {
  kind: TeachingSheetKind
  name: string
  invalid?: true
  issues?: TeachingImportIssue[]
  targets: { id: string; revision: number; title: string; values: string[] }[]
  rows: {
    row: number
    values: string[]
    status: 'new' | 'update' | 'choose' | 'same' | 'invalid' | 'duplicate' | 'rename' | 'recreate'
    issues: { column: number; code: string; detail?: string; cell?: string }[]
    targetId: string | null
    suggestedIds?: string[]
    references?: TeachingRef[]
    binding?: string
    hasImage?: boolean
    cells?: (string | null)[]
    requires?: { key: string; code: string }[]
    choices?: { key: string; label: string; selected?: string; options: { id: string; title: string }[] }[]
    fixed?: boolean
    warning?: boolean
    choosePurpose?: boolean
    checkAssessment?: boolean
    removed?: number
    socraticOnly?: boolean
  }[]
}
type FormulaSource = { row: number; code: string; original: string; locked: boolean; digest: string }
export type FormulaCorrection = Pick<FormulaSource, 'row' | 'code' | 'digest'> & { kind: 'latex'; value: string }
export type TeachingWorkbookReview = { version?: number; formulas?: FormulaSource[]; stamp: string; sheets: TeachingSheetReview[]; skippedSheets: string[] }
export type SheetPick = { kind: TeachingSheetKind; row: number; id?: string; revision?: number; binding?: string }

export type ReferenceDocumentRow = {
  code: string; names: TeachingText; summary: TeachingText; displayName?: string; aliases?: string[]
  issue?: 'multipleAssets' | 'invalidFormula'
  diagnostic?: TeachingImportIssue
  warning?: TeachingImportIssue
  wordMathId?: number
  wordMathFingerprint?: string
  paragraph?: number
  kind: 'image' | 'latex'; value: string
}

export type WordMathSelection = { token: string; index: number }

const base = (courseId: string) => `/courses/${encodeURIComponent(courseId)}/teaching-cards`
const transfer = (courseId: string, id?: string) => base(courseId) + '/transfer' + (id ? '/' + encodeURIComponent(id) : '')

type WorkbookUploadProgress = { phase: 'uploading' | 'reading'; percent?: number; loaded?: number }
type WorkbookUpload = { id: string; chunkSize: number; next: number }
type WorkbookUploadOptions = { signal: AbortSignal; progress: (value: WorkbookUploadProgress) => void; session: (value: WorkbookUpload) => void; resume?: WorkbookUpload }

async function uploadTeachingWorkbook(courseId: string, file: File, kinds: TeachingSheetKind[], options: WorkbookUploadOptions) {
  const { signal, progress } = options
  const upload = options.resume ?? { ...(await http.post<{ id: string; chunkSize: number }>(transfer(courseId), { fileName: file.name, bytes: file.size, kinds }, { signal })).data, next: 0 }
  options.session(upload)
  if (signal.aborted) {
    void teachingCardsApi.cancelWorkbook(courseId, upload.id).catch(() => undefined)
    throw signal.reason
  }
  const url = transfer(courseId, upload.id)
  const count = Math.ceil(file.size / upload.chunkSize)
  for (let index = upload.next; index < count; index++) {
    const start = index * upload.chunkSize
    const chunk = file.slice(start, start + upload.chunkSize)
    // Multipart overhead and retransmitted bytes are not additional workbook data.
    let highWater = start
    for (let attempt = 0; ; attempt++) {
      const result = await uploadFileWithProgress('/api' + url + '/chunks/' + index, chunk, (_, loaded, total) => {
        if (!total || signal.aborted) return
        highWater = Math.max(highWater, start + Math.floor(chunk.size * Math.min(1, loaded / total)))
        progress({ phase: 'uploading', loaded: highWater, percent: Math.min(99, Math.floor(highWater / file.size * 100)) })
      }, { method: 'PUT', field: 'chunk', signal, timeoutMs: 90000 })
      if (result.success) break
      if (signal.aborted) throw signal.reason
      if (attempt >= 2 || !isRetryableUploadError(result.error)) throw new Error(result.errorMessage || result.error)
      await new Promise(resolve => setTimeout(resolve, 500 * (attempt + 1)))
    }
    upload.next = index + 1
  }
  progress({ phase: 'reading' })
  await http.post(url + '/finish', null, { signal })
  for (let i = 0; i < 600; i++) {
    const { data } = await http.get<{ state: string; review?: TeachingWorkbookReview; issues?: TeachingImportIssue[] }>(url, { signal })
    if (data.state === 'ready' && data.review) return { ...data.review, sessionId: upload.id }
    if (data.state === 'failed') throw Object.assign(new Error('TEACHING_SHEET_INVALID'), { details: { issues: data.issues } })
    if (signal.aborted) throw signal.reason
    await new Promise(resolve => setTimeout(resolve, 800))
  }
  throw Object.assign(new Error('TEACHING_SHEET_INVALID'), { details: { issues: [{ code: 'workbookPreviewFailed' }] } })
}

function workspaceHeaders(stamp?: string) {
  return { headers: { 'X-Workspace-Stamp': stamp } }
}

export const teachingCardsApi = {
  applications: (courseId: string) =>
    http.get<{ source: 'legacy' | 'commerce'; items: CourseApplication[] }>(base(courseId) + '/applications').then(({ data }) => data),
  previewDownload: (courseId: string, sheets: TeachingSheetSelection[]) =>
    http.post<{ groups: { kind: TeachingSheetKind; manual: number; count: number }[]; digest: string }>(
      base(courseId) + '/export/workbook', { sheets, includeRelated: true, previewOnly: true },
    ).then(({ data }) => data),
  downloadWorkbook: (courseId: string, sheets: TeachingSheetSelection[], digest?: string, options?: DownloadOptions) =>
    fetchFileDownload('/api' + base(courseId) + '/export/workbook', 'Teaching Entries.xlsx', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sheets, ...(digest && { includeRelated: true, digest }) }),
    }, options),
  download: async (courseId: string, kind: TeachingImportKind, ids: string[], locale: string) => {
    const extension = kind === 'image' || kind === 'latex' ? 'docx' : 'xlsx'
    try {
      return await fetchFileDownload('/api' + base(courseId) + '/export/' + kind + '?lang=' + encodeURIComponent(locale),
        'teaching-' + kind + '.' + extension, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }),
        })
    } catch (error) {
      if (error instanceof DownloadResponseError && error.status === 413 && ids.length > 1) return null
      throw error
    }
  },
  previewReferenceDocument: (courseId: string, kind: 'image' | 'latex', file: File) => {
    const form = new FormData()
    form.append('file',file)
    return http.post<{markdown?:string;rows?:ReferenceDocumentRow[];token?:string}>(base(courseId)+'/reference-documents/'+kind+'/preview',form,
      {timeout:60000}).then(({data})=>data)
  },
  finishReferenceDocuments: (courseId: string, tokens: string[]) =>
    http.post(base(courseId)+'/reference-documents/finish',{tokens},{timeout:60000}).then(()=>undefined),
  referenceUsage: (courseId: string, id: string, revision: number) =>
    http.get<{blockers:DeleteBlocker[]}>(base(courseId)+'/'+encodeURIComponent(id)+'/reference-usage',{params:{revision}}).then(({data})=>data.blockers),
  templateUrl: (courseId: string, kind: TeachingImportKind | 'workbook', locale: string) =>
    '/api' + base(courseId) + '/templates/' + kind + '?lang=' + encodeURIComponent(locale),
  workbookTemplate: (courseId: string, kind: 'workbook' | 'example', kinds: TeachingSheetKind[]) =>
    '/api' + base(courseId) + '/templates/' + kind + '?kinds=' + encodeURIComponent(kinds.join(',')),
  previewWorkbook: uploadTeachingWorkbook,
  reviewWorkbook: (courseId: string, id: string, targets: Record<string, string>, version?: number, correction?: FormulaCorrection) =>
    http.patch<TeachingWorkbookReview>(transfer(courseId, id) + '/review', { targets, version, correction }, { timeout: 45000 }).then(({ data }) => data),
  workbookStatus: (courseId: string, id: string) =>
    http.get<{ state: string; saved?: number; saveUnconfirmed?: boolean }>(transfer(courseId, id)).then(({ data }) => data),
  cancelWorkbook: (courseId: string, id: string) => http.post(transfer(courseId, id) + '/cancel'),
  workbookImage: (courseId: string, id: string, row: number) => '/api' + transfer(courseId, id) + '/images/' + row,
  applyWorkbook: (courseId: string, sessionId: string, picks: SheetPick[], version?: number) => {
    const method = picks.every(pick => pick.id) ? 'patch' : 'post'
    return http[method]<{ saved: number }>(transfer(courseId, sessionId) + '/apply', { selection: picks, version },
      { timeout: 110000 }).then(({ data }) => data)
  },
  list: (courseId: string, onStamp?: (stamp: string) => void) =>
    http.get<TeachingEntry[]>(base(courseId)).then(({ data, headers }) => {
      onStamp?.(headers['x-workspace-stamp'])
      return data
    }),
  references: (courseId: string, signal?: AbortSignal) =>
    http.get<TeachingRef[]>(`/courses/${encodeURIComponent(courseId)}/teaching-references`, { signal }).then(({ data }) => data),
  deletedReferenceCodes: (courseId: string) =>
    http.get<string[]>(base(courseId) + '/import/deleted-codes').then(({ data }) => data),
  importReferences: (courseId: string, items: { id?: string; revision?: number; draft: ReferenceDraft; recreate?: boolean; wordMath?: WordMathSelection }[]) => {
    const method = items.every(item => item.id) ? 'patch' : 'post'
    return http[method]<{ saved: number }>(base(courseId) + '/import/references', { items }, { timeout: 45000 }).then(({ data }) => data)
  },
  deletionPreview: (courseId: string, items: DeleteItem[], stamp?: string) =>
    http.post<{ blockers: DeleteBlocker[] }>(base(courseId) + '/deletion-preview', { items }, workspaceHeaders(stamp)).then(({ data }) => data),
  deleteSelection: (courseId: string, items: DeleteItem[], stamp?: string) =>
    http.delete<{ blockers: DeleteBlocker[] }>(base(courseId), { ...workspaceHeaders(stamp), data: { items } }).then(({ data }) => data),
  create: (courseId: string, draft: TeachingDraft, stamp?: string) =>
    http.post<TeachingEntry>(base(courseId), draft, workspaceHeaders(stamp)).then(({ data }) => data),
  update: (courseId: string, id: string, revision: number, draft: TeachingDraft, stamp?: string) =>
    http.patch<TeachingEntry>(`${base(courseId)}/${encodeURIComponent(id)}`, { revision, draft }, workspaceHeaders(stamp)).then(({ data }) => data),
  saveWithRelated: (courseId: string, { relatedCreates, ...draft }: TeachingDraft, entry: Pick<TeachingEntry, 'id' | 'revision'> | null, stamp?: string) =>
    http.post<TeachingEntry>(base(courseId) + '/save-with-related', { id: entry?.id, revision: entry?.revision, draft, related: relatedCreates }, workspaceHeaders(stamp)).then(({ data }) => data),
}
