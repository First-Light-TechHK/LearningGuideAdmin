import {
  parseApplicationFeedback,
  type ApplicationFeedback,
  type ApplicationAssessmentRequest,
} from '../contracts/application-assessment';
import type { planFor } from '../ks/contract/application-plan';
import {
  alignReport,
  bareResult,
  exposesSolution,
} from './tutor/application-evidence';

type Plan = ReturnType<typeof planFor>;
type Targets = Plan['dimensions'];
export type AcceptedRow = NonNullable<
  ApplicationFeedback['dimensions']
>[number] & { key: string };
const states = ['correct', 'incorrect', 'partial', 'unknown'];
const judgement = { type: 'string', enum: states };
const text = { type: 'string' };
function object<T extends Record<string, unknown>>(properties: T) {
  return {
    type: 'object',
    additionalProperties: false,
    required: Object.keys(properties),
    properties,
  };
}
export function batchSchema(targets: Targets) {
  const item = object({
    result: judgement,
    process: judgement,
    evidence: text,
    reason: text,
  });
  return object({
    dimensions: object(Object.fromEntries(targets.map((d) => [d.key, item]))),
    diagnosis: text,
    reviewReason: text,
  });
}
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const clean = (value: unknown) =>
  typeof value === 'string' && value.length <= 2000 ? value.trim() : '';

export function collectBatch(
  input: ApplicationAssessmentRequest,
  plan: Plan,
  reference: string,
  previous: unknown[],
  targets: Targets,
  reply: unknown,
) {
  const data = record(reply);
  const source = data.dimensions;
  const rows: Record<string, unknown>[] = Array.isArray(source)
    ? source.map(record)
    : Object.entries(record(source)).map(([key, item]) => ({
        ...record(item),
        key,
      }));
  const errors: string[] = [],
    repairs: string[] = [],
    accepted: AcceptedRow[] = [];
  const zh = input.locale === 'zh-CN';
  const missing = zh
    ? '原答未展示可核对的依据。'
    : 'No supporting work was shown.';
  const bare = input.discipline === 'Science' && bareResult(input.answer);
  for (const [index, dimension] of plan.dimensions.entries()) {
    const { key, name } = dimension;
    const existing = previous.map(record).filter((row) => row.key === key);
    if (!existing.length && !targets.some((d) => d.key === key)) continue;
    const candidates = existing.length
      ? existing
      : rows.filter((row) => row.key === key);
    if (!candidates.length) {
      errors.push(key + '.missing');
      continue;
    }
    const signatures = new Set(
      candidates.map((r) =>
        ['result', 'process', 'reason', 'evidence']
          .map((k) => clean(r[k]))
          .join('\u0000'),
      ),
    );
    if (signatures.size > 1) {
      errors.push(key + '.conflict');
      continue;
    }
    if (candidates.length > 1) repairs.push(key + '.duplicate');
    const row: Record<string, unknown> = candidates[0];
    let result = clean(row.result),
      process = clean(row.process),
      evidence = clean(row.evidence),
      reason = clean(row.reason);
    if (!states.includes(result) || !states.includes(process)) {
      errors.push(key + '.state');
      continue;
    }
    if (bare) {
      if (process !== 'unknown') repairs.push(key + '.unobserved');
      process = 'unknown';
      if (plan.source === 'general' && index !== plan.dimensions.length - 1)
        result = 'unknown';
    }
    if (!evidence || !reason) {
      if (result !== 'unknown' || process !== 'unknown') {
        errors.push(key + (!evidence ? '.evidence' : '.reason'));
        continue;
      }
      evidence ||= missing;
      reason ||= missing;
      repairs.push(key + '.unshown');
    }
    if (
      !existing.length &&
      (reason === input.answer.trim() ||
        exposesSolution(reason, input.question, reference))
    ) {
      if (result !== 'unknown' || process !== 'unknown') {
        errors.push(key + '.unsafeReason');
        continue;
      }
      reason = missing;
    }
    accepted.push({ key, name, result, process, evidence, reason });
  }
  const reviewReason = clean(data.reviewReason);
  const review =
    reviewReason && !exposesSolution(reviewReason, input.question, reference)
      ? reviewReason
      : reviewReason
        ? zh
          ? '本题需要进一步核实。'
          : 'This assessment needs further review.'
        : null;
  const partial = {
    accepted,
    errors,
    repairs,
    reviewReason: review,
    feedback: undefined as ApplicationFeedback | undefined,
  };
  if (accepted.length !== plan.dimensions.length || errors.length)
    return partial;
  const mastered = accepted.every(
    (r) => r.process === 'correct' && r.result === 'correct',
  );
  const progress = accepted.some((r) =>
    [r.process, r.result].some((s) => s === 'partial' || s === 'correct'),
  );
  const diagnosis = clean(data.diagnosis);
  const gap = accepted.find(
    (r) => r.process !== 'correct' || r.result !== 'correct',
  );
  const fallback =
    gap?.reason ??
    (zh
      ? '你已展示必要的推理与检验。'
      : 'Your reasoning includes the necessary checks.');
  if (!diagnosis || previous.length) repairs.push('diagnosis.summary');
  const feedback: ApplicationFeedback = {
    schemaVersion: 'application_feedback.v4',
    // alignReport rewrites learner-facing reasons. Keep the accepted evidence stable across repairs.
    dimensions: accepted.map((row) => ({ ...row })),
    diagnosis: previous.length ? fallback : diagnosis || fallback,
    overallBand: review
      ? 'needs_review'
      : mastered
        ? 'strong'
        : progress
          ? 'developing'
          : 'needs_review',
    needsReview: !!review,
    reviewReason: review,
    areasToImprove: [],
    whatYouDidWell: [],
  };
  if (!alignReport(feedback, input, plan, reference))
    throw new Error('INVALID_DIMENSIONS');
  return { ...partial, feedback: parseApplicationFeedback(feedback) };
}
