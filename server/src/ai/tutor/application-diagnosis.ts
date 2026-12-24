import type { ApplicationFeedback } from '../../contracts/application-assessment';
import { excerpt, type ResponseAnalysis } from './student-response-analysis';

import { learningGoals, type Link } from './application-learning-goals';
const text = { type: 'string' };
const results = ['correct', 'partial', 'incorrect', 'unknown', 'open'] as const;
const methods = [
  'valid',
  'partial',
  'incorrect',
  'unshown',
  'unknown',
] as const;
const fields = {
  result: { ...text, enum: results },
  key: text,
  quote: text,
  method: { ...text, enum: methods },
  methodQuote: text,
  checks: {
    type: 'array',
    items: {
      type: 'object',
      additionalProperties: false,
      required: ['key', 'anchor'],
      properties: { key: text, anchor: text },
    },
  },
};
export const diagnosisSchema = {
  type: 'object',
  additionalProperties: false,
  required: Object.keys(fields),
  properties: fields,
};
export const diagnosisRules = [
  'diagnosis is private tutoring context and must not affect grades. Judge the final result separately from the method.',
  'Use open for a defensible interpretation without a unique answer. Correct requires ALL requested conclusions to be right and unambiguous. For several parts never extrapolate from one. Use partial for some correct parts, unknown for conflicts or missing evidence.',
  'For a definite result supply the corresponding dimension key and its exact student resultEvidence as quote. Include previously accepted results from prior in this choice, even on repair. Only audit new targets. For open interpretations supply the verbatim assertion as quote. Never assume the last row. Otherwise use empty key and quote.',
  'For methodQuote use the exact student reasoning describing their approach. Accept valid equivalents unless the question explicitly mandates a method. A mention alone is not a demonstration.',
  'checks: list up to eight outstanding essential requirements in prerequisite order. Each has one dimension key and a short verbatim anchor from the question, referenceAnswer or authored criterion. Exclude demonstrated or optional work and downstream consequences. No invented requirements or fixed solution order.',
].join(' ');

export interface Diagnosis {
  result: (typeof results)[number];
  key: string;
  quote: string;
  method: (typeof methods)[number];
  methodQuote: string;
  checks: { key: string; anchor: string }[];
  links?: Link[];
}

export type DiagnosisSources = {
  reference: string;
  criteria?: string;
  audit?: unknown;
};

export function readDiagnosis(
  raw: unknown,
  answer: string,
  question: string,
  feedback: ApplicationFeedback,
  optional: string[],
  sources: DiagnosisSources | undefined,
  restore: boolean,
  analysis?: ResponseAnalysis,
): Diagnosis | undefined {
  if (
    !raw ||
    typeof raw !== 'object' ||
    !sources?.reference.trim() ||
    feedback.needsReview
  )
    return;
  const d = raw as Partial<Diagnosis> & { requiredKeys?: unknown };
  const rows = feedback.dimensions ?? [];
  const row = rows.find((r) => r.key && r.key === d.key);
  const quote = excerpt(d.quote, answer);
  const audit: unknown[] = Array.isArray(sources.audit) ? sources.audit : [];
  const proofs = audit.filter(
    (v): v is { key: string; resultEvidence: string } =>
      !!v && typeof v === 'object' && 'key' in v && v.key === d.key,
  );
  const verified =
    restore ||
    (analysis &&
      analysis.certainty === 'asserted' &&
      analysis.claim &&
      (analysis.claim.includes(quote) || quote.includes(analysis.claim)) &&
      ['assertion', 'correction'].includes(analysis.stance) &&
      proofs.length === 1 &&
      excerpt(proofs[0].resultEvidence, answer) === quote &&
      !(
        d.result === 'correct' &&
        analysis.incorrectPart &&
        (quote.includes(analysis.incorrectPart) ||
          analysis.incorrectPart.includes(quote))
      ));
  const disputed = rows.some(
    (r) =>
      r.key !== d.key && (r.result === 'incorrect' || r.result === 'partial'),
  );
  const result =
    d.result === 'open'
      ? 'open'
      : d.result === 'correct' && disputed
        ? 'unknown'
        : d.result &&
            results.includes(d.result) &&
            quote &&
            verified &&
            row &&
            !optional.includes(d.key!) &&
            (row.result === d.result ||
              (d.result === 'partial' && row.result === 'correct'))
          ? d.result
          : 'unknown';
  const methodQuote = excerpt(d.methodQuote, answer);
  const method =
    d.method &&
    methods.includes(d.method) &&
    methodQuote &&
    (restore ||
      (analysis?.reasoning.includes(methodQuote) &&
        (d.method !== 'valid' ||
          (analysis.correctPart &&
            methodQuote.includes(analysis.correctPart)))))
      ? d.method
      : 'unshown';
  const checks: Diagnosis['checks'] = [];
  const lines = sources.criteria
    ?.split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const candidates = Array.isArray(d.checks)
    ? d.checks.slice(0, restore ? 100 : 8)
    : [];
  // A short ordered key list still covers mandatory work when a repair
  // omits free-text anchors. Never turn every unknown ability into a goal.
  if (!restore && Array.isArray(d.requiredKeys)) {
    for (const key of d.requiredKeys.slice(0, 100).reverse()) {
      const index = rows.findIndex((row) => row.key === key);
      if (index < 0) continue;
      const anchor = lines?.[index]?.slice(0, 180) ?? rows[index].name;
      candidates.unshift({ key: rows[index].key!, anchor });
    }
  }
  for (const item of candidates) {
    const anchor = item?.anchor;
    const dimension = rows.find((r) => r.key === item?.key);
    if (
      !dimension ||
      !item?.key ||
      optional.includes(item.key) ||
      (dimension.process === 'correct' && dimension.result === 'correct') ||
      typeof anchor !== 'string' ||
      anchor.trim().length < 3 ||
      anchor.length > 180 ||
      checks.some((c) => c.key === item.key) ||
      ![question, sources.reference, sources.criteria, dimension.name].some(
        (source) => source?.includes(anchor),
      )
    )
      continue;
    checks.push({ key: item.key, anchor });
  }
  return {
    result,
    key: row?.key ?? '',
    quote,
    method,
    methodQuote: method === 'unshown' ? '' : methodQuote,
    ...learningGoals(checks, d.links, [question, sources.criteria ?? '']),
  };
}
