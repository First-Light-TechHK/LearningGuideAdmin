import { applicationQuestionHash } from '../../ks/contract/application-link';
import type { SocraticMisunderstanding } from '../../ks/contract/socratic-package';
import { applicationCandidates } from './application-candidates';
import {
  applicationDialogue,
  type ApplicationDialogueState,
  type TutorDecision,
} from './application-dialogue';
import { assertedMistake } from './student-response.fixture';
import { questionStep } from './question-cycle';
import { runSocraticTurn } from './socratic-dialogue';
import { attemptKey } from './socratic-guidance';
import { contrastCheck, correctionQuestion } from './socratic-correction';

const input = {
  externalCourseId: 'c',
  courseVersionId: 'v1',
  lessonId: 'l1',
  contentLanguage: 'en',
  evaluationId: 'e',
  userId: 'u',
  locale: 'zh-CN' as const,
  teachingVersion: 'teaching.v1' as const,
  dialogueVersion: 'socratic.v2' as const,
  discipline: 'Science' as const,
  question: 'Find the share of the target group and explain your method.',
  answer: '我不知道',
};
const reference = 'Divide the count in the target group by the total.';
const state: ApplicationDialogueState = {
  key: 'task',
  question: '10 个个体中有 7 个目标个体，如何计算目标占比？请说明理由。',
  completed: [],
  returns: [],
  prompted: false,
};
const claim = '因为鹰胜率是70%，所以鹰在种群中也占70%。';
const mistake: SocraticMisunderstanding = {
  id: 'win',
  name: 'Win probability',
  description: 'Winning often means there are more hawks.',
  answerMd: 'Distinguish the chance of winning from the frequency of hawks.',
  definitions: [
    {
      id: 'winRate',
      name: 'Win probability',
      answerMd: '胜率，也称获胜概率。',
    },
  ],
  questions: [
    {
      id: 'distinguish',
      question: '胜率描述哪个事件？',
      answerMd: '一场比赛获胜。',
      depth: 'low',
    },
  ],
};
const conclusion = {
  ...assertedMistake('70%').analysis,
  answerForm: 'conclusion_only',
  reasoning: '',
  incorrectPart: '',
  correctPart: '70%',
};
const hint = '你用哪两个数量相除？';
function replay(
  prior: ApplicationDialogueState,
  message: string,
  judgment: object,
  cards: SocraticMisunderstanding[] = [],
) {
  const decision: TutorDecision = {};
  const request = { ...input, state: prior, message, decision };
  const ids = applicationCandidates(
    request,
    'c',
    cards,
    reference,
    undefined,
    [],
    [],
  );
  const generate = jest.fn<
    ReturnType<Parameters<typeof applicationDialogue>[5]>,
    Parameters<Parameters<typeof applicationDialogue>[5]>
  >((_rules, _data, fields) =>
    Promise.resolve(
      fields.includes('verdict')
        ? judgment
        : fields.includes('explanation')
          ? { explanation: reference, evidenceIds: ['R1'] }
          : { question: '下一步如何核对数量？' },
    ),
  );
  const turn = applicationDialogue(
    request,
    reference,
    undefined,
    cards,
    ids,
    generate,
  );
  return { turn, decision, generate, ids };
}
const correct = {
  verdict: 'correct',
  learnerQuote: '70%',
  analysis: conclusion,
  hint,
};

it('T01 accepts a percentage conversion even under a broad basis goal', async () => {
  const test = replay(
    { ...state, key: 'basis', question: '7/10 换成百分比是多少？' },
    '70%',
    correct,
  );
  const result = await test.turn;
  expect(test.decision.verdict).toBe('correct');
  expect(result.state?.completed).toContainEqual({
    key: 'basis',
    outcome: 'independent',
  });
  expect(result.text).not.toContain(hint);
});

it('T02 combines the verified same-step method and the result without asking again', async () => {
  const method = '7 个目标个体除以总数 10';
  const first = await replay(state, method, {
    verdict: 'partial',
    hint: '最终结果是多少？',
    analysis: {
      ...assertedMistake(method).analysis,
      incorrectPart: '',
      correctPart: method,
      missingPart: '结果',
    },
  }).turn;
  const second = replay(first.state!, '70%', {
    ...correct,
    resolved: 'yes',
    analysis: {
      ...conclusion,
      intent: 'submit_answer',
      missingPart: '没有重复方法',
      confusionTarget: '占比',
    },
  });
  const result = await second.turn;
  expect(second.generate.mock.calls[0][1]).toMatchObject({
    firstAttempt: method,
    target: state.question,
    hint: first.text,
  });
  expect(second.decision.verdict).toBe('correct');
  expect(result.status).toBe('active');
  expect(result.state?.key).not.toBe(first.state?.key);
  expect(result.state?.progress?.[0].contribution).toBe(method + '\n70%');
  expect(result.text).not.toContain(hint);
});

