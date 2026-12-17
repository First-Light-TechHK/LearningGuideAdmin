import type { Lesson } from './socratic-steps';

export function hawkFocus(text: string) {
  return (
    /(?:两只(?:老)?鹰|鹰.{0,12}(?:遇到|遇上|和|与|另一只).{0,6}鹰|hawks? (?:meet|fight|faces?|encounters?)|hawk.{0,25}(?:another|other) hawk)/iu.test(
      text,
    ) && /期望|平均|expected|average/iu.test(text)
  );
}

const display = (n: number) => String(Number(n.toFixed(8))).replace('-', '−');

export function encounterChance(condition: string) {
  return condition
    .replace(/\s+/gu, ' ')
    .match(
      /hawk competes with another hawk[^.]*?decreases by (?:a factor of )?(\d+) when it fights and loses and increases by (\d+) if it wins\.\s*It has a (\d+)% chance of winning/iu,
    );
}

// Only render a worked calculation if the task and a unique, complete reference
// equation independently identify the same event and signed outcomes.
function encounterValues(question: string, reference: string) {
  const task = encounterChance(question);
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
  const source = matches[0][0].split(/\s+So expected payoff/iu)[0];
  return { p, q, gain, loss, result, won, lost, source };
}

export function encounterStep(
  question: string,
  reference: string,
  zh: boolean,
  step: 'probability' | 'win',
) {
  const values = encounterValues(question, reference);
  if (!values) return;
  if (step === 'win')
    return {
      source: values.source,
      explanation: zh
        ? `题目说获胜会使生存率增加 ${values.gain}，所以获胜这一项的收益是 +${values.gain}。`
        : `Winning increases survival by ${values.gain}, so the payoff for a win is +${values.gain}.`,
    };
  const chance = values.won + '%';
  return {
    source: values.source,
    explanation: zh
      ? `两只鹰已经相遇时，${chance} 指其中一只鹰获胜的概率。仅凭这个概率，还不能确定鹰在种群中的占比。`
      : `When two hawks meet, ${chance} is the chance that a particular hawk wins. That probability alone does not determine the proportion of hawks in the population.`,
  };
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
    dd,
    dh,
    hd,
    hh,
    pair,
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

// This course's worked solution uses x for hawks and unit dove–dove payoff.
// Only enable the worked steps when the matrix, equations and labelled result agree.
export function mixedEquilibrium(question: string, reference: string) {
  const fitness = meanFitness(question, reference, false);
  if (!fitness || fitness === 'conflict' || fitness.dd !== 1) return;
  const slope = fitness.hd - fitness.hh;
  const diff = slope - 1;
  const base = fitness.hd - 1;
  if (!(base > 0 && diff > base)) return;
  const text = normalizeMath(reference.replace(/\r?\n/gu, ';'));
  const solution = text.match(/(\d+)\/(\d+)=x(?![a-z])/iu);
  if (!solution) return;
  const n = Number(solution[1]),
    d = Number(solution[2]);
  if (!(n > 0 && d > n && diff * n === base * d)) return;
  const hawk = n + '/' + d,
    dove = d - n + '/' + d;
  const difference = base + '-' + diff + 'x';
  const left = fitness.hd + '-' + slope + 'x';
  const equation = left + '=1-x';
  if (
    !text
      .replaceAll(';', '')
      .includes(equation + difference + '=0' + hawk + '=x') ||
    !text.includes('proportionofhawks') ||
    text.match(
      /hawkpopulation[^;.]{0,90}?is(\d+\/\d+)ofthepopulation/u,
    )?.[1] !== hawk ||
    text.match(/dovesare(?:therefore)?(\d+\/\d+)/u)?.[1] !== dove
  )
    return;
  const result = { hawk, dove, left, difference, equation };
  if (contradictsSolution(reference, result)) return;
  return result;
}

function normalizeMath(s: string) {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[−–]/gu, '-')
    .replace(/⁄/gu, '/')
    .replace(/\\(?:d?frac)\{(\d+)\}\{(\d+)\}/gu, '$1/$2')
    .replace(/[\s$*·×]/gu, '');
}

