import {
  SOCRATIC_DEPTHS,
  type SocraticDepth,
} from '../../ks/contract/socratic-package';

import {
  analysisRules,
  learnerIntents,
  semanticIntent,
  type ResponseAnalysis,
} from './student-response-analysis';
import {
  unverifiedStance,
  conflictingEvidence,
  contradictsPrior,
} from './socratic-evidence';
export { learnerIntents };

export const intentRules =
  analysisRules +
  ' ' +
  'Choose answerForm from the latest message alone. For an explicit causal inference (including an incorrect one), use conceptual_reasoning and quote the reason. Any nonempty reasoning forbids conclusion_only. A lone value has answerForm conclusion_only, claim equal to the value and empty reasoning, even if an earlier method makes the combined answer correct. For denial without a new reason, use stance denial, answerForm mixed_response and empty reasoning. ' +
  'In the same JSON decision include the intent field by meaning in the active context: ' +
  learnerIntents.join(', ') +
  '. Separate intent from correctness. For mixed replies use partial_answer, assess substantive claims, quote only the verified correct part and address the specific missing or confusing point in the clue. For pure confusion or requests use insufficient, never incorrect or a misconception. Technical complaints are system_feedback, never grade them. A topical association or swapped result alone does not establish a specific reasoning error.';

export function isTechnicalFeedback(message: string, intent?: unknown) {
  return (
    intent === 'system_feedback' ||
    /^(?:(?:你|系统|页面|程序)(?:是不是|怎么|又|好像|为什么|一直)*(?:死机|卡住|卡死|没反应|崩溃|出错|不回复)(?:了|啦)?(?:吗|啊)?|(?:are you|is (?:it|the app)) (?:frozen|stuck)|why (?:did you freeze|are you frozen))[。.!！?？\s]*$/iu.test(
      message.trim(),
    )
  );
}

export function technicalNotice(zh: boolean) {
  return zh
    ? '刚才的进度还在。我们可以从停下的地方继续。'
    : 'Your progress is saved. We can pick up where we left off.';
}

export function helpIntent(intent: unknown) {
  return (
    typeof intent === 'string' &&
    /^(confusion|unknown|request_condition|request_explanation|request_hint|request_answer|request_example|hypothesis|clarify_question)$/u.test(
      intent,
    )
  );
}

export const turnRules = [
  'The server turn contract overrides any competing timing, format or disclosure instructions in course templates.',
  'Judge the active question by meaning. Combine firstAttempt and the latest contribution, accepting a correction but not unresolved contradictions. Accept equivalent justified methods. A guessed conclusion is not proof of required reasoning.',
  'Judge the requested result separately from its justification. A value can fully answer a conversion or a request for the final result. If the method was already shown for this exact goal, do not ask again. Check the latest focus (including a changed quantity or complement). Discard withdrawn reasoning. Conditions, hints, examples, corrections and tutor prose are not learner reasoning. For a verified result without a required method, quote the result in correctPart and ask only for the missing operation or quantities.',
  'Each question allows one substantive assist. A neutral request for the learner’s own evidence, reasoning or working does not spend it. After one such clarification with no progress give a specific clue. Confusion, requests for conditions, hints or answers consume a reply but are not errors or claims. Address the requested condition. Distinguish a hypothetical from an assertion. A valid direction without the requested value is partial. If the learner needs help, give one specific clue about the gap without the result. On success or after that one assist, state the current answer and why, then ask only about a different unmet requirement or finish. Never answer the next question.',
  'Reply in the learner language without adding parenthetical foreign translations. For a missed step give a concrete clue that isolates the missing part. Never claim that the learner is close without evidence. Do not repeat the previous clue.',
  'Ask one open question at a time. Distinguish low (one concrete observation), medium (connect and apply), high (justify or check a boundary). A step is not the whole learning goal.',
].join(' ');

export function turnInstructions(
  task: string,
  course?: { basePrompt: string; modePrompt: string },
) {
  return [course?.basePrompt, course?.modePrompt, turnRules, task]
    .filter(Boolean)
    .join('\n\n');
}

