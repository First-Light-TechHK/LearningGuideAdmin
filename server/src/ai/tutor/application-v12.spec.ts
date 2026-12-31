import { buildPlan } from '../../ks/contract/application-plan';
import {
  applicationDialogue,
  type ApplicationDialogueState,
  type TutorDecision,
} from './application-dialogue';
import { closeSummary, summaryFacts } from './application-summary';
import type { Teaching } from './application-teaching';

type Turn = Parameters<typeof applicationDialogue>;
type Generated = Awaited<ReturnType<Turn[5]>>;
const question =
  'A cart travels 90 km in 2 hours. Explain how to find its average speed and check the result.';
const reference =
  'Divide distance by elapsed time. The average speed is 45 km/h. Check the result by reverse multiplication.';
const criteria = 'Derivation\nResult\nVerification';
const plan = buildPlan(question, reference, criteria, [], [], 'Science', false);
const checks = [
  { key: 'c1', anchor: 'Divide distance by elapsed time' },
  { key: 'c2', anchor: 'The average speed is 45 km/h' },
  { key: 'c3', anchor: 'reverse multiplication' },
];
const teaching: Teaching = {
  version: 'teaching.v1',
  scope: 'attempt',
  answerForm: 'conceptual_reasoning',
  answerCondition: 'partially_correct',
  optionalKeys: [],
  demonstrated: [],
  gaps: [],
  diagnosis: {
    key: '',
    result: 'open',
    quote: '',
    method: 'partial',
    methodQuote: 'I compared the measurements',
    checks,
  },
};
const input = {
  question,
  answer: 'I compared the measurements and added them together.',
  externalCourseId: 'course',
  evaluationId: 'attempt',
  userId: 'learner',
  locale: 'en-GB' as const,
  discipline: 'Science' as const,
  dialogueVersion: 'socratic.v2' as const,
  teachingVersion: 'teaching.v1' as const,
  adaptive: true,
  message: '',
  plan,
  teaching,
  assessment: {
    schemaVersion: 'application_feedback.v4' as const,
    overallBand: 'developing' as const,
    needsReview: false,
    reviewReason: null,
    whatYouDidWell: [],
    areasToImprove: [],
    dimensions: plan.dimensions.map((d) => ({
      ...d,
      result: 'unknown',
      process: 'unknown',
      reason: 'Pending',
      evidence: '',
    })),
  },
};
const state: ApplicationDialogueState = {
  guidanceVersion: 1,
  key: 'basis',
  question: 'How did you find the result?',
  prompted: false,
  completed: [],
  returns: [],
};
const neutral = 'What evidence supports your choice?';
const analysis = (message: string) => ({
  intent: 'explain_reasoning',
  stance: 'assertion',
  certainty: 'asserted',
  answerForm: 'conceptual_reasoning',
  claim: message,
  reasoning: message,
  correctPart: message,
  incorrectPart: '',
  missingPart: '',
  claimedCalculation: false,
  confusionTarget: '',
});
function turn(
  overrides: Partial<Turn[0]>,
  result: Generated = {},
  cards: Turn[3] = [],
) {
  return applicationDialogue(
    { ...input, ...overrides },
    reference,
    criteria,
    cards,
    cards.map((c) => c.id),
    (_rules, _data, fields) =>
      Promise.resolve(
        fields.includes('question') ? { question: neutral, ...result } : result,
      ),
  );
}
const accepted = 'I divided the distance by the duration.';
const advance = (prior: ApplicationDialogueState) =>
  turn(
    { state: prior, message: accepted },
    {
      verdict: 'correct',
      work: 'demonstration',
      analysis: analysis(accepted),
      learnerQuote: accepted,
    },
  );

