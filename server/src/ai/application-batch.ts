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

import { excerpt, readAnalysis } from './tutor/student-response-analysis';
import {
  answerSegments,
  answerScope,
  auditSpans,
  resolveProof,
  validProof,
  type Proof,
} from './tutor/application-answer-evidence';

type Plan = ReturnType<typeof planFor>;
type Targets = Plan['dimensions'];
export type AcceptedRow = NonNullable<
  ApplicationFeedback['dimensions']
>[number] & { key: string; proof?: Proof };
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
export function batchSchema(targets: Targets, compact = false) {
  const item = object({
    result: judgement,
    process: judgement,
    reason: text,
  });
  return object({
    dimensions: object(Object.fromEntries(targets.map((d) => [d.key, item]))),
    ...(!compact && { diagnosis: text }),
    reviewReason: text,
  });
}
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const clean = (value: unknown) =>
  typeof value === 'string' && value.length <= 2000 ? value.trim() : '';

export function repairInstruction(issues: string[] = []) {
  const actions: Record<string, string> = {
    invalid_evidence_id:
      'Use only supplied studentSegments IDs. Select the exact relevant excerpt when a segment contains multiple claims.',
    reasoning_required:
      'For reasoning cite a nonempty verbatim reasoning span. For a result without work use conclusion_only.',
    claim_required: 'Cite the submitted conclusion as claim.',
    conclusion_with_reasoning:
      'With a demonstrated explanation select the appropriate reasoning form, not conclusion_only.',
    evidence_overlap_conflict:
      'Do not mark the same span both correct and incorrect.',
    missing_required_evidence:
      'Supply an exact passage for each assessed result and process or use unknown for unshown work.',
    missing_required_goal:
      'Supply valid required and optional keys without dropping any explicit criterion.',
    teaching_incomplete:
      'Provide the whole-answer condition, demonstrated steps, outstanding requirements and optional keys.',
    unsafeReason:
      'Omit all values, quotes and solution clues. Describe only the observed gap.',
    missing: 'Supply the missing requested key.',
    reason: 'Describe the observed limitation without revealing an answer.',
    evidence:
      'Quote exact student spans in the audit or leave unobserved work unknown.',
    state: 'Use the allowed result and process labels independently.',
    conflict:
      'Resolve the contradiction using only the student submission and give one judgement per target.',
    analysis:
      'Return a consistent analysis of the original response, with verbatim evidence.',
    length: 'Shorten all fields and quote only the shortest supporting spans.',
    audit_missing:
      'Include one audit row for each requested key, including unshown work.',
    audit_duplicate: 'Include each requested key exactly once in audit.',
    result_quote_not_found:
      'Copy only an exact result span from studentAnswer or use unknown and an empty span.',
    process_quote_not_found:
      'Copy only an exact reasoning span from studentAnswer or use unknown and an empty span.',
    quote_too_long: 'Use a short verbatim excerpt under 400 characters.',
    invalid_dependency:
      'Cite an earlier dimension for a propagated error or leave propagatedFrom empty.',
    evidence_conflict:
      'Align the judgement with the verified student spans and explicit errors.',
  };
  return [
    ...new Set(
      issues.map(
        (issue) =>
          actions[issue.split('.').at(-1)!] ??
          'Return a complete JSON object using only the required fields.',
      ),
    ),
  ].join(' ');
}

function publicEvidence(row: AcceptedRow, zh: boolean) {
  const result = row.result !== 'unknown',
    method = row.process !== 'unknown';
  if (result && method)
    return zh
      ? '原答展示了结论及其依据。'
      : 'The submission shows both the result and the reasoning.';
  if (result)
    return zh
      ? '原答给出了结论，尚未展示可核对的推理。'
      : 'The submission states a result without a verifiable method.';
  if (method)
    return zh
      ? '原答展示了推理，这一项的结论尚未核实。'
      : 'The submission shows reasoning without a verified conclusion.';
  return zh
    ? '原答中没有足够信息核实这一项。'
    : 'The submission contains insufficient evidence for this criterion.';
}

