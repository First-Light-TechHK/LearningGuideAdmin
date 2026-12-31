import type { ResponseAnalysis } from './student-response-analysis';

export const evidenceKey = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}]+/gu, '');

// Shared subjects and technical vocabulary are not conflicting assertions.
// Compare whole spans and clauses, with boundaries for alphabetic languages.
export function conflictingEvidence(correct = '', error = '') {
  if (!correct.trim() || !error.trim()) return false;
  const clauses = (s: string) =>
    [s, ...s.split(/[,，。;；!！]|\b(?:but|whereas)\b|但是|然而/iu)]
      .map((part) =>
        part
          .normalize('NFKC')
          .toLowerCase()
          .replace(/[\p{P}\s]+/gu, ' ')
          .trim(),
      )
      .filter(Boolean);
  const includes = (a: string, b: string) =>
    /[\p{Script=Han}]/u.test(b)
      ? a.includes(b)
      : (' ' + a + ' ').includes(' ' + b + ' ');
  return clauses(correct).some((a) =>
    clauses(error).some((b) => includes(a, b) || includes(b, a)),
  );
}

export function attributionTask(goal: string) {
  return /(?:作者|文中|原文|人物|史料|引文|他人|说话者).{0,16}(?:观点|主张|认为|立场|指出|表达|看法)|(?:转述|引用|概括|复述).{1,12}(?:观点|主张|立场)|\b(?:author|writer|speaker|source|narrator).{0,24}(?:claim|argue|view|believe|position|say|assert|opinion)/iu.test(
    goal,
  );
}

export function ownsClaim(message: string, goal = '') {
  const text = message.trim();
  if (
    !text ||
    /^(?:也许|或许|可能是|假设|我(?:不确定|猜|没说|并不认同)|我收回|我撤回|据说|maybe\b|perhaps\b|suppose\b|i (?:guess|doubt|wonder|withdraw|retract|did not say|am not (?:sure|claiming)|was told)\b)/iu.test(
      text,
    )
  )
    return false;
  if (
    /^(?:[“「『"]|(?:有人|他人|别人|老师|同学|作者|听|书上|材料中)(?:曾|都|也)?(?:说|认为|写|主张|指出)|(?:someone|they|others|the (?:book|text|worksheet|author|speaker|teacher)) (?:says?|said|wrote|claims?|argues?)\b)/iu.test(
      text,
    )
  )
    return (
      attributionTask(goal) ||
      /(?:但|而|不过|可是)我(?:认为|觉得|主张)|\bbut i (?:think|believe|conclude)\b/iu.test(
        text,
      )
    );
  return true;
}

export function unverifiedStance(
  message: string,
  a?: ResponseAnalysis,
  goal = '',
) {
  if (!ownsClaim(message, goal)) return true;
  if (!a) return false;
  return (
    a.stance === 'hypothesis' ||
    a.stance === 'denial' ||
    a.stance === 'question' ||
    (a.stance === 'quotation' && !attributionTask(goal)) ||
    a.intent === 'uncertain_guess' ||
    a.intent === 'hypothesis' ||
    a.certainty === 'tentative'
  );
}

export function contradictsPrior(prior: string, current: string) {
  const polarity = (s: string) =>
    evidenceKey(
      s.replace(
        /(?:我(?:觉得|认为)|现在|之前|原来|其实|并不|没有|不|没|非|\b(?:i think|i believe|not|never|no)\b|n['’]t\b)/giu,
        '',
      ),
    );
  const negated = (s: string) =>
    /没有|不|没|非|\b(?:not|never|no)\b|n['’]t\b/iu.test(s);
  return (
    !!prior &&
    !!polarity(current) &&
    polarity(prior) === polarity(current) &&
    negated(prior) !== negated(current)
  );
}
