import { assertedMistake } from './student-response.fixture';
import {
  applicationDialogue,
  type ApplicationDialogueState,
  type TutorDecision,
} from './application-dialogue';
import { publishedExampleMatch } from './socratic-core';
import { applicationCandidates } from './application-candidates';
import { checkExplanation, stepEvidence } from './application-step-evidence';
import {
  applicationHelp,
  learnerReason,
  supportedMatch,
} from './application-explanation';

const sample =
  'The hawk has a 50% chance of winning, so half the population must be hawks.';
const equal = 'Equilibrium means both sides have equal numbers.';
const deck = [sample, equal].map((s, i) => ({
  id: 'm' + i,
  name: i ? 'Equal counts' : 'Win probability',
  description: '“' + s + '”',
  answerMd: 'Correction ' + i,
  definitions: [],
  questions: (['low', 'low', 'medium', 'high'] as const).map((depth, k) => ({
    depth,
    id: i + 'q' + k,
    question: [
      'What does winning mean here?',
      'Which birds are counted?',
      'How can the mix change?',
      'How could you check the claim?',
    ][k],
    answerMd: 'Verified answer ' + i + ' ' + k,
  })),
}));
const input = {
  evaluationId: 'e',
  userId: 'u',
  externalCourseId: 'c',
  teachingVersion: 'teaching.v1' as const,
  discipline: 'Science' as const,
  locale: 'zh-CN' as const,
  question:
    'What mixed population of hawks and doves is stable? If a hawk competes with another hawk for food, its survival rate decreases by a factor of 3 when it fights and loses and increases by 2 if it wins. It has a 50% chance of winning. If it competes with a dove, it always increases its survival rate by 2.',
  answer: '我认为10%是老鹰，90%是鸽子',
  message: '',
};
const ref =
  'When a Hawk meets a Hawk, then 50% of the time the first hawk wins (+2), and 50% of the time it loses (-3). So expected payoff = (0.5 * 2) + (0.5*-3) = -0.5. If a Hawk meets a Dove, then that’s always +2, so payoff is +2. The equilibrium is 2/3.';
const state: ApplicationDialogueState = {
  key: 'basis',
  prompted: true,
  question: '你是根据题目中的哪个条件确定这个比例的？',
  hint: '当一只老鹰遇到另一只老鹰时，它能获得的平均（期望）生存率变化是多少呢？',
  firstAttempt:
    '根据这些来确定的 If a hawk competes with another hawk for food',
  completed: [],
  returns: [],
  route: ['task', 'reasoning', 'synthesis'],
};
const ids = deck.map((c) => c.id);
const offline = () => Promise.resolve({} as Record<string, string>);

const excerpt = input.question.slice(input.question.indexOf('If a hawk'));
const quoted = '我是根据 ' + excerpt + ' 来确定的';
const stalled = {
  ...state,
  hint: '先看题目给出的概率，它描述的是哪一个事件？',
  firstAttempt: quoted,
  recovery: 1,
};
const replay = {
  ...input,
  answer: '我认为30%是老鹰，70%是鸽子',
  dialogueVersion: 'socratic.v2' as const,
};