export function contradictsSolution(
  text: string,
  solution: {
    hawk: string;
    dove: string;
    left: string;
    difference: string;
    equation: string;
  },
) {
  const s = normalizeMath(text.replace(/\r?\n/gu, ';'));
  for (const m of s.matchAll(
    /(老?鹰|鸽子?|hawks?|doves?|1-x|[xy])(?:的|所占|种群|均衡|平衡|population|比例|占比|proportion|share|are|is|therefore|占|为|是|应|=|:|约|各)*([+-]?\d+\/\d+)/gu,
  )) {
    const expected = /鸽|dove|1-x/u.test(m[1]) ? solution.dove : solution.hawk;
    if (m[1] === 'y' || m[2] !== expected) return true;
  }
  for (const m of s.matchAll(
    /([+-]?\d+\/\d+)(?:ofthepopulation|的种群)?(?:是|为|are|is)(鹰|鸽|hawks?|doves?)/gu,
  ))
    if (m[1] !== (/鸽|dove/u.test(m[2]) ? solution.dove : solution.hawk))
      return true;
  for (const m of s.matchAll(/([+-]?\d+\/\d+)=([xy])/gu))
    if (m[2] !== 'x' || m[1] !== solution.hawk) return true;
  for (const m of s.matchAll(/(\d+[+-]\d+\.\d+[a-z])(?:=(1[+-][a-z]|0))?/gu)) {
    if (m[1] !== solution.left && m[1] !== solution.difference) return true;
    if (
      m[2] &&
      m[0] !== solution.equation &&
      m[0] !== solution.difference + '=0'
    )
      return true;
  }
  return /(?:鹰|hawks?)(?:的)?(?:比例|share)?(?:是|为|is|=)1-x|(?:鸽子?|doves?)(?:的)?(?:比例|share)?(?:是|为|is|=)x(?![a-z])|(?:f_?d(?:\(x\))?=)2-2\.5x|(?:f_?h(?:\(x\))?=)1-x|0\.5x[+-]2\(1[+-]x\)/u.test(
    s.replaceAll('-0.5x+2(1-x)', ''),
  );
}

function equilibriumLessons(
  solution: NonNullable<ReturnType<typeof mixedEquilibrium>>,
  zh: boolean,
): Record<string, Lesson> {
  const { hawk, dove, equation, difference, left } = solution;
  const solve = zh
    ? '两种鸟共存时，平均适应度相等才会保持比例不变。令 $' +
      equation +
      '$，移项得到 $' +
      difference +
      '=0$，解得 $x=' +
      hawk +
      '$。所以鹰占 $' +
      hawk +
      '$，鸽子占 $' +
      dove +
      '$。'
    : 'For coexistence the two mean fitnesses must be equal. Rearranging $' +
      equation +
      '$ gives $' +
      difference +
      '=0$, so $x=' +
      hawk +
      '$. Hawks make up $' +
      hawk +
      '$ and doves $' +
      dove +
      '$.';
  const stability = zh
    ? '差值就是鹰的平均适应度减去鸽子的，即 $f_H(x)-f_D(x)=' +
      difference +
      '$。鹰的比例高于 $' +
      hawk +
      '$ 时，差值为负，鹰的比例下降。低于 $' +
      hawk +
      '$ 时，差值为正，鹰的比例上升。两侧都会回到均衡，所以它是稳定的。'
    : 'The fitness difference is hawk fitness minus dove fitness, $f_H(x)-f_D(x)=' +
      difference +
      '$. Above $' +
      hawk +
      '$ it is negative and the hawk share falls. Below $' +
      hawk +
      '$ it is positive and the share rises. Both changes restore equilibrium, so it is stable.';
  const grade = (message: string) =>
    contradictsSolution(message, solution) ? ('incorrect' as const) : undefined;
  return {
    equilibrium: {
      steps: [
        {
          id: 'solve',
          question: zh
            ? '两种鸟共存时，怎样利用两个平均适应度求出鹰的均衡比例？'
            : 'How would you use the two fitness functions to solve for the equilibrium share of hawks?',
          hint: zh
            ? '你可以令两个平均适应度相等。把含 $x$ 的项移到同一边，会得到什么？'
            : 'Set the two mean fitnesses equal. What do you get by collecting the terms in $x$?',
          explanation: solve,
          check: (message) =>
            grade(message) ??
            (/^(?:f_?h(?:\(x\))?=f_?d(?:\(x\))?|适应度相等|两者相等|equalfitness)$/u.test(
              normalizeMath(message),
            ) || normalizeMath(message) === equation
              ? 'partial'
              : undefined),
        },
      ],
    },
    stability: {
      steps: [
        {
          id: 'direction',
          question: zh
            ? '鹰的比例略高或略低于均衡值时，分别会向哪个方向变化？为什么？'
            : 'How does the hawk share change just above and below equilibrium, and why?',
          hint: zh
            ? '先看鹰的平均适应度减去鸽子的平均适应度。鹰的比例稍微增加时，这个差值的正负怎样变化？'
            : 'Subtract dove fitness from hawk fitness. What sign does this difference take just above equilibrium?',
          explanation: stability,
        },
      ],
    },
    synthesis: {
      steps: [
        {
          id: 'verify',
          question: zh
            ? '回到原题，你会怎样说明两种鸟各占多少，以及为什么这个比例稳定？'
            : 'How would you justify both population shares and their stability in the original problem?',
          hint: zh
            ? '先核对 $x$ 表示哪一种鸟的比例。把你的结果代入两个平均适应度，它们相等吗？'
            : 'Which bird does $x$ represent? Do the two mean fitnesses agree at your proposed value?',
          explanation:
            (zh
              ? '根据相遇概率加权，鹰的平均适应度为 $' +
                left +
                '$，鸽子的为 $1-x$。'
              : 'Weighting each payoff by its encounter probability gives $' +
                left +
                '$ for hawks and $1-x$ for doves. ') +
            solve +
            '\n\n' +
            stability,
          check: grade,
        },
      ],
    },
  };
}

