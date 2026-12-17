import { assertedMistake } from './student-response.fixture';
import { buildPlan } from '../../ks/contract/application-plan';
import {
  applicationDialogue,
  type ApplicationDialogueState,
  type TutorDecision,
} from './application-dialogue';
import { guidedReply } from './socratic-guidance';
import {
  questionResponse,
  questionStep,
  reusePendingClaim,
} from './question-cycle';
import { encounterLessons } from './encounter-steps';
import { teachStep } from './socratic-steps';
import { checkExplanation, stepEvidence } from './application-step-evidence';

const question =
  'What mixed population of hawks and doves is stable? If a hawk competes with another hawk for food, its survival rate decreases by a factor of 3 when it fights and loses and increases by 2 if it wins. It has a 50% chance of winning. If it competes with a dove, it always increases its survival rate by 2. A dove’s survival rate is unchanged if it meets a hawk. The food would increase its survival rate by the same value of 2, but it shares the food equally.';
const reference =
  'When a Hawk meets a Hawk, then 50% of the time the first hawk wins (+2), and 50% of the time it loses (-3). So expected payoff = (0.5 * 2) + (0.5*-3) = -0.5. If a Hawk meets a Dove, then that’s always +2, so payoff is +2.\nHawk Dove\nHawk -0.5 2\nDove 0 1\nX is the proportion of Hawks and frequency of meeting a Hawk.\n= -0.5X + 2(1 – X)\nThe final result is 2/3.';
const card = {
  id: 'shared',
  name: 'Shared gain counted twice',
  description: '“The food is worth 2, so each dove gets 2.”',
  answerMd:
    'The food provides a total gain of 2 for the pair. Each dove receives $2/2=1$. The dove–dove entry records this individual gain.',
  questions: [],
  definitions: [],
};
const plan = buildPlan(
  question,
  reference,
  undefined,
  [card.id],
  [card],
  'Science',
  true,
);
const wrong = '每只鸽子的收益是2';
const opening = '我不知道怎么回答，可以告诉我怎么一步一步的计算';
it('U05 U07 defers a pure correction when a misconception first appears in an answer to a basis question', async () => {
  const decision: TutorDecision = {};
  const first = await ask(
    wrong,
    {
      key: 'basis',
      question: '你凭什么条件确定收益？',
      prompted: false,
      completed: [],
      returns: [],
    },
    decision,
  );
  expect(decision).toMatchObject({
    action: 'hint',
    verdict: 'incorrect',
    matchResult: 'confirmed',
  });
  expect(first.state).toMatchObject({
    key: 'basis',
    prompted: true,
    firstAttempt: wrong,
    pendingMatch: { id: card.id },
  });
  expect(first.text).not.toContain(card.answerMd);
  expect((await ask('我还是不知道', first.state)).state?.key).toBe(card.id);
});
it('U02 U12 keeps an incomplete general subject goal pending after a correct observation', async () => {
  const remaining = 'How does the author justify that claim?';
  const reply = await applicationDialogue(
    {
      message: 'The narrator is unreliable.',
      answer: 'I am unsure.',
      question: 'Assess the narrator and explain the supporting evidence.',
      teachingVersion: 'teaching.v1',
      dialogueVersion: 'socratic.v2',
      evaluationId: 'e',
      userId: 'u',
      externalCourseId: 'c',
      locale: 'en-GB',
      discipline: 'European Humanities',
      state: {
        key: 'task',
        question: 'What is the central claim?',
        prompted: false,
        completed: [],
        returns: [],
        route: ['task', 'reasoning', 'synthesis'],
      },
    },
    'The narrator is unreliable because of contradictory accounts.',
    undefined,
    [],
    [],
    (_rules, _data, fields) => {
      expect(fields).toContain('remainingQuestion');
      return Promise.resolve({
        verdict: 'correct',
        learnerQuote: 'The narrator is unreliable.',
        remainingQuestion: remaining,
        resolved: 'no',
      });
    },
  );
  expect(reply.text).toBe(
    'Correct.\n\nThe narrator is unreliable.\n\n' + remaining,
  );
  expect(reply.state).toMatchObject({
    key: 'task',
    question: remaining,
    completed: [],
    prompted: false,
  });
});
const noAttempt: Pick<
  Parameters<typeof applicationDialogue>[0],
  'teaching' | 'assessment'