it('L29–31 verifies the reported uncertainty before accepting an explicit dependence on counts', async () => {
  const shares = [
    {
      ...deck[0],
      id: 'counts',
      name: 'Translating the two population shares into variables',
      description:
        'I understand the encounter rules, but I need to know the number of each bird before I can write the equation.',
      answerMd: 'The absolute counts are unnecessary.',
    },
  ];
  const decision: TutorDecision = {};
  const call = jest.fn(() =>
    Promise.resolve({
      verdict: 'insufficient',
      intent: 'confusion',
      relation: 'suspected',
      match: 'counts',
      hint: '如果暂时不知道每种鸟的具体数量，你会怎样表示鹰在种群中的比例？',
    }),
  );
  const prior = {
    ...stalled,
    key: 'reasoning',
    prompted: false,
    firstAttempt: undefined,
    hint: undefined,
  };
  const result = await applicationDialogue(
    {
      ...replay,
      state: prior,
      message: '对手是老鹰，组成关系不知道',
      decision,
    },
    ref,
    undefined,
    shares,
    ['counts'],
    call,
  );
  expect(call).toHaveBeenCalledTimes(1);
  expect(decision.matchResult).toBe('suspected');
  expect(result.state?.completed).toEqual([]);
  expect(result.text).toContain('具体数量');
  const message = '我必须知道老鹰和鸽子各有多少只，否则根本没有办法列出方程。';
  const confirmed: TutorDecision = {};
  const answer = await applicationDialogue(
    { ...replay, message, state: result.state, decision: confirmed },
    ref,
    undefined,
    shares,
    ['counts'],
    (_rules, _data, fields) =>
      Promise.resolve(
        fields.includes('match')
          ? {
              match: 'counts',
              evidence: message,
              verdict: 'incorrect',
              ...assertedMistake(message),
            }
          : { verdict: 'incorrect' },
      ),
  );
  expect(confirmed.matchResult).toBe('confirmed');
  expect(answer.state?.key).toBe('counts');
  expect(answer.text).toContain('$1-x$');
  expect(answer.state?.prompted).toBe(false);
  const old = await applicationDialogue(
    {
      ...replay,
      state: {
        ...prior,
        prompted: true,
        firstAttempt: '不知道',
        hint: '随机遇到的对手是谁，这和种群组成有什么关系？',
      },
      message: '对手是老鹰，组成关系不知道',
    },
    ref + '\nX is the proportion of Hawks and frequency of meeting a Hawk.',
    undefined,
    shares,
    ['counts'],
    (_rules, data, fields) => {
      if (!fields.includes('explanation'))
        return Promise.resolve({
          verdict: 'insufficient',
          intent: 'confusion',
        });
      const { evidence } = data as {
        evidence: Array<{ id: string; text: string }>;
      };
      const source = evidence.find((item) =>
        item.text.includes('proportion of Hawks'),
      );
      return Promise.resolve({
        explanation: '种群中鹰的比例等于遇到鹰的概率。',
        evidenceIds: source ? [source.id] : [],
      });
    },
  );
  expect(old.text).not.toContain('具体数量');
  expect(old.text).toMatch(/遇到鹰的概率|proportion of Hawks/u);
  expect(old.state?.key).not.toBe('counts');
  expect(answer.state?.completed).toEqual([]);
  expect(answer.text).not.toContain('期望收益');
});

it.each([
  quoted,
  '我是根据「' + excerpt + '」来确定的。',
  'The question states: “' + excerpt + '”',
  'Based on ' + excerpt.replace('It has', 'It  has'),
])(
  'R01 R02 distinguishes a selected condition from an inference %#',
  async (message) => {
    expect(learnerReason(message, input.question)).toBe(false);
    expect(
      supportedMatch('m0', message, ids, input.question, message),
    ).toBeUndefined();
    const call = jest.fn(() =>
      Promise.resolve({ verdict: 'partial', intent: 'partial_answer' }),
    );
    const hint = await applicationDialogue(
      {
        ...replay,
        message,
        state: {
          ...state,
          prompted: false,
          hint: undefined,
          firstAttempt: undefined,
        },
      },
      ref,
      undefined,
      deck,
      ids,
      call,
    );
    expect(call).toHaveBeenCalledTimes(1);
    expect(hint.state?.firstAttempt).toBe(message);
    expect(hint.state?.key).toBe('basis');
    expect(hint.text).toContain('事件');
  },
);

it('R02 accepts a new supported inference after quoting, never the quote or a denial', async () => {
  const claim = '因为老鹰获胜概率是50%，所以种群里老鹰也应该占50%。';
  const decision: TutorDecision = {};
  const message = quoted + '。' + claim;
  expect(
    supportedMatch('m0', excerpt, ids, input.question, message),
  ).toBeUndefined();
  expect(learnerReason('我不同意，' + claim, input.question)).toBe(false);
  const turn = await applicationDialogue(
    { ...replay, state: stalled, message, decision },
    ref,
    undefined,
    deck,
    ids,
    () =>
      Promise.resolve({
        match: 'm0',
        evidence: claim,
        verdict: 'incorrect',
        ...assertedMistake(claim),
      }),
  );
  expect(turn.state?.key).toBe('m0');
  expect(decision).toMatchObject({
    matchResult: 'confirmed',
    match: 'semantic',
  });
});

