import type { AiChatLogEntry } from './ai-chat-logger';

type Obj = Record<string, unknown>;
type Stage = { stage: string; elapsedMs: number; attempt?: number };
export type FeedbackTrace = {
  version: 1;
  run: Obj;
  progress: Stage[];
  partial?: boolean;
};

// This projection is used both before sending a run to Portal and at intake.
// Never copy user IDs, questions, previous answers, prompts, raw errors or signed tutor state.
type Fields = {
  [key: string]: 'text' | 'number' | 'boolean' | 'ids' | Fields | [Fields];
};
const usage: Fields = {
  inputTokens: 'number',
  outputTokens: 'number',
  reasoningTokens: 'number',
};
const source: Fields = {
  pageId: 'text',
  pageTitle: 'text',
  heading: 'text',
  sourceLevel: 'text',
  contentHash: 'text',
};
const runFields: Fields = {
  requestId: 'text',
  courseId: 'text',
  releaseId: 'text',
  ts: 'text',
  mode: 'text',
  status: 'text',
  provider: 'text',
  model: 'text',
  promptHash: 'text',
  historyCount: 'number',
  latencyMs: 'number',
  questionChars: 'number',
  answerChars: 'number',
  finishReason: 'text',
  usage,
  modelCalls: [
    {
      purpose: 'text',
      model: 'text',
      latencyMs: 'number',
      finishReason: 'text',
      usage,
    },
  ],
  attempts: [
    {
      attempt: 'number',
      latencyMs: 'number',
      answerChars: 'number',
      maxOutputTokens: 'number',
      finishReason: 'text',
      usage,
    },
  ],
  retrieval: { languages: 'ids', fallback: 'boolean', failure: 'text' },
  evidence: {
    route: 'text',
    context: 'text',
    sources: [source],
    linkedSource: source,
    questionMatch: 'text',
  },
  teaching: {
    topic: 'text',
    turnCategory: 'text',
    selectedCardIds: 'ids',
    sourceIds: 'ids',
    outcome: 'text',
    qaId: 'text',
    qaCoverage: 'text',
    qaSearch: {
      source: 'text',
      status: 'text',
      candidates: 'ids',
      accepted: 'text',
    },
    definitionRouting: {
      intent: 'text',
      conceptOrigin: 'text',
      mainCardIds: 'ids',
      courseLookup: 'text',
    },
  },
  followUpRouting: { kind: 'text', anchorQaId: 'text', result: 'text' },
  socratic: {
    action: 'text',
    cardId: 'text',
    questionId: 'text',
    depth: 'text',
    decision: 'text',
    step: 'text',
    outcome: 'text',
    nextCardId: 'text',
    nextQuestionId: 'text',
    nextDepth: 'text',
    practiceSource: 'text',
    practicePage: 'text',
    nextPracticeSource: 'text',
    nextPracticePage: 'text',
    originCardId: 'text',
    practiceEnd: 'text',
    failure: 'text',
    recovery: 'text',
    retryFailure: 'text',
    retryError: 'text',
  },
  socraticDecision: {
    modelCallCount: 'number',
    decisionDurationMs: 'number',
    decisionFirstContentMs: 'number',
    decisionOutcome: 'text',
    decisionFailureStage: 'text',
    fallbackReason: 'text',
  },
};
const isObject = (v: unknown): v is Obj =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const isCount = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isText = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= 512 && !v.includes('\0');
const maxBytes = 16 * 1024;

function project(run: Obj, stages: unknown[], partial = false): FeedbackTrace {
  function pick(data: Obj, fields: Fields): Obj {
    const out: Obj = {};
    for (const [key, kind] of Object.entries(fields)) {
      const value = data[key];
      if (value == null) continue;
      if (kind === 'ids' || Array.isArray(kind)) {
        if (Array.isArray(value)) {
          const list: unknown[] = [];
          for (const item of value.slice(0, 32) as unknown[]) {
            if (kind === 'ids') {
              if (isText(item)) list.push(item);
            } else if (isObject(item)) list.push(pick(item, kind[0]));
          }
          if (list.length !== value.length) partial = true;
          out[key] = list;
          continue;
        }
      } else if (typeof kind === 'object' && isObject(value)) {
        out[key] = pick(value, kind);
        continue;
      } else if (
        (kind === 'text' && isText(value)) ||
        (kind === 'number' && isCount(value)) ||
        (kind === 'boolean' && typeof value === 'boolean')
      ) {
        out[key] = value;
        continue;
      }
      partial = true;
    }
    return out;
  }

  const progress: Stage[] = [];
  for (const row of stages.slice(0, 64)) {
    if (!isObject(row) || !isText(row.stage) || !isCount(row.elapsedMs))
      continue;
    progress.push({
      stage: row.stage,
      elapsedMs: row.elapsedMs,
      ...(isCount(row.attempt) && { attempt: row.attempt }),
    });
  }
  const trace: FeedbackTrace = {
    version: 1,
    run: pick(run, runFields),
    progress,
  };
  if (partial || progress.length !== stages.length) trace.partial = true;
  // Bound the stored snapshot independently of the learner's answer quota.
  for (const key of [
    'evidence',
    'teaching',
    'attempts',
    'modelCalls',
    'progress',
    'socratic',
  ]) {
    if (Buffer.byteLength(JSON.stringify(trace)) <= maxBytes) return trace;
    trace.partial = true;
    if (key === 'progress') trace.progress = [];
    else delete trace.run[key];
  }
  if (Buffer.byteLength(JSON.stringify(trace)) > maxBytes) {
    trace.run = pick(run, {
      requestId: 'text',
      releaseId: 'text',
      mode: 'text',
      status: 'text',
      latencyMs: 'number',
    });
  }
  return trace;
}

export function buildFeedbackTrace(
  entry: AiChatLogEntry,
  progress: Stage[],
): FeedbackTrace {
  return project(
    {
      ...entry,
      ts: entry.ts ?? new Date().toISOString(),
      questionChars: entry.question.length,
      answerChars: entry.answer.length,
    },
    progress,
  );
}

export function readFeedbackTrace(
  value: unknown,
  requestId: string,
  mode: string,
  releaseId: string,
) {
  if (
    !isObject(value) ||
    value.version !== 1 ||
    !isObject(value.run) ||
    !Array.isArray(value.progress) ||
    !requestId ||
    value.run.requestId !== requestId ||
    value.run.mode !== mode ||
    (value.run.releaseId ?? '') !== releaseId
  )
    return;
  return project(value.run, value.progress, value.partial === true);
}
