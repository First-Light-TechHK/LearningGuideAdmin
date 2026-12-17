// Only approved stage descriptions may enter the preview. The model chooses
// the focus, never the visible prose or the number of future questions.
export const openingRule =
  'For an opening ask or new_topic include openingFocus: concept, argument, history, calculation or general. Choose by the learning goal and course evidence. Do not put the preview or solution in question.';

export interface Opening {
  focus?: unknown;
  start?: string;
  route?: string[];
  demonstrated?: string[];
  ratio?: boolean;
  condition?: string;
  conclusionOnly?: boolean;
}

export function withSocraticOpening(
  text: string,
  zh: boolean,
  plan: Opening,
): string {
  if (!text.trim()) return text;
  const local = (cn: string, en: string) => (zh ? cn : en);
  const { start, route = [], ratio, condition } = plan;
  const stages: Record<string, string> = {
    task: ratio
      ? local(
          '分析不同相遇情形下的收益',
          'compare the payoffs from different encounters',
        )
      : plan.focus === 'humanities'
        ? local(
            '厘清材料中的核心问题',
            'clarify the main issue in the material',
          )
        : plan.focus === 'history'
          ? local('梳理时代背景', 'establish the historical context')
          : plan.focus === 'argument'
            ? local('厘清核心主张', 'clarify the central claim')
            : plan.focus === 'concept'
              ? local(
                  '从具体例子理解概念',
                  'explore the concept through an example',
                )
              : plan.focus === 'calculation'
                ? local(
                    '理清已知条件和要求的量',
                    'identify the given information and the quantity we need',
                  )
                : local('理清问题的关键条件', 'identify the key conditions'),
    reasoning: ratio
      ? local('比较双方的平均适应度', 'compare the two types’ mean fitness')
      : plan.focus === 'humanities'
        ? local(
            '考察证据怎样支持你的解释',
            'examine how the evidence supports your interpretation',
          )
        : plan.focus === 'history'
          ? local('比较史料和叙述视角', 'compare sources and perspectives')
          : plan.focus === 'argument'
            ? local(
                '考察论据如何支持主张',
                'examine how the evidence supports it',
              )
            : plan.focus === 'calculation'
              ? local('梳理计算过程', 'work through the calculation')
              : local('梳理推理过程', 'work through the reasoning'),
    equilibrium: local('求出平衡比例', 'find the equilibrium proportions'),
    stability: local(
      '检验平衡是否稳定',
      'test whether the equilibrium is stable',
    ),
    synthesis: local(
      '回到原题核对结论',
      'check our conclusion against the original question',
    ),
  };
  const pending = [...new Set([start, ...route])].filter(
    (id): id is string =>
      !!id &&
      Object.hasOwn(stages, id) &&
      (id === start || !plan.demonstrated?.includes(id)),
  );
  if (
    pending.length > 1 &&
    pending.includes('stability') &&
    pending.at(-1) === 'synthesis'
  )
    pending.pop();
  const parts = pending.slice(0, 4).map((id) => stages[id]);
  let intro = '';
  if (start === 'card') {
    intro = local(
      '我们先用一个具体问题理清这个想法，再看看它在什么条件下成立。',
      'Let’s examine this idea with a specific question, then check when it holds.',
    );
  } else if (start === 'correction') {
    intro = local(
      '我们先理清这里的关键区别，再用一个问题检验理解。',
      'Let’s clarify the key distinction, then check your understanding with a question.',
    );
  } else {
    if (start === 'basis') {
      intro = plan.conclusionOnly
        ? local(
            '你已经给出了结论，我们先看看依据。',
            'You’ve given a conclusion. Let’s look at how you reached it.',
          )
        : local(
            '我们先看看你的判断依据。',
            'Let’s examine the reasoning behind your answer.',
          );
    } else if (condition === 'no_attempt') {
      intro = local(
        '我们可以把这道题拆成几个小问题。',
        'We can break this down into smaller questions.',
      );
    } else if (condition === 'partially_correct' && plan.demonstrated?.length) {
      intro = local(
        '你已经完成了部分推理，我们接着往下看。',
        'You’ve already shown part of the reasoning. Let’s build on it.',
      );
    }
    if (parts.length) {
      const lead =
        start === 'basis'
          ? local('接着', 'Next, we’ll ')
          : parts.length === 1
            ? local('接下来我们', 'Let’s ')
            : local('我们先', 'Let’s ');
      intro +=
        (intro && !zh ? ' ' : '') +
        lead +
        parts
          .map((s, i) =>
            !i
              ? s
              : (i === parts.length - 1 && parts.length > 2
                  ? local('，最后', ', and finally ')
                  : local('，再', ', then ')) + s,
          )
          .join('') +
        local('。', '.');
    } else if (!intro) {
      intro = local(
        '我们先从一个具体问题入手，看看你的想法，再一起核对背后的理由。',
        'Let’s start with a concrete question, explore your ideas and check the reasoning together.',
      );
    }
  }
  const result = intro + '\n\n' + text;
  return result.length <= 16000 ? result : text;
}
