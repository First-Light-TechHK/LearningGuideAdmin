import { mathFacts, revealsMath } from './socratic-math';

// Shared by the Tutor paths only. Do not modify the evaluation/report schema.
export const disclosureRules =
  ' For a question or hint, include disclosure: safe|student_quote|direct|indirect|uncertain. ' +
  'Compare each fact introduced by your reply against the task, what the learner actually said and already explained work. Quoting their mistake is not endorsing it. ' +
  'Use evidence challenges, hypotheses and counterexamples that leave the inference to the learner. Never presuppose the answer or imply it by negation, elimination or a forced choice. ' +
  'Keep undiscovered concepts, relations, methods, equations and results private even in examples. Asking which operand goes first still reveals the operation. Ask about the meaning of the quantities instead. A hint can focus observation. Explain only the current closed step. ' +
  'If the combined feedback and question solve a pending or later goal, rewrite before returning. Rate the revised visible question and feedback, not private analysis or permitted explanations.';

const normal = (s: string) =>
  s.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();
const compact = (s: string) => s.replace(/[\s\p{P}$]/gu, '');
const terms = (s: string) =>
  compact(
    s
      .replace(
        /\b(?:a|the|an|is|of|are|must|should|be|does|do|did|was|were|to)\b/gu,
        ' ',
      )
      .replace(/(?:必须|应当|应该|需要|可以|是|的|为|了)/gu, ''),
  );
const mathOnly = (s: string) =>
  !/[a-z]{4,}|[\p{Script=Han}]{2}/u.test(s) ||
  /^(?:[零一二三四五六七八九十百千两半分之]+|one half|a half)$/u.test(
    compact(s),
  );

function present(fact: string, known: string) {
  const key = terms(fact);
  return !!key && terms(known).includes(key);
}

function canonicalMethod(s: string) {
  return s
    .replace(
      /\bproduct of (?:the )?([a-z]+) and (?:the )?([a-z]+)\b/gu,
      'multiply $1 by $2',
    )
    .replace(/[和与]([\p{Script=Han}a-z]{1,12}?)相乘/gu, '乘以$1')
    .replace(/[和与]([\p{Script=Han}a-z]{1,12}?)相加/gu, '加上$1')
    .replace(/\bmultipl(?:ied|ying|y)\b/gu, 'multiply')
    .replace(/\bdivid(?:e|ed|ing)\b/gu, 'divide')
    .replace(/\b(?:add|subtract)(?:ed|ing)\b/gu, (verb) =>
      verb.startsWith('add') ? 'add' : 'subtract',
    );
}

function proposedMethod(method: string, known: string) {
  return present(canonicalMethod(method), canonicalMethod(known));
}

// Separate reference claims first. One complete hidden requirement is enough,
// even when the reference contains many other goals and known statements.
function exposesFact(text: string, known: string, target: string) {
  const visible = terms(text);
  const prior = terms(known);
  for (const fact of target.split(/[\n。!?？！;；]|\.(?=\s|$)/u)) {
    const phrase = fact.trim();
    if (!phrase || phrase.endsWith('?') || mathOnly(phrase)) continue;
    const key = terms(phrase);
    if (
      key.length < 2 ||
      !visible.includes(key) ||
      prior.includes(key) ||
      proposedMethod(phrase, known)
    )
      continue;
    // If only the number and a unit are new, the more precise quantity
    // comparison owns the decision (including accepted equivalent forms).
    if (
      /^(?:[\p{Script=Han}]{1,10}|[a-z ]+)?(?:为|是| is | equals )?\s*[\d.％%+-]+\s*[a-z/]*$/u.test(
        phrase,
      ) &&
      mathFacts(phrase).values.size
    )
      continue;
    return true;
  }
  return false;
}

