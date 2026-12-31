import {
  applicationDialogue,
  type ApplicationDialogueState,
  type TutorDecision,
} from './application-dialogue';
import { duplicateProbe } from './application-learning-goals';
import { rateMeaningStep, addsRateMethod } from './application-guidance';

type Generate = Parameters<typeof applicationDialogue>[5];
type Result = Awaited<ReturnType<Generate>>;
const question =
  'A cyclist rides at 12 kilometres per hour for 3 hours. Find the total distance.';
const reference =
  'A rate of 12 kilometres per hour means 12 kilometres each hour. The total distance is 36 kilometres.';
const target = 'How far does the cyclist travel in one hour?';
const clue = 'Which part of the unit refers to time?';
const state: ApplicationDialogueState = {
  key: 'task',
  question: target,
  guidanceVersion: 1,
  prompted: false,
  completed: [],
  returns: [],
  asked: [target],
};
const input = {
  externalCourseId: 'course',
  evaluationId: 'attempt',
  userId: 'learner',
  question,
  answer: 'I am unsure.',
  discipline: 'Science' as const,
  locale: 'en-GB' as const,
  dialogueVersion: 'socratic.v2' as const,
  teachingVersion: 'teaching.v1' as const,
  adaptive: true,
};
function run(
  message: string,
  results: Result[],
  prior: ApplicationDialogueState = state,
) {
  const decision: TutorDecision = {};
  const generate = jest.fn<ReturnType<Generate>, Parameters<Generate>>(() =>
    Promise.resolve(results.shift() ?? {}),
  );
  const turn = applicationDialogue(
    { ...input, message, state: prior, decision },
    reference,
    undefined,
    [],
    [],
    generate,
  );
  return { turn, generate, decision };
}
const hint = { hint: clue, probe: 'new_clue', disclosure: 'safe' };
const analysis = (part: string) => ({
  claim: part,
  correctPart: part,
  incorrectPart: '',
  reasoning: part,
  missingPart: 'duration',
  stance: 'assertion',
  certainty: 'asserted',
  intent: 'explain_reasoning',
  answerForm: 'conceptual_reasoning',
  confusionTarget: '',
  claimedCalculation: false,
});
describe('O01–O06 Q03 help classification and preservation', () => {
  it.each([
    ['What does one source say?', 'Compare accounts from 1849.', false],
    ['一个史料可以说明什么？', '两篇史料分别写于1930年和1935年。', false],
    ['What is earned in a single day?', 'Wages are 30 credits per day.', true],
    ['What is earned in one month?', 'Wages are 30 credits per day.', false],
    ['一箱有多少件？', '每箱装24件，一共3箱。', true],
  ] as const)('K04 guards only the current unit %s', (q, task, expected) =>
    expect(rateMeaningStep(q, task, '')).toBe(expected),
  );
  it.each([
    ['Compare the first account with the second.', '', false],
    ['Work through the first stage and then the second.', '', false],
    [
      'Multiply the two quantities.',
      'I want to divide the two quantities.',
      true,
    ],
    [
      'Multiply the two quantities.',
      'I would multiply the two quantities.',
      false,
    ],
    ['The first period gives 8 units and the second gives 8 more.', '', true],
    ['先看第一份材料，再看第二份材料。', '', false],
  ] as const)('C10 K04 keeps operation scope %s', (text, known, expected) =>
    expect(addsRateMethod(text, known)).toBe(expected),
  );
  it.each([
    'The whole trip covers 36 kilometres.',
    'Each period adds 12 km to the full journey.',
    'Multiply the rate by the duration.',
    'The first interval contributes 12 km, the second adds another 12 km.',
    'Now use repeated addition to find the result.',
    '接下来把速度乘以时间。',
    '把每份相加得到总量。',
  ])(
    'C06 C10 G02 O05 keeps a later method out of a single-unit explanation: %s',
    (method) => {
      const prior = {
        ...state,
        prompted: true,
        hint: clue,
        firstAttempt: 'I need help.',
      };
      const test = run(
        'I still do not understand.',
        [
          {
            explanation:
              'A rate of 12 kilometres per hour means 12 kilometres each hour. ' +
              method,
            evidenceIds: ['R1'],
          },
        ],
        prior,
      );
      return test.turn.then((reply) => {
        expect(reply.text).not.toContain(method);
        expect(reply.state?.completed).toEqual([]);
        expect(reply.state?.question).toBe(target);
        expect(test.decision.explanationIssue).toBe('unsafe_explanation');
      });
    },
  );
  it('O03 O05 keeps a verified earlier method available after pure help', async () => {
    const prior = {
      ...state,
      prompted: true,
      hint: clue,
      firstAttempt: 'I used a chart.',
      observation: {
        quote: 'I used a chart.',
        key: state.key,
        verified: true,
        kind: 'method' as const,
      },
    };
    const follow = 'How would you apply the chart you previously mentioned?';
    const test = run(
      'I still do not understand.',
      [
        {
          explanation:
            'A rate of 12 kilometres per hour means 12 kilometres each hour.',
          evidenceIds: ['R1'],
        },
        { question: follow },
      ],
      prior,
    );
    const reply = await test.turn;
    expect(reply.text).toContain(follow);
    expect(test.generate.mock.calls.at(-1)?.[0]).not.toContain(
      'has not supplied a step',
    );
  });
  it.each([
    '',
    'Could you show the method you just described?',
    'How did you arrive at this claim in your own words?',
    'Which condition supports your reasoning?',
    '能用自己的话说说你是怎样得出这个判断的吗？',
    '你能展示刚才的方法吗？',
  ])(
    'O05 after pure help never imply unshown work on fallback %s',
    async (bad) => {
      const prior = {
        ...state,
        prompted: true,
        hint: clue,
        firstAttempt: 'I need help.',
      };
      const explanation =
        'A rate of 12 kilometres per hour means 12 kilometres each hour.';
      const test = run(
        'I still do not understand.',
        [{ explanation, evidenceIds: ['R1'] }, { question: bad }],
        prior,
      );
      const reply = await test.turn;
      expect(reply.text).toContain(explanation);
      expect(reply.text).not.toMatch(/you just|刚才的方法|36/iu);
      expect(reply.state?.completed).toContainEqual({
        key: state.key,
        outcome: 'explained',
      });
      expect(reply.state?.question).toMatch(/original question/iu);
    },
  );
  it.each([
    'What else?',
    'What is missing?',
    '还有什么要补充的吗？',
    '然后呢？',
  ])('O04 P05 repairs empty prompting %s once', async (raw) => {
    const test = run('I need help.', [{ ...hint, hint: raw }, hint]);
    const reply = await test.turn;
    expect(test.generate).toHaveBeenCalledTimes(2);
    expect(reply.text).toBe(clue);
    expect(test.decision.hintRepaired).toBe(true);
  });
  it.each(['What if the period changed?', '如果时间变化了呢？'])(
    'a hypothetical does not spend assistance or imply a help request (%s)',
    async (message) => {
      const test = run(message, [
        {
          verdict: 'partial',
          work: 'demonstration',
          analysis: {
            ...analysis(message),
            intent: 'hypothesis',
            stance: 'hypothesis',
            certainty: 'tentative',
            correctPart: '',
          },
        },
      ]);
      const reply = await test.turn;
      expect(test.decision.helpKind).toBeUndefined();
      expect(test.decision.deliveredHint).not.toBe(true);
      expect(reply.state).toMatchObject({
        key: state.key,
        prompted: false,
        completed: [],
      });
    },
  );
  it('a failed clue cannot inherit the last delivered probe in the decision log', async () => {
    const prior = {
      ...state,
      probes: [
        { key: 'basis', purpose: 'new_clue', gap: '', help: true, revision: 0 },
      ],
    };
    const test = run(
      'I am stuck.',
      [{ hint: target }, { hint: target }],
      prior,
    );
    const reply = await test.turn;
    expect(reply.state).toMatchObject({ ...prior, retryable: true });
    expect(test.decision.deliveredHint).toBe(false);
    expect(test.decision.deliveredProbe).toBeUndefined();
    expect(test.decision.hintIssues).toEqual([
      'repeated_question',
      'repeated_question',
    ]);
  });
  it.each(['I checked the interval', '我核对了时间单位'])(
    'retains verified partial work despite a request-only intent (%s)',
    async (part) => {
      const message =
        part +
        (/[\u4e00-\u9fff]/u.test(part)
          ? '，但我卡住了。'
          : ', but I am stuck.');
      const test = run(message, [
        {
          ...hint,
          verdict: 'partial',
          learnerQuote: part,
          analysis: {
            ...analysis(part),
            intent: 'request_hint',
            missingPart: '',
          },
        },
      ]);
      const reply = await test.turn;
      expect(reply.state?.observation).toMatchObject({
        quote: part,
        verified: true,
      });
      expect(reply.state?.completed).toEqual([]);
      expect(test.decision.helpKind).toBe('mixed');
    },
  );
  it.each([
    'I am stuck.',
    "I'm stuck!",
    "I'm still stuck.",
    'I am lost.',
    'I do not know.',
    "I don't know.",
    'I do not understand.',
    'Please help.',
    'Can you give me a hint?',
    '我不会。',
    '我卡住了。',
    '我不知道。',
    '我不明白。',
    '我还是不懂。',
    '请给我一点提示。',
    '能给我一个提示吗？',
    '我不知道怎么做。',
    '帮帮我。',
  ])('uses only the hint contract for %s', async (message) => {
    const test = run(message, [
      {
        ...hint,
        verdict: 'incorrect',
        analysis: { ...analysis('invented'), answerForm: 'no_attempt' },
        learnerQuote: 'invented',
      },
    ]);
    const reply = await test.turn;
    expect(test.generate).toHaveBeenCalledTimes(1);
    expect(test.generate.mock.calls[0][2]).toEqual(['hint']);
    expect(reply.text).toBe(clue);
    expect(reply.state).toMatchObject({
      key: state.key,
      prompted: true,
      hint: clue,
      completed: [],
    });
    expect(reply.state?.observation).toBeUndefined();
    expect(reply.state?.progress ?? []).toEqual([]);
    expect(test.decision).toMatchObject({
      helpKind: 'pure',
      deliveredHint: true,
    });
    expect(test.decision.verdict).toBeUndefined();
  });
  it.each([
    'I checked the units',
    'I converted hours to minutes',
    'I divided the distance by time',
    'I started with a diagram',
    'I counted the intervals',
    'I compared two measurements',
    'I used a table',
    '我检查了单位',
    '我先比较两组数据',
    '我用表格表示',
    '我画出了路线',
    '我把时长换成了分钟',
    '我先找出时间',
    '我列出已知条件',
  ])('keeps verbatim work when also asking for help (%s)', async (part) => {
    const message = /[\u4e00-\u9fff]/u.test(part)
      ? part + '，但我卡住了。'
      : part + ', but I am stuck.';
    const test = run(message, [
      {
        ...hint,
        analysis: analysis(part),
        verdict: 'partial',
        learnerQuote: part,
      },
    ]);
    const reply = await test.turn;
    expect(test.generate.mock.calls[0][2]).toContain('verdict');
    expect(reply.state?.observation).toMatchObject({
      quote: part,
      verified: true,
    });
    expect(reply.state?.completed).toEqual([]);
    expect(test.decision.helpKind).toBe('mixed');
  });
  it.each([
    'If I am stuck, would the speed change?',
    'I think it is 5 but I am not sure.',
    'My classmate said “I am stuck”.',
    'What if the pace changes?',
    '我知道应该比较，但不知道比较什么。',
    '我算出来是 5，但不确定。',
    '假如条件改变了呢？',
    '能不能告诉我题目给了什么条件？',
  ])(
    'uses full judgement and freezes progress on invalid output (%s)',
    async (message) => {
      const test = run(message, [{ verdict: '', ...hint }]);
      const reply = await test.turn;
      expect(test.generate.mock.calls[0][2]).toContain('verdict');
      expect(reply.state).toMatchObject({ ...state, retryable: true });
      expect(reply.text).not.toContain(clue);
    },
  );
  it.each([
    'I got 8, help!',
    'I used a graph. I am stuck.',
    '我算得 3，帮帮我。',
    '我用了公式，但是不确定。',
    '我先比较了证据，下一步呢？',
  ])(
    'never treats invalid no_attempt evidence as pure help (%s)',
    async (message) => {
      const test = run(message, [
        {
          ...hint,
          analysis: { ...analysis(message), answerForm: 'no_attempt' },
          verdict: 'correct',
        },
      ]);
      const reply = await test.turn;
      expect(test.generate.mock.calls[0][2]).toContain('verdict');
      expect(reply.state).toMatchObject({ ...state, retryable: true });
      expect(test.decision.deliveredHint).not.toBe(true);
    },
  );
  it.each([
    'I am stuck.',
    'I do not understand.',
    '我不知道。',
    '我还是不懂。',
    '我卡住了。',
  ])(
    'after help asks for current sourced explanation, never a fresh judgement (%s)',
    async (message) => {
      const prior = {
        ...state,
        prompted: true,
        hint: clue,
        firstAttempt: 'I tried a diagram.',
      };
      const test = run(
        message,
        [{ explanation: 'Unsupported claim.', evidenceIds: ['fake'] }],
        prior,
      );
      const reply = await test.turn;
      expect(test.generate.mock.calls[0][2]).toEqual([
        'explanation',
        'evidenceIds',
      ]);
      expect(reply.state).toMatchObject({ ...prior, retryable: true });
      expect(reply.text).not.toContain('Unsupported');
    },
  );
  it.each([
    'I am stuck.',
    "I don't know.",
    '我不知道。',
    '我不明白。',
    '我卡住了。',
  ])(
    'can explain the current step using the cited passage after help (%s)',
    async (message) => {
      const prior = {
        ...state,
        prompted: true,
        hint: clue,
        firstAttempt: 'I need help.',
      };
      const explanation =
        'A rate of 12 kilometres per hour means 12 kilometres each hour.';
      const test = run(
        message,
        [
          { explanation, evidenceIds: ['R1'] },
          { question: 'Which part of the journey remains to be considered?' },
        ],
        prior,
      );
      const reply = await test.turn;
      expect(reply.text).toContain(explanation);
      expect(reply.text).not.toContain('36');
      expect(reply.state?.completed).toContainEqual({
        key: state.key,
        outcome: 'explained',
      });
      expect(
        test.generate.mock.calls.every((call) => !call[2].includes('verdict')),
      ).toBe(true);
    },
  );
  it.each([
    {},
    { hint: '' },
    { hint: 'No question.' },
    { hint: 'What? Why?' },
    { hint: 'How did you calculate 36 kilometres?', disclosure: 'direct' },
  ])(
    'two unusable candidates preserve the exact pending state (%p)',
    async (result) => {
      const test = run('I am stuck.', [result, result]);
      const reply = await test.turn;
      expect(test.generate.mock.calls.map((call) => call[2])).toEqual([
        ['hint'],
        ['hint'],
      ]);
      expect(reply.state).toMatchObject({ ...state, retryable: true });
      expect(test.decision.hintIssues).toHaveLength(2);
      expect(test.decision.deliveredHint).not.toBe(true);
    },
  );
}); // help

