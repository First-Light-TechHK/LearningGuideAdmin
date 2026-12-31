export type FeedbackStatus = 'New' | 'Triaged' | 'Applied' | 'Dismissed'
export type FeedbackType = 'Student' | 'Expert'
export type FeedbackMode = 'LECTURE' | 'SOCRATIC'

export type FeedbackUsage = { inputTokens?: number; outputTokens?: number; reasoningTokens?: number }
export interface FeedbackCall {
  purpose?: string
  model?: string
  latencyMs?: number
  finishReason?: string | null
  usage?: FeedbackUsage
  attempt?: number
  maxOutputTokens?: number
}

type FeedbackSourceRef = { pageTitle?: string; heading?: string | null; pageId?: string }

export interface FeedbackRun {
  requestId?: string
  ts?: string
  mode?: FeedbackMode
  status?: string
  provider?: string
  model?: string
  releaseId?: string
  promptHash?: string
  latencyMs?: number
  historyCount?: number
  questionChars?: number
  answerChars?: number
  evidence?: { route?: string; context?: string; sources?: FeedbackSourceRef[]; linkedSource?: FeedbackSourceRef }
  retrieval?: { languages?: string[]; fallback?: boolean; failure?: string }
  teaching?: {
    topic?: string | null
    turnCategory?: string
    selectedCardIds?: string[]
    sourceIds?: string[]
    qaId?: string
    qaCoverage?: string
    qaSearch?: { candidates?: string[]; accepted?: string; source?: string; status?: string }
    definitionRouting?: { intent?: string; conceptOrigin?: string; mainCardIds?: string[]; courseLookup?: string }
    outcome?: string
  }
  followUpRouting?: { kind?: string; anchorQaId?: string; result?: string }
  socratic?: Partial<Record<'action' | 'cardId' | 'questionId' | 'depth' | 'decision' | 'step' | 'outcome' |
    'nextCardId' | 'nextQuestionId' | 'nextDepth' | 'practiceSource' | 'practicePage' | 'nextPracticeSource' |
    'nextPracticePage' | 'originCardId' | 'practiceEnd' | 'failure' | 'recovery' | 'retryFailure' | 'retryError', string>>
  socraticDecision?: {
    modelCallCount?: number
    decisionDurationMs?: number
    decisionFirstContentMs?: number
    decisionOutcome?: string
    decisionFailureStage?: string
    fallbackReason?: string
  }
  modelCalls?: FeedbackCall[]
  attempts?: FeedbackCall[]
  finishReason?: string | null
  usage?: FeedbackUsage
}

export interface FeedbackTurn {
  id: string
  turnNumber?: number
  answeredAt?: string
  question: string
  answer: string
  mode: FeedbackMode
  runtime?: {
    requestId?: string
    releaseId?: string
    model?: string
    promptHash?: string
    trace?: {
      version: 1
      run: FeedbackRun
      progress?: { stage: string; elapsedMs: number; attempt?: number }[]
      partial?: boolean
    }
  } | null
}

export interface FeedbackRecord {
  id: string
  scenario?: 'assessment'
  evaluationId?: string
  mode: FeedbackMode
  modes?: FeedbackMode[]
  question: string
  answer: string
  suggestedAnswer: string | null
  knowledgeUsage: string | null
  context: string | null
  reportedBy: string
  type: FeedbackType
  courseId: string
  course: string
  lesson: string | null
  feedback: string
  submittedAt: string
  status: FeedbackStatus
  resolvedAt: string | null
  revision?: number
  reason?: string
  scope?: 'answer' | 'range' | 'selection'
  turnCount?: number
  turns?: FeedbackTurn[]
  review?: (TriageState & { expertNote?: string }) | null
}

export interface FeedbackFilters {
  courseId: string
  type: string
  mode: string
  status: string
  days: number
  search: string
}

export const emptyFeedbackFilters: FeedbackFilters = {
  courseId: '', type: '', mode: '', status: '', days: 0, search: '',
}

const common: FeedbackRecord = {
  id: 'DEMO-001', mode: 'SOCRATIC', question: 'What does the change vector tell us about shark and tuna populations?',
  answer: 'A positive value means growth and a negative value means decline.',
  suggestedAnswer: 'Inspect the two components separately. Which population is increasing?',
  knowledgeUsage: 'Teaching Sequence', context: 'Student: What do the axes represent?\nAI Tutor: Shark and tuna population sizes.', reportedBy: 'Expert Demo', type: 'Expert',
  courseId: 'demo-modelling', course: 'Modelling Life', lesson: 'Lesson 1 · State and change',
  feedback: 'Guide the learner to inspect each component.', submittedAt: '2026-11-02T06:32:00Z', status: 'New', resolvedAt: null,
}

