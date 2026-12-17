import { bareResult } from './application-evidence';
import {
  needsHelp as applicationHelp,
  uncertainReason,
} from './question-cycle';
import { isLearnerClaim, publishedExampleMatch } from './socratic-core';
import type { SocraticMisunderstanding } from '../../ks/contract/socratic-package';

export { applicationHelp, uncertainReason };

// A named value answers a question, but by itself cannot explain the error.
export function simpleResult(message: string) {
  const s = message
    .normalize('NFKC')
    .trim()
    .replace(/(?:吧|呀|呢|啊)?[。.!！?？]*$/u, '');
  const amount = s.match(
    /(?:[+−-]?\s*(?:\d+(?:\.\d+)?|\.\d+)(?:\s*\/\s*\d+)?\s*[%倍]?|[零一二两三四五六七八九十百半]+倍?|zero|one|two|half|double[ds]?|twice)$/iu,
  );
  if (!amount) return false;
  const label = s.slice(0, amount.index).trim();
  return (
    /^(?:我认为|我觉得|我算出|我算的)?(?:(?:老?鹰|鸽子?)(?:的)?)?(?:期望收益|收益|生存率|适应度|答案|结果|数值)?(?:应该)?(?:是|为|等于|=|提高|增加|减少|降低|下降)?(?:了)?$/u.test(
      label,
    ) ||
    /^(?:i (?:think|got) )?(?:(?:the |a )?(?:hawk|dove)(?:['’]s)? )?(?:(?:the |its |my )?(?:expected payoff|payoff|fitness|survival rate|answer|result)|it)?\s*(?:is|was|equals?|=|gains?|gets?|increases?|decreases?|increased|decreased)?(?: by)?$/iu.test(
      label,
    )
  );
}

export function quotedCondition(message: string, question: string) {
  const quote = message
    .normalize('NFKC')
    .trim()
    .replace(
      /^(?:根据这些来确定的|(?:我是|我)?根据(?:题目)?|题目中说|the question (?:says|states)|based on)[:\s]*/iu,
      '',
    )
    .replace(/(?:来确定的|得出的)[。.!！]?$/u, '')
    .trim()
    .replace(/^[“「"]([\s\S]+)[”」"][。.]?$/u, '$1');
  const compact = (x: string) =>
    x.normalize('NFKC').replace(/\s+/gu, '').toLowerCase();
  const text = compact(quote);
  return compact(question).includes(text) ? quote : undefined;
}

function applicationClaim(message: string, question: string) {
  const s = message.trim();
  if (
    !s ||
    applicationHelp(s) ||
    uncertainReason(s) ||
    bareResult(s) ||
    !isLearnerClaim(s)
  )
    return false;
  return (
    quotedCondition(s, question) === undefined &&
    !/^(?:it (?:must be|is) (?:half|the (?:chance|probability) of winning)|(?:我认为)?(?:老)?鹰(?:应该)?占一半|(?:老)?鹰(?:的)?(?:获胜概率|胜率)(?:是|为)?(?:50%|一半))[。.!！\s]*$/iu.test(
      s,
    ) &&
    !/(?:不代表|不意味着|不等于|不成立|我不同意|我刚才说错|并非|并不是|胜率不是占比|does (?:not|n['’]?t) (?:mean|imply)|\b(?:i disagree|i was wrong|is not true|is false)\b)/iu.test(
      s,
    )
  );
}

export function learnerReason(message: string, question: string) {
  return applicationClaim(message, question) && !simpleResult(message);
}

export function applicationExample(
  cards: SocraticMisunderstanding[],
  message: string,
  question: string,
) {
  return applicationClaim(message, question)
    ? publishedExampleMatch(cards, message)
    : undefined;
}

export function supportedMatch(
  id: string,
  evidence: string,
  ids: string[],
  question: string,
  ...claims: (string | undefined)[]
) {
  const quote = evidence?.trim();
  if (
    !ids.includes(id) ||
    !quote ||
    quote.length > 400 ||
    !learnerReason(quote, question) ||
    !/[\p{L}=+×*/−-]/u.test(quote)
  )
    return;
  if (claims.some((s) => s?.includes(quote) && learnerReason(s, question)))
    return id;
}

export const matchInstructions =
  'Interpret the reply in the context of currentQuestion, currentStep, currentFocus and currentHint. They are context only, never student evidence. Distinguish a single event from an average or an equilibrium condition. A numerical answer without reasoning is insufficient. ' +
  'Compare the student’s own reasoning with the examples and corrections in any language. Compare what follows from what, not keywords, a shared number or a correct fact. Do not infer a misconception from uncertainty, missing work, a quotation, negation or self-correction. Return match as the unique candidate id only for an explicit error contradicting its correction. Include the verbatim student excerpt supporting that inference in evidence, never a translation. Otherwise return ambiguous or none with empty evidence. Do not judge or explain.';

export {
  hawkFocus,
  encounterChance,
  encounterStep,
  encounterExplanation,
  uncontestedPayoff,
  meanFitness,
} from './encounter-steps';