it('R03 uses the selected condition for retrieval without using it as a reference', () => {
  const target = state.question + ' ' + stalled.hint;
  const reference = ref + '\nAssume X is the proportion of hawks.';
  const packet = stepEvidence(
    reference,
    input.question,
    target,
    'basis',
    true,
    {
      condition: excerpt,
    },
  );
  expect(
    packet.evidence.some((entry) => entry.text.includes('first hawk wins')),
  ).toBe(true);
  expect(packet.evidence.every((entry) => reference.includes(entry.text))).toBe(
    true,
  );
  expect(packet.excerpt).toBeUndefined();
});

it.each(['zh-CN', 'en-GB'] as const)(
  'R03 R04 restores the stalled event from a shifted source in %s',
  async (locale) => {
    const decision: TutorDecision = {};
    const call = jest.fn(offline);
    const restored = await applicationDialogue(
      { ...replay, locale, state: stalled, message: '我不知道', decision },
      'Assume X is the proportion of hawks.\n' + ref,
      undefined,
      deck,
      ids,
      call,
    );
    expect(call).toHaveBeenCalledTimes(1);
    expect(restored.text).toMatch(/50%.*(?:获胜|wins)/u);
    expect(restored.text).not.toMatch(/R2|0\.5|2\/3|暂时|cannot verify/u);
    expect(restored.state?.recovery).toBeUndefined();
    expect(restored.state?.focus).toBe('hawk-win');
    expect(restored.state?.question).toMatch(/增加多少|how much/iu);
    expect(restored.state?.completed).toEqual([
      { key: 'basis', outcome: 'explained' },
    ]);
    expect(decision.evidenceIds).toEqual(['R2']);
    expect(decision.candidateEvidenceIds).toContain('R2');
    expect(decision.matchedCardId).toBeUndefined();
    const answer = await applicationDialogue(
      { ...replay, locale, state: restored.state, message: '2' },
      ref,
      undefined,
      deck,
      ids,
      () =>
        Promise.resolve({
          verdict: 'correct',
          learnerQuote: '2',
          resolved: 'yes',
        }),
    );
    expect(answer.state?.key).toBe('task');
    expect(answer.state?.completed).toEqual(restored.state?.completed);
    expect(answer.state?.question).toMatch(/期望收益|expected payoff/iu);
    expect(answer.state?.focus).toBeUndefined();
  },
);

it.each([false, true])(
  'X19 provider failure during a request for help does not consume a reply (prompted %s)',
  async (prompted) => {
    const prior = {
      ...stalled,
      prompted,
      firstAttempt: prompted ? quoted : undefined,
    };
    const response = await applicationDialogue(
      { ...replay, state: prior, message: '我不知道' },
      ref,
      undefined,
      deck,
      ids,
      () => Promise.resolve({ verdict: '' }),
    );
    expect(response.state?.prompted).toBe(prompted);
    expect(response.state?.firstAttempt).toBe(prior.firstAttempt);
    expect(response.state?.completed).toEqual([]);
    expect(response.state?.key).toBe(prior.key);
  },
);
it('R04 keeps repeated requests for help on the single outcome before teaching the mean', async () => {
  const call = jest.fn(offline);
  const help = (pending?: ApplicationDialogueState) =>
    applicationDialogue(
      { ...replay, state: pending, message: '我不知道' },
      ref,
      undefined,
      deck,
      ids,
      call,
    );
  const event = await help(stalled);
  const hint = await help(event.state);
  expect(hint.text).toMatch(/获胜.*增加了多少/u);
  expect(hint.text).not.toMatch(/2|0\.5|期望/u);
  const explanation = await help(hint.state);
  expect(explanation.text).toContain('+2');
  expect(explanation.text).not.toMatch(/0\.5|2\/3/u);
  expect(explanation.state?.question).toContain('期望收益');
  expect(explanation.state?.completed).toEqual(event.state?.completed);
  expect(call).toHaveBeenCalledTimes(3);
  const message = '把输赢的收益按概率加权得到负零点五';
  const next = await applicationDialogue(
    { ...replay, state: explanation.state, message },
    ref,
    undefined,
    deck,
    ids,
    () => Promise.resolve({ verdict: 'correct', learnerQuote: message }),
  );
  expect(next.state?.completed).toContainEqual({
    key: 'task',
    outcome: 'explained',
  });
});

