import { createHash } from 'node:crypto';
import type {
  ApplicationAssessmentRequest,
  ApplicationFeedback,
} from '../../contracts/application-assessment';
import type { planFor } from '../../ks/contract/application-plan';
import type { SocraticMisunderstanding } from '../../ks/contract/socratic-package';
import {
  forms,
  supportsInference,
  type ResponseAnalysis,
} from './student-response-analysis';
import { bareResult } from './application-evidence';
import {
  diagnosisRules,
  diagnosisSchema,
  readDiagnosis,
  type Diagnosis,
  type DiagnosisSources,
} from './application-diagnosis';

type Plan = ReturnType<typeof planFor>;
import { linkSchema } from './application-learning-goals';
const conditions = [
  'no_attempt',
  'incorrect',
  'partially_correct',
  'correct',
] as const;
type Condition = (typeof conditions)[number];
const kinds = ['missing', 'error', 'propagated', 'uncertain'] as const;
const text = { type: 'string' };
const step = { key: text, goal: text, quote: text };
function list(properties: Record<string, unknown>) {
  return {
    type: 'array',
    items: {
      type: 'object',
      additionalProperties: false,
      required: Object.keys(properties),
      properties,
    },
  };
}
const fields = {
  diagnosis: diagnosisSchema,
  answerCondition: { type: 'string', enum: conditions },
  optionalKeys: { type: 'array', items: text },
  demonstrated: list(step),
  gaps: list({
    ...step,
    kind: { type: 'string', enum: kinds },
    cause: text,
    cardId: text,
  }),
};
export const teachingSchema = {
  type: 'object',
  additionalProperties: false,
  required: Object.keys(fields),
  properties: fields,
};
// Step grading already has an exact-span audit. Point to it by key instead
// of asking the model to reproduce the same student text in three places.
export function batchTeaching(compact: boolean) {
  const diagnosis = {
    result: diagnosisSchema.properties.result,
    key: text,
    method: diagnosisSchema.properties.method,
    requiredKeys: { type: 'array', items: text },
    links: linkSchema,
    ...(!compact && { checks: diagnosisSchema.properties.checks }),
  };
  const properties = {
    ...fields,
    diagnosis: {
      type: 'object',
      additionalProperties: false,
      required: Object.keys(diagnosis),
      properties: diagnosis,
    },
    demonstrated: list({ key: text, goal: text }),
    ...(compact && {
      gaps: list({
        key: text,
        goal: text,
        kind: { type: 'string', enum: kinds },
      }),
    }),
  };
  return {
    type: 'object',
    additionalProperties: false,
    required: Object.keys(properties),
    properties,
  };
}

export function batchTeachingRules(compact: boolean) {
  return [
    'Private teaching covers the entire original answer, including prior keys. answerCondition: correct only for fully justified work, partially_correct for meaningful progress or a correct result without justification, incorrect for no valid progress, no_attempt for no substantive answer.',
    'optionalKeys only for unshown techniques bypassed by a valid equivalent solution. Never waive explicit requirements. Use supplied keys and teachingGoals. For conclusion_only, unclear or no_attempt leave demonstrated and gaps empty. Otherwise link demonstrated steps to audited student work by key and list only essential gaps, earliest independent error first.',
    'In teaching.diagnosis assess requested conclusions separately from method. Use correct only for all conclusions correct, partial for some, open for defensible interpretations, unknown for missing evidence or conflicts. Use the key with the corresponding resultEvidence, including prior keys. A method name alone is unshown. The server derives quotes from audit and analysis.',
    'requiredKeys covers every unmet explicit requirement, including the link from method to conclusion. Exclude optional techniques, proved work and downstream consequences. links is [] unless a genuine logical prerequisite relates two unmet keys. Give before and after keys plus an exact anchor from the question or criteria. Never assume the order of the reference or add a required method.',
    compact
      ? 'Keep arrays minimal. The server assembles the summary and remaining checks.'
      : 'For checks list up to eight essential outstanding keys in prerequisite order with short exact anchors from criteria, reference or task. Exclude optional or proved work. For gaps use a short cause and exact student quote for errors only. Link cardId only for explicit incorrect reasoning contradicted by that correction, otherwise empty.',
  ].join(' ');
}

