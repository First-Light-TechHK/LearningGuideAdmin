import type {
  LlmProvider,
  LlmStreamOptions,
} from '../providers/llm-provider.interface';
import { LlmTimeoutError } from '../providers/llm-provider.interface';
import {
  runSocraticTurn,
  type PersonalDecision,
  type SocraticState,
} from './socratic-dialogue';
import { assertedMistake } from './student-response.fixture';

const examples = [
  [
    'force',
    'A moving object must have a net force because it still moves.',
    'A net force changes velocity.',
    'Which change in motion can you observe?',
  ],
  [
    'price',
    'A 10% increase cancels a 10% decrease because the percentages match.',
    'The two changes have different bases.',
    'What does each percentage describe?',
  ],
  [
    '植物',
    '植物在白天不呼吸，因为它们在进行光合作用。',
    '植物白天也会呼吸。',
    '你打算怎样验证这个说法？',
  ],
  [
    '文献',
    '两份材料的日期相同就一定可信，因为它们相互证明。',
    '日期相同不足以证明来源独立。',
    '你会怎样评价两份记录的可信度？',
  ],
] as const;
const depths = ['low', 'medium', 'high'] as const;
const pack = {
  version: 1 as const,
  references: [],
  misunderstandings: examples.map(([id, description, answerMd, question]) => ({
    id,
    name: id,
    description,
    answerMd,
    definitions: [],
    questions: depths.map((depth) => ({
      id: id + depth,
      depth,
      question,
      answerMd,
    })),
  })),
};
const [id, claim, answer] = examples[0];
const match = {
  kind: 'match',
  cardId: id,
  depth: 'low',
  evidence: claim,
  ...assertedMistake(claim),
};
const pending: SocraticState = {
  cardId: id,
  questionId: id + 'low',
  answered: [],
  lowMisses: 0,
};
function fixture(raw: object | string, finish?: 'length' | 'timeout') {
  const calls: LlmStreamOptions[] = [];
  const trace: PersonalDecision = { modelCallCount: 0 };
  const provider: LlmProvider = {
    name: 'replay',
    async *stream(opts) {
      calls.push(opts);
      if (finish === 'timeout') throw new LlmTimeoutError('stream');
      const text = typeof raw === 'string' ? raw : JSON.stringify(raw);
      yield await Promise.resolve(text.slice(0, 6));
      yield text.slice(6);
      if (finish === 'length')
        opts.onEvent?.({ type: 'finish', reason: 'length' });
    },
  };
  const run = (
    message: string,
    personal = true,
    state?: SocraticState,
    candidateIds?: string[],
    confirmed?: Parameters<typeof runSocraticTurn>[0]['confirmed'],
    guidance?: Parameters<typeof runSocraticTurn>[0]['guidance'],
  ) =>
    runSocraticTurn({
      provider,
      pack,
      runtime: { model: 'fixture', apiKey: '', baseUrl: '' },
      message,
      locale: /\p{Script=Han}/u.test(message) ? 'zh-CN' : 'en-GB',
      topic: '',
      pages: [],
      state,
      candidateIds,
      personalDecision: personal ? trace : undefined,
      confirmed,
      guidance,
    });
  return { calls, trace, run };
}
describe.each([true, false])('N01 N02 N06 personal=%s', (personal) => {
  it.each([
    [
      0,
      'Motion always requires a net force.',
      'Motion',
      'requires a net force',
    ],
    [
      1,
      'Equal percentage changes always cancel.',
      'Equal percentage changes',
      'always cancel',
    ],
    [2, '只要植物在光合作用就不会呼吸。', '植物在光合作用', '不会呼吸'],
    [3, '同日发布的文献必定可信。', '同日发布', '必定可信'],
  ] as const)(
    'N01 N06 single clause rule with a stated condition %s %s',
    async (index, message, premise, claimText) => {
      const [cardId, , , question] = examples[index];
      const env = fixture({
        ...match,
        cardId,
        evidence: message,
        analysis: {
          ...match.analysis,
          answerForm: 'conceptual_reasoning',
          claim: claimText,
          reasoning: premise,
          incorrectPart: claimText,
        },
      });
      const turn = await env.run(
        message,
        personal,
        undefined,
        personal ? undefined : [cardId],
      );
      expect(turn.state?.cardId).toBe(cardId);
      expect(turn.blocks?.at(-1)).toBe(question);
      expect(env.calls).toHaveLength(1);
    },
  );
  it.each(
    examples.flatMap(([cardId, message, , question]) =>
      depths.map((depth) => ({ cardId, message, question, depth })),
    ),
  )(
    'delivers published $cardId at $depth',
    async ({ cardId, message, question, depth }) => {
      const env = fixture({
        kind: 'match',
        cardId,
        depth,
        evidence: message,
        ...assertedMistake(message),
      });
      const turn = await env.run(
        message,
        personal,
        undefined,
        personal ? undefined : [cardId],
      );
      expect(turn.state?.questionId).toBe(cardId + depth);
      expect(turn.blocks?.at(-1)).toBe(question);
      expect(env.calls).toHaveLength(1);
    },
  );
  it.each([
    [0, ' I retract that claim.', false],
    [0, ' I disagree with this statement.', false],
    [0, ' I disagree with their answer.', true],
    [2, '这个观点我不同意。', false],
    [2, '我收回刚才的判断。', false],
    [2, '我不同意别人的结论。', true],
  ] as const)(
    'N02 distinguishes subsequent retraction and unrelated disagreement %i %s',
    async (index, tail, accepted) => {
      const [cardId, original] = examples[index];
      const env = fixture({
        ...match,
        cardId,
        evidence: original,
        ...assertedMistake(original),
      });
      const turn = env.run(
        original + tail,
        personal,
        undefined,
        personal ? undefined : [cardId],
      );
      if (accepted) expect((await turn).state?.cardId).toBe(cardId);
      else if (personal)
        await expect(turn).rejects.toThrow('Invalid Socratic decision');
      else expect((await turn).state).toBeUndefined();
    },
  );
  it.each([
    ['question', 'What changes when the net force is zero?'],
    ['quotation', 'Someone said: ' + claim],
    ['hypothesis', 'Suppose ' + claim],
    ['denial', 'I disagree with this claim: ' + claim],
    ['correction', 'I withdraw my answer. ' + claim],
    ['question', '植物在白天不呼吸吗？'],
    ['quotation', '同学说植物在白天不呼吸。'],
    ['hypothesis', '假设植物在白天不呼吸。'],
    ['denial', '我不认同“植物在白天不呼吸”。'],
  ])('does not confirm %s in %s', async (stance, message) => {
    const cardId = /\p{Script=Han}/u.test(message) ? '植物' : id;
    const env = fixture({
      ...match,
      cardId,
      evidence: message,
      analysis: { ...assertedMistake(message).analysis, stance },
    });
    if (personal)
      await expect(env.run(message)).rejects.toThrow(
        'Invalid Socratic decision',
      );
    else
      expect(
        (await env.run(message, false, undefined, [cardId])).state,
      ).toBeUndefined();
    expect(env.calls).toHaveLength(1);
  });
});
const invalid: [string, object | string][] = [
  ['wrapped', { decision: match }],
  ['second decision', { ...match, decision: { kind: 'none' } }],
  ['array', [match]],
  ['unknown kind', { ...match, kind: 'matched' }],
  ['wrong phase', { kind: 'correct', evidence: claim }],
  ['invalid relation', { ...match, relation: 'related' }],
  [
    'unasserted',
    { ...match, analysis: { ...match.analysis, certainty: 'tentative' } },
  ],
  ['conflicting intents', { ...match, intent: 'request_hint' }],
  ['nested kind', { ...match, analysis: { ...match.analysis, kind: 'none' } }],
  ['invented card', { ...match, cardId: 'other' }],
  ['absent depth', { ...match, depth: undefined }],
  ['bad depth', { ...match, depth: 'very low' }],
  ['fabricated evidence', { ...match, evidence: 'not a learner quote' }],
  ['unrelated evidence', { ...match, evidence: 'object' }],
  ['ambiguous resume', { ...match, kind: 'resume' }],
  ['wrong evidence type', { ...match, evidence: [claim] }],
  [
    'repeated top-level intent',
    { ...match, intent: 'answer', analysis: undefined },
  ],
  ['contradictory status', { ...match, resolved: true }],
  [
    'forged reasoning',
    { ...match, analysis: { ...match.analysis, reasoning: 'absent' } },
  ],
  [
    'missing stance',
    { ...match, analysis: { ...match.analysis, stance: undefined } },
  ],
  [
    'answer without reasoning',
    {
      ...match,
      analysis: {
        ...match.analysis,
        answerForm: 'conclusion_only',
        reasoning: '',
      },
    },
  ],
  ['missing analysis', { ...match, analysis: undefined }],
  ['contradictory none', { ...match, kind: 'none' }],
  ['bad control type', { ...match, practice: 'false' }],
  ['foreign state', { ...match, state: { clarified: true } }],
  ['duplicate kind', '{"kind":"none",' + JSON.stringify(match).slice(1)],
  [
    'duplicate nested claim',
    JSON.stringify(match).replace('"claim":', '"claim":"fabricated","claim":'),
  ],
  ['broken', '{"kind":'],
  ['empty', '  '],
  ['suffix', JSON.stringify(match) + '{}'],
];
it.each(invalid)(
  'N04 rejects %s without disclosing the payload or requesting again',
  async (_, raw) => {
    const env = fixture(raw);
    await expect(env.run(claim)).rejects.toThrow('Invalid Socratic decision');
    expect(env.trace.decisionOutcome).toBe('invalid');
    expect(env.trace.decisionFailureStage).toBeTruthy();
    expect(JSON.stringify(env.trace)).not.toContain(claim);
    expect(env.calls).toHaveLength(1);
  },
);
it('N02 rejects a correction misidentified as its opposite', async () => {
  const env = fixture({
    ...match,
    evidence: answer,
    ...assertedMistake(answer),
  });
  await expect(env.run(answer)).rejects.toThrow('Invalid Socratic decision');
});
it('N01 N05 accepts exactly the minimal opening analysis', async () => {
  const {
    intent,
    answerForm,
    stance,
    certainty,
    claim: quote,
    reasoning,
    correctPart,
    incorrectPart,
  } = match.analysis;
  const env = fixture({
    ...match,
    analysis: {
      intent,
      answerForm,
      stance,
      certainty,
      claim: quote,
      reasoning,
      correctPart,
      incorrectPart,
    },
  });
  const turn = await env.run(claim);
  expect(turn.state?.questionId).toBe(id + 'low');
  expect(env.calls).toHaveLength(1);
});
it.each([
  ['other', claim, claim],
  [id, 'not in source', claim],
  [id, claim, 'Someone said: ' + claim],
  [id, answer, answer],
])(
  'N06 rechecks bound card %s and quote %s before a confirmed handoff',
  async (cardId, evidence, message) => {
    const env = fixture(match);
    const turn = await env.run(message, false, undefined, [id], {
      id: cardId,
      evidence,
      depth: 'low',
    });
    expect(turn.state).toBeUndefined();
    expect(env.calls).toHaveLength(0);
  },
);
it('N03 resumes a saved parent without asking the provider to classify it again', async () => {
  const env = fixture({});
  const turn = await env.run('resume', true, {
    ...pending,
    review: { cardId: 'price', answered: [] },
  });
  expect(turn.state?.cardId).toBe('price');
  expect(env.calls).toHaveLength(0);
});
it.each([
  { match: 'price', verdict: 'incorrect' },
  { match: id, verdict: 'correct' },
  { match: id },
  { verdict: 'incorrect' },
])(
  'N04 rejects conflicting or incomplete legacy guidance fields %j',
  async (legacy) => {
    const env = fixture({ ...match, ...legacy });
    await expect(
      env.run(claim, true, undefined, [id], undefined, {
        goal: 'force',
        question: 'What is your reasoning?',
      }),
    ).rejects.toThrow('Invalid Socratic decision');
    expect(env.calls).toHaveLength(1);
  },
);
it('N04 rejects a valid id outside the bound candidate set', async () => {
  const env = fixture(match);
  await expect(env.run(claim, true, undefined, ['price'])).rejects.toThrow(
    'Invalid Socratic decision',
  );
});
it.each([
  ['relation', { ...match, relation: 'related' }],
  [
    'incorrect_span',
    { ...match, analysis: { ...match.analysis, incorrectPart: '' } },
  ],
  [
    'reasoning',
    {
      ...match,
      analysis: {
        ...match.analysis,
        answerForm: 'conclusion_only',
        reasoning: '',
      },
    },
  ],
  ['candidate', { ...match, cardId: 'invalid' }],
  ['evidence', { ...match, evidence: 'fabricated' }],
] as const)(
  'N04 R01 isolates match rejection %s without emitting student text',
  async (issue, raw) => {
    const env = fixture(raw);
    await expect(env.run(claim)).rejects.toThrow('Invalid Socratic decision');
    expect(env.trace.matchIssue).toBe(issue);
    expect(JSON.stringify(env.trace)).not.toContain(claim);
    expect(env.calls).toHaveLength(1);
  },
);
it('N03 N05 emits a closed opening schema without grading or explanation fields', async () => {
  const env = fixture(match);
  await env.run(claim);
  expect(env.calls[0].socraticSchema).toMatchObject({
    type: 'object',
    additionalProperties: false,
    properties: {
      kind: { enum: ['match', 'none'] },
      analysis: { additionalProperties: false },
    },
  });
  expect(env.calls[0].socraticSchema?.properties).not.toHaveProperty('intent');
  expect(env.calls[0].socraticSchema?.properties).not.toHaveProperty(
    'explanation',
  );
  expect(env.calls[0].messages[0].content).not.toContain('pending.prompted');
});
it.each([true, false])(
  'N03 N05 retains a plain negative decision personal=%s',
  async (personal) => {
    const env = fixture({ kind: 'none' });
    const turn = await env.run(answer, personal);
    expect(turn.log.action).toBe('default');
    expect(env.calls).toHaveLength(1);
  },
);
it('N03 N04 does not advance a pending card on a contradictory object', async () => {
  const env = fixture({
    kind: 'correct',
    evidence: answer,
    resolved: true,
    decision: { kind: 'incorrect' },
  });
  const turn = await env.run(answer, true, pending);
  expect(turn.state).toEqual(pending);
  expect(turn.log.action).toBe('decision_unavailable');
});
it('N03 grades a pending question with its own prompt', async () => {
  const env = fixture({ kind: 'correct', evidence: answer, resolved: true });
  const turn = await env.run(answer, true, pending);
  expect(turn.log.outcome).toBe('independent');
  expect(env.calls[0].messages[0].content).not.toContain(
    'Without a pending question',
  );
});
it.each([
  { cardId: 'unknown', depth: 'low', nextEvidence: answer },
  { cardId: id, depth: 'low', nextEvidence: 'invented' },
  { cardId: id, depth: 'low', nextEvidence: answer, relation: 'suspected' },
])(
  'N04 preserves the pending question on an unverified transition %j',
  async (extra) => {
    const env = fixture({
      kind: 'correct',
      evidence: answer,
      resolved: true,
      ...extra,
    });
    const turn = await env.run(answer, true, pending);
    expect(turn.log.action).toBe('decision_unavailable');
    expect(turn.state).toEqual(pending);
    expect(env.calls).toHaveLength(1);
  },
);
it.each(
  ['stop', 'summary', 'summary_stop', 'new_topic', 'resume'].flatMap((kind) =>
    [true, false].map((clarified) => ({ kind, clarified })),
  ),
)(
  'O06 Q05 protect a card from $kind during help, prompted=$clarified',
  async ({ kind, clarified }) => {
    const state = { ...pending, clarified };
    const turn = await fixture({ kind }).run('I am stuck.', true, state);
    expect(turn.state).toEqual(state);
    expect(turn.log.action).toBe('decision_unavailable');
  },
);
it.each(['I am stuck.', '我不会做。', 'I have no idea.', '我还没看懂。'])(
  'O02 L02 does not promote pure help to a correct answer: %s',
  async (message) => {
    const turn = await fixture({
      kind: 'correct',
      evidence: message,
      resolved: true,
      hint: 'What would you notice about the path over time?',
    }).run(message, true, pending);
    expect(turn.log.outcome).toBeUndefined();
    expect(turn.log.evidence).toBeUndefined();
    expect(turn.state?.questionId).toBe(pending.questionId);
    expect(turn.state?.answered).toEqual([]);
  },
);
it('N03 N06 narrows a second help request to the current explanation', async () => {
  const env = fixture({ kind: 'insufficient', resolved: true });
  const turn = await env.run("I don't know", true, {
    ...pending,
    clarified: true,
  });
  expect(turn.log.outcome).toBe('explained');
  expect(env.calls[0].messages[0].content).not.toContain('nextEvidence');
  expect(env.calls[0].messages[1].content).not.toContain('price');
});
it.each(['length', 'timeout'] as const)(
  'N04 N05 preserves the %s failure and never retries',
  async (finish) => {
    const env = fixture(match, finish);
    await expect(env.run(claim)).rejects.toThrow();
    expect(env.trace.decisionOutcome).toBe(
      finish === 'length' ? 'invalid' : 'timeout',
    );
    expect(env.calls).toHaveLength(1);
  },
);