describe('F01–G05 adaptive original answer and multi-goal scope', () => {
  it.each([
    '46 km/h',
    '44.5 km/h',
    '90/3',
    '5 mph',
    '7 m/s',
    'v=d+t',
    '48',
    '12.5',
  ])(
    'may neutrally inspect a student expression without endorsing it (%s)',
    async (value) => {
      const probe =
        'How would you check your expression ' +
        value +
        ' against the observations?';
      const reply = await turn(
        {
          answer:
            'I compared the measurements. My expression is ' + value + '.',
        },
        { question: probe, disclosure: 'student_quote' },
      );
      expect(reply.state?.question).toBe(probe);
      expect(reply.text).not.toMatch(
        /correct|45 km\/h|reverse multiplication/i,
      );
      expect(reply.state?.completed).toEqual([]);
    },
  );
  it.each([
    ['How would you verify 45 km/h?', 'safe'],
    ['What does reverse multiplication show here?', 'safe'],
    [
      'How could you use reverse multiplication to check this?',
      'student_quote',
    ],
    ['How would you divide distance by elapsed time?', 'safe'],
    ['What would you test next?', 'indirect'],
    ['What would you use as your evidence?', 'direct'],
    ['Which observations matter here?', 'uncertain'],
    [
      'How would you check your expression 46 km/h against the observations?',
      'student_quote',
    ],
  ])(
    'blocks unintroduced or uncertain material in %s',
    async (probe, disclosure) => {
      const reply = await turn({}, { question: probe, disclosure });
      expect(reply.state?.question).not.toBe(probe);
      expect(reply.text).not.toMatch(
        /4[56] km\/h|reverse multiplication|divide distance/i,
      );
      expect(reply.state?.key).toBe('goal:c1');
    },
  );
  const card = {
    id: 'later',
    name: 'Second misconception',
    description: '',
    definitions: [],
    questions: [],
    answerMd: 'Check the result by reverse multiplication.',
  };
  const routePlan = { ...plan, links: [card.id] };
  const gap = (key: string, kind: string, cardId = '') => ({
    key,
    kind,
    goal: 'reasoning',
    cause: 'private diagnosis',
    quote: kind === 'error' ? 'added them together' : '',
    cardId,
  });
  it.each([
    ['missing', 'c2'],
    ['error', 'c2'],
    ['missing', 'c3'],
    ['error', 'c3'],
    ['propagated', 'c3'],
    ['uncertain', 'c3'],
  ])('keeps %s separate from a later card on %s', async (kind, later) => {
    const first = kind === 'propagated' ? 'c2' : 'c1';
    const gaps = [
      gap('c1', kind),
      ...(kind === 'propagated' ? [gap('c2', 'missing')] : []),
      gap(later, 'error', card.id),
    ];
    const reply = await turn(
      {
        plan: routePlan,
        teaching: {
          ...teaching,
          gaps,
          diagnosis: {
            ...teaching.diagnosis!,
            checks: checks.slice(first === 'c2' ? 1 : 0),
          },
        },
      },
      {},
      [card],
    );
    expect(reply.state?.key).toBe(
      kind === 'uncertain' ? 'basis' : 'goal:' + first,
    );
    const route = reply.state!.route!;
    expect(route.indexOf(card.id)).toBeGreaterThan(
      route.indexOf('goal:' + first),
    );
    expect(route.indexOf(card.id)).toBeLessThan(route.indexOf('goal:' + later));
    expect(reply.text).not.toMatch(
      /private diagnosis|reverse multiplication|Second misconception/,
    );
  });
  it.each([
    'I was told that',
    'Someone claims that',
    'The worksheet says',
    'I am not claiming that',
    'I doubt that',
    'I wonder whether',
  ])('does not credit unsupported ownership (%s)', async (lead) => {
    const quote = 'distance and time should be added';
    const answer = lead + ' ' + quote + '.';
    const reply = await turn({
      answer,
      assessment: {
        ...input.assessment,
        dimensions: input.assessment.dimensions.map((d) => ({
          ...d,
          process: 'correct',
        })),
      },
      teaching: {
        ...teaching,
        demonstrated: [{ key: 'c1', goal: 'task', quote }],
        diagnosis: { ...teaching.diagnosis!, methodQuote: quote },
      },
    });
    expect(reply.text).not.toMatch(/correct|well done|right|verified/i);
    expect(reply.state?.completed).toEqual([]);
  });
  it.each(['c1', 'c2', 'c3'])(
    'retains a saved goal through a blocked probe on %s',
    async (key) => {
      const prior = { ...state, key: 'goal:' + key };
      const message = 'I used both measurements.';
      const reply = await turn(
        { state: prior, message },
        {
          verdict: 'partial',
          work: 'demonstration',
          analysis: analysis(message),
          hint: 'How would you verify 45 km/h?',
          disclosure: 'direct',
        },
      );
      expect(reply.text).not.toContain('45 km/h');
      expect(reply.state?.key).toBe(prior.key);
      expect(reply.state?.completed).toEqual([]);
      expect(reply.state?.prompted).toBe(false);
    },
  );
  it.each(['c1', 'c2', 'c3'])(
    'keeps a propagated diagnosis out of the learner prompt (%s)',
    async (key) => {
      const reply = await turn(
        {
          teaching: { ...teaching, gaps: [gap(key, 'propagated', card.id)] },
          plan: routePlan,
        },
        {},
        [card],
      );
      expect(reply.state?.route).not.toContain(card.id);
      expect(reply.text).not.toMatch(
        /private diagnosis|reverse multiplication/,
      );
    },
  );
  it.each([
    'What does reverse multiplication imply?',
    'How would you verify 45 km/h?',
    'How can you divide distance by elapsed time?',
  ])('blocks %s in a second-stage hint', async (hint) => {
    const message = 'I compared the measurements.';
    const reply = await turn(
      { state: { ...state, key: 'goal:c1' }, message },
      {
        verdict: 'partial',
        work: 'demonstration',
        analysis: analysis(message),
        hint,
        disclosure: 'safe',
      },
    );
    expect(reply.text).not.toContain(hint);
    expect(reply.state?.hint).not.toBe(hint);
    expect(reply.state?.completed).toEqual([]);
  });
  it.each(['c1', 'c2', 'c3'])(
    'removes conflicting evidence before praise on %s',
    async (key) => {
      const message = 'I added the two measurements.';
      const reply = await turn(
        { state: { ...state, key: 'goal:' + key }, message },
        {
          verdict: 'partial',
          analysis: {
            ...analysis(message),
            incorrectPart: 'added the two measurements',
          },
          hint: neutral,
        },
      );
      expect(reply.text).not.toMatch(/correct|verified|well done/i);
      expect(reply.state?.observation).toBeUndefined();
      expect(reply.state?.completed).toEqual([]);
    },
  );
  it('F01 F02 does not certify a mismatched diagnosis or close an unmet requirement', async () => {
    const reply = await turn({
      assessment: { ...input.assessment, overallBand: 'strong' },
      teaching: {
        ...teaching,
        answerCondition: 'correct',
        diagnosis: {
          ...teaching.diagnosis!,
          result: 'correct',
          quote: '45 km/h',
          key: 'c2',
        },
      },
    });
    expect(reply.status).toBe('active');
    expect(reply.text).not.toMatch(/45 km\/h|correct|includes the reasoning/i);
    expect(reply.state?.key).toBe('goal:c1');
  });
  it('F03 a missing answer cannot acquire a misconception or feedback from an old diagnosis', async () => {
    const reply = await turn(
      {
        answer: '',
        plan: routePlan,
        teaching: {
          ...teaching,
          answerCondition: 'no_attempt',
          answerForm: 'no_attempt',
          gaps: [gap('c1', 'error', card.id)],
        },
      },
      {},
      [card],
    );
    expect(reply.state?.route).not.toContain(card.id);
    expect(reply.text).toBe(neutral);
  });
  it('F05 a new supported contribution bypasses the original misconception on the same goal', async () => {
    const quote = 'I checked the result against the observations.';
    const message = accepted + ' ' + quote;
    const reply = await turn(
      {
        state: { ...state, key: 'goal:c1' },
        message,
        plan: routePlan,
        teaching: { ...teaching, gaps: [gap('c2', 'error', card.id)] },
      },
      {
        verdict: 'correct',
        work: 'demonstration',
        analysis: {
          ...analysis(message),
          stance: 'correction',
          intent: 'self_correction',
        },
        learnerQuote: accepted,
        contributions: [{ key: 'goal:c2', quote }],
      },
      [card],
    );
    expect(reply.state?.key).toBe('goal:c3');
    expect(reply.state?.completed.map((row) => row.key)).toEqual([
      'goal:c2',
      'goal:c1',
    ]);
    expect(reply.text).not.toMatch(/added them together|private diagnosis/);
  });
  it('F06 defers a propagated error without deleting the requirement from a legacy diagnosis', async () => {
    const reply = await turn({
      teaching: {
        ...teaching,
        gaps: [gap('c1', 'propagated'), gap('c2', 'error')],
      },
    });
    expect(reply.state?.key).toBe('goal:c2');
    expect(reply.state?.route).toContain('goal:c1');
  });
  it('G04 H05 a justified alternative reaching every outstanding goal can close without another probe', async () => {
    const message =
      'I used equal hourly segments because the rate is constant.';
    const reply = await turn(
      {
        message,
        state: {
          ...state,
          key: 'goal:c3',
          completed: [
            { key: 'goal:c1', outcome: 'independent' },
            { key: 'goal:c2', outcome: 'independent' },
          ],
        },
      },
      {
        verdict: 'correct',
        work: 'demonstration',
        learnerQuote: message,
        analysis: analysis(message),
        resolved: 'yes',
        unavailable: true,
      },
    );
    expect(reply.status).toBe('completed');
    expect(reply.text).toContain(message);
    expect(reply.text).not.toContain('?');
  });
});