function safeReason(
  result: string,
  process: string,
  zh: boolean,
  calculation: boolean,
) {
  if (result === 'incorrect' && process === 'unknown')
    return zh
      ? calculation
        ? '你给出的结果不符合题目要求。没有展示计算过程，暂时无法判断原因。'
        : '你的结论不符合题目要求，推理过程尚未展示。'
      : 'The result does not meet the task requirements. The reasoning was not shown.';
  if (process === 'incorrect')
    return zh
      ? '请检查推理步骤与题目条件是否一致。'
      : 'Check the reasoning against the conditions of the task.';
  if (result === 'incorrect')
    return zh
      ? '给出的结果未满足题目要求。'
      : 'The result does not meet the task requirements.';
  if (result === 'partial' || process === 'partial')
    return zh
      ? '这部分已有进展，还需补全依据。'
      : 'Some progress is evident. More support is needed.';
  if (result === 'correct')
    return process === 'correct'
      ? zh
        ? '结论与推理均符合要求。'
        : 'The conclusion and reasoning meet this requirement.'
      : zh
        ? '结果正确，过程尚未展示。'
        : 'The result is correct. The method was not shown.';
  if (process === 'correct')
    return zh
      ? '所展示的推理符合要求。'
      : 'The reasoning shown meets the requirement.';
  return zh ? '原答未展示可核对的依据。' : 'No supporting work was shown.';
}