it.each([
  'Only the dove payoff is known.',
  ref.replace('50%', '60%'),
  ref.replace('= -0.5', '= 0.5'),
])(
  'R05 retains the event when the source is missing or contradictory %#',
  async (reference) => {
    const call = jest.fn(offline);
    const result = await applicationDialogue(
      { ...replay, state: stalled, message: '我不知道' },
      reference,
      undefined,
      deck,
      ids,
      call,
    );
    expect(result.state).toMatchObject({
      key: 'basis',
      completed: [],
      firstAttempt: quoted,
    });
    expect(result.text).not.toMatch(/50%|0\.5|2\/3/u);
    expect(call).toHaveBeenCalledTimes(1);
  },
);

const encounter: ApplicationDialogueState = {
  key: 'task',
  question: '鹰遇到鸽子时，鹰的收益是多少？',
  focus: 'hawk-dove',
  prompted: false,
  completed: [],
  returns: [],
  route: state.route,
};

it.each([
  '我不会计算',
  '我不知道怎么下手',
  '我还是不太会',
  '能不能教我怎么算？',
  "I can't calculate it.",
  'I don’t know where to start.',
])('handles %s without matching or judging', async (message) => {
  const call = jest.fn(offline);
  const clue = await applicationDialogue(
    { ...input, state: encounter, message },
    ref,
    undefined,
    deck,
    ids,
    call,
  );
  expect(clue.state).toMatchObject({ key: 'task', prompted: true });
  expect(clue.text).toContain('拿到食物');
  expect(call).not.toHaveBeenCalled();
  const next = await applicationDialogue(
    { ...input, state: clue.state, message },
    ref,
    undefined,
    deck,
    ids,
    (_rules, _data, fields) => {
      expect(fields).toEqual(['question']);
      return offline();
    },
  );
  expect(next.text).toContain('固定为 +2');
});

it.each([
  '收益为0',
  '收益是2吧',
  '鹰的收益是 +2。',
  '提高了2',
  '提高一倍',
  'The payoff is zero.',
  'It increases by 2.',
  'The expected payoff is −0.5.',
])('judges %s without asking for a semantic match', async (message) => {
  const turn = await applicationDialogue(
    { ...input, state: encounter, message },
    ref,
    undefined,
    deck,
    ids,
    (_rules, _data, fields) => {
      expect(fields[0]).toBe('verdict');
      return Promise.resolve({ verdict: 'partial', hint: '哪只鸟获得食物？' });
    },
  );
  expect(turn.state).not.toHaveProperty('pendingMatch.id');
  expect(turn.state?.prompted).toBe(true);
});

it('does not diagnose a named value even if it copies the example', async () => {
  const message = '收益为0';
  const cards = [{ ...deck[0], description: '其他样例\n' + message }];
  const args = { ...input, message, state };
  const links = applicationCandidates(args, 'c', cards, '', '', [], []);
  const turn = await applicationDialogue(
    args,
    ref,
    undefined,
    cards,
    links,
    offline,
  );
  expect(turn.state?.key).not.toBe('m0');
  const claim = '我认为收益为0，因为没有发生争斗。';
  expect(learnerReason(claim, input.question)).toBe(true);
  expect(
    supportedMatch('m0', message, ids, input.question, claim),
  ).toBeUndefined();
});

