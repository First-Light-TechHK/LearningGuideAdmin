import { buildPlan } from '../../ks/contract/application-plan';
import { applicationDialogue } from './application-dialogue';
import { readTeaching } from './application-teaching';

const request = {
  userId: 'learner',
  evaluationId: 'submission',
  externalCourseId: 'course',
  question: 'Which mixed population of hawks and doves is stable?',
  answer: 'Hawks win half the time so half are hawks.',
  discipline: 'Science' as const,
  locale: 'en-GB' as const,
  teachingVersion: 'teaching.v1' as const,
};
const reference = 'Compare payoff and fitness.';
const cards = ['M01', 'M02', 'M14'].map((id) => ({
  id,
  name: id,
  description: '',
  definitions: [],
  questions: [],
  answerMd: 'Correction',
}));
const criteria = 'Concepts\nRecall\nModelling\nOperations';
const links = cards.map((c) => c.id);
const plan = buildPlan(
  request.question,
  reference,
  criteria,
  links,
  cards,
  'Science',
  false,
);
const assessment = {
  schemaVersion: 'application_feedback.v4' as const,
  overallBand: 'developing' as const,
  needsReview: false,
  reviewReason: null,
  whatYouDidWell: [],
  areasToImprove: [],
  dimensions: plan.dimensions.map((d) => ({
    ...d,
    result: 'partial',
    process: 'partial',
    reason: 'Check',
    evidence: 'Work',
  })),
};
const gap = {
  key: 'c1',
  goal: 'task',
  kind: 'error',
  cause: 'Confusion',
  cardId: 'M01',
  quote: 'win half the time',
};
const data = {
  answerCondition: 'incorrect',
  optionalKeys: [],
  demonstrated: [],
  gaps: [gap],
};

it('retains verified longer excerpts and rejects unverifiable success', () => {
  const answer = 'A'.repeat(401);
  const report = {
    ...assessment,
    dimensions: assessment.dimensions.map((row) => ({
      ...row,
      result: 'correct',
      process: 'correct',
    })),
  };
  const read = (quote: string) =>
    readTeaching(
      {
        ...data,
        answerCondition: 'correct',
        demonstrated: [{ key: 'c1', goal: 'reasoning', quote }],
        gaps: [],
      },
      { ...request, answer },
      plan,
      report,
      'release',
      'binding',
      false,
      [],
      undefined,
      { reference, criteria, perQuestion: true },
    );
  for (const length of [320, 321, 400]) {
    const quote = answer.slice(0, length);
    expect(read(quote)).toMatchObject({
      answerCondition: 'correct',
      demonstrated: [{ quote }],
    });
  }
  expect(read(answer)).toBeUndefined();
  expect(read('Not present in the original answer')).toBeUndefined();
});

function open(
  answer: string,
  diagnosis: unknown,
  dialogueVersion?: 'socratic.v2',
) {
  const input = { ...request, answer };
  const teaching = readTeaching(
    diagnosis,
    input,
    plan,
    assessment,
    'release',
    'binding',
  );
  return applicationDialogue(
    { ...input, assessment, teaching, plan, dialogueVersion, message: '' },
    reference,
    criteria,
    cards,
    links,
    (_rules, input) =>
      Promise.resolve({
        match: 'M14',
        evidence: answer,
        summary: 'You proposed a ratio.',
        question:
          'starter' in input && input.starter
            ? 'How do two doves divide the food they find?'
            : 'What does that mean?',
      }),
  );
}

it('v2 A01-A07 respects evidence, review, root causes and the original report', async () => {
  const version = 'socratic.v2';
  const initial = await open(
    'I do not know',
    { ...data, answerCondition: 'no_attempt' },
    version,
  );
  expect(initial.text).toBe('How do two doves divide the food they find?');
  expect((await open('50%', data, version)).state?.key).toBe('basis');
  const root = await open(
    request.answer,
    {
      ...data,
      gaps: [
        gap,
        {
          ...gap,
          key: 'c2',
          goal: 'reasoning',
          kind: 'propagated',
          cardId: '',
        },
      ],
    },
    version,
  );
  expect(root.state?.key).toBe('M01');
  expect(root.state?.route).not.toContain('reasoning');
  const strong = {
    ...assessment,
    overallBand: 'strong' as const,
    dimensions: assessment.dimensions.map((d) => ({
      ...d,
      result: 'correct',
      process: 'correct',
    })),
  };
  const start = (needsReview: boolean) =>
    applicationDialogue(
      {
        ...request,
        answer: 'The shares are stable because each invasion is disadvantaged.',
        assessment: { ...strong, needsReview },
        dialogueVersion: version,
        plan,
        message: '',
      },
      reference,
      criteria,
      cards,
      links,
      () => Promise.resolve({ question: 'What follows?' }),
    );
  expect((await start(false)).completion).toBe('demonstrated');
  expect((await start(true)).status).toBe('active');
  const missing = {
    ...gap,
    goal: 'stability',
    kind: 'missing',
    cardId: '',
    quote: '',
  };
  const partial = await open(
    'I solved for the mixed share.',
    { ...data, answerCondition: 'partially_correct', gaps: [missing] },
    version,
  );
  expect(partial.state?.key).toBe('stability');
  const message =
    'I verified the direction on both sides and checked the stable population.';
  const final = await applicationDialogue(
    {
      ...request,
      assessment,
      plan,
      state: partial.state,
      dialogueVersion: version,
      message,
    },
    reference,
    criteria,
    cards,
    links,
    () =>
      Promise.resolve({
        verdict: 'correct',
        learnerQuote: message,
        resolved: 'yes',
      }),
  );
  expect(final.status).toBe('completed');
  expect(final.state).toBeUndefined();
});
it('never adopts a stale diagnosis or a card outside the question', () => {
  const saved = readTeaching(
    data,
    request,
    plan,
    assessment,
    'release',
    'binding',
  );
  expect(saved?.gaps[0].cardId).toBe('M01');
  for (const changed of [
    { userId: 'other' },
    { evaluationId: 'new' },
    { contentLanguage: 'zh-CN' },
    { answer: 'changed' },
  ]) {
    expect(
      readTeaching(
        saved,
        { ...request, ...changed },
        plan,
        assessment,
        'release',
        'binding',
        true,
      ),
    ).toBeUndefined();
  }
  expect(
    readTeaching(saved, request, plan, assessment, 'next', 'binding', true),
  ).toBeUndefined();
  expect(
    readTeaching(saved, request, plan, assessment, 'release', 'other', true),
  ).toBeUndefined();
  expect(
    readTeaching(
      { ...data, gaps: [{ ...gap, cardId: 'foreign' }] },
      request,
      plan,
      assessment,
      'release',
      'binding',
    )?.gaps[0].cardId,
  ).toBe('');
});

