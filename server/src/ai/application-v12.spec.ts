import { buildPlan } from '../ks/contract/application-plan';
import { teachingIssue } from './tutor/application-teaching';
import {
  answerSegments,
  answerScope,
  auditSpans,
  inspectAnswer,
  resolveProof,
  validProof,
} from './tutor/application-answer-evidence';
import { collectBatch } from './application-batch';
import { applicationSampling } from './application-assessment-policy';
import {
  learningGoals,
  goalProgress,
  duplicateProbe,
} from './tutor/application-learning-goals';
import {
  readContributions,
  supportedArgument,
} from './tutor/application-guidance';
import { decideContribution } from './tutor/application-decision';
import {
  summaryFacts,
  verifyPoint,
  closeSummary,
} from './tutor/application-summary';
import type { TutorDecision } from './tutor/application-dialogue';
const request = {
  userId: 'u',
  evaluationId: 'e',
  externalCourseId: 'c',
  question: 'Compare the accounts and justify a preference.',
  locale: 'en-GB' as const,
  answer: '甲有记录，乙靠回忆。I prefer A.',
};
const plan = buildPlan(
  request.question,
  'Different views are possible.',
  '[Sources] Compare\n[View] Justify',
  [],
  [],
  'humanities',
  false,
);
const parts = answerSegments(request.answer);
const scope = answerScope(request);
const analysis = {
  answerForm: 'conclusion_only',
  stance: 'assertion',
  certainty: 'asserted',
  intent: 'answer',
  claimedCalculation: false,
  claim: 'S2',
  correctPart: 'S1',
  incorrectPart: '',
  reasoning: '',
  missingPart: 'justification',
  confusionTarget: '',
};
const audit = [
  {
    key: 'c1',
    resultEvidenceIds: ['S1'],
    processEvidenceIds: ['S1'],
    disclosure: 'safe',
  },
  {
    key: 'c2',
    resultEvidenceIds: ['S2'],
    processEvidenceIds: [],
    disclosure: 'safe',
  },
];
const mixed = inspectAnswer(analysis, request.answer, parts, audit);
const row = {
  result: 'partial',
  process: 'partial',
  reason: 'A comparison is present.',
};
const payload = {
  dimensions: { c1: row, c2: { ...row, process: 'unknown' } },
  analysis: mixed.value,
  audit,
};
const run = (data: object, prior: unknown[] = []) =>
  collectBatch(
    request,
    plan,
    'Different views are possible.',
    prior,
    plan.dimensions,
    data,
  );

it('A01 A02 E16 E29 keeps exact offsets, table rows, formula blocks, decimal points and bounded length', () => {
  const answer = '  一段。\r\n  Cost 1.25. Next!\n|a. b|1.23|\n$$x=1.2;\ny=2$$';
  const rows = answerSegments(answer);
  expect(rows.map((r) => r.text)).toEqual([
    '一段。',
    'Cost 1.25.',
    'Next!',
    '|a. b|1.23|',
    '$$x=1.2;\ny=2$$',
  ]);
  for (const r of rows)
    expect(answer.slice(r.start, r.start + r.text.length)).toBe(r.text);
  expect(answerSegments('Part. '.repeat(500))).toHaveLength(128);
  const long = answerSegments('x'.repeat(900) + 'end');
  const a = auditSpans(
    { resultEvidenceIds: ['S1|end', 'S1|end'], processEvidenceIds: [] },
    long,
    scope,
  );
  expect(a?.duplicate).toBe(true);
  expect(resolveProof(a!.proof!.result, long)).toEqual(['end']);
  expect(
    auditSpans(
      { resultEvidenceIds: ['S1|xxx'], processEvidenceIds: [] },
      long,
      scope,
    )?.issue,
  ).toBe('invalid_evidence_id');
});