describe('G02 H03 explanation isolation and retry', () => {
  it('G05 protects an unintroduced relationship formed by the explanation and the next question together', async () => {
    const explanation = 'The length of the journey gives the distance.';
    const probe = 'Per hour, what quantity could you find?';
    const message = 'Please explain.';
    const later = 'distance per hour';
    const reply = await applicationDialogue(
      {
        ...input,
        message,
        teaching: {
          ...teaching,
          diagnosis: {
            ...teaching.diagnosis!,
            checks: [checks[0], { key: 'c2', anchor: later }],
          },
        },
        state: {
          ...state,
          key: 'goal:c1',
          question: 'How could distance and duration be compared?',
          prompted: true,
        },
      },
      reference,
      'Derivation\n' + later + '\nVerification',
      [],
      [],
      (_rules, _data, fields) =>
        Promise.resolve(
          fields.includes('verdict')
            ? {
                verdict: 'insufficient',
                analysis: {
                  ...analysis(message),
                  stance: 'none',
                  intent: 'request_explanation',
                  answerForm: 'no_attempt',
                  reasoning: '',
                  correctPart: '',
                  claim: '',
                },
              }
            : fields.includes('explanation')
              ? { explanation, evidenceIds: ['R1'] }
              : { question: probe, disclosure: 'safe' },
        ),
    );
    expect(reply.text).toContain(explanation);
    expect(reply.text).not.toContain(probe);
    expect(reply.state?.key).toBe('goal:c2');
  });
  it.each([
    ['Divide distance by elapsed time.', true],
    [
      'Divide distance by elapsed time. Check the result by reverse multiplication.',
      false,
    ],
    ['Divide distance by elapsed time. The average speed is 45 km/h.', false],
  ] as const)(
    'checks the explanation separately from the following question (%s)',
    async (explanation, allowed) => {
      const prior = {
        ...state,
        key: 'goal:c1',
        question: 'How would you compare distance and elapsed time?',
        prompted: true,
        firstAttempt: 'I am stuck.',
        hint: 'What does each measurement represent?',
      };
      const message = 'Please explain.';
      const decision: TutorDecision = {};
      const reply = await applicationDialogue(
        { ...input, decision, message, state: prior },
        reference,
        criteria,
        [],
        [],
        (_rules, _data, fields) =>
          Promise.resolve(
            fields.includes('verdict')
              ? {
                  verdict: 'insufficient',
                  analysis: {
                    ...analysis(message),
                    stance: 'none',
                    intent: 'request_explanation',
                    answerForm: 'no_attempt',
                    reasoning: '',
                    correctPart: '',
                    claim: '',
                  },
                }
              : fields.includes('explanation')
                ? { explanation, evidenceIds: ['R1'] }
                : { question: 'How do you get 45 km/h?', disclosure: 'direct' },
          ),
      );
      expect(reply.text).not.toMatch(/45 km\/h|reverse multiplication/i);
      if (allowed) {
        expect(reply.text).toContain(explanation);
        expect(reply.state?.completed).toEqual([
          { key: prior.key, outcome: 'explained' },
        ]);
        expect(reply.state?.key).toBe('goal:c2');
        expect(reply.state?.prompted).toBe(false);
      } else {
        expect(decision.explanationIssue).toBe('unsafe_explanation');
        expect(reply.state).toMatchObject({ ...prior, retryable: true });
      }
    },
  );
});

