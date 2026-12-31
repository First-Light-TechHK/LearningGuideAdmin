import type {
  KnowledgeClient,
  KnowledgeRelease,
} from '../../ks/contract/knowledge-client';
import type { ApplicationTutorDto } from '../dto/application-assessment.dto';
import type { LlmProvider } from '../providers/llm-provider.interface';
import { assessmentSocratic } from './assessment-socratic';
import type { Teaching } from './application-teaching';
import { encounterLessons } from './encounter-steps';
import { runSocraticTurn, type SocraticState } from './socratic-dialogue';
import { attemptKey } from './socratic-guidance';

const qa = {
  id: 'delta',
  depth: 'low' as const,
  question: 'What happens to the reservoir level and why?',
  answerMd: 'The level falls because outflow exceeds inflow.',
};
const card = {
  id: 'water',
  name: 'Net flow',
  description: 'Any inflow will raise the level.',
  answerMd: qa.answerMd,
  questions: [qa],
  definitions: [],
};
const pack = { version: 1 as const, misunderstandings: [card], references: [] };
const release: KnowledgeRelease = {
  id: 'live',
  courseId: 'course',
  versionTag: 'v1',
  pages: [{ title: 'Flows', contentMd: qa.answerMd }],
  socraticPackage: pack,
};
const request: ApplicationTutorDto = {
  externalCourseId: 'slug',
  evaluationId: 'eval',
  userId: 'user',
  locale: 'en-GB',
  message: '',
  answer: 'I estimate a loss of 42%.',
  question: 'Calculate the percentage lost and the remaining volume.',
  discipline: 'Science',
  teachingVersion: 'teaching.v1',
  releaseId: 'live',
  dialogueVersion: 'socratic.v2',
};
const reference = 'The loss is 42%. The remaining volume is 87 litres.';
const pending: SocraticState = {
  cardId: card.id,
  questionId: qa.id,
  answered: [],
  lowMisses: 0,
};

