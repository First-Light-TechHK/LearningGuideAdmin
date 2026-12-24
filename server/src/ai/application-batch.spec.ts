import { buildPlan } from '../ks/contract/application-plan';
import { collectBatch, batchSchema } from './application-batch';
import {
  assessmentSettings,
  assessmentPlan,
} from './application-assessment-policy';

const input = {
  question: 'Which mixed population of hawks is stable?',
  answer: '50%',
  locale: 'zh-CN' as const,
  discipline: 'Science' as const,
  externalCourseId: 'science',
  evaluationId: 'case',
  userId: 'student',
};
const reference = 'Payoff and fitness. x = 2/3';
const plan = buildPlan(
  input.question,
  reference,
  undefined,
  [],
  [],
  'Science',
  true,
);
const row = {
  process: 'unknown',
  result: 'unknown',
  evidence: '',
  reason: '未提供计算步骤。',
};
const all = Object.fromEntries(plan.dimensions.map(({ key }) => [key, row]));
const last = {
  ...row,
  result: 'incorrect',
  evidence: '学生只给出比例。',
  reason: '该比例不满足平衡条件。',
};

const load = {
  attempt: 1,
  total: 2,
  remaining: 2,
  sourceLength: 120,
  answerLength: 40,
};
it('A01 A02 keeps provider-specific effort out of unknown models and scales with task load', () => {
  expect(assessmentSettings('deepseek/deepseek-v4.1-flash', 4096)).toEqual({
    maxOutputTokens: 4096,
    reasoningEnabled: false,
  });
  expect(assessmentSettings('other', 4096)).toEqual({ maxOutputTokens: 4096 });
  expect(assessmentPlan(load)).toMatchObject({
    mode: 'full',
    maxOutputTokens: 4096,
  });
  expect(assessmentPlan({ ...load, sourceLength: 5000 }).maxOutputTokens).toBe(
    6144,
  );
  expect(assessmentPlan({ ...load, answerLength: 1300 }).maxOutputTokens).toBe(
    6144,
  );
});
it('A03 A06 A07 keeps single-target repairs small even after an intermediate stop', () => {
  expect(
    assessmentPlan({ ...load, attempt: 2, issues: ['length'] }),
  ).toMatchObject({ count: 1, compact: true });
  expect(
    assessmentPlan({ ...load, attempt: 3, remaining: 1, issues: [] }),
  ).toMatchObject({ count: 1, mode: 'compact' });
  expect(
    assessmentPlan({
      ...load,
      attempt: 4,
      remaining: 1,
      issues: ['c1.result_quote_not_found'],
    }),
  ).toMatchObject({ count: 1, mode: 'repair' });
  expect(batchSchema(plan.dimensions, true).properties).not.toHaveProperty(
    'diagnosis',
  );
  expect(
    batchSchema(plan.dimensions).properties.dimensions.properties.d1.properties,
  ).not.toHaveProperty('evidence');
});
it.each([1, 2, 12, 13, 25, 49, 100])(
  'A10 plans every one of %i dimensions within four leases',
  (total) => {
    let remaining = total;
    for (let attempt = 1; attempt <= 4 && remaining; attempt++) {
      const batch = assessmentPlan({ ...load, total, remaining, attempt });
      expect(batch.count).toBeGreaterThan(0);
      expect(batch.count).toBeLessThanOrEqual(25);
      expect(batch.maxOutputTokens).toBeLessThanOrEqual(9000);
      remaining -= batch.count;
    }
    expect(remaining).toBe(0);
  },
);

it('A10 rebalances after a failed lease without raising the output ceiling', () => {
  let remaining = 100;
  for (let attempt = 2; attempt <= 4; attempt++) {
    const batch = assessmentPlan({
      ...load,
      total: 100,
      remaining,
      attempt,
      issues: attempt === 2 ? ['length'] : [],
    });
    expect(batch.compact).toBe(true);
    expect(batch.maxOutputTokens).toBeLessThanOrEqual(9000);
    remaining -= batch.count;
  }
  expect(remaining).toBe(0);
});

it('keeps valid dimensions, asks only for missing keys and validates the merged report', () => {
  const partial: Record<string, typeof row> = { ...all, d6: last };
  delete partial.d5;
  const first = collectBatch(input, plan, reference, [], plan.dimensions, {
    dimensions: partial,
  });
  expect(first.feedback).toBeUndefined();
  expect(first.accepted).toHaveLength(5);
  expect(first.errors).toContain('d5.missing');
  const todo = plan.dimensions.filter(
    (d) => !first.accepted.some((r) => r.key === d.key),
  );
  expect(
    Object.keys(batchSchema(todo).properties.dimensions.properties),
  ).toEqual(['d5']);
  const done = collectBatch(input, plan, reference, first.accepted, todo, {
    dimensions: { d5: row, d6: row },
  });
  expect(done.accepted.filter((r) => r.key !== 'd5')).toEqual(first.accepted);
  expect(done.feedback?.dimensions?.map((d) => d.key)).toEqual(
    plan.dimensions.map((d) => d.key),
  );
  expect(done.feedback?.dimensions?.at(-1)?.result).toBe('incorrect');
  expect(done.feedback?.diagnosis).toBeTruthy();
  expect(done.feedback?.overallBand).not.toBe('strong');
});

it('accepts reordered rows but rejects conflicting duplicates and unsupported assertions', () => {
  const rows = Object.entries(all)
    .reverse()
    .map(([key, value]) => ({ key, ...value }));
  const result = collectBatch(input, plan, reference, [], plan.dimensions, {
    dimensions: [...rows, { key: 'd3', ...last }],
  });
  expect(result.accepted).toHaveLength(5);
  expect(result.errors).toContain('d3.conflict');
  const bad = collectBatch(input, plan, reference, [], plan.dimensions, {
    dimensions: { ...all, d6: { ...last, evidence: '' } },
  });
  expect(bad.feedback).toBeUndefined();
  expect(bad.errors).toContain('d6.evidence');
});