describe('H04 verified summary evidence across turns', () => {
  for (const mode of ['model', 'fallback'] as const) {
    it.each([
      ['old progress', 'independent', undefined, false],
      ['unverified partial', 'prompted', false, false],
      ['explained', 'explained', true, false],
      ['withdrawn', undefined, true, false],
      ['verified learner', 'independent', true, true],
      ['verified with support', 'prompted', true, true],
      ['unverified independent', 'independent', false, false],
      ['legacy prompted', 'prompted', undefined, false],
      ['legacy explained', 'explained', undefined, false],
      ['different goal', 'independent', true, false],
    ] as const)(mode + ' / %s', async (label, outcome, verified, allow) => {
      const progress = [
        { key: 'goal:c1', question: neutral, contribution: accepted, verified },
      ];
      const facts = summaryFacts(
        'attempt',
        reference,
        progress,
        outcome
          ? [
              {
                key: label === 'different goal' ? 'goal:c2' : 'goal:c1',
                outcome,
              },
            ]
          : [],
      );
      expect(facts.some((f) => f.text === accepted)).toBe(allow);
      const first = facts[0];
      const decision: TutorDecision = {};
      const reply = await closeSummary(facts, false, decision, () =>
        Promise.resolve(
          mode === 'fallback'
            ? { unavailable: true }
            : { points: [{ text: first.text, evidenceIds: [first.id] }] },
        ),
      );
      expect(reply.text.includes(accepted)).toBe(allow);
      expect(reply.text.includes('With guidance')).toBe(
        allow && outcome === 'prompted',
      );
      expect(reply.fallback).toBe(mode === 'fallback');
    });
  }
  it.each([
    ['legacy partial', 'partial', undefined, 'basis', false],
    ['explicitly unverified', 'partial', false, 'basis', false],
    ['wrong goal', 'partial', true, 'task', false],
    ['method only', 'method', true, 'basis', false],
    ['clarification', 'clarification', true, 'basis', false],
    ['verified first step', 'partial', true, 'basis', true],
  ] as const)(
    'rechecks %s before merging into progress',
    async (_label, kind, verified, key, allow) => {
      const quote = 'I measured the elapsed time.';
      const observation = { key, kind, quote, verified };
      const reply = await advance({
        ...state,
        firstAttempt: quote,
        prompted: true,
        observation,
      });
      expect(reply.state?.progress?.[0]).toMatchObject({
        verified: true,
        contribution: allow ? quote + '\n' + accepted : accepted,
      });
      const facts = summaryFacts(
        'attempt',
        '',
        reply.state?.progress,
        reply.state!.completed,
      );
      expect(facts.some((f) => f.text === quote)).toBe(allow);
      expect(facts.some((f) => f.text === accepted)).toBe(true);
    },
  );
  it.each(['incorrect', 'insufficient', 'conflict', 'unsupported method'])(
    'does not upgrade %s into a summary fact after a later correct answer',
    async (kind) => {
      const message = 'I multiplied both quantities.';
      const reply = await turn(
        { message, state },
        {
          verdict:
            kind === 'incorrect' || kind === 'insufficient' ? kind : 'partial',
          work: kind === 'unsupported method' ? 'method' : 'demonstration',
          hint: neutral,
          analysis: {
            ...analysis(message),
            incorrectPart: kind === 'conflict' ? message : '',
          },
        },
      );
      const next = await advance(reply.state!);
      const facts = summaryFacts(
        'attempt',
        '',
        next.state?.progress,
        next.state!.completed,
      );
      expect(facts.map((f) => f.text)).toEqual([accepted]);
      expect(JSON.stringify(next.state?.progress)).not.toContain(message);
    },
  );
});