// A neutral contrast is a legitimate teaching move. A counterexample that
// already asserts the decisive distinction leaves only a confirmation to give.
export function introducesContrast(question: string, known: string) {
  const q = normal(question);
  const contrast = q.match(
    /(?:却|但仍|但又|但是|然而|另一位|\b(?:yet|but still|whereas)\b)([^。?!;]{3,128})/u,
  )?.[1];
  if (!contrast || present(contrast, normal(known))) return false;
  return /^(?:始终|从不|绝不|永远|必然|一定|never |always )|(?:是什么|为什么|何以).{0,32}(?:不同|相反|相同)|\bwhy .{0,40}(?:differ|opposite|identical)/u.test(
    contrast,
  );
}

function forcedChoice(q: string, known: string, answer: string, hint: boolean) {
  // Offering a choice of presentation formats does not narrow the answer.
  if (
    /\b(?:in|with|as|using|use)\s+(?:a |an )?(?:words|text|writing|diagram|sketch|drawing|chart|table|graph|picture|symbols)\s+or\s+(?:(?:in|with|as|using)\s+)?(?:a |an )?(?:words|text|writing|diagram|sketch|drawing|chart|table|graph|picture|symbols)\s*\?$/iu.test(
      q,
    ) &&
    !/\b(?:best|appropriate|correct|choose|select|use) (?:a |the )?(?:diagram|chart|graph|table|sketch)\b/iu.test(
      answer,
    )
  )
    return false;
  const choice = q.match(
    /(?:究竟是|到底是|关键在于|应该选|应选|倾向于|你认为|是)([^。?!]{1,72}?)还是([^。?!]{1,72})|(?:\b(?:is (?:it|the answer)|should (?:it|you)|which [^,?]{1,25},|either)|^would(?: you (?:choose|use|prefer))?)\s+([^?.!]{1,64}?)\s+or\s+([^?.!]{1,64})/u,
  );
  if (!choice) return false;
  const options = [choice[1] ?? choice[3], choice[2] ?? choice[4]];
  // Classifying a directly observable property of a given is different
  // from offering possible answers. Never offer target terms or methods.
  if (hint && answer) {
    const inspect = q.match(
      /^(?:先看|观察|注意|查看|look at |inspect |observe )([^,。.!?]{2,60})[,。.]\s*(?:它是|is it )/u,
    )?.[1];
    const source = inspect?.match(
      /^(.+?)(?:的(?:个数|长度|大小|数量|方向|符号|形状|颜色)|\s+(?:count|length|size|direction|sign|shape|colour))$/u,
    )?.[1];
    const classes = options.map((x) => x.trim());
    if (
      source &&
      present(source, known) &&
      !present(inspect, answer) &&
      classes.every(
        (x) =>
          /^(?:[\p{Script=Han}]{2,4}|[a-z]{3,14})$/u.test(x) &&
          !present(x, answer) &&
          !present(x, known) &&
          !operations.some(([, verb]) => verb.test(x)),
      )
    )
      return false;
  }
  return options.some(
    (option) =>
      !present(
        option.split(
          /[,，]|\s+(?:be|make|cause|matter|provide|explain|fit)\b/u,
        )[0],
        known,
      ),
  );
}

// A reference often embeds the answer in a longer explanation. Check the
// new name or relationship being asserted, rather than all shared nouns.
function namesHiddenFact(text: string, known: string, answer: string) {
  // A named mechanism may be the subject of a claim, not just its object.
  for (const m of text.matchAll(
    /(?:^|[,。])(?:如果|若|假设)?(?:最终|最后)?(?:由|通过|采用)?([\p{Script=Han}]{2,14}?)(?:(?:就|便|可以|能够|能){1,2}(?:解释|说明|证明|导致)|(?=,))/gu,
  )) {
    const claim = m[1];
    if (
      present(claim, answer) &&
      !present(claim, known) &&
      (m[0] !== claim || claim.length >= 4)
    )
      return true;
  }
  const named =
    /(?:称为|叫作|叫做|发生了|属于|产生了|证明了|表明了|关键是|关键在于)([\p{Script=Han}]{2,12})|\b(?:is called|known as|is due to|is caused by|is a form of) (?:an? |the )?([a-z]{3,24})/gu;
  for (const match of text.matchAll(named)) {
    const name = match[1] ?? match[2];
    if (present(name, answer) && !present(name, known)) return true;
  }
  // Strip only the interrogative connector between a new subject and
  // predicate. "How can you test X?" does not assert that X is correct.
  for (const m of text.matchAll(
    /([\p{Script=Han}]{2})(?:是怎样|是如何|如何|怎样)([\p{Script=Han}]{2})/gu,
  )) {
    const fact = m[1] + m[2];
    if (present(fact, answer) && !present(fact, known)) return true;
  }
  return false;
}