export function collectBatch(
  input: ApplicationAssessmentRequest,
  plan: Plan,
  reference: string,
  previous: unknown[],
  targets: Targets,
  reply: unknown,
) {
  const data = record(reply);
  const segments = answerSegments(input.answer),
    scope = answerScope(input);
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
  const analysis = readAnalysis(data.analysis, input.answer);
  const semantic = data.analysis !== undefined || data.audit !== undefined;
  const audit = Array.isArray(data.audit) ? data.audit.map(record) : [];
  const bare =
    !semantic && input.discipline === 'Science' && bareResult(input.answer);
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
    if (existing.length && (!clean(row.reason) || !clean(row.evidence))) {
      errors.push(key + '.evidence');
      continue;
    }
    let result = clean(row.result),
      process = clean(row.process),
      evidence = clean(row.evidence),
      reason = clean(row.reason);
    if (!states.includes(result) || !states.includes(process)) {
      errors.push(key + '.state');
      continue;
    }
    if (bare && !existing.length) {
      if (process !== 'unknown') repairs.push(key + '.unobserved');
      process = 'unknown';
      if (plan.source === 'general' && index !== plan.dimensions.length - 1)
        result = 'unknown';
    }
    let proof: Proof | undefined;
    if (existing.length && row.proof !== undefined) {
      const p = row.proof;
      if (
        !validProof(p, scope, segments) ||
        (result === 'unknown') !== !p.result.length ||
        (process === 'unknown') !== !p.process.length ||
        (p.result.length + p.process.length > 0 &&
          resolveProof([...p.result, ...p.process], segments)[0] !== evidence)
      ) {
        errors.push(key + '.invalid_evidence_scope');
        continue;
      }
      proof = p;
    }
    let fallback = false;
    if (!existing.length && semantic) {
      if (!analysis) {
        errors.push(key + '.analysis');
        continue;
      }
      const checks = audit.filter((item) => item.key === key);
      if (checks.length !== 1) {
        errors.push(
          key + (checks.length ? '.audit_duplicate' : '.audit_missing'),
        );
        continue;
      }
      const check = checks[0];
      const spans = auditSpans(check, segments, scope);
      if (spans?.issue) {
        errors.push(key + '.' + spans.issue);
        continue;
      }
      if (spans?.duplicate) repairs.push(key + '.duplicate_id');
      proof = spans?.proof;
      const resultQuote =
        spans?.quotes.result ?? excerpt(check.resultEvidence, input.answer);
      const methodQuote =
        spans?.quotes.process ?? excerpt(check.processEvidence, input.answer);
      if (
        (check.resultEvidence && !resultQuote) ||
        (check.processEvidence && !methodQuote)
      ) {
        const badResult = check.resultEvidence && !resultQuote;
        const bad = badResult ? check.resultEvidence : check.processEvidence;
        errors.push(
          key +
            (typeof bad === 'string' && bad.trim().length > 400
              ? '.quote_too_long'
              : badResult
                ? '.result_quote_not_found'
                : '.process_quote_not_found'),
        );
        continue;
      }
      if (
        check.propagatedFrom &&
        !plan.dimensions
          .slice(0, index)
          .some((d) => d.key === check.propagatedFrom)
      ) {
        errors.push(key + '.invalid_dependency');
        continue;
      }
      const unseen =
        analysis.answerForm === 'no_attempt' ||
        analysis.answerForm === 'unclear';
      if (
        proof &&
        !unseen &&
        analysis.answerForm === 'conclusion_only' &&
        methodQuote &&
        process !== 'unknown' &&
        resolveProof(proof.process, segments).some(
          (q) => !analysis.claim.includes(q) && !q.includes(analysis.claim),
        )
      ) {
        errors.push(key + '.conclusion_with_reasoning');
        continue;
      }
      if (
        proof &&
        !unseen &&
        ((result !== 'unknown' && !resultQuote) ||
          (process !== 'unknown' && !methodQuote && !check.propagatedFrom))
      ) {
        errors.push(key + '.missing_required_evidence');
        continue;
      }
      if (
        proof &&
        unseen &&
        (result !== 'unknown' || process !== 'unknown') &&
        (resultQuote || methodQuote)
      ) {
        errors.push(key + '.evidence_conflict');
        continue;
      }
      if (unseen || !resultQuote) result = 'unknown';
      if (
        unseen ||
        (!analysis.reasoning &&
          (!proof || analysis.answerForm === 'conclusion_only')) ||
        !methodQuote ||
        (check.propagatedFrom && process === 'incorrect')
      )
        process = 'unknown';
      if (proof) {
        if (result === 'unknown') proof.result = [];
        if (process === 'unknown') proof.process = [];
        const conflict = (state: string, refs: string[]) =>
          resolveProof(refs, segments).some(
            (q) =>
              (state === 'correct' &&
                !!analysis.incorrectPart &&
                q.includes(analysis.incorrectPart)) ||
              (state === 'incorrect' &&
                !!analysis.correctPart &&
                q.includes(analysis.correctPart)),
          );
        if (
          conflict(result, proof.result) ||
          conflict(process, proof.process)
        ) {
          errors.push(key + '.evidence_conflict');
          continue;
        }
      }
      if (result !== row.result || process !== row.process) {
        if (result !== row.result) repairs.push(key + '.unsupported_result');
        if (process !== row.process) repairs.push(key + '.unsupported_process');
        repairs.push(key + '.unobserved');
        fallback = true;
      }
      if (
        (result === 'correct' && resultQuote === analysis.incorrectPart) ||
        (result === 'incorrect' && resultQuote === analysis.correctPart) ||
        (process === 'correct' && methodQuote === analysis.incorrectPart) ||
        (process === 'incorrect' && methodQuote === analysis.correctPart)
      ) {
        errors.push(key + '.evidence_conflict');
        continue;
      }
      if (
        check.disclosure === 'student_quote' ||
        check.disclosure === 'direct' ||
        check.disclosure === 'indirect'
      )
        repairs.push(key + '.' + check.disclosure);
      if (
        check.disclosure !== 'safe' ||
        unseen ||
        analysis.answerForm === 'conclusion_only'
      )
        fallback = true;
      evidence = proof
        ? resolveProof([...proof.result, ...proof.process], segments)[0] ||
          missing
        : resultQuote || methodQuote || missing;
    }
    if (!evidence && (result !== 'unknown' || process !== 'unknown')) {
      errors.push(key + '.evidence');
      continue;
    }
    if (
      !existing.length &&
      (fallback ||
        !reason ||
        reason === input.answer.trim() ||
        (input.answer.trim().length > 4 &&
          reason.includes(input.answer.trim())) ||
        exposesSolution(reason, input.question, reference))
    ) {
      if (
        !semantic &&
        (result !== 'unknown' || process !== 'unknown') &&
        !excerpt(evidence, input.answer)
      ) {
        errors.push(key + '.evidence');
        continue;
      }
      reason = safeReason(
        result,
        process,
        zh,
        analysis?.claimedCalculation ?? false,
      );
      repairs.push(key + '.safeFeedback');
    }
    accepted.push({
      key,
      name,
      result,
      process,
      evidence: evidence || missing,
      ...(proof && { proof }),
      reason,
    });
  }
  const safeSummary =
    !semantic ||
    (data.summaryDisclosure === 'safe' &&
      analysis &&
      !['conclusion_only', 'no_attempt', 'unclear'].includes(
        analysis.answerForm,
      ));
  const reviewReason = clean(data.reviewReason);
  const review =
    safeSummary &&
    reviewReason &&
    !exposesSolution(reviewReason, input.question, reference)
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
  const diagnosis = safeSummary ? clean(data.diagnosis) : '';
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
    dimensions: accepted.map((row) => ({
      key: row.key,
      name: row.name,
      process: row.process,
      result: row.result,
      evidence: row.evidence,
      reason: row.reason,
      ...(semantic && { evidence: publicEvidence(row, zh) }),
    })),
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
  if (!alignReport(feedback, input, plan, reference, analysis?.answerForm))
    throw new Error('INVALID_DIMENSIONS');
  return { ...partial, feedback: parseApplicationFeedback(feedback) };
}