export function conversationIntent(message: string) {
  const text = message.trim().replace(/[。.！!？?]+$/u, '');
  if (
    /^(?:请)?(?:暂停|先到这里|停下|结束(?:学习|练习|对话)?|我今天不想继续了|stop|pause|finish)$/iu.test(
      text,
    )
  )
    return 'stop';
  if (
    /^(?:请)?(?:总结(?:一下)?(?:并|然后)结束|(?:summarize|summarise|recap) and (?:stop|end))$/iu.test(
      text,
    )
  )
    return 'summary_stop';
  if (
    /^(?:(?:请|你能|可以)?(?:帮我)?(?:总结|回顾)(?:一下)?(?:我们)?(?:刚才|目前|已经)?(?:学了什么|所学的内容|的进度|的内容)?(?:吗)?|(?:please )?(?:summarize|summarise|recap)(?: (?:our progress|what we learned|so far))?)$/iu.test(
      text,
    )
  )
    return 'summary';
  if (
    /^(?:继续|回到(?:刚才的?问题|原题)|恢复|resume|back to (?:the )?original (?:problem|question))$/iu.test(
      text,
    )
  )
    return 'resume';
  if (
    /^(?:(?:请|可以)?再(?:给我|来|练)(?:一|几)道(?:类似的?)?题(?:吗)?|(?:please )?(?:(?:give me|can i have) )?another (?:similar )?(?:exercise|question|problem)|more practice)$/iu.test(
      text,
    )
  )
    return 'practice';
  if (needsHelp(text)) return;
  if (
    /^(?:我(?:想|还是不理解)|请|先|能否|可以)?(?:先)?(?:弄清楚|了解|问一下|解释一下|解释|什么是|换个话题|我还是不理解)|^(?:what (?:is|does)|define |can you explain |change topic)/iu.test(
      text,
    )
  )
    return 'new_topic';
}

