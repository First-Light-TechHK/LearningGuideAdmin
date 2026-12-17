import type {
  ApplicationAssessmentRequest,
  ApplicationFeedback,
} from '../../contracts/application-assessment';
import type { planFor } from '../../ks/contract/application-plan';

type Plan = ReturnType<typeof planFor>;

export function bareResult(answer: string) {
  const value = answer.trim();
  return (
    value.length <= 110 &&
    /\d/.test(value) &&
    !/(?:because|therefore|since|so\b|hence|因为|所以|因此|胜率|概率|收益|期望|相等|fitness|payoff|chance|probability|win[s]?|×|[*+]|[-−]\s*\d.*\d|\\times|\\cdot|[a-z]\s*[=<>].*[a-z]\s*[=<>])/iu.test(
      value,
    ) &&
    (/^(?:[\d\s.,，%％:/=。+-]|\\frac|[{}])+$/u.test(value) ||
      /[%％]/.test(value))
  );
}

export function sufficient(feedback?: ApplicationFeedback) {
  return (
    feedback?.overallBand === 'strong' &&
    !feedback.needsReview &&
    !!feedback.dimensions?.length &&
    feedback.dimensions.every(
      (d) => d.result === 'correct' && d.process === 'correct',
    )
  );
}

export function exposesSolution(
  text: string,
  question: string,
  reference: string,
) {
  const compact = (s: string) => s.toLowerCase().replace(/[\s$*{}\\]/g, '');
  const cleaned = compact(text);
  if (
    !cleaned ||
    /(?:^|\s)[A-D][.)、]|(?:正确)?答案(?:是|为)|answer is|equals?\s+[-\d]|=\s*[-\d]|\\(?:d?frac|begin)|[⇒→]/i.test(
      text,
    )
  )
    return true;
  const known = compact(question);
  const supplied = compact(reference);
  if (supplied.length >= 6 && cleaned.includes(supplied)) return true;
  if (
    (text.match(/[-−]?\d+(?:\.\d+)?(?:\s*\/\s*\d+)?[%％]?/g) ?? []).some(
      (token) => !known.includes(compact(token)),
    )
  )
    return true;
  for (let i = 0; i + 22 <= cleaned.length; i += 5) {
    const part = cleaned.slice(i, i + 22);
    if (supplied.includes(part) && !known.includes(part)) return true;
  }
  return false;
}

export function alignReport(
  feedback: ApplicationFeedback,
  input: ApplicationAssessmentRequest,
  plan: Plan,
  reference: string,
  answerForm?: string,
) {
  const rows = feedback.dimensions ?? [];
  if (
    rows.length !== plan.dimensions.length ||
    rows.some((row, i) => row.key !== plan.dimensions[i].key)
  )
    return false;
  const zh = input.locale === 'zh-CN';
  const bare = answerForm
    ? answerForm === 'conclusion_only'
    : input.discipline === 'Science' && bareResult(input.answer);
  const missing = zh
    ? '原答没有展示这一步的推理，暂时无法判断。'
    : 'This step was not shown in the submitted reasoning.';
  const diagnostic = zh
    ? '你给出了结论。请先说明判断依据，再检查推导与计算。'
    : 'You gave a conclusion. Explain how you reached it so we can check the reasoning.';
  const unsafe = (s: string) =>
    s.trim() === input.answer.trim() ||
    (input.answer.trim().length > 4 && s.includes(input.answer.trim())) ||
    exposesSolution(s, input.question, reference);
  rows.forEach((row, i) => {
    const dimension = plan.dimensions[i];
    if (
      plan.source === 'general' ||
      !/^(评估项 |Criterion )/.test(dimension.name)
    )
      row.name = dimension.name;
    else if (unsafe(row.name)) row.name = dimension.name;
    if (bare && !answerForm) {
      row.process = 'unknown';
      if (plan.source === 'general' && i !== rows.length - 1)
        row.result = 'unknown';
      if (row.result === 'unknown')
        row.reason =
          plan.ratio && plan.source === 'general'
            ? ((zh
                ? [
                    '未列出不同相遇情形的收益。',
                    '未说明双方适应度和种群比例的关系。',
                    '未使用变量或公式，无法判断理解程度。',
                    '没有展示从题目条件到数学表达的过程。',
                    '未提供可核对的计算步骤。',
                  ][i]
                : [
                    'The encounter payoffs are not shown.',
                    'The link between fitness and population share is not shown.',
                    'There is no explanation of the variables or terms.',
                    'The translation from conditions to a model is missing.',
                    'There are no calculation steps to check.',
                  ][i]) ?? missing)
            : missing;
    }
    if (unsafe(row.reason))
      row.reason =
        row.result === 'incorrect'
          ? zh
            ? '给出的结论未满足题目条件。'
            : 'The conclusion does not satisfy the conditions of the task.'
          : missing;
  });
  if (bare || !feedback.diagnosis || unsafe(feedback.diagnosis))
    feedback.diagnosis = bare
      ? diagnostic
      : (rows.find((d) => d.result !== 'correct' || d.process !== 'correct')
          ?.reason ?? rows[0].reason);
  if (feedback.overallBand === 'strong' && !sufficient(feedback))
    feedback.overallBand = 'developing';
  return true;
}