describe('P01 P03 grounded changes of focus within a task', () => {
  const graph = 'The graph contains a red line and a blue line.';
  const earlier = 'What does the red line represent?';
  const later = 'What does the blue line represent?';
  const solution = '记录溶液的酸性和导电性。';
  const acidity = '你会怎样验证溶液的酸性？';
  it.each([
    [graph, earlier, later, true],
    [solution, acidity, '你会怎样验证溶液的导电性？', false],
    [
      'The chart has a dotted curve and a solid curve.',
      'What does the dotted curve represent?',
      'What does the solid curve mean?',
      false,
    ],
    ['图例中标出了虚线和实线。', '虚线表示什么？', '实线表示什么？', true],
    [
      'Assess the reliability and relevance of the article.',
      'How can you check the reliability of the article?',
      'How could you verify its relevance?',
      true,
    ],
    [
      '调查样本的密度和硬度。',
      '如何检验样本的密度？',
      '你打算怎样验证样本的硬度？',
      false,
    ],
  ] as const)(
    'allows a newly grounded observation on %s',
    (known, previous, candidate, assisted) => {
      expect(
        duplicateProbe([], 'new_clue', 'basis', '', 0, assisted, {
          previous,
          candidate,
          known,
          assisted,
        }),
      ).toBe(false);
    },
  );
  it.each([
    [graph, earlier, 'What does the red line mean?'],
    [graph, earlier, 'What does “the red line” represent?'],
    [graph, earlier, 'What does the green line represent?'],
    [solution, acidity, '你能怎么检验溶液的酸性？'],
    [solution, acidity, '你会怎样验证溶液的黏度？'],
    [
      'Please verify this answer and check your reasoning.',
      'How would you check your reasoning?',
      'How could you verify this answer?',
    ],
    ['请检查答案，验证你的推理。', '怎么检查你的答案？', '怎样验证你的推理？'],
  ])(
    'rejects an unsupported switch or wording change on %s',
    (known, previous, candidate) => {
      expect(
        duplicateProbe([], 'new_clue', 'basis', '', 0, true, {
          previous,
          candidate,
          known,
          assisted: true,
        }),
      ).toBe(true);
    },
  );
  it.each(['I am stuck.', 'I looked at the red line.'])(
    'keeps the changed object in the delivered question for %s',
    async (message) => {
      const prior = { ...state, question: earlier, asked: [earlier] };
      const reply = await applicationDialogue(
        { ...input, question: graph, message, state: prior },
        'Each line connects measurements recorded at consecutive times.',
        undefined,
        [],
        [],
        () =>
          Promise.resolve({
            hint: later,
            probe: 'new_clue',
            disclosure: 'safe',
            verdict: 'partial',
            analysis: analysis(message),
          }),
      );
      expect(reply.text).toContain(later);
      expect(reply.state).toMatchObject({
        key: state.key,
        hint: later,
        prompted: true,
        completed: [],
      });
    },
  );
  it('does not infer a repeat on the first question from the model label alone', async () => {
    const reply = await applicationDialogue(
      {
        ...input,
        question: graph,
        message: '',
        answer: 'I compared the curves.',
      },
      'Each line connects observations.',
      undefined,
      [],
      [],
      () =>
        Promise.resolve({
          question: earlier,
          probe: 'repeat',
          disclosure: 'safe',
        }),
    );
    expect(reply.state?.question).toBe(earlier);
    expect(reply.state?.prompted).toBe(false);
  });
});