it.each([true, false])(
  'G01 protects the operation being tested in worked-example questions (zh=%s)',
  (zh) => {
    const assignment =
      'What mixed population of hawks and doves is stable? If a hawk competes with another hawk for food, its survival rate decreases by a factor of 3 when it fights and loses and increases by 2 if it wins. It has a 50% chance of winning. If it competes with a dove, it always increases its survival rate by 2. A dove’s survival rate is unchanged if it meets a hawk. The food would increase its survival rate by the same value of 2, but it shares the food equally.';
    const solution =
      'When a Hawk meets a Hawk, then 50% of the time the first hawk wins (+2), and 50% of the time it loses (-3). So expected payoff = (0.5 * 2) + (0.5*-3) = -0.5. If a Hawk meets a Dove, then that’s always +2, so payoff is +2.\nHawk Dove\nHawk -0.5 2\nDove 0 1\nX is the proportion of Hawks and frequency of meeting a Hawk.\n= -0.5X + 2(1 – X)\nThe final result is 2/3.';
    const lessons = encounterLessons(assignment, solution, zh)!;
    const hh = lessons.task.steps.find((step) => step.id === 'hh')!;
    const hawk = lessons.reasoning.steps.find((step) => step.id === 'hawk')!;
    expect(hh.hint).not.toMatch(
      /乘以|乘上|加起来|multiply|multiplying|adding/iu,
    );
    expect(hawk.question).not.toMatch(/加权|weight/iu);
    expect(hh.explanation).toMatch(/0\.5/u);
  },
);
type State = NonNullable<ApplicationTutorDto['state']>;
function fresh(): State {
  return {
    key: card.id,
    question: qa.question,
    returns: [],
    completed: [],
    prompted: false,
    session: { version: 2, card: structuredClone(pending), origin: card.id },
  };
}
function fixture(response: object, teaching?: Teaching) {
  const provider: LlmProvider = {
    name: 'fixture',
    async *stream() {
      yield await Promise.resolve(JSON.stringify(response));
    },
  };
  const runtime = { model: 'fixture', apiKey: '', baseUrl: '' };
  return {
    standard: (message: string, state = pending, firstAttempt?: string) =>
      runSocraticTurn({
        pack,
        pages: [],
        provider,
        runtime,
        topic: request.question,
        locale: request.locale,
        message,
        state,
        firstAttempt,
      }),
    assessment: (message: string, state = fresh(), regenerate?: string) =>
      assessmentSocratic(
        { ...request, message, state, regenerate },
        {
          knowledge: {} as KnowledgeClient,
          release,
          reference,
          teaching,
          provider,
          runtime,
          prompts: { basePrompt: '', modePrompt: '' },
          signal: new AbortController().signal,
          candidates: [card.id],
          decision: {},
        },
      ).intercept(),
  };
}
const start = 'The level falls.';
const reasoning = 'The level falls because more water flows out than in.';
const solved = { kind: 'correct', evidence: reasoning, resolved: true };
const partial = (hint: string) => ({ kind: 'partial', evidence: start, hint });
const clue = 'Which direction does the flow take?';
it('D03 retains the method across a neutral probe and a subsequent request for help', async () => {
  const method = 'I subtract the outgoing flow from the incoming flow.';
  const turn = await fixture({
    kind: 'partial',
    evidence: method,
    hint: 'Could you explain your reasoning?',
  }).assessment(method);
  expect(turn?.state.prompted).toBe(false);
  const help = await fixture({ kind: 'hint', hint: clue }).assessment(
    'hint',
    turn!.state,
  );
  expect(help?.state.session.firstAttempt).toBe(method);
  expect(help?.state.session.card?.firstAttempt).toBe(attemptKey(method));
  expect(help?.state.prompted).toBe(true);
  const saved = structuredClone(help!.state);
  await fixture(solved).assessment(reasoning, saved);
  expect(saved.completed).toEqual([{ key: card.id, outcome: 'prompted' }]);
});
it('G02 G05 protects another unresolved dimension even outside the reference', async () => {
  const tutor = fixture(partial('What does 65 litres represent?'), {
    version: 'teaching.v1',
    scope: 'fixture',
    answerCondition: 'partially_correct',
    optionalKeys: [],
    demonstrated: [],
    gaps: [
      {
        key: 'spill',
        goal: 'reasoning',
        cardId: 'storage',
        kind: 'missing',
        cause: 'The overflow tank has 65 litres left.',
        quote: '',
      },
    ],
  });
  const first = await tutor.assessment(start);
  expect(first?.text).not.toContain('65');
  expect(first?.state.prompted).toBe(false);
  expect(first?.state.session.card).toEqual(pending);
  const known = fresh();
  known.firstAttempt = 'I have 65 litres in the other tank.';
  const answered = await tutor.assessment(start, known);
  expect(answered?.text).toContain('65 litres');
});
const questions: [string, boolean][] = [
  ['What is your evidence?', false],
  ['How did you reach that conclusion?', false],
  ['Could you explain your reasoning?', false],
  ['How can you check your conclusion?', false],
  ['What do you mean by that?', false],
  ['你是怎么得出这个结论的？', false],
  ['你有什么依据？', false],
  ['能说说你的思路吗？', false],
  [clue, true],
  ['What role does outflow play here?', true],
  ['Which direction would the balance move?', true],
];
describe.each(['standard', 'assessment'])('%s card V1.2', (mode) => {
  it.each([false, true])(
    'L02 distinguishes a paraphrased conclusion from a prior reason (%s)',
    async (hasReason) => {
      const because = 'More water flows out than in.';
      const first = hasReason ? because : start;
      const last = 'The water level decreases.';
      const analysis = (claim: string, reasoning: string) => ({
        intent: 'answer',
        stance: 'assertion',
        certainty: 'asserted',
        claimedCalculation: false,
        answerForm: reasoning ? 'partial_reasoning' : 'conclusion_only',
        claim,
        reasoning,
        correctPart: claim || reasoning,
        incorrectPart: '',
        missingPart: '',
        confusionTarget: '',
      });
      const initial = fixture({
        kind: 'partial',
        evidence: first,
        analysis: analysis(hasReason ? '' : first, hasReason ? first : ''),
        hint: 'How did you reach your conclusion?',
      });
      const next = fixture({
        kind: 'correct',
        evidence: last,
        resolved: true,
        analysis: analysis(last, ''),
        hint: clue,
      });
      if (mode === 'standard') {
        const opened = await initial.standard(first);
        expect(opened.state?.priorReasoning).toBe(hasReason);
        const done = await next.standard(last, opened.state, first);
        expect(done.log.outcome).toBe(hasReason ? 'independent' : undefined);
      } else {
        const opened = await initial.assessment(first);
        const saved = structuredClone(opened!.state);
        expect(saved.session.card?.priorReasoning).toBe(hasReason);
        await next.assessment(last, saved);
        expect(saved.completed).toEqual(
          hasReason ? [{ key: card.id, outcome: 'independent' }] : [],
        );
      }
    },
  );
  it.each(questions)(
    'D01 D03 D06 E01 H01 tracks delivered help for %s',
    async (hint, helped) => {
      const first = fixture(partial(hint));
      const last = fixture(solved);
      const outcome = helped ? 'prompted' : 'independent';
      if (mode === 'standard') {
        const turn = await first.standard(start);
        expect(turn.blocks?.at(-1)).toBe(hint);
        expect(!!turn.state?.clarified).toBe(helped);
        expect(turn.state?.firstAttempt).toBe(attemptKey(start));
        const done = await last.standard(reasoning, turn.state, start);
        expect(done.log.outcome).toBe(outcome);
      } else {
        const turn = await first.assessment(start);
        expect(turn?.text).toContain(hint);
        expect(turn?.state.prompted).toBe(helped);
        expect(turn?.state.session.firstAttempt).toBe(start);
        expect(turn?.state.session.support).toBe(
          helped ? 'prompted' : undefined,
        );
        const saved = structuredClone(turn!.state);
        await last.assessment(reasoning, saved);
        expect(saved.completed).toEqual([{ key: card.id, outcome }]);
      }
    },
  );
  it.each([
    'Someone said the level falls.',
    'I guess it falls.',
    '“It falls.”',
  ])('L02 cannot confirm an unowned answer %s', async (message) => {
    const tutor = fixture({ ...solved, evidence: message, hint: clue });
    if (mode === 'standard') {
      const turn = await tutor.standard(message);
      expect(turn.log.outcome).toBeUndefined();
      expect(turn.state?.questionId).toBe(qa.id);
    } else {
      const state = fresh();
      const turn = await tutor.assessment(message, state);
      expect(state.completed).toEqual([]);
      expect(turn?.state.session.card?.questionId).toBe(qa.id);
    }
  });
});

