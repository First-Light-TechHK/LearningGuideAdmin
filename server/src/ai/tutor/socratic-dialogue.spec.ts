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
