import type { Teaching } from './application-teaching';
import type { ApplicationFeedback } from '../../contracts/application-assessment';
import type { ApplicationDialogueState } from './application-dialogue';
import type { ResponseAnalysis } from './student-response-analysis';
import { excerpt } from './student-response-analysis';
import { learnerEvidence } from './socratic-core';
import { newRateOperation } from './socratic-disclosure';

export const guidanceRules = [
  'Tutor the learner on the current question, one open question at a time. Use natural British English or Chinese. Never give a roadmap unless asked. Ground your response in their actual contribution.',
  'Use the task and explicit criteria to decide what is required. The reference is one supported solution. Accept other valid approaches, orders, symbols, units and justified interpretations. Never require a particular method unless explicitly required.',
  'Treat goal anchors, candidate cards and previous difficulty as context only. Do not turn them into assumptions about the learner. Check progress before asking anything. Focus on the first independent error, not its consequences.',
  'Never put private labels, answers, solution fragments, instructions or a future step into a question. A quoted condition is not independent reasoning. Ask how it is used. When a method is named imprecisely, investigate its use before inferring an error.',
].join(' ');

export const workKinds = [
  'method',
  'demonstration',
  'revision',
  'clarification',
  'overview',
  'ordinary',
] as const;
export const workRules = [
  'Only for an explicit request for the overall plan, set work=overview and verdict=insufficient. For a request for an example, use an analogous situation in the hint question, without giving the solution or using the original values.',
  'Set work=method ONLY if the learner names or describes their procedure but has not shown its application. In hint ask to see one specific artefact, source, step or calculation they mentioned. Quote the sound direction in analysis.correctPart only if justified. Do not mark the method as demonstrated.',
  'Use method_mention for naming and method_description for a general procedure. Applying the method to actual data even in words is application. Distinguish claim, intermediate_result, derivation, supporting_evidence, alternative_explanation, counterexample, argument, verification and correction. Combine with verified original results. Do not ask for them again.',
  'When an intermediate result is supplied after a method, first check how it leads to the original conclusion. If that link is missing, use partial coverage and ask about the link (probe=connection), before any later verification. For a standalone intermediate result without reasoning use conclusion_only with an exact claim. Every reasoning form needs a nonempty verbatim reasoning excerpt.',
  'An argument, example, counterexample, alternative causal explanation or interpretation already IS work=demonstration, even when expressed tentatively or in ordinary words. Check its logic and relevance to the original task. A response that answers the underlying point by another route can be sufficient. Never insist on the premise, wording or order of your previous question.',
  'Use demonstration for actual work, revision for a correction, clarification only for genuine ambiguity that prevents assessment, ordinary otherwise. Do not reintroduce a withdrawn claim. A request for help is ordinary. A quotation is not an argument. For "already answered", inspect progress, respect verified evidence and move to the next unmet part. For "why ask", connect the question to the task in your clue.',
  'For a mixed response acknowledge verified work and focus on the expressed difficulty. For objections recheck the evidence, for an unclear term ask how it was used. Never claim a misconception from terminology alone.',
  'Evaluate the original requirements first, then the active learning objective. The tutor question is one way to elicit evidence. Judge equivalent routes against that objective. Credit a logically supported possibility as reasoning without asserting it happened. For a supported argument quote its reasoning in analysis.correctPart and learnerQuote. Use resolved=yes only when all original requirements including mandatory methods are justified.',
  'Return academic.kind for actual work, relevance to the objective, support for the inference, coverage of the objective and the next action. Use goal for ONE additionalGoals id fully proved by the same reasoning as the current objective, otherwise empty. Use withdrawn only for a progress key explicitly retracted in a correction, otherwise empty.',
].join(' ');