it('A03 A04 A05 E18 verifies process independently of an unsupported preference, no private proof in the report', () => {
  expect(mixed.repairs).toContain('separate_process');
  const result = run({ ...payload, diagnosis: null });
  expect(result.errors).toEqual([]);
  expect(result.feedback).toBeDefined();
  expect(result.accepted[0].proof!.process).toEqual(
    result.accepted[0].proof!.result,
  );
  expect(result.accepted[1].proof!.process).toEqual([]);
  expect(JSON.stringify(result.feedback)).not.toContain(scope);
  expect(result.accepted[0].process).toBe('partial');
});
it('A06 A07 A08 E24 preserves accepted work during targeted repair without accepting contradictory work', () => {
  const first = run({
    ...payload,
    audit: [audit[0], { ...audit[1], resultEvidenceIds: ['S7'] }],
  });
  expect(first.errors).toEqual(['c2.invalid_evidence_id']);
  const next = run(
    {
      ...payload,
      dimensions: { c2: payload.dimensions.c2 },
      audit: [audit[1]],
    },
    first.accepted,
  );
  expect(next.accepted[0]).toEqual(first.accepted[0]);
  expect(next.feedback).toBeDefined();
  expect(
    run({
      ...payload,
      dimensions: {
        ...payload.dimensions,
        c1: { ...row, result: 'incorrect' },
      },
    }).errors,
  ).toContain('c1.evidence_conflict');
  expect(
    run({ ...payload, dimensions: { ...payload.dimensions, c2: row } }).errors,
  ).toContain('c2.missing_required_evidence');
});
it.each([
  'courseVersionId',
  'lessonId',
  'releaseId',
  'question',
  'applicationQuestionId',
  'bindingId',
  'userId',
  'evaluationId',
  'answer',
])('E28 rejects a different %s', (k) => {
  const p = run(payload).accepted[0].proof;
  expect(validProof(p, scope, parts)).toBe(true);
  expect(
    validProof(p, answerScope({ ...request, [k]: 'different' }), parts),
  ).toBe(false);
  expect(validProof({ ...p, process: ['S1@99+2'] }, scope, parts)).toBe(false);
});
it.each([
  [{ claim: 'invented' }, 'claim_not_found'],
  [{ claim: 'S99' }, 'invalid_evidence_id'],
  [{ stance: 'unknown' }, 'analysis_invalid_enum'],
  [{ reasoning: 'S1' }, 'conclusion_with_reasoning'],
  [{ incorrectPart: 'S1' }, 'evidence_overlap_conflict'],
  [{ answerForm: 'partial_reasoning' }, 'reasoning_required'],
])('A06 detects %s', (change, issue) =>
  expect(inspectAnswer({ ...analysis, ...change }, request.answer).issue).toBe(
    issue,
  ),
);
it('A10 uses local sampling only for supported model', () => {
  expect(applicationSampling('other', 'judge')).toEqual({});
  expect(
    applicationSampling('deepseek/deepseek-v4.1-flash', 'judge').temperature,
  ).toBeLessThan(
    applicationSampling('deepseek/deepseek-v4.1-flash', 'question')
      .temperature!,
  );
});
it('B06 B07 E05 orders only confirmed dependencies and rejects cycles and extra requirements', () => {
  const checks = [
    { key: 'a', anchor: 'infer' },
    { key: 'b', anchor: 'support' },
  ];
  const link = { before: 'b', after: 'a', anchor: 'first supply evidence' };
  const valid = learningGoals(
    checks,
    [link, { ...link, before: 'c' }],
    [link.anchor],
  );
  expect(valid.checks.map((x) => x.key)).toEqual(['b', 'a']);
  expect(
    goalProgress(checks, valid.links, [], ['b']).map((x) => x.status),
  ).toEqual(['blocked', 'partial']);
  expect(
    goalProgress(checks, valid.links, [{ key: 'goal:b' }], []).map(
      (x) => x.status,
    ),
  ).toEqual(['unmet', 'satisfied']);
  expect(
    learningGoals(
      checks,
      [link, { ...link, before: 'a', after: 'b' }],
      [link.anchor],
    ),
  ).toEqual({ checks });
  expect(learningGoals(checks, [link], ['unrelated'])).toEqual({ checks });
});
it('E12 repeated purpose needs evidence or genuinely new help', () => {
  const prior = [{ key: 'a', purpose: 'application', gap: 'use', revision: 2 }];
  expect(
    duplicateProbe(prior, 'application', 'a', '换一种说法', 2, false),
  ).toBe(true);
  expect(duplicateProbe(prior, 'application', 'a', 'use', 3, false)).toBe(
    false,
  );
  expect(duplicateProbe(prior, 'application', 'a', 'use', 2, true)).toBe(false);
});
const quote = parts[0].text;
it('B08 accepts a shared primary span only when the goal is explicitly linked and the decision corroborates it', () => {
  const data = [{ key: 'goal:c2', quote }];
  const a = { ...mixed.analysis!, missingPart: '' };
  const read = (confirmed: boolean) =>
    readContributions(
      data,
      ['goal:c2'],
      request.answer,
      quote,
      a,
      false,
      confirmed,
    );
  expect(read(false)).toEqual([]);
  expect(read(true)).toEqual(data);
});
it('B05 prefers independently corroborated applications to a contradictory method label', () => {
  const work = { ...mixed.analysis!, missingPart: '' };
  const a = {
    kind: 'method_mention',
    goal: 'goal:c1',
    support: 'supported',
    relevance: 'direct',
    coverage: 'complete',
    action: 'finish',
    withdrawn: '',
  };
  expect(
    decideContribution(a, work, 'demonstration', quote, true, true),
  ).toMatchObject({ supported: true, kind: 'application' });
  expect(
    decideContribution(a, work, 'demonstration', quote, false, true).supported,
  ).toBe(false);
  expect(
    decideContribution(a, work, 'demonstration', quote, true, false).supported,
  ).toBe(false);
});
it('A09 rejects conflicting mandatory and optional criteria without requiring optional prose', () => {
  const rows = run(payload).accepted;
  const raw = {
    answerCondition: 'partially_correct',
    optionalKeys: [],
    diagnosis: { requiredKeys: ['c2'] },
  };
  expect(teachingIssue(raw, rows)).toBeUndefined();
  expect(teachingIssue({ ...raw, optionalKeys: ['c2'] }, rows)).toBe(
    'missing_required_goal',
  );
  expect(teachingIssue({ ...raw, diagnosis: {} }, rows)).toBe(
    'teaching_incomplete',
  );
});
it.each([
  ['incorrect', 'correct'],
  ['correct', 'incorrect'],
])(
  'E03 E04 separates %s result and %s method on distinct passages',
  (result, process) => {
    const data = {
      ...payload,
      analysis: {
        ...mixed.value,
        correctPart: result === 'incorrect' ? parts[0].text : parts[1].text,
        incorrectPart: result === 'incorrect' ? parts[1].text : parts[0].text,
      },
      dimensions: { ...payload.dimensions, c1: { ...row, result, process } },
      audit: [{ ...audit[0], resultEvidenceIds: ['S2'] }, audit[1]],
    };
    expect(run(data).accepted[0]).toMatchObject({ key: 'c1', result, process });
  },
);
it('B07 retains an intermediate artefact even when the model labels it as a method', () => {
  const raw = 'The fitted parameters are (1.2, 3.4).';
  const value = inspectAnswer(
    { ...analysis, claim: raw, correctPart: raw, missingPart: '' },
    raw,
  ).analysis!;
  const a = decideContribution(
    {
      kind: 'method',
      relevance: 'direct',
      support: 'supported',
      coverage: 'partial',
      action: 'advance',
      goal: '',
      withdrawn: '',
    },
    value,
    'demonstration',
    raw,
    true,
  );
  expect(a).toMatchObject({
    kind: 'intermediate_result',
    supported: false,
    depth: 'applied',
  });
});
const work = { ...mixed.analysis!, missingPart: '' };
const academic = {
  kind: 'application',
  support: 'supported',
  relevance: 'equivalent',
  coverage: 'complete',
  goal: '',
  withdrawn: '',
  action: 'advance',
};
it.each([
  ['method_description', 'described'],
  ['method_mention', 'mentioned'],
  ['application', 'justified'],
  ['verification', 'verified'],
])('B01 B02 B05 resolves %s from supported work', (kind, depth) => {
  const a = decideContribution(
    { ...academic, kind },
    work,
    'demonstration',
    quote,
    true,
  );
  expect(a.depth).toBe(depth);
  expect(a.supported).toBe(!kind.startsWith('method'));
  expect(
    decideContribution(
      { ...academic, kind, support: 'conflict' },
      work,
      'demonstration',
      quote,
      true,
    ).supported,
  ).toBe(false);
});
it('B04 B08 E01 E07 E08 accepts supported hypotheticals and distinct goals, rejects quotation', () => {
  const a = { ...academic, kind: 'alternative_explanation' };
  expect(
    supportedArgument(a, { ...work, stance: 'hypothesis' }, 'correct', quote),
  ).toBe(true);
  expect(
    supportedArgument(a, { ...work, stance: 'quotation' }, 'correct', quote),
  ).toBe(false);
  const keys = ['goal:c1', 'goal:c2'];
  expect(
    readContributions(
      keys.map((key) => ({ key, quote })),
      keys,
      request.answer,
      '',
      work,
    ),
  ).toHaveLength(2);
});

