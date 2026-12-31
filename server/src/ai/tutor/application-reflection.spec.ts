import { buildPlan } from '../../ks/contract/application-plan';
import {
  applicationDialogue,
  type ApplicationDialogueState,
  type TutorDecision,
} from './application-dialogue';
import type { Teaching } from './application-teaching';

const question = '绝对君主制是否必然意味着暴政？请说明理由。';
const answer = '我认为是，因为最后都是国王说了算。';
const reason = '最后都是国王说了算';
const reference = '法律传统可以限制君主的行为。要区分权力归属和行使方式。';
const criteria = '解释理由\n结合史料';
const plan = buildPlan(
  question,
  reference,
  criteria,
  [],
  [],
  'humanities',
  true,
);
const report = {
  schemaVersion: 'application_feedback.v4' as const,
  overallBand: 'developing' as const,
  needsReview: false,
  reviewReason: null,
  whatYouDidWell: [],
  areasToImprove: [],
  dimensions: plan.dimensions.map((row) => ({
    ...row,
    result: 'unknown',
    process: 'unknown',
    reason: '未验证',
    evidence: '',
  })),
};
const teaching: Teaching = {
  version: 'teaching.v1',
  answerCondition: 'partially_correct',
  answerForm: 'conceptual_reasoning',
  scope: 'attempt',
  optionalKeys: [],
  demonstrated: [],
  gaps: [],
  diagnosis: {
    result: 'open',
    quote: '我认为是',
    key: '',
    method: 'partial',
    methodQuote: reason,
    checks: [
      { key: 'c1', anchor: '解释理由' },
      { key: 'c2', anchor: '结合史料' },
    ],
  },
};
const input = {
  externalCourseId: 'course',
  userId: 'learner',
  question,
  answer,
  evaluationId: 'attempt',
  locale: 'zh-CN' as const,
  discipline: 'European Humanities' as const,
  dialogueVersion: 'socratic.v2' as const,
  teachingVersion: 'teaching.v1' as const,
  adaptive: true,
  message: '',
  assessment: report,
  plan,
  teaching,
};
const neutral = '怎样检验你提出的判断标准？';
const state: ApplicationDialogueState = {
  key: 'basis',
  question: neutral,
  completed: [],
  returns: [],
  prompted: false,
  guidanceVersion: 1,
};
const reasoning = (message: string) => ({
  intent: 'explain_reasoning',
  answerForm: 'conceptual_reasoning',
  stance: 'assertion',
  certainty: 'asserted',
  claim: message,
  reasoning: message,
  claimedCalculation: false,
  correctPart: '',
  incorrectPart: '',
  missingPart: '',
  confusionTarget: '',
});
type Turn = Parameters<typeof applicationDialogue>;
function run(parameters: Partial<Turn[0]>, generate: Turn[5]) {
  const decision: TutorDecision = {};
  const turn = applicationDialogue(
    { ...input, ...parameters, decision },
    reference,
    criteria,
    [],
    [],
    generate,
  );
  return { turn, decision };
}

it('F01 H01 I01 I02 reflects original evidence once without credit, a hint, or a changed report', async () => {
  const before = structuredClone(input);
  const generate = jest.fn(() =>
    Promise.resolve({ question: neutral, disclosure: 'safe' }),
  );
  const { turn, decision } = run({}, generate);
  const reply = await turn;
  expect(generate).toHaveBeenCalledTimes(1);
  expect(decision.reflection).toContain(reason);
  expect(reply.text).toBe([decision.reflection, neutral].join('\n\n'));
  expect(reply.text).not.toMatch(/正确|答对|法律|行使|评分/);
  expect(reply.state).toMatchObject({
    question: neutral,
    prompted: false,
    completed: [],
  });
  expect(reply.state?.hint).toBeUndefined();
  expect(reply.state?.firstAttempt).toBeUndefined();
  expect(input).toEqual(before);
});

it('F03 F04 omits unsupported feedback for a blank attempt or a disputed report', async () => {
  for (const item of [
    {
      answer: '不知道',
      teaching: { ...teaching, answerCondition: 'no_attempt' as const },
    },
    { assessment: { ...report, needsReview: true } },
  ]) {
    const { turn, decision } = run(item, () =>
      Promise.resolve({ question: neutral }),
    );
    expect((await turn).text).toBe(neutral);
    expect(decision.reflection).toBeUndefined();
  }
});

it('F04 F06 G01 acknowledges only audited work and targets the first independent error', async () => {
  const step = '我比较了两份材料';
  const assessment = structuredClone(report);
  assessment.dimensions[0].process = 'correct';
  const first = {
    key: 'c2',
    goal: 'task',
    kind: 'error',
    cause: '法律传统',
    cardId: '',
    quote: reason,
  };
  const downstream = {
    ...first,
    kind: 'propagated',
    cause: '后续结论',
    quote: '后面的判断',
  };
  const { turn, decision } = run(
    {
      assessment,
      answer: step + '。' + answer + '后面的判断。',
      teaching: {
        ...teaching,
        demonstrated: [{ key: 'c1', goal: 'reasoning', quote: step }],
        gaps: [downstream, first],
      },
    },
    (_prompt, context) => {
      expect(context).toMatchObject({
        remainingNeeds: [{ kind: 'error', goal: 'task', cause: '法律传统' }],
      });
      return Promise.resolve({ question: neutral });
    },
  );
  const reply = await turn;
  expect(decision.reflection).toContain(step);
  expect(reply.text).not.toMatch(/后面|法律|国王说了算/);
  expect(reply.state?.completed).toEqual([]);
});