> = {
  teaching: {
    version: 'teaching.v1',
    scope: 'scope',
    answerCondition: 'no_attempt',
    demonstrated: [],
    gaps: [],
    optionalKeys: [],
  },
  assessment: {
    schemaVersion: 'application_feedback.v4',
    overallBand: 'developing',
    needsReview: false,
    reviewReason: null,
    whatYouDidWell: [],
    areasToImprove: [],
    dimensions: plan.dimensions.map((d) => ({
      ...d,
      result: 'unknown',
      process: 'unknown',
      reason: '',
      evidence: '',
    })),
  },
};
function ask(
  message: string,
  state?: ApplicationDialogueState,
  decision: TutorDecision = {},
) {
  return applicationDialogue(
    {
      message,
      state,
      decision,
      plan,
      question,
      answer: opening,
      discipline: 'Science',
      teachingVersion: 'teaching.v1',
      dialogueVersion: 'socratic.v2',
      evaluationId: 'e',
      userId: 'u',
      externalCourseId: 'c',
      locale: 'zh-CN',
      ...noAttempt,
    },
    reference,
    undefined,
    [card],
    [card.id],
    (_rules, _data, fields) =>
      Promise.resolve({
        ...(fields.includes('match') && {
          match: message === wrong ? card.id : 'none',
          evidence: message,
          ...(message === wrong && assertedMistake(message)),
        }),
        verdict:
          message === wrong ||
          ['鹰的收益更高吧', '鹰能拿到1', '2/2 = 1'].includes(message)
            ? 'incorrect'
            : 'correct',
        learnerQuote: message,
        resolved: 'yes',
      }),
  );
}
it('U01 U09–14 replays the 15:04 learner inputs in both entries without promoting one cell to the whole matrix', async () => {
  const start = await ask('');
  expect(start.state?.steps?.active).toBe('dd');
  expect(start.text).not.toMatch(/Dove|平均适应度/iu);
  const decision: TutorDecision = {};
  const hint = await ask(wrong, start.state, decision);
  expect(decision).toMatchObject({
    verdict: 'incorrect',
    matchResult: 'confirmed',
    matchedCardId: card.id,
    action: 'hint',
  });
  expect(hint.text).toContain('总收益');
  expect(hint.text).not.toMatch(/1|each dove/iu);
  expect(hint.state?.pendingMatch?.evidence).toBe(wrong);
  const fixed = await ask('收益是1', hint.state);
  expect(fixed.state?.pendingMatch).toBeUndefined();
  expect(fixed.state).toMatchObject({
    key: 'task',
    completed: [],
    prompted: false,
    steps: { active: 'dh', covered: [{ id: 'dd', outcome: 'prompted' }] },
  });
  expect(fixed.text).toContain('个体收益');
  expect(fixed.text).not.toMatch(/平均适应度|The food/);
  const help = await ask('我不知道', fixed.state);
  expect(help.state?.steps).toEqual(fixed.state?.steps);
  expect(help.text).toContain('生存率保持不变');
  expect(help.text).not.toMatch(/答错|随机遇到的对手|收益是 0/);
  const explained = await ask('直接告诉我', help.state);
  expect(explained.text).toContain('收益是 0');
  expect(explained.state?.steps?.active).toBe('hd');
  const hawk = await ask('2', explained.state);
  expect(hawk.state?.steps?.active).toBe('hh');
  const missing = await ask('-0.5', hawk.state);
  expect(missing.state?.prompted).toBe(true);
  const next = await ask('0.5×2+0.5×(-3)=-0.5', missing.state);
  expect(next.state?.completed).toEqual([
    { key: 'task', outcome: 'explained' },
  ]);
  expect(next.state?.steps?.active).toBe('chance');
  expect(next.text).toContain('100');
  const knowledge = question + '\n' + reference;
  const first = guidedReply({
    raw: '{"kind":"ask"}',
    message: question,
    knowledge,
    zh: true,
  });
  let ordinary = first.state;
  for (const [message, expected, kind] of [
    [wrong, hint, 'incorrect'],
    ['收益是1', fixed, 'correct'],
    ['我不知道', help, 'insufficient'],
    ['直接告诉我', explained, 'direct'],
  ] as const) {
    const turn = guidedReply({
      message,
      state: ordinary,
      raw: JSON.stringify({ kind, evidence: message }),
      knowledge,
      zh: true,
    });
    expect(turn.text).toBe(expected.text);
    expect(turn.state?.steps).toEqual(expected.state?.steps);
    ordinary = turn.state;
  }
});
it('U12 U13 verifies separate rows including the sign and calculation before skipping', async () => {
  const start = await ask('');
  const all =
    '鸽子遇鹰是 0，鸽子遇鸽子是 1，鹰遇鸽子是 2，鹰遇鹰的期望收益是 0.5×2+0.5×(-3)=-0.5。';
  const full = await ask(all, start.state);
  expect(full.state?.key).toBe('reasoning');
  expect(full.state?.steps?.active).toBe('chance');
  for (const value of [
    all.replace('=-0.5', '=0.5'),
    all.replace('是 0，', '是 2，'),
    all.split('，').slice(0, 2).join('，'),
    all + '，鸽鸽是2',
  ]) {
    expect((await ask(value, start.state)).state?.completed).toEqual([]);
  }
  expect(
    encounterLessons(question, reference.replace('Dove 0 1', 'Dove 0 2'), true),
  ).toBeUndefined();
});
it('U02–06 separates feedback from the single clue, distinguishes help from an error, and closes only after another miss', () => {
  for (const [verdict, message, feedback] of [
    ['incorrect', '我的计算是 5', ''],
    ['partial', '有一个条件', '一部分'],
    ['incorrect', '请给我答案', '拆小一点'],
  ]) {
    const step = questionStep({ message, verdict, prompted: false });
    const blocks = questionResponse(step, true, ['还缺哪个条件？']);
    expect(blocks.at(-1)).toBe('还缺哪个条件？');
    if (feedback) expect(blocks[0]).toContain(feedback);
    else expect(blocks).toHaveLength(1);
    expect(questionStep({ message, verdict, prompted: true }).action).toBe(
      'explain',
    );
  }
  const plan = encounterLessons(question, reference, false)!;
  const result = teachStep(
    plan.task,
    { active: 'dd', covered: [] },
    'Each dove gets 2',
    'incorrect',
    false,
    false,
  );
  expect(result?.blocks.join(' ')).toContain('total for the pair');
});