it('uses the supported blocker, probes missing reasoning and skips downstream consequences', async () => {
  expect((await open(request.answer, data)).state?.key).toBe('M01');
  expect((await open('50% hawks, 50% doves', data)).state?.key).toBe('basis');
  expect((await open('It must be half.', data)).state?.key).toBe('basis');
  expect(
    (
      await open('Balance means equal numbers.', {
        ...data,
        gaps: [{ ...gap, cardId: 'M02', quote: 'equal numbers' }],
      })
    ).state?.key,
  ).toBe('M02');
  expect(
    (
      await open('I moved the term incorrectly.', {
        ...data,
        gaps: [
          { ...gap, kind: 'propagated' },
          { ...gap, cardId: 'M14', quote: 'moved the term' },
        ],
      })
    ).state?.key,
  ).toBe('M14');
  const missing = {
    ...gap,
    kind: 'missing',
    goal: 'stability',
    quote: '',
    cardId: '',
  };
  const turn = await open('I solved for the mixed share.', {
    ...data,
    answerCondition: 'partially_correct',
    gaps: [missing],
  });
  expect(turn.state?.key).toBe('stability');
  const done = await applicationDialogue(
    {
      ...request,
      assessment,
      plan,
      state: turn.state,
      message: 'I verified both sides.',
    },
    reference,
    criteria,
    cards,
    links,
    () => Promise.resolve({ verdict: 'correct', resolved: 'yes' }),
  );
  expect(done.status).toBe('completed');
});

it('does not infer a misunderstanding from a correct fact, then uses explicit reasoning', async () => {
  const opening = await open('50%', data);
  const judge = () =>
    Promise.resolve({
      verdict: 'incorrect',
      explanation: 'Check what the probability describes.',
      hint: 'Focus on the event.',
      match: 'M01',
      evidence: 'the chance of winning',
      question: 'Which event is random?',
    });
  const input = { ...request, answer: '50%', assessment, plan };
  const hint = await applicationDialogue(
    { ...input, state: opening.state, message: 'It is the chance of winning.' },
    reference,
    criteria,
    cards,
    links,
    judge,
  );
  expect(hint.state).toMatchObject({ key: 'basis', prompted: true });
  const turn = await applicationDialogue(
    { ...input, state: hint.state, message: request.answer },
    reference,
    criteria,
    cards,
    links,
    () =>
      Promise.resolve({
        match: 'M01',
        evidence: request.answer,
        question: 'What does the chance describe?',
      }),
  );
  expect(turn.state).toMatchObject({ key: 'M01', prompted: false });
});

it('starts from a concrete task when the student cannot start', async () => {
  const reply = await open('I do not know', {
    ...data,
    answerCondition: 'no_attempt',
  });
  expect(reply.state?.key).toBe('task');
  expect(reply.state?.question).toContain('two doves');
});

it('keeps exact diagnosis private and rechecks the release before resuming', async () => {
  const source = [{ ...cards[0], description: request.answer }];
  const graded = { ...data, gaps: [] };
  const withoutLinks = { ...plan, links: [] };
  const before = JSON.stringify(assessment);
  const saved = readTeaching(
    graded,
    request,
    withoutLinks,
    assessment,
    'release',
    'binding',
    false,
    source,
  );
  expect(saved).not.toHaveProperty('exampleId');
  expect(saved?.gaps).toEqual([]);
  const replay = readTeaching(
    saved,
    request,
    plan,
    assessment,
    'release',
    'binding',
    true,
    source,
  );
  const entered = await applicationDialogue(
    { ...request, assessment, plan, teaching: replay, message: '' },
    reference,
    criteria,
    source,
    links,
    () =>
      Promise.resolve({
        question: 'Which event is random?',
        match: 'M01',
        evidence: request.answer,
      }),
  );
  expect(entered.state?.key).toBe('M01');
  expect(
    readTeaching(
      saved,
      request,
      plan,
      assessment,
      'release',
      'binding',
      true,
      [],
    ),
  ).not.toHaveProperty('exampleId');
  expect(JSON.stringify(assessment)).toBe(before);
});