export function teachingIssue(
  raw: unknown,
  rows: NonNullable<ApplicationFeedback['dimensions']>,
) {
  const value = record(raw),
    diagnosis = record(value.diagnosis);
  const known = new Set(rows.map((row) => row.key));
  if (
    !Array.isArray(value.optionalKeys) ||
    !Array.isArray(diagnosis.requiredKeys)
  )
    return 'teaching_incomplete';
  const required = diagnosis.requiredKeys as unknown[],
    optional = value.optionalKeys as unknown[];
  if (
    [...required, ...optional].some(
      (k) => typeof k !== 'string' || !known.has(k),
    ) ||
    required.some((k) => optional.includes(k))
  )
    return 'missing_required_goal';
  if (!conditions.some((c) => c === value.answerCondition))
    return 'teaching_incomplete';
  return undefined;
}
export function hydrateTeaching(
  raw: unknown,
  analysis: ResponseAnalysis | undefined,
  rows: NonNullable<ApplicationFeedback['dimensions']>,
  compact: boolean,
  audit: { key: string; processEvidence: string[] }[] = [],
) {
  const value = record(raw);
  const diagnosis = record(value.diagnosis);
  const addressed = rows.find(
    (r) => r.key === diagnosis.key && r.result !== 'unknown',
  );
  const matching = rows.filter(
    (r) => r.result !== 'unknown' && r.evidence === analysis?.claim,
  );
  const proof = addressed ?? (matching.length === 1 ? matching[0] : undefined);
  const required = Array.isArray(diagnosis.requiredKeys)
    ? diagnosis.requiredKeys
    : [];
  return {
    ...value,
    ...(Array.isArray(value.optionalKeys) && {
      optionalKeys: value.optionalKeys.filter(
        (key: unknown) => !required.includes(key),
      ),
    }),
    ...(value.diagnosis !== undefined && {
      diagnosis: {
        quote:
          addressed?.evidence ??
          (diagnosis.result === 'unknown' ? '' : (proof?.evidence ?? '')),
        methodQuote: analysis?.reasoning ?? '',
        checks: [],
        ...diagnosis,
        ...(proof &&
          !addressed &&
          diagnosis.quote === undefined &&
          diagnosis.result !== 'unknown' && { key: proof.key }),
      },
    }),
    demonstrated: Array.isArray(value.demonstrated)
      ? value.demonstrated.map((item: unknown) => {
          const step = record(item);
          const row = rows.find((r) => r.key === step.key);
          const method = audit.find((r) => r.key === step.key)
            ?.processEvidence[0];
          return { quote: method ?? row?.evidence, ...step };
        })
      : value.demonstrated,
    gaps:
      compact && Array.isArray(value.gaps)
        ? value.gaps.map((item: unknown) => {
            const gap = record(item);
            const row = rows.find((r) => r.key === gap.key);
            return {
              quote:
                gap.kind === 'error' &&
                row?.evidence === analysis?.incorrectPart
                  ? row?.evidence
                  : '',
              ...gap,
            };
          })
        : value.gaps,
  };
}
export const teachingRules = [
  'Be concise. Use empty arrays when there are no matching items. If answerForm is conclusion_only, no_attempt or unclear, leave demonstrated and gaps empty. Do not repeat the reference or the grading rubric.',
  diagnosisRules,
  'The private teaching object covers the original submission as a whole, including prior accepted keys. Use only supplied dimension keys. No extra public dimensions.',
  'answerCondition: no_attempt for no substantive attempt, incorrect for no valid progress, partially_correct for meaningful progress or a correct result without sound justification, correct only for a complete justified answer.',
  'optionalKeys lists only unshown abilities bypassed by a valid equivalent solution. Never waive an explicitly required step. Record demonstrated steps with key, goal and exact short quote from studentAnswer.',
  'List only necessary gaps in teaching order, earliest blocker first. Use error for an explicit mistake with an exact quote, missing for unshown work, uncertain for a neutral probe, propagated for consequences. Give a short cause and use an empty quote if absent.',
  'Use only the supplied teachingGoals for goal. Supply a linked cardId only when analysis.incorrectPart explicitly asserts the specific mistaken reasoning contradicted by its correction. A matching example alone never suffices. Leave empty for any uncertainty. Never assign a card from a bare result. No cards for no_attempt. Never include these private details in public text.',
].join('\n');

