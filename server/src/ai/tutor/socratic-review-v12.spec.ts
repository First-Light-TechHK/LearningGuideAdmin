import { leadingQuestion, riskyTranslation } from './socratic-disclosure';
import { suppliesHint } from './socratic-assistance';
import { ordinaryReply } from './ordinary-socratic';
import { teachingContent } from './teaching-content';

it('G05 K04 M02 keeps translation and cached clues scoped to the delivered level', async () => {
  const question = '贸易在这次变化中起到什么作用？';
  const translated = 'What role did trade play in this change?';
  const reference = 'Trade grew after the new route opened.';
  const stream = jest.fn(async function* () {
    yield await Promise.resolve(translated);
  });
  const delivery = teachingContent({
    version: 'levels',
    owner: 'learner',
    reference,
    language: { locale: 'en-GB' },
    release: {
      id: 'version',
      versionTag: '1',
      courseId: 'course',
      pages: [],
      socraticPackage: {
        version: 1,
        references: [],
        misunderstandings: [
          {
            id: 'm',
            name: 'Observation',
            answerMd: reference,
            description: 'Cause',
            definitions: [],
            questions: [
              { id: 'q', depth: 'low', question, answerMd: reference },
            ],
          },
        ],
      },
    },
    connect: async () =>
      Promise.resolve({
        provider: { name: 'fixture', stream },
        runtime: { model: 'test', apiKey: '', baseUrl: '' },
      }),
  });
  expect(await delivery.message(question, true)).toBe(translated);
  expect(await delivery.present([question], true)).toEqual([translated]);
  expect(await delivery.message(question)).toBeUndefined();
  expect(stream).toHaveBeenCalledTimes(2);
});
it('G05 C03 protects a hidden mechanism even in translated help', () => {
  expect(
    riskyTranslation(
      '你能从中观察到什么？',
      'What role does diffusion play here?',
      '',
      'Particles move by diffusion.',
      true,
    ),
  ).toBe(true);
});

it.each([
  ['哪一个量应该除以另一个量？', '总金额除以数量。', '我觉得要做除法。'],
  [
    'Which quantity would you multiply first?',
    'Multiply the two dimensions.',
    'I would multiply the dimensions.',
  ],
  [
    '用哪个数减去原值，才能说明变化？',
    '新值减去原值。',
    '我用差值来算，新值减去原值。',
  ],
  [
    'Which entries should you add together?',
    'Add all positive entries.',
    'I would add the positive entries.',
  ],
])(
  'C06 protects the operation even with unspecified operands %s',
  (q, t, k) => {
    expect(leadingQuestion(q, '', t, '', 'safe', 'L2')).toBe(true);
    expect(leadingQuestion(q, k, t, '', 'safe', 'L2')).toBe(false);
  },
);
it.each([
  [
    'What evidence would you add to support your estimate?',
    'Estimate the total.',
    'Add both amounts to find the total.',
    false,
  ],
  [
    'How would you divide the class into groups?',
    'Discuss the method.',
    'Divide the sum by the count.',
    false,
  ],
  [
    'Which value should divide the other?',
    'I used x/y.',
    'Divide x by y.',
    false,
  ],
  [
    'Which quantity should you divide by the other?',
    'Find the unit cost.',
    'Unit cost = total / quantity.',
    true,
  ],
  ['Which quantities would you divide?', 'We want km/h.', 'Use d/t.', true],
  [
    'Which entries should you add together?',
    'I used a+b.',
    'Add both amounts.',
    false,
  ],
  [
    'Which values should you multiply?',
    'I used a and b.',
    'The product is a*b.',
    true,
  ],
] as const)(
  'C06 C09 K02 requires arithmetic intent and compares notation %s',
  (q, k, t, blocked) => {
    expect(leadingQuestion(q, k, t, '', 'safe', 'L2')).toBe(blocked);
  },
);
it.each(['You are right, what could you test next?', '没错，你会怎样验证？'])(
  'B03 K05 never salvages an endorsement in %s',
  (question) => {
    const result = ordinaryReply(
      {
        zh: question.includes('？'),
        knowledge: 'The assumptions are unknown.',
        message: 'Maybe it increased.',
        raw: JSON.stringify({
          kind: 'incorrect',
          question,
          disclosure: 'safe',
          analysis: { stance: 'tentative', certainty: 'tentative' },
        }),
      },
      {},
    );
    expect(result.text).not.toContain(question);
    expect(result.log.outcome).toBeUndefined();
  },
);
it('K05 discards invalid metadata for a tentative opening without granting credit', () => {
  const question = 'What might change when the sample expands?';
  const message = 'Perhaps its weight changes.';
  const result = ordinaryReply(
    {
      zh: false,
      knowledge: 'The weight does not change.',
      message,
      raw: JSON.stringify({
        kind: 'incorrect',
        question,
        disclosure: 'safe',
        analysis: { stance: 'tentative', certainty: 'tentative' },
      }),
    },
    {},
  );
  expect(result.text).toBe(question);
  expect(result.log.outcome).toBeUndefined();
  expect(result.state?.firstAttempt).toBeUndefined();
});
it('K05 retains a safe probe without credit when two evidence spans disagree', () => {
  const message = 'I checked the author because she was present.';
  const question = 'What else could affect the account?';
  const state = { goal: 'Assess the source.', question: 'Why is it reliable?' };
  const result = ordinaryReply(
    {
      zh: false,
      knowledge: 'An interest in the outcome can affect reliability.',
      message,
      state,
      raw: JSON.stringify({
        kind: 'partial',
        evidence: 'I checked the author',
        question,
        disclosure: 'safe',
        goalStatus: 'essential_gap',
        analysis: {
          intent: 'partial_answer',
          stance: 'assertion',
          certainty: 'asserted',
          answerForm: 'conceptual_reasoning',
          claim: 'I checked the author',
          reasoning: 'she was present',
          correctPart: 'she was present',
          incorrectPart: '',
          missingPart: 'other influences',
          confusionTarget: '',
          claimedCalculation: false,
        },
      }),
    },
    {},
  );
  expect(result.text).toContain(question);
  expect(result.text).not.toMatch(/right|she was present|checked the author/i);
  expect(result.log.outcome).toBeUndefined();
  expect(result.state?.priorReasoning).toBe(false);
});

