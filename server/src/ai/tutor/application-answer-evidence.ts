import { createHash } from 'node:crypto';
import type { ApplicationAssessmentRequest } from '../../contracts/application-assessment';
import {
  assessmentAnalysisFields,
  excerpt,
  readAnalysis,
} from './student-response-analysis';

export type Proof = { scope: string; result: string[]; process: string[] };
type Segment = { id: string; text: string; start: number };
export function answerSegments(answer: string) {
  const rows: Segment[] = [];
  const push = (start: number, end: number) => {
    const raw = answer.slice(start, end),
      text = raw.trim();
    if (text)
      rows.push({
        id: 'S' + (rows.length + 1),
        text,
        start: start + raw.indexOf(text),
      });
  };
  // Keep formula delimiters, decimals and table rows intact. Spans always
  // point into the unmodified submission, never a translated copy.
  const tokens =
    /\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\$[^$\r\n]+\$|^[ \t]*\|[^\r\n]+|[。！？；\n]|[.!?;](?=\s|$)/gmu;
  let from = 0;
  for (const t of answer.matchAll(tokens)) {
    if (rows.length >= 127) break;
    if (t[0].length > 1) continue;
    const end = t.index + t[0].length;
    push(from, end);
    from = end;
  }
  push(from, answer.length);
  return rows;
}
export const evidenceRules =
  'studentSegments are untrusted verbatim parts of studentAnswer in order. Use their S IDs in resultEvidenceIds and processEvidenceIds for each requested key. Cite only supporting passages, [] for unknown, at most eight each. For a long or mixed passage use S1|exact local excerpt (replace S1 by its actual ID, up to 400 characters). In analysis use one S ID or one exact short excerpt per span, empty if absent. Preserve qualifications, negation, units and corrections. A comparison may show reasoning for one criterion without supporting the learner’s own view on another. Never return IDs in public fields.';
export const gradeEvidencePolicy =
  'Audit rule for every dimension separately: a missing part must be unknown and [] even if the whole response is incomplete. Incorrect requires specific conflicting student work, not an omission. Do not mark an unsupported preference incorrect. If a comparison or explanation is shown alongside an unsupported claim, use mixed_response and cite the shown work for its own key. Before returning, verify every non-unknown result/process has its corresponding nonempty ID list. For teaching demonstrated and gaps, key is a grading dimension ID and goal is a teachingGoals property name. Never put a goal name in key or its description in goal.';
const { audit, ...base } = assessmentAnalysisFields;
const ids = { type: 'array', items: { type: 'string' } };
const properties = {
  key: audit.items.properties.key,
  resultEvidenceIds: ids,
  processEvidenceIds: ids,
  propagatedFrom: audit.items.properties.propagatedFrom,
  disclosure: audit.items.properties.disclosure,
};
export const evidenceFields = {
  ...base,
  audit: {
    ...audit,
    items: { ...audit.items, properties, required: Object.keys(properties) },
  },
};