it('rechecks new reasoning against the current question and discards old evidence', async () => {
  const first = '我认为赢的概率就是鹰占种群的比例。';
  const hint = '哪只鸟会争抢食物？';
  const clue = await applicationDialogue(
    { ...input, state: encounter, message: first },
    ref,
    undefined,
    deck,
    ids,
    () =>
      Promise.resolve({
        match: 'm0',
        evidence: first,
        verdict: 'incorrect',
        hint,
      }),
  );
  expect(clue.state).toMatchObject({ pendingMatch: { id: 'm0' } });
  const message = '我认为平衡就意味着两种鸟的数量相同。';
  const next = await applicationDialogue(
    { ...input, state: clue.state, message },
    ref,
    undefined,
    deck,
    ids,
    (_rules, data, fields) => {
      if (fields[0] === 'match')
        expect(data).toMatchObject({
          currentStep: 'task',
          currentFocus: 'hawk-dove',
          currentQuestion: encounter.question,
          currentHint: hint,
          student: message,
        });
      return Promise.resolve({
        match: 'm1',
        evidence: message,
        verdict: 'incorrect',
      });
    },
  );
  expect(next.state?.key).toBe('m1');
  for (const change of [
    { message: '提高了2' },
    { message: '我刚才说错了，胜率不是占比' },
    { message: '同上', focus: 'hawk-pair' as const },
    { message: '同上', question: '现在鸽子的收益是多少？' },
  ]) {
    const { message, ...target } = change;
    const corrected = await applicationDialogue(
      { ...input, state: { ...clue.state!, ...target }, message },
      ref,
      undefined,
      deck,
      ids,
      () => Promise.resolve({ verdict: 'partial', match: 'none' }),
    );
    expect(corrected.state?.key).not.toBe('m0');
    expect(corrected.state).not.toHaveProperty('pendingMatch.id');
  }
});

it('keeps conditional probabilities distinct and recalculates changed reference values', async () => {
  const question = input.question
    .replace('factor of 3', 'factor of 4')
    .replace('50%', '25%');
  const reference = ref
    .replace('50%', '25%')
    .replace('50%', '75%')
    .replaceAll('-3', '-4')
    .replace('0.5 * 2', '0.25 * 2')
    .replace('0.5*-4', '0.75*-4')
    .replace('= -0.5', '= -2.5');
  const reply = await applicationDialogue(
    { ...input, state, message: '我不会算', question },
    reference,
    undefined,
    deck,
    ids,
    offline,
  );
  expect(reply.text).toContain('−2.5');
  expect(reply.text).not.toContain('2/3');
});

it('does not request a diagnosis or a verdict for quoted encounter conditions', async () => {
  const call = jest.fn(offline);
  const message =
    '根据这些来确定的 ' +
    input.question.slice(input.question.indexOf('If a hawk'));
  const reply = await applicationDialogue(
    {
      ...input,
      state: {
        ...state,
        firstAttempt: undefined,
        prompted: false,
        hint: undefined,
      },
      message,
    },
    ref,
    undefined,
    deck,
    ids,
    call,
  );
  expect(reply.state).toMatchObject({
    key: 'basis',
    prompted: true,
    focus: 'hawk-pair',
  });
  expect(call).not.toHaveBeenCalled();
});

it('recovers a single bounded reference excerpt without leaking the next goal', async () => {
  const reference =
    'A phenotype depends on genotype and environment. Therefore the final result is 42.';
  const prior = {
    ...state,
    key: 'task',
    question: 'What affects the phenotype?',
    hint: 'How does the environment affect the phenotype?',
  };
  const reply = await applicationDialogue(
    { ...input, state: prior, message: '不清楚' },
    reference,
    undefined,
    [],
    [],
    offline,
  );
  expect(reply.text).toContain(
    'A phenotype depends on genotype and environment.',
  );
  expect(reply.text).not.toContain('42');
});

it('keeps a linked same-language paraphrase beyond the lexical shortlist', () => {
  const candidates = Array.from({ length: 24 }, (_, i) => ({
    ...deck[0],
    id: String(i),
  }));
  const links = candidates.map((c) => c.id);
  const ids = applicationCandidates(
    {
      ...input,
      message: 'The same numbers must mean a balanced flock.',
      state,
    },
    'c',
    candidates,
    ref,
    undefined,
    [],
    links,
  );
  expect(new Set(ids)).toEqual(new Set(links));
});

it('indexes every nonempty line, keeps old examples and never discards signs or negation', () => {
  const card = {
    ...deck[0],
    description:
      '任意写法\r\n\n1. “' +
      sample +
      '”\r例如：「这是错因」\n−3 + 2 = 5\n0.5 是总数\nplain text\n-3 = 3',
  };
  for (const text of [
    '任意写法',
    sample,
    '这是错因',
    '−3 + 2 = 5',
    '0.5 是总数',
    'plain text',
    '-3 = 3',
  ])
    expect(publishedExampleMatch([card], text)?.id).toBe(card.id);
  for (const text of [
    '3 = 3',
    '5 是总数',
    '我不同意' + sample,
    '有人说' + sample,
    '“' + sample + '”',
    sample + '?',
  ])
    expect(publishedExampleMatch([card], text)).toBeUndefined();
  expect(
    publishedExampleMatch([card, { ...deck[1], description: sample }], sample),
  ).toBeUndefined();
});

