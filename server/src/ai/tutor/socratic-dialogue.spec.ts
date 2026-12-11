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
    const stream = jest.fn(() => {
      throw new Error('Classifier unavailable');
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

  it('uses the approved correction and low question for a unique complete statement', async () => {
    const { result, stream } = replay(statement.replace('。', ''));
    await expect(result).resolves.toMatchObject({
      blocks: [extension.answerMd, extension.questions[0].question],
      state: { cardId: extension.id, questionId: 'extension-low' },
      log: { action: 'matched', decision: 'published_example' },
    });
    expect(stream).not.toHaveBeenCalled();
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
      action: 'missing_question',
    });
    expect(result.blocks?.slice(0, 2)).toEqual([
      '答对了。',
      extension.questions[0].answerMd,
    ]);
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
        : JSON.stringify({ kind, evidence: message, ...options });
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

it('shows approved content verbatim and moves low to medium to high before closing', async () => {
  const first = await start();
  expect(first.blocks).toEqual([child.answerMd, child.questions[0].question]);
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
  expect(last.blocks?.slice(0, 2)).toEqual([
    'Correct.',
    child.questions[3].answerMd,
  ]);
  expect(last.state).toBeUndefined();
  expect(last.log.action).toBe('passed');
});

it('gives the last low answer before the parent lesson and starts a fresh parent loop', async () => {
  const first = await turn('incorrect', (await start()).state);
  expect(first.blocks).toEqual([
    'That answer is incorrect.',
    child.questions[0].answerMd,
    child.questions[1].question,
  ]);
  const prerequisite = await turn('incorrect', first.state);
  expect(prerequisite.blocks).toEqual([
    'That answer is incorrect.',
    child.questions[1].answerMd,
    'Let’s start with the prerequisite “trajectory”.',
    parent.answerMd,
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
  const resumed = await turn('resume', complete.state);
  expect(resumed.blocks).toEqual([child.questions[2].question]);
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
    other.answerMd,
    other.questions[0].question,
  ]);
  expect(next.log.action).toBe('passed_then_matched');
});

it('recommends the linked published course material when the root is still unclear', async () => {
  const first = await turn('incorrect', (await start(parent.id)).state);
  const last = await turn('incorrect', first.state);
  expect(last.blocks?.[1]).toBe(parent.questions[1].answerMd);
  expect(last.blocks?.[2]).toContain(
    '“Trajectory” in “State space and trajectories”',
  );
  expect(last.state).toBeUndefined();
});

it('lowers the difficulty after a wrong answer and closes when the requested depth is exhausted', async () => {
  const medium = await turn('incorrect', (await start(child.id, 'high')).state);
  expect(medium.log.nextDepth).toBe('medium');
  const low = await turn('incorrect', medium.state);
  expect(low.log.nextDepth).toBe('low');
  const exhausted = await turn('correct', low.state);
  expect(exhausted.log.action).toBe('missing_question');
  expect(exhausted.state).toBeUndefined();
  expect(exhausted.blocks?.slice(0, 2)).toEqual([
    'Correct.',
    child.questions[0].answerMd,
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

  it('keeps the approved answer, excludes prerequisite question copies, and grades the next question separately', async () => {
    const first = await turn('correct', current, {}, publication);
    expect(first.blocks?.slice(0, 2)).toEqual([
      'Correct.',
      source.questions[0].answerMd,
    ]);
    expect(first.blocks?.join(' ')).not.toMatch(/review|prerequisite/);
    expect(first.log).toMatchObject({
      action: 'missing_question',
      nextDepth: 'medium',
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
    expect(next.blocks?.slice(0, 2)).toEqual([
      'That answer is incorrect.',
      question?.answerMd,
    ]);
    expect(next.log).toMatchObject({
      action: 'practice_answer',
      cardId: alternate.id,
      nextCardId: alternate.id,
    });
    expect(next.log.nextQuestionId).not.toBe(question?.id);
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
    expect(next.blocks?.slice(0, 3)).toEqual([
      'Correct.',
      'From “Tokenisation”.',
      evidence,
    ]);
    const invalid = await runSocraticTurn({
      ...input,
      provider: provider({
        ...generated,
        evidence: 'Text absent from the published course.',
      }),
    });
    expect(invalid.state).toBeUndefined();
    expect(invalid.blocks?.[1]).toBe(source.questions[0].answerMd);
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
    expect(note.blocks?.slice(0, 2)).toEqual(['这题答错了。', '用 3/8 表示。']);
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
  expect(direct.blocks).toEqual([child.questions[0].answerMd]);
  expect(direct.state).toBeUndefined();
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
