// Compare the requested work, not the wording or the proposed label. Do not
// treat an unrecognised pair as equivalent just because it shares a goal.
const tasks: [string, RegExp][] = [
  ['counterexample', /反例|相反的例子|\bcounterexample\b/iu],
  [
    'hypothesis',
    /如果|假如|条件改变|\b(?:what if|suppose|imagine|would happen if|if the)\b/iu,
  ],
  [
    'application',
    /第一步|实际操作|写出.*算式|\b(?:first step|apply|write out|work through)\b/iu,
  ],
  ['compare', /比较|对照|区别|异同|\b(?:compare|contrast|differ\w*)\b/iu],
  [
    'verify',
    /检验|检查|验证|核实|\b(?:test|check|verify|validate|confirm)\b/iu,
  ],
  [
    'evidence',
    /依据|证据|根据什么|\b(?:proof|evidence|grounds|supporting facts?|quotation)\b/iu,
  ],
  [
    'method',
    /方法|办法|运算|策略|\b(?:approach|method|procedure|operation|strategy)\b/iu,
  ],
  [
    'reason',
    /为什么|理由|原因|怎么想|如何得出|\b(?:why|reason|reasoning|justify|justification|how (?:did|do|have) you (?:arrive at|reach|come to|form|draw) (?:the|that|this|your) (?:conclusion|view|judgement|judgment|opinion))\b/iu,
  ],
  [
    'quantity',
    /多少|多[长远久重]|几[个时次]|\b(?:how (?:far|many|long|much)|what (?:distance|length|amount|duration)|calculate|compute)\b/iu,
  ],
  [
    'meaning',
    /表示|含义|描述|意义|意思|\b(?:mean|describe|represent|stand for|refer\w* to|signify)\b/iu,
  ],
  ['observation', /观察|作者|来源|\b(?:observe|notice|author|source)\b/iu],
];

const subjects = [
  /单位|\bunits?\b/iu,
  /距离|路程|多远|\b(?:distance|far)\b/iu,
  /速度|速率|\b(?:speed|rate)\b/iu,
  /时间|时长|\b(?:time|duration)\b/iu,
  /作者|\bauthors?\b/iu,
  /来源|资料|\bsources?\b/iu,
  /分母|\bdenominator\b/iu,
  /分子|\bnumerator\b/iu,
  /另一|第二|不同的|\b(?:another|second|different)\b/iu,
];

// A subject list cannot describe objects in arbitrary course materials.
// Extract content words from the two short probes, keeping only changes
// grounded in the task or the learner's own words. The model's assistance
// label alone is not evidence of a new object.
const words = new Intl.Segmenter('zh', { granularity: 'word' });
const questionWords =
  /^(?:the|and|that|this|these|those|its|your|you|what|which|how|why|can|could|would|should|did|does|do|is|are|was|were|have|has|in|on|of|it|to|for|with|from|by|as|please|answer|claim|view|idea|result|conclusion|judgment|judgement|estimate|如何|怎么|怎样|什么|你的|这个|那个|是否|可以|能否|答案|结论|推理|观点|看法|判断|结果|想法)$/iu;
