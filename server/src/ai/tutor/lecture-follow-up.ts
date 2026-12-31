import { comparisonSubjects } from './course-context';
import { definitionFollowUp } from './definition-request';
import { asksForAnswerSource } from './lecture-turn-source';

export function lectureFollowUpKind(message: string) {
  const text = message.normalize('NFKC').trim();
  if (asksForAnswerSource(text)) return 'source' as const;
  const kind = definitionFollowUp(text);
  if (kind) return kind;
  if (
    /^(?:(?:请|可以|能不能)\s*)?(?:再(?:举|给|来)(?:一)?个|换(?:一)?个例子)|^(?:(?:can|could) you )?(?:give (?:me )?)?(?:another|a different) example\b/iu.test(
      text,
    )
  )
    return 'example' as const;
  if (
    /^(?:那|那么)?(?:它为什么|为什么(?:单位|数值|两者|这样)(?:重要|有用)|为什么(?:呢|会这样)|(?:and )?why(?: is that|.{0,65}\b(?:part|section)\b)?[?!.]*$)/iu.test(
      text,
    )
  )
    return 'reason' as const;
  if (
    /^(?:(?:那|那么)?如果(?:改用|换成|把|改成)|(?:and )?what if (?:we|it|you) (?:use|used|change|changed|is|were)\b)/iu.test(
      text,
    )
  )
    return 'condition' as const;
  if (
    /^(?:你刚才说的.{0,30}(?:出处|原文|讲稿)|(?:请|可以)?(?:引用|给我|展示)(?:(?:教授|老师)(?:的)?(?:问答)?)?(?:原话|原文)|(?:(?:请)?(?:查看|显示)(?:中文|英文)?原文)|(?:(?:please )?show (?:me )?the original\b)|(?:please )?quote (?:the )?(?:professor|original|lecture|script|transcript|it\b|that\b))/iu.test(
      text,
    )
  )
    return 'quotation' as const;
  if (/^(?:那)?这个呢[?。!]*$|^what about (?:that|it)[?!.]*$/iu.test(text))
    return 'clarify' as const;
  if (
    /^(?:那|那么)它|^(?:can you |could you |please )?explain (?:the )?.{1,65}\b(?:part|section)\b[?!.]*$/iu.test(
      text,
    )
  )
    return 'explain' as const;
}

const units = [
  /华氏|fahrenheit|°\s*f\b/iu,
  /摄氏|celsius|°\s*c\b/iu,
  /开尔文|kelvin/iu,
];

// History locates the subject. Only the caller's release-checked IDs may
// promote an old source and neither user nor assistant prose is evidence.
export function lectureContext(
  history: readonly { role: string; content: string }[],
  sources: readonly { question: string; cardId?: string }[],
) {
  const last = history.at(-1);
  const prior = history.at(-2);
  if (last?.role !== 'assistant' || prior?.role !== 'user') return;
  const anchor = prior.content.trim();
  if (!anchor || !last.content.trim()) return;
  const earlier = sources.length === 1 ? sources[0].question : '';
  const previousQuestion = [
    ...(earlier && earlier !== anchor ? [earlier.slice(0, 600)] : []),
    anchor.slice(0, 1600),
  ].join('\n');
  return {
    previousQuestion,
    previousAnswer: last.content.slice(0, 1200),
    cardIds: sources.flatMap(({ cardId }) => (cardId ? [cardId] : [])),
  };
}

const refersBack =
  /\b(?:that|this|those|these|the same|the other|it|they|both|such a|previously|earlier|instead)\b|刚才|上面|刚刚|前面|同样|这(?:一|种|个|些|两|条|样)|那(?:一|种|个|些|两|条|样)|换成|继续|它/iu;

export function lectureLookup(
  current: string,
  context: ReturnType<typeof lectureContext>,
  intent?: 'continue' | 'changed_conditions' | 'independent' | 'clarify',
) {
  if (!context || intent === 'independent' || intent === 'clarify')
    return current;
  // With no semantic verdict (including Wiki-only releases) expand only
  // anaphoric wording. Leave stand-alone questions and named lookups intact.
  if (!intent && !refersBack.test(current)) return current;
  return [current, context.previousQuestion].join('\n');
}

