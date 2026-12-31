import { applicationReference } from '../../ai/application-reference';
import {
  buildPlan,
  compileApplicationPlans,
  planFor,
} from './application-plan';
import { alignReport } from '../../ai/tutor/application-evidence';
import { parseApplicationFeedback } from '../../contracts/application-assessment';

const input = {
  externalCourseId: 'course',
  locale: 'zh-CN' as const,
  discipline: 'Science' as const,
  evaluationId: 'attempt',
  userId: 'learner',
  question: 'Find the mixed population.',
  answer: '鹰50%，鸽50%',
};
const page = {
  id: 'p',
  title: 'Application Assessment',
  contentMd:
    'Q1: Find the mixed population.\nA1: Compare payoff and fitness. x = 2/3.',
};
const release = { courseId: 'course', id: 'r', versionTag: 'v', pages: [page] };

it('keeps published course scoring independent of KS plans and associated cards', () => {
  const legacy = applicationReference(release, input.question, {});
  const pack = {
    ...release,
    ...compileApplicationPlans(release.courseId, [page]),
  };
  const course = { ...input, courseVersionId: 'v1' };
  const binding = {
    ...legacy,
    assessmentCriteria: '[模型] 一\n\n[推理] 二\n[计算] 三\n[验证] 四',
    cardIds: ['other'],
  };
  const plan = planFor(course, binding, pack);
  expect(plan.dimensions.map((d) => d.name)).toEqual([
    '模型',
    '推理',
    '计算',
    '验证',
  ]);
  expect(plan.method).toHaveLength(3);
  expect(plan.links).toEqual([]);
  expect(planFor({ ...course, courseVersionId: 'v2' }, binding)).toBe(plan);
  expect(planFor(course, { ...binding, cardIds: [] })).toEqual(plan);
  expect(planFor(input, binding, pack).dimensions).toHaveLength(6);
  for (const discipline of [
    'Chinese Humanities',
    'European Humanities',
  ] as const) {
    const humanities = { ...course, discipline };
    const history = planFor(
      humanities,
      { ...legacy, contentMarkdown: '历史语境' },
      pack,
    );
    expect(history.method[0]).toContain('时间');
    expect(
      planFor(humanities, { ...legacy, contentMarkdown: '哲学论证' }, pack)
        .method[0],
    ).toContain('概念');
  }
});

it('isolates the per-question policy from legacy and KS plans in both locales', () => {
  const course = { ...input, courseVersionId: 'v1' };
  const legacy = applicationReference(release, input.question, {});
  const current = { ...legacy, gradingPolicy: 'per-question-v1' as const };
  const old = planFor(course, legacy);
  expect(old.dimensions).toHaveLength(6);
  const whole = planFor(course, current);
  expect(whole).toMatchObject({
    source: 'ai',
    dimensions: [{ key: 'd1', name: '整体作答评价' }],
    goals: old.goals,
  });
  expect(planFor(course, legacy)).toBe(old);
  expect(planFor(course, current)).toBe(whole);
  expect(planFor({ ...course, locale: 'en-GB' }, current).dimensions).toEqual([
    { key: 'd1', name: 'Overall assessment' },
  ]);
  expect(planFor(input, current, release).dimensions).toHaveLength(6);
  expect(
    planFor(course, { ...current, assessmentCriteria: '[理由] 说明依据' }),
  ).toMatchObject({
    source: 'criteria',
    dimensions: [{ key: 'c1', name: '理由' }],
  });
});

it('resolves the same subject-specific fallback with and without a published plan', () => {
  const binding = applicationReference(release, input.question, {});
  const stored = compileApplicationPlans(release.courseId, [page]);
  expect(stored.applicationPlans?.questions[binding.bindingId!]).toBeDefined();
  const plan = planFor(input, binding, { ...release, ...stored });
  expect(plan).toEqual(planFor(input, binding, release));
  expect(plan.dimensions).toHaveLength(6);
  expect(plan.method.join('')).toContain('适应度');
  expect(plan.method.join('')).not.toContain('2/3');
  expect(
    planFor({ ...input, discipline: 'European Humanities' }, binding, {
      ...release,
      ...stored,
    }).ratio,
  ).toBe(false);
  expect(planFor(input, { contentMarkdown: null }).dimensions).toHaveLength(1);
});

it('preserves the authored scope and orders linked prerequisites once', () => {
  const cards = ['later', 'prior'].map((id) => ({
    id,
    name: id,
    answerMd: 'private',
    description: '',
    definitions: [],
    questions: [],
    parentId: id === 'later' ? 'prior' : undefined,
  }));
  const plan = buildPlan(
    'Task',
    'Answer',
    '- Distinguish outcomes\n- Give reasons',
    ['later', 'prior', 'later'],
    cards,
    'Science',
    false,
  );
  expect(plan.links).toEqual(['prior', 'later']);
  expect(plan.dimensions.map((d) => d.key)).toEqual(['c1', 'c2']);
  expect(plan.method.join('')).not.toContain('private');
});

it('uses the submission only once and never diagnoses an unseen process as incorrect', () => {
  const plan = planFor(
    input,
    applicationReference(release, input.question, {}),
    release,
  );
  const raw = {
    schemaVersion: 'application_feedback.v4',
    overallBand: 'needs_review',
    needsReview: false,
    reviewReason: null,
    areasToImprove: [],
    whatYouDidWell: [],
    diagnosis: 'x = 2/3',
    dimensions: plan.dimensions.map((d) => ({
      ...d,
      process: 'incorrect',
      result: 'incorrect',
      reason: input.answer,
      evidence: input.answer,
    })),
  };
  const grade = parseApplicationFeedback(raw);
  expect(alignReport(grade, input, plan, 'x = 2/3')).toBe(true);
  expect(
    grade.dimensions?.every(
      (row) => row.process === 'unknown' && row.reason !== input.answer,
    ),
  ).toBe(true);
  expect(
    grade.dimensions?.filter((row) => row.result === 'incorrect'),
  ).toHaveLength(1);
  expect(grade.diagnosis).not.toContain('2/3');
  expect(() =>
    parseApplicationFeedback({
      ...raw,
      dimensions: [raw.dimensions[0], raw.dimensions[0]],
    }),
  ).toThrow();
  expect(
    alignReport(
      { ...grade, dimensions: grade.dimensions?.slice(1) },
      input,
      plan,
      '',
    ),
  ).toBe(false);
});