describe('P01–P05 repeat detection and bounded repair', () => {
  const compare = (previous: string, candidate: string, purpose: string) =>
    duplicateProbe(
      [{ key: 'basis', purpose: 'evidence', gap: '', revision: 1 }],
      purpose,
      'basis',
      '',
      1,
      true,
      { previous, candidate, known: question },
    );
  it.each([
    ['What evidence supports your view?', 'What proof supports your claim?'],
    ['Why do you think that?', 'Can you explain your reasoning?'],
    ['What is your reason?', 'Why do you believe that?'],
    ['Which method did you use?', 'What was your approach?'],
    ['What operation did you use?', 'Which method did you use?'],
    ['How could you verify your claim?', 'How would you check your answer?'],
    ['How do you test your claim?', 'How can you verify your result?'],
    ['What is your evidence?', '你有什么依据？'],
    ['How would you check your reasoning?', '你会怎样检验这个结论？'],
    ['Why do you think so?', '你为什么这样认为？'],
    ['你有什么依据？', '支持你观点的证据是什么？'],
    ['你为什么这样认为？', '你能再解释一下原因吗？'],
    ['你使用了什么方法？', '你采用了哪种办法？'],
    ['你的理由是什么？', '你为什么这么想？'],
    ['你能给出证据吗？', '你的依据是什么？'],
    ['你会如何验证结论？', '你能怎么检验结论？'],
    [target, 'What distance does the cyclist cover in one hour?'],
    ['一小时能走多远？', '一小时行进的距离是多少？'],
    ['What does the unit mean?', 'What does the unit represent?'],
    [target, target],
  ])('rejects a false new_clue label for %s → %s', (before, after) => {
    expect(compare(before, after, 'new_clue')).toBe(true);
  });
  it.each([
    [target, clue],
    [
      'What evidence supports your view?',
      'How could you test this explanation?',
    ],
    ['Why do you think so?', 'What counterexample could challenge this claim?'],
    ['How did you reach the conclusion?', 'What if the conditions changed?'],
    ['Which method did you use?', 'Can you show its first step?'],
    ['What does the speed mean?', 'What does the time describe?'],
    ['What is your evidence?', 'How could you compare the two authors?'],
    [
      'Which source did you use?',
      'How might a second source change the argument?',
    ],
    [
      'How could you verify the answer?',
      'What does the denominator represent?',
    ],
    [
      'How would you compare the sources?',
      'Which quotation backs up the argument?',
    ],
    ['一小时能够走多远？', '“每小时”描述的是怎样的时间范围？'],
    ['你为什么这样认为？', '有没有可能找到一个与你的判断相反的例子？'],
    ['你用了什么方法？', '你能写出这个方法实际操作的第一步吗？'],
    ['你如何得出这个结论？', '这个结论在条件改变后是否仍成立？'],
    ['你有什么依据？', '如果这份资料来自另一位作者，你会如何判断？'],
    ['你如何检查这个结果？', '这两个量的单位各表示什么？'],
    ['如何比较两个观点？', '什么证据支持你的观点？'],
    ['你有什么证据？', '怎样验证这个结论？'],
    ['你的依据是什么？', '这份材料的作者是谁？'],
    ['你观察到哪些时间变化？', '你观察到哪些距离变化？'],
  ])(
    'allows a different task despite a repeat label for %s → %s',
    (before, after) => {
      expect(compare(before, after, 'repeat')).toBe(false);
    },
  );
  it.each([
    [target, 'safe', 'repeated_question'],
    [
      'What distance does the cyclist cover in one hour?',
      'safe',
      'repeated_learning_task',
    ],
    ['How did you get 36 kilometres?', 'direct', 'unsafe_direct_answer'],
    ['Why must this operation work?', 'indirect', 'unsafe_indirect_answer'],
    ['What evidence supports your idea?', 'safe', 'repeated_learning_task'],
    ['What should we consider next?', 'uncertain', 'unsafe_indirect_answer'],
    ['', 'safe', 'missing_hint'],
    ['Look again.', 'safe', 'invalid_question_format'],
    ['Please think again. Why? How?', 'safe', 'invalid_question_format'],
    ['Can you explain your reasoning?', 'safe', 'repeated_learning_task'],
  ])(
    'repairs %s with a different, grounded task only once',
    async (value, disclosure, issue) => {
      const repaired = 'What does the unit in 12 kilometres per hour describe?';
      const test = run('I am stuck.', [
        { hint: value, probe: 'new_clue', disclosure },
        { hint: repaired, probe: 'repeat', disclosure: 'safe' },
      ]);
      const reply = await test.turn;
      expect(test.generate.mock.calls.map((c) => c[2])).toEqual([
        ['hint'],
        ['hint'],
      ]);
      expect(test.generate.mock.calls[1][1]).toMatchObject({
        issue,
        target,
        question,
      });
      expect(reply.text).toBe(repaired);
      expect(reply.state).toMatchObject({
        prompted: true,
        key: state.key,
        hint: repaired,
      });
      expect(test.decision).toMatchObject({
        hintIssues: [issue],
        deliveredHint: true,
        hintRepaired: true,
      });
    },
  );
});