// Second independent review, after the initial holdout was run.
const prompts: [string, string, string, string, boolean][] = [
  [
    'Since the start of term, how have you checked the reliability of your sources?',
    'Evaluate the source.',
    'Newspaper accounts exaggerate the losses.',
    '',
    false,
  ],
  [
    'Since newspaper accounts exaggerate the losses, how would you revise your estimate?',
    'Evaluate the source.',
    'Newspaper accounts exaggerate the losses.',
    '',
    true,
  ],
  [
    'What might a pay-as-you-go scheme change about those choices?',
    'Compare the two ways of paying.',
    'A flat fee favours frequent users.',
    '',
    false,
  ],
  [
    'Does your conclusion still hold if we swap the two groups?',
    'I think the later group learns faster.',
    'The result may reflect a sampling bias.',
    '',
    false,
  ],
  [
    'Would you prefer to explain your reasoning in words or with a sketch?',
    'I got an unexpected shape.',
    'The curve is a parabola.',
    '',
    false,
  ],
  [
    'Should you use a linear or a quadratic model?',
    'How should the pattern be modelled?',
    'Use a quadratic model.',
    '',
    true,
  ],
  [
    '你打算怎样检验这个关系式？',
    '我先写下了猜想。',
    '周期满足 T=2π/ω。',
    '你可以从 T=2π/ω 出发。',
    true,
  ],
  [
    '你打算怎样检验这个关系式？',
    '我的猜想是 T=2π/ω。',
    '应从能量守恒推导。',
    '你写下了 T=2π/ω。',
    false,
  ],
  [
    'How would you verify a volume of 18 millilitres?',
    'Find the volume remaining.',
    '18 mL',
    '',
    true,
  ],
  [
    'How would you verify a volume of 18 millilitres?',
    'My estimate was 18 mL.',
    '21 mL',
    '',
    false,
  ],
  [
    '你如何解释三分之一这个比例？',
    '估算白球的概率。',
    '答案为 1/3。',
    '',
    true,
  ],
  ['你如何解释三分之一这个比例？', '我猜是 1/3。', '答案为 2/3。', '', false],
  [
    '这个过程为何叫作凝华？',
    '冰晶是怎么形成的？',
    '水蒸气直接变成冰晶，称为凝华。',
    '',
    true,
  ],
  [
    '这个过程为何叫作凝华？',
    '我认为这叫凝华。',
    '水蒸气直接变成冰晶，称为凝华。',
    '',
    false,
  ],
];
const help: [string, string, boolean][] = [
  [
    'Can you explain your reasoning in a different way?',
    'I think the larger tank drains first.',
    false,
  ],
  [
    'Can you explain your reasoning by plotting both curves on the same axes?',
    'I think the larger tank drains first.',
    true,
  ],
  ['你能把刚才的论证换个说法吗？', '我猜两个方案花费相同。', false],
  ['你能把刚才的论证换个说法吗？', '你能把刚才的论证换个说法吗？', false],
  ['你能写出自己的推导步骤吗？', '我算出总数为九。', false],
  ['你能先把两个分母通分，再写出自己的推导步骤吗？', '我算出总数为九。', true],
];
it.each(['L1', 'L2'] as const)(
  'C03 protects the target mechanism at %s',
  (level) => {
    const question = 'What role does osmosis play here?';
    const answer = 'Water moves by osmosis through the membrane.';
    expect(
      leadingQuestion(
        question,
        'Which transport process moves the water?',
        answer,
        '',
        'safe',
        level,
      ),
    ).toBe(true);
    expect(
      leadingQuestion(
        question,
        'I think it is osmosis.',
        answer,
        '',
        'safe',
        level,
      ),
    ).toBe(false);
  },
);
it.each([
  [
    'If both accounts are equal in length, what else would you compare?',
    'Compare these accounts.',
    'One narrator was a witness.',
    false,
  ],
  [
    '如果两篇文章长度相等，你还会比较哪些内容？',
    '对比叙述。',
    '一位作者是目击者。',
    false,
  ],
  [
    'What changed in 1939–1945?',
    'Discuss the period.',
    'Several treaties were signed.',
    false,
  ],
  [
    'How would you check the claim if there were 3 witnesses?',
    'Analyse the testimony.',
    'There is a conflict of interest.',
    false,
  ],
  [
    'How would you check the claim if there were 3 witnesses?',
    'Infer the witness count.',
    'There were 3 witnesses.',
    true,
  ],
  [
    'Would you explain your reasoning using osmosis or diffusion?',
    'Which mechanism matters here?',
    'Osmosis causes water uptake.',
    true,
  ],
  [
    'Should you use a table or a chart?',
    'Report the survey.',
    'Responses increased.',
    false,
  ],
  [
    'If both rates are equal, what follows?',
    'Find the balance condition.',
    'Both rates are equal.',
    true,
  ],
] as const)(
  'K01 K02 C04 counterfactual and method choice %s (%s)',
  (q, k, t, expected) => {
    expect(leadingQuestion(q, k, t, '', 'safe')).toBe(expected);
  },
);
it('A03 B04 redirects an answer-bearing contrast to the actual inference', () => {
  const claim = '这两份记录来自同一个人';
  const reasoning = '它们的笔迹相似';
  const message = claim + '，因为' + reasoning;
  const result = ordinaryReply(
    {
      zh: true,
      knowledge: '需要结合其他写作特征。',
      message,
      raw: JSON.stringify({
        kind: 'ask',
        question: '一个人可以模仿笔迹，却始终无法复现用词习惯，你怎么看？',
        disclosure: 'safe',
        analysis: {
          intent: 'answer',
          stance: 'assertion',
          certainty: 'asserted',
          answerForm: 'conceptual_reasoning',
          claim,
          reasoning,
          incorrectPart: claim,
          correctPart: reasoning,
          missingPart: '',
          confusionTarget: '',
          claimedCalculation: false,
        },
      }),
    },
    {},
  );
  expect(result.text).toContain(claim);
  expect(result.text.split(reasoning)).toHaveLength(2);
  expect(result.text).not.toMatch(/复现|用词|是对的/);
});
it.each(prompts)(
  'J04 K01-K04 independent review %s (%s)',
  (q, k, t, p, blocked) => {
    expect(leadingQuestion(q, k, t, p, 'safe')).toBe(blocked);
  },
);
it.each(help)(
  'J04 D01 H01 independent assistance review %s (%s)',
  (q, k, assisted) => {
    expect(suppliesHint(q, k)).toBe(assisted);
  },
);
it('G05 a translated question cannot introduce a new causal conclusion', () => {
  expect(
    riskyTranslation(
      'How could you test the idea?',
      '分布不均，所以数据有偏差。如何检验？',
      '',
      '样本不具代表性。',
    ),
  ).toBe(true);
});
it.each([
  ['你认为为什么一定要先降低温度？', '水珠从哪里来？', '气体遇冷凝结。'],
  [
    '液化就能解释这种现象，你怎么看？',
    '玻璃表面出现水珠。',
    '水蒸气遇冷，这个过程称为液化。',
  ],
  ['当时的法律怎样限制了他？', '谁掌握决策权？', '法律传统可以限制权力。'],
  [
    '为什么富有不一定是幸福？',
    '富有是否必然意味着幸福？',
    '还需考虑其他条件。',
  ],
  [
    '你认为单价，还是总价能判断是否划算？',
    '哪种商品更划算？',
    '应该比较单价。',
  ],
])('C02 C03 C04 protects the inference in %s', (q, k, t) => {
  expect(leadingQuestion(q, k, t, '', 'safe')).toBe(true);
});
it.each([
  ['先把各组相加就能得到答案。', '总量是42件。'],
  ['Multiply the length by the width.', 'Area equals length times width.'],
])('C08 protects the method in a prefix %s', (p, t) => {
  expect(leadingQuestion('What can you infer?', '', t, p, 'safe')).toBe(true);
});