export function lectureGapLookup(
  current: string,
  gaps: string[],
  context: ReturnType<typeof lectureContext>,
  intent: Parameters<typeof lectureLookup>[2],
  titles: string[] = [],
  inheritComparison = false,
) {
  const remaining = [...new Set(gaps.map((gap) => gap.trim()).filter(Boolean))];
  const query = remaining.join('\n') || current;
  if (intent === 'clarify') return current.slice(0, 8000);

  // Keep independent subquestions scoped. A dependent fragment alone has no
  // reliable subject, even when the missing words occur verbatim in the turn.
  const dependent = remaining.some(
    (gap) => refersBack.test(gap) || !!lectureFollowUpKind(gap),
  );
  const standalone =
    query !== current.trim() && remaining.every((gap) => /[?？]$/u.test(gap));
  const continuing = intent === 'continue' || intent === 'changed_conditions';
  if (!dependent && (standalone || (!continuing && !refersBack.test(current))))
    return query.slice(0, 8000);

  // 词法检索只取有限个关键词。迁移问题已找到新例子时，优先找回原比较的双方。
  const prior =
    intent !== 'independent' && context
      ? context.previousQuestion.split('\n')
      : [];
  const priorFirst =
    inheritComparison &&
    continuing &&
    current.length + prior.join('\n').length < 8000;
  const parts = [
    ...(priorFirst ? prior : []),
    current,
    ...remaining.filter((gap) => !current.includes(gap)),
    ...(priorFirst ? [] : prior),
    ...(intent === 'independent'
      ? []
      : titles.slice(0, 3).map((title) => title.slice(0, 300))),
  ];
  return [...new Set(parts.map((part) => part.trim()).filter(Boolean))]
    .join('\n')
    .slice(0, 8000);
}

export function followUpEvidenceMatches(
  goal: NonNullable<ReturnType<typeof resolveLectureFollowUp>>,
  question: string,
  excerpts: string[],
) {
  const text = excerpts.join('\n').normalize('NFKC');
  const activeConditions = [...goal.changes, question];
  const unit = activeConditions.findLast(
    (part) =>
      lectureFollowUpKind(part) === 'condition' &&
      units.some((pattern) => pattern.test(part)),
  );
  if (
    unit &&
    units.some((pattern) => pattern.test(unit) && !pattern.test(text))
  )
    return false;
  const asksAboutMeasurement =
    /数值.{0,12}单位|单位.{0,12}数值|numerical values?.{0,20}units?/iu.test(
      goal.anchor,
    );
  return (
    goal.kind !== 'example' ||
    !asksAboutMeasurement ||
    /\d+(?:[.,]\d+)?\s*(?:°\s*[cf]|%|[\p{L}]{1,18})/iu.test(text)
  );
}

export function resolveLectureFollowUp(
  message: string,
  history: readonly { role: string; content: string }[],
  resolvedAnchor?: string,
  ambiguousAnchor = false,
) {
  const requested = lectureFollowUpKind(message);
  if (!requested) return;
  const turns = history.filter((turn) => turn.role === 'user');
  const index = turns.findLastIndex(
    (turn) => !lectureFollowUpKind(turn.content),
  );
  const anchor =
    resolvedAnchor ?? (index < 0 ? '' : turns[index].content.trim());
  const changes = turns
    .slice(index + 1)
    .filter((turn) => {
      const intent = lectureFollowUpKind(turn.content);
      return (
        intent === 'condition' ||
        (intent === 'reason' &&
          /为什么(?:数值|单位)|why.{0,18}(?:units|value)/iu.test(
            turn.content,
          )) ||
        (intent === 'example' &&
          /换成|以.{1,25}为例|\binstead\b|\busing\b/iu.test(turn.content))
      );
    })
    .slice(-3)
    .map((turn) => turn.content.slice(0, 240));
  const ambiguous =
    ambiguousAnchor ||
    !anchor ||
    anchor.split(/[?？；;]/u).filter((part) => part.trim()).length > 1 ||
    (comparisonSubjects(anchor).length > 1 &&
      (requested === 'quotation' || requested === 'clarify'));
  const kind = requested === 'clarify' && !ambiguous ? 'explain' : requested;
  const previousAnswer = history
    .filter((turn) => turn.role === 'assistant')
    .slice(requested === 'example' ? -3 : -1)
    .map((turn) => turn.content.slice(0, requested === 'example' ? 600 : 1200))
    .join('\n');
  return {
    kind,
    anchor,
    changes,
    ambiguous,
    quotationSource:
      kind === 'quotation'
        ? /(?:教授(?:的)?(?:问答|原话|原文)|\bprofessor\b)/iu.test(message) &&
          !/讲稿|教材|lecture (?:script|notes)|transcript/iu.test(message)
          ? ('professor_qa' as const)
          : /讲稿|教材|\b(?:lecture|script|transcript)\b/iu.test(message)
            ? ('course_context' as const)
            : undefined
        : undefined,
    target: [anchor.slice(0, 4200), ...changes, message.slice(0, 2400)]
      .filter(Boolean)
      .join('\n'),
    previousAnswer:
      kind === 'quotation' || kind === 'example' ? previousAnswer : undefined,
    anotherExample:
      kind === 'example' && /再|换|another|different/iu.test(message),
  };
}
