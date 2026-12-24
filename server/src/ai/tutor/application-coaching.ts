import type { ApplicationDialogueState } from './application-dialogue';

export function scaffold(
  key: string,
  zh: boolean,
  starter: boolean,
  ratio: boolean,
  goals: string[],
) {
  const local = (cn: string, en: string) => (zh ? cn : en);
  if (key.startsWith('review:'))
    return {
      question: local(
        '刚才澄清的条件怎样改变你先前的推理？',
        'How does this clarification change your earlier reasoning?',
      ),
      hint: local(
        '把刚才的条件代回原来的那一步，哪个判断需要调整？',
        'Which part of your earlier argument changes when you apply the condition we just checked?',
      ),
    };
  if (key === 'basis')
    return {
      question: ratio
        ? local(
            '你是根据题目中的哪个条件确定这个比例的？',
            'Which condition in the question led you to that population ratio?',
          )
        : local(
            '你是根据题目中的哪些条件得出这个结论的？',
            'Which conditions in the question led you to your conclusion?',
          ),
      hint: ratio
        ? local(
            '先看题目给出的概率，它描述的是哪一个事件？',
            'Look at the probability given in the task. Which event does it describe?',
          )
        : local(
            '先找一句能支持你刚才判断的题干，它提供了什么信息？',
            'Which detail in the task supports the claim you just made?',
          ),
    };
  if (key === 'synthesis')
    return {
      question: local(
        '回到原题，你现在会怎样说明并验证自己的结论？',
        'Back at the original question, how would you justify and check your conclusion?',
      ),
      hint: local(
        '把结论和原题的要求逐项对照，还缺哪一步验证？',
        'Compare your conclusion with the original task. Which check is still missing?',
      ),
    };
  if (ratio) {
    if (key === 'task')
      return starter
        ? {
            question: local(
              '两只鸽子相遇时，按照题目的分食规则，每只鸽子能得到多少收益？',
              'When two doves meet, how much does each receive under the sharing rule?',
            ),
            hint: local(
              '题目里的食物总量怎样分给这两只鸽子？',
              'How is the food divided between the two doves?',
            ),
          }
        : {
            question: local(
              '两只鹰相遇时，你会怎样根据输赢的概率和收益求一只鹰的期望收益？',
              'How would you use the chances of winning and losing to find the expected payoff when two hawks meet?',
            ),
            hint: local(
              '把赢和输分开看，每种结果怎样影响一只鹰的收益？',
              'Consider winning and losing separately. How does each affect the payoff to one hawk?',
            ),
          };
    if (key === 'reasoning')
      return {
        question: local(
          '你会怎样利用遇到不同对手的概率写出双方的平均适应度？',
          'How would you weight the encounter payoffs to express the mean fitness of each type?',
        ),
        hint: local(
          '随机遇到的对手是谁，这和种群组成有什么关系？',
          'How does the population mix affect which opponent a bird meets?',
        ),
      };
    if (key === 'equilibrium')
      return {
        question: local(
          '利用这两个平均适应度，怎样求出混合平衡时鹰的比例？',
          'How can you use the two mean fitness expressions to find the mixed equilibrium?',
        ),
        hint: local(
          '如果一方适应度更高，两种动物的占比会怎样变化？',
          'How would the shares change if one type had greater fitness?',
        ),
      };
    if (key === 'stability')
      return {
        question: local(
          '如果鹰的比例略高于平衡值，你会怎样判断它接下来的变化方向？',
          'How would you check what happens if the hawk share rises slightly above equilibrium?',
        ),
        hint: local(
          '在平衡点两侧分别比较适应度，差值的符号说明了什么？',
          'Compare fitness on each side of the equilibrium. What does the sign of the difference tell you?',
        ),
      };
  }
  const goal = goals[key === 'task' ? 0 : 1];
  return {
    question: local(
      '要做到「' + goal + '」，你会从题目中的哪条信息入手？',
      'To work on “' +
        goal +
        '”, what information in the task would you start from?',
    ),
    hint: local(
      '只考虑你刚才采用的一个条件，它能直接支持什么判断？',
      'Take one condition you just used. Which claim can it support directly?',
    ),
  };
}

export function outcomeSummary(
  completed: Array<
    Pick<ApplicationDialogueState['completed'][number], 'outcome'>
  >,
  zh: boolean,
  byQuestion = true,
) {
  const labels = zh
    ? {
        independent: '独立答对',
        prompted: '经提示答对',
        explained: '由老师讲解',
      }
    : {
        independent: 'Answered independently',
        prompted: 'Answered with help',
        explained: 'Explained by the tutor',
      };
  const groups = new Map<string, number[]>();
  completed.forEach(({ outcome }, index) => {
    const label = labels[outcome];
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label)!.push(index + 1);
  });
  return [...groups]
    .map(
      ([label, numbers]) =>
        label +
        (byQuestion
          ? zh
            ? ' · 第' + numbers.join('、') + '问'
            : ' · ' + numbers.join(', ')
          : zh
            ? ' · ' + numbers.length + ' 项学习目标'
            : ` · ${numbers.length} learning goal${numbers.length === 1 ? '' : 's'}`),
    )
    .join('\n');
}
