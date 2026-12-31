import { ordinaryReply, type OrdinaryDiagnostic } from './ordinary-socratic';
import { pureHelp, helpKind } from './socratic-help';
import { pendingChecks } from './ordinary-progress';
import { guidanceRules } from './socratic-guidance';
import { attemptKey } from './socratic-guidance';
import { leadingQuestion } from './socratic-disclosure';

const message = 'The account is dependable.';
const knowledge =
  'A source needs independent corroboration. Its audience can influence the author.';
const question = 'What evidence supports your assessment?';
const state = { goal: 'Assess the account.', question };
const analysis = {
  intent: 'answer',
  stance: 'assertion',
  certainty: 'asserted',
  answerForm: 'conclusion_only',
  claim: message,
  reasoning: '',
  correctPart: '',
  incorrectPart: '',
  missingPart: 'justification',
  confusionTarget: '',
  claimedCalculation: false,
};
const read = (
  data: object,
  msg = message,
  prev?: typeof state & { firstAttempt?: string },
) => {
  const diagnostic: OrdinaryDiagnostic = {};
  const result = ordinaryReply(
    {
      knowledge,
      zh: /\p{Script=Han}/u.test(msg),
      message: msg,
      state: prev,
      raw: JSON.stringify({
        kind: 'ask',
        disclosure: 'safe',
        question,
        ...data,
      }),
    },
    diagnostic,
  );
  return { ...result, diagnostic };
};
describe('O01 O02 O03 routes only whole help requests', () => {
  const pure = [
    'I am stuck.',
    'I am completely lost!',
    'Could you give us a clue?',
    'Help me please.',
    'I have no idea.',
    'I cannot follow.',
    'I still do not understand.',
    'I need some help.',
    'Can you help me?',
    'I’m confused.',
    'We are stuck on this step.',
    'I don’t know where to start.',
    'I am lost, please help.',
    '我没思路。',
    '我还是没明白。',
    '我有点卡住了。',
    '完全不懂',
    '请给我一个提示。',
    '这里我不懂。',
    '我不知道怎么开始。',
    '我还是不会做。',
    '没看懂这一步。',
    '可以给点线索吗？',
    '能不能再给一个提示？',
  ];
  it.each(pure)('pure help without implied work %s', (msg) => {
    expect(pureHelp(msg)).toBe(true);
    const clue = 'What could the intended audience change about the account?';
    const result = read(
      {
        kind: 'correct',
        resolved: true,
        evidence: msg,
        analysis: { ...analysis, claim: msg },
        question: clue,
      },
      msg,
      state,
    );
    expect(result.text).toContain(clue);
    expect(result.log.outcome).toBeUndefined();
    expect(result.state?.firstAttempt).toBe(attemptKey(msg));
    expect(result.state?.priorReasoning).not.toBe(true);
  });
  it.each([
    'Could you check if I am right?',
    'It is stuck.',
    'Is the app stuck?',
    'I am stuck because both ratios equal 2.',
    'I need help with 32%.',
    'I am stuck. I tried the quotient.',
    'I am unsure whether the letter is genuine.',
    'I added the sides.',
    'What if the surface is rough?',
    'I am not stuck.',
    '“I am stuck”',
    '系统卡住了吗？',
    '我认为是不变，但我不知道为什么。',
    '先乘后除，我卡住了。',
    '请给我一个提示，我算出9。',
    '如果卡住了怎么办？',
    '学生说他不会。',
    '请复述已知条件。',
    '这个解释不正确。',
    '我不确定是不是大于0。',
    '谢谢',
    'Please',
    'I guess 7.',
    'I am stuck; what if the author lied?',
  ])('retain full analysis for %s', (msg) => expect(pureHelp(msg)).toBe(false));
  it('mixed help retains real evidence', () =>
    expect(
      helpKind(
        message + ' Can you help?',
        analysis as Parameters<typeof helpKind>[1],
      ),
    ).toBe('mixed'));
  it('short help contract retains pending goal and omits judgement', () => {
    const prompt = guidanceRules(state, undefined, true, true);
    expect(prompt).toContain(state.question);
    expect(prompt).not.toContain('analysis.intent');
    expect(prompt).toContain('disclosure');
  });
});
it.each([
  'stop',
  'summary',
  'summary_stop',
  'new_topic',
  'direct',
  'unavailable',
])('O06 Q05 wrong help action %s cannot discard a pending question', (kind) => {
  const turn = read({ kind }, 'I am stuck.', state);
  expect(turn.log.action).toBe('decision_unavailable');
  expect(turn.state).toEqual(state);
});
it.each(['What else?', 'What is missing?', '还有什么要补充的吗？', '然后呢？'])(
  'O04 P05 does not spend help on %s',
  (q) => {
    const turn = read({ kind: 'hint', question: q }, 'I need help.', state);
    expect(turn.state).toEqual(state);
    expect(turn.log.action).toBe('decision_unavailable');
  },
);
describe('P01 P02 quantity restatements', () => {
  it.each([
    ['red', 'blue'],
    ['empty', 'filled'],
    ['large', 'small'],
  ])('allows a different subject (%s, %s)', (a, b) => {
    const original =
      'A 6 cm by 4 cm board holds ' +
      a +
      ' and ' +
      b +
      ' tiles. How many ' +
      a +
      ' tiles fit there?';
    const other = 'How many ' + b + ' tiles fit on a 6 cm by 4 cm board?';
    expect(pendingChecks('', false, '').repeat(other, original)).toBe(false);
  });
  const prior =
    'Imagine a row of 2 cm tiles placed along the 8 cm edge — how many fit in that row?';
  it.each([
    ['How many 2 cm tiles fit along the 8 cm edge?', true],
    ['How many 2 cm tiles fit along the 9 cm edge?', false],
    ['How many 2 cm tiles fit along the 8 cm edge if there are gaps?', false],
    ['How many 2 cm tiles fit along both 8 cm edges?', false],
    ['How many 2 cm tiles do not fit along the 8 cm edge?', false],
    ['How many rows of 2 cm tiles fit on an 8 cm panel?', false],
    ['How could you check how many 2 cm tiles fit along the 8 cm edge?', false],
  ] as const)('considers the premise and target %s', (q, expected) => {
    expect(
      pendingChecks('I counted them.', false, 'Compare sizes').repeat(q, prior),
    ).toBe(expected);
  });
});
const faults = [
  ['stance', 'asserted'],
  ['stance', 'tentative'],
  ['certainty', 'certain'],
  ['answerForm', 'opinion'],
  ['intent', 'guess'],
];
const safe = [
  'How did you reach that view?',
  'What evidence supports your assessment?',
  'What would make you reconsider this judgement?',
  'How might you test that claim?',
  'Why do you trust the account?',
  'Which fact led you to your conclusion?',
];
it.each(faults.flatMap(([key, value]) => safe.map((q) => [key, value, q])))(
  'R04 Q01 retain standalone probe with invalid %s=%s %s',
  (key, value, q) => {
    const result = read({
      analysis: { ...analysis, [key]: value },
      question: q,
    });
    expect(result.text).toBe(q);
    expect(result.diagnostic.analysisIssue).toBeDefined();
    expect(result.diagnostic.failure).toBeUndefined();
    expect(result.log.outcome).toBeUndefined();
    expect(result.state?.firstAttempt).toBeUndefined();
  },
);
it.each([
  'You are right, what is the evidence?',
  'Exactly! Why?',
  'Correct, how can you tell?',
  'Well done — why?',
  'That is right. How could you verify it?',
  'What evidence supports this? What could refute it?',
  'Is the answer correct?',
  'The answer is 28. How did you check it?',
  'How does it compare? <tag>',
  '正确，你有什么证据？',
  '答对了！为什么？',
  '完全对，那么怎么办？',
])('Q01 do not salvage a judgement, malformed or unsafe question %s', (q) => {
  const result = read({
    question: q,
    analysis: { ...analysis, stance: 'asserted' },
  });
  expect(result.text).not.toContain(q);
  expect(result.log.outcome).toBeUndefined();
});
it.each(['direct', 'indirect', 'uncertain', 'broken'])(
  'Q01 risk %s cannot be bypassed',
  (disclosure) => {
    const result = read({
      disclosure,
      analysis: { ...analysis, stance: 'tentative' },
    });
    expect(result.text).not.toContain(question);
    expect(result.log.outcome).toBeUndefined();
  },
);
const work = 'She was there, so I trust her.';
const partial = {
  ...analysis,
  answerForm: 'partial_reasoning',
  intent: 'partial_answer',
  claim: 'I trust her',
  reasoning: 'She was there',
  correctPart: 'She was there',
  missingPart: 'motive',
};
it.each([
  'What might the writer have to gain?',
  'How could the intended audience affect the writer?',
  'Which other accounts could you consult?',
  'What evidence would contradict her account?',
  'How might the author’s interests affect the story?',
])('R01 Q02 disputed credit still permits %s', (q) => {
  const result = read(
    { kind: 'partial', question: q, analysis: partial, evidence: 'unverified' },
    work,
    state,
  );
  expect(result.text).toBe(q);
  expect(result.log.outcome).toBeUndefined();
  expect(result.state?.priorReasoning).not.toBe(true);
});
it.each(['stuck', 'I am stuck.', '我不懂。'])(
  'O05 after real help explain only the current step %s',
  (msg) => {
    const result = read(
      {
        kind: 'hint',
        explanation: knowledge,
        source: knowledge,
        resolved: true,
        question: '',
      },
      msg,
      { ...state, firstAttempt: attemptKey('First try') },
    );
    expect(result.text).toContain(knowledge);
    expect(result.log.outcome).toBe('explained');
  },
);
const checks = [
  [
    'What role does sunlight play here?',
    'Sunlight affects the rate.',
    'What changes during the day?',
  ],
  [
    'What role does distance play here?',
    'Distance changes the travel time.',
    'What affects a journey?',
  ],
  [
    'What role does price play in the change?',
    'Price affects demand.',
    'Why might buying habits change?',
  ],
  [
    'What role does moisture play here?',
    'Moisture influences growth.',
    'What determines growth?',
  ],
  [
    'What role does evidence play here?',
    'Evidence strengthens the argument.',
    'Assess the writing.',
  ],
  [
    'What role does rainfall play in the pattern?',
    'Rainfall affects supply.',
    'Discuss the pattern.',
  ],
  [
    'What role does colour play here?',
    'Colour affects perception.',
    'Explore perception.',
  ],
  [
    'What role does friction play here?',
    'Friction affects motion.',
    'Discuss the motion.',
  ],
  [
    'What role does light play in this comparison?',
    'Light affects observation.',
    'Compare two observations.',
  ],
  [
    'What role does time play here?',
    'Time affects growth.',
    'Consider growth.',
  ],
];
it.each(
  checks.flatMap(
    ([q, a, k]) =>
      [
        [q, a, k, false],
        [q, a, 'Identify the mechanism.', true],
        [q, a, k + ' ' + a, false],
      ] as const,
  ),
)('P04 P05 context matters for %s / %s / %s', (q, a, k, blocked) => {
  expect(leadingQuestion(q, k, a, '', 'safe', 'L2')).toBe(blocked);
});