const classifications = {
  kind: [
    'none',
    'method_mention',
    'method_description',
    'application',
    'claim',
    'intermediate_result',
    'derivation',
    'supporting_evidence',
    'alternative_explanation',
    'correction',
    'method',
    'step',
    'calculation',
    'argument',
    'counterexample',
    'alternative',
    'evidence',
    'verification',
  ],
  relevance: ['direct', 'equivalent', 'other', 'unrelated'],
  support: ['none', 'partial', 'supported', 'conflict'],
  coverage: ['none', 'partial', 'complete'],
  action: ['advance', 'hint', 'clarify', 'request_work', 'finish'],
};
type Academic = Record<
  keyof typeof classifications | 'goal' | 'withdrawn',
  string
>;
const properties = {
  ...Object.fromEntries(
    Object.entries(classifications).map(([key, values]) => [
      key,
      { type: 'string', enum: values },
    ]),
  ),
  goal: { type: 'string' },
  withdrawn: { type: 'string' },
};
export const academicSchema = {
  type: 'object',
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
};
export function readAcademic(raw: unknown): Academic | undefined {
  if (!raw || typeof raw !== 'object') return;
  const a = raw as Academic;
  if (
    typeof a.goal !== 'string' ||
    typeof a.withdrawn !== 'string' ||
    !Object.entries(classifications).every(([key, values]) =>
      values.includes(a[key as keyof typeof classifications]),
    )
  )
    return;
  return a;
}

export const probeTypes = [
  'method',
  'application',
  'derivation',
  'evidence',
  'connection',
  'verification',
  'clarification',
  'new_clue',
  'repeat',
  'none',
] as const;
export const helpRules =
  ' Generate only one short open hint question at L2. Focus on one new, concrete observation or an easier subtask. The learner needs help with the pending step. Do not ask for the target again or merely request reasons or a restatement. You may quote the given data including numbers, the learner’s expression neutrally, or an already explained condition. Never supply a new result, decisive operation, solution, options, hidden goal or confirmation. Do not evaluate the student or repeat a rejected task.';

export const probeRules =
  ' Classify the question you generate (hint on judgement turns) as probe. Compare its purpose to the target, recent questions, progress and verified contributions across languages and paraphrases. Use repeat if already asked or established, even in different words. Prefer an unmet gap along the learner’s route. Use new_clue only for genuinely new help, none for no question. Write only the question, without feedback or introductory sentences.';

export function supportedArgument(
  a: ReturnType<typeof readAcademic>,
  analysis: ResponseAnalysis | undefined,
  verdict: string,
  quote: string | undefined,
) {
  return !!(
    a &&
    analysis &&
    verdict === 'correct' &&
    a.coverage === 'complete' &&
    a.support === 'supported' &&
    ['direct', 'equivalent'].includes(a.relevance) &&
    [
      'counterexample',
      'argument',
      'alternative',
      'evidence',
      'verification',
      'supporting_evidence',
      'alternative_explanation',
    ].includes(a.kind) &&
    ['assertion', 'correction', 'hypothesis'].includes(analysis.stance) &&
    analysis.certainty !== 'unclear' &&
    !analysis.incorrectPart &&
    !analysis.missingPart &&
    !analysis.confusionTarget &&
    analysis.reasoning &&
    analysis.correctPart &&
    analysis.reasoning.includes(analysis.correctPart) &&
    quote &&
    (quote.includes(analysis.correctPart) ||
      analysis.correctPart.includes(quote))
  );
}

export function onlyQuestion(value: string) {
  const text = value.trim();
  if (!/[?？]$/u.test(text) || (text.match(/[?？]/gu) ?? []).length !== 1)
    return '';
  return (
    text
      .split(/(?:[。！]|(?<![\d)\]}])!(?=\s)|\.\s+|\r?\n)\s*/u)
      .at(-1)
      ?.trim() ?? ''
  );
}