it.each([
  ['是什么在约束着绝对君主？', 'safe'],
  ['法律传统在这里发挥了什么作用？', 'safe'],
  ['你如何看待两者的区别？', 'indirect'],
  ['还要怎样考虑这个问题？', 'uncertain'],
])('G01 G02 refuses an unsafe original probe %s', async (probe, disclosure) => {
  const { turn, decision } = run({}, () =>
    Promise.resolve({ question: probe, disclosure }),
  );
  const reply = await turn;
  expect(reply.text).not.toContain(probe);
  expect(reply.text).not.toMatch(/法律传统|约束着/);
  expect(reply.state?.question).toMatch(/？$/);
  expect(reply.state?.prompted).toBe(false);
  expect(decision.source).toBe('scaffold');
});

it('F05 H01 uses current reasoning on a clarification and leaves the unanswered goal open', async () => {
  const message = '我比较了两位君主作出的决定';
  const next = '你是怎样进行比较的？';
  const { turn, decision } = run({ state, message }, () =>
    Promise.resolve({
      verdict: 'partial',
      work: 'method',
      hint: next,
      analysis: reasoning(message),
    }),
  );
  const reply = await turn;
  expect(decision.reflection).toContain(message);
  expect(reply.text).not.toContain(reason);
  expect(reply.state).toMatchObject({
    key: state.key,
    prompted: false,
    completed: [],
    question: next,
  });
  expect(reply.state?.hint).toBeUndefined();
});

it('F05 G02 H04 replaces only a risky clue and saves the question without the reflection', async () => {
  const message = '我改主意了，不能凭这一点判断暴政';
  const claim = '不能凭这一点判断暴政';
  const next = '你会找什么证据验证这个新判断？';
  const generate = jest
    .fn<ReturnType<Turn[5]>, Parameters<Turn[5]>>()
    .mockResolvedValueOnce({
      verdict: 'partial',
      hint: '当时的法律怎样限制了他？',
      disclosure: 'indirect',
      analysis: {
        ...reasoning(message),
        claim,
        stance: 'correction',
        intent: 'self_correction',
      },
    })
    .mockResolvedValueOnce({
      hint: next,
      disclosure: 'safe',
      probe: 'evidence',
    });
  const { turn, decision } = run({ state, message }, generate);
  const reply = await turn;
  expect(generate).toHaveBeenCalledTimes(2);
  expect(generate.mock.calls[1][2]).toEqual(['hint']);
  expect(decision.reflection).toContain(claim);
  expect(reply.text).not.toMatch(/法律|答对/);
  expect(reply.state).toMatchObject({
    prompted: false,
    firstAttempt: message,
    question: next,
  });
  expect(reply.state?.pendingMatch).toBeUndefined();
});

it('G03 quotes a verified learner value without supplying it in the probe or inferring a method', async () => {
  const scienceQuestion =
    'A hiker travels 18 km in 3 hours. Find the average speed and justify your calculation.';
  const scienceReference = 'The average speed is 6 km/h.';
  const sciencePlan = buildPlan(
    scienceQuestion,
    scienceReference,
    undefined,
    [],
    [],
    'Science',
    false,
  );
  const message = 'I obtained 6 km/h, but I cannot justify it.';
  const hint = 'What does the unit of speed tell you?';
  const reply = await applicationDialogue(
    {
      ...input,
      locale: 'en-GB',
      discipline: 'Science',
      question: scienceQuestion,
      answer: 'I am unsure.',
      message,
      state: { ...state, question: 'What was your result and why?' },
      plan: sciencePlan,
      assessment: undefined,
      teaching: undefined,
    },
    scienceReference,
    undefined,
    [],
    [],
    () =>
      Promise.resolve({
        verdict: 'partial',
        hint,
        probe: 'new_clue',
        disclosure: 'safe',
        analysis: {
          ...reasoning(message),
          answerForm: 'mixed_response',
          reasoning: '',
          claim: '6 km/h',
          correctPart: '6 km/h',
          confusionTarget: 'justification',
        },
      }),
  );
  expect(reply.text).toContain('6 km/h');
  expect(reply.text).not.toMatch(/method|divide/iu);
  expect(reply.state).toMatchObject({ prompted: true, hint, completed: [] });
});

it('H03 avoids replacing a pending question with a leading regeneration', async () => {
  const { turn } = run({ state, regenerate: neutral }, () =>
    Promise.resolve({ text: '是什么在限制君主的行为？' }),
  );
  const reply = await turn;
  expect(reply.text).toBe(neutral);
  expect(reply.state).toEqual(state);
});
