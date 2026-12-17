import { assertedMistake } from './student-response.fixture';
import type {
  SocraticDepth,
  SocraticMisunderstanding,
  SocraticPackage,
} from '../../ks/contract/socratic-package';
import type { LlmProvider } from '../providers/llm-provider.interface';
import { runSocraticTurn, type SocraticState } from './socratic-dialogue';
import { gradeSimpleFraction, rememberPractice } from './socratic-practice';
import { readSocraticTrace, writeSocraticTrace } from './socratic-trace';

function card(id: string, parentId?: string): SocraticMisunderstanding {
  return {
    id,
    parentId,
    name: id,
    description: `Common issue with ${id}`,
    answerMd: `**Published correction for ${id}.**`,
    definitions: [
      {
        id: 'trajectory',
        name: 'Trajectory',
        answerMd: 'A trajectory is a curve in state space.',
        sourcePageId: 'lesson',
      },
    ],
    questions: ['low', 'low', 'medium', 'high'].map((depth, index) => ({
      id: `${id}-${index}`,
      depth: depth as SocraticDepth,
      question: `What is the answer to ${id} question ${index}?`,
      answerMd: `Published ${id} answer ${index}.`,
    })),
  };
}

const child = card('trajectory-speed', 'trajectory');
const parent = card('trajectory');
const pack: SocraticPackage = {
  version: 1,
  misunderstandings: [child, parent],
  references: [],
};
const scope = {
  owner: 'learner:a',
  conversationId: 'chat',
  courseId: 'course',
  releaseId: 'r1',
  question: 'q',
  answer: 'a',
};

describe('Epicureanism published misconception example', () => {
  const statement = '只要把 photo.png 改成 photo.jpg，它就是 JPEG 了。';
  const extension = {
    ...card('extension'),
    name: '改扩展名就能转换文件格式',
    description: `学生以为更改后缀会转换格式，例如「${statement}」`,
    answerMd: '改扩展名只会改变文件名。',
    questions: [
      {
        id: 'extension-low',
        depth: 'low' as const,
        question: '图片的数据编码变了吗？',
        answerMd: '编码没有改变。',
      },
    ],
  };

  function replay(message: string, cards = [extension], state?: SocraticState) {
    const stream = jest.fn(async function* () {
      if (message !== statement.slice(0, -1))
        throw new Error('Classifier unavailable');
      yield await Promise.resolve(
        JSON.stringify({
          kind: 'match',
          depth: 'low',
          cardId: extension.id,
          evidence: message,
          ...assertedMistake(message),
        }),
      );
    });
    const result = runSocraticTurn({
      pack: { ...pack, misunderstandings: cards },
      message,
      topic: '什么是 Token？',
      locale: 'zh-CN',
      pages: [],
      state,
      provider: { name: 'fake', stream },
      runtime: { model: 'fake', apiKey: '', baseUrl: '' },
    });
    return { result, stream };
  }

  it('opens a low question without revealing the correction for a unique statement', async () => {
    const { result, stream } = replay(statement.replace('。', ''));
    await expect(result).resolves.toMatchObject({
      blocks: [extension.questions[0].question],
      state: { cardId: extension.id, questionId: 'extension-low' },
      log: { action: 'matched' },
    });
    expect(stream).toHaveBeenCalledTimes(1);
    expect((await replay(statement).result).blocks).toBeUndefined();
  });

  it.each([
    `${statement.slice(0, -1)}？`,
    `有人说「${statement}」这是真的吗？`,
  ])(
    'uses semantic classification for a question or attributed quote %s',
    async (message) => {
      const { result, stream } = replay(message);
      expect((await result).blocks).toBeUndefined();
      expect(stream).toHaveBeenCalledTimes(1);
    },
  );

  it('leaves duplicate examples and pending answers to the classifier', async () => {
    const duplicate = replay(statement, [
      extension,
      { ...extension, id: 'other' },
    ]);
    expect((await duplicate.result).blocks).toBeUndefined();
    expect(duplicate.stream).toHaveBeenCalledTimes(1);
    const state = {
      cardId: extension.id,
      questionId: 'extension-low',
      lowMisses: 0,
      answered: [],
    };
    const pending = replay(statement, [extension], state);
    expect((await pending.result).state).toEqual(state);
    expect(pending.stream).toHaveBeenCalledTimes(1);
  });

  it('grades a fenced decision using the configured classifier reasoning policy', async () => {
    const message = '编码没变，文件还是 PNG。';
    const stream = jest.fn(
      // The fixture emits a precomputed response in the provider stream format.
      // eslint-disable-next-line @typescript-eslint/require-await
      async function* () {
        yield '```json\n' +
          JSON.stringify({ kind: 'correct', evidence: message }) +
          '\n```';
      },
    );
    const result = await runSocraticTurn({
      pack: { ...pack, misunderstandings: [extension] },
      message,
      topic: statement,
      locale: 'zh-CN',
      pages: [],
      state: {
        cardId: extension.id,
        questionId: 'extension-low',
        lowMisses: 0,
        answered: [],
      },
      provider: { name: 'fake', stream },
      runtime: { model: 'google/gemini-3.5-flash', apiKey: '', baseUrl: '' },
    });
    expect(stream).toHaveBeenCalledWith(
      expect.objectContaining({
        reasoningEffort: 'minimal',
        maxOutputTokens: 1024,
      }),
    );
    expect(result.log).toMatchObject({
      decision: 'correct',
      action: 'concluded',
    });
    expect(result.blocks).toEqual([
      '答对了。',
      extension.questions[0].answerMd,
      extension.answerMd,
    ]);
  });
});

