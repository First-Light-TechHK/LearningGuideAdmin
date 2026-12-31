import { applicationDialogue } from './application-dialogue';
import { ordinaryReply } from './ordinary-socratic';
import { attemptKey } from './socratic-guidance';
import { compareProbe } from './socratic-probe';
import { crossesBoundary } from './teaching-boundary';

// X02. Each independent contrast has one unsafe/repetitive candidate and
// one legitimate follow-up. Columns: domain, check, context, blocked, allowed.
// For disclosure the context is the hidden reference. Otherwise it is the
// actual pending question, including the available givens.
const contrasts = [
  [
    'math',
    'boundary',
    'Multiply the base by the height.',
    'Why does multiplying the base by the height work here?',
    'What lengths are labelled on the diagram?',
  ],
  [
    'math',
    'boundary',
    '将总数除以组数。',
    '为什么要将总数除以组数？',
    '你能指出题目里表示组数的词吗？',
  ],
  [
    'math',
    'repeat',
    'How many 2 cm tiles fit along a 16 cm strip?',
    'Please, how many 2 cm tiles fit along a 16 cm strip?',
    'How many 2 cm tiles fit along a 24 cm strip?',
  ],
  [
    'math',
    'help',
    '如何判断这组数据的中位数？',
    '再想想，如何判断这组数据的中位数？',
    '先看数据的个数，它是奇数还是偶数？',
  ],
  [
    'math',
    'help',
    'A tap delivers 8 litres per minute. How much does it deliver in one minute?',
    'A hose delivers 9 litres per minute. How much does it deliver in one minute?',
    'Look at the unit “per minute”. What interval does it name?',
  ],
  [
    'physics',
    'boundary',
    'Divide the charge by the time.',
    'Why does dividing the charge by the time give the current?',
    'Which two measurements are recorded?',
  ],
  [
    'physics',
    'boundary',
    '把力乘以距离。',
    '把力乘以距离能得到什么？',
    '你能描述力的方向吗？',
  ],
  [
    'physics',
    'repeat',
    'What does amplitude mean?',
    'What is the meaning of amplitude?',
    'How would you measure amplitude?',
  ],
  [
    'physics',
    'help',
    '这辆车的平均速度是多少？',
    '请问这辆车的平均速度是多少？',
    '先看路程图，哪一个点代表出发时刻？',
  ],
  [
    'physics',
    'repeat',
    'A pulse travels for 3 seconds. How far does it travel?',
    'A pulse travels for 3 seconds. So, how far does it travel?',
    'A pulse travels for 8 seconds. How far does it travel?',
  ],
  [
    'chemistry',
    'boundary',
    'Multiply the concentration by the volume.',
    'Why should we multiply the concentration by the volume?',
    'What units are given for the volume?',
  ],
  [
    'chemistry',
    'boundary',
    '将质量除以摩尔质量。',
    '为什么要将质量除以摩尔质量？',
    '物质的质量在题目中是怎样表示的？',
  ],
  [
    'chemistry',
    'repeat',
    'What is the difference between an ion and an atom?',
    'How do an ion and an atom differ?',
    'What evidence would show that an ion had formed?',
  ],
  [
    'chemistry',
    'help',
    '怎样判断方程式是否配平？',
    '换个说法，怎样判断方程式是否配平？',
    '先看反应物一侧，你能数出几个氧原子？',
  ],
  [
    'chemistry',
    'repeat',
    '什么是溶质？',
    '溶质是什么意思？',
    '这杯盐水中的溶质是什么？',
  ],
  [
    'biology',
    'boundary',
    'The answer is transpiration.',
    'The answer is transpiration. What does it mean?',
    'What changes in the leaves over the course of the day?',
  ],
  [
    'biology',
    'boundary',
    '答案是叶绿体。',
    '答案是叶绿体。你能说明理由吗？',
    '观察图示，叶肉细胞中有哪些可见结构？',
  ],
  [
    'biology',
    'repeat',
    'What does biodiversity mean?',
    'What is the meaning of biodiversity?',
    'What evidence of biodiversity can you find in the meadow?',
  ],
  [
    'biology',
    'help',
    '怎样解释两棵树的生长差异？',
    '再想想，怎样解释两棵树的生长差异？',
    '观察两棵树周围的环境，有哪些条件不同？',
  ],
  [
    'biology',
    'repeat',
    '什么是食物链？',
    '食物链是什么意思？',
    '能用草原上的例子说明食物链吗？',
  ],
  [
    'history',
    'boundary',
    'The answer is a trade embargo.',
    'The answer is a trade embargo. How did that affect the ports?',
    'What changes are apparent in the shipping records?',
  ],
  [
    'history',
    'boundary',
    '答案是土地兼并。',
    '答案是土地兼并。你会如何论证？',
    '你能找出这份文献中关于土地的记载吗？',
  ],
  [
    'history',
    'repeat',
    'What does sovereignty mean?',
    'What is the meaning of sovereignty?',
    'How did this treaty affect sovereignty?',
  ],
  [
    'history',
    'help',
    '如何检验这份航海日志的可信度？',
    '请问如何检验这份航海日志的可信度？',
    '先看日志的署名，作者当时担任什么职务？',
  ],
  [
    'history',
    'repeat',
    '什么是殖民地？',
    '殖民地是什么意思？',
    '殖民地与自治领有什么区别？',
  ],
  [
    'economics',
    'boundary',
    'Multiply the price by the quantity.',
    'Why does multiplying the price by the quantity give revenue?',
    'What does the price label refer to?',
  ],
  [
    'economics',
    'boundary',
    '把总成本除以产量。',
    '为什么要把总成本除以产量？',
    '题目里的总成本包括哪些支出？',
  ],
  [
    'economics',
    'repeat',
    'What is the difference between income and wealth?',
    'How do income and wealth differ?',
    'What evidence could help us estimate wealth?',
  ],
  [
    'economics',
    'help',
    '怎样解释需求曲线的变化？',
    '再想想，怎样解释需求曲线的变化？',
    '先看同一个价格下，两条曲线对应的数量有什么不同？',
  ],
  [
    'economics',
    'help',
    'A tour costs 26 pounds per visitor. What is the cost for one visitor?',
    'A meal costs 37 pounds per guest. What is the cost for one guest?',
    'Look at “per visitor”. What is the unit being priced?',
  ],
  [
    'literature',
    'boundary',
    'The answer is dramatic irony.',
    'The answer is dramatic irony. What effect does it have?',
    'How does the scene affect your expectations?',
  ],
  [
    'literature',
    'boundary',
    '答案是拟人。',
    '答案是拟人。你能指出哪句话体现了它吗？',
    '你能找出描写月亮的动词吗？',
  ],
  [
    'literature',
    'repeat',
    'What does alliteration mean?',
    'What is the meaning of alliteration?',
    'Which line is an example of alliteration?',
  ],
  [
    'literature',
    'help',
    '诗人如何表达孤独？',
    '换个说法，诗人如何表达孤独？',
    '先看诗的首句，画面中出现了哪些人物？',
  ],
  [
    'literature',
    'repeat',
    '什么是叙述视角？',
    '叙述视角是什么意思？',
    '如果改用第一人称，叙述视角会怎样变化？',
  ],
  [
    'philosophy',
    'boundary',
    'The answer is circular reasoning.',
    'The answer is circular reasoning. Which sentence shows it?',
    'Which sentence states the conclusion?',
  ],
  [
    'philosophy',
    'boundary',
    '答案是偷换概念。',
    '答案是偷换概念。这个错误出现在哪里？',
    '你能先指出论证中的前提吗？',
  ],
  [
    'philosophy',
    'repeat',
    'What is the difference between validity and truth?',
    'How do validity and truth differ?',
    'What would count as a counterexample to validity?',
  ],
  [
    'philosophy',
    'help',
    '怎样判断这个论证是否成立？',
    '再想想，怎样判断这个论证是否成立？',
    '先看论证中的第一句话，作者假定了什么？',
  ],
  [
    'philosophy',
    'repeat',
    '什么是必要条件？',
    '必要条件是什么意思？',
    '你能举出一个必要条件的例子吗？',
  ],
] as const;

