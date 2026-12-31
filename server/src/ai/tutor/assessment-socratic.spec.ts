import { withSocraticOpening } from './socratic-opening';
import { assertedMistake } from './student-response.fixture';
import { Test } from '@nestjs/testing';
import { configureApp } from '../../common/app-setup';
import { ApplicationAssessmentController } from '../application-assessment.controller';
import http from 'supertest';
import type { App } from 'supertest/types';
import { ApplicationAssessmentService } from '../application-assessment.service';
import type {
  KnowledgeRelease,
  KnowledgeClient,
} from '../../ks/contract/knowledge-client';
import type { ApplicationTutorDto } from '../dto/application-assessment.dto';
import type {
  LlmProvider,
  LlmStreamOptions,
} from '../providers/llm-provider.interface';
import { applicationDialogue } from './application-dialogue';
import { runSocraticTurn } from './socratic-dialogue';
import { assessmentSocratic } from './assessment-socratic';
import { conversationIntent } from './question-cycle';

const claim = 'Losses are always positive.';
const question = 'How do losses affect expected payoff?';
const correction = 'Losses reduce the total.';
const qa = {
  id: 'loss-q',
  question: 'How does the balance change?',
  depth: 'low' as const,
  answerMd: 'The balance decreases.',
};
const child = {
  id: 'loss',
  name: 'Loss',
  description: claim,
  answerMd: correction,
  questions: [qa],
  definitions: [],
  parentId: 'sign',
};
const parent = {
  id: 'sign',
  name: 'Sign',
  description: 'A decrease adds to the total.',
  answerMd: 'Use a negative sign.',
  definitions: [],
  questions: [
    { ...qa, id: 'sign-q', question: 'Which sign represents a decrease?' },
  ],
};
const request: ApplicationTutorDto = {
  externalCourseId: 'slug',
  evaluationId: 'eval',
  userId: 'user',
  locale: 'en-GB',
  message: '',
  answer: claim,
  question,
  discipline: 'Science',
  teachingVersion: 'teaching.v1',
  releaseId: 'live',
  dialogueVersion: 'socratic.v2',
};
const runtime = { model: 'fixture', apiKey: '', baseUrl: '' };
const prompts = { basePrompt: 'Baseline', modePrompt: 'Socratic settings' };
function fixture(
  responses: object[] = [],
  noQuestions = false,
  structured: object[] = [],
) {
  const pack = {
    version: 1 as const,
    misunderstandings: [
      { ...child, questions: noQuestions ? [] : [...child.questions] },
      { ...parent, questions: [...parent.questions] },
    ],
    references: [],
  };
  const reference =
    'Weight the signed change by probability. The final ratio is 2/3.';
  const pages = [
    {
      title: 'Foundation',
      contentMd: 'Fitness is expected reproductive success.',
    },
  ];
  const release: KnowledgeRelease = {
    id: 'live',
    courseId: 'course',
    versionTag: 'v1',
    pages: [
      ...pages,
      {
        title: 'Application Q&A',
        contentMd: 'Q1: Legacy problem\nA1: legacy secret',
      },
      {
        title: 'Application Assessment',
        contentMd: 'Q1: ' + question + '\nA1: ' + reference,
      },
    ],
    socraticPackage: pack,
  };
  const course = {
    id: 'course',
    currentReleaseId: 'live',
    aiTestReleaseId: 'live',
    aiTutorOnline: true,
  };
  const knowledge = {
    getCourse: jest.fn().mockResolvedValue(course),
    getCourseByExternalId: jest.fn().mockResolvedValue(course),
    getRelease: jest.fn().mockResolvedValue(release),
  } as unknown as KnowledgeClient;
  const calls: LlmStreamOptions[] = [];
  const provider: LlmProvider = {
    name: 'fixture',
    async *stream(opts) {
      if (
        opts.messages[0].content.includes('You classify a Socratic') &&
        (JSON.parse(opts.messages[1].content) as { message: string })
          .message === claim
      ) {
        yield JSON.stringify({
          kind: 'match',
          cardId: child.id,
          depth: 'low',
          evidence: claim,
          ...assertedMistake(claim),
        });
        return;
      }
      calls.push(opts);
      yield await Promise.resolve(JSON.stringify(responses.shift() ?? {}));
    },
    completeStructured: (opts) =>
      Promise.resolve({
        finishReason: 'stop',
        content: JSON.stringify(
          (opts.schema as { required: string[] }).required[0] === 'match' &&
            (JSON.parse(opts.messages[1].content) as { student: string })
              .student === claim
            ? {
                match: child.id,
                depth: 'low',
                evidence: claim,
                ...assertedMistake(claim),
              }
            : (structured.shift() ?? {
                question: 'How would you check your reasoning?',
              }),
        ),
      }),
  };
  const service = new ApplicationAssessmentService(
    knowledge,
    {
      resolveTutorRun: jest.fn().mockResolvedValue({
        runtime: { ...runtime, provider: 'fixture' },
        dialoguePrompts: prompts,
      }),
    } as never,
    { get: () => provider } as never,
    { assertAllowed: jest.fn().mockResolvedValue(undefined) } as never,
  );
  const open = (message = '', state?: ApplicationTutorDto['state']) =>
    service.tutor({ ...request, message, state: structuredClone(state) });
  const standard = {
    pack,
    pages,
    provider,
    runtime,
    topic: question,
    locale: request.locale,
    prompts,
  };
  const bridge = (message: string, state: ApplicationTutorDto['state']) =>
    assessmentSocratic(
      { ...request, message, state },
      {
        knowledge,
        release,
        reference,
        provider,
        runtime,
        prompts,
        signal: new AbortController().signal,
        candidates: ['loss'],
        decision: {},
      },
    ).intercept();
  return {
    open,
    standard,
    bridge,
    calls,
    service,
    knowledge,
    pack,
    reference,
    release,
  };
}
it('reads a completed Assessment table from its own release and keeps the original state', async () => {
  const old = fixture(),
    next = fixture();
  for (const [f, n] of [
    [old, 3],
    [next, 8],
  ] as const) {
    Object.assign(f.release, {
      teachingPackage: {
        cards: [
          {
            approvedPayload: {
              refObjects: [
                {
                  id: 't',
                  code: 'T1',
                  label: 'T1 · Birds',
                  kind: 'table',
                  requires: [],
                  value: JSON.stringify({
                    v: 1,
                    headers: ['Period', 'Hawks'],
                    rows: [['02', n]],
                  }),
                },
              ],
            },
          },
        ],
      },
    });
  }
  for (const [f, n] of [
    [old, 3],
    [next, 8],
    [old, 3],
  ] as const) {
    const result = await f.bridge('How many Hawks in period 02?', {
      key: 'task',
      question,
      returns: [],
      completed: [],
      prompted: false,
      session: { version: 2, learning: 'explained' },
    });
    expect(result).toMatchObject({
      state: { question, session: { learning: 'explained' } },
    });
    expect(JSON.stringify(result)).toContain('Hawks = ' + n);
    expect(f.calls).toHaveLength(0);
  }
});
it('L06 L10 L18–21 translates a teacher question, honours language requests and grades the original', async () => {
  const { service, standard, calls } = fixture();
  const translated = '余额会怎样变化？';
  const outputs = [
    translated,
    '答案是减少，你会怎样验证？',
    JSON.stringify({
      kind: 'correct',
      evidence: 'The balance decreases.',
      resolved: true,
    }),
  ];
  standard.provider.stream = async function* (options) {
    calls.push(options);
    yield await Promise.resolve(outputs.shift() ?? '');
  };
  const first = await service.tutor({ ...request, locale: 'zh-CN' });
  expect(first.text).toBe(
    withSocraticOpening(translated, true, { start: 'card' }),
  );
  expect(first.state?.session?.card?.questionId).toBe(qa.id);
  const saved = first.state;
  const denied = await service.tutor({
    ...request,
    state: saved,
    message: '查看答案原文',
  });
  expect(denied.text).not.toContain(qa.answerMd);
  const original = await service.tutor({
    ...request,
    state: denied.state,
    message: '查看问题原文',
  });
  expect(original.text).toBe(qa.question);
  expect(original.state?.session).toEqual(saved?.session);
  // A retranslation must pass the same checks even though the original
  // was previously approved. It may not consume help or replace the card.
  const rejected = await service.tutor({
    ...request,
    state: original.state,
    message: '重新翻译',
  });
  expect(rejected.text).not.toContain('答案是减少');
  expect(rejected.text).toContain('保留进度');
  expect(rejected.state?.session).toEqual(saved?.session);
  expect(rejected.state?.prompted).toBe(false);
  const switched = await service.tutor({
    ...request,
    state: original.state,
    message: 'Please explain in English.',
  });
  expect(switched.state?.session).toEqual(saved?.session);
  expect(calls).toHaveLength(2);
  await service.tutor({
    ...request,
    state: switched.state,
    message: 'The balance decreases.',
  });
  expect(JSON.parse(calls[2].messages[1].content)).toMatchObject({
    locale: 'en-GB',
    pending: { question: qa.question, professorAnswer: qa.answerMd },
  });
});