type Step = { key: string; goal: string; quote: string };
type Gap = Step & { kind: string; cause: string; cardId: string };
export type Teaching = {
  diagnosis?: Diagnosis;
  version: 'teaching.v1';
  answerForm?: string;
  scope: string;
  answerCondition: Condition;
  optionalKeys: string[];
  demonstrated: Step[];
  gaps: Gap[];
};

export function teachingGoals(plan: Plan) {
  return plan.ratio
    ? {
        task: plan.goals[0],
        reasoning: plan.goals[1],
        equilibrium: 'Solve for the mixed share',
        stability: 'Verify stability',
        synthesis: 'Justify the conclusion',
        basis: 'Explain the method',
      }
    : {
        task: plan.goals[0],
        reasoning: plan.goals[1],
        synthesis: plan.goals[2],
        basis: 'Explain the method',
      };
}

// The model can otherwise put teaching goals in both fields. A goal cannot
// identify an audited grading row, even when the submission is fully correct.
function stepKeys(plan: Plan) {
  return {
    key: plan.dimensions.map((row) => row.key),
    goal: Object.keys(teachingGoals(plan)),
  };
}

export function scopedTeachingSchema(compact?: boolean, plan?: Plan) {
  const base = compact === undefined ? teachingSchema : batchTeaching(compact);
  if (!plan) return base;
  const keys = stepKeys(plan);
  const scoped = (field: ReturnType<typeof list>) =>
    list({
      ...field.items.properties,
      key: { ...text, enum: keys.key },
      goal: { ...text, enum: keys.goal },
    });
  return {
    ...base,
    properties: {
      ...base.properties,
      demonstrated: scoped(base.properties.demonstrated),
      gaps: scoped(base.properties.gaps),
    },
  };
}