describe('H01–H05 help, recovery and regeneration', () => {
  it('H03 rewording a failed retry keeps previously delivered help and eligibility to retry', async () => {
    const prior = {
      ...state,
      recovery: 1,
      retryable: true,
      prompted: true,
      hint: 'What does the unit of speed tell you?',
    };
    const reply = await turn(
      { state: prior, regenerate: prior.hint },
      { text: 'How would you verify 45 km/h?', disclosure: 'safe' },
    );
    expect(reply.state).toEqual(prior);
    expect(reply.text).toBe(prior.hint);
  });
  it.each([
    neutral,
    'Which operation did you use?',
    'How could you test your claim?',
    'What led you to that view?',
    'How would you explain your approach?',
  ])('neutral question preserves an independent attempt (%s)', async (hint) => {
    const message = 'I combined the measurements.';
    const reply = await turn(
      { state, message },
      {
        verdict: 'partial',
        analysis: { ...analysis(message), correctPart: '' },
        hint,
        probe: 'new_clue',
      },
    );
    expect(reply.state).toMatchObject({
      prompted: false,
      key: 'basis',
      question: hint,
    });
    expect(reply.state?.hint).toBeUndefined();
    const next = await advance(reply.state!);
    expect(next.state?.completed[0]).toEqual({
      key: 'basis',
      outcome: 'independent',
    });
  });
  it.each([
    ['How would you verify 45 km/h?', 'safe'],
    ['How could reverse multiplication help?', 'student_quote'],
    ['What should you do next?', 'uncertain'],
    ['What does each measurement mean?', 'direct'],
    ['What does the unit of speed tell you?', 'safe'],
  ])('cannot add help on regenerate (%s)', async (text, disclosure) => {
    const reply = await turn(
      { state, regenerate: state.question },
      { text, disclosure },
    );
    expect(reply.text).toBe(state.question);
    expect(reply.state).toEqual(state);
  });
  it('K04 L05 keeps an observation clue at L2 through delivery and regeneration', async () => {
    const message = 'I used both measurements.';
    const hint = 'What role does elapsed time play here?';
    const reply = await turn(
      { state, message },
      {
        verdict: 'partial',
        hint,
        probe: 'new_clue',
        analysis: { ...analysis(message), correctPart: '' },
      },
    );
    expect(reply.text).toContain(hint);
    expect(reply.state).toMatchObject({ key: 'basis', prompted: true, hint });
    const text = 'What role does elapsed time play in this comparison?';
    const lost = await turn(
      { state: reply.state, regenerate: hint },
      { text: 'Why?', disclosure: 'safe' },
    );
    expect(lost.text).toBe(hint);
    expect(lost.state).toEqual(reply.state);
    const regenerated = await turn(
      { state: reply.state, regenerate: hint },
      { text, disclosure: 'safe' },
    );
    expect(regenerated.text).toBe(text);
    expect(regenerated.state).toMatchObject({
      key: 'basis',
      prompted: true,
      hint: text,
    });
  });
  it.each(['evidence', 'clarification', 'method', 'new_clue', 'none'])(
    'classifies real support by content even when labelled %s',
    async (probe) => {
      const hint = 'What does the unit of speed tell you?';
      const message = 'I used both numbers.';
      const reply = await turn(
        { state, message },
        {
          verdict: 'partial',
          hint,
          probe,
          analysis: { ...analysis(message), correctPart: '' },
        },
      );
      expect(reply.state).toMatchObject({ key: 'basis', prompted: true, hint });
      const regenerated = await turn(
        { state: reply.state, regenerate: hint },
        { text: 'How would you verify 45 km/h?', disclosure: 'direct' },
      );
      expect(regenerated.text).toBe(hint);
      expect(regenerated.state).toEqual(reply.state);
      const next = await advance(regenerated.state!);
      expect(next.state?.completed[0]).toEqual({
        key: 'basis',
        outcome: 'prompted',
      });
    },
  );
});
