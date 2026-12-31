import { buildPlan } from '../../ks/contract/application-plan';
import {
  applicationDialogue,
  recordWithdrawals,
  type ApplicationDialogueState,
  type TutorDecision,
} from './application-dialogue';
import {
  applyTeaching,
  batchTeaching,
  hydrateTeaching,
  readTeaching,
  type Teaching,
} from './application-teaching';
import {
  openingFeedback,
  readContributions,
  onlyQuestion,
  readAcademic,
} from './application-guidance';
import { readAnalysis } from './student-response-analysis';
import { teachingLanguage } from './teaching-language';
import { summaryFacts, closeSummary } from './application-summary';
import { readDiagnosis } from './application-diagnosis';

const question =
  'A cart travels 90 km in 2 hours. Find the average speed and justify it.';
const reference =
  'Divide distance by elapsed time. Check that the units are consistent. The speed is 45 km/h.';
const answer = '45 km/h';
const criteria = 'Value\nDerivation\nUnits';
const plan = buildPlan(question, reference, criteria, [], [], 'Science', false);
const input = {
  question,
  answer,
  externalCourseId: 'course',
  evaluationId: 'attempt',
  userId: 'learner',
  discipline: 'Science' as const,
  locale: 'en-GB' as const,
  teachingVersion: 'teaching.v1' as const,
  dialogueVersion: 'socratic.v2' as const,
  adaptive: true,
};
const report = {
  schemaVersion: 'application_feedback.v4' as const,
  overallBand: 'developing' as const,
  needsReview: false,
  reviewReason: null,
  whatYouDidWell: [],
  areasToImprove: [],
  dimensions: plan.dimensions.map((row, i) => ({
    ...row,
    process: 'unknown',
    result: i ? 'unknown' : 'correct',
    reason: 'Not shown',
    evidence: 'Missing work',
  })),
};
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
const bare = readAnalysis(
  { ...analysis(answer), reasoning: '', answerForm: 'conclusion_only' },
  answer,
)!;
const checks = [
  { key: 'c2', anchor: 'Divide distance' },
  { key: 'c3', anchor: 'units are consistent' },
];
const diagnosis: NonNullable<Teaching['diagnosis']> = {
  result: 'correct',
  key: 'c1',
  quote: answer,
  method: 'unshown',
  methodQuote: '',
  checks,
};
const sources = {
  reference,
  criteria,
  audit: [{ key: 'c1', resultEvidence: answer }],
};
const privateData = {
  diagnosis,
  answerCondition: 'partially_correct',
  optionalKeys: [],
  demonstrated: [],
  gaps: [],
};
const teaching = readTeaching(
  privateData,
  input,
  plan,
  report,
  'release',
  'binding',
  false,
  [],
  bare,
  sources,
)!;
const state: ApplicationDialogueState = {
  guidanceVersion: 1,
  key: 'basis',
  question: 'How did you find your result?',
  prompted: false,
  completed: [],
  returns: [],
  route: ['goal:c2', 'goal:c3', 'synthesis'],
};

