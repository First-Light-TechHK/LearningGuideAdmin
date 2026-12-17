import { buildPlan } from '../ks/contract/application-plan';
import { collectBatch, batchSchema } from './application-batch';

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
