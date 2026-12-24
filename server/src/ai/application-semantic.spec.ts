import { buildPlan } from '../ks/contract/application-plan';
import { collectBatch } from './application-batch';

// 2026-12-17 evaluation 272ca1aa-aa87-484e-8bc4-f9e3a1cddaa6.
// Four stop completions failed c4.unsafeReason. Rejected prose was not logged.
const input = {
  question:
    'What mixed population of hawks and doves will be a stable equilibrium?',
  answer: '通过计算，应该是1/3的鹰和2/3的鸽子',
  evaluationId: '272ca1aa-aa87-484e-8bc4-f9e3a1cddaa6',
  externalCourseId: 'course',
  userId: 'fixture',
  locale: 'zh-CN' as const,
  discipline: 'Science' as const,
};
const reference = 'Compare payoff and fitness. Hawks 2/3, doves 1/3.';
const criteria =
  'Conceptual Understanding\nKnowledge Recall\nMathematical Modelling\nMathematical Operations';
const plan = buildPlan(
  input.question,
  reference,
  criteria,
  [],
  [],
  'Science',
  true,
);
const claim = '1/3的鹰和2/3的鸽子';
const analysis = {
  intent: 'submit_answer',
  answerForm: 'conclusion_only',
  certainty: 'tentative',
  claim,
  claimedCalculation: true,
  reasoning: '',
  correctPart: '',
  incorrectPart: claim,
  missingPart: 'calculation',
  confusionTarget: '',
  stance: 'assertion',
};
const audit = plan.dimensions.map(({ key }) => ({
  key,
  resultEvidence: key === 'c4' ? claim : '',
  processEvidence: '',
  propagatedFrom: '',
  disclosure: 'safe',
}));
const dimensions = Object.fromEntries(
  plan.dimensions.map(({ key }) => [
    key,
    {
      result: key === 'c2' || key === 'c3' ? 'unknown' : 'incorrect',
      process: 'incorrect',
      evidence: '未提供推理',
      reason: '未展示这一能力。',
    },
  ]),
);
function submit(reason: string, disclosure: string) {
  return collectBatch(input, plan, reference, [], plan.dimensions, {
    analysis,
    audit: audit.map((row) =>
      row.key === 'c4' ? { ...row, disclosure } : row,
    ),
    dimensions: { ...dimensions, c4: { ...dimensions.c4, reason } },
    diagnosis: reason,
    summaryDisclosure: disclosure,
  });
}
it.each([
  ['你给出的鹰占1/3、鸽子占2/3的结论不符合题意。', 'student_quote'],
  ['正确答案是鹰占2/3。', 'direct'],
  ['只要交换这两种鸟的比例就对了。', 'indirect'],
  ['你给出的鹰占2/3、鸽子占1/3。', 'safe'],
])(
  'X04 X06 X08 X13–18 X21 preserves verified marks and withholds simulated c4 prose %s',
  (reason, risk) => {
    const report = submit(reason, risk);
    expect(report.errors).toEqual([]);
    expect(report.accepted).toHaveLength(4);
    expect(report.repairs).toContain('c4.safeFeedback');
    if (risk !== 'safe') expect(report.repairs).toContain('c4.' + risk);
    const last = report.feedback?.dimensions?.[3];
    expect(last?.evidence).not.toEqual(last?.reason);
    expect(
      report.feedback?.dimensions?.map((d) => [d.result, d.process]),
    ).toEqual([
      ['unknown', 'unknown'],
      ['unknown', 'unknown'],
      ['unknown', 'unknown'],
      ['incorrect', 'unknown'],
    ]);
    expect(JSON.stringify(report.feedback)).not.toContain(reason);
    expect(JSON.stringify(report.feedback)).not.toContain(claim);
    expect(report.feedback?.dimensions?.[3].reason).toContain('计算过程');
  },
);
it('asks for support without presuming a calculation in a qualitative task', () => {
  const answer = '我倾向于第二种观点。';
  const question = '比较两种观点并说明理由。';
  const source = '观点与论据需要相互支持。';
  const discipline = 'Chinese Humanities' as const;
  const task = buildPlan(
    question,
    source,
    '[论证] 说明理由',
    [],
    [],
    'humanities',
    true,
  );
  const row = collectBatch(
    { ...input, discipline, answer, question },
    task,
    source,
    [],
    task.dimensions,
    {
      analysis: {
        ...analysis,
        claim: answer,
        incorrectPart: '',
        claimedCalculation: false,
        missingPart: '理由',
      },
      audit: [{ ...audit[0], resultEvidence: answer }],
      dimensions: {
        c1: { result: 'partial', process: 'unknown', reason: '缺少论据。' },
      },
    },
  );
  expect(row.feedback?.diagnosis).toContain('怎样得出');
  expect(row.feedback?.diagnosis).not.toMatch(/推导|计算/);
});
it.each(['safe', 'indirect'])(
  'X17 separately handles indirect disclosure for a submission with actual reasoning (%s)',
  (risk) => {
    const method = '我按出现概率加权',
      answer = method + '，' + claim;
    const unsafe = '只要把两种鸟的比例互换即可。',
      safe = '你的推理与结论之间还有一步需要核对。';
    const run = collectBatch(
      { ...input, answer },
      plan,
      reference,
      [],
      plan.dimensions,
      {
        analysis: {
          ...analysis,
          answerForm: 'partial_reasoning',
          reasoning: method,
        },
        audit: audit.map((row) =>
          row.key === 'c4'
            ? { ...row, processEvidence: method, disclosure: risk }
            : row,
        ),
        dimensions: {
          ...dimensions,
          c4: {
            ...dimensions.c4,
            process: 'partial',
            reason: risk === 'safe' ? safe : unsafe,
          },
        },
        diagnosis: unsafe,
        summaryDisclosure: 'indirect',
      },
    );
    expect(run.errors).toEqual([]);
    expect(JSON.stringify(run.feedback)).not.toContain(unsafe);
    if (risk === 'safe')
      expect(run.feedback?.dimensions?.[3].reason).toBe(safe);
  },
);
it('X07 X08 X09 preserves independent work and does not count a propagated error twice', () => {
  const method = '按权重相加',
    answer = method + '，' + claim;
  const run = collectBatch(
    { ...input, answer },
    plan,
    reference,
    [],
    plan.dimensions,
    {
      analysis: {
        ...analysis,
        answerForm: 'complete_reasoning',
        reasoning: method,
      },
      audit: audit.map((row, i) => ({
        ...row,
        resultEvidence: i ? claim : method,
        processEvidence: i ? method : '',
        propagatedFrom: i === 2 ? 'c2' : '',
      })),
      summaryDisclosure: 'safe',
      dimensions: {
        ...dimensions,
        c1: { ...dimensions.c1, result: 'correct' },
        c4: { ...dimensions.c4, process: 'correct' },
      },
    },
  );
  expect(run.feedback?.dimensions?.map((r) => [r.result, r.process])).toEqual([
    ['correct', 'unknown'],
    ['unknown', 'incorrect'],
    ['unknown', 'unknown'],
    ['incorrect', 'correct'],
  ]);
});
it('X18 does not certify a result that contradicts the verified analysis', () => {
  const run = collectBatch(input, plan, reference, [], plan.dimensions, {
    analysis,
    audit,
    dimensions: { ...dimensions, c4: { ...dimensions.c4, result: 'correct' } },
  });
  expect(run.errors).toEqual(['c4.evidence_conflict']);
  expect(run.feedback).toBeUndefined();
});
it.each([
  ['processEvidence', 'not in the submission', 'process_quote_not_found'],
  ['resultEvidence', 'x'.repeat(401), 'quote_too_long'],
])(
  'A09 refuses invalid %s with a specific repair reason',
  (field, quote, reason) => {
    const run = collectBatch(input, plan, reference, [], plan.dimensions, {
      analysis,
      audit: [...audit.slice(0, 3), { ...audit[3], [field]: quote }],
      dimensions,
    });
    expect(run.errors).toEqual(['c4.' + reason]);
    expect(run.accepted.map((row) => row.key)).toEqual(['c1', 'c2', 'c3']);
    expect(run.feedback).toBeUndefined();
  },
);
it.each([
  ['fake', 'result_quote_not_found'],
  ['duplicate', 'audit_duplicate'],
  ['cycle', 'invalid_dependency'],
  ['missing', 'audit_missing'],
])(
  'X13 X15 X18 preserves the first three rows when c4 has %s evidence',
  (issue, reason) => {
    const last = audit[3];
    const checks =
      issue === 'missing'
        ? []
        : issue === 'fake'
          ? [{ ...last, resultEvidence: 'invented' }]
          : issue === 'cycle'
            ? [{ ...last, propagatedFrom: 'c4' }]
            : [last, last];
    const run = collectBatch(input, plan, reference, [], plan.dimensions, {
      analysis,
      audit: [...audit.slice(0, 3), ...checks],
      dimensions,
    });
    expect(run.accepted.map((r) => r.key)).toEqual(['c1', 'c2', 'c3']);
    expect(run.errors).toEqual(['c4.' + reason]);
    expect(run.feedback).toBeUndefined();
  },
);