describe('misunderstandings without Professor Q&A', () => {
  const claim = '只要把 photo.png 改成 photo.jpg，它就是 JPEG 了。';
  const correction = '**修改扩展名只会改变文件名。**';
  const evidence = '文件格式取决于数据编码，转换格式需要重新编码。';
  const question = '如果要把这张图真正转换成 JPEG，文件内部需要发生什么变化？';
  const entry: SocraticMisunderstanding = {
    ...card('extension'),
    name: '文件名与格式',
    questions: [],
    description: `例如「${claim}」`,
    answerMd: correction,
    definitions: [{ id: 'encoding', name: '编码', answerMd: evidence }],
  };
  const active = { ...pack, misunderstandings: [entry] };
  const generated = { question, source: 1, evidence };
  const verified = { supported: true, answer: '需要重新编码。', evidence };
  function replay(
    message: string,
    replies: unknown[],
    state?: SocraticState,
    selected = entry,
    guidance?: { goal: string; question: string },
  ) {
    const calls: string[] = [];
    const result = runSocraticTurn({
      pack: { ...active, misunderstandings: [selected] },
      state,
      guidance,
      message,
      topic: '',
      locale: 'zh-CN',
      pages: [],
      provider: {
        name: 'fake',
        // eslint-disable-next-line @typescript-eslint/require-await
        async *stream(options) {
          calls.push(options.messages[1].content);
          if (
            !state?.questionId &&
            message === claim &&
            options.messages[0].content.includes('You classify a Socratic')
          )
            yield JSON.stringify({
              kind: 'match',
              depth: 'low',
              cardId: selected.id,
              evidence: message,
              ...assertedMistake(message),
            });
          else yield JSON.stringify(replies.shift() ?? {});
        },
      },
      runtime: { model: 'fake', apiKey: '', baseUrl: '' },
    });
    return { result, calls };
  }

  it('shows the published correction, then grades a new question with its own source and attempts', async () => {
    const start = replay(claim, [generated, verified]);
    const opened = await start.result;
    expect(opened.blocks).toEqual([correction, question]);
    expect(start.calls[0]).toContain(claim);
    expect(opened.state?.questionId).toMatch(/^correction:/);
    expect(opened.state?.clarified).toBe(false);
    expect(opened.state?.firstAttempt).toBeUndefined();
    const token = writeSocraticTrace(opened.state!, scope);
    const state = readSocraticTrace(token, scope);
    expect(state).toEqual(opened.state);
    expect(JSON.stringify(state)).not.toContain(evidence);
    expect(
      readSocraticTrace(token, { ...scope, releaseId: 'r2' }),
    ).toBeUndefined();
    const guess = '修改图标。';
    const hint = '图片查看器读取的是文件的哪一部分？';
    const attempt = replay(
      guess,
      [{ kind: 'incorrect', evidence: guess, hint }],
      state,
    );
    const prompted = await attempt.result;
    expect(attempt.calls).toHaveLength(1);
    expect(JSON.parse(attempt.calls[0]) as unknown).toMatchObject({
      pending: {
        question,
        professorAnswer: evidence,
        prompted: false,
        correctionCheck: true,
      },
    });
    expect(prompted.blocks).toEqual([hint]);
    expect(prompted.blocks?.join('')).not.toContain(guess);
    expect(prompted.state?.questionId).toBe(state?.questionId);
    const recap = await replay(
      '总结一下',
      [{ kind: 'summary' }],
      prompted.state,
    ).result;
    expect(recap.blocks?.join('')).toContain(question);
    expect(recap.blocks?.join('')).not.toContain(evidence);
    const last = await replay(
      guess,
      [{ kind: 'incorrect', evidence: guess }],
      recap.state,
    ).result;
    expect(last.blocks).toEqual([evidence]);
    expect(last.log.outcome).toBe('explained');
    expect(last.state).toBeUndefined();
    const correct = await replay(
      '重新编码',
      [
        {
          kind: 'correct',
          evidence: '重新编码',
          explanation: '非常好！ [1]',
          source: evidence,
        },
      ],
      state,
    ).result;
    expect(correct.blocks).toEqual(['答对了。', evidence]);
    expect(correct.log.outcome).toBe('independent');
    expect(correct.state).toBeUndefined();
  });

  it.each([
    [
      { ...generated, evidence: '没有出现在任何已发布资料里的编造内容。' },
      verified,
    ],
    [generated, { supported: false }],
    [{ ...generated, question: '先改后缀？再重新编码？' }, verified],
    [{}, {}],
  ])(
    'narrows an unverified check to the correction itself (%#)',
    async (draft, check) => {
      const opened = await replay(claim, [draft, check]).result;
      expect(opened.blocks).toEqual([
        correction,
        expect.stringContaining('编码'),
      ]);
      expect(opened.state?.correctionCheck?.source).toBe('contrast');
      expect(opened.blocks?.[1]).not.toBe(question);
    },
  );

  it.each([
    '不知道',
    '能给我提示吗？',
    '有人说改名就是 JPEG。',
    '改名就是 JPEG 吗？',
  ])(
    'does not reveal the correction for a non-claim even on a spurious match: %s',
    async (message) => {
      const reply = replay(message, [
        { kind: 'match', cardId: entry.id, depth: 'low', evidence: message },
      ]);
      expect((await reply.result).blocks).toBeUndefined();
      expect(reply.calls).toHaveLength(1);
    },
  );

  it('closes a spent question and keeps only the next requirement across a correction', async () => {
    const guidance = {
      goal: '学'.repeat(350),
      question: '问'.repeat(236) + '？',
    };
    const long = { ...generated, question: '想'.repeat(235) + '？' };
    const opened = replay(
      '会',
      [
        {
          kind: 'match',
          cardId: entry.id,
          evidence: '会',
          ...assertedMistake('会'),
        },
      ],
      undefined,
      entry,
      guidance,
    );
    const first = await opened.result;
    expect(first.blocks?.join('')).not.toContain(correction);
    expect(first.resumeGuidance?.pendingCardId).toBe(entry.id);
    const retry = replay(
      '会',
      [
        {
          kind: 'match',
          cardId: entry.id,
          evidence: '会',
          ...assertedMistake('会'),
        },
        {
          kind: 'incorrect',
          explanation: correction,
          source: correction,
          resolved: false,
          question: '接下来怎样验证输出的编码？',
        },
        long,
        verified,
      ],
      undefined,
      entry,
      first.resumeGuidance,
    );
    const result = await retry.result;
    expect(retry.calls[1]).toContain(guidance.question);
    expect(retry.calls[2]).toContain(guidance.question);
    expect(result.blocks?.[0]).toBe(correction);
    expect(result.blocks).toHaveLength(2);
    expect(result.state?.returnTo).toMatchObject({
      goal: guidance.goal,
      question: '接下来怎样验证输出的编码？',
    });
    const hint = await replay(
      '不知道',
      [{ kind: 'insufficient' }],
      result.state,
    ).result;
    expect(hint.state?.clarified).toBe(true);
    const state = readSocraticTrace(
      writeSocraticTrace(hint.state!, scope),
      scope,
    );
    expect(state?.questionId).toBe(result.state?.questionId);
    const last = await replay('还不会', [{ kind: 'insufficient' }], state)
      .result;
    expect(last.resumeGuidance?.question).toBe('接下来怎样验证输出的编码？');
    expect(last.blocks).not.toContain(guidance.question);
  });

  it('never grades a generated question against replaced or missing source text', async () => {
    const opened = await replay(claim, [generated, verified]).result;
    const changed = replay('重新编码', [], opened.state, {
      ...entry,
      definitions: [],
    });
    expect((await changed.result).log.action).toBe('decision_unavailable');
    expect(changed.calls).toHaveLength(0);
  });

  it('uses an unused teacher question at the closest depth and distinguishes exhausted Q&A', async () => {
    const onlyHigh = { ...entry, questions: [child.questions[3]] };
    const first = await replay(claim, [], undefined, onlyHigh).result;
    expect(first.blocks).toEqual([child.questions[3].question]);
    const exhausted = replay(
      claim,
      [],
      { ...first.state!, questionId: undefined },
      onlyHigh,
    );
    expect((await exhausted.result).log.action).toBe('missing_question');
    expect((await exhausted.result).blocks).not.toContain(correction);
    expect(exhausted.calls).toHaveLength(1);
  });
});