const examples: readonly FeedbackRecord[] = [
  common,
  { ...common, id: 'DEMO-002', type: 'Student', mode: 'LECTURE', reportedBy: 'Student Demo 1842',
    question: 'Can you give me an example from this lesson?', answer: 'A state space represents the possible states of a system.',
    suggestedAnswer: null, knowledgeUsage: null, context: null, lesson: 'Lesson 1 · State space',
    feedback: 'This was too general. I wanted an example from the course material.', submittedAt: '2026-11-02T05:08:00Z' },
  { ...common, id: 'DEMO-003', status: 'Triaged', courseId: 'demo-history', course: 'Germany History',
    lesson: 'Lesson 3 · January 1933', question: 'Why did events change in January 1933?',
    answer: 'The political situation changed.', suggestedAnswer: 'Ask the learner to identify evidence first.',
    feedback: 'The Tutor gives away the answer too quickly.', submittedAt: '2026-11-01T09:41:00Z' },
  { ...common, id: 'DEMO-004', type: 'Student', status: 'Applied', courseId: 'demo-art', course: 'The Art of Seeing',
    reportedBy: 'Student Demo 0927', lesson: 'Lesson 1 · Looking closely', question: 'What can we see in this image?',
    answer: 'The image represents an idea.', suggestedAnswer: null, knowledgeUsage: null,
    feedback: 'Describe the visible evidence before interpreting.', submittedAt: '2026-11-01T03:24:00Z', resolvedAt: '2026-11-03T08:00:00Z' },
  { ...common, id: 'DEMO-005', status: 'Dismissed', mode: 'LECTURE', question: 'Is a trajectory the same as a vector field?',
    answer: 'A vector field gives a direction at each point; a trajectory is a path from an initial condition.',
    suggestedAnswer: null, knowledgeUsage: null, feedback: 'The distinction is clear. Thank you.',
    submittedAt: '2026-10-31T08:12:00Z', resolvedAt: '2026-11-02T07:20:00Z' },
  { ...common, id: 'DEMO-006', status: 'Triaged', lesson: null, question: 'How do I check the units?',
    answer: 'Check that both sides have compatible units.', suggestedAnswer: 'Compare the units of state divided by time.',
    knowledgeUsage: 'QA', feedback: 'Add a worked example of the units.', submittedAt: '2026-10-30T08:00:00Z' },
]

export const feedbackSource = {
  list: (): FeedbackRecord[] => examples.map((record) => ({ ...record })),
}

export const feedbackApi = {
  list: (filters: FeedbackFilters, page: number, signal: AbortSignal) => http.get<{
    items: FeedbackRecord[]; total: number; courses: { id: string; title: string }[]
  }>('/ai/feedback', { params: { ...filters, page }, signal }).then(({ data }) => data),
  detail: (id: string, signal: AbortSignal) => http.get<FeedbackRecord>(`/ai/feedback/${encodeURIComponent(id)}`, { signal }).then(({ data }) => data),
  save: (id: string, data: object) => http.patch<FeedbackRecord>(`/ai/feedback/${encodeURIComponent(id)}`, data).then((response) => response.data),
}

export function feedbackModes(record: FeedbackRecord) {
  if (record.scenario === 'assessment') return ['ASSESSMENT']
  if (record.scope !== 'selection') return [record.mode]
  const modes = record.modes?.length ? record.modes : record.turns?.map((turn) => turn.mode)
  return modes?.length ? [...new Set(modes)] : [record.mode]
}

export function filterFeedback(records: readonly FeedbackRecord[], filters: FeedbackFilters, now = Date.now()): FeedbackRecord[] {
  const search = filters.search.trim().toLocaleLowerCase()
  const cutoff = now - filters.days * 24 * 60 * 60 * 1000
  return records.filter((record) => {
    if (filters.courseId && record.courseId !== filters.courseId) return false
    if (filters.type && record.type !== filters.type) return false
    if (filters.mode && !feedbackModes(record).includes(filters.mode)) return false
    if (filters.status && record.status !== filters.status) return false
    if (filters.days) {
      const time = Date.parse(record.submittedAt)
      if (!Number.isFinite(time) || time < cutoff || time > now) return false
    }
    return !search || [record.id, record.question, record.answer, record.suggestedAnswer,
      record.feedback, record.reportedBy, record.course, record.lesson].some((text) => text?.toLocaleLowerCase().includes(search))
  }).sort((a, b) => Date.parse(b.submittedAt) - Date.parse(a.submittedAt) || a.id.localeCompare(b.id))
}
import { http } from './client'
import type { TriageState } from './feedbackTriage'