export function changedObject(
  previous: string,
  candidate: string,
  known: string,
) {
  const normalize = (text: string) => text.normalize('NFKC').toLowerCase();
  const before = normalize(previous);
  const given = normalize(known);
  const tokens = new Set(given.match(/\p{Script=Latin}+/gu));
  // A preamble can list several objects. Compare the operands in the
  // actual question if a single grounded term was substituted.
  const requested = (text: string) =>
    normalize(text)
      .split(/[。!]|[.]\s+/u)
      .at(-1)!
      .match(/[\p{L}\d]+/gu) ?? [];
  const left = requested(previous),
    right = requested(candidate);
  if (left.length === right.length) {
    const changed = left.flatMap((term, i) =>
      term === right[i] ? [] : [term, right[i]],
    );
    if (
      changed.length === 2 &&
      changed.every(
        (word) =>
          tokens.has(word) &&
          !questionWords.test(word) &&
          !tasks.some(([, pattern]) => pattern.test(word)),
      )
    )
      return true;
  }
  const existing = new Set(before.match(/\p{Script=Latin}+/gu));
  // Segmentation can split a compound into single ideographs. Accept a
  // changed compound if the material actually contrasts the two objects.
  for (const pair of given.matchAll(
    /(\p{Script=Han}{2,8})(?:和|与|及|、)(\p{Script=Han}{2,8})/gu,
  )) {
    const next = normalize(candidate);
    for (let i = 2; i <= pair[1].length; i++) {
      const left = pair[1].slice(-i);
      if (!before.includes(left) && !next.includes(left)) continue;
      for (let j = 2; j <= pair[2].length; j++) {
        const right = pair[2].slice(0, j);
        if (
          (before.includes(left) &&
            next.includes(right) &&
            !before.includes(right)) ||
          (before.includes(right) &&
            next.includes(left) &&
            !before.includes(left))
        )
          return true;
      }
    }
  }
  for (const { segment, isWordLike } of words.segment(normalize(candidate))) {
    if (
      !isWordLike ||
      segment.length < 2 ||
      questionWords.test(segment) ||
      tasks.some(([, pattern]) => pattern.test(segment)) ||
      subjects.some((pattern) => pattern.test(segment))
    )
      continue;
    if (/^\p{Script=Han}+$/u.test(segment)) {
      if (given.includes(segment) && !before.includes(segment)) return true;
    } else if (tokens.has(segment) && !existing.has(segment)) return true;
  }
  return false;
}

export function probeFocus(value: string, known: string) {
  const task = tasks.find(([, pattern]) => pattern.test(value))?.[0];
  const topics = subjects.flatMap((pattern, i) =>
    pattern.test(value) ? ['subject:' + i] : [],
  );
  for (const token of value.matchAll(
    /[“「"]([^”」"]+)[”」"]|\d+(?:\.\d+)?/gu,
  )) {
    const detail = token[1] ?? token[0];
    if (known.includes(detail)) topics.push(detail);
  }
  return { task, topics };
}