it('does not lose an exact hit to the shortlist, invalid judge, or opening summary', async () => {
  const cards = [
    ...Array.from({ length: 12 }, (_, i) => ({
      ...deck[1],
      id: 'd' + i,
      description: sample + ' extra',
    })),
    deck[0],
  ];
  const call = jest.fn(() =>
    Promise.resolve({
      match: 'm0',
      evidence: sample,
      ...assertedMistake(sample),
    }),
  );
  for (const old of [false, true]) {
    const args = old
      ? { ...input, state, message: sample }
      : { ...input, answer: sample };
    const links = applicationCandidates(
      args,
      'c',
      cards,
      ref,
      undefined,
      [],
      [],
    );
    const result = await applicationDialogue(
      args,
      ref,
      undefined,
      cards,
      links,
      call,
    );
    expect(result.state).toMatchObject({
      key: 'm0',
      followUpId: '0q0',
      prompted: false,
    });
    expect(result.text).not.toContain('Correction');
  }
  expect(call).toHaveBeenCalledTimes(2);
});

it.each([
  ['赢一半，所以鸟群里一半是鹰。', 'm0'],
  ['我说各占一半，因为平衡就是数量相等。', 'm1'],
  ['One win in two means one hawk in two birds.', 'm0'],
])(
  'routes a supported paraphrase %s before judging',
  async (message, match) => {
    const decision: TutorDecision = {};
    const r = await applicationDialogue(
      { ...input, state, message, decision },
      ref,
      undefined,
      deck,
      ids,
      (_rules, data, fields) => {
        expect(data).toHaveProperty('candidates');
        expect(fields).not.toContain('verdict');
        return Promise.resolve({ match, evidence: message });
      },
    );
    expect(r.state?.key).toBe(match);
    expect(decision.match).toBe('semantic');
  },
);

it.each([
  '50%',
  '鹰占50%',
  '胜率是一半并不代表鹰占一半',
  '有人说鹰占一半，是真的吗？',
  '不知道怎么计算',
  '我刚才说错了，胜率不是占比',
  input.question,
])('does not diagnose %s', async (message) => {
  const r = await applicationDialogue(
    { ...input, state, message },
    ref,
    undefined,
    deck,
    ids,
    () => Promise.resolve({ match: 'm0', evidence: message }),
  );
  expect(r.state?.key).not.toBe('m0');
});

it('recovers a prompted calculation locally and keeps the next encounter open on clarification', async () => {
  const call = jest.fn(offline);
  const decision: TutorDecision = {};
  const r = await applicationDialogue(
    { ...input, state, message: '不知道怎么计算', decision },
    ref,
    undefined,
    deck,
    ids,
    call,
  );
  expect(r.text).toContain('−0.5');
  expect(r.text).not.toContain('2/3');
  expect(r.state).toMatchObject({
    key: 'task',
    prompted: false,
    completed: [{ key: 'basis', outcome: 'explained' }],
  });
  expect(r.state?.question).toContain('鸽');
  expect(decision.explanationSource).toBe('reference');
  const again = await applicationDialogue(
    { ...input, state: r.state, message: '不知道，你说的不清楚' },
    ref,
    undefined,
    deck,
    ids,
    call,
  );
  expect(again.text).not.toBe(r.text);
  expect(again.text).toContain('−0.5');
  expect(again.state?.completed).toEqual(r.state?.completed);
  expect(again.state?.prompted).toBe(true);
  expect(call).not.toHaveBeenCalled();
  const after = await applicationDialogue(
    { ...input, state: again.state, message: '我还是不懂' },
    ref,
    undefined,
    deck,
    ids,
    offline,
  );
  expect(after.text).toContain('固定为 +2');
  expect(after.state?.key).toBe('reasoning');
  expect(after.text).not.toContain('2/3');
});