it('T03 acknowledges a verifiable result and asks only for the missing method', async () => {
  const test = replay(
    { ...state, question: '你是如何计算这个比例的？' },
    '70%',
    correct,
    [mistake],
  );
  const result = await test.turn;
  expect(test.decision.verdict).toBe('partial');
  const mixed = await replay(state, '70%', {
    ...correct,
    hint: '70% 这个数是对的。你用哪两个数量相除？',
  }).turn;
  expect(mixed.text).toContain(hint);
  expect(mixed.text.match(/70%/g)).toHaveLength(1);
  expect(result.text).toContain('70%');
  expect(result.text).toContain(hint);
  expect(result.state?.pendingMatch).toBeUndefined();
});

const prediction = {
  ...state,
  key: 'basis',
  question: '你预测鹰在种群中的占比是多少，为什么？',
};
const mismatch = (message: string) => ({
  ...assertedMistake(message),
  verdict: 'incorrect',
  match: 'win',
  evidence: message,
  hint: '按你的说法，预测占比是多少？',
  depth: 'low',
});
it('T04 rechecks a previous causal assertion when a short answer applies it', async () => {
  const first = await replay(prediction, claim, mismatch(claim), [mistake])
    .turn;
  expect(first.state?.pendingMatch?.evidence).toBe(claim);
  const test = replay(
    first.state!,
    '70%',
    {
      ...mismatch(claim),
      analysis: { ...conclusion, correctPart: '', incorrectPart: '70%' },
    },
    [mistake],
  );
  const result = await test.turn;
  expect(test.generate.mock.calls[0][1]).toHaveProperty(
    'pendingInference.evidence',
    claim,
  );
  expect(test.decision).toMatchObject({
    reusedClaim: true,
    matchedCardId: 'win',
  });
  expect(result.state?.followUpId).toBe('distinguish');
});

it('T04 refuses stale, unconfirmed and misquoted earlier evidence', async () => {
  const first = await replay(prediction, claim, mismatch(claim), [mistake])
    .turn;
  for (const [prior, change] of [
    [{ ...first.state!, question: '剩余占比是多少？' }, {}],
    [first.state!, { relation: 'related' }],
    [first.state!, { evidence: '70%' }],
    [first.state!, { match: 'none' }],
  ] as const) {
    const test = replay(
      prior,
      '70%',
      {
        ...mismatch(claim),
        analysis: { ...conclusion, correctPart: '', incorrectPart: '70%' },
        ...change,
      },
      [mistake],
    );
    await test.turn;
    expect(test.decision.reusedClaim).toBeUndefined();
    expect(test.decision.matchedCardId).toBeUndefined();
  }
});

it('T05 checks the complement against its own target, even with a correct earlier share', async () => {
  const question = '剩余个体占多少？';
  const test = replay(
    {
      ...state,
      question,
      progress: [
        { key: 'task', question: state.question, contribution: '7/10 = 70%' },
      ],
    },
    '70%',
    {
      verdict: 'incorrect',
      analysis: { ...conclusion, correctPart: '', incorrectPart: '70%' },
      hint: '两部分加起来应占整体的多少？',
    },
  );
  expect((await test.turn).text).toContain('两部分');
  expect(test.generate.mock.calls[0][1]).toMatchObject({ target: question });
  expect(test.decision.verdict).toBe('incorrect');
});

it.each(['我不认为胜率就是占比', '“胜率就是占比”', '我不会'])(
  'T06 does not convert %s into evidence',
  async (message) => {
    const test = replay(prediction, message, mismatch(message), [mistake]);
    const result = await test.turn;
    expect(result.state?.pendingMatch).toBeUndefined();
    expect(test.decision.matchedCardId).toBeUndefined();
    expect(
      questionStep({
        verdict: 'correct',
        question: state.question,
        message: '70%',
        firstAttempt: message,
        prompted: true,
      }).verdict,
    ).not.toBe('correct');
  },
);

it('T06 retracts a prior assertion even when the model repeats its match', async () => {
  const first = await replay(prediction, claim, mismatch(claim), [mistake])
    .turn;
  const message = '我刚才说错了，胜率不是占比。';
  const test = replay(
    first.state!,
    message,
    {
      ...mismatch(claim),
      verdict: 'correct',
      learnerQuote: message,
      analysis: {
        ...assertedMistake(message).analysis,
        intent: 'self_correction',
        stance: 'correction',
        incorrectPart: '',
        correctPart: message,
      },
    },
    [mistake],
  );
  const result = await test.turn;
  expect(test.decision.reusedClaim).toBeUndefined();
  expect(result.state?.pendingMatch).toBeUndefined();
  expect(result.state?.firstAttempt).toBeUndefined();
  expect(JSON.stringify(result.state?.progress ?? [])).not.toContain(claim);
});

