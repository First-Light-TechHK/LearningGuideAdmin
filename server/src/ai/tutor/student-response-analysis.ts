export const learnerIntents = [
  'answer',
  'submit_answer',
  'partial_answer',
  'explain_reasoning',
  'uncertain_guess',
  'confusion',
  'unknown',
  'request_condition',
  'request_explanation',
  'request_hint',
  'request_answer',
  'request_example',
  'hypothesis',
  'self_correction',
  'challenge',
  'clarify_question',
  'system_feedback',
  'new_topic',
  'control',
];
export const forms = [
  'no_attempt',
  'conclusion_only',
  'partial_reasoning',
  'complete_reasoning',
  'calculation_only',
  'conceptual_reasoning',
  'mixed_response',
  'unclear',
];
const stances = [
  'assertion',
  'quotation',
  'denial',
  'hypothesis',
  'correction',
  'question',
  'none',
];
const disclosure = {
  type: 'string',
  enum: ['safe', 'student_quote', 'direct', 'indirect', 'uncertain'],
};
const text = { type: 'string' };
function object(properties: Record<string, object>) {
  return {
    type: 'object',
    additionalProperties: false,
    required: Object.keys(properties),
    properties,
  };
}
export const responseSchema = object({
  intent: { type: 'string', enum: learnerIntents },
  answerForm: { type: 'string', enum: forms },
  stance: { type: 'string', enum: stances },
  certainty: { type: 'string', enum: ['tentative', 'asserted', 'unclear'] },
  claim: text,
  claimedCalculation: { type: 'boolean' },
  reasoning: text,
  correctPart: text,
  incorrectPart: text,
  missingPart: text,
  confusionTarget: text,
});
export const assessmentAnalysisFields = {
  analysis: responseSchema,
  audit: {
    type: 'array',
    items: object({
      key: text,
      resultEvidence: text,
      processEvidence: text,
      propagatedFrom: text,
      disclosure,
    }),
  },
  summaryDisclosure: disclosure,
};
export const analysisRules = [
  'Include a private analysis object in this same response. Interpret the learner in context across languages and paraphrases, never by keywords, length or resemblance to an example. Do not guess unexpressed motives.',
  'analysis.intent: ' +
    learnerIntents.join('|') +
    '. answerForm: ' +
    forms.join('|') +
    '. stance: ' +
    stances.join('|') +
    '. certainty: tentative|asserted|unclear.',
  'claim, reasoning, correctPart and incorrectPart must be short verbatim spans of the current learner text only, empty when absent. claimedCalculation is a boolean. Claiming to have calculated is not showing a method. Natural language can demonstrate valid reasoning. Use conclusion_only for results without work. Use short missingPart and confusionTarget strings for the gap and any request.',
  'Separate intent from correctness. For mixed replies recognise supported claims even alongside confusion. Pure requests are insufficient. Never grade a technical complaint. Do not disclose analysis.',
].join(' ');
export const assessmentAnalysisRules =
  analysisRules +
  ' Analyse the full original studentAnswer, independent of earlier tutor help. Return one private audit item per requested dimension. resultEvidence and processEvidence must quote verbatim spans that show this specific result and this method respectively. Use empty strings and unknown for unobserved abilities. Never attribute an unsupported reasoning error to a wrong answer. Quote the earliest independent mistake, mark dependent consequences with propagatedFrom (earlier key or empty) and assess downstream work on its own merits. Classify disclosure for each reason and summaryDisclosure for all other public prose as safe, student_quote, direct, indirect or uncertain. Consider whether the answer can be recovered from a hint, reversal, elimination, comparison or transformation of the submission even without numbers. Never supply a solution in public fields.';
// Shared only by Tutor card classification. Explicit rules can assert a
// relationship in one clause without a separate sentence giving a reason.
export const inferenceRules =
  'For NEW inferences only (not a separately authorised pendingInference continuation), a match requires ALL of relation explicit, stance assertion, certainty asserted, and nonempty verbatim analysis.claim, analysis.reasoning, analysis.incorrectPart and evidence. Quote the full mistaken link in evidence including incorrectPart. When the learner states a general rule connecting a condition with an outcome, use conceptual_reasoning, quote the condition or asserted link as reasoning, and the claimed consequence as claim. No separate “because” sentence is needed. Never supply an unstated premise. For a bare outcome use conclusion_only with empty reasoning and no match. If any requirement is missing choose none. ' +
  'Include a relation field. Classify relation as explicit only when a verbatim assertion from this learner establishes the specific mistaken inference contradicted by a listed correction. A matching example is only a candidate. A result alone, an unsupported cause, negation, a hypothetical, quoted speech or a withdrawn assertion cannot confirm a card. Use related for topic overlap, suspected for a plausible but unproved cause, none otherwise.';