it('does not invent a payoff with contradictory evidence, and varies recovery', async () => {
  const seen = new Set<string>();
  let prior: ApplicationDialogueState = state;
  for (let i = 0; i < 3; i++) {
    const reply = await applicationDialogue(
      { ...input, state: prior, message: '不知道，你说的不清楚' },
      ref.replace('= -0.5', '= 0.5'),
      undefined,
      [],
      [],
      offline,
    );
    expect(reply.state).toMatchObject({ key: 'basis', completed: [] });
    expect(reply.text).not.toMatch(/0\.5|2\/3/);
    seen.add(reply.text);
    prior = reply.state!;
  }
  expect(seen.size).toBe(3);
  expect(applicationHelp('不知道对不对，我算的是 −0.5，因为要加权')).toBe(
    false,
  );
});

it('recovers an old stalled turn with verified fitness weights and a smaller follow-up', async () => {
  const question =
    input.question +
    ' A dove’s survival rate is unchanged if it meets a hawk. The food would increase its survival rate by the same value of 2, but it shares the food equally.';
  const reference =
    ref.split(' The equilibrium')[0] +
    '\nHawk Dove\nHawk -0.5 2\nDove 0 1\nX is the proportion of Hawks and frequency of meeting a Hawk.\n= -0.5X + 2(1 – X)\nThe final result is 2/3.';
  const stuck: ApplicationDialogueState = {
    ...state,
    key: 'reasoning',
    question: '怎样写出双方的平均适应度？',
    hint: '随机遇到的对手是谁？',
    completed: [{ key: 'task', outcome: 'independent' }],
    firstAttempt: '不知道',
    recovery: 3,
  };
  const call = jest.fn(offline);
  const ask = (text: string, prior = stuck) =>
    applicationDialogue(
      { ...input, question, state: prior, message: '我不会计算' },
      text,
      undefined,
      deck,
      ids,
      call,
    );
  const reply = await ask(reference);
  expect(call).not.toHaveBeenCalled();
  expect(reply.text).toContain('−0.5x + 2(1-x)');
  expect(reply.text).not.toMatch(/2\/3|还没核实|R\d/);
  expect(reply.state).toMatchObject({
    key: 'reasoning',
    focus: 'dove-fitness',
    prompted: false,
    completed: stuck.completed,
  });
  expect(reply.state).not.toHaveProperty('recovery');
  const hint = await ask(reference, reply.state);
  expect(hint.text).toContain('遇到鸽子的概率');
  expect(call).not.toHaveBeenCalled();
  const after = await ask(reference, hint.state);
  expect(after.text).toContain('0x + 1(1-x)');
  expect(after.state?.completed.at(-1)).toEqual({
    key: 'reasoning',
    outcome: 'explained',
  });
  const changed = await ask(reference.replace('Dove 0 1', 'Dove 3 1'));
  expect(changed.state?.key).toBe('reasoning');
  expect(changed.text).not.toContain('0.5x');
});

it('limits IDs to the active evidence and keeps answered rhetorical questions', () => {
  const question = 'How do encounters affect fitness?';
  const packet = stepEvidence(
    'X is the proportion of Hawks and frequency of meeting a Hawk.\nThe final result is 2/3.\nOther text on habitat.',
    question,
    '遇到鹰的概率和鹰的比例有什么关系？',
    'reasoning',
  );
  expect(packet.evidence.map((p) => p.id)).toEqual(['R1']);
  const check = (explanation: string, evidenceIds = ['R1']) =>
    checkExplanation(
      { explanation, evidenceIds },
      packet,
      question,
      'reasoning',
    );
  const explanation = '为什么要加权？因为遇到鹰的概率等于鹰的比例。';
  expect(check(explanation + '你会怎么做？', [' “R1”\n'])).toEqual({
    text: explanation,
    ids: ['R1'],
  });
  expect(check(explanation, ['R2'])).toEqual({ issue: 'invalid_evidence_ids' });
  expect(check(explanation, [])).toEqual({ issue: 'invalid_evidence_ids' });
  expect(check('引导学生计算鹰的比例')).toEqual({
    issue: 'unsafe_explanation',
  });
  expect(check('鹰的比例是 x，遇到鹰的概率是 1−x。')).toEqual({
    issue: 'inconsistent_math',
  });
  expect(check('水往低处流。')).toEqual({ issue: 'unrelated_evidence' });
  expect(check(explanation.repeat(100))).toEqual({
    issue: 'explanation_too_long',
  });
});