export function encounterLessons(
  question: string,
  reference: string,
  zh: boolean,
): Record<string, Lesson> | undefined {
  const fitness = meanFitness(question, reference, zh);
  if (!fitness || fitness === 'conflict') return;
  const { dd, dh, hd, hh, pair } = fitness;
  const local = (cn: string, en: string) => (zh ? cn : en);
  const clean = (s: string) =>
    s
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[−–]/gu, '-')
      .replace(/[\s$。!！]+/gu, '')
      .replace(/\.$/u, '');
  const numeric = (n: number) => (message: string) => {
    const match = clean(message).match(
      /^(?:每只|一只|each)?(?:鸽子?|老?鹰|hawk|dove)?(?:能|的)?(?:得到|获得|拿到|分到|收益|收益为|收益是|收益值|gets|receives|payoff)?(?:是|为|is|=)?([+-]?\d+(?:\.\d+)?)$/u,
    );
    if (match)
      return Number(match[1]) === n
        ? ('correct' as const)
        : ('incorrect' as const);
  };
  const expected = (message: string) => {
    const text = clean(message)
      .replace(/[×·]/gu, '*')
      .replace(/[()]/gu, '')
      .replace(/\+([\d.]+)\*-/gu, '-$1*')
      .replace(/\+-/gu, '-');
    const resultOnly = numeric(hh)(message);
    if (resultOnly)
      return resultOnly === 'correct'
        ? ('partial' as const)
        : ('incorrect' as const);
    if (
      text ===
      pair.p +
        '*' +
        pair.gain +
        '-' +
        pair.q +
        '*' +
        Math.abs(pair.loss) +
        '=' +
        hh
    )
      return 'correct' as const;
    if (/^[0-9=+*/.-]+$/u.test(text) && text.includes('=')) {
      if (Number(text.split('=').at(-1)) !== hh) return 'incorrect' as const;
      const terms = /^([\d.]+)\*([\d.]+)([+-])([\d.]+)\*([\d.]+)=/u.exec(text);
      if (
        terms &&
        Math.abs(
          Number(terms[1]) * Number(terms[2]) +
            Number(terms[3] + terms[4]) * Number(terms[5]) -
            hh,
        ) > 1e-9
      )
        return 'incorrect' as const;
    }
  };
  const higher = (s: string) =>
    hd > dh &&
    /^(?:老?鹰(?:的)?收益(?:比鸽子?)?更?高(?:吧|吗)?|(?:the)?hawk(?:(?:gets|earns)more|(?:['’]s)?payoffishigher))[?？]?$/u.test(
      clean(s),
    );
  const oneTerm = (s: string) =>
    pair.p === 0.5 && clean(s) === pair.gain + '/2=' + pair.gain / 2;
  const task: Lesson = {
    summary: [
      local(
        '四种相遇的收益可以放在同一张表里。行表示自身，列表示对手。',
        'Here are the four payoffs. Rows represent the focal bird and columns its opponent.',
      ),
      '',
      local(
        '| 自身 / 对手 | 鹰 | 鸽子 |',
        '| Focal bird / opponent | Hawk | Dove |',
      ),
      '| --- | ---: | ---: |',
      local('| 鹰 | ', '| Hawk | ') + hh + ' | ' + hd + ' |',
      local('| 鸽子 | ', '| Dove | ') + dh + ' | ' + dd + ' |',
    ].join('\n'),
    steps: [
      {
        id: 'dd',
        question: local(
          '两只鸽子平分价值为 ' + hd + ' 的食物，每只鸽子获得多少收益？',
          'Two doves share food worth ' +
            hd +
            ' equally. How much does each dove gain?',
        ),
        hint: local(
          '把这份食物分成相同的两份，每份是多少？',
          'If you split the food into two equal portions, how much is one portion worth?',
        ),
        correction: local(
          '这里要区分两只鸽子的总收益和每只鸽子的收益。',
          'Distinguish the total for the pair from the gain per dove.',
        ),
        confirmation: local(
          '对了。两只鸽子平分总收益 ' +
            hd +
            '，所以每只获得 ' +
            dd +
            '。矩阵记录的是个体收益。',
          'Correct. Splitting ' +
            hd +
            ' equally gives each dove ' +
            dd +
            '. The matrix records individual gains.',
        ),
        explanation: local(
          '两只鸽子平分食物，每只的收益是 $' + hd + '/2=' + dd + '$。',
          'Each dove receives half the food, so its gain is $' +
            hd +
            '/2=' +
            dd +
            '$.',
        ),
        check: numeric(dd),
      },
      {
        id: 'dh',
        question: local(
          '鸽子遇到鹰时不争抢，鹰获得全部食物。鸽子的生存率保持不变，它的收益是多少？',
          'A dove lets a hawk take all the food. Its survival rate is unchanged. What is the dove’s payoff?',
        ),
        hint: local(
          '只有两只鸽子相遇才平分食物。遇到鹰时，鸽子让出全部食物，生存率保持不变。这对应多大的变化量？',
          'Only two doves share the food. The hawk takes it all. What change corresponds to the dove’s unchanged survival rate?',
        ),
        explanation: local(
          '鸽子让出全部食物，生存率没有变化。收益表示生存率的变化量，所以鸽子的收益是 0。',
          'The dove gives up all the food. Its payoff is the change in survival rate, which is 0.',
        ),
        check: numeric(dh),
      },
      {
        id: 'hd',
        question: local(
          '在同一次相遇中，鹰获得多少收益？',
          'In that encounter, what does the hawk gain?',
        ),
        hint: local(
          '鸽子不争抢，鹰能拿到全部食物。题目中这份食物能让生存率增加多少？',
          'The dove does not compete. How much of the food does the hawk get?',
        ),
        explanation:
          local(
            '只有两只鸽子相遇时才会平分食物。',
            'Only two doves share the food equally. ',
          ) + uncontestedPayoff(question, reference, zh)!,
        feedback: (message) =>
          higher(message)
            ? local(
                '对，鹰的收益更高。现在还差具体的数值。',
                'Yes, the hawk gains more. We still need the amount.',
              )
            : undefined,
        check: (message) =>
          higher(message) ? 'partial' : numeric(hd)(message),
      },
      {
        id: 'hh',
        question: local(
          '两只鹰相遇时，你会怎样用输赢的概率计算一只鹰的期望收益？请写出算式。',
          'When two hawks meet, how would you calculate one hawk’s expected payoff? Show your calculation.',
        ),
        hint: local(
          '先分别考虑赢和输。每种结果的概率乘以相应的带符号收益后，怎样合并这两项？',
          'What do you get by multiplying each signed payoff by its probability and adding the two terms?',
        ),
        explanation: encounterExplanation(question, reference, zh)!,
        feedback: (message) =>
          oneTerm(message)
            ? local(
                '这一步除法算得没问题。完整的期望还需要考虑失败时的损失。',
                'The division is correct. The expectation also needs the loss from a defeat.',
              )
            : undefined,
        check: (message) => (oneTerm(message) ? 'partial' : expected(message)),
      },
    ],
    evidence(message) {
      const rows = clean(message)
        .replace(/老鹰|hawks?/gu, '鹰')
        .replace(/鸽子|doves?/gu, '鸽')
        .split(/[，,；;、]/u);
      const ids: Record<string, string> = {
        鸽鸽: 'dd',
        鸽鹰: 'dh',
        鹰鸽: 'hd',
        鹰鹰: 'hh',
      };
      const found = new Map<string, string>();
      for (const row of rows) {
        const m =
          /^(鹰|鸽)(?:遇到|遇|对|meets|vs)?(鹰|鸽)(?:的)?(?:收益|期望收益|payoff)?(?:是|为|is|:|=)?(.+)$/u.exec(
            row,
          );
        if (!m) return [];
        const id = ids[m[1] + m[2]];
        if (
          found.has(id) ||
          task.steps.find((s) => s.id === id)?.check?.(m[3]) !== 'correct'
        )
          return [];
        found.set(id, m[3]);
      }
      return [...found.keys()];
    },
  };
  const solution = mixedEquilibrium(question, reference);
  return {
    ...(solution && equilibriumLessons(solution, zh)),
    task,
    reasoning: {
      steps: [
        {
          id: 'chance',
          question: local(
            '现在看相遇概率。假设 100 只鸟中有 30 只鹰，随机遇到鹰的概率是多少？',
            'Suppose 30 of 100 birds are hawks. What is the probability of meeting a hawk at random?',
          ),
          hint: local(
            '从这 100 只鸟里随机选一只，应该用哪两个数量相除？',
            'Which two counts would you divide for one random draw from these 100 birds?',
          ),
          explanation: local(
            '随机选择时，每只鸟机会相同。鹰占 $30/100=30\\%$，所以遇到鹰的概率也是 $30\\%$。',
            'Each bird is equally likely. Hawks make up $30/100=30\\%$, so the chance of meeting a hawk is $30\\%$.',
          ),
        },
        {
          id: 'share',
          question: local(
            '如果鹰占整个种群的比例是 $x$，遇到鸽子的概率怎样表示？',
            'If hawks make up a fraction $x$ of the population, what is the probability of meeting a dove?',
          ),
          hint: local(
            '这里只有两种鸟，它们的比例相加应该是多少？',
            'What must the proportions of the only two bird types add up to?',
          ),
          explanation: local(
            '两类比例相加为 1，所以遇到鸽子的概率是 $1-x$。',
            'The two proportions sum to 1, so the probability of meeting a dove is $1-x$.',
          ),
        },
        {
          id: 'hawk',
          question: local(
            '怎样把鹰遇到两类对手的收益按相遇概率加权，写出鹰的平均适应度？',
            'How would you weight the two encounter payoffs to write mean hawk fitness?',
          ),
          hint: local(
            '先看鹰遇到鹰的那一项，它的期望收益应该乘以哪个概率？',
            'For the hawk–hawk term, which probability should multiply its expected payoff?',
          ),
          explanation: fitness.hawk,
          check: (message) =>
            clean(message) === '1-x' ? 'incorrect' : undefined,
        },
        {
          id: 'dove',
          question: fitness.question,
          hint: local(
            '鸽子在哪种相遇中有收益，这种相遇的概率是多少？',
            'Which encounter gives the dove a gain, and how likely is it?',
          ),
          explanation: fitness.dove,
          check: (message) =>
            dd === 1 && clean(message) === '1-x' ? 'correct' : undefined,
        },
      ],
    },
  };
}