export function excerpt(value: unknown, message: string) {
  if (typeof value !== 'string') return '';
  const quote = value.trim();
  return quote && quote.length <= 400 && message.includes(quote) ? quote : '';
}
export type AnalysisIssue =
  | 'missing_analysis'
  | 'invalid_analysis_type'
  | 'missing_field'
  | 'invalid_field_type'
  | 'invalid_intent'
  | 'invalid_answer_form'
  | 'invalid_stance'
  | 'invalid_certainty'
  | 'claim_mismatch'
  | 'reasoning_mismatch'
  | 'correct_part_mismatch'
  | 'incorrect_part_mismatch'
  | 'same_parts'
  | 'conclusion_without_claim'
  | 'conclusion_with_reasoning'
  | 'no_attempt_with_answer'
  | 'missing_reasoning';

export function readAnalysis(
  raw: unknown,
  message: string,
  onIssue?: (reason: AnalysisIssue) => void,
) {
  const reject = (reason: AnalysisIssue) => {
    onIssue?.(reason);
    return undefined;
  };
  if (raw === undefined) return reject('missing_analysis');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return reject('invalid_analysis_type');
  const a = raw as Record<string, unknown>;
  if (responseSchema.required.some((field) => a[field] === undefined))
    return reject('missing_field');
  const { intent, answerForm, stance } = a;
  if (
    typeof intent !== 'string' ||
    typeof answerForm !== 'string' ||
    typeof stance !== 'string'
  )
    return reject('invalid_field_type');
  if (!learnerIntents.includes(intent)) return reject('invalid_intent');
  if (!forms.includes(answerForm)) return reject('invalid_answer_form');
  if (!stances.includes(stance)) return reject('invalid_stance');
  if (typeof a.claimedCalculation !== 'boolean')
    return reject('invalid_field_type');
  if (!['tentative', 'asserted', 'unclear'].includes(String(a.certainty)))
    return reject(
      typeof a.certainty === 'string'
        ? 'invalid_certainty'
        : 'invalid_field_type',
    );
  if (
    [
      'claim',
      'reasoning',
      'correctPart',
      'incorrectPart',
      'missingPart',
      'confusionTarget',
    ].some((field) => typeof a[field] !== 'string')
  )
    return reject('invalid_field_type');
  const claim = excerpt(a.claim, message),
    reasoning = excerpt(a.reasoning, message);
  const correctPart = excerpt(a.correctPart, message),
    incorrectPart = excerpt(a.incorrectPart, message);
  if (a.claim && !claim) return reject('claim_mismatch');
  if (a.reasoning && !reasoning) return reject('reasoning_mismatch');
  if (a.correctPart && !correctPart) return reject('correct_part_mismatch');
  if (a.incorrectPart && !incorrectPart)
    return reject('incorrect_part_mismatch');
  if (correctPart && incorrectPart === correctPart) return reject('same_parts');
  if (answerForm === 'conclusion_only') {
    if (!claim) return reject('conclusion_without_claim');
    if (reasoning) return reject('conclusion_with_reasoning');
  }
  if (
    answerForm === 'no_attempt' &&
    (claim || reasoning || correctPart || incorrectPart)
  )
    return reject('no_attempt_with_answer');
  if (
    [
      'partial_reasoning',
      'complete_reasoning',
      'conceptual_reasoning',
      'calculation_only',
    ].includes(answerForm) &&
    !reasoning
  )
    return reject('missing_reasoning');
  return {
    intent,
    answerForm,
    stance,
    claim,
    reasoning,
    correctPart,
    incorrectPart,
    claimedCalculation: a.claimedCalculation === true,
    certainty: a.certainty,
    missingPart:
      typeof a.missingPart === 'string' ? a.missingPart.slice(0, 240) : '',
    confusionTarget:
      typeof a.confusionTarget === 'string'
        ? a.confusionTarget.slice(0, 240)
        : '',
  };
}
export type ResponseAnalysis = NonNullable<ReturnType<typeof readAnalysis>>;
export function semanticIntent(analysis: ResponseAnalysis) {
  if (
    analysis.intent === 'system_feedback' ||
    analysis.intent === 'control' ||
    analysis.intent === 'new_topic'
  )
    return analysis.intent;
  if (analysis.stance === 'hypothesis') return 'hypothesis';
  if (analysis.stance === 'correction') return 'self_correction';
  if (
    analysis.correctPart &&
    (analysis.incorrectPart || analysis.confusionTarget || analysis.missingPart)
  )
    return 'partial_answer';
  return analysis.intent;
}

export function supportsInference(
  message: string,
  evidence: unknown,
  relation: unknown,
  analysis?: ResponseAnalysis,
) {
  const quote = excerpt(evidence, message);
  if (!quote || relation !== 'explicit') return false;
  if (!analysis || !analysis.claim) return false;
  return (
    analysis.stance === 'assertion' &&
    analysis.certainty === 'asserted' &&
    !!analysis.reasoning &&
    !['conclusion_only', 'no_attempt', 'unclear'].includes(
      analysis.answerForm,
    ) &&
    ![
      'uncertain_guess',
      'system_feedback',
      'self_correction',
      'hypothesis',
    ].includes(analysis.intent) &&
    !!analysis.incorrectPart &&
    quote.includes(analysis.incorrectPart)
  );
}