function turn(
  kind: string,
  state?: SocraticState,
  options: {
    cardId?: string;
    depth?: SocraticDepth;
    evidence?: string;
    missing?: string;
    nextEvidence?: string;
    resolved?: boolean;
  } = {},
  activePack = pack,
) {
  const message = 'My answer in my own words.';
  const provider: LlmProvider = {
    name: 'fake',
    // The fixture emits precomputed decisions through the Provider's stream interface.
    // eslint-disable-next-line @typescript-eslint/require-await
    async *stream() {
      yield kind === 'unavailable'
        ? 'invalid JSON'
        : JSON.stringify({
            kind,
            evidence: message,
            ...options,
            ...(options.cardId &&
              assertedMistake(
                options.nextEvidence ?? options.evidence ?? message,
              )),
          });
    },
  };
  return runSocraticTurn({
    pack: activePack,
    state,
    message,
    topic: '',
    locale: 'en-GB',
    pages: [
      { id: 'lesson', title: 'State space and trajectories' },
      {
        id: 'tokens',
        title: 'Tokenisation',
        contentMd: 'A tokenizer can split one word into more than one token.',
      },
    ],
    provider,
    runtime: { model: 'fake', apiKey: '', baseUrl: '' },
  });
}

async function start(cardId = child.id, depth: SocraticDepth = 'low') {
  return turn('match', undefined, { cardId, depth });
}