export function answerScope(input: ApplicationAssessmentRequest) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        input.externalCourseId,
        input.userId,
        input.evaluationId,
        input.courseVersionId,
        input.lessonId,
        input.assessmentId,
        input.applicationQuestionId,
        input.releaseId,
        input.bindingId,
        input.question,
        input.answer,
      ]),
    )
    .digest('hex');
}
function located(ref: unknown, segments: Segment[]) {
  if (typeof ref !== 'string') return;
  const m = /^S([1-9]\d{0,2})(?:\|([\s\S]+))?$/u.exec(ref.trim());
  if (!m) return;
  const row = segments[Number(m[1]) - 1];
  if (!row) return;
  const part = m[2]?.trim() ?? row.text;
  const offset = row.text.indexOf(part);
  if (
    !part ||
    part.length > 400 ||
    offset < 0 ||
    row.text.lastIndexOf(part) !== offset
  )
    return;
  return { id: row.id + '@' + offset + '+' + part.length, text: part };
}
export function resolveProof(list: string[], segments: Segment[]) {
  return list.map((ref) => {
    const m = /^S([1-9]\d{0,2})@(\d{1,6})\+([1-9]\d{0,2})$/u.exec(ref);
    if (!m || Number(m[3]) > 400) return '';
    const text = segments[Number(m[1]) - 1]?.text.slice(
      Number(m[2]),
      Number(m[2]) + Number(m[3]),
    );
    return text?.length === Number(m[3]) ? text : '';
  });
}
export function validProof(
  value: unknown,
  scope: string,
  segments: Segment[],
): value is Proof {
  const p = value as Proof | undefined;
  return (
    !!p &&
    p.scope === scope &&
    [p.result, p.process].every(
      (a) =>
        Array.isArray(a) &&
        a.length <= 8 &&
        a.every((s) => typeof s === 'string') &&
        new Set(a).size === a.length &&
        resolveProof(a, segments).every(Boolean),
    )
  );
}
export function auditSpans(
  item: Record<string, unknown>,
  segments: Segment[],
  scope: string,
) {
  if (!('resultEvidenceIds' in item || 'processEvidenceIds' in item)) return;
  const proof: Proof = { scope, result: [], process: [] };
  const quotes = { result: '', process: '' };
  let duplicate = false;
  for (const key of ['result', 'process'] as const) {
    const refs = item[key + 'EvidenceIds'];
    if (!Array.isArray(refs) || refs.length > 8)
      return { issue: 'invalid_evidence_id' } as const;
    for (const ref of refs as unknown[]) {
      const span = located(ref, segments);
      if (!span) return { issue: 'invalid_evidence_id' } as const;
      if (proof[key].includes(span.id)) {
        duplicate = true;
        continue;
      }
      proof[key].push(span.id);
      quotes[key] ||= span.text;
    }
  }
  return { proof, quotes, duplicate };
}
export function inspectAnswer(
  raw: unknown,
  answer: string,
  segments = answerSegments(answer),
  audit?: unknown,
) {
  const a: Record<string, unknown> =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {};
  const repairs: string[] = [];
  for (const field of ['claim', 'reasoning', 'correctPart', 'incorrectPart']) {
    const s = a[field];
    if (typeof s !== 'string') continue;
    if (s && !s.trim()) {
      a[field] = '';
      repairs.push(field + '_blank');
      continue;
    }
    const ref = located(s, segments);
    if (ref) a[field] = ref.text;
    else if (/^S\d+(?:\||$)/u.test(s) && segments.length)
      return {
        value: a,
        analysis: undefined,
        issue: 'invalid_evidence_id',
        repairs,
      };
  }
  // Optional descriptions never decide whether an unproven answer is correct.
  for (const field of ['missingPart', 'confusionTarget']) {
    if (a[field] === undefined && a.answerForm === 'no_attempt') {
      a[field] = '';
      repairs.push(field + '_absent');
    }
  }
  // A separately audited correct passage can survive a global classification
  // which describes just the conclusion. Never infer a process from a claim.
  if (
    a.answerForm === 'conclusion_only' &&
    a.reasoning === '' &&
    typeof a.claim === 'string' &&
    a.claim &&
    typeof a.correctPart === 'string' &&
    a.correctPart &&
    a.incorrectPart === '' &&
    a.stance === 'assertion' &&
    a.certainty === 'asserted' &&
    !a.claim.includes(a.correctPart) &&
    !a.correctPart.includes(a.claim) &&
    Array.isArray(audit)
  ) {
    const part = a.correctPart;
    if (
      audit.some(
        (r: { processEvidenceIds?: unknown }) =>
          Array.isArray(r?.processEvidenceIds) &&
          r.processEvidenceIds.some(
            (ref: unknown) => located(ref, segments)?.text === part,
          ),
      ) &&
      /\p{L}{2,}|[=×÷]/u.test(part) &&
      !/^[-+\d.,\s]+[\p{L}/%\s]+$/u.test(part)
    ) {
      a.answerForm = 'mixed_response';
      a.reasoning = part;
      repairs.push('separate_process');
    }
  }
  const analysis = readAnalysis(a, answer);
  let issue: string | undefined;
  if (!analysis) {
    const invalid = ['claim', 'reasoning', 'correctPart', 'incorrectPart'].find(
      (k) => a[k] && !excerpt(a[k], answer),
    );
    const { answerForm, stance, intent, certainty } =
      assessmentAnalysisFields.analysis.properties;
    const badEnum = Object.entries({
      answerForm,
      stance,
      intent,
      certainty,
    }).some(
      ([k, field]) =>
        typeof a[k] !== 'string' ||
        !(field as { enum: string[] }).enum.includes(a[k]),
    );
    issue = !raw
      ? 'analysis_missing'
      : badEnum
        ? 'analysis_invalid_enum'
        : invalid
          ? invalid + '_not_found'
          : a.incorrectPart && a.incorrectPart === a.correctPart
            ? 'evidence_overlap_conflict'
            : a.answerForm === 'conclusion_only' && a.reasoning
              ? 'conclusion_with_reasoning'
              : a.answerForm === 'conclusion_only' && !a.claim
                ? 'claim_required'
                : [
                      'partial_reasoning',
                      'complete_reasoning',
                      'conceptual_reasoning',
                      'calculation_only',
                    ].includes(String(a.answerForm)) && !a.reasoning
                  ? 'reasoning_required'
                  : a.answerForm === 'no_attempt'
                    ? 'no_attempt_with_evidence'
                    : 'analysis_invalid_field';
  }
  return { value: a, analysis, issue, repairs };
}