const academic = {
  kind: 'alternative',
  relevance: 'equivalent',
  support: 'supported',
  coverage: 'complete',
  action: 'finish',
  goal: 'goal:c2',
  withdrawn: '',
};
it('A04 C05 restores audited quotes and mandatory keys even when compact grading omits all anchors', () => {
  const data = {
    ...privateData,
    diagnosis: {
      result: 'correct',
      key: 'c1',
      method: 'unshown',
      requiredKeys: ['c2', 'c3', 'invalid', 'c2'],
    },
  };
  const rows = report.dimensions.map((row, index) => ({
    ...row,
    evidence: index ? '' : answer,
  }));
  for (const compact of [false, true]) {
    const hydrated = hydrateTeaching(data, bare, rows, compact);
    const result = readTeaching(
      hydrated,
      input,
      plan,
      report,
      'release',
      'binding',
      false,
      [],
      bare,
      sources,
    );
    expect(result?.diagnosis?.quote).toBe(answer);
    expect(result?.diagnosis?.checks.map((c) => c.key)).toEqual(['c2', 'c3']);
    expect(
      batchTeaching(compact).properties.diagnosis.properties,
    ).not.toHaveProperty('quote');
  }
  expect(
    batchTeaching(true).properties.diagnosis.properties,
  ).not.toHaveProperty('checks');
});
it.each(['counterexample', 'alternative', 'argument', 'verification'])(
  'B02 B03 B04 B05 credits a supported hypothetical %s without treating the premise as a fact',
  async (kind) => {
    const message =
      'If the clock ran twice as fast, the recorded rate would be halved.';
    const test = replay(
      message,
      {
        academic: { ...academic, kind },
        verdict: 'correct',
        work: 'demonstration',
        resolved: 'yes',
        learnerQuote: message,
        analysis: {
          ...analysis(message),
          intent: 'hypothesis',
          stance: 'hypothesis',
          certainty: 'tentative',
        },
      },
      { ...state, completed: [{ key: 'goal:c3', outcome: 'independent' }] },
    );
    const result = await test.turn;
    expect(result.status).toBe('completed');
    expect(result.completed?.map((s) => s.key)).toEqual([
      'goal:c3',
      'goal:c2',
      'basis',
    ]);
    expect(result.text).toContain('possibility supports your argument');
    expect(test.decision.matchedCardId).toBeUndefined();
    expect(test.decision.overrideReason).toBe('supported_argument');
  },
);
it.each(['partial', 'none', 'conflict'])(
  'B09 never certifies a hypothetical with %s support',
  async (support) => {
    const message = 'What if the clock ran twice as fast?';
    const test = replay(message, {
      academic: { ...academic, support },
      verdict: 'correct',
      work: 'demonstration',
      resolved: 'yes',
      learnerQuote: message,
      analysis: {
        ...analysis(message),
        intent: 'hypothesis',
        stance: 'hypothesis',
        certainty: 'tentative',
      },
    });
    expect((await test.turn).state?.completed).toEqual([]);
    expect(test.decision.matchedCardId).toBeUndefined();
  },
);
it('B07 B08 removes only the withdrawn goal and preserves other work', async () => {
  const message = 'I retract my formula, the time unit is still valid.';
  const test = replay(
    message,
    {
      academic: { ...academic, goal: '', withdrawn: 'goal:c2' },
      verdict: 'correct',
      resolved: 'yes',
      work: 'revision',
      learnerQuote: message,
      analysis: { ...analysis(message), stance: 'correction' },
    },
    {
      ...state,
      completed: [
        { key: 'goal:c2', outcome: 'independent' },
        { key: 'goal:c3', outcome: 'independent' },
      ],
      progress: [
        { key: 'goal:c2', question: 'Why?', contribution: 'withdrawn' },
      ],
    },
  );
  const result = await test.turn;
  expect(result.state?.key).toBe('goal:c2');
  expect(result.state?.completed.map((s) => s.key)).toEqual([
    'goal:c3',
    'basis',
  ]);
  expect(
    result.state?.progress?.some((p) => p.contribution === 'withdrawn'),
  ).toBe(false);
});
it('L03 H04 keeps withdrawals through retry and accepts only new proof on the same goal', async () => {
  const key = 'goal:c2';
  const original = {
    ...state,
    progress: [
      { key, question: 'Why?', verified: true, contribution: 'Old reasoning.' },
    ],
  };
  const withdrawn: ApplicationDialogueState = { ...state, progress: [] };
  recordWithdrawals(withdrawn, original, key);
  expect(withdrawn.retracted).toEqual([key]);
  const replacement = {
    key,
    question: 'Why?',
    verified: true,
    contribution: 'I divided the travelled length by elapsed time.',
  };
  const retry = { ...withdrawn, retryable: true, progress: [replacement] };
  recordWithdrawals(retry, withdrawn);
  expect(retry.retracted).toEqual([key]);
  const tentative = {
    ...withdrawn,
    progress: [{ ...replacement, verified: false }],
  };
  recordWithdrawals(tentative, withdrawn);
  expect(tentative.retracted).toEqual([key]);
  const proven = {
    ...state,
    progress: [replacement],
    completed: [{ key, outcome: 'independent' as const }],
    retracted: tentative.retracted,
  };
  recordWithdrawals(proven, tentative);
  expect(proven.retracted).toEqual([]);
  const saved = structuredClone(proven);
  const facts = summaryFacts('scope', '', saved.progress, saved.completed);
  const summary = await closeSummary(facts, false, {}, () =>
    Promise.resolve({ unavailable: true }),
  );
  expect(summary?.text).toContain(replacement.contribution.replace(/\.$/u, ''));
  expect(summary?.text).not.toContain('Old reasoning');
});
it('C01 C02 C04 discards cross-language repeated purposes and separates feedback from the question', async () => {
  const message = 'I used the time and distance.';
  const test = replay(
    message,
    {
      analysis: { ...analysis(message), missingPart: 'definition' },
      work: 'demonstration',
      verdict: 'partial',
      probe: 'evidence',
      hint: '可以说说你的依据吗？',
    },
    {
      ...state,
      probes: [{ key: 'basis', purpose: 'evidence', gap: 'definition' }],
    },
  );
  expect((await test.turn).text).not.toContain('依据');
  expect(test.decision.repeated).toBe(true);
  expect(
    onlyQuestion(
      'Correct. Those values are right. How would you use the data?',
    ),
  ).toBe('How would you use the data?');
  expect(onlyQuestion('第一步正确。你的依据是什么？')).toBe('你的依据是什么？');
  expect(onlyQuestion('Why? How?')).toBe('');
  expect(onlyQuestion('Is it justified? Correct.')).toBe('');
  expect(onlyQuestion('Good! How does 5! compare with 6! here?')).toBe(
    'How does 5! compare with 6! here?',
  );
  expect(readAcademic({ ...academic, coverage: 'invented' })).toBeUndefined();
});
type Generated = Awaited<ReturnType<Parameters<typeof applicationDialogue>[5]>>;
function replay(
  message: string,
  result: Generated,
  prior: ApplicationDialogueState = state,
  next = 'How could you check your calculation?',
) {
  const decision: TutorDecision = {};
  const generate = jest.fn<
    ReturnType<Parameters<typeof applicationDialogue>[5]>,
    Parameters<Parameters<typeof applicationDialogue>[5]>
  >((_rules, _context, fields) =>
    Promise.resolve(
      fields.includes('verdict') ||
        (fields.includes('hint') && result.verdict === 'insufficient')
        ? result
        : fields.includes('summary')
          ? {
              summary: 'The units are consistent.',
              source: 'units are consistent',
            }
          : fields.includes('explanation')
            ? {
                explanation: 'The units are consistent.',
                evidenceIds: ['fake'],
              }
            : { question: next },
    ),
  );
  return {
    decision,
    generate,
    turn: applicationDialogue(
      {
        ...input,
        plan,
        assessment: report,
        teaching,
        state: prior,
        message,
        decision,
      },
      reference,
      criteria,
      [],
      [],
      generate,
    ),
  };
}