const link = {
  courseId: 'c',
  lessonId: 'l1',
  language: 'en',
  questionHash: applicationQuestionHash(input.question),
};
const noise = Array.from({ length: 100 }, (_, i) => ({
  ...mistake,
  id: 'd' + i,
  name: 'Target group',
  description: 'Target group share mistake ' + i,
  answerMd: 'Examine the target group.',
  definitions: [],
}));
it.each(['none', 'right', 'wrong'])(
  'T07 keeps a bilingual paraphrase with 100 distractors and %s link',
  async (mode) => {
    const cards = [
      ...noise,
      { ...mistake, applicationLinks: mode === 'right' ? [link] : undefined },
    ];
    if (mode === 'wrong') cards[0] = { ...noise[0], applicationLinks: [link] };
    for (const message of [
      claim,
      '获胜概率决定了鹰的数量占比。',
      'Winning more often implies a larger fraction of hawks.',
    ]) {
      const test = replay(prediction, message, mismatch(message), cards);
      expect(test.ids.length).toBeLessThanOrEqual(32);
      expect([message, test.ids.includes('win')]).toEqual([message, true]);
      const result = await test.turn;
      expect(result.state?.pendingMatch).toMatchObject({
        id: 'win',
        evidence: message,
      });
    }
  },
);

it('T04 T07 ordinary Socratic checks the earlier assertion before acting on a conclusion', async () => {
  const candidates: string[][] = [];
  const responses = [
    {
      ...mismatch(claim),
      kind: 'match',
      cardId: 'win',
      evidence: '70%',
      analysis: { ...conclusion, correctPart: '', incorrectPart: '70%' },
    },
    {
      kind: 'incorrect',
      explanation: mistake.answerMd,
      source: mistake.answerMd,
      resolved: true,
    },
  ];
  const result = await runSocraticTurn({
    pack: {
      version: 1,
      references: [],
      misunderstandings: [...noise, mistake],
    },
    pages: [],
    topic: input.question,
    message: '70%',
    locale: 'en-GB',
    firstAttempt: claim,
    guidance: {
      goal: input.question,
      question: prediction.question,
      firstAttempt: attemptKey(claim),
      pendingCardId: mistake.id,
    },
    runtime: { model: 'fixture', apiKey: '', baseUrl: '' },
    provider: {
      name: 'fixture',
      async *stream(options) {
        const data = JSON.parse(options.messages[1].content) as {
          firstAttempt?: string;
          candidates?: { id: string }[];
        };
        if (data.candidates) {
          expect(data.firstAttempt).toBe(claim);
          candidates.push(data.candidates.map((c) => c.id));
        }
        yield await Promise.resolve(JSON.stringify(responses.shift()));
      },
    },
  });
  expect(candidates[0].length).toBeLessThanOrEqual(6);
  expect(candidates[0]).toContain('win');
  expect(result.log.evidence).toBe(claim);
  expect(result.state?.questionId).toBe('distinguish');
});

it('T08 verifies a correction against its own answer while keeping the parent deadline', async () => {
  const pack = {
    version: 1 as const,
    references: [],
    misunderstandings: [mistake, ...noise],
  };
  const check = contrastCheck(mistake, true);
  const qa = correctionQuestion(check, mistake, pack, [])!;
  const controller = new AbortController();
  const calls: { budget?: number; text: string }[] = [];
  const run = () =>
    runSocraticTurn({
      pack,
      pages: [],
      state: {
        cardId: mistake.id,
        questionId: qa.id,
        correctionCheck: check,
        answered: [],
        lowMisses: 0,
      },
      topic: input.question,
      message: '胜率和种群比例是两个不同的量。',
      locale: 'zh-CN',
      signal: controller.signal,
      runtime: {
        model: 'deepseek/deepseek-v4.1-flash',
        apiKey: '',
        baseUrl: '',
      },
      provider: {
        name: 'fixture',
        async *stream(options) {
          calls.push({
            budget: options.maxOutputTokens,
            text: options.messages[1].content,
          });
          yield await Promise.resolve(
            JSON.stringify({ kind: 'correct', evidence: '两个不同的量' }),
          );
        },
      },
    });
  const result = await run();
  expect(result.log.action).toBe('concluded');
  expect(calls[0].budget).toBe(4096);
  expect(JSON.parse(calls[0].text)).toMatchObject({
    pending: { professorAnswer: mistake.answerMd },
    candidates: [],
  });
  controller.abort();
  await expect(run()).rejects.toHaveProperty('name', 'AbortError');
  expect(calls).toHaveLength(1);
});
