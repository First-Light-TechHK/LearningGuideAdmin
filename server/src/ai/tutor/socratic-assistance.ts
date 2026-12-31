import { compareProbe, type ProbeContext } from './socratic-probe';

export const clueRule =
  ' Point to one given feature the learner can inspect before answering. For a quantity per unit, ask them to identify the unit or the meaning of the notation before asking for a quantity. Do not merely change names, values or wording.';

// Compare the visible question with the pending task before deciding
// whether a new clue was delivered. Neutral checks never spend a hint.
export function assessClue(context: ProbeContext) {
  const { candidate, known, help } = context;
  const change = compareProbe(context);
  if (change === 'repeated') return 'repeat';
  if (!suppliesHint(candidate, known)) return 'neutral';
  if (
    help &&
    (!specificHint(candidate) ||
      (change === 'uncertain' && !concreteFocus(candidate)))
  )
    return 'neutral';
  return 'clue';
}

function concreteFocus(question: string) {
  if (
    /^(?:what (?:can|should|would|could|will) (?:you|we) (?:do|try|consider|say)(?: next| first| now)?|(?:你|我们)?(?:现在|接下来|下一步)?(?:能|应该|可以)?(?:做|想|尝试)什么)[?？]?$/iu.test(
      question.trim(),
    )
  )
    return false;
  return /[\p{N}“「"]|[哪何]|(?:先|看|条件|单位|比较|观察|例子|方向|线索|图|第一|一个)|\b(?:which|what|one|first|part|given|unit|look|consider|compare|example|picture|focus|notice|if|suppose|imagine|identify|where|when|how many|how much|how far)\b/iu.test(
    question,
  );
}

// This is only used for proposed assistance. First questions on a new goal
// and re-delivery of an existing question are not fresh hints.
const compact = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\s]/gu, '');

// An accepted phrase alone or a stock prompt is not a clue. Never render
// model-generated private analysis or concatenate it into the learner text.
export function specificHint(question: string, accepted?: string) {
  const normalize = (value: string) =>
    value
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[\p{P}\s]+/gu, ' ')
      .trim();
  const last = question.split(/[。！!]|[.]\s+/u).at(-1) ?? question;
  const rest = normalize(last)
    .replace(normalize(accepted ?? ''), '')
    .trim();
  if (!rest) return false;
  return !/^(?:(?:请|你能|你觉得|那么|可以)?\s*(?:再想想|再试试|还有呢|还有什么(?:要补充的|补充)?(?:吗)?|为什么|然后呢|接下来呢|能再说说吗|还缺什么|下一步是什么|关键是什么|怎么验证)|(?:what else(?: can you (?:say|add))?|what next|what is missing|why|how|try again|can you explain(?: more)?|can you say more|what do you think))$/iu.test(
    rest,
  );
}