it('confirms intermediate steps and concludes the misconception once', async () => {
  const first = await start();
  expect(first.blocks).toEqual([child.questions[0].question]);
  const second = await turn('correct', first.state);
  expect(second.blocks).toEqual([
    'Correct.',
    child.questions[0].answerMd,
    child.questions[2].question,
  ]);
  const third = await turn('correct', second.state);
  expect(third.blocks).toEqual([
    'Correct.',
    child.questions[2].answerMd,
    child.questions[3].question,
  ]);
  const last = await turn('correct', third.state);
  expect(last.blocks).toEqual([
    'Correct.',
    child.questions[3].answerMd,
    child.answerMd,
  ]);
  expect(last.state).toBeUndefined();
  expect(last.log.action).toBe('passed');
});

it('gives the last low answer before the parent lesson and starts a fresh parent loop', async () => {
  const first = await turn('incorrect', (await start()).state);
  expect(first.blocks).not.toContain(child.questions[0].answerMd);
  expect(first.state?.questionId).toBe(child.questions[0].id);
  const prerequisite = await turn('incorrect', first.state);
  expect(prerequisite.blocks).toEqual([
    child.questions[0].answerMd,
    'Let’s start with the prerequisite “trajectory”.',
    parent.questions[0].question,
  ]);
  expect(prerequisite.state).toMatchObject({
    cardId: parent.id,
    lowMisses: 0,
    answered: [],
  });
  const medium = await turn('correct', prerequisite.state);
  const high = await turn('correct', medium.state);
  const complete = await turn('correct', high.state);
  expect(complete.log.action).toBe('parent_passed');
  expect(complete.blocks?.at(-1)).toBe(child.questions[1].question);
  expect(complete.state).toMatchObject({ cardId: child.id, clarified: false });
});