it('C06 connects an intermediate result to the conclusion before checking a downstream requirement', async () => {
  const message = 'My elapsed time was two hours.';
  const test = replay(
    message,
    {
      analysis: {
        ...analysis(message),
        answerForm: 'conclusion_only',
        reasoning: '',
        missingPart: 'units',
      },
      academic: {
        ...academic,
        kind: 'calculation',
        coverage: 'partial',
        action: 'advance',
        goal: '',
      },
      verdict: 'correct',
      work: 'demonstration',
      probe: 'new_clue',
      learnerQuote: message,
      hint: 'How would you check your units?',
    },
    {
      ...state,
      question: 'What time interval did you use?',
      observation: {
        key: 'basis',
        kind: 'method',
        quote: 'I calculated the interval.',
      },
    },
  );
  const reply = await test.turn;
  expect(reply.text).toContain('use this step');
  expect(reply.text).not.toContain('units');
  expect(reply.state?.completed).toEqual([]);
  expect(reply.state?.observation?.quote).toBe(message);
  expect(test.decision.overrideReason).toBe('missing_connection');
});

it.each(['method', 'demonstration'])(
  'B01 C01 distinguishes a method label from applied work (%s)',
  async (work) => {
    const message =
      work === 'method'
        ? 'I used division.'
        : 'I divided the total distance of 90 km by the elapsed time of 2 hours.';
    const test = replay(
      message,
      {
        analysis: analysis(message),
        academic: { ...academic, kind: 'method' },
        verdict: 'correct',
        work,
        probe: 'none',
        learnerQuote: message,
        resolved: 'yes',
        hint: 'What quantities went into your calculation?',
      },
      { ...state, completed: [{ key: 'goal:c3', outcome: 'independent' }] },
    );
    expect((await test.turn).status).toBe(
      work === 'method' ? 'active' : 'completed',
    );
  },
);