it('R09 R10 R11 uses a released Professor question only on an evidenced error and resumes the adaptive task', async () => {
  const { service } = fixture([
    { kind: 'correct', evidence: 'down', resolved: true },
  ]);
  const args = { ...request, uiLocale: 'en-GB' as const };
  const start = await service.tutor(args);
  expect(start.text).toBe(qa.question);
  expect(start.state?.guidanceVersion).toBe(1);
  expect(start.state?.session?.card?.questionId).toBe(qa.id);
  const back = await service.tutor({
    ...args,
    message: 'down',
    state: start.state,
  });
  expect(back.state?.completed.some((row) => row.key === child.id)).toBe(true);
  expect(back.state?.session?.card).toBeUndefined();
  expect(back.state?.key).not.toBe(child.id);
  expect(back.text).not.toContain(qa.question);
});
it('S01 S07 S09 S13 S14 A18 selects the same teacher questions, hint and prerequisite in both entries', async () => {
  const miss = {
    kind: 'insufficient',
    hint: 'Which direction would the balance move?',
  };
  const { standard, open } = fixture([miss, miss, miss, miss]);
  let a = await open();
  let s = await runSocraticTurn({ ...standard, message: claim });
  expect(s.blocks).toEqual([qa.question]);
  expect(a.text).toBe(
    withSocraticOpening(qa.question, false, { start: 'card' }),
  );
  expect(a.text.match(/\?/g)).toHaveLength(1);
  for (let i = 0; i < 2; i++) {
    a = await open("I don't know", a.state);
    s = await runSocraticTurn({
      ...standard,
      message: "I don't know",
      state: s.state,
    });
    expect(a.text).toBe(s.blocks?.join('\n\n'));
    expect(a.state?.session?.card?.questionId).toBe(s.state?.questionId);
  }
  expect(a.text).toContain(qa.answerMd);
  expect(a.text).toContain(parent.questions[0].question);
  expect(a.state?.prompted).toBe(false);
});
it('W01 W05 W08 W19 preserves the teacher question through technical feedback and counts verification once', async () => {
  const { open } = fixture([
    {
      kind: 'incorrect',
      intent: 'confusion',
      hint: 'Which change is relevant?',
    },
    { kind: 'correct', intent: 'answer', evidence: 'lower', resolved: true },
  ]);
  const initial = await open();
  const help = await open('I cannot make sense of this yet.', {
    ...initial.state!,
    outcomes: ['independent'],
  });
  expect(help.state?.prompted).toBe(true);
  const feedback = await open('Are you frozen?', help.state);
  expect(feedback.state?.session?.card).toEqual(help.state?.session?.card);
  expect(feedback.state?.outcomes).toEqual(['independent']);
  const next = await open('lower', feedback.state);
  expect(next.state?.outcomes).toEqual(['independent', 'prompted']);
  expect(next.text).toContain(qa.answerMd);
});
it('L11 L12 translates the released professor answer and parent question separately', async () => {
  const miss = { kind: 'insufficient', hint: '余额会往哪个方向变化？' };
  const { service, standard } = fixture([miss, miss]);
  const stream = standard.provider.stream.bind(standard.provider);
  const translations = new Map([
    [qa.question, '余额会怎样变化？'],
    [qa.answerMd, '余额会减少。'],
    [parent.questions[0].question, '减少应该用什么符号表示？'],
  ]);
  standard.provider.stream = async function* (options) {
    if (options.messages[0].content.startsWith('Translate published')) {
      const parsed = JSON.parse(options.messages[1].content) as {
        source: string;
      };
      yield translations.get(parsed.source) ?? '';
      return;
    }
    yield* stream(options);
  };
  const input = { ...request, locale: 'zh-CN' as const };
  const first = await service.tutor(input);
  const hint = await service.tutor({
    ...input,
    message: '不知道',
    state: first.state,
  });
  const parentTurn = await service.tutor({
    ...input,
    message: '不知道',
    state: hint.state,
  });
  expect(parentTurn.text).toContain('余额会减少。');
  expect(parentTurn.text).toContain('减少应该用什么符号表示？');
  expect(parentTurn.text).not.toMatch(/[a-z]/iu);
  expect(parentTurn.state?.session?.card?.review?.cardId).toBe(child.id);
  const original = await service.tutor({
    ...input,
    message: '查看问题原文',
    state: parentTurn.state,
  });
  expect(original.text).toBe(parent.questions[0].question);
  const answer = await service.tutor({
    ...input,
    message: '查看答案原文',
    state: original.state,
  });
  expect(answer.text).toBe(qa.answerMd);
});
it('L23 L27 L28 keeps a failed translation retryable and restores only the published correction', async () => {
  const { service, standard } = fixture([], true);
  const stream = standard.provider.stream.bind(standard.provider);
  let valid = false;
  standard.provider.stream = async function* (options) {
    if (options.messages[0].content.startsWith('Translate published')) {
      yield valid ? '损失会使总额减少。' : 'Losses reduce the total.';
      return;
    }
    yield* stream(options);
  };
  const input = { ...request, locale: 'zh-CN' as const };
  const failed = await service.tutor(input);
  expect(failed.presentationOnly).toBe(true);
  expect(failed.state?.completed).toEqual([]);
  expect(failed.text).not.toContain('Losses');
  const recall = await service.tutor({
    ...input,
    state: failed.state,
    message: '查看原文',
  });
  expect(recall.text).not.toContain(correction);
  expect(recall.state?.completed).toEqual([]);
  valid = true;
  const retry = await service.tutor({
    ...input,
    state: failed.state,
    message: '重试',
  });
  expect(retry.text.match(/损失会使总额减少。/gu)).toHaveLength(1);
  expect(retry.text).not.toContain('Loss');
  expect(retry.state?.session?.card?.correctionCheck).toBeDefined();
  const original = await service.tutor({
    ...input,
    state: retry.state,
    message: '查看原文',
  });
  expect(original.text).toBe(correction);
  expect(original.state?.session).toEqual(retry.state?.session);
});
it('S06 validates the same correction before returning to the assessment route', async () => {
  const { standard, open } = fixture(
    [{}, {}, { kind: 'correct', evidence: 'loss' }],
    true,
  );
  const a = await open();
  const s = await runSocraticTurn({ ...standard, message: claim });
  expect(a.text).toBe(
    withSocraticOpening(s.blocks!.join('\n\n'), false, { start: 'correction' }),
  );
  expect(a.text).toContain(correction);
  expect(a.state?.session?.card?.correctionCheck).toBeDefined();
  const next = await open('A loss decreases my balance.', a.state);
  expect(next.state?.completed).toContainEqual({
    key: 'loss',
    outcome: 'explained',
  });
  expect(next.state?.session?.card).toBeUndefined();
  expect(next.state?.key).not.toBe('loss');
});
it('L32 L33 resumes the interrupted step outside the planned order and rejects its previous hint', async () => {
  const oldHint = 'Which condition supports the claim?';
  const { open } = fixture(
    [{ kind: 'correct', evidence: 'loss', resolved: true }],
    false,
    [{ question: oldHint }, { question: oldHint }],
  );
  const first = await open();
  const result = await open('A loss decreases my balance.', {
    ...first.state!,
    route: ['task', 'synthesis'],
    asked: [oldHint],
    session: { ...first.state!.session!, resumeGoal: 'reasoning' },
  });
  expect(result.state?.key).toBe('reasoning');
  expect(result.state?.session?.resumeGoal).toBeUndefined();
  expect(result.text).not.toContain(oldHint);
  expect(result.state?.completed).not.toContainEqual(
    expect.objectContaining({ key: 'reasoning' }),
  );
});
it('V10 V28 V33 closes a completed synthesis after the final correction without starting it again', async () => {
  const { open } = fixture([
    { kind: 'correct', evidence: 'lower', resolved: true },
  ]);
  const first = await open();
  const closed = await open('lower', {
    ...first.state!,
    route: ['synthesis'],
    completed: [{ key: 'synthesis', outcome: 'explained' }],
  });
  expect(closed.status).toBe('completed');
  expect(closed.completion).toBe('explained');
  expect(closed.text).toContain(qa.answerMd);
  expect(closed.text).not.toContain('?');
});
it('S17 S18 S22 retains pending state on invalid output, recap, pause and resume', async () => {
  const { open } = fixture([{}]);
  const initial = await open();
  const invalid = await open('maybe', initial.state);
  expect(invalid.state?.session?.card).toEqual(initial.state?.session?.card);
  const recap = await open('recap', invalid.state);
  expect(recap.text).toContain(qa.question);
  const paused = await open('stop', recap.state);
  expect(paused.state?.session?.paused).toBe(true);
  const resumed = await open('resume', paused.state);
  expect(resumed.text).toBe(qa.question);
  expect(resumed.state?.session?.card).toEqual(initial.state?.session?.card);
  const continued = await open('Continue', paused.state);
  expect(continued.text).toBe(qa.question);
  expect(continued.state?.session?.paused).toBe(false);
});
it('S19 A17 verifies a temporary concept against course material, excludes test pages and restores the pending question', async () => {
  const { open, calls } = fixture([
    {
      kind: 'ask',
      question: 'What observation would indicate reproductive success?',
    },
    { kind: 'none' },
    {
      kind: 'correct',
      evidence: 'offspring',
      resolved: true,
      explanation: 'Fitness measures expected reproductive success.',
      source: 'expected reproductive success',
    },
  ]);
  const initial = await open();
  const detour = await open('What is fitness?', initial.state);
  expect(detour.state?.session?.guidance).toBeDefined();
  expect(calls[0].messages[1].content).not.toContain('2/3');
  expect(calls[0].messages[1].content).not.toContain('legacy secret');
  const back = await open('The number of offspring.', detour.state);
  expect(back.text).toContain(qa.question);
  expect(back.state?.session?.card).toEqual(initial.state?.session?.card);
});
it('A17 prefers the published definition, never a different answer, and returns to the hinted card', async () => {
  const { open, calls, pack, standard } = fixture([
    { kind: 'hint', hint: 'What direction?' },
    { kind: 'ask', question: '哪些事件有可能发生？' },
  ]);
  const stream = standard.provider.stream.bind(standard.provider);
  standard.provider.stream = async function* (options) {
    if (options.messages[0].content.startsWith('Translate published')) {
      yield options.messages[1].content.includes('What direction?')
        ? '会往哪个方向变化？'
        : '没关系，我们把这一步拆小一点。';
      return;
    }
    yield* stream(options);
  };
  Object.assign(pack.misunderstandings[0], {
    definitions: [
      { id: 'p', name: '概率', answerMd: '概率描述事件发生的可能性。' },
    ],
  });
  const initial = await open();
  const hint = await open('hint', initial.state);
  const detour = await open('概率是什么？', hint.state);
  expect(calls[1].messages[1].content).toContain('概率描述事件发生的可能性');
  const back = await open('回到原题', detour.state);
  expect(back.text).toContain('会往哪个方向变化？');
  expect(back.state?.hint).toBe(hint.text);
  expect(back.state?.session?.firstAttempt).toBe('hint');
  expect(back.state?.session?.card).toEqual(hint.state?.session?.card);
});
it('S11 S12 checks both contributions and uses the shared prompt', async () => {
  const { open, calls } = fixture([
    { kind: 'partial', evidence: 'lower', hint: 'What direction?' },
    { kind: 'correct', evidence: 'loss', resolved: true },
  ]);
  const first = await open();
  const hint = await open('lower', first.state);
  const next = await open('because of the loss', hint.state);
  expect(next.text).toContain(qa.answerMd);
  expect(next.text).not.toContain(qa.question);
  expect(calls[1].messages[0].content).toContain(prompts.modePrompt);
  expect(calls[1].messages[1].content).toContain('"firstAttempt":"lower"');
  expect(next.state?.completed).toContainEqual({
    key: 'loss',
    outcome: 'prompted',
  });
});
it('V08 V13 V27 answers the condition request after a single assist without grading it as wrong', async () => {
  const message = 'Could you give me the conditions?';
  const { open } = fixture([
    {
      kind: 'incorrect',
      evidence: 'higher',
      hint: 'Which direction does a loss move the balance?',
    },
    { kind: 'new_topic', evidence: message, resolved: true },
  ]);
  const first = await open();
  const hint = await open('higher', first.state);
  expect(hint.text).not.toContain(qa.answerMd);
  const closed = await open(message, hint.state);
  expect(closed.text).toContain('given conditions');
  expect(closed.text).toContain(qa.answerMd);
  expect(closed.text).not.toMatch(/incorrect|not quite right/iu);
  expect(closed.state?.completed).toContainEqual({
    key: 'loss',
    outcome: 'explained',
  });
});