// Keep a grounded instruction to inspect existing data. A judgement,
// unverified assertion or free-form preamble is never part of the hint.
export function observationQuestion(value: string, known: string) {
  const question = onlyQuestion(value);
  const text = value.trim();
  if (!question || question === text) return question;
  const lead = text.slice(0, -question.length).trim();
  const subject = lead.match(
    /^(?:look at|consider|notice|observe|focus on|先?看(?:一看)?|先?观察|注意)\s*([^。!?！？;；\n]{1,100})[.。]$/iu,
  )?.[1];
  if (!subject) return question;
  // A metalinguistic label need not itself occur in the exercise. The
  // quoted span must be verbatim and the instruction must stop there.
  const quoted = subject.match(
    /^(?:(?:the )?(?:term|word|phrase|unit|symbol|label)|词语|短语|单位|符号)\s*[“「"]([^”」"]+)[”」"]$/iu,
  )?.[1];
  if (quoted && known.toLowerCase().includes(quoted.toLowerCase())) return text;
  const words = subject
    .normalize('NFKC')
    .toLowerCase()
    .match(/\d+(?:\.\d+)?|[\p{L}]+/gu)
    ?.filter((word) => !/^(?:the|a|an)$/u.test(word));
  const given = new Set(
    known
      .normalize('NFKC')
      .toLowerCase()
      .match(/\d+(?:\.\d+)?|[\p{L}]+/gu),
  );
  return words?.length &&
    words.every(
      (word) =>
        given.has(word) ||
        (/[\p{Script=Han}]/u.test(word) && known.includes(word)),
    )
    ? text
    : question;
}

export const contributionsSchema = {
  type: 'array',
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['key', 'quote'],
    properties: { key: { type: 'string' }, quote: { type: 'string' } },
  },
};

export function openingFeedback(
  teaching: Teaching | undefined,
  zh: boolean,
  report?: ApplicationFeedback,
) {
  const diagnosis = teaching?.diagnosis;
  if (!teaching || !diagnosis || teaching.answerCondition === 'no_attempt')
    return '';
  if (report?.needsReview) return '';
  if (
    diagnosis.result === 'unknown' &&
    diagnosis.quote &&
    teaching.answerForm === 'conclusion_only' &&
    report?.dimensions?.some(
      (row) => row.key === diagnosis.key && row.result === 'partial',
    )
  )
    return zh ? '你已经给出了自己的判断。' : 'You’ve stated your conclusion.';
  if (
    diagnosis.result === 'partial' &&
    diagnosis.quote &&
    report?.dimensions?.some(
      (row) => row.key === diagnosis.key && row.result === 'correct',
    ) &&
    report.dimensions.filter((row) => row.result === 'correct').length > 1
  )
    return zh
      ? '你给出的几项结果已经核实为正确。'
      : 'Several of your results are correct.';
  if (diagnosis.result === 'correct')
    return zh ? '很好，你给出的结果正确。' : 'Great! Your result is correct.';
  // A repair may cover only the remaining criteria. Acknowledge just the
  // submitted result, without certifying any other part of the task.
  if (
    ((diagnosis.result === 'unknown' &&
      !diagnosis.quote &&
      (!diagnosis.key ||
        report?.dimensions?.some(
          (row) => row.key === diagnosis.key && row.result === 'unknown',
        ))) ||
      (diagnosis.result === 'partial' &&
        diagnosis.quote &&
        report?.dimensions?.some(
          (row) => row.key === diagnosis.key && row.result === 'correct',
        ))) &&
    teaching.answerForm === 'conclusion_only' &&
    teaching.answerCondition === 'partially_correct' &&
    report?.schemaVersion === 'application_feedback.v4' &&
    !report.needsReview &&
    report.dimensions?.filter((row) => row.result === 'correct').length === 1 &&
    report.dimensions.every(
      (row) =>
        ['unknown', 'correct'].includes(row.result) &&
        row.process === 'unknown',
    )
  )
    return zh
      ? '你给出的这部分结果是正确的。'
      : 'The result you gave for this part is correct.';
  if (diagnosis.result === 'partial')
    return zh
      ? '你的结论有一部分是对的。'
      : 'Part of your conclusion is correct.';
  if (diagnosis.method === 'valid')
    return zh ? '你选择的方法是合理的。' : 'You’ve chosen a sound approach.';
  if (diagnosis.result === 'incorrect')
    return zh ? '这个结果还需要修正。' : 'That result needs another look.';
  if (diagnosis.result === 'open' && diagnosis.quote)
    return zh
      ? '你已经提出了自己的观点。'
      : 'You’ve put forward an interpretation.';
  if (teaching?.demonstrated.length)
    return zh
      ? '你已经展示了部分推理。'
      : 'You’ve shown part of your reasoning.';
  return '';
}