it('A01 R01 R02 R03 B01 recognises an audited non-final row without inflating the report', async () => {
  const saved = readTeaching(
    teaching,
    input,
    plan,
    report,
    'release',
    'binding',
    true,
    [],
    undefined,
    sources,
  );
  expect(saved?.diagnosis).toEqual(diagnosis);
  const before = structuredClone(report);
  const copy = structuredClone(report);
  applyTeaching(copy, saved);
  expect(copy).toEqual(before);
  const reply = await applicationDialogue(
    { ...input, assessment: copy, plan, teaching: saved, message: '' },
    reference,
    criteria,
    [],
    [],
    () => {
      throw Error('No provider needed');
    },
  );
  expect(reply.text).toMatch(
    /^Great! Your result is correct\.\s+Could you walk me through/,
  );
  expect(reply.state?.route).toEqual(state.route);
  expect(reply.state?.key).toBe('basis');
  expect(reply.text.match(/\?/g)).toHaveLength(1);
  expect(reply.text).not.toMatch(/45|units|distance|next,|c1|goal:/i);
  expect(copy).toEqual(before);
});
it.each([
  ['ungraded key', { key: 'c3' }],
  ['false quote', { quote: 'a result' }],
  ['claim inconsistent with row', { result: 'incorrect' }],
] as const)(
  'A04 A12 A15 R01 refuses to certify a result with %s',
  (_label, change) => {
    const got = readDiagnosis(
      { ...diagnosis, ...change },
      answer,
      question,
      report,
      [],
      sources,
      false,
      bare,
    );
    expect(got?.result).toBe('unknown');
    expect(openingFeedback({ ...teaching, diagnosis: got }, false)).not.toMatch(
      /correct/,
    );
  },
);
it('A13 R01 recognises only the verified result after split scoring and abstains on conflicts', () => {
  const split = {
    ...teaching,
    diagnosis: { ...diagnosis, result: 'unknown' as const, key: '', quote: '' },
  };
  expect(openingFeedback(split, false, report)).toContain(
    'this part is correct',
  );
  expect(
    openingFeedback(
      { ...teaching, diagnosis: { ...diagnosis, result: 'partial' } },
      false,
      report,
    ),
  ).toContain('this part is correct');
  expect(openingFeedback(split, true, report)).toContain('这部分结果是正确的');
  for (const result of ['partial', 'incorrect', 'correct']) {
    const other = structuredClone(report);
    other.dimensions[1].result = result;
    expect(openingFeedback(split, false, other)).toBe('');
  }
  expect(openingFeedback(split, false, { ...report, needsReview: true })).toBe(
    '',
  );
});
it('R19 E09 E16 discards stale, ambiguous, unverified or optional evidence', () => {
  const restore = (binding: string) =>
    readTeaching(
      teaching,
      input,
      plan,
      report,
      'release',
      binding,
      true,
      [],
      undefined,
      sources,
    );
  expect(restore('changed')).toBeUndefined();
  expect(
    readDiagnosis(
      diagnosis,
      answer,
      question,
      { ...report, needsReview: true },
      [],
      sources,
      false,
      bare,
    ),
  ).toBeUndefined();
  expect(
    readDiagnosis(
      diagnosis,
      answer,
      question,
      report,
      [],
      { reference: '' },
      false,
      bare,
    ),
  ).toBeUndefined();
  expect(
    readDiagnosis(
      diagnosis,
      answer,
      question,
      report,
      [],
      { ...sources, audit: [...sources.audit, ...sources.audit] },
      false,
      bare,
    )?.result,
  ).toBe('unknown');
  expect(
    readDiagnosis(
      {
        ...diagnosis,
        checks: [...checks, ...checks, { key: 'c1', anchor: 'unrelated' }],
      },
      answer,
      question,
      report,
      ['c3'],
      sources,
      false,
      bare,
    )?.checks,
  ).toEqual(checks.slice(0, 1));
});
it.each([
  ['A02 A03', 'correct', 'incorrect', 'result is correct'],
  ['A04', 'incorrect', 'unshown', 'needs another look'],
  ['A05', 'incorrect', 'valid', 'sound approach'],
  ['A06 A13', 'partial', 'partial', 'Part of your conclusion'],
  ['A11', 'open', 'unknown', 'interpretation'],
  ['A12', 'unknown', 'unknown', ''],
] as const)(
  '%s gives only the supported acknowledgement',
  (_name, result, method, part) => {
    const d: Teaching = {
      ...teaching,
      diagnosis: { ...teaching.diagnosis!, result, method },
    };
    expect(openingFeedback(d, false)).toContain(part);
    if (!part) expect(openingFeedback(d, false)).toBe('');
    expect(
      openingFeedback({ ...d, answerCondition: 'no_attempt' }, false),
    ).toBe('');
  },
);
it.each([
  [
    'Science',
    'I used conservation of energy instead.',
    'Could you show the energy terms you included?',
  ],
  [
    'Chinese Humanities',
    '我比较了两位作者的论点。',
    '你能分别举出两位作者的一个观点吗？',
  ],
  [
    'European Humanities',
    'I compared two contemporary accounts.',
    'Which detail from the accounts supports your view?',
  ],
  [undefined, 'I used a different method.', 'Could you show your first step?'],
] as const)(
  'A10 B06 B08 R04 R05 R06 R16 R21 follows the learner in %s',
  async (discipline, message, hint) => {
    const zh = discipline === 'Chinese Humanities';
    const request = {
      ...input,
      discipline,
      locale: zh ? ('zh-CN' as const) : ('en-GB' as const),
      question: zh
        ? '比较两段材料中的观点。'
        : 'Justify your conclusion using relevant evidence.',
      answer: zh ? '两者有区别。' : 'I disagree.',
      state,
      message,
    };
    const result = await applicationDialogue(
      request,
      zh
        ? '不同立场需要材料支持。'
        : 'Support any reasonable method with evidence.',
      undefined,
      [],
      [],
      () =>
        Promise.resolve({
          analysis: analysis(message),
          verdict: 'correct',
          work: 'method',
          hint,
          resolved: 'yes',
          learnerQuote: message,
        }),
    );
    expect(result.state).toMatchObject({
      prompted: false,
      completed: [],
      observation: { kind: 'method', quote: message },
      question: hint,
    });
    expect(result.text).toContain(hint);
    expect(result.text).not.toMatch(/probability|hawk|fitness|鹰|鸽/u);
  },
);
it('B09 B10 B11 R07 R08 verifies multiple contributions even when out of order and skips them', async () => {
  const first = 'I used the rate definition';
  const unit = 'kilometres per hour match the units';
  const method = 'the distance is divided by the travel time';
  const message = [first, unit, method].join(', ');
  const contributions = [
    { key: 'goal:c3', quote: unit },
    { key: 'goal:c2', quote: method },
  ];
  const test = replay(
    message,
    {
      analysis: analysis(message),
      work: 'demonstration',
      verdict: 'correct',
      learnerQuote: first,
      contributions,
      resolved: 'no',
    },
    state,
    'How can you justify your final result?',
  );
  const reply = await test.turn;
  expect(test.decision.contributionCount).toBe(2);
  expect(reply.state?.key).toBe('synthesis');
  expect(reply.state?.completed.map((s) => s.key)).toEqual([
    'goal:c3',
    'goal:c2',
    'basis',
  ]);
  expect(reply.state?.progress?.map((s) => s.contribution)).toContain(unit);
  expect(reply.state?.progress?.map((s) => s.contribution)).toContain(method);
  expect(test.generate.mock.calls[1][1]).toMatchObject({
    completed: reply.state?.completed,
  });
});
it('B03 B16 R08 rejects unsupported, duplicated, copied, contradicted and stale progress', () => {
  const message = 'The new evidence corrects an old claim.';
  const row = { key: 'goal:c3', quote: 'new evidence' };
  const valid = readAnalysis(analysis(message), message)!;
  const read = (values: unknown, changes: object = {}) =>
    readContributions(values, ['goal:c3'], message, 'old claim', {
      ...valid,
      ...changes,
    });
  expect(
    read([row, row, { ...row, key: 'goal:c4' }, { ...row, quote: 'unseen' }]),
  ).toEqual([row]);
  expect(read([row], { stance: 'quotation' })).toEqual([]);
  expect(read([row], { incorrectPart: row.quote })).toEqual([]);
  expect(read([row], { certainty: 'tentative' })).toEqual([]);
  expect(read(Array(9).fill(row))).toEqual([]);
});
it('R12 R13 R14 freezes all progress on a missing judgement', async () => {
  const before = structuredClone(state);
  const test = replay('I applied a formula.', { verdict: '' });
  const result = await test.turn;
  expect(result.state).toEqual({ ...state, retryable: true, recovery: 1 });
  expect(test.decision.action).toBe('retry');
  expect(result.text).not.toMatch(/probability|wrong|still open|event|\?/iu);
  expect(state).toEqual(before);
});
it('E06 E07 refuses a repeated hint or a leaked solution and preserves the first attempt', async () => {
  for (const hint of [state.question, 'Is the result 45 km/h?']) {
    const message = 'I tried something.';
    const test = replay(message, {
      verdict: 'partial',
      hint,
      analysis: analysis(message),
    });
    const reply = await test.turn;
    expect(reply.state?.retryable).toBe(true);
    expect(reply.text).not.toContain(hint);
    expect(reply.state?.prompted).toBe(false);
  }
});
it('E07 R15 repairs only an unsafe hint without judging the answer twice', async () => {
  const message = 'I am unsure which operation to use.';
  const generate = jest
    .fn<
      ReturnType<Parameters<typeof applicationDialogue>[5]>,
      Parameters<Parameters<typeof applicationDialogue>[5]>
    >()
    .mockResolvedValueOnce({
      verdict: 'partial',
      hint: 'Is the result 45 km/h?',
      analysis: analysis(message),
    })
    .mockResolvedValueOnce({ hint: 'What would a rate per hour measure?' });
  const reply = await applicationDialogue(
    { ...input, plan, assessment: report, teaching, state, message },
    reference,
    criteria,
    [],
    [],
    generate,
  );
  expect(generate).toHaveBeenCalledTimes(2);
  expect(generate.mock.calls[1][2]).toEqual(['hint']);
  expect(reply.text).toContain('What would a rate per hour measure?');
  expect(reply.text).not.toContain('45');
  expect(reply.state).toMatchObject({
    prompted: true,
    firstAttempt: message,
    completed: [],
  });
});
it('E08 R15 preserves assistance without credit when an explanation cannot be supported', async () => {
  const message = 'I still do not understand.';
  const prior = {
    ...state,
    prompted: true,
    firstAttempt: 'I am stuck.',
    hint: 'What does distance measure?',
  };
  const test = replay(
    message,
    {
      verdict: 'insufficient',
      analysis: {
        ...analysis(message),
        intent: 'unknown',
        answerForm: 'no_attempt',
        stance: 'none',
        claim: '',
        reasoning: '',
        correctPart: '',
      },
    },
    prior,
  );
  const reply = await test.turn;
  expect(reply.state).toMatchObject({ ...prior, retryable: true });
  expect(reply.text).not.toMatch(/units|45/);
});
it('B16 preserves a verified part of the first attempt without carrying an unsupported inference', async () => {
  const quote = 'I divided the distance by time';
  const message = 'I converted the duration to hours.';
  const prior = {
    ...state,
    prompted: true,
    firstAttempt: quote + ' but then guessed the units.',
    observation: {
      verified: true,
      kind: 'partial' as const,
      key: state.key,
      quote,
    },
  };
  const reply = await replay(
    message,
    {
      verdict: 'correct',
      work: 'demonstration',
      analysis: analysis(message),
      learnerQuote: message,
    },
    prior,
  ).turn;
  expect(reply.state?.progress?.[0].contribution).toBe(quote + '\n' + message);
  expect(reply.state?.completed[0].outcome).toBe('prompted');
});
it('C09 C12 D10 clears a withdrawn inference before applying a correction', async () => {
  const message = 'I meant distance divided by time.';
  const prior = {
    ...state,
    firstAttempt: 'A withdrawn claim',
    observation: {
      kind: 'partial' as const,
      key: state.key,
      quote: 'A withdrawn claim',
    },
    pendingMatch: {
      id: 'old',
      via: 'semantic' as const,
      evidence: 'claim',
      target: 'basis',
    },
  };
  const test = replay(
    message,
    {
      verdict: 'correct',
      work: 'revision',
      analysis: {
        ...analysis(message),
        stance: 'correction',
        intent: 'self_correction',
      },
      learnerQuote: message,
    },
    prior,
  );
  const reply = await test.turn;
  expect(reply.state?.progress?.[0].contribution).toBe(message);
  expect(reply.state?.pendingMatch).toBeUndefined();
  expect(test.decision.matchedCardId).toBeUndefined();
});
it.each([
  ['D01', 'en-GB', 'I compared the evidence.', 'en-GB'],
  ['D02', 'en-GB', '我比较了两份证据。', 'zh-CN'],
  ['D03', 'zh-CN', 'I compared both sources.', 'en-GB'],
  ['D04', 'en-GB', '我用了另一个 counterexample。', 'zh-CN'],
] as const)(
  '%s checks a method across content and response languages',
  async (_id, locale, message, expected) => {
    const language = teachingLanguage(message, undefined, locale);
    expect(language.locale).toBe(expected);
    const reply = await applicationDialogue(
      {
        ...input,
        contentLanguage: locale,
        locale: language.locale,
        plan,
        assessment: report,
        teaching,
        state,
        message,
      },
      reference,
      criteria,
      [],
      [],
      () =>
        Promise.resolve({
          verdict: 'partial',
          work: 'method',
          learnerQuote: message,
          analysis: analysis(message),
        }),
    );
    expect(reply.state?.observation?.quote).toBe(message);
    expect(reply.text).toMatch(expected === 'zh-CN' ? /方法/ : /method/);
    expect(reply.state?.prompted).toBe(false);
  },
);
it('B14 checks whether an expression also needs interpretation', async () => {
  const message = 'v=s/t';
  const result = {
    work: 'demonstration',
    learnerQuote: message,
    hint: 'What does each symbol represent?',
    analysis: { ...analysis(message), answerForm: 'calculation_only' },
  };
  const partial = await replay(message, { ...result, verdict: 'partial' }).turn;
  expect(partial.state?.completed).toEqual([]);
  expect(partial.text).toContain(result.hint);
  const formula = await replay(
    message,
    { ...result, verdict: 'correct' },
    { ...state, question: 'Which expression did you use?' },
  ).turn;
  expect(formula.state?.progress?.[0].contribution).toBe(message);
});
it('D07 a bare number cannot prove how the original answer was obtained', async () => {
  const message = '45';
  const test = replay(message, {
    verdict: 'correct',
    analysis: { ...bare, claim: message, correctPart: message },
    learnerQuote: message,
    hint: 'Which operation did you use?',
  });
  const reply = await test.turn;
  expect(reply.state?.completed).toEqual([]);
  expect(reply.state?.prompted).toBe(false);
});
it('D08 R17 accepts verified formula evidence even if unsafe to repeat in prose', async () => {
  const message = 'v=\\frac{s}{t}';
  const test = replay(message, {
    verdict: 'correct',
    learnerQuote: message,
    analysis: analysis(message),
  });
  const reply = await test.turn;
  expect(reply.state?.progress?.[0].contribution).toBe(message);
  expect(reply.text).not.toContain(message);
});

