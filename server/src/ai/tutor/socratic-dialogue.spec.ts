import type {
  SocraticDepth,
  SocraticMisunderstanding,
  SocraticPackage,
} from '../../ks/contract/socratic-package';
import type { LlmProvider } from '../providers/llm-provider.interface';
import { runSocraticTurn, type SocraticState } from './socratic-dialogue';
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
    expect(result.blocks?.[0]).toBe(extension.questions[0].answerMd);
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
    pack,
    state,
    message,
    topic: '',
    locale: 'en-GB',
    pages: [{ id: 'lesson', title: 'State space and trajectories' }],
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
    child.questions[0].answerMd,
    child.questions[2].question,
  ]);
  const third = await turn('correct', second.state);
  expect(third.blocks).toEqual([
    child.questions[2].answerMd,
    child.questions[3].question,
  ]);
  const last = await turn('correct', third.state);
  expect(last.blocks).toEqual([child.questions[3].answerMd]);
  expect(last.state).toBeUndefined();
  expect(last.log.action).toBe('passed');
});

it('gives the last low answer before the parent lesson and starts a fresh parent loop', async () => {
  const first = await turn('incorrect', (await start()).state);
  expect(first.blocks).toEqual([
    child.questions[0].answerMd,
    child.questions[1].question,
  ]);
  const prerequisite = await turn('incorrect', first.state);
  expect(prerequisite.blocks).toEqual([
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
  const first = await start(child.id, 'high');
  const next = await turn('correct', first.state, {
    cardId: parent.id,
    depth: 'low',
    nextEvidence: 'in my own words',
  });
  expect(next.blocks).toEqual([
    child.questions[3].answerMd,
    parent.answerMd,
    parent.questions[0].question,
  ]);
  expect(next.log.action).toBe('passed_then_matched');
});

it('recommends the linked published course material when the root is still unclear', async () => {
  const first = await turn('incorrect', (await start(parent.id)).state);
  const last = await turn('incorrect', first.state);
  expect(last.blocks?.[0]).toBe(parent.questions[1].answerMd);
  expect(last.blocks?.[1]).toContain(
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
