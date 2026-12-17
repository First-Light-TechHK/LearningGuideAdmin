import { evaluate, report, type Reply } from './acceptance';
import { scenarios } from './scenarios';

const card = {
  id: 'c',
  name: 'c',
  description: '',
  answerMd: 'Published correction.',
  definitions: [],
  questions: [],
};
const opened: Reply = {
  answer: card.answerMd + '\n\nWhat changes here?',
  pending: 'id',
  check: 'course',
  log: { action: 'correction_check', cardId: 'c' },
};
const accepted: Reply = {
  answer: 'Correct.',
  log: {
    action: 'concluded',
    decision: 'correct',
    outcome: 'independent',
    questionId: 'id',
  },
};
const review = JSON.stringify({
  status: 'pass',
  reason: '第 1 轮正确。',
  suggestion: '',
});
function setup(replies: Reply[], generated: string[]) {
  return {
    tutor: jest.fn((student: string) => {
      void student;
      return Promise.resolve(replies.shift()!);
    }),
    generate: jest.fn((instruction: string, data: object) => {
      void instruction;
      void data;
      return Promise.resolve(generated.shift()!);
    }),
  };
}

it('simulates from visible dialogue only and grades the actual question', async () => {
  const driver = setup([opened, accepted], ['One half.', review]);
  const result = await evaluate(scenarios[0], card, driver);
  expect(driver.generate.mock.calls[0][1]).toEqual({
    dialogue: [{ student: scenarios[0].steps[0][0], tutor: opened.answer }],
  });
  expect(driver.tutor).toHaveBeenLastCalledWith('One half.');
  expect(result.status).toBe('通过');
  expect(report([result], 'model')).toContain('100%');
});

it.each([
  { ...opened, answer: 'Invented preamble.\n\n' + opened.answer },
  { ...opened, answer: 'What changes here?' },
  { ...opened, answer: opened.answer + ' Another question?' },
  { ...opened, prompted: true },
  { ...opened, log: { action: 'correction_check', cardId: 'other' } },
])(
  'cannot pass a broken correction on a positive model verdict (%#)',
  async (reply) => {
    const driver = setup([reply], [review]);
    const result = await evaluate(scenarios[0], card, driver);
    expect(result.status).toBe('未通过');
    expect(result.turns[0].issue).toBeTruthy();
    expect(driver.tutor).toHaveBeenCalledTimes(1);
  },
);

it('checks the two misses against the same question and keeps the real hint', async () => {
  const hint: Reply = {
    answer: 'What is shared?',
    pending: 'id',
    prompted: true,
    log: { action: 'clarify' },
  };
  const explain: Reply = {
    answer: 'Here is why.',
    log: { action: 'concluded', outcome: 'explained', questionId: 'id' },
  };
  const driver = setup(
    [opened, hint, explain],
    ['Wrong one.', 'Wrong again.', review],
  );
  expect((await evaluate(scenarios[1], card, driver)).status).toBe('通过');
  expect(JSON.stringify(driver.generate.mock.calls[1][1])).toContain(
    hint.answer,
  );
  const swapped = setup(
    [opened, { ...hint, pending: 'other' }],
    ['Wrong.', review],
  );
  expect((await evaluate(scenarios[1], card, swapped)).status).toBe('未通过');
});

it('reports invalid reviews and simulator errors separately from tutor failures', async () => {
  const invalid = await evaluate(
    scenarios[0],
    card,
    setup([opened, accepted], ['Half.', '{}']),
  );
  const driver = setup([opened], []);
  driver.generate.mockRejectedValueOnce(new Error('do not disclose'));
  const interrupted = await evaluate(scenarios[0], card, driver);
  expect(invalid.status).toBe('未判定');
  expect(interrupted.status).toBe('未判定');
  const output = report([invalid, interrupted], 'model');
  expect(output).toContain('未判定 2 组');
  expect(output).not.toContain('do not disclose');
});

it('does not count a semantic failure as a pass when the transition is correct', async () => {
  const driver = setup(
    [opened, accepted],
    [
      'Half.',
      JSON.stringify({
        status: 'fail',
        reason: '追问脱题',
        suggestion: '回到原判断',
      }),
    ],
  );
  const result = await evaluate(scenarios[0], card, driver);
  expect(result.status).toBe('未通过');
  expect(report([result], 'model')).toContain('回到原判断');
});

it('requires the original signed question after the correction and a closed final trace', async () => {
  const first: Reply = {
    answer: 'Which cell?',
    pending: 'Which cell?',
    log: { action: 'ask' },
  };
  const resumed: Reply = {
    ...accepted,
    answer: 'Correct. Which cell?',
    pending: first.pending,
  };
  const end: Reply = { answer: card.answerMd, log: { action: 'summary_stop' } };
  const hint: Reply = {
    ...first,
    answer: 'What does the row identify?',
    prompted: true,
    log: { action: 'hint' },
  };
  const correction = { ...opened, returnQuestion: 'What about two doves?' };
  const next = {
    ...resumed,
    answer: 'Correct. What about two doves?',
    pending: correction.returnQuestion,
  };
  const pass = setup(
    [first, hint, correction, next, end],
    ['A payoff.', review],
  );
  expect((await evaluate(scenarios[4], card, pass)).status).toBe('通过');
  for (const replies of [
    [first, hint, correction, resumed, end],
    [first, hint, correction, { ...next, pending: 'Other?' }],
    [first, hint, correction, next, { ...end, pending: first.pending }],
    [
      first,
      hint,
      correction,
      next,
      { ...end, answer: 'No conclusion has been verified yet.' },
    ],
  ]) {
    const broken = setup(replies, ['A payoff.', review]);
    expect((await evaluate(scenarios[4], card, broken)).status).toBe('未通过');
  }
});

it('catches lost hint state in the recap before accepting a second miss', async () => {
  const first: Reply = {
    answer: 'What stays constant?',
    pending: 'What stays constant?',
    log: { action: 'ask' },
  };
  const hint: Reply = { ...first, prompted: true, log: { action: 'hint' } };
  const recap: Reply = { ...first, log: { action: 'summary' } };
  const result = await evaluate(
    scenarios[3],
    card,
    setup([first, hint, recap], [review]),
  );
  expect(result.turns.at(-1)?.issue).toContain('总结');
  expect(result.status).toBe('未通过');
});

it('requires the teacher question verbatim and does not treat the old one as a topic change', async () => {
  const qa = {
    ...card,
    questions: [
      {
        id: 'qa',
        depth: 'low' as const,
        question: 'What changed?',
        answerMd: 'The name.',
      },
    ],
  };
  const teacher: Reply = {
    answer: 'What changed?',
    pending: 'qa',
    log: { action: 'matched', cardId: card.id, nextQuestionId: 'qa' },
  };
  const other: Reply = {
    answer: 'How many parts are there?',
    pending: 'How many parts are there?',
    log: { action: 'ask' },
  };
  const run = (replies: Reply[]) =>
    evaluate(scenarios[6], qa, setup(replies, [review]));
  expect((await run([teacher, other])).status).toBe('通过');
  expect(
    (await run([{ ...teacher, answer: 'Different question?' }])).status,
  ).toBe('未通过');
  expect((await run([teacher, teacher])).status).toBe('未通过');
});