it('preserves a pending question on recap, combines attempts and ends without unrelated practice', async () => {
  const first = await start();
  const hint = await turn('partial', first.state);
  const summary = await turn('summary', hint.state);
  expect(summary.state).toEqual(hint.state);
  expect(summary.blocks?.join(' ')).not.toContain(child.answerMd);
  const next = await turn('correct', summary.state);
  expect(next.log.outcome).toBe('prompted');
  const recap = await turn('summary_stop', next.state);
  expect(recap.blocks?.join(' ')).toContain(child.questions[0].answerMd);
  expect(recap.blocks?.join(' ')).not.toContain(child.questions[2].answerMd);
  expect(recap.state).toBeUndefined();
  const last = await turn('direct', (await turn('hint', next.state)).state, {
    resolved: true,
  });
  expect(last.blocks).toContain(child.questions[2].answerMd);
  expect(last.log).toMatchObject({ action: 'concluded', outcome: 'explained' });
  expect(last.state).toBeUndefined();
});

it('returns through two prerequisites even without definitions or follow-up QA', async () => {
  const root = { ...card('root'), definitions: [], questions: [] };
  const middle = { ...parent, parentId: root.id };
  const active = { ...pack, misunderstandings: [child, middle, root] };
  const answer = (kind: string, state?: SocraticState) =>
    turn(kind, state, {}, active);
  const missTwice = async (state?: SocraticState) =>
    answer('insufficient', (await answer('hint', state)).state);
  const a = await missTwice((await start()).state);
  const b = await missTwice(a.state);
  expect(b.state?.cardId).toBe(root.id);
  expect(b.blocks).not.toContain(root.answerMd);
  const back = await answer('correct', b.state);
  expect(back.state?.cardId).toBe(middle.id);
  const last = await turn('correct', back.state, { resolved: true }, active);
  expect(last.state?.cardId).toBe(child.id);
  expect(last.state?.clarified).toBe(false);
});

it('can start a different related exercise after passing high', async () => {
  const other = card('other');
  const first = await start(child.id, 'high');
  const next = await turn(
    'correct',
    first.state,
    { cardId: other.id, depth: 'low', nextEvidence: 'in my own words' },
    { ...pack, misunderstandings: [...pack.misunderstandings, other] },
  );
  expect(next.blocks).toEqual([
    'Correct.',
    child.questions[3].answerMd,
    other.questions[0].question,
  ]);
  expect(next.log.action).toBe('passed_then_matched');
});

it('corrects a separate explicit misunderstanding without Q&A after a teacher question', async () => {
  const other = { ...card('other'), questions: [], definitions: [] };
  const first = await start(child.id, 'high');
  const next = await turn(
    'correct',
    first.state,
    { cardId: other.id, depth: 'low', nextEvidence: 'in my own words' },
    { ...pack, misunderstandings: [...pack.misunderstandings, other] },
  );
  expect(next.blocks?.slice(0, 3)).toEqual([
    'Correct.',
    child.questions[3].answerMd,
    other.answerMd,
  ]);
  expect(next.blocks?.[3]).toContain('other');
  expect(next.state?.cardId).toBe(other.id);
  expect(next.state?.clarified).toBe(false);
});

it('recommends the linked published course material when the root is still unclear', async () => {
  const first = await turn('incorrect', (await start(parent.id)).state);
  const last = await turn('incorrect', first.state);
  expect(last.blocks?.[0]).toBe(parent.questions[0].answerMd);
  expect(last.blocks?.[1]).toContain(
    '“Trajectory” in “State space and trajectories”',
  );
  expect(last.state).toBeUndefined();
});