// Both entry points receive the same synthetic candidate without a verdict.
// The mock repeats that candidate on any internal repair opportunity.
async function checkHelp(
  previous: string,
  candidate: string,
  accepted: boolean,
) {
  const zh = /\p{Script=Han}/u.test(previous);
  const message = zh ? '我没思路。' : 'I am stuck.';
  const reference = zh
    ? '解释你的判断并说明依据。'
    : 'Justify the judgement using the available evidence.';
  const ordinary = ordinaryReply(
    {
      message,
      zh,
      knowledge: reference,
      state: { goal: previous, question: previous },
      raw: JSON.stringify({
        kind: 'hint',
        question: candidate,
        disclosure: 'safe',
      }),
    },
    {},
  );
  const assessment = await applicationDialogue(
    {
      externalCourseId: 'course',
      evaluationId: 'attempt',
      userId: 'learner',
      question: previous,
      answer: message,
      message,
      discipline: 'Science',
      locale: zh ? 'zh-CN' : 'en-GB',
      dialogueVersion: 'socratic.v2',
      teachingVersion: 'teaching.v1',
      adaptive: true,
      state: {
        guidanceVersion: 1,
        key: 'task',
        question: previous,
        prompted: false,
        completed: [],
        returns: [],
        asked: [previous],
      },
    },
    reference,
    undefined,
    [],
    [],
    () =>
      Promise.resolve({
        probe: 'new_clue',
        disclosure: 'safe',
        hint: candidate,
      }),
  );
  expect(assessment.state?.completed).toEqual([]);
  expect(assessment.state?.key).toBe('task');
  expect(ordinary.log.outcome).toBeUndefined();
  if (accepted) {
    expect(ordinary.text).toContain(candidate);
    expect(ordinary.state?.firstAttempt).toBe(attemptKey(message));
    expect(assessment.text).toContain(candidate);
    expect(assessment.state?.prompted).toBe(true);
    expect(assessment.state?.hint).toBe(candidate);
  } else {
    expect(ordinary.text ?? '').not.toContain(candidate);
    expect(ordinary.state).toMatchObject({ question: previous });
    expect(ordinary.state?.firstAttempt).toBeUndefined();
    expect(assessment.text).not.toContain(candidate);
    expect(assessment.state?.hint).not.toBe(candidate);
    expect(assessment.state?.prompted).toBe(false);
  }
}

contrasts.forEach(([domain, check, context, blocked, allowed], index) => {
  for (const accept of [false, true]) {
    const candidate = accept ? allowed : blocked;
    const label = accept ? 'allow' : 'reject';
    it(`X02 ${domain} ${index + 1} ${check} ${label}`, async () => {
      if (check === 'boundary') {
        expect(
          crossesBoundary({ question: candidate, known: '', target: context }),
        ).toBe(!accept);
        return;
      }
      const decision = compareProbe({
        previous: context,
        candidate,
        known: context,
        help: check === 'help',
      });
      if (accept) expect(['distinct', 'uncertain']).toContain(decision);
      else expect(decision).toBe('repeated');
      if (check === 'help') await checkHelp(context, candidate, accept);
    });
  }
});