it('V10 V20 V32 confirms the final mean fitness without inventing another question', () => {
  const knowledge = question + '\n' + reference;
  const reasoning = encounterLessons(knowledge, knowledge, false)!.reasoning;
  const active = reasoning.steps.at(-1)!;
  const closed = guidedReply({
    raw: JSON.stringify({ kind: 'insufficient', resolved: true }),
    state: {
      goal: 'Find both fitness functions',
      question: active.question,
      firstAttempt: 'attempt',
      steps: {
        active: active.id,
        covered: reasoning.steps
          .slice(0, -1)
          .map((s) => ({ id: s.id, outcome: 'independent' })),
      },
    },
    message: 'I still don’t understand this question.',
    knowledge,
    zh: false,
  });
  expect(closed.log).toMatchObject({
    action: 'conclude',
    outcome: 'explained',
  });
  expect(closed.text).toContain(active.explanation);
  expect(closed.state).toBeUndefined();
  const part = teachStep(
    encounterLessons(question, reference, false)!.task,
    { active: 'hd', covered: [] },
    'The hawk’s payoff is higher.',
    'incorrect',
    false,
    false,
  )!;
  expect(part.step.verdict).toBe('partial');
  expect(part.blocks[0]).toContain('hawk gains more');
});

const actual = [
  ['每只鸽子收益为1', 'correct', 'independent', 'dh', '每只获得 1'],
  [
    '让出多少？如果是让出50%的话，鸽子的收益为0.5',
    'insufficient',
    undefined,
    'dh',
    '全部食物',
  ],
  [
    '我不太理解，可以给我题目中的条件吗',
    'insufficient',
    'explained',
    'hd',
    '收益是 0',
  ],
  ['鹰的收益更高吧', 'partial', undefined, 'hd', '收益更高'],
  ['鹰能拿到1', 'incorrect', 'explained', 'hh', '固定为 +2'],
  ['2/2 = 1', 'partial', undefined, 'hh', '失败时的损失'],
  ['不知道', 'insufficient', 'explained', 'chance', '−0.5'],
] as const;