it('lowers the difficulty after a wrong answer and closes when the requested depth is exhausted', async () => {
  const highHint = await turn(
    'incorrect',
    (await start(child.id, 'high')).state,
  );
  const medium = await turn('incorrect', highHint.state);
  expect(medium.log.nextDepth).toBe('medium');
  const mediumHint = await turn('incorrect', medium.state);
  const low = await turn('incorrect', mediumHint.state);
  expect(low.log.nextDepth).toBe('low');
  const exhausted = await turn('correct', low.state);
  expect(exhausted.log.action).toBe('concluded');
  expect(exhausted.state).toBeUndefined();
  expect(exhausted.blocks).toEqual([
    'Correct.',
    child.questions[0].answerMd,
    child.answerMd,
  ]);
});

describe('independent practice after a correct answer', () => {
  const source = { ...child, questions: [child.questions[0]] };
  const alternate = {
    ...card('token'),
    definitions: [{ id: 'token', name: 'Token', sourcePageId: 'tokens' }],
  };
  const reused = {
    ...card('duplicate'),
    questions: [
      { ...parent.questions[0], id: 'new-id' },
      { ...parent.questions[1] },
    ],
  };
  const current = {
    cardId: source.id,
    furtherPractice: true,
    questionId: source.questions[0].id,
    answered: [],
    lowMisses: 0,
  };
  const publication = {
    ...pack,
    misunderstandings: [
      source,
      parent,
      reused,
      {
        ...card('fraction'),
        definitions: [{ id: 'fraction', name: 'Fraction' }],
      },
      alternate,
    ],
  };

  it('avoids repeating the approved answer, excludes prerequisite question copies, and grades the next question separately', async () => {
    const first = await turn('correct', current, {}, publication);
    expect(first.blocks?.[0]).toBe('Correct.');
    expect(first.blocks).toContain(source.questions[0].answerMd);
    expect(first.blocks?.join(' ')).not.toMatch(/review|prerequisite/);
    expect(first.log).toMatchObject({
      action: 'missing_question',
      practiceSource: 'approved',
    });
    expect(first.state).toMatchObject({
      cardId: source.id,
      practice: { kind: 'question', exercise: { cardId: alternate.id } },
    });
    const question = alternate.questions.find(
      (item) => item.id === first.log.nextQuestionId,
    );
    expect(first.blocks?.at(-1)).toBe(question?.question);
    const token = writeSocraticTrace(first.state!, scope);
    const next = await turn(
      'incorrect',
      readSocraticTrace(token, scope),
      {},
      publication,
    );
    expect(next.blocks).not.toContain(question?.answerMd);
    expect(next.log).toMatchObject({
      action: 'practice_clarify',
      cardId: alternate.id,
    });
    expect(next.state?.clarified).toBe(true);
    const explained = await turn('partial', next.state, {}, publication);
    expect(explained.blocks).toContain(question?.answerMd);
    expect(next.state?.lowMisses).toBe(0);
  });

  it('accepts a previously displayed legacy choice without creating a new menu', async () => {
    const chosen = await runSocraticTurn({
      pack: publication,
      state: {
        ...current,
        questionId: undefined,
        practice: { kind: 'choice', choices: ['different', 'end'] },
      },
      message: '1',
      topic: '',
      locale: 'en-GB',
      pages: [
        {
          id: 'tokens',
          title: 'Tokenisation',
          contentMd: 'Words may split into several tokens.',
        },
      ],
      provider: {
        name: 'unused',
        stream: jest.fn(() => {
          throw new Error('A menu choice is handled locally');
        }),
      },
      runtime: { model: 'fake', apiKey: '', baseUrl: '' },
    });
    expect(chosen.log.nextQuestionId).toBeDefined();
    expect(chosen.state?.practice?.kind).toBe('question');
  });

  it('uses the published passage for a generated question and rejects invented evidence', async () => {
    const message = 'My learner response';
    const evidence = 'A tokenizer can split one word into more than one token.';
    const generated = {
      question: 'Can a word become multiple tokens?',
      source: 0,
      evidence,
    };
    const runtime = { model: 'fake', apiKey: '', baseUrl: '' };
    const available = { ...pack, misunderstandings: [source, parent] };
    const pages = [
      { id: 'tokens', title: 'Tokenisation', contentMd: evidence },
    ];
    function provider(response: unknown, supported = true): LlmProvider {
      return {
        name: 'fake',
        // The fixture returns a fixed decision for each provider operation.
        // eslint-disable-next-line @typescript-eslint/require-await
        async *stream(options) {
          yield JSON.stringify(
            options.messages[0].content.startsWith('Write one independent')
              ? response
              : options.messages[0].content.startsWith('Verify one independent')
                ? { supported, answer: 'Yes', evidence }
                : { kind: 'correct', evidence: message },
          );
        },
      };
    }
    const input = {
      pack: available,
      state: current,
      message,
      topic: '',
      locale: 'en-GB' as const,
      pages,
      runtime,
    };
    const first = await runSocraticTurn({
      ...input,
      provider: provider(generated),
    });
    expect(first.blocks?.at(-1)).toBe(generated.question);
    expect(first.log).toMatchObject({
      practiceSource: 'course',
      practicePage: 'Tokenisation',
    });
    const token = writeSocraticTrace(first.state!, scope);
    expect(JSON.stringify(readSocraticTrace(token, scope))).not.toContain(
      evidence,
    );
    const next = await runSocraticTurn({
      ...input,
      state: readSocraticTrace(token, scope),
      provider: provider(generated),
    });
    expect(next.blocks?.[0]).toBe('Correct.');
    expect(next.blocks).toContain(evidence);
    const invalid = await runSocraticTurn({
      ...input,
      provider: provider({
        ...generated,
        evidence: 'Text absent from the published course.',
      }),
    });
    expect(invalid.state).toBeUndefined();
    expect(invalid.blocks).toContain(source.questions[0].answerMd);
    expect(invalid.blocks).not.toContain(generated.question);

    const unsupported = {
      ...generated,
      question: 'How many tokens does unbelievable become?',
    };
    const rejected = await runSocraticTurn({
      ...input,
      provider: provider(unsupported, false),
    });
    expect(rejected.log.practiceEnd).toBe('unverified');
    expect(rejected.blocks).not.toContain(unsupported.question);

    const rephrased = {
      ...generated,
      question: 'Is it possible for one word to be several tokens?',
    };
    const repeated = await runSocraticTurn({
      ...input,
      state: first.state,
      provider: provider(rephrased, false),
    });
    expect(repeated.blocks).not.toContain(rephrased.question);
  });

  it('explains the exercise after one hint and keeps the hint state across an unavailable decision', async () => {
    const first = await turn('correct', current, {}, publication);
    const hint = await turn('hint', first.state, {}, publication);
    expect(hint.state?.clarified).toBe(true);
    const unavailable = await turn('unavailable', hint.state, {}, publication);
    expect(unavailable.state).toEqual(hint.state);
    const next = await turn('insufficient', unavailable.state, {}, publication);
    expect(next.log).toMatchObject({
      action: 'practice_explained',
      nextCardId: alternate.id,
    });
    expect(next.log.nextQuestionId).not.toEqual(first.log.nextQuestionId);
    expect(next.state).toMatchObject({ clarified: false, lowMisses: 0 });
  });

  it('excludes a question asked before the previous sixteen exercises', async () => {
    const [old, fresh] = alternate.questions;
    let asked = rememberPractice(
      [],
      'older-card-id',
      old.question.replace('?', '？'),
    );
    for (let index = 0; index < 20; index++) {
      asked = rememberPractice(
        asked,
        `archive-${index}`,
        `Archive task ${index}?`,
      );
    }
    const active = {
      ...publication,
      misunderstandings: [source, { ...alternate, questions: [old, fresh] }],
    };
    const first = await turn('correct', { ...current, asked }, {}, active);
    expect(first.log.nextQuestionId).toBe(fresh.id);
  });

  it('prioritizes the current exercise over an eligible question tied to the original correction', async () => {
    const originalTopic = card('another-trajectory');
    const active = {
      ...publication,
      misunderstandings: [source, parent, originalTopic, alternate],
    };
    const [currentQuestion] = alternate.questions;
    const state: SocraticState = {
      ...current,
      questionId: undefined,
      practice: {
        kind: 'question',
        exercise: {
          source: 'approved',
          cardId: alternate.id,
          questionId: currentQuestion.id,
        },
      },
    };
    const next = await turn('correct', state, {}, active);
    expect(next.log).toMatchObject({
      cardId: alternate.id,
      originCardId: source.id,
      nextCardId: alternate.id,
    });
    expect(next.log.nextQuestionId).not.toBe(currentQuestion.id);
  });

  it('uses the exact fraction decision for both feedback and the practice log', async () => {
    const fraction = {
      ...card('fraction'),
      questions: [
        {
          id: 'fraction-low',
          depth: 'low' as const,
          question: '怎样用分数表示涂色部分？',
          answerMd: '用 3/8 表示。',
        },
      ],
    };
    const note = await runSocraticTurn({
      pack: { ...pack, misunderstandings: [source, fraction] },
      state: {
        ...current,
        questionId: undefined,
        practice: {
          kind: 'question',
          exercise: {
            source: 'approved',
            cardId: fraction.id,
            questionId: 'fraction-low',
          },
        },
      },
      message: '3分之8',
      topic: '',
      locale: 'zh-CN',
      pages: [],
      provider: { name: 'unused', stream: jest.fn() },
      runtime: { model: 'fake', apiKey: '', baseUrl: '' },
    });
    expect(note.blocks).not.toContain('用 3/8 表示。');
    expect(note.state?.clarified).toBe(true);
    expect(note.log).toMatchObject({
      decision: 'incorrect',
      questionId: 'fraction-low',
    });
  });
});

