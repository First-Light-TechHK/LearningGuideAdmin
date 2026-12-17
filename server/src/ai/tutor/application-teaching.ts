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

type Plan = ReturnType<typeof planFor>;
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
export const teachingRules = [
  'The private teaching object covers the original submission as a whole, including prior accepted keys. Use only supplied dimension keys. No extra public dimensions.',
  'answerCondition: no_attempt for no substantive attempt, incorrect for no valid progress, partially_correct for meaningful progress or a correct result without sound justification, correct only for a complete justified answer.',
  'optionalKeys lists only unshown abilities bypassed by a valid equivalent solution. Never waive an explicitly required step. Record demonstrated steps with key, goal and exact short quote from studentAnswer.',
  'List only necessary gaps in teaching order, earliest blocker first. Use error for an explicit mistake with an exact quote, missing for unshown work, uncertain for a neutral probe, propagated for consequences. Give a short cause and use an empty quote if absent.',
  'Use only the supplied teachingGoals for goal. Supply a linked cardId only when analysis.incorrectPart explicitly asserts the specific mistaken reasoning contradicted by its correction. A matching example alone never suffices. Leave empty for any uncertainty. Never assign a card from a bare result. No cards for no_attempt. Never include these private details in public text.',
].join('\n');

type Step = { key: string; goal: string; quote: string };
type Gap = Step & { kind: string; cause: string; cardId: string };
export type Teaching = {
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
    const quote = short(row.quote);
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
  return {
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