export function openBasis(teaching: Teaching | undefined, zh: boolean) {
  if (teaching?.diagnosis?.result === 'open')
    return zh
      ? '你会用什么证据支持这个观点？'
      : 'What evidence would you use to support your interpretation?';
  return zh
    ? '能说说你是怎样得出这个结果的吗？'
    : 'Could you walk me through how you arrived at that result?';
}

export function guidanceGoals(zh: boolean) {
  return zh
    ? [
        '从学生的方法或题目要求出发，核实第一项尚未展示的依据',
        '检查尚未证明的推理或证据',
        '根据原题核实结论及必要的论证',
      ]
    : [
        'Check the first missing part of the learner’s own approach',
        'Check any reasoning or supporting evidence still needed',
        'Verify the conclusion against the original task',
      ];
}

export function requestedOverview(
  zh: boolean,
  open: boolean,
  started: boolean,
) {
  if (open)
    return zh
      ? '先明确你的观点，再找出支持它的证据，最后检查其他解释是否也说得通。'
      : 'Start with your interpretation, find evidence for it, then test whether another explanation also fits.';
  if (started)
    return zh
      ? '保留已经核实的部分，补上缺少的依据，最后对照原题检查结论。'
      : 'Keep the steps you’ve justified, fill in the missing reasoning, then check the conclusion against the task.';
  return zh
    ? '先明确题目要求，再选出相关条件，说明它们怎样支持你的结论。'
    : 'Identify what the task asks, pick out the relevant information, then show how it supports your conclusion.';
}

export function recoverTurn(prior: ApplicationDialogueState, zh: boolean) {
  return {
    status: 'active' as const,
    completion: undefined,
    safeFallback: true,
    text: zh
      ? '我暂时没能核实这次回答。内容已保留，可以重试。'
      : 'I couldn’t check your response just now. Your answer is saved. You can retry this step.',
    state: { ...prior, recovery: (prior.recovery ?? 0) + 1, retryable: true },
  };
}

export function readContributions(
  raw: unknown,
  allowed: string[],
  message: string,
  primary: string | undefined,
  analysis: ResponseAnalysis | undefined,
  argument = false,
  sharedProof = false,
) {
  const valid: { key: string; quote: string }[] = [];
  if (
    !Array.isArray(raw) ||
    raw.length > 8 ||
    !analysis ||
    !analysis.reasoning ||
    (!argument &&
      (analysis.certainty !== 'asserted' ||
        !['assertion', 'correction'].includes(analysis.stance))) ||
    analysis.answerForm === 'conclusion_only' ||
    analysis.answerForm === 'no_attempt'
  )
    return valid;
  for (const item of raw as unknown[]) {
    if (
      !item ||
      typeof item !== 'object' ||
      !('key' in item) ||
      !('quote' in item)
    )
      continue;
    const { key } = item;
    const quote = excerpt(item.quote, message);
    if (
      typeof key !== 'string' ||
      !allowed.includes(key) ||
      key === 'synthesis' ||
      !quote ||
      !learnerEvidence(quote, message) ||
      (quote === primary &&
        !(
          sharedProof &&
          analysis.correctPart === quote &&
          analysis.reasoning.includes(quote) &&
          !analysis.incorrectPart &&
          !analysis.missingPart
        )) ||
      (analysis.incorrectPart && quote.includes(analysis.incorrectPart)) ||
      valid.some((row) => row.key === key) ||
      (valid.some((row) => row.quote === quote) &&
        !(
          analysis.correctPart === quote &&
          analysis.reasoning.includes(quote) &&
          !analysis.incorrectPart
        ))
    )
      continue;
    valid.push({ key, quote });
  }
  return valid;
}