it.each([
  ['C01', 'I do not know.', 'unknown'],
  ['C03', 'Can I have a hint?', 'request_hint'],
  ['C04', 'Just tell me the answer.', 'request_answer'],
  ['C11', 'Could you give an example?', 'request_example'],
  ['C02', 'I cannot work out the next step.', 'confusion'],
] as const)(
  '%s helps without diagnosing or revealing the answer',
  async (_id, message, intent) => {
    const hint = 'Which quantity measures the time taken?';
    const test = replay(message, {
      verdict: 'insufficient',
      hint,
      analysis: {
        ...analysis(message),
        intent,
        stance: 'none',
        answerForm: 'no_attempt',
        reasoning: '',
        claim: '',
        correctPart: '',
      },
    });
    const reply = await test.turn;
    expect(reply.state).toMatchObject({
      firstAttempt: message,
      prompted: true,
      key: 'basis',
      completed: [],
    });
    expect(reply.text).toContain(hint);
    expect(reply.text).not.toMatch(/45|incorrect|wrong/);
    expect(test.decision.matchedCardId).toBeUndefined();
  },
);
it('R03 provides an overview on request without advancing or consuming a hint', async () => {
  const message = 'Could you outline the overall approach?';
  const test = replay(message, {
    verdict: 'insufficient',
    work: 'overview',
    hint: '45 km/h',
    analysis: {
      ...analysis(message),
      intent: 'clarify_question',
      stance: 'question',
      answerForm: 'no_attempt',
      claim: '',
      reasoning: '',
      correctPart: '',
    },
  });
  const reply = await test.turn;
  expect(reply.text).toContain('Identify what the task asks');
  expect(reply.text).toContain(state.question);
  expect(reply.text).not.toMatch(/45|goal:c/);
  expect(reply.state).toEqual(state);
  expect(test.decision.action).toBe('overview');
});
it('C10 D11 investigates a tentative explanation without forcing a restatement or treating it as an asserted error', async () => {
  const message =
    'An independent change in literacy could also have increased demand.';
  const test = replay(message, {
    verdict: 'partial',
    work: 'demonstration',
    hint: '',
    analysis: {
      ...analysis(message),
      intent: 'hypothesis',
      stance: 'hypothesis',
      certainty: 'tentative',
      correctPart: '',
    },
  });
  const reply = await test.turn;
  expect(reply.text).toContain('possibility affect your conclusion');
  expect(reply.text).not.toMatch(/own words|method|incorrect/);
  expect(reply.state).toMatchObject({ prompted: false, completed: [] });
  expect(test.decision.matchedCardId).toBeUndefined();
});
it.each([
  ['C07', 'Why are you asking me this?', 'clarify_question', 'question'],
  ['C08', 'I already answered that.', 'challenge', 'assertion'],
  ['C13', 'Why do you think my formula is wrong?', 'challenge', 'question'],
  ['D11', 'What if I assumed a different rate?', 'hypothesis', 'hypothesis'],
  [
    'A14',
    'I used both directions and I am unsure which is right.',
    'clarify_question',
    'none',
  ],
] as const)(
  '%s clarifies without consuming assistance or overwriting verified progress',
  async (_id, message, intent, stance) => {
    const hint = 'How does your calculation address the time given?';
    const previous = {
      ...state,
      completed: [{ key: 'goal:c3', outcome: 'independent' as const }],
    };
    const test = replay(
      message,
      {
        verdict: 'insufficient',
        work: 'clarification',
        hint,
        analysis: { ...analysis(message), intent, stance, correctPart: '' },
      },
      previous,
    );
    const reply = await test.turn;
    expect(reply.state).toMatchObject({
      question: hint,
      prompted: false,
      completed: previous.completed,
    });
    expect(test.decision.action).toBe('clarify');
  },
);
it('B04 B05 C06 C14 keeps only verified parts and focuses on the earliest independent error', async () => {
  const message =
    'I divided distance by time but I used minutes and I am stuck.';
  const hint = 'Which time unit is required in the result?';
  const test = replay(message, {
    verdict: 'partial',
    hint,
    analysis: {
      ...analysis(message),
      correctPart: 'divided distance by time',
      incorrectPart: 'I used minutes',
      confusionTarget: 'time units',
    },
  });
  const reply = await test.turn;
  expect(reply.text).toContain('divided distance by time');
  expect(reply.text).toContain(hint);
  expect(reply.state?.observation?.quote).toBe('divided distance by time');
  expect(reply.state?.completed).toEqual([]);
});
it('A08 D09 distinguishes a quotation from a reasoning error', async () => {
  const message = '90 km in 2 hours';
  const test = replay(message, {
    verdict: 'partial',
    analysis: {
      ...analysis(message),
      stance: 'quotation',
      answerForm: 'mixed_response',
      reasoning: '',
      correctPart: '',
    },
  });
  const reply = await test.turn;
  expect(reply.text).toContain('condition');
  expect(reply.state?.pendingMatch).toBeUndefined();
  expect(test.decision.matchSkipped).toBe('quoted_condition');
});
it('B07 B12 B13 B15 D05 D06 accepts equivalent notation, spelling and an alternative derivation with evidence', async () => {
  const message =
    'I used t for travel time. The distnace travelled per hour is the ratio of length to duration. I checked km per hour.';
  const test = replay(message, {
    verdict: 'correct',
    learnerQuote: 'I used t for travel time.',
    resolved: 'yes',
    analysis: analysis(message),
    contributions: [
      { key: 'goal:c2', quote: 'the ratio of length to duration' },
      { key: 'goal:c3', quote: 'I checked km per hour.' },
    ],
  });
  const reply = await test.turn;
  expect(reply.status).toBe('completed');
  expect(reply.completion).toBe('demonstrated');
  expect(reply.completed?.map((s) => s.key)).toEqual([
    'goal:c2',
    'goal:c3',
    'basis',
  ]);
});
it('A07 R16 starts a fresh task without assuming a misconception', async () => {
  const starter: Teaching = {
    ...teaching,
    answerCondition: 'no_attempt',
    answerForm: 'no_attempt',
    diagnosis: undefined,
  };
  const reply = await applicationDialogue(
    {
      ...input,
      answer: 'I don’t know',
      assessment: report,
      teaching: starter,
      message: '',
    },
    reference,
    criteria,
    [],
    [],
    () =>
      Promise.resolve({
        question: 'What information has the question given you?',
      }),
  );
  expect(reply.text).toBe('What information has the question given you?');
  expect(reply.state?.key).toBe('task');
});
it('A09 R07 ends when a complete justified answer is already recorded', async () => {
  const complete = {
    ...report,
    overallBand: 'strong' as const,
    dimensions: report.dimensions.map((row) => ({
      ...row,
      result: 'correct',
      process: 'correct',
    })),
  };
  const result = await applicationDialogue(
    {
      ...input,
      answer: 'The distance divided by time gives the average speed.',
      assessment: complete,
      plan,
      message: '',
    },
    reference,
    criteria,
    [],
    [],
    () => {
      throw Error('No new exercise needed');
    },
  );
  expect(result.status).toBe('completed');
  expect(result.completion).toBe('demonstrated');
});
it('R05 R15 leaves an unproved requirement open even if the model says resolved', async () => {
  const message = 'I divided by the elapsed time.';
  const result = await replay(message, {
    verdict: 'correct',
    learnerQuote: message,
    analysis: analysis(message),
    resolved: 'yes',
  }).turn;
  expect(result.state?.key).toBe('goal:c2');
  expect(result.text).not.toContain('45 km/h');
});