it('uses the question and target to link translations outside the course glossary', () => {
  const question = 'Which wavelengths does this pigment absorb?';
  const packet = stepEvidence(
    'The pigment absorbs red light.\nThe final answer is 42.',
    question,
    '色素如何吸收光线？',
    'task',
  );
  expect(packet.evidence.map((p) => p.id)).toEqual(['R1']);
  expect(packet.excerpt).toBeUndefined();
  const check = (explanation: string) =>
    checkExplanation(
      { explanation, evidenceIds: ['R1'] },
      packet,
      question,
      'task',
    );
  expect(check('色素吸收红光。')).toHaveProperty('text');
  expect(check('这只鸟会飞。')).toEqual({ issue: 'unrelated_evidence' });
});

it('withholds later equilibrium answers from both the evidence and the explanation', () => {
  const reference =
    'The hawk payoff depends on the opponent.\nSo the Hawk population is ⅔.\nSo the mixed equilibrium point will be where:\n2 – 2.5 X = 1 – X\n1 – 1.5X = 0\n2/3 = X.';
  const packet = stepEvidence(
    reference,
    'Compare fitness in a population.',
    '鹰的收益和种群比例有什么关系？',
    'reasoning',
    true,
  );
  expect(packet.evidence.map((p) => p.id)).toEqual(['R1']);
  expect(
    checkExplanation(
      { explanation: '鹰的平衡比例是 2/3。', evidenceIds: ['R1'] },
      packet,
      '',
      'reasoning',
    ),
  ).toEqual({ issue: 'unsafe_explanation' });
  const next = stepEvidence(
    reference,
    'Compare fitness in a population.',
    '鹰和鸽子的适应度相等时如何求平衡？',
    'equilibrium',
    true,
  );
  expect(next.evidence.find((p) => p.id === 'R3')?.text).toContain(
    '2 – 2.5 X = 1 – X 1 – 1.5X = 0 2/3 = X.',
  );
  expect(
    checkExplanation(
      {
        explanation: '令双方适应度相等，解得混合平衡时鹰的比例为 2/3。',
        evidenceIds: ['R3'],
      },
      next,
      '',
      'equilibrium',
    ),
  ).toHaveProperty('text');
});

it('checks arithmetic even if all numbers appear in the reference', () => {
  const source = 'The total payoff is 2 + 3 = 5, compared with 1.';
  const packet = stepEvidence(
    source,
    'What is the combined payoff?',
    'total payoff',
    'task',
  );
  const check = (explanation: string) =>
    checkExplanation({ explanation, evidenceIds: ['R1'] }, packet, '', 'task');
  expect(check('The payoff is 2 + 3 = 1.')).toEqual({
    issue: 'inconsistent_math',
  });
  expect(check('The payoff is 2 + 3 = 5.')).toHaveProperty('text');
});

it('uses different answers per question and advances within the same card before leaving it', async () => {
  let turn = await applicationDialogue(
    { ...input, state, message: sample },
    ref,
    undefined,
    deck,
    ids,
    () =>
      Promise.resolve({
        match: 'm0',
        evidence: sample,
        ...assertedMistake(sample),
      }),
  );
  const supported = () =>
    Promise.resolve({
      verdict: 'correct',
      learnerQuote: 'supported',
      resolved: 'no',
    });
  for (const k of [0, 2, 3]) {
    expect(turn.state?.followUpId).toBe('0q' + k);
    turn = await applicationDialogue(
      { ...input, state: turn.state, message: 'supported' },
      ref,
      undefined,
      deck,
      ids,
      supported,
    );
  }
  expect(turn.state?.key).toBe('task');
  const hinted = {
    ...state,
    key: 'm0',
    followUpId: '0q0',
    usedFollowUps: ['0q0'],
  };
  const repeat = await applicationDialogue(
    { ...input, state: hinted, message: '不知道怎么计算' },
    ref,
    undefined,
    deck,
    ids,
    offline,
  );
  expect(repeat.text).toContain('Verified answer 0 0');
  expect(repeat.state?.followUpId).toBe('0q1');
});