export function suppliesHint(question: string, known: string) {
  const prior = compact(known);
  const text = question
    .trim()
    .replace(/[“「"]([^”」"]+)[”」"]/gu, (quote: string, part: string) =>
      prior.includes(compact(part)) ? '' : quote,
    );
  if (!text || prior.includes(compact(text))) return false;
  if (
    /^(?:what (?:next|do you think|is next)|can you (?:try again|say more)|你怎么看|接下来呢|再试试|还能想到什么)[?？]?$/iu.test(
      text,
    )
  )
    return false;
  const instruction = text.match(
    /(?:\b(?:by|after|before|try)\s+((?:divid|multipl|substitut|expand|factor|subtract|add|plot|draw|graph|calculat|compar|isolat|differentiat|integrat|rearrang)\w*\b[^,?.]{0,65})|(?:用|先|通过)([^，。？]{0,22}(?:除以|乘以|相乘|相加|代入|约分|通分|展开|配方|作图|画图|求导|移项|因式分解)))/iu,
  );
  if (instruction && !prior.includes(compact(instruction[1] || instruction[2])))
    return true;
  // New criteria can precede a request for existing evidence. Treat the
  // whole delivery as assistance only if the criterion wasn't supplied.
  const criterion = text
    .match(
      /(?:^|[,，;；]\s*)([^。？！?!;；—–]{3,120}?)\s*(?:\b(?:matters?|counts?|(?:is|are) (?:also )?(?:relevant|important))\b|(?:也|都)?(?:很重要|值得考虑|需要考虑|会影响))[^。？！?!;；—–]{0,16}(?:[—–;；，,]|[。.]\s*)\s*\S/iu,
    )?.[1]
    .trim();
  if (
    criterion &&
    !/^(?:(?:what|which|why|who|where|how|when|whose|does|do|is|are|can|could|would)\b|(?:你认为|你觉得)?(?:什么|哪些|哪一|哪个|谁|为什么|怎么|是否))/iu.test(
      criterion,
    ) &&
    !/^(?:your |the |你(?:的)?)(?:own )?(?:reason(?:ing)?|evidence|answer|理由|证据|答案)$/iu.test(
      criterion,
    ) &&
    !prior.includes(compact(criterion))
  )
    return true;
  // A new direction embedded in an introductory sentence, condition or
  // instruction is still help even if the last clause asks about evidence.
  const focus = text.match(
    /(?:注意|观察|先看|回想|考虑|试着|想一想|对比|不妨|假如|如果|根据|利用|结合|从|比较|聚焦|看一看|\b(?:look at|focus on|consider|notice|remember|compare|imagine|suppose|given|using|if|start with|think about)\s+)([^,，。?？;；!\n]{2,100})/iu,
  )?.[1];
  if (
    focus &&
    !/^(?:什么|哪些|哪一|哪里|哪儿|你|刚才|这个|这一|上面|原题|题目|已有|自己的|your\b|what\b|which\b)/iu.test(
      focus,
    ) &&
    !prior.includes(compact(focus).split(/你|可以|能否/u)[0])
  )
    return true;
  if (
    /(?:哪种|哪一类|什么)(?:材料|数据|工具|图表|资料).{0,18}(?:有助于|帮助|可以用来)|\bwhich (?:data|source|material|tool) (?:could|would) help\b/iu.test(
      text,
    )
  )
    return true;
  if (/[。！!]\s*\S|\.\s+[A-Z]/u.test(text)) return true;
  // Requesting an existing piece of work is neutral. Giving a method to
  // use now is a different action, even when phrased as a polite request.
  if (
    /(?:展示|列出|举出|写出|说说).{0,36}(?:观点|思路|证据|步骤|过程|算式|依据)|\b(?:show|describe|walk me through|share|outline|write out)\b.{0,70}\b(?:your|you|me)\b|\b(?:what|which) (?:detail|observation|statement|fact|part).{0,55}\b(?:supports?|led|justifies)\b/iu.test(
      text,
    )
  )
    return false;
  // A reference to work the learner has already done can include the
  // actual expression. A proposed operation has already been checked above.
  if (
    /(?:如何|怎样|怎么)(?:推|核实|复核|验证|检验)|\b(?:what (?:supports|justifies) your|how (?:would|could|can) you (?:check|verify|test))\b/iu.test(
      text,
    ) &&
    !/(?:通过|使用|利用|根据|\b(?:using|with|by)\b)/iu.test(text)
  )
    return false;
  const asksForWork =
    /(?:依据|理由|根据什么|凭什么|怎么想|思路|怎么判断|怎样判断|(?:如何|怎么|怎样)(?:进行|作出|完成|操作)|换(?:一)?个(?:说法|角度|方式)|为什么|证据|如何(?:得|算|判断)|怎么(?:得|算)|怎样(?:得|算)|(?:用|采取)了?什么(?:办法|方法|运算)|(?:你的|自己的|原来的)(?:计算|方法|过程|观点|结论)|(?:换|再)(?:一)?种|说清楚|什么意思|解释一下|(?:检验|验证|检查)(?:自己|你|这|该|刚才|原来)|\b(?:what (?:led|brought|made) you|why|evidence|justify|support|reason(?:ing|s)?|basis|grounds|explain|clarify|rephrase|elaborate|mean by|own words|how (?:did|do|have) you|how does your|(?:check|test|verify|defend) (?:this|that|your|it|the claim)|(?:which|what) (?:method|operation|calculation|approach|steps?) (?:did|have|do) you)\b)/iu;
  if (
    /(?:复核|校验|重新检查|核实)(?:你|这|刚才|自己|该)|(?:如何|怎样|怎么)(?:推导|推算|推理|推断)|\b(?:verify|check|test|revisit|recheck) (?:the |your )?(?:estimate|value|result|reasoning|claim|calculation|answer|conclusion)\b/iu.test(
      text,
    )
  )
    return false;
  if (!asksForWork.test(text)) return true;
  // New mathematical operations and specific objects of examination are
  // not neutral just because they occur in a why/how question.
  const concept = text.match(
    /(?:为什么|怎样解释|如何解释|检查一下|检查|验证|检验|\b(?:explain|check|test|verify|why)\s+)([^?？。,.，]{2,90})/iu,
  )?.[1];
  return (
    !!concept &&
    !/^(?:你|自己|这个|这[一条个种些步]|上述|该|刚才|原来|这样|此|一下|这么|这么说|会这样|your\b|you\b|this\b|that\b|the (?:claim|result|answer|reasoning)|it\b|did you\b|do you\b|would you\b)/iu.test(
      concept,
    ) &&
    !prior.includes(compact(concept)) &&
    !asksForWork.test(concept)
  );
}
