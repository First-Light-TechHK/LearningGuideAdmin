import { bareResult } from './application-evidence';
import { needsHelp } from './question-cycle';
import { isLearnerClaim, publishedExampleMatch } from './socratic-core';
import type { SocraticMisunderstanding } from '../../ks/contract/socratic-package';

export function applicationHelp(value: string) {
  const s = value.trim().replace(/\s+/gu, ' ');
  return (
    needsHelp(s) ||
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

function applicationClaim(message: string, question: string) {
  const s = message.trim();
  if (!s || applicationHelp(s) || bareResult(s) || !isLearnerClaim(s))
    return false;
  const compact = (x: string) =>
    x.normalize('NFKC').replace(/\s+/gu, '').toLowerCase();
  const claim = compact(
    s.replace(
      /^(?:根据这些来确定的|根据题目|题目中说|the question (?:says|states))[\s:：]*/iu,
      '',
    ),
  );
  return (
    !!claim &&
    !compact(question).includes(claim) &&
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

export function hawkFocus(text: string) {
  return (
    /(?:两只(?:老)?鹰|鹰.{0,12}(?:遇到|遇上|和|与|另一只).{0,6}鹰|hawks? (?:meet|fight|faces?|encounters?)|hawk.{0,25}(?:another|other) hawk)/iu.test(
      text,
    ) && /期望|平均|expected|average/iu.test(text)
  );
}

const display = (n: number) => String(Number(n.toFixed(8))).replace('-', '−');

// Only render a worked calculation if the task and a unique, complete reference
// equation independently identify the same event and signed outcomes.
function encounterValues(question: string, reference: string) {
  const task = question.match(
    /hawk competes with another hawk[^.]*?decreases by (?:a factor of )?(\d+) when it fights and loses and increases by (\d+) if it wins\.\s*It has a (\d+)% chance of winning/iu,
  );
  const matches = [
    ...reference.matchAll(
      /when a hawk meets a hawk,?\s*then (\d+)% of the time the first hawk wins \(\+?(\d+)\), and (\d+)% of the time it loses \(([-−]\d+)\)\.\s*So expected payoff\s*=\s*\(([\d.]+)\s*[*×]\s*(\d+)\)\s*\+\s*\(([\d.]+)\s*[*×]\s*([-−]\d+)\)\s*=\s*([-−+]?\d+(?:\.\d+)?)(?=\.(?:\s|$)|\s|$)/giu,
    ),
  ];
  if (!task || matches.length !== 1) return;
  const [won, gain, lost, loss, p, a, q, b, result] = matches[0]
    .slice(1)
    .map((v) => Number(v.replace('−', '-')));
  if (
    ![won, gain, lost, loss, p, a, q, b, result].every(
      (v) => Number.isFinite(v) && Math.abs(v) < 1e6,
    ) ||
    ![gain, loss].every(Number.isInteger) ||
    gain <= 0 ||
    loss >= 0 ||
    won <= 0 ||
    lost <= 0 ||
    Number(task[1]) !== -loss ||
    Number(task[2]) !== gain ||
    Number(task[3]) !== won ||
    won + lost !== 100 ||
    p !== won / 100 ||
    q !== lost / 100 ||
    a !== gain ||
    b !== loss ||
    Math.abs((won * a + lost * b) / 100 - result) > 1e-9
  )
    return;
  return { p, q, gain, loss, result, won, lost };
}

export function encounterExplanation(
  question: string,
  reference: string,
  zh: boolean,
  alternate = false,
) {
  const values = encounterValues(question, reference);
  if (!values) return;
  const { p, q, gain, loss, result, won, lost } = values;
  const equation =
    display(p) +
    ' × ' +
    gain +
    ' + ' +
    display(q) +
    ' × (' +
    display(loss) +
    ') = ' +
    display(result);
  const explanation = alternate
    ? zh
      ? '以 100 次这样的相遇为例，按概率平均赢 ' +
        won +
        ' 次，输 ' +
        lost +
        ' 次。总收益为 ' +
        display(result * 100) +
        '，除以 100 得到每次平均收益 ' +
        display(result) +
        '。'
      : 'Over 100 such encounters, the expected counts are ' +
        won +
        ' wins and ' +
        lost +
        ' losses. Divide the expected total ' +
        display(result * 100) +
        ' by 100 to get ' +
        display(result) +
        ' per encounter.'
    : zh
      ? '两只鹰相遇时，获胜的概率是 ' +
        won +
        '%，收益为 +' +
        gain +
        '。失败的概率是 ' +
        lost +
        '%，损失要记作 ' +
        display(loss) +
        '。把每种收益乘以对应的概率再相加，就得到一只鹰的期望收益。\n\n' +
        equation +
        '。'
      : 'When two hawks meet, one hawk wins with probability ' +
        won +
        '% and gains ' +
        gain +
        ', or loses with probability ' +
        lost +
        '% and receives ' +
        display(loss) +
        '. Weight each outcome by its probability and add them.\n\n' +
        equation +
        '.';
  return explanation;
}

function uncontestedGain(question: string, reference: string) {
  const given = question.match(
    /if it competes with a dove, it always increases its survival rate by (\d+)(?=\s|[,.])/iu,
  );
  const entries = [
    ...reference.matchAll(
      /if a hawk meets a dove, then that['’]s always \+(\d+), so payoff is \+(\d+)\./giu,
    ),
  ];
  if (
    !given ||
    entries.length !== 1 ||
    entries[0][1] !== given[1] ||
    entries[0][2] !== given[1]
  )
    return;
  return Number(given[1]);
}

export function uncontestedPayoff(
  question: string,
  reference: string,
  zh: boolean,
) {
  const gain = uncontestedGain(question, reference);
  if (!gain) return;
  return zh
    ? '鸽子不会争抢食物，所以鹰能独自获得全部食物。鹰的收益固定为 +' +
        gain +
        '，不用再按打斗胜率加权。'
    : 'The dove does not fight, so the hawk takes all the food. Its payoff is always +' +
        gain +
        ', with no fight probability to apply.';
}

// Only use the worked example when the question, payoff matrix and weighting convention agree.
export function meanFitness(question: string, reference: string, zh: boolean) {
  const table = [
    ...reference.matchAll(
      /\bHawk\s+Dove\s+Hawk\s+([−+-]?[\d.]+)\s+([+]?[\d.]+)\s+Dove\s+([−+-]?[\d.]+)\s+([+]?[\d.]+)(?=\s|$)/giu,
    ),
  ];
  if (
    !table.length ||
    !/proportion of Hawks and frequency of meeting a Hawk/iu.test(reference)
  )
    return;
  const pair = encounterValues(question, reference);
  const gain = uncontestedGain(question, reference);
  const [hh, hd, dh, dd] = table[0]
    .slice(1)
    .map((s) => Number(s.replace('−', '-')));
  const food = question.match(
    /food would increase its survival rate by the same value of (\d+),? but it shares the food equally/iu,
  );
  const equations = reference
    .replace(/[–−]/gu, '-')
    .replace(/\s+/gu, '')
    .toLowerCase();
  if (
    table.length !== 1 ||
    !pair ||
    !gain ||
    pair.result !== hh ||
    gain !== hd ||
    !/dove['’]s survival rate is unchanged if it meets a hawk/iu.test(
      question,
    ) ||
    !food ||
    Number(food[1]) !== gain ||
    dh !== 0 ||
    dd !== gain / 2 ||
    !equations.includes('=' + hh + 'x+' + hd + '(1-x)')
  )
    return 'conflict';
  const hawk = '$f_H(x) = ' + display(hh) + 'x + ' + hd + '(1-x)$';
  const dove = '$f_D(x) = ' + dh + 'x + ' + dd + '(1-x)$';
  return {
    hawk: zh
      ? '设鹰占种群的比例为 $x$。随机相遇时，遇到鹰的概率是 $x$，遇到鸽子的概率是 $1-x$。平均适应度就是把每种相遇的收益乘以对应的概率，再相加。\n\n鹰遇到鹰的期望收益是 ' +
        display(hh) +
        '，遇到鸽子的收益是 +' +
        hd +
        '。所以 ' +
        hawk +
        '。'
      : 'Let $x$ be the share of hawks. A random opponent is a hawk with probability $x$ and a dove with probability $1-x$. Multiply each payoff by its encounter probability and add. For a hawk the payoffs are ' +
        display(hh) +
        ' and +' +
        hd +
        ', so ' +
        hawk +
        '.',
    question: zh
      ? '鸽子遇到鹰时收益为 0，遇到另一只鸽子时平分食物，收益为 ' +
        dd +
        '。你会怎样写出鸽子的平均适应度？'
      : 'A dove receives 0 against a hawk and ' +
        dd +
        ' when sharing with another dove. How would you write its mean fitness?',
    dove: zh
      ? '鸽子遇到鹰时收益为 0，遇到另一只鸽子时平分食物，收益为 ' +
        dd +
        '。两种相遇的概率仍是 $x$ 和 $1-x$，因此 ' +
        dove +
        '。'
      : 'A dove receives 0 against a hawk and ' +
        dd +
        ' against a dove. The encounter probabilities are still $x$ and $1-x$, so ' +
        dove +
        '.',
  };
}