it('V01–V20 V22 V29–V36 replays 16:42–17:01 with hostile verdicts, once per entry', async () => {
  const knowledge = question + '\n' + reference;
  let ordinary = guidedReply({
    raw: '{"kind":"ask"}',
    message: question,
    knowledge,
    zh: true,
  }).state;
  let app = (await ask('')).state;
  for (const [message, verdict, outcome, next, expected] of actual) {
    const decision: TutorDecision = {};
    const reply = await ask(message, app, decision);
    const turn = guidedReply({
      raw: JSON.stringify({
        kind: message === actual[0][0] ? 'correct' : 'incorrect',
        evidence: message,
      }),
      state: ordinary,
      message,
      knowledge,
      zh: true,
    });
    expect(reply.text).toBe(turn.text);
    expect(reply.text).toContain(expected);
    expect(reply.text).not.toMatch(
      /这题答错了|这个回答还不正确|Hawk|Dove|2\/3/iu,
    );
    expect(reply.text.match(/？/gu)).toHaveLength(1);
    expect(decision.verdict).toBe(verdict);
    expect(decision.outcome).toBe(outcome);
    expect(turn.log.outcome).toBe(outcome);
    expect(reply.state?.steps).toEqual(turn.state?.steps);
    expect(reply.state?.steps?.active).toBe(next);
    expect(reply.state?.prompted).toBe(!outcome);
    expect(reply.state?.pendingMatch).toBeUndefined();
    if (message === actual[1][0]) expect(reply.text).not.toContain('收益是 0');
    if (message === actual[2][0]) expect(reply.text).toContain('条件');
    if (next === 'chance') {
      expect(reply.text).toContain('| 鸽子 | 0 | 1 |');
      expect(reply.state?.completed).toEqual([
        { key: 'task', outcome: 'explained' },
      ]);
    } else expect(reply.text).not.toContain('| 鸽子 | 0 | 1 |');
    app = reply.state;
    ordinary = turn.state;
  }
});

it('V22–25 never recycles a hypothetical from a previously misdiagnosed attempt', async () => {
  const prior = (await ask(actual[0][0], (await ask('')).state)).state!;
  const firstAttempt = actual[1][0];
  const pendingMatch = {
    id: card.id,
    via: 'semantic' as const,
    evidence: firstAttempt.split('？')[1],
    target: JSON.stringify([
      prior.key,
      prior.followUpId,
      prior.focus,
      prior.question,
    ]),
  };
  const result = await ask(actual[2][0], {
    ...prior,
    firstAttempt,
    prompted: true,
    pendingMatch,
  });
  expect(result.state?.steps?.active).toBe('hd');
  expect(result.text).toContain('收益是 0');
  expect(result.text).not.toContain(card.answerMd);
  expect(reusePendingClaim('不知道', firstAttempt)).toBe(false);
});

it.each([
  '这道题我不太理解',
  '我不太理解，可以给我题目中的条件吗',
  '如果让出一半的话，收益是0.5',
  'What if it gives up half?',
  'I don’t really understand this question.',
  'Could you give me the conditions?',
])(
  'V02–09 consumes exactly one assist even with a false positive grade %s',
  (message) => {
    const lesson = encounterLessons(question, reference, true)!.task;
    const progress = {
      active: 'dh',
      covered: [{ id: 'dd', outcome: 'independent' as const }],
    };
    const first = teachStep(lesson, progress, message, 'correct', false, true)!;
    expect(first.step.action).toBe('hint');
    expect(first.blocks.join('')).not.toMatch(/答错|答对|收益是 0/);
    const final = teachStep(lesson, progress, message, 'correct', true, true)!;
    expect(final.step.outcome).toBe('explained');
    expect(final.blocks.join('')).toContain('收益是 0');
    expect(final.next?.active).toBe('hd');
    const corrected = teachStep(lesson, progress, '0', 'correct', true, true)!;
    expect(corrected.step.outcome).toBe('prompted');
    expect(corrected.blocks.join('')).toContain('收益是 0');
  },
);