it('G05 H03 drops an unsafe replay prefix before regenerating a card hint', async () => {
  const first = await fixture(partial(clue)).assessment(start);
  const state = structuredClone(first!.state);
  const revised = await fixture({}).assessment(
    start,
    state,
    'The remaining volume is 87 litres.\n\n' + first!.text,
  );
  expect(revised?.text).toBe(clue);
  expect(revised?.state).toEqual(state);
});
it('G03 allows a known value from the original submission in the card question', async () => {
  const hint = 'How did you calculate 42%?';
  const turn = await fixture(partial(hint)).assessment(start);
  expect(turn?.text).toContain(hint);
  expect(turn?.state.prompted).toBe(false);
});

const attempts = [
  'How did you calculate 87 litres?',
  'How did you calculate 87 L?',
  'Why is the remaining volume 87 litres?',
  'How do you explain the remaining volume of 87 litres?',
  'What would 87 litres mean for the reservoir?',
];
it.each(attempts)('D05 G05 retry preserves the goal after %s', async (hint) => {
  const rejected = await fixture(partial(hint)).assessment(start);
  expect(rejected?.safeFallback).toBe(true);
  expect(rejected?.state.session.card).toEqual(pending);
  expect(rejected?.state.prompted).toBe(false);
  const retried = await fixture(partial(clue)).assessment(
    start,
    rejected!.state,
  );
  expect(retried?.text).toContain(clue);
  expect(retried?.state.prompted).toBe(true);
});
it.each(attempts)('H03 L05 regeneration cannot add %s', async (question) => {
  const first = await fixture(partial(clue)).assessment(start);
  const state = structuredClone(first!.state);
  const revised = await fixture({ question }).assessment(
    start,
    state,
    first!.text,
  );
  expect(revised?.text).toBe(first!.text);
  expect(revised?.state).toEqual(state);
});
it.each(questions.slice(5))(
  'H02 H04 pause and resume preserve help for %s',
  async (hint, helped) => {
    const tutor = fixture(partial(hint));
    const first = await tutor.assessment(start);
    const paused = await tutor.assessment('stop', first!.state);
    expect(paused?.state.session.paused).toBe(true);
    const resumed = await tutor.assessment(
      'continue',
      structuredClone(paused!.state),
    );
    expect(resumed?.text).toContain(hint);
    expect(resumed?.state.session.card).toEqual(first?.state.session.card);
    expect(resumed?.state.prompted).toBe(helped);
    expect(resumed?.state.session.recap).toBeUndefined();
    expect(resumed?.state.session.firstAttempt).toBe(start);
  },
);