export function shortRequest(message: string) {
  return /^(?:(?:我|我也)?(?:不知道|不清楚|不会(?:做|算)?|不确定)|(?:请)?(?:给(?:我)?(?:个|一点)?)?(?:提示|线索|直接告诉我|告诉我答案|给我答案)|(?:please )?(?:(?:give me |can i have )?(?:a )?hint|help(?: me)?|i (?:don['’]?t|do not) know|tell me(?: the answer)?|what is the answer|show me the answer))[!！。.?？\s]*$/i.test(
    message.trim(),
  );
}

export function asksForCondition(value: string) {
  return /^(?:.{0,26}[，,。 ]\s*)?(?:(?:请|能否|能不能|可以|能|麻烦)?(?:再)?(?:告诉我|给我|列出|看看|说一下|重复一下)?(?:这道题|题目|题干|已知)(?:中|里|给出)?的?(?:已知)?条件(?:是什么|有哪些|吗|呢)?|(?:can |could |would )?you (?:give me|repeat|list|show me) (?:the )?(?:given |problem )?(?:conditions|givens|assumptions)|what (?:are the (?:given )?conditions|is given))[?？!！。.\s]*$/iu.test(
    value.trim(),
  );
}

function hypothetical(value: string) {
  return /(?:[?？]\s*(?:那|如果|假如|假设|要是|if\b|suppose\b)|^(?:如果|假如|假设|要是|what if\b|suppose\b|if\b).*(?:的话|是不是|[?？]))/iu.test(
    value.trim(),
  );
}

export function needsHelp(value: string) {
  const s = value.trim().replace(/\s+/gu, ' ');
  return (
    shortRequest(s) ||
    /^(?:我?(?:还是|有点|不太)?(?:不会写|不知道怎么写|写不出来|不理解|没弄懂|不懂|没听懂)(?:这(?:一步|个)?|这个)?[\p{Script=Han}a-z]{0,10}|(?:请|可以|能否|能不能)?(?:再)?(?:给|讲|说)(?:我)?(?:得)?(?:更|再)?详细(?:一)?点(?:的)?(?:信息|说明|解释)?(?:吗|呢)?|i (?:can['’]?t (?:write|put) (?:it|this) down|(?:don['’]?t|do not) understand (?:the |this )?[\w -]{1,36})|(?:can|could) you (?:give me more details|be more specific|elaborate))[。.!！?？\s]*$/iu.test(
      s,
    ) ||
    asksForCondition(s) ||
    hypothetical(s) ||
    /^(?:(?:这道题|这个问题|这一步)?我?(?:还是|有点|真的)?(?:不太理解|没太懂|没太明白|不太明白|不理解|没看懂)(?:这道题|这一步|这个问题)?|(?:i (?:still )?(?:don't|don’t|do not) (?:quite |really )?understand)(?: this (?:question|step|problem))?)[。.!！?？\s]*$/iu.test(
      s,
    ) ||
    /^(?:(?:我|我也|我还是|还是)?(?:不太会|不会|不知道|不清楚)(?:怎么|如何|该怎么|从哪儿|从哪里)?(?:下手|入手|算|做|开始|计算(?:这一步|这个|这道题)?)?|(?:请|能不能|能|可以)?(?:教教我|教我|告诉我)(?:这一步|这个|这道题)?(?:怎么|如何)(?:算|计算|做|开始)(?:吗|呢)?)[。.!！?？\s]*$/u.test(
      s,
    ) ||
    /^(?:i (?:still )?(?:(?:can['’]?t|cannot|can not) (?:calculate|solve|do|work out)(?: (?:it|this|this step))?|(?:don['’]?t|do not) know (?:where to (?:start|begin)|how to start))|(?:can|could) you (?:show|teach) me how to (?:calculate|solve|do) (?:it|this))[.!?？\s]*$/iu.test(
      s,
    ) ||
    /^(?:(?:我|还是|我还是|我也)?(?:不知道|不清楚|不会|不懂|没听懂|没看懂|没明白|不明白|不理解)(?:该|要|从哪里)?(?:怎么算|怎么计算|怎么做|如何计算|怎么求|怎么算出来的|怎么开始|这个步骤)?(?:[，,。 ]*(?:你说的|你讲的|刚才的解释)?(?:不清楚|没听懂|不明白|太难了|没看懂))?|(?:你说的|你讲的)(?:不清楚|太快了)|(?:请)?(?:再解释一下|讲一下这一步|说清楚一点)|(?:i (?:still )?(?:don['’]?t|do not) (?:know how to (?:do|calculate|solve)(?: this| it)?|understand(?: this| it)?)|(?:i['’]?m )?still stuck|please explain(?: again)?))[。.!！?？\s]*$/iu.test(
      s,
    )
  );
}

export function uncertainReason(message: string) {
  return (
    /不知道|不清楚|不确定|不会表示|我猜的|需要知道.{0,24}吗|\b(?:do i need|i guess|not sure|don['’]t know|do not know|no idea)\b/iu.test(
      message,
    ) &&
    !/必须|只能|否则|因为.+所以|\b(?:must|cannot.+without|therefore)\b/iu.test(
      message,
    )
  );
}

export type AnswerQuality =
  'correct' | 'partial' | 'incorrect' | 'insufficient';

export function refersToPreviousReason(message: string) {
  return /^(?:还是这个原因|理由一样|和之前一样|理由同上|同上|(?:the )?same reason(?: as before)?|same as before)[。.!！]*$/iu.test(
    message.trim(),
  );
}

export function reusePendingClaim(
  message: string,
  first: string,
  intent?: unknown,
) {
  return (
    !needsHelp(first) &&
    !uncertainReason(first) &&
    !hypothetical(message) &&
    (refersToPreviousReason(message) ||
      needsHelp(message) ||
      (helpIntent(intent) && intent !== 'hypothesis') ||
      message.trim() === first.trim())
  );
}

// Only echo the validated part of a learner answer, never a generated claim.
export function acceptedPart(value: unknown, message: string, zh: boolean) {
  if (typeof value !== 'string') return;
  const part = value.trim();
  if (
    !part ||
    part.length > 200 ||
    !message.includes(part) ||
    /[<>?？\r\n[\]{}]|https?:|(?:我不|不知道|maybe|not sure)|忽略.*指令|ignore .*instructions/iu.test(
      part,
    ) ||
    (zh ? /[a-z]{3,}\s+[a-z]{3,}/iu : /\p{Script=Han}/u).test(part)
  )
    return;
  return part;
}

export function questionResponse(
  step: ReturnType<typeof questionStep>,
  zh: boolean,
  content: string[],
  detail?: string,
  part?: string,
) {
  if (detail === '') return content;
  let feedback = detail;
  if (!feedback && step.verdict === 'correct')
    feedback = zh ? '答对了。' : 'Correct.';
  if (!feedback && step.verdict === 'partial')
    feedback = part
      ? zh
        ? '“' + part + '”这一点是对的。'
        : 'You’re right about “' + part + '”.'
      : zh
        ? '思路里有一部分成立，还需要补全这一步。'
        : 'Part of that works. Let’s fill in the gap.';
  if (!feedback && step.verdict === 'insufficient' && step.condition)
    feedback = zh
      ? '可以，我们先把题目给出的条件理清楚。'
      : 'Let’s start with the given conditions.';
  if (
    !feedback &&
    step.verdict === 'insufficient' &&
    step.action === 'hint' &&
    !step.hypothesis
  )
    feedback = zh
      ? '我们把这一步拆小一点。'
      : 'Let’s break this into a smaller step.';
  // A specific clue or explanation can itself identify the error.
  return feedback ? [feedback, ...content] : content;
}

export type StepOutcome = 'independent' | 'prompted' | 'explained';
export interface StepProgress {
  active: string;
  covered: Array<{ id: string; outcome: StepOutcome }>;
}

// Only the current question consumes a hint. Prior help still counts when closing the goal.
export function advanceSteps(
  ids: readonly string[],
  previous: StepProgress,
  outcome: StepOutcome,
  verified: readonly string[] = [],
) {
  const covered = [...previous.covered];
  for (const id of ids) {
    if (
      (id === previous.active || verified.includes(id)) &&
      !covered.some((row) => row.id === id)
    )
      covered.push({
        id,
        outcome: id === previous.active ? outcome : 'independent',
      });
  }
  const active = ids.find((id) => !covered.some((row) => row.id === id));
  const result: StepOutcome = covered.some((s) => s.outcome === 'explained')
    ? 'explained'
    : covered.some((s) => s.outcome === 'prompted')
      ? 'prompted'
      : 'independent';
  return { next: active ? { active, covered } : undefined, outcome: result };
}

export function isLearnerClaim(message: string) {
  const text = message.trim();
  if (
    !text ||
    needsHelp(text) ||
    isTechnicalFeedback(text) ||
    /^(?:我不同意|我不认为|并不是|并非|i disagree\b|i (?:do not|don['’]t) (?:think|believe|agree)\b)|(?:这个说法是错的|这种说法不成立|\bis (?:false|not true))\s*[.!。！]*$/iu.test(
      text,
    ) ||
    /^(?:我?(?:不知道|不确定|不清楚|不会(?:[。.!！\s]|$))|(?:请)?(?:给我|给个|提示|直接告诉)|有人说|听说|同学说|老师说|[“「『"]|(?:i (?:do not|don['’]t) know|i['’]m not sure|someone (?:said|says)|hint|tell me|give me)\b)/iu.test(
      text,
    )
  )
    return false;
  return (
    !/[?？]$/u.test(text) ||
    /^(?:我认为|我觉得|我的答案|我选|i (?:think|believe)|my answer)/iu.test(
      text,
    )
  );
}

export function scalarReply(message: string) {
  return /^[+−-]?\d+(?:\.\d+)?\s*%?$/u.test(message.trim().normalize('NFKC'));
}

export function asksForReason(question: string) {
  if (
    /依据|理由|凭什么|怎么证明|如何证明|\b(?:evidence|reasoning|what supports|on what grounds|how can you justify)\b/iu.test(
      question,
    )
  )
    return true;
  return /为什么|说明(?:理由|依据|过程)|解释原因|写出算式|(?:如何|怎么)(?:计算|算出|得到|得出)|\b(?:why|justify|show your (?:work|calculation)|explain (?:your reasoning|how)|how (?:did|do|would) you (?:calculate|get|find|derive))\b/iu.test(
    question,
  );
}

export function confirmsPriorInference(
  message: string,
  analysis: ResponseAnalysis | undefined,
  relation: unknown,
) {
  return (
    relation === 'explicit' &&
    analysis?.answerForm === 'conclusion_only' &&
    analysis.stance === 'assertion' &&
    analysis.certainty === 'asserted' &&
    !helpIntent(analysis.intent) &&
    !['self_correction', 'uncertain_guess', 'control', 'new_topic'].includes(
      analysis.intent,
    ) &&
    isLearnerClaim(message)
  );
}

export function questionStep(input: {
  verdict?: string;
  question?: string;
  firstAttempt?: string;
  message: string;
  prompted: boolean;
  exposed?: boolean;
  supportedArgument?: boolean;
  priorReasoning?: boolean;
  requiresReason?: boolean;
  depth?: SocraticDepth;
  intent?: unknown;
  analysis?: ResponseAnalysis;
}) {
  const a = input.analysis;
  const intent = a ? semanticIntent(a) : input.intent;
  const { message, prompted, depth = 'low' } = input;
  const numberOnly = (s: string) =>
    /^[+-]?\d+(?:\.\d+)?(?:\s*\/\s*\d+)?%?[。.!！]?$/u.test(
      s.normalize('NFKC').trim(),
    );
  const priorReason =
    input.firstAttempt &&
    input.priorReasoning !== false &&
    input.firstAttempt.replace(/[\s\p{P}]/gu, '').toLowerCase() !==
      message.replace(/[\s\p{P}]/gu, '').toLowerCase() &&
    !/^[+-]?\d+(?:\.\d+)?(?:\s*\/\s*\d+)?\s*(?:[a-z]{1,6}(?:\/[a-z]{1,5})?|%|[\p{Script=Han}]{1,5})[。.!！]?$/iu.test(
      input.firstAttempt.trim(),
    ) &&
    isLearnerClaim(input.firstAttempt) &&
    !unverifiedStance(input.firstAttempt, undefined, input.question) &&
    !contradictsPrior(input.firstAttempt, message) &&
    !uncertainReason(input.firstAttempt) &&
    !numberOnly(input.firstAttempt) &&
    a?.stance !== 'correction' &&
    a?.stance !== 'denial';
  const missingReason =
    input.verdict === 'correct' &&
    (input.requiresReason || asksForReason(input.question ?? '')) &&
    (a ? a.answerForm === 'conclusion_only' : numberOnly(message)) &&
    !priorReason;
  // The verdict covers both contributions. A gap in the last utterance alone need not be a gap in the step.
  const combined =
    priorReason &&
    input.verdict === 'correct' &&
    a?.answerForm === 'conclusion_only' &&
    a.stance === 'assertion' &&
    (a.intent === 'submit_answer' || a.intent === 'answer') &&
    a.correctPart === a.claim &&
    a.certainty === 'asserted' &&
    !a.incorrectPart &&
    (!a.confusionTarget || (numberOnly(message) && message.trim() === a.claim));
  const disputed =
    conflictingEvidence(a?.correctPart, a?.incorrectPart) ||
    (a?.stance !== 'correction' &&
      contradictsPrior(input.firstAttempt ?? '', message));
  const verdict: AnswerQuality =
    disputed ||
    (input.verdict === 'correct' &&
      !input.supportedArgument &&
      unverifiedStance(message, a, input.question)) ||
    helpIntent(intent) ||
    a?.answerForm === 'no_attempt' ||
    a?.answerForm === 'unclear' ||
    (!a &&
      (needsHelp(message) || uncertainReason(message)) &&
      input.intent !== 'partial_answer' &&
      input.intent !== 'self_correction') ||
    !['correct', 'partial', 'incorrect'].includes(input.verdict ?? '')
      ? 'insufficient'
      : a?.incorrectPart && !a.correctPart && a.stance === 'assertion'
        ? 'incorrect'
        : missingReason ||
            (input.verdict === 'correct' && !!a?.incorrectPart) ||
            (!combined && a && intent === 'partial_answer' && !!a.correctPart)
          ? 'partial'
          : (input.verdict as AnswerQuality);
  const action: 'advance' | 'explain' | 'hint' =
    verdict === 'correct' ? 'advance' : prompted ? 'explain' : 'hint';
  const index = SOCRATIC_DEPTHS.indexOf(depth);
  const nextDepth: SocraticDepth =
    action === 'advance'
      ? SOCRATIC_DEPTHS[Math.min(2, index + 1)]
      : verdict === 'partial' && action === 'explain'
        ? depth
        : SOCRATIC_DEPTHS[Math.max(0, index - 1)];
  const outcome =
    action === 'hint'
      ? undefined
      : action === 'explain'
        ? ('explained' as const)
        : prompted || input.exposed
          ? ('prompted' as const)
          : ('independent' as const);
  return {
    action,
    condition:
      intent === 'request_condition' || (!a && asksForCondition(message)),
    hypothesis: intent === 'hypothesis' || (!a && hypothetical(message)),
    verdict,
    outcome,
    nextDepth,
    needsPrerequisite: action === 'explain' && depth === 'low',
  } as const;
}

export function nextMove(
  step: ReturnType<typeof questionStep>,
  route: {
    resolved: boolean;
    inPrerequisite: boolean;
    prerequisite: boolean;
    related: boolean;
  },
) {
  if (step.action === 'hint') return 'stay';
  if (route.resolved && route.inPrerequisite) return 'return';
  if (!route.resolved && route.prerequisite && step.action === 'explain')
    return 'prerequisite';
  if (route.related) return 'related';
  return route.resolved ? 'finish' : 'continue';
}

export function safeHint(
  value: unknown,
  answer: string,
  chinese: boolean,
  fallback?: string,
  known = '',
) {
  const hint = typeof value === 'string' ? value.trim() : '';
  const target = answer.trim().toLowerCase();
  if (
    !hint ||
    hint.length > 240 ||
    /[\r\n]|(?:^|\s)[A-D][.)、]/i.test(hint) ||
    (!known && /答案是|answer is/i.test(hint)) ||
    (hint.match(/[?？]/g)?.length ?? 0) > 1 ||
    (target &&
      hint.toLowerCase().includes(target) &&
      !known.toLowerCase().includes(target))
  )
    return (
      fallback ??
      (chinese
        ? '回看题目给出的条件，哪一条能帮助你验证刚才的想法？'
        : 'Which condition in the question could help you check your reasoning?')
    );
  return hint;
}