export type ProbeContext = {
  previous: string;
  candidate: string;
  known: string;
  contribution?: string;
  help: boolean;
};
// Compare the actual task independently of its lead-in. Keep operands,
// quantities, negations and reasoning requests, including single-letter ones.
export function taskKey(text: string) {
  const sentences = text.normalize('NFKC').split(/[。!]|[.]\s+/u);
  const last = sentences
    .pop()!
    .trim()
    .replace(/^(?:那么|请问|换个说法|再想想|so\b|please\b|now\b)[,\s]*/iu, '')
    .replace(/[?？]$/u, '')
    .trim();
  const key = last
    .replace(
      /^what(?:'s| is) the difference between (.+) and (.+)$/iu,
      'compare $1 and $2',
    )
    .replace(/^how do (.+) and (.+) differ$/iu, 'compare $1 and $2')
    .replace(/^what does (.+) mean$/iu, 'define $1')
    .replace(/^what is the meaning of (.+)$/iu, 'define $1')
    .replace(/^(.+)(?:有什么区别|的区别是什么|有何区别|有什么不同)$/u, '比较$1')
    .replace(/^什么是(.+)$/u, '定义$1')
    .replace(/^(.+)(?:的含义是什么|是什么意思|指的是什么)$/u, '定义$1');
  // A changed premise can make an identical task a new calculation.
  const givens = sentences
    .join(' ')
    .match(/[-+−]?\d+(?:[.,]\d+)?\s*[\p{L}%°]*|\b[A-Z]\b|[=<>≤≥]/gu);
  return JSON.stringify([givens, key.replace(/\s+/gu, ' ').trim()]);
}

const normal = (s: string) =>
  s.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();
const compact = (s: string) => normal(s).replace(/[\p{P}\s]/gu, '');
const quantity =
  /多少|多[长远久重]|几[个时次]|\b(?:how (?:far|long|many|much|heavy)|what (?:distance|length|number|amount|volume|quantity|mass|duration)|calculate|compute)\b/iu;
const focus =
  /哪[个一部分些]|单位|哪种|哪个词|哪段|哪条|观察|比较|区别|对比|为什么|理由|证据|写出|画出|标出|\b(?:which|unit|word|part|phrase|compare|contrast|why|evidence|draw|label|identify|explain|look at|notice|focus on)\b/iu;
const shift =
  /除外|至少|最多|不[含算]|剩余|改变|假如|改为|如果不|总共|合计|一共|另外|增加|减少|\b(?:unless|except|without|not|instead|remaining|left|total|altogether|additional|more|fewer|both|twice|half|another|different|other than)\b|[+*/=−<>]/iu;

// Match the denominator against the current question, not a subject or
// example from a particular course. A request about the unit itself is
// different from asking for the amount supplied by one unit.
function singleUnits(s: string) {
  const found = new Set<string>();
  for (const [, unit] of s.matchAll(
    /\b(?:(?:each|every|one|a)\s+single|each|every|one|per|single|1)\s+([a-z]+)\b/gu,
  ))
    found.add(unit);
  for (const [, unit] of s.matchAll(
    /(?:每(?:一)?|一|1)([\p{Script=Han}]{1,4})/gu,
  )) {
    for (let i = 1; i <= unit.length; i++) found.add(unit.slice(0, i));
  }
  return found;
}
export function smallerScope(previous: string, candidate: string) {
  const asked = normal(previous)
    .split(/[.!。]\s*/u)
    .at(-1)!;
  const next = normal(candidate)
    .split(/[.!。]\s*/u)
    .at(-1)!;
  if (!quantity.test(asked) || !quantity.test(next) || shift.test(next))
    return false;
  for (const [, n, unit] of asked.matchAll(/\b(\d+)\s+([a-z]+?)s?\b/gu)) {
    if (
      Number(n) > 1 &&
      !singleUnits(asked.replace(/\bper\b/gu, '')).has(unit) &&
      singleUnits(next).has(unit)
    )
      return true;
  }
  return (
    /(?:总共|一共|合计|整体|\b(?:all|total|whole|entire)\b)/u.test(asked) &&
    /(?:一[行排个组份]|\b(?:one|single|each)\b)/u.test(next)
  );
}
function singleAmount(previous: string, candidate: string, known: string) {
  const last = (s: string) =>
    s
      .split(/(?:[。!]|[.]\s+)/u)
      .at(-1)!
      .trim();
  const asked = last(previous);
  const next = last(candidate);
  // A rate in the givens alone does not make a total or a definition
  // a unit-amount question. Retain an explicit single-period focus.
  const perItem =
    /(?:\b(?:one|each|every|single|1)\s+\w+|每(?:一)?[\p{Script=Han}]|一[\p{Script=Han}])/u;
  const asksAmount = (s: string) =>
    quantity.test(s) ||
    /\b(?:distance|amount|cost|price|mass|volume|length|quantity|weight)\b.{0,60}\b(?:each|every|one|single)\b/u.test(
      s,
    );
  if (
    !perItem.test(asked) ||
    shift.test(asked) ||
    (!asksAmount(asked) &&
      !/\b(?:about|in|for) (?:each|every|one|a single)\b/u.test(asked)) ||
    !asksAmount(next) ||
    !perItem.test(next) ||
    focus.test(next) ||
    shift.test(next)
  )
    return false;
  const a = singleUnits(asked.replace(/\bper\b/gu, '')),
    b = singleUnits(next.replace(/\bper\b/gu, ''));
  for (const [, latin, han] of known.matchAll(
    /\bper\s+([a-z]+)\b|每(?:一)?([\p{Script=Han}]{1,4})/gu,
  )) {
    if (latin && a.has(latin) && b.has(latin)) return true;
    if (han)
      for (let i = Math.min(4, han.length); i > 0; i--) {
        const unit = han.slice(0, i);
        if (a.has(unit) && b.has(unit) && (i > 1 || !/[小公千毫]/u.test(unit)))
          return true;
      }
  }
  return false;
}
// Substituting labels inside an otherwise unchanged question is not
// scaffolding. Keep changed constraints and explanation requests distinct.
function sameSubstitution(a: string, b: string) {
  const frame = (s: string) => {
    const unit = /\bper\s+([a-z]+)\b/u.exec(s)?.[1];
    if (!unit || !/\d/u.test(s)) return;
    const last = s.split(/[.!]\s+/u).at(-1)!;
    if (
      !new RegExp('\\b(?:one|each|single|1) ' + unit + '\\b', 'u').test(last) ||
      shift.test(last) ||
      focus.test(last)
    )
      return;
    return compact(last.replace(new RegExp('\\b' + unit + '\\b', 'gu'), '#'));
  };
  const original = frame(a);
  return !!original && original === frame(b);
}
function measures(s: string) {
  return Array.from(
    s.matchAll(/\d+(?:\.\d+)?\s*(?:[a-z]+|[\p{Script=Han}])?/gu),
    (m) => m[0].replace(/\s/g, ''),
  );
}
function countSubject(s: string) {
  const after = s.match(
    /\bhow many\s+(?:\d+(?:\.\d+)?\s*[a-z]+\s+)?([a-z]+)/u,
  )?.[1];
  if (
    after &&
    !/^(?:can|would|could|will|are|of|do|fit|there|should)$/u.test(after)
  )
    return after;
  return (
    s.match(/\d+(?:\.\d+)?\s*[a-z]+\s+([a-z]+s)\b/u)?.[1] ??
    s.match(
      /(?:多少|几)(?:个|台|张|条|枚|块|只|根)?([\p{Script=Han}]{1,3})/u,
    )?.[1]
  );
}
// Match a linear packing task by the size of the item and the selected
// span. Dimensions of the surrounding object may be omitted on a retry.
function linearCount(text: string) {
  if (
    !/\bhow many\b/u.test(text) ||
    /\b(?:gaps?|spaces?|margin|apart|overlap|reserved|offset|between|every|each|per|rows?|columns?|diagonal(?:ly)?|excluding|separated|spaced|if only|check|verify|prove|test|estimate|instead|reason|how (?:can|would|could|do))\b/u.test(
      text,
    )
  )
    return;
  const task = text.replace(
    /\b\d+(?:\.\d+)?\s*([a-z]+)\s+(?:by|x|×)\s+\d+(?:\.\d+)?\s*\1\b/gu,
    '',
  );
  if (measures(task).length !== 2) return;
  const item = text.match(/\b(\d+(?:\.\d+)?)\s*([a-z]+)\s+([a-z]+s)\b/u);
  const span = text.match(
    /\b(?:along|across)\s+(?:(?:one of|the|a|an|that|single)\s+)*(\d+(?:\.\d+)?)\s*([a-z]+)\s+([a-z]+?)s?\b/u,
  );
  if (!item || !span || item[2] !== span[2]) return;
  const requested = task.match(/\bhow many (?:([a-z]+) )?fit\b/u);
  if (!requested || (requested[1] && requested[1] !== item[3])) return;
  return [item[1], item[2], item[3], span[1], span[3]].join('|');
}
function sameCount(a: string, b: string) {
  if (!quantity.test(a) || !quantity.test(b) || focus.test(b)) return false;
  if (!shift.test(a) && !shift.test(b) && !focus.test(a)) {
    const task = linearCount(a);
    if (task && task === linearCount(b)) return true;
  }
  const m = measures(a),
    n = measures(b);
  // Compare the same constrained count. A changed denominator, dimension,
  // sign, scope or requested justification is not a paraphrase.
  if (
    m.length < 2 ||
    m.join('|') !== n.join('|') ||
    shift.test(a) ||
    shift.test(b)
  )
    return false;
  const subject = countSubject(a);
  if (!subject || subject !== countSubject(b)) return false;
  // Do not collapse a change to a conditional, restricted count.
  if (
    /\b(?:if|when|provided|assuming|with|unless)\b|如果|假设|当/u.test(b) &&
    !b.startsWith(a.split(/[,，]/u)[0] + ',')
  )
    return false;
  const qualifiers = [
    /\b(?:row|line|end to end|along|across)\b|一[排行]|沿着/u,
    /\bcolumn\b|一列/u,
    /\b(?:each|every|per)\b|每/u,
  ];
  return qualifiers.every((r) => r.test(a) === r.test(b));
}
// Punctuation normalisation is lossy for signs, decimal points and variables.
export function changedNotation(previous: string, candidate: string) {
  const identifiers = (s: string) =>
    s
      .normalize('NFKC')
      .match(/(?:[-+−]?\d+(?:[.,]\d+)?|\b[A-Za-z]\b)/gu)
      ?.join('|');
  return (
    compact(previous) === compact(candidate) &&
    identifiers(previous) !== identifiers(candidate)
  );
}
export function changedRestriction(a: string, b: string) {
  const restriction = (s: string) =>
    normal(s)
      .match(
        /(?:\b(?:unless|provided|assuming|except|excluding|only if|if|when)\b|如果|假设|除非)[^,，?？.]+/gu,
      )
      ?.filter(
        (x) =>
          !/^if (?:you|we) (?:put|lay|place|line|arrange|set|cover)\b/u.test(x),
      )
      .join('|');
  return (restriction(a) ?? '') !== (restriction(b) ?? '');
}
export function compareProbe({
  previous,
  candidate,
  known,
  contribution,
  help,
}: ProbeContext): 'repeated' | 'distinct' | 'uncertain' {
  const a = normal(previous),
    b = normal(candidate);
  if (!a || !b) return 'uncertain';
  if (smallerScope(a, b)) return 'distinct';
  if (changedNotation(previous, candidate)) return 'distinct';
  const stem = (s: string) =>
    s
      .split(/(?:[。!]|[.]\s+)/u)
      .slice(0, -1)
      .map(compact)
      .join('|');
  if (
    compact(a) === compact(b) ||
    (stem(a) === stem(b) && taskKey(a) === taskKey(b))
  )
    return 'repeated';
  const given = normal(known);
  // A new referent is legitimate for open discussion. Merely changing
  // a label in the same quantitative exercise with shared givens does
  // not simplify the calculation for a learner requesting help.
  if (help && !contribution?.trim() && quantity.test(b)) {
    const current = a.split(/[。!]|[.]\s+/u).at(-1)!;
    if (
      /\b(?:each|both|same)\b|各自|均为|相同|都是/u.test(a) &&
      measures(a).length >= 2 &&
      measures(current).join('|') === measures(b).join('|') &&
      countSubject(current) &&
      countSubject(current) === countSubject(b) &&
      !shift.test(b) &&
      !focus.test(b) &&
      !changedRestriction(current, b)
    ) {
      const lhs = current.split(/\s+/u),
        rhs = b.split(/\s+/u);
      if (
        lhs.length === rhs.length &&
        lhs.filter((w, i) => w !== rhs[i]).length === 1
      )
        return 'repeated';
    }
  }
  if (
    contribution?.trim() &&
    compact(b).includes(compact(contribution)) &&
    !compact(a).includes(compact(contribution))
  )
    return 'distinct';
  if (
    changedRestriction(a, b) &&
    !(help && !contribution?.trim() && singleAmount(a, b, given))
  )
    return 'uncertain';
  if (sameCount(a, b))
    return changedObject(a, b, given) ? 'distinct' : 'repeated';
  const before = probeFocus(a, given),
    after = probeFocus(b, given);
  if (
    help &&
    !contribution?.trim() &&
    (singleAmount(a, b, given) || sameSubstitution(a, b))
  )
    return 'repeated';
  if (after.task && before.task && after.task !== before.task)
    return 'distinct';
  if (
    after.topics.some((t) => !before.topics.includes(t)) ||
    changedObject(a, b, given)
  )
    return 'distinct';
  if (!before.task || before.task !== after.task) return 'uncertain';
  if (
    shift.test(a) !== shift.test(b) ||
    measures(a).join('|') !== measures(b).join('|')
  )
    return 'uncertain';
  const content = (s: string) =>
    Array.from(words.segment(s), (w) => w.segment).filter(
      (w) =>
        /[\p{L}\d]/u.test(w) &&
        !questionWords.test(w) &&
        !tasks.some(([, r]) => r.test(w)),
    );
  const x = content(a),
    y = content(b);
  if (x.length && x.join('|') === y.join('|')) return 'repeated';
  return 'uncertain';
}