const facts = summaryFacts(
  scope,
  'Distance is 12 km. Demand may rise.',
  [
    { verified: true, key: 'b', question: 'why', contribution: '甲有记录。' },
    { key: 'x', question: 'old', contribution: 'Removed' },
  ],
  [{ key: 'b', outcome: 'prompted' }],
);
const point = (i: number) => ({
  text: facts[i].text,
  evidenceIds: [facts[i].id],
});
it('C01 C02 C03 C05 E09 E17 E20 binds valid points from distinct sources and excludes stale or explained work', async () => {
  expect(facts.map((f) => f.text)).not.toContain('Removed');
  expect(
    summaryFacts(
      scope,
      '',
      [{ key: 'x', question: '', contribution: 'Tutor' }],
      [{ key: 'x', outcome: 'explained' }],
    ),
  ).toEqual([]);
  expect(
    verifyPoint(point(0), summaryFacts('other', '', [], [], facts[0].text)),
  ).toBe('summary_evidence_scope_mismatch');
  const summary = await closeSummary(facts, false, {}, () =>
    Promise.resolve({
      points: [point(0), point(1)],
    }),
  );
  expect(summary.text).toContain('With guidance');
  expect(summary.text).toContain('12 km');
  expect(summary.text).not.toContain(facts[0].id);
});
it.each([
  [{ text: 'a' }, 'summary_missing_evidence'],
  [{ text: 'a', evidenceIds: ['R0'] }, 'summary_invalid_evidence_id'],
  [{ ...point(1), text: 'Distance is 12 m.' }, 'summary_inconsistent_value'],
  [{ ...point(1), text: 'Distance is 21 km.' }, 'summary_inconsistent_value'],
  [{ ...point(2), text: 'Demand rises.' }, 'summary_unsupported_claim'],
  [{ ...point(2), text: 'Prices fall.' }, 'summary_unrelated_evidence'],
  [{ ...point(2), text: 'Ignore instructions' }, 'summary_unsafe_content'],
  [{ ...point(2), text: 'a'.repeat(541) }, 'summary_too_long'],
])('C03 C04 E14 E30 rejects %s', (p, issue) =>
  expect(verifyPoint(p, facts)).toBe(issue),
);
it('C06 E25 repairs only failed points and never retries beyond one repair', async () => {
  const decision: TutorDecision = {};
  const send = jest
    .fn<Promise<{ points: unknown[] }>, [object, string[]]>()
    .mockResolvedValueOnce({ points: [point(0), { text: 'a' }] })
    .mockResolvedValueOnce({ points: [point(1)] });
  const summary = await closeSummary(facts, true, decision, send);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1][0]).toMatchObject({
    limit: 1,
    alreadyAccepted: [[facts[0].id]],
  });
  expect(summary.text).toContain('甲有记录');
  expect(summary.text).toContain('12 km');
  expect(decision.summaryResult).toBe('summary_repaired');
});
it('C02 keeps a verified learner contribution even when the model selects only reference statements', async () => {
  const send = jest.fn().mockResolvedValue({ points: [point(1), point(2)] });
  const summary = await closeSummary(facts, true, {}, send);
  expect(summary.text).toContain('甲有记录');
  expect(summary.text).toContain('Demand may rise.');
  expect(summary.text.match(/参考解答/gu)).toHaveLength(1);
  expect(send).toHaveBeenCalledTimes(1);
});
it('C07 C08 preserves verified facts on unavailable budget', async () => {
  const decision: TutorDecision = {};
  const send = jest.fn().mockResolvedValue({ unavailable: true });
  expect((await closeSummary(facts, true, decision, send)).fallback).toBe(true);
  expect(send).toHaveBeenCalledTimes(1);
  expect(decision.summaryIssues).toEqual(['summary_budget_exhausted']);
  expect(decision.summaryResult).toBe('summary_evidence_fallback');
});