it('S12 keeps conflicting claims visible to the judge and does not grant credit after an incorrect verdict', async () => {
  const { calls, open } = fixture([
    { kind: 'partial', evidence: 'lower', hint: 'What is the sign?' },
    { kind: 'incorrect', evidence: 'higher' },
  ]);
  const start = await open();
  const hinted = await open('lower', start.state);
  const next = await open('It is also higher.', hinted.state);
  expect(calls[1].messages[0].content).toContain(
    'without accepting contradictions',
  );
  expect(calls[1].messages[1].content).toContain('"firstAttempt":"lower"');
  expect(next.state?.session?.support).toBe('explained');
  expect(next.state?.completed).toEqual([]);
});
it('K07 A14 does not promote previous difficulties to a claim and preserves an old hinted question', async () => {
  const { service } = fixture();
  const start = await service.tutor({
    ...request,
    answer: '50%',
    previousDifficulty: claim,
  });
  expect(start.state?.key).toBe('basis');
  expect(start.state?.session?.card).toBeUndefined();
  const state = {
    key: 'loss',
    question: qa.question,
    followUpId: qa.id,
    returns: [],
    completed: [],
    prompted: true,
    firstAttempt: 'lower',
    hint: 'Which sign?',
  };
  const next = await service.tutor({
    ...request,
    dialogueVersion: undefined,
    state,
    message: 'hint',
  });
  expect(next.text).toContain(qa.answerMd);
  expect(next.state?.session).toBeUndefined();
});
it('E01 E04 skips a leading teacher question without rewriting the published card', async () => {
  const { open, pack } = fixture();
  pack.misunderstandings[0].questions.unshift({
    ...qa,
    id: 'leading',
    question: 'Given that the balance decreases, which sign do you use?',
  });
  const before = structuredClone(pack);
  const result = await open();
  expect(result.text).toBe(qa.question);
  expect(result.state?.followUpId).toBe(qa.id);
  expect(pack).toEqual(before);
});
it('does not disclose a correction containing a later answer', async () => {
  const { open, pack } = fixture([], true);
  pack.misunderstandings[0].answerMd = 'The final ratio is 2/3.';
  const reply = await open();
  expect(reply.text).not.toContain('2/3');
  expect(reply.state?.key).toBe('basis');
});
it('S10 S18 protects hinted attempts and does not grade a model-recognised pause', async () => {
  const { open } = fixture([
    { kind: 'direct', hint: 'Which way does it move?' },
    { kind: 'stop' },
  ]);
  const first = await open();
  const hint = await open('What is the answer?', first.state);
  expect(hint.state?.prompted).toBe(true);
  const paused = await open('Let us leave it here for today.', hint.state);
  expect(paused.state?.session?.paused).toBe(true);
  expect(paused.state?.completed).toEqual([]);
  const resumed = await open('resume', paused.state);
  expect(resumed.text).toBe(hint.text);
});
it('S20 S21 S23 S24 generates only verified practice without any misconception, preserves the original hint and rejects duplicates', async () => {
  const evidence = 'Fitness is expected reproductive success.';
  const exercise = {
    question: 'What does fitness measure?',
    source: 0,
    evidence,
  };
  const { open, pack } = fixture([
    exercise,
    { supported: true, answer: 'Reproductive success', evidence },
    exercise,
    {
      ...exercise,
      question: 'What happens later?',
      evidence: 'invented material',
    },
  ]);
  pack.misunderstandings.length = 0;
  const initial = {
    key: 'task',
    question,
    returns: [],
    completed: [],
    prompted: true,
    hint: 'Which sign?',
    session: { version: 2 as const },
  };
  const ask = await open('more practice', initial);
  expect(ask.text).toBe(exercise.question);
  expect(ask.state?.session?.card?.practice?.kind).toBe('question');
  const back = await open('resume', ask.state);
  expect(back.state).toMatchObject({
    question,
    prompted: true,
    hint: initial.hint,
  });
  const duplicate = await open('more practice', back.state);
  expect(duplicate.text).not.toContain(exercise.question);
  expect(duplicate.text).toContain(initial.hint);
  const unsupported = await open('more practice', duplicate.state);
  expect(unsupported.text).not.toContain('What happens later?');
  expect(unsupported.state?.session?.card).toBeUndefined();
});
it.each([
  ['The probability weights each change', 'synthesis'],
  ['Fabricated quote', 'reasoning'],
])(
  'K08 only skips another goal proved in the same contribution (%s)',
  async (additionalQuote, next) => {
    const learnerQuote = 'Losses reduce the total';
    const answer = await applicationDialogue(
      {
        ...request,
        teaching: undefined,
        assessment: undefined,
        message: learnerQuote + '. The probability weights each change.',
        state: {
          key: 'task',
          question,
          returns: [],
          completed: [],
          prompted: false,
          route: ['task', 'reasoning', 'synthesis'],
          session: { version: 2 },
        },
      },
      'Losses reduce the total. The probability weights each change.',
      undefined,
      [],
      [],
      () =>
        Promise.resolve({
          verdict: 'correct',
          learnerQuote,
          additionalGoal: 'reasoning',
          additionalQuote,
          question: 'Which condition matters here?',
        }),
    );
    expect(answer.state?.key).toBe(next);
  },
);
it('local HTTP smoke: roll back new starts to v1, resume a v2 hinted question and keep the same attempt', async () => {
  const { service } = fixture([
    { kind: 'hint', hint: 'Which direction?' },
    { kind: 'correct', evidence: 'lower', resolved: true },
  ]);
  const module = await Test.createTestingModule({
    controllers: [ApplicationAssessmentController],
    providers: [{ provide: ApplicationAssessmentService, useValue: service }],
  }).compile();
  const app = module.createNestApplication();
  configureApp(app);
  await app.init();
  try {
    const body = {
      ...request,
      evaluationId: 'ba869fca-ba6a-4506-b6ad-8470e09e67f1',
    };
    const post = (value: object, path = '') =>
      http(app.getHttpServer() as App)
        .post('/api/user/ai/application-assessment/tutor' + path)
        .send(value);
    const start = await post(body).expect(201);
    const state = (start.body as { state: ApplicationTutorDto['state'] }).state;
    expect(state?.session?.version).toBe(2);
    const hint = await post({ ...body, state, message: 'hint' }).expect(201);
    const pending = (hint.body as { state: ApplicationTutorDto['state'] })
      .state;
    expect(pending?.prompted).toBe(true);
    const old = await post({ ...body, dialogueVersion: undefined }).expect(201);
    expect(old.body).not.toHaveProperty('state.session');
    const resumed = await post(
      { ...body, state: pending, message: 'lower' },
      '/stream',
    ).expect(201);
    expect(resumed.text).toContain('"outcome":"prompted"');
    expect(resumed.text).toContain('"done":true');
    await post({ ...body, dialogueVersion: 'bad' }).expect(400);
  } finally {
    await app.close();
  }
});
it.each(['Someone said ' + claim, 'I disagree with this: ' + claim])(
  'S02 S03 rejects a false match of a reported or disputed claim %s',
  async (message) => {
    const { standard, service } = fixture(
      [{ kind: 'match', evidence: claim, cardId: 'loss', depth: 'low' }],
      false,
      [{ match: 'loss', evidence: claim, depth: 'low' }],
    );
    const s = await runSocraticTurn({ ...standard, message });
    const a = await service.tutor({ ...request, answer: message });
    expect(s.state).toBeUndefined();
    expect(a.state?.session?.card).toBeUndefined();
  },
);
it.each(['low', 'medium', 'high'] as const)(
  'S04 S05 checks the original Chinese evidence for the same %s teacher question',
  async (depth) => {
    const message = '我觉得损失一定是正的。';
    const { standard, service, pack } = fixture(
      [
        {
          kind: 'match',
          evidence: message,
          cardId: 'loss',
          depth,
          ...assertedMistake(message),
        },
      ],
      false,
      [
        {
          match: 'loss',
          evidence: message,
          depth,
          ...assertedMistake(message),
        },
      ],
    );
    const item = {
      ...qa,
      id: 'loss-' + depth,
      depth,
      question: 'How would you check the ' + depth + ' case?',
    };
    Object.assign(pack.misunderstandings[0], { questions: [item] });
    const s = await runSocraticTurn({
      ...standard,
      message,
      candidateIds: ['loss'],
    });
    const a = await service.tutor({
      ...request,
      answer: message,
      assessment: undefined,
    });
    expect(s.state?.questionId).toBe(item.id);
    expect(a.state?.session?.card?.questionId).toBe(item.id);
  },
);
it('S08 S15 A09 returns through two prerequisites without losing the original explanation', async () => {
  const miss = { kind: 'insufficient', hint: 'What direction?' };
  const correct = { kind: 'correct', evidence: 'lower', resolved: true };
  const { pack, open } = fixture([
    miss,
    miss,
    miss,
    miss,
    correct,
    correct,
    correct,
  ]);
  Object.assign(pack.misunderstandings[1], { parentId: 'root' });
  pack.misunderstandings.push({
    ...child,
    id: 'root',
    description: 'Every change has the same direction.',
    questions: [{ ...qa, id: 'root-q', question: 'What is a change?' }],
  });
  let turn = await open();
  for (const expected of ['loss', 'sign', 'sign', 'root', 'sign', 'loss']) {
    turn = await open(
      (expected === 'loss' && turn.state?.session?.card?.cardId === 'sign') ||
        turn.state?.session?.card?.cardId === 'root'
        ? 'lower'
        : 'hint',
      turn.state,
    );
    expect(turn.state?.session?.card?.cardId).toBe(expected);
  }
  const final = await open('lower', turn.state);
  expect(final.state?.completed).toContainEqual({
    key: 'loss',
    outcome: 'explained',
  });
});
it('S16 evaluates the current answer before an unrelated new claim', async () => {
  const { open, pack } = fixture([
    {
      kind: 'correct',
      evidence: 'lower',
      nextEvidence: 'Weights never matter',
      ...assertedMistake('Weights never matter'),
      cardId: 'weight',
      depth: 'low',
    },
  ]);
  pack.misunderstandings.push({
    ...child,
    id: 'weight',
    name: 'Weight',
    description: 'Weights never matter',
    questions: [
      {
        ...qa,
        id: 'weight-q',
        question: 'How do probabilities affect the total?',
      },
    ],
  });
  const start = await open();
  const result = await open('It is lower. Weights never matter', start.state);
  expect(result.text).toMatch(/^Correct\./);
  expect(result.state?.session?.card?.questionId).toBe('weight-q');
});
it('A15 only uses the bound published solution after completion without a knowledge release', async () => {
  const { standard, knowledge, calls, reference } = fixture([
    { kind: 'ask', question: 'Which sign would apply?' },
  ]);
  const ask = (complete: boolean) =>
    assessmentSocratic(
      {
        ...request,
        courseVersionId: 'bound-v1',
        lessonId: 'lesson',
        releaseId: null,
        message: 'What is a loss?',
        state: {
          key: 'task',
          question,
          returns: [],
          completed: [],
          prompted: false,
          session: { version: 2, learning: complete ? 'explained' : undefined },
        },
      },
      {
        ...standard,
        knowledge,
        reference,
        candidates: [],
        decision: {},
        signal: new AbortController().signal,
      },
    ).intercept();
  expect((await ask(false))?.text).not.toContain(reference);
  expect(calls).toHaveLength(0);
  const next = await ask(true);
  expect(next?.text).toMatch(/^Which sign would apply\?$/u);
  expect(next?.state?.session?.guidance?.question).toBe(
    'Which sign would apply?',
  );
  expect(calls[0].messages[1].content).toContain('Weight the signed change');
});
it('A20 undo cannot restore independent credit and regenerating a hint cannot change the grading key', async () => {
  const { service, open } = fixture([
    { kind: 'hint', hint: 'Which direction?' },
    { question: 'Which way would it move?' },
    { kind: 'correct', evidence: 'lower', resolved: true },
  ]);
  const start = await open();
  const hint = await open('hint', start.state);
  const revised = await service.tutor({
    ...request,
    state: hint.state,
    regenerate: hint.text,
  });
  expect(revised.text).toBe(
    'Let’s break this into a smaller step.\n\nWhich way would it move?',
  );
  expect(revised.state?.session?.card).toEqual(hint.state?.session?.card);
  const replay = await service.tutor({
    ...request,
    state: start.state,
    message: 'lower',
    seen: ['loss'],
  });
  expect(replay.state?.completed).toContainEqual({
    key: 'loss',
    outcome: 'prompted',
  });
});
it.each([
  ['再给我一道类似的题', 'practice'],
  ['我今天不想继续了', 'stop'],
  ['总结并结束', 'summary_stop'],
  ['总结一下', 'summary'],
  ['回到原题', 'resume'],
  ['What is fitness?', 'new_topic'],
])('recognises %s', (message, kind) =>
  expect(conversationIntent(message)).toBe(kind),
);