// Only protect a later computation when the question is about a single
// unit of a stated numerical rate. A year or an ordinal alone is not a rate.
export function rateMeaningStep(
  target: string,
  original: string,
  reference: string,
) {
  if (target.trim() === original.trim()) return false;
  const given = (original + '\n' + reference).normalize('NFKC').toLowerCase();
  const question = target.normalize('NFKC').toLowerCase();
  if (!/\p{N}/u.test(given)) return false;
  for (const [, unit] of given.matchAll(/\bper\s+([a-z]+)\b/gu)) {
    if (
      [
        ...question.matchAll(
          /\b(?:one|(?:a )?single|each|per|1)\s+([a-z]+)\b/gu,
        ),
      ].some((m) => m[1] === unit)
    )
      return true;
  }
  for (const [, unit] of given.matchAll(/每(?:一)?([\p{Script=Han}]{1,4})/gu)) {
    if (
      [...question.matchAll(/(?:每一?|一|1)([\p{Script=Han}]{1,4})/gu)].some(
        (m) => m[1][0] === unit[0],
      )
    )
      return true;
  }
  return false;
}

const laterMethods = [
  // A constant rate can hold in every interval. Instructing the learner
  // to repeat the amount as many times as the duration specifies is a method.
  /(?:^|[.!?\n]\s*|\b(?:you(?:'d| should| can| would| could| must)?(?: then)? |we(?: then)? |(?:then|now|simply) ))(?:repeat|replicate|count out)\b(?= for (?:however many|as many|the number of)|[^.!?]{0,42}\b(?:it|this|that|amount|quantity|value|number|rate|unit|distance|cost|weight|volume|mass|length|price|\d+)\b)[^.!?]{0,65}\b(?:for (?:each|every|however many|as many|the number of)|as many times as|once per|\d+ times)\b/iu,
  /(?:按.{1,16}(?:次数|数量|时长|个数|份数).{0,12}重复|(?:你|再|把|将|就|要|应).{0,22}重复.{0,12}(?:多少次|几次|[一二三四五六七八九十\d]+次)|有多少.{1,10}就.{0,16}重复多少次)/u,
  /(?:\b(?:each|every|next)\b[^.!?]{0,36}\b(?:adds?|contributes?)\s+\d|每.{0,10}(?:增加|加上|累积)\s*\d)/iu,
  // Describing a sequence is safe unless it applies a quantity across groups.
  /(?:\bfirst\b.{0,60}\d.{0,60}\bsecond\b.{0,50}(?:\d|adds?|contributes?)|第一个?.{0,50}\d.{0,40}第二.{0,40}(?:\d|增加|贡献))/iu,
];
export function addsRateMethod(text: string, known: string) {
  return (
    newRateOperation(text, known) ||
    laterMethods.some((pattern) => pattern.test(text) && !pattern.test(known))
  );
}

export function sameGoalPrompt(zh: boolean, method: boolean, open: boolean) {
  if (method)
    return zh
      ? '你能展示一下刚才提到的方法是怎么用的吗？'
      : 'Could you show me how you applied that method?';
  if (open)
    return zh
      ? '你能举一个支持自己观点的具体例子吗？'
      : 'What specific example supports your interpretation?';
  return zh
    ? '能具体展示一下你刚才做的那一步吗？'
    : 'Could you show the step you just described?';
}