export function validTeachingSteps(raw: unknown, plan: Plan) {
  const data = record(raw);
  const keys = stepKeys(plan);
  return (
    [data.demonstrated, data.gaps].every(
      (items) =>
        Array.isArray(items) &&
        items.every((item: unknown) => {
          const row = record(item);
          return (
            keys.key.includes(short(row.key)) &&
            keys.goal.includes(short(row.goal))
          );
        }),
    ) &&
    (data.answerCondition !== 'correct' ||
      (Array.isArray(data.demonstrated) && data.demonstrated.length > 0))
  );
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function short(value: unknown) {
  return typeof value === 'string' && value.length <= 320 ? value.trim() : '';
}

export function readTeaching(
  value: unknown,
  input: ApplicationAssessmentRequest,
  plan: Plan,
  feedback: ApplicationFeedback,
  releaseId: string | null,
  bindingId?: string,
  restore = false,
  cards: SocraticMisunderstanding[] = [],
  analysis?: ResponseAnalysis,
  sources?: DiagnosisSources & { perQuestion?: boolean },
): Teaching | undefined {
  if (
    input.teachingVersion !== 'teaching.v1' ||
    !bindingId ||
    feedback.schemaVersion !== 'application_feedback.v4' ||
    feedback.needsReview
  )
    return;
  const data = record(value);
  const scope = createHash('sha256')
    .update(
      JSON.stringify([
        input.evaluationId,
        input.userId,
        input.externalCourseId,
        input.contentLanguage,
        input.locale,
        input.discipline,
        releaseId,
        bindingId,
        input.question,
        input.answer,
      ]),
    )
    .digest('hex');
  if (restore && (data.version !== 'teaching.v1' || data.scope !== scope))
    return;
  const rows = feedback.dimensions ?? [];
  if (
    rows.length !== plan.dimensions.length ||
    rows.some((r, i) => r.key !== plan.dimensions[i].key)
  )
    return;
  const ids = new Set(plan.dimensions.map((d) => d.key));
  const goals = Object.keys(teachingGoals(plan));
  const answerForm =
    analysis?.answerForm ??
    (restore &&
    typeof data.answerForm === 'string' &&
    forms.includes(data.answerForm)
      ? data.answerForm
      : undefined);
  const bare = answerForm
    ? ['conclusion_only', 'unclear'].includes(answerForm)
    : input.discipline === 'Science' && bareResult(input.answer);
  const condition =
    answerForm === 'no_attempt'
      ? 'no_attempt'
      : conditions.find((c) => c === data.answerCondition);
  if (
    !condition ||
    !Array.isArray(data.gaps) ||
    !Array.isArray(data.demonstrated) ||
    !Array.isArray(data.optionalKeys)
  )
    return;
  function evidence(item: unknown) {
    const row = record(item);
    const key = short(row.key);
    const goal = short(row.goal);
    // Exact audit excerpts may be longer than the short labels above.
    const quote =
      typeof row.quote === 'string' && row.quote.length <= 400
        ? row.quote.trim()
        : '';
    if (!ids.has(key) || !goals.includes(goal)) return;
    return {
      key,
      goal,
      quote: quote && input.answer.includes(quote) ? quote : '',
    };
  }
  const demonstrated: Step[] = [];
  const gaps: Gap[] = [];
  if (!bare && condition !== 'no_attempt') {
    for (const item of data.demonstrated.slice(0, 100)) {
      const proof = evidence(item);
      if (
        proof?.quote &&
        rows.some(
          (r) =>
            r.key === proof.key &&
            [r.result, r.process].some(
              (s) => s === 'correct' || s === 'partial',
            ),
        )
      )
        demonstrated.push(proof);
    }
    for (const item of data.gaps.slice(0, 100)) {
      const proof = evidence(item);
      const row = record(item);
      if (!proof || !kinds.some((k) => k === row.kind)) continue;
      const claimed = short(row.cardId);
      const supported = analysis
        ? supportsInference(input.answer, proof.quote, 'explicit', analysis)
        : proof.quote.length >= 2 && /\p{L}|[=+×*/−-]/u.test(proof.quote);
      const kind =
        row.kind === 'error' && !supported ? 'uncertain' : short(row.kind);
      const cardId =
        plan.links.includes(claimed) &&
        (!answerForm || cards.some((c) => c.id === claimed)) &&
        (kind === 'error' || kind === 'uncertain')
          ? claimed
          : '';
      gaps.push({
        ...proof,
        kind,
        cardId,
        cause: kind === 'uncertain' ? '' : short(row.cause),
      });
    }
  }
  // Missing proof is a repairable response error, not a learner mistake.
  if (sources?.perQuestion && condition === 'correct' && !demonstrated.length)
    return;
  const optionalKeys = rows.flatMap((r) =>
    r.key &&
    r.result === 'unknown' &&
    r.process === 'unknown' &&
    (data.optionalKeys as unknown[]).includes(r.key)
      ? [r.key]
      : [],
  );
  const complete =
    !bare &&
    !gaps.length &&
    demonstrated.length > 0 &&
    rows.every(
      (r) =>
        optionalKeys.includes(r.key!) ||
        (r.process === 'correct' && r.result === 'correct'),
    );
  const progress = rows.some((r) =>
    [r.process, r.result].some((s) => s === 'correct' || s === 'partial'),
  );
  const answerCondition =
    condition === 'correct' && !complete
      ? progress
        ? 'partially_correct'
        : 'incorrect'
      : condition;
  const diagnosis = readDiagnosis(
    data.diagnosis,
    input.answer,
    input.question,
    feedback,
    optionalKeys,
    sources,
    restore,
    analysis,
  );
  return {
    ...(diagnosis && { diagnosis }),
    version: 'teaching.v1',
    ...(answerForm && { answerForm }),
    scope,
    answerCondition,
    optionalKeys,
    demonstrated,
    gaps,
  };
}

export function applyTeaching(
  feedback: ApplicationFeedback,
  teaching?: Teaching,
) {
  if (!teaching || feedback.needsReview) return;
  feedback.overallBand =
    teaching.answerCondition === 'correct'
      ? 'strong'
      : teaching.answerCondition === 'partially_correct'
        ? 'developing'
        : 'needs_review';
}