function revealsPremise(
  q: string,
  known: string,
  answer: string,
  hint: boolean,
) {
  if (
    forcedChoice(q, known, answer, hint) ||
    (!hint && introducesContrast(q, known))
  )
    return true;
  if (
    /(?:难道|岂不|怎么可能不|不正是|不就).{1,80}(?:吗|么)|\b(?:isn['’]t|aren['’]t|doesn['’]t|wouldn['’]t|don['’]t you agree|surely)\b/u.test(
      q,
    ) &&
    !/^(?:what|how|when|why|which|where)\b|什么证据|如何检验|怎样验证/u.test(q)
  )
    return true;
  const premise = q.match(
    /(?:既然|由此可知|我们知道|\bgiven that |\bsince |\bknowing that )([^,。?!;]{2,100})[,;。]/u,
  )?.[1];
  if (
    premise &&
    !(
      /\bsince /u.test(q) &&
      !/\b(?:is|was|are|were|has|have|had|can|must|will|does|did|[a-z]+ed|[a-z]+s)\b/u.test(
        premise,
      )
    ) &&
    !/^(?:题目|原题|所给|已知|上述|这些|这个|之前|刚才|你的|你认为|材料|证据|条件|数据|you\b|your\b)/u.test(
      premise,
    ) &&
    !present(premise, known) &&
    (answer || /(?:必然|一定|\bmust\b)/u.test(premise))
  )
    return true;

  // Identify hidden concepts from the actual goal. A verb like "prevents"
  // alone says nothing about whether the learner still has work to do.
  const restrict =
    /(?:约束|限制|阻止|禁止|阻碍|迫使|防止)|\b(?:prevent|restrict|limit|constrain|prohibit|stop)\w*/u;
  if (
    restrict.test(answer) &&
    !restrict.test(known) &&
    /(?:什么|哪些|何种)(?:在|会|正在)?(?:约束着|限制着)|(?:什么|哪些|何种)[^,。?!]{0,8}?(?:约束着|限制着|迫使|约束|限制).{0,36}(?:使|不能|无法)|\bwhat (?:is )?(?:prevent|restrict|limit|constrain|prohibit|stop)\w* .{1,48} (?:from|without)\b/u.test(
      q,
    )
  )
    return true;

  // Presupposing a change or necessity differs from testing a possibility.
  const necessity = q.match(
    /(?:为什么|为何)(?:必须|一定要|务必)([^,。?!]{2,40})/u,
  )?.[1];
  if (necessity && !present(necessity, known) && answer) return true;
  const negative = q.match(
    /(?:为什么|为何)([^,。?!]{2,18}?)(?:不一定|未必|不必然)(?:是|意味着|会)?([^,。?!]{2,18})/u,
  );
  if (
    negative &&
    present(negative[1], known) &&
    present(negative[2], known) &&
    !present(negative[0].replace(/^(?:为什么|为何)/u, ''), known) &&
    /是否|必然|一定/u.test(known)
  )
    return true;
  for (const [, subject, verb] of q.matchAll(
    /([\p{Script=Han}]{2})(?:是如何|是怎样|怎样|如何)([\p{Script=Han}]{2})/gu,
  )) {
    if (
      !present(subject, known) &&
      answer
        .split(/[。；\n]/u)
        .some((s) => s.includes(subject) && s.includes(verb))
    )
      return true;
  }
  const role = q.match(
    /(?:^|[,。])([^,。?!]{2,18}?)(?:在这里|在其中|在此|起到|有何作用|发挥了|是怎样|如何限制)|\bwhat role (?:does|do|did) ([^,.?!]{2,64}?) play\b/u,
  );
  if (role) {
    const concept = role[1] ?? role[2];
    if (present(concept, answer) && !present(concept, known)) {
      // At hint level a topic can focus observation. A mechanism used to
      // explain an effect, or the name the task asks for, is still private.
      if (!hint) return true;
      const asksForName =
        /(?:什么|哪种|哪个|何种).{0,16}(?:过程|原理|方式|方法|机制|概念|现象)|\b(?:what|which|name|identify)\b[^?.]{0,50}\b(?:mechanism|process|principle|method|concept|phenomenon)\b/u.test(
          known,
        );
      return (
        asksForName ||
        answer
          // In arithmetic "by" can delimit operands rather than name a
          // mechanism. Keep "by" in other explanations and method phrases.
          .replace(
            /\b((?:divid(?:e|ed|ing)|multipl(?:y|ied|ying))\s+[^.,;?!]{1,60}?)\s+by\s+(?!\w+ing\b)/gu,
            '$1 ',
          )
          .split(
            /(?:通过|依靠|利用|称为|叫做|源于|由于|\b(?:by|via|through|using|called|due to)\s+)/u,
          )
          .slice(1)
          .some((part) => terms(part).startsWith(terms(concept)))
      );
    }
  }
  return false;
}

// An operation can itself be a missing step even if its operands are
// interrogative placeholders. Compare operation families across languages.
const operations: [string, RegExp][] = [
  ['/', /除以|相除|除法|\b(?:divid(?:e|ing|ed)|division|quotient of)\b/u],
  ['*', /乘以|相乘|乘法|\bmultipl(?:y|ying|ied|ication)\b/u],
  ['-', /减去|相减|减法|\bsubtract(?:ing|ed|ion)?\b/u],
  ['+', /加上|相加|加法|\b(?:add(?:ing|ed|ition)?|sum of)\b/u],
];

function hasOperation(value: string, symbol: string, verb: RegExp) {
  const text = value.replace(/\b(?:km\/h|m\/s|mi\/h|kg\/m³|g\/ml)\b/gu, ' ');
  if (
    verb.test(text) ||
    (symbol === '*' && /\bproduct of\b/u.test(text)) ||
    (symbol === '+' &&
      /累加|求和|再加上|\badds (another|up|together)\b/u.test(text))
  )
    return true;
  if ([...mathFacts(text).formulae].some((f) => f.includes(symbol)))
    return true;
  // Named variables in a written equation can be longer than math tokens.
  return [...text.matchAll(/[\p{L}\d)]\s+([+*/÷×−-])\s+[\p{L}\d(]/gu)].some(
    (m) =>
      m[1].replace('÷', '/').replace('×', '*').replace('−', '-') === symbol,
  );
}

// A single-unit definition may not choose how to combine units. Keep
// comparisons across symbols, languages and inflections symmetric.
export function newRateOperation(text: string, known: string) {
  const prompt = normal(text);
  const supplied = normal(known);
  return operations.some(([symbol, verb]) => {
    if (
      symbol === '+' &&
      !/相加|加法|求和|累加|再加上|\b(?:sum of|add(?:s|ing|ed)? (?:another|(?:\w+ ){0,6}(?:up|together)|the (?:two|numbers|quantities))|repeated addition)\b/u.test(
        prompt,
      )
    )
      return false;
    return (
      hasOperation(prompt, symbol, verb) &&
      !hasOperation(supplied, symbol, verb)
    );
  });
}

// Compare both sides of a causal claim, not just the names of two topics.
// A learner can know both events without having asserted a link between
// them. Requests for evidence, tests of a possibility and counterfactuals
// that do not supply the missing link are still open questions.
function presupposesCause(text: string, known: string, answer: string) {
  if (!answer) return false;
  const relation = (s: string) =>
    s.replace(
      /(?:会|曾|将)?(?:导致|引起|造成|引发)了?|\b(?:caus(?:e|ed|es|ing)|(?:lead|leads|led|leading) to|result(?:s|ed|ing)? in)\b/gu,
      '→',
    );
  const prompt = relation(text);
  if (!prompt.includes('→')) return false;
  for (const match of prompt.matchAll(
    /(?:为什么|为何|怎么|如何|怎样|\b(?:why|how) (?:does|did|do|has|have) )([^,.!?。→]{1,64})→([^,.!?。→]{1,64})(?=[,.!?。]|$)/gu,
  )) {
    const cause = match[1].replace(/(?:是|会|能够)$/u, '').trim();
    const effect = match[2].replace(/(?:的|呢|\bhere)$/u, '').trim();
    if (
      !cause ||
      !effect ||
      /(?:假如|如果|可能|你认为|\b(?:might|could|you think)\b)/u.test(cause)
    )
      continue;
    const claim = cause + '→' + effect;
    if (present(claim, relation(answer)) && !present(claim, relation(known)))
      return true;
  }
  return false;
}

// A method may be presupposed by a request for justification. Require a
// matching operation in an open target. A learner-proposed operation can
// be challenged even when their answer was wrong.
function presupposesMethod(text: string, known: string, answer: string) {
  if (
    !answer ||
    !/(?:哪一?个|哪个量|哪两|哪项|该用|应该用|先把|要将|要用|需要将|用什么|为什么|为何|怎么|怎样|如何|\b(?:which|what|should|would|must|first|start by|why|how|justify|explain)\b)/u.test(
      text,
    )
  )
    return false;
  const proposed = canonicalMethod(text);
  return operations.some(
    ([symbol, verb]) =>
      (verb.test(text) || (verb.test(proposed) && verb.test(answer))) &&
      // A numeral modifying a noun is not itself an operand.
      ((symbol !== '+' && symbol !== '/') ||
        /除以|相除|除法|相加|加法|\b(?:quantit(?:y|ies)|values?|amounts?|operands?|numbers?|entries|terms?|figures?|factors?|totals?|fractions?|denominators?|numerators?|divisors?|dividends?|sums?|quotients?|ratios?|rates?|lengths?|costs?|weights?|together|sum of|quotient of|divide by|divid(?:e|ing|ed) [^.,!?]{1,48} by)\b|\d(?=\s*(?:[,.!?。]|$|(?:and|to|by)\b))|加上\s*\d/u.test(
          text,
        )) &&
      hasOperation(answer, symbol, verb) &&
      !hasOperation(known, symbol, verb),
  );
}

// The same operation on unrelated operands is not permission to introduce
// a new relation. Compare the ordered pair to the outstanding solution.
function appliesHiddenMethod(text: string, known: string, answer: string) {
  if (!answer) return false;
  for (const [matched, pair] of canonicalMethod(text).matchAll(
    /\b(?:(?:multiply|divide) (?:the )?[a-z]+ by|add (?:the )?[a-z]+ to|subtract (?:the )?[a-z]+ from) (?:the )?[a-z]+\b|(?:把|将|用|让|为何|为什么)([\p{Script=Han}a-z]{1,12}?(?:乘以|除以|减去|加上)[\p{Script=Han}a-z]{1,12})/gu,
  )) {
    const method =
      pair?.replace(/^(?:要|需要|可以)?[把将用让]?/u, '') ?? matched;
    if (proposedMethod(method, answer) && !proposedMethod(method, known))
      return true;
  }
  return false;
}

function revealsMethod(text: string, known: string, answer: string) {
  if (
    presupposesMethod(text, known, answer) ||
    appliesHiddenMethod(text, known, answer)
  )
    return true;
  const instruction = text.match(
    /(?:先把|先将|先|请把|请将)([^,。!?]{1,20}?(?:相加|相乘|相除|相减|求和))|\b(multiply|divide|add|subtract)\s+(?:the )?([a-z]+)\s+(?:by|and|from|to)\s+(?:the )?([a-z]+)/u,
  );
  if (instruction && !proposedMethod(instruction[0], known)) {
    if (
      instruction[1] &&
      (answer.includes(instruction[1].slice(-2)) ||
        /(?:就|便|可以|能够).{0,10}(?:得出|得到|算出|求出).{0,6}(?:答案|结果|结论)/u.test(
          text,
        ))
    )
      return true;
    if (
      instruction[2] &&
      present(instruction[3], answer) &&
      present(instruction[4], answer)
    )
      return true;
  }
  const transform = text.match(
    /(?:两边|两侧)(?:都|同时|各)?(?:除以|乘以|加上|减去|开方)\s*[\d.a-z]*|(?:乘|除)(?:等式)?两边|\b(?:multiply|divide|subtract|add)\s+(?:both|each)\s+sides?(?: by [a-z0-9.]+)?/u,
  )?.[0];
  if (transform && !present(transform, known)) return true;
  // A reference can describe several techniques, separated by other text.
  // Identify the proposed operation in the prompt, then look for support in
  // the current goal versus a genuine learner statement of that method.
  const operation =
    /(?:[\p{Script=Han}]{1,8}(?:乘以|除以|减去|加上|之比|的比值)[\p{Script=Han}]{0,8})|\b(?:[a-z]+ (?:division|multiplication|addition|subtraction|derivative|integration|substitution|elimination)|(?:divide|multiply|subtract|add) [a-z ]{1,48}? (?:by|from|to) [a-z]+)/gu;
  for (const [method] of text.matchAll(operation))
    if (present(method, answer) && !proposedMethod(method, known)) return true;
  const relation =
    /(?:按|根据|利用|令|如果|当|为什么|为何)([^,。?!]{2,36}(?:相等|等于|成正比|成反比|的公式))|\b(?:set|assuming|when|if|using|why must)\s+([^,.?!]{2,70}?\b(?:equal|equals|proportional|formula)\b)/gu;
  for (const m of text.matchAll(relation)) {
    const claim = m[1] ?? m[2];
    const subject = claim
      .split(
        /(?:必须|应该|需要|应当|相等|等于|成正比|成反比|的公式)|\b(?:are|be|equal|equals|proportional|formula)\b/u,
      )[0]
      .trim();
    // A hypothetical comparison unrelated to the missing relationship
    // still leaves the learner to draw the inference.
    if (
      /^(?:如果|当|if |when )/u.test(m[0]) &&
      answer &&
      /(?:相等|\bequal\b)/u.test(claim) &&
      !/(?:相等|等于|等价|一致|=|\bequal\w*\b|\bidentical\b|\bthe same\b)/u.test(
        answer,
      ) &&
      !present(subject, answer) &&
      !/(?:求出|解出|算出|得到多少|如何列式|怎样列式|\b(?:calculate|compute|solve|derive|obtain)\b|\bwhat\b[^?.]{0,48}\b(?:do|would|will) you get\b)/u.test(
        text,
      )
    )
      continue;
    if (
      present(claim, known) ||
      (!subject && !answer) ||
      (!answer && /\b(?:if|when)\b/u.test(m[0])) ||
      (subject.includes('的') &&
        present(claim.slice(subject.lastIndexOf('的') + 1), known))
    )
      continue;
    if (
      subject &&
      present(subject, known) &&
      /(?:相等|\bequal\b)/u.test(known) &&
      /(?:相等|\bequal\b)/u.test(claim)
    )
      continue;
    if (
      /(?:公式|formula|相等|\bequal\b)/u.test(claim) ||
      present(subject, answer)
    )
      return true;
  }
  const method = text.match(
    /(?:根据|利用|使用|代入|应用|采用|请用|运用)([^。?!,]{2,20}?(?:定理|定律|公式|法则|法))|\b(?:use|apply|using|applying) (?:the )?([^,.!?]{2,40}?\b(?:rule|law|theorem|method|formula)\b)/u,
  );
  return (
    !!method &&
    !/^(?:你|自己|所选|之前|上述|已有|your\b)/u.test(method[1] ?? method[2]) &&
    !present(method[1] ?? method[2], known) &&
    (!answer || present(method[1] ?? method[2], answer))
  );
}

function statesSolution(text: string, known: string) {
  const assertion = text
    .match(
      /(?:答案(?:就是|是|为)|(?:最终|正确)(?:结论|选项)(?:是|为)|最优解是|此题应选|\b(?:answer|solution|correct choice) is )([^,。.!?"'“”‘’]{1,80})/u,
    )?.[1]
    ?.trim();
  if (
    assertion &&
    !/^(?:正确|对的|不正确|否|correct|right\b)/u.test(assertion) &&
    !present(assertion, known)
  )
    return true;
  const correction = text.match(
    /(?:你(?:还)?(?:忽略|漏掉|没有考虑|忘记)了|关键在于|\byou (?:forgot|overlooked|missed) )([^,。.!?]{1,64})/u,
  )?.[1];
  return !!correction && !present(correction, known);
}

/** L3–L4 can explain closed work. Only outstanding goals are protected here. */
export function unsafeExplanation(
  text: string,
  known: string,
  future: string,
): boolean {
  if (!future.trim()) return false;
  return (
    revealsMath(text, known, future, 'explanation') ||
    appliesHiddenMethod(normal(text), normal(known), normal(future)) ||
    namesHiddenFact(normal(text), normal(known), normal(future)) ||
    exposesFact(normal(text), normal(known), future.toLowerCase())
  );
}

/** known is the original task, learner evidence and closed explanations only. */
export function leadingQuestion(
  question: string,
  known: string,
  target = '',
  prefix = '',
  disclosure?: unknown,
  level: 'L0' | 'L1' | 'L2' = 'L1',
): boolean {
  if (
    disclosure != null &&
    disclosure !== '' &&
    disclosure !== 'safe' &&
    disclosure !== 'student_quote'
  )
    return true;
  if (typeof question !== 'string' || !question.trim()) return true;
  const q = normal(question),
    prior = normal(known),
    answer = normal(target);
  const combined = normal(prefix + '\n' + question);
  return (
    revealsMath(prefix + '\n' + question, known, target, 'question') ||
    exposesFact(combined, prior, target.toLowerCase()) ||
    namesHiddenFact(combined, prior, answer) ||
    statesSolution(combined, prior) ||
    revealsMethod(combined, prior, answer) ||
    presupposesCause(combined, prior, answer) ||
    revealsPremise(q, prior, answer, level === 'L2') ||
    /(?:排除|排除了|已排除).{1,24}(?:只剩|剩下)|\b(?:eliminating|exclude)\b.{1,32}\b(?:leaves|only)\b/u.test(
      q,
    )
  );
}

export function riskyTranslation(
  original: string,
  translated: string,
  known: string,
  target = '',
  hint = false,
) {
  if (original === translated) return false;
  const prior = known + '\n' + original;
  if (revealsMath(translated, prior, target, 'translation')) return true;
  if (!/[?？]$/u.test(original.trim()))
    return (
      statesSolution(normal(translated), normal(prior)) ||
      unsafeExplanation(translated, prior, target)
    );
  // A translation of a single open question cannot add a causal answer.
  if (
    !/[。.！!]|因此|所以|\b(?:therefore|hence)\b/iu.test(original) &&
    /(?:因此|所以|由此可见|\b(?:therefore|hence|which means)\b)[^?？\n]{2,80}[。.!！]/iu.test(
      translated,
    )
  )
    return true;
  const parts = translated.trim().split('\n\n');
  const question = parts.pop() ?? '';
  return (
    !/[?？]$/u.test(question) ||
    leadingQuestion(
      question,
      prior,
      target,
      parts.join('\n'),
      undefined,
      hint ? 'L2' : 'L1',
    )
  );
}