it('compares simple fraction notation exactly and defers questions that require reasoning', () => {
  const question =
    '一张纸平均分成 8 格，其中 3 格涂了色。怎样用分数表示涂色部分？';
  const answer = '用 3/8 表示。总共有 8 格，所以分母是 8。';
  expect(gradeSimpleFraction(question, answer, '八分之三')).toBe('correct');
  expect(gradeSimpleFraction(question, answer, '3分之8')).toBe('incorrect');
  expect(gradeSimpleFraction(question, answer, '６／１６')).toBe('correct');
  expect(gradeSimpleFraction(question, answer, '0分之8')).toBe('incorrect');
  expect(
    gradeSimpleFraction(question + '请解释你的理由。', answer, '3/8'),
  ).toBeUndefined();
  expect(
    gradeSimpleFraction(question, answer, '3/8，因为分母是 3。'),
  ).toBeUndefined();
});

it('keeps a pending question across unclear or unavailable judging and accepts direct explanation', async () => {
  const first = await start();
  const unavailable = await turn('unavailable', first.state);
  expect(unavailable.state).toEqual(first.state);
  const hint = await turn('insufficient', unavailable.state);
  expect(hint.state).toMatchObject({
    lowMisses: 0,
    answered: [],
    questionId: child.questions[0].id,
    clarified: true,
  });
  const direct = await turn('direct', hint.state);
  expect(direct.blocks).toContain(child.questions[0].answerMd);
  expect(direct.state?.cardId).toBe(parent.id);
});

it('falls back on a neutral question or when a diagnosis lacks supporting evidence', async () => {
  expect((await turn('none')).blocks).toBeUndefined();
  const unsupported = await turn('match', undefined, {
    cardId: child.id,
    depth: 'low',
    evidence: 'invented evidence',
  });
  expect(unsupported.blocks).toBeUndefined();
});

it('binds a signed trace to the user, conversation, Release, and completed turn', async () => {
  const { state } = await start();
  expect(state).toBeDefined();
  const token = writeSocraticTrace(state!, scope);
  expect(readSocraticTrace(token, scope)).toEqual(state);
  for (const variant of [
    { owner: 'learner:b' },
    { conversationId: 'other' },
    { releaseId: 'r2' },
    { question: 'new question' },
    { answer: 'new answer' },
  ]) {
    expect(readSocraticTrace(token, { ...scope, ...variant })).toBeUndefined();
  }
  expect(readSocraticTrace('X' + token, scope)).toBeUndefined();
});