const worked =
  reference.split('The final result')[0] +
  '= 2 – 2.5X\nSimilarly for Doves:\n= 0 + (1 – X)\n= 1 – X.\n' +
  'So the mixed equilibrium point will be where:\n 2 – 2.5 X = 1 – X\n 1 – 1.5X = 0\n 2/3 = X.\n' +
  'So the Hawk population, as the fitter genotype, is ⅔ of the population and the Doves are therefore ⅓.';
const dialogue = [
  '每只鸽子收益为1',
  '那么就为0了',
  '可以给详细点的信息吗',
  '所有事物',
  '如果一个鹰失败了，那么失败的为0，成功的为2了',
  '一只鹰的收益为1',
  '0.8*2+0.2*-3 = 1',
  '我不知道',
  '老鹰和鸽子，是竞争关系',
  '我不清楚',
  '70%',
  '1 - X',
  '这个不太清楚。只知道老鹰是x，鸽子是1-x',
  '不知道',
  '那么鹰的比例还会增高，到达一个临界值，才会下降。鸽子则相反',
  '我不理解差值',
  '鹰为1/3，鸽子为2/3',
  '我不会写',
  '你怎么死机了',
];
const v5Input = {
  question,
  answer: opening,
  discipline: 'Science',
  teachingVersion: 'teaching.v1',
  dialogueVersion: 'socratic.v2',
  evaluationId: 'e',
  userId: 'u',
  externalCourseId: 'c',
  locale: 'zh-CN',
} as const;
const examples = [
  'Sum of outcomes mistaken for expected payoff',
  'Translating the two population shares into variables',
  'Reversed direction after a small disturbance',
  'Solved frequency assigned to the wrong type',
].map((name, i) => ({
  ...card,
  name,
  id: 'case' + i,
  description: '',
  answerMd: 'Published correction ' + i,
}));
function replay(
  message: string,
  state?: ApplicationDialogueState,
  options: {
    kind?: string;
    intent?: string;
    evidence?: string;
    match?: number;
    analysis?: object;
    resumed?: { target: string; text: string };
    zh?: boolean;
  } = {},
) {
  const decision: TutorDecision = {};
  const {
    kind = 'incorrect',
    intent = 'answer',
    evidence = message,
    match,
  } = options;
  return applicationDialogue(
    {
      ...v5Input,
      ...noAttempt,
      locale: options.zh === false ? 'en-GB' : 'zh-CN',
      message,
      state,
      decision,
      resumed: options.resumed,
    },
    worked,
    undefined,
    examples,
    examples.map((c) => c.id),
    (_rules, _data, fields) =>
      Promise.resolve({
        ...(fields.includes('match') && {
          match: match === undefined ? 'none' : examples[match].id,
          evidence: message,
          ...(match === 2
            ? assertedMistake(message)
            : match === 3
              ? {
                  relation: 'explicit',
                  analysis: {
                    ...assertedMistake(message).analysis,
                    answerForm: 'conclusion_only',
                    reasoning: '',
                  },
                }
              : { relation: 'suspected' }),
        }),
        ...(options.analysis && { analysis: options.analysis }),
        verdict: kind,
        learnerQuote: evidence,
        intent,
        hint: 'Which condition matters?',
        resolved: 'no',
      }),
  ).then((reply) => ({ ...reply, decision }));
}
it.each([false, true])(
  'W01–W10 W18–W20 X22 replays all 19 replies in order on both corrected paths (semantic %s)',
  async (semantic) => {
    const knowledge = question + '\n' + worked;
    let ordinary = guidedReply({
      message: question,
      raw: '{"kind":"ask"}',
      zh: true,
      knowledge,
    }).state;
    let state = (await replay('')).state;
    const expected = [
      'dh',
      'hd',
      'hd',
      'hh',
      'hh',
      'chance',
      'chance',
      'share',
      'share',
      'hawk',
      'hawk',
      'dove',
      'dove',
      'solve',
      'solve',
      'direction',
      'direction',
      'verify',
      'verify',
    ];
    expect(dialogue).toHaveLength(19);
    for (const [i, message] of dialogue.entries()) {
      const kind = i < 2 ? 'correct' : i === 12 ? 'partial' : 'incorrect';
      const intent = i === 12 ? 'partial_answer' : 'answer';
      const evidence = i === 12 ? '老鹰是x，鸽子是1-x' : message;
      const request = [2, 7, 9, 13, 15, 17, 18].includes(i);
      const analysis = semantic
        ? {
            intent:
              i === 18
                ? 'system_feedback'
                : request
                  ? 'request_explanation'
                  : intent,
            answerForm: request
              ? 'no_attempt'
              : i === 12
                ? 'mixed_response'
                : [0, 1, 5, 10, 11, 16].includes(i)
                  ? 'conclusion_only'
                  : 'conceptual_reasoning',
            stance: request ? 'question' : 'assertion',
            certainty: request ? 'unclear' : 'asserted',
            claim: request ? '' : evidence,
            claimedCalculation: false,
            reasoning:
              request || [0, 1, 5, 10, 11, 16].includes(i) ? '' : evidence,
            correctPart: i < 2 || i === 12 ? evidence : '',
            incorrectPart: request || i < 2 || i === 12 ? '' : message,
            missingPart: i === 12 ? 'setup' : '',
            confusionTarget: request ? message : '',
          }
        : undefined;
      const turn = await replay(message, state, {
        analysis,
        kind,
        intent,
        evidence,
        match: i === 4 ? 0 : i === 8 ? 1 : i === 16 ? 3 : undefined,
      });
      const plain = guidedReply({
        message,
        raw: JSON.stringify({ kind, intent, evidence, analysis }),
        knowledge,
        state: ordinary,
        zh: true,
      });
      expect(turn.state?.steps?.active).toBe(expected[i]);
      expect(turn.text).toBe(plain.text);
      expect(turn.state?.steps).toEqual(plain.state?.steps);
      expect(turn.decision.matchedCardId).toBeUndefined();
      expect(turn.text).not.toMatch(
        /答错|检查一下“|Published correction|暂时无法/,
      );
      if ([2, 7, 9, 13, 15, 17].includes(i))
        expect(turn.decision.verdict).toBe('insufficient');
      if (i === 12) expect(turn.text).toContain('老鹰是x，鸽子是1-x');
      if (i === 15) expect(turn.text).toContain('1-1.5x=0');
      if (i === 17) expect(turn.text).toMatch(/差值为负.*下降.*差值为正.*上升/);
      if (i === 18) {
        expect(turn.state).toEqual(state);
        expect(turn.decision.action).toBe('system_feedback');
      }
      ordinary = plain.state;
      state = turn.state;
    }
    expect(state?.outcomes).toEqual([
      'independent',
      'independent',
      ...Array<string>(8).fill('explained'),
    ]);
    const hint = await replay('我不会写', state);
    const end = await replay('还是不知道', hint.state);
    expect(end.status).toBe('completed');
    expect(end.text).toContain('独立答对 · 第1、2问');
    expect(end.text).toContain('由老师讲解 · 第3、4、5、6、7、8、9、10、11问');
    expect(end.text).not.toContain('？');
  },
);
it('W08 W19 separates the two historical verification tasks from the interrupted goals', () => {
  expect(
    questionStep({
      message: dialogue[6],
      verdict: 'correct',
      prompted: false,
      question:
        '如果在一场冲突中赢的概率是0.8（收益为2），输的概率是0.2（收益为-3），那么单场冲突的期望收益是多少？',
    }).outcome,
  ).toBe('independent');
  const question =
    '如果一个栖息地中只有老鹰和鸽子两种鸟类，且老鹰占总数的比例为 0.3，那么在随机相遇的模型中，一只鸟遇到鸽子的概率是多少，为什么不需要知道它们的绝对数量？';
  expect(
    questionStep({
      question,
      message: dialogue[10],
      firstAttempt: dialogue[9],
      verdict: 'correct',
      prompted: true,
    }),
  ).toMatchObject({
    verdict: 'partial',
    outcome: 'explained',
    action: 'explain',
  });
  expect(
    questionStep({
      question,
      message: dialogue[10],
      firstAttempt: '随机混合时比例就是相遇概率，只需知道占比。',
      verdict: 'correct',
      prompted: true,
    }).outcome,
  ).toBe('prompted');
});
const historical = (
  key: string,
  question: string,
): ApplicationDialogueState => ({
  key,
  question,
  completed: [],
  returns: [],
  prompted: false,
  route: ['task', 'reasoning', 'equilibrium', 'stability', 'synthesis'],
});
it('W06–11 W16 restores the historical question, rejects shortcuts and keeps a supported inference across help', async () => {
  const resumed = await replay(
    dialogue[6],
    {
      ...historical('case0', '验证期望'),
      completed: [{ key: 'task', outcome: 'explained' }],
    },
    { resumed: { target: 'reasoning', text: '验证结束。' } },
  );
  expect(resumed.state?.steps?.active).toBe('chance');
  const share = await replay(
    dialogue[11],
    historical(
      'reasoning',
      '如果老鹰在种群中所占的比例是 X，那么鸽子在种群中所占的比例该如何用 X 来表示呢？',
    ),
    { kind: 'correct' },
  );
  expect(share.state?.steps?.active).toBe('chance');
  const chance = await replay('30%', share.state, { kind: 'correct' });
  expect(chance.state?.steps?.active).toBe('hawk');
  expect(chance.state?.steps?.covered.map((s) => s.id)).toEqual([
    'share',
    'chance',
  ]);
  expect(share.state?.completed).toHaveLength(0);
  const solve = await replay(
    dialogue[12],
    {
      ...historical('equilibrium', '怎样求解？'),
      completed: [
        { key: 'task', outcome: 'explained' },
        { key: 'reasoning', outcome: 'explained' },
      ],
    },
    {
      kind: 'partial',
      intent: 'partial_answer',
      evidence: '老鹰是x，鸽子是1-x',
    },
  );
  expect(solve.text).toContain('老鹰是x，鸽子是1-x');
  const stability = await replay(dialogue[13], solve.state);
  expect(stability.text).toMatch(/2-2.5x=1-x.*1-1.5x=0.*x=2\/3/);
  expect(stability.state?.steps?.active).toBe('direction');
  const direction = await replay(dialogue[14], stability.state, { match: 2 });
  expect(direction.state?.pendingMatch).toMatchObject({
    id: 'case2',
    evidence: dialogue[14],
  });
  const helped = await replay(dialogue[15], direction.state);
  expect(helped.decision).toMatchObject({
    matchedCardId: 'case2',
    outcome: 'explained',
    verdict: 'insufficient',
  });
  expect(helped.text).toMatch(/差值为负.*下降.*差值为正.*上升/);
  const synthesis = await replay(
    dialogue[16],
    { ...historical('synthesis', '怎样验证？'), route: ['synthesis'] },
    { match: 3, kind: 'correct' },
  );
  expect(synthesis.state?.pendingMatch).toBeUndefined();
  expect(synthesis.decision.verdict).toBe('incorrect');
  expect(synthesis.text).not.toContain('2/3');
  const complete = await replay(dialogue[17], synthesis.state);
  expect(complete.status).toBe('completed');
  expect(complete.text).toMatch(/鹰占 \$2\/3\$，鸽子占 \$1\/3\$/);
  expect(complete.text).not.toContain('第1问');
});
it('W02 W03 W05 distinguishes new utterances, mixed contributions and complaints in either language', async () => {
  for (const [zh, message] of [
    [false, 'The transition from the table has lost me.'],
    [true, '到了这儿脑子就打结了'],
  ] as const) {
    const prior = historical('equilibrium', 'How?');
    const first = await replay(message, prior, { intent: 'confusion', zh });
    expect(first.decision.verdict).toBe('insufficient');
    const ordinary = guidedReply({
      state: {
        goal: question,
        question: prior.question,
        steps: { active: 'solve', covered: [] },
      },
      message,
      raw: '{"kind":"incorrect","intent":"confusion"}',
      knowledge: question + '\n' + worked,
      zh,
    });
    expect(ordinary.text).toBe(first.text);
    const complaint = await replay('The reply never appeared', first.state, {
      intent: 'system_feedback',
      zh,
    });
    expect(complaint.state).toEqual(first.state);
    expect(complaint.decision.verdict).toBeUndefined();
    const mixed = await replay(
      zh
        ? '有些糊涂，鹰占x，鸽子也占x'
        : 'I am lost. Hawks are x and so are doves',
      prior,
      {
        intent: 'partial_answer',
        kind: 'partial',
        evidence: zh ? '鹰占x' : 'Hawks are x',
        zh,
      },
    );
    expect(mixed.text).toContain(zh ? '鹰占x' : 'Hawks are x');
    expect(mixed.text).not.toContain(zh ? '也占' : 'so are');
  }
});
it('W12–16 retrieves equation and attribution, checks signs, variables and both species, and withholds earlier answers', () => {
  const p = stepEvidence(
    worked,
    question,
    '回到原题，怎样验证？',
    'synthesis',
    true,
  );
  const equation = p.evidence.find((row) => row.text.includes('1.5X'))!;
  const shares = p.evidence.find((row) => row.text.includes('⅔'))!;
  expect(equation.text).toContain('2 – 2.5 X');
  const check = (line: string) =>
    checkExplanation(
      {
        explanation: '混合平衡时，' + line,
        evidenceIds: [equation.id, shares.id],
      },
      p,
      question,
      'synthesis',
    );
  const verified = '2-2.5X=1-X，1-1.5X=0，解得 X=2/3，鹰占 2/3，鸽子占 1/3。';
  expect(check(verified)).toHaveProperty('text');
  const formulas = p.evidence
    .filter((row) => /^= (?:-|0)/u.test(row.text))
    .map((row) => row.id);
  expect(formulas).toHaveLength(2);
  expect(
    checkExplanation(
      {
        explanation:
          '平均适应度为 -0.5X + 2(1-X) 和 1(1-X)，' + '混合平衡时，' + verified,
        evidenceIds: [...formulas, equation.id, shares.id],
      },
      p,
      question,
      'synthesis',
    ),
  ).toHaveProperty('text');
  expect(
    stepEvidence(
      worked.replace('⅔', '⅓'),
      question,
      'equilibrium',
      'synthesis',
      true,
    ).evidence,
  ).toEqual([]);
  for (const invalid of [
    '鹰为1/3，鸽子为2/3',
    'X=1/3',
    'Y=2/3',
    '1+1.5X=0',
    '2-2.5X=1+X',
    '2-2.5Y=1-X',
    'f_D(x)=2-2.5x',
    'Hawks are 1/3 and doves are 2/3',
    '1/3 are hawks and 2/3 are doves',
  ])
    expect(check(invalid)).toEqual({ issue: 'inconsistent_math' });
  expect(
    stepEvidence(
      worked,
      question,
      'mixed equilibrium',
      'task',
      true,
    ).evidence.some((r) => r.text.includes('2/3')),
  ).toBe(false);
  expect(
    encounterLessons(question, worked.replace('⅔', '⅓'), true)?.synthesis,
  ).toBeUndefined();
});
it('W17 retries only the pending explanation without grading the complaint or counting another attempt', async () => {
  const state = {
    ...historical('synthesis', 'What does rain cause?'),
    prompted: true,
    route: ['synthesis'],
    outcomes: [],
    firstAttempt: 'unclear',
  };
  const failed = async (
    state: ApplicationDialogueState,
    message: string,
    available: boolean,
  ) => {
    const decision: TutorDecision = {};
    const calls: string[] = [];
    const reply = await applicationDialogue(
      {
        ...v5Input,
        locale: 'en-GB',
        question: 'Explain the claim.',
        state,
        message,
        decision,
      },
      'Rain causes runoff.\nRain causes erosion.',
      undefined,
      [],
      [],
      (_rules, _data, fields) => {
        calls.push(fields[0]);
        return Promise.resolve(
          fields[0] === 'explanation' && available
            ? { explanation: 'Rain causes runoff.', evidenceIds: ['R1'] }
            : {},
        );
      },
    );
    return { ...reply, decision, calls };
  };
  const first = await failed(state, dialogue[17], false);
  expect(first.state?.pendingAction).toBe('explain_and_finish');
  expect(first.decision.outcome).toBeUndefined();
  const recovery = await failed(first.state!, dialogue[18], true);
  expect(recovery.calls).toEqual(['explanation', 'summary']);
  expect(recovery.decision.verdict).toBeUndefined();
  expect(recovery.text).toContain('Rain causes runoff.');
  expect(recovery.status).toBe('completed');
  const invalid = await failed(state, 'My working is here.', false);
  expect(invalid.state?.pendingAction).toBeUndefined();
  expect(invalid.decision.fallback).toBe('invalid_verdict');
});
