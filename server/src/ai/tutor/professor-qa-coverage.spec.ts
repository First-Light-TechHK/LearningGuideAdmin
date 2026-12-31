import { assessProfessorAnswer, qaRollout } from './professor-qa-coverage';
import { qaParts, qaTerms } from '../../knowledge/professor-qa-parts';
import { fuseQa } from '../../ks/professor-qa-search';

describe('ordered Lecture evidence', () => {
  const a = 'A absorbs light.';
  const b = 'B reflects light.';
  const link = 'Unlike A, B sends light back.';
  const cards = [
    { cardId: 'a', question: 'What happens to light on A?', answerMd: a },
    { cardId: 'b', question: 'How is B different?', answerMd: b + ' ' + link },
  ];
  const item = (
    cardId: string,
    part: string,
    role: string,
    ...excerpts: string[]
  ) => ({
    cardId,
    part,
    need: role,
    provides: role,
    excerpts,
  });
  const comparison = [
    item('a', 'A', 'fact', a),
    item('b', 'B', 'fact', b),
    item('b', 'Compare', 'relationship', link),
  ];
  function check(
    query: string,
    support: ReturnType<typeof item>[],
    ordered = true,
    extra: Record<string, unknown> = {},
    onContinuation = jest.fn(),
  ) {
    return assessProfessorAnswer(
      {
        name: 'fixture',
        async *stream() {
          yield await Promise.resolve(
            JSON.stringify({
              cardId: 'a',
              coverage: 'full',
              conditionsMatch: true,
              missingRequirements: [],
              support,
              ...extra,
            }),
          );
        },
      },
      { model: 'fixture', apiKey: 'unused', baseUrl: 'local' },
      query,
      cards,
      'en',
      undefined,
      'What are the optical properties?',
      undefined,
      ordered
        ? { checkEquivalence: true, wholeQuestion: query, onContinuation }
        : undefined,
    );
  }

  it('links ordered support to its actual cards and refuses a cross-card response on the legacy path', async () => {
    const relation = jest.fn();
    const accepted = await check(
      'Compare A and B.',
      comparison,
      true,
      { continuation: 'continue' },
      relation,
    );
    expect(relation).toHaveBeenCalledWith('continue');
    expect(accepted?.coverage).toBe('full');
    expect(accepted?.supporting).toBeUndefined();
    expect(accepted?.selections).toEqual([
      { cardId: 'a', excerpts: [a] },
      { cardId: 'b', excerpts: [b, link] },
    ]);
    expect(await check('Compare A and B.', comparison, false)).toBeUndefined();
  });

  it('does not accept missing links, a swapped source, unapproved IDs or false equivalence', async () => {
    const q = 'Compare A and B.';
    expect(await check(q, comparison.slice(0, 2))).toBeUndefined();
    expect(
      await check(q, [
        ...comparison.slice(0, 2),
        item('a', 'Compare', 'relationship', link),
      ]),
    ).toBeUndefined();
    expect(
      await check(q, [...comparison, item('foreign', 'A', 'fact', a)]),
    ).toBeUndefined();
    expect(
      await check(q, comparison, true, { equivalent: true }),
    ).toBeUndefined();
    expect(await check('Compare A, B and C.', comparison)).toBeUndefined();
  });

  it('prevents full coverage when an explanation, quantity or example is omitted', async () => {
    const reason = item('a', '为什么', 'reason', a);
    const example = item('a', '一个具体例子', 'example', a);
    const question = '为什么？请用一个具体例子说明。';
    expect(await check(question, [reason])).toBeUndefined();
    expect(await check(question, [example])).toBeUndefined();
    expect(await check(question, [reason, example])).toMatchObject({
      coverage: 'partial',
      supporting: true,
    });
    expect(
      (await check(question, [reason, item('b', '一个具体例子', 'example', b)]))
        ?.coverage,
    ).toBe('full');
    const one = item('a', 'examples', 'example', a);
    expect(await check('Give 2 examples.', [one])).toBeUndefined();
    expect(
      (
        await check('Give 2 examples.', [
          one,
          item('b', 'examples', 'example', b),
        ])
      )?.coverage,
    ).toBe('full');
    expect(
      await check('Give 1 example.', [
        item('a', 'example', 'example', a),
        item('b', 'example', 'example', b),
      ]),
    ).toBeUndefined();
  });

  it.each([
    ['Trace the missing step through one example.', 'example'],
    [
      'Would the same explanation work with a different mechanism?',
      'relationship',
    ],
  ])(
    'rejects a fragment reused to prove several roles: %s',
    async (query, role) => {
      const support = (quote: string) => [
        item('a', query, 'reason', quote),
        item('a', query, role, quote),
      ];
      expect(await check(query, support('A absorbs'))).toBeUndefined();
      expect(await check(query, support(a))).toMatchObject({
        excerpts: [a],
        coverage: 'partial',
        supporting: true,
        missingRequirements: [query],
      });
    },
  );

  it('allows one sentence with independent verbatim clauses for two roles', async () => {
    const query = 'How does A work? Give one example.';
    const evidence =
      'A absorbs light because its coating traps photons, as in a solar collector.';
    const support = [
      {
        ...item('a', 'How does A work', 'reason', evidence),
        basis: 'its coating traps photons',
      },
      {
        ...item('a', 'one example', 'example', evidence),
        basis: 'a solar collector',
      },
    ];
    const result = await assessProfessorAnswer(
      {
        name: 'fixture',
        async *stream() {
          yield await Promise.resolve(
            JSON.stringify({
              coverage: 'full',
              conditionsMatch: true,
              cardId: 'a',
              missingRequirements: [],
              support,
            }),
          );
        },
      },
      { model: 'fixture', apiKey: 'unused', baseUrl: 'local' },
      query,
      [{ ...cards[0], answerMd: evidence }],
      'en',
      undefined,
      undefined,
      undefined,
      { checkEquivalence: true },
    );
    expect(result?.coverage).toBe('full');
  });

  it('keeps a literal fact when another binding is fabricated, never the dependent conclusion', async () => {
    const query = 'Would that explanation work for A?';
    const support = [
      item('a', 'A', 'fact', a),
      item('b', 'A', 'reason', 'Not in B.'),
    ];
    const result = await check(query, support, true, {
      scope: 'A',
      coverage: 'partial',
      missingRequirements: ['that explanation'],
    });
    expect(result).toMatchObject({
      coverage: 'partial',
      supporting: true,
      excerpts: [a],
      missingRequirements: [query],
    });
    expect(result?.selections).toBeUndefined();
    expect(
      await check(query, support, true, { conditionsMatch: false }),
    ).toBeUndefined();
  });

  it('only anchors an inherited gap in the current turn with a valid continuation', async () => {
    const query = 'Apply that explanation to A.';
    const support = [item('a', 'A', 'fact', a)];
    const gap = {
      type: 'comparison',
      anchor: 'that explanation',
      context: 'previous_question',
    };
    const extra = {
      coverage: 'partial',
      scope: query,
      continuation: 'continue',
      remainingRequirements: [gap],
    };
    expect(await check(query, support, true, extra)).toMatchObject({
      supporting: true,
      remainingRequirements: [gap],
    });
    expect(
      await check(query, support, true, {
        ...extra,
        scope: undefined,
        missingRequirements: undefined,
      }),
    ).toMatchObject({
      supporting: true,
      scope: query,
      missingRequirements: [query],
      remainingRequirements: [gap],
    });
    expect(
      await check(query, support, true, {
        ...extra,
        missingRequirements: null,
      }),
    ).toBeUndefined();
    expect(
      await check(query, support, true, {
        ...extra,
        continuation: 'independent',
      }),
    ).toBeUndefined();
    expect(
      await check(query, support, true, {
        ...extra,
        remainingRequirements: [{ ...gap, anchor: 'untrusted' }],
      }),
    ).toBeUndefined();
    expect(await check(query, support, false, extra)).toBeUndefined();
  });

  it('discards unbound gap prose and reuses only the actual question for retrieval', async () => {
    const query = 'Does that work for A?';
    const result = await check(query, [item('a', 'A', 'fact', a)], true, {
      coverage: 'partial',
      scope: 'A',
      missingRequirements: ['invented prior conditions'],
    });
    expect(result).toMatchObject({
      supporting: true,
      missingRequirements: [query],
      excerpts: [a],
    });
    expect(JSON.stringify(result)).not.toContain('invented');
  });

  it.each(['decision_timeout', 'decision_provider_error', 'invalid_verdict'])(
    'reports %s separately without retaining the payload',
    async (status) => {
      const report = jest.fn();
      const limit = new AbortController();
      const timeout = jest
        .spyOn(AbortSignal, 'timeout')
        .mockReturnValue(limit.signal);
      const decision = {
        candidateIds: [] as string[],
        durationMs: 0,
        status: '',
      };
      try {
        const result = await assessProfessorAnswer(
          {
            name: 'mock',
            async *stream(opts) {
              expect(opts.maxOutputTokens).toBe(1600);
              if (status === 'invalid_verdict') {
                yield await Promise.resolve('{"untrusted":');
                return;
              }
              if (status === 'decision_timeout') limit.abort();
              throw new Error('no response');
            },
          },
          { model: 'fixture', apiKey: 'unused', baseUrl: 'local' },
          'Explain this.',
          cards,
          'en',
          undefined,
          undefined,
          report,
          { checkEquivalence: true, decision },
        );
        expect(result).toBeUndefined();
        expect(timeout).toHaveBeenCalledWith(10000);
        expect(report).toHaveBeenCalledWith(status);
        expect(decision.candidateIds).toEqual(['a', 'b']);
        expect(JSON.stringify(decision)).not.toContain('untrusted');
      } finally {
        timeout.mockRestore();
      }
    },
  );

  it('reselects independently verified facts when the first binding and its dependent conclusion fail', async () => {
    const query = 'Compare A and B.';
    const supply = [
      item('a', 'A', 'fact', 'Invented.'),
      { ...item('b', 'B', 'fact', b), usage: 'supporting_evidence' },
      item('b', 'Compare', 'conclusion', link),
    ];
    for (const extra of [
      {},
      {
        coverage: 'partial',
        scope: query,
        remainingRequirements: [
          { type: 'comparison', anchor: 'A', context: 'current_question' },
        ],
      },
    ]) {
      expect(await check(query, supply, true, extra)).toMatchObject({
        cardId: 'b',
        excerpts: [b],
        supporting: true,
        coverage: 'partial',
        missingRequirements: [query],
      });
    }
    expect(
      await check(query, supply, true, { cardId: 'outside' }),
    ).toBeUndefined();
  });

  it('never counts punctuation or a subspan as independent causal evidence', async () => {
    const q = 'Why? Give one example.';
    for (const basis of ['absorbs', 'A absorbs light']) {
      const support = [
        item('a', 'Why', 'reason', a),
        { ...item('a', 'one example', 'example', a), basis },
      ];
      expect(await check(q, support)).toMatchObject({
        supporting: true,
        coverage: 'partial',
      });
    }
  });

  it('preserves the supported side when the other must be researched', async () => {
    const result = await check('Compare A and B.', [comparison[0]], true, {
      coverage: 'partial',
      scope: 'A',
      missingRequirements: ['B'],
    });
    expect(result?.excerpts).toEqual([a]);
    expect(result?.scope).toBe('A');
    expect(result?.supporting).toBeUndefined();
    expect(result?.missingRequirements).toEqual(['B']);
  });

  it('refuses to select a card after ambiguity was reported', async () => {
    const report = jest.fn();
    expect(
      await check(
        'Compare A and B.',
        comparison,
        true,
        { continuation: 'clarify' },
        report,
      ),
    ).toBeUndefined();
    expect(report).toHaveBeenCalledWith('clarify');
  });
});

describe('ordered Lecture checks a proposed answer against professor evidence', () => {
  const query =
    'I keep seeing the Enlightenment described as an eighteenth-century movement. Is 1789 a sensible date for its beginning?';
  const anchor = 'Is 1789 a sensible date for its beginning?';
  const excerpts = [
    'The Enlightenment is largely an 18th century phenomenon, stretching from the 1680s to 1815.',
    'Some people date its start-point earlier in 1637, with the publication of Descartes Discourse on Method',
  ];
  const source = {
    cardId: 'dates',
    question: 'When did the Enlightenment happen?',
    answerMd: excerpts.join(' '),
  };
  // Actual model response, with a local card identifier.
  const binding = {
    part: 'Is 1789 a sensible date for the beginning of the Enlightenment?',
    need: 'criterion',
    provides: 'fact',
    excerpts,
    cardId: source.cardId,
    usage: 'supporting_evidence',
  };
  const gap = { type: 'conclusion', anchor, context: 'current_question' };
  const verdict = {
    cardId: source.cardId,
    coverage: 'partial',
    conditionsMatch: true,
    scope:
      'The card addresses the timing of the Enlightenment, including its conventional 18th-century span and an alternative earlier start date, but does not evaluate whether 1789 is a sensible beginning.',
    support: [binding],
    missingRequirements: [],
    remainingRequirements: [gap],
    equivalent: false,
  };
  function assess(
    question: string,
    changes: Record<string, unknown> = {},
    card: typeof source & { similarQuestions?: string[] } = source,
    previousQuestion?: string,
    onPrompt?: (prompt: string) => void,
  ) {
    return assessProfessorAnswer(
      {
        name: 'fixture',
        async *stream({ messages }) {
          onPrompt?.(messages[0].content);
          yield await Promise.resolve(
            JSON.stringify({ ...verdict, ...changes }),
          );
        },
      },
      { model: 'fixture', apiKey: 'unused', baseUrl: 'local' },
      question,
      [card],
      'en',
      undefined,
      previousQuestion,
      undefined,
      { checkEquivalence: true, wholeQuestion: question },
    );
  }

  const eventQuery =
    'Did the Age of Reason begin with the fall of the Bastille?';
  const eventFact = {
    ...binding,
    part: 'Age of Reason',
    need: 'fact',
    excerpts: [source.answerMd],
  };
  const eventVerdict = {
    scope: undefined,
    support: [eventFact],
    remainingRequirements: [
      { ...gap, type: 'fact', anchor: 'fall of the Bastille' },
    ],
  };

  it('keeps literal question spans and event gaps for the existing continuation protocol', async () => {
    const prompt = jest.fn();
    const result = await assess(
      eventQuery,
      eventVerdict,
      source,
      'When did the movement begin?',
      prompt,
    );
    expect(prompt).toHaveBeenCalledWith(expect.stringContaining('omit scope'));
    expect(prompt).toHaveBeenCalledWith(
      expect.stringContaining('copy part verbatim from currentQuestion'),
    );
    expect(result).toMatchObject({
      coverage: 'partial',
      supporting: true,
      scope: eventQuery,
      excerpts: [source.answerMd],
      remainingRequirements: eventVerdict.remainingRequirements,
    });
    expect(result?.equivalent).toBeUndefined();
    expect(
      await assess(
        eventQuery,
        { ...eventVerdict, scope: eventQuery },
        source,
        'When did the movement begin?',
      ),
    ).toEqual(result);
  });

  it('rejects a paraphrased span or scope and a fabricated excerpt even with a valid gap', async () => {
    const paraphrase = {
      ...eventFact,
      part: 'start date of the Age of Reason',
    };
    const scope =
      "The dating of the Enlightenment's start; the card does not address the fall of the Bastille.";
    for (const change of [
      { scope, support: [paraphrase] },
      { scope: eventQuery, support: [paraphrase] },
      { scope: 'Dating: Age of Reason' },
      { support: [{ ...eventFact, excerpts: [source.answerMd + ' EXTRA'] }] },
      { support: [{ ...eventFact, provides: 'definition' }] },
      { conditionsMatch: false },
    ]) {
      expect(
        await assess(
          eventQuery,
          { ...eventVerdict, ...change },
          source,
          'When did the movement begin?',
        ),
      ).toBeUndefined();
    }
  });

  it('uses the verified original anchor and both facts, never the generated scope or a direct verdict', async () => {
    expect(await assess(query)).toEqual({
      cardId: source.cardId,
      scope: query,
      excerpts,
      supporting: true,
      coverage: 'partial',
      missingRequirements: [query],
      remainingRequirements: [gap],
    });
  });

  const identified = {
    questionPartId: 'Q1',
    evidenceIds: ['E1', 'E2'],
    need: 'criterion',
    provides: 'fact',
    usage: 'supporting_evidence',
  };
  const referencedGap = {
    type: 'conclusion',
    context: 'current_question',
    questionPartId: 'Q1',
  };
  it('resolves both references from trusted data without generated scope or anchor prose', async () => {
    const response = {
      scope: undefined,
      support: [identified],
      remainingRequirements: [referencedGap],
    };
    expect(await assess(query, response)).toMatchObject({
      supporting: true,
      remainingRequirements: [{ ...gap, anchor: query }],
      excerpts,
    });
    expect(
      await assess(query, {
        ...response,
        remainingRequirements: [{ ...referencedGap, questionPartId: 'Q2' }],
      }),
    ).toBeUndefined();
    expect(
      await assess(query, {
        ...response,
        remainingRequirements: [{ ...referencedGap, anchor: 'untrusted' }],
      }),
    ).toBeUndefined();
  });

  it('only checks a proposed result against the same previous question', async () => {
    const card = {
      ...source,
      question: 'How many players are on the court?',
      answerMd: 'There are 10 players on the court.',
    };
    const question = 'Is the answer 25?';
    const response = {
      scope: undefined,
      support: [{ ...identified, evidenceIds: ['E1'] }],
      remainingRequirements: [referencedGap],
    };
    expect(await assess(question, response, card, card.question)).toMatchObject(
      {
        coverage: 'partial',
        excerpts: [card.answerMd],
        supporting: true,
      },
    );
    expect(await assess(question, response, card)).toBeUndefined();
    expect(
      await assess(question, response, card, 'How long is the court?'),
    ).toBeUndefined();
  });
  it.each(['Did the Enlightenment begin in 1789?', '启蒙运动始于1789年吗？'])(
    'resolves current-turn evidence IDs for %s',
    async (question) => {
      expect(
        await assess(question, {
          scope: question,
          support: [identified],
          remainingRequirements: [{ ...gap, anchor: question }],
        }),
      ).toMatchObject({ scope: question, excerpts, supporting: true });
    },
  );

  it.each([
    [
      'Did the festival begin in 1880?',
      'When did the festival begin?',
      'The festival equipment weighs 1000 kg.',
    ],
    [
      'Did the festival begin in 1880?',
      'When did the festival begin?',
      'The festival welcomed 1500 participants.',
    ],
    [
      'Did the festival begin in 1880?',
      'When did the festival begin?',
      'The festival ended in 1870.',
    ],
    [
      'Did the French Revolution begin in 1788?',
      'When did the American Revolution start?',
      'The American Revolution began in 1775.',
    ],
    [
      '启蒙运动始于1789年吗？',
      '法国大革命何时爆发？',
      '法国大革命于1789年爆发。',
    ],
    ['启蒙运动始于1789年吗？', '启蒙运动何时结束？', '启蒙运动于1815年结束。'],
    [
      '启蒙运动始于1789年吗？',
      '启蒙运动何时开始？',
      '启蒙运动影响了1000名学生。',
    ],
  ])(
    'rejects unrelated dates and quantities for %s (%s, %s)',
    async (question, title, answerMd) => {
      expect(
        await assess(
          question,
          {
            scope: undefined,
            support: [{ ...identified, evidenceIds: ['E1'] }],
            remainingRequirements: [referencedGap],
          },
          { ...source, question: title, answerMd },
        ),
      ).toBeUndefined();
    },
  );

  it('keeps published aliases and a verified range', async () => {
    expect(
      await assess(
        'Did the Age of Reason begin in 1789?',
        {
          support: [identified],
          remainingRequirements: [referencedGap],
        },
        { ...source, similarQuestions: ['When was the Age of Reason?'] },
      ),
    ).toMatchObject({ supporting: true, excerpts });
  });

  it.each([
    { ...binding, excerpts: ['Invented.'] },
    { ...binding, part: 'Is another event dated 1789?' },
    { ...binding, usage: 'direct_answer' },
    { ...binding, provides: 'example' },
    { ...identified, evidenceIds: ['E1', 'E99'] },
    { ...identified, questionPartId: 'Q2' },
    { ...identified, cardId: 'foreign' },
    { ...identified, excerpts: ['Invented.'] },
  ])('refuses ungrounded support %#', async (item) => {
    expect(await assess(query, { support: [item] })).toBeUndefined();
  });

  it.each([
    'If the treaty starts in 1789, what follows?',
    'Is a 1789 kg load stable?',
    'With 50 students, did the Enlightenment begin in 1789?',
    '已知初始种群为1789，是否稳定？',
    'Did the Enlightenment begin in 1789 or 1810?',
    'Who started this? Did the Enlightenment begin in 1789?',
    'Is 1789 a date for the Enlightenment? Explain another topic.',
    'Assume a fixed population. Did the Enlightenment begin in 1789?',
    '何时结束？启蒙运动始于1789年吗？',
  ])('does not drop conditions or ambiguous values in %s', async (question) => {
    for (const item of [identified, { ...binding, part: question }]) {
      expect(
        await assess(question, {
          scope: question,
          support: [{ ...item, need: 'fact' }],
          remainingRequirements: [{ ...gap, anchor: question }],
        }),
      ).toBeUndefined();
    }
  });

  it('does not authorise a full answer, a foreign anchor or a conflicting premise', async () => {
    expect(
      await assess(query, {
        coverage: 'full',
        support: [
          { ...binding, part: anchor, need: 'fact', usage: 'direct_answer' },
        ],
        remainingRequirements: [],
      }),
    ).toBeUndefined();
    expect(
      await assess(query, {
        remainingRequirements: [{ ...gap, anchor: 'fabricated' }],
      }),
    ).toBeUndefined();
    expect(await assess(query, { conditionsMatch: false })).toBeUndefined();
  });
});

describe('ordered Lecture time evidence IDs', () => {
  const question = 'Did the Age of Reason begin with the fall of the Bastille?';
  const pair =
    'When did the North Gallery open and when did the South Gallery open?';
  const sources = [
    {
      cardId: 'a',
      question: 'When did the Enlightenment happen?',
      answerMd:
        'The period extends from the 1680s to 1815. An earlier start is sometimes dated to 1637.',
    },
    {
      cardId: 'b',
      question: 'When did the fortress fall?',
      answerMd: 'The fortress fell in July.',
    },
  ];
  const galleries = [
    {
      cardId: 'a',
      question: 'When did the North Gallery open?',
      answerMd: 'The North Gallery opened in April.',
    },
    {
      cardId: 'b',
      question: 'When did the South Gallery open?',
      answerMd: 'The South Gallery opened in September.',
    },
  ];
  const matched = {
    questionPartId: 'Q1',
    conditionStatus: 'matched',
    cardId: 'a',
    evidenceIds: ['E1', 'E2'],
  };
  const missing = { questionPartId: 'Q2', conditionStatus: 'missing_fact' };
  const relation = { ...missing, questionPartId: 'Q3' };
  const second = {
    ...matched,
    questionPartId: 'Q2',
    cardId: 'b',
    evidenceIds: ['E3'],
  };
  async function run(
    query: string,
    bindings: unknown[],
    extra: Record<string, unknown> = {},
    cards = sources,
    previousQuestion?: string,
  ) {
    const decision = {
      candidateIds: [] as string[],
      status: '',
      durationMs: 0,
    };
    const report = jest.fn();
    let payload: Record<string, unknown> = {};
    const result = await assessProfessorAnswer(
      {
        name: 'fixture',
        async *stream({ messages }) {
          payload = JSON.parse(messages[1].content) as Record<string, unknown>;
          yield await Promise.resolve(JSON.stringify({ bindings, ...extra }));
        },
      },
      { model: 'fixture', apiKey: 'unused', baseUrl: 'local' },
      query,
      cards,
      'en',
      undefined,
      previousQuestion,
      report,
      { checkEquivalence: true, decision },
    );
    return { result, decision, report, payload };
  }

  it.each([
    [question, 'the fall of the Bastille'],
    [
      'Was the storming of the Bastille the starting point of the Enlightenment?',
      'the storming of the Bastille',
    ],
    [
      'Had the Enlightenment already begun by the time the Bastille fell?',
      'the Bastille fell',
    ],
    [
      'Did the Age of Reason start when the French Revolution broke out?',
      'the French Revolution broke out',
    ],
    ['启蒙运动始于攻占巴士底狱吗？', '攻占巴士底狱'],
  ])(
    'binds an available chronology while keeping the missing event in %s',
    async (query, event) => {
      const { result, payload, decision } = await run(query, [
        matched,
        missing,
        relation,
      ]);
      expect(payload.questionParts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: 'Q2', text: event }),
        ]),
      );
      expect(result).toMatchObject({
        scope: query,
        coverage: 'partial',
        supporting: true,
        excerpts: [
          'The period extends from the 1680s to 1815.',
          'An earlier start is sometimes dated to 1637.',
        ],
        remainingRequirements: [
          { type: 'fact', anchor: event, context: 'current_question' },
          { type: 'conclusion', anchor: query, context: 'current_question' },
        ],
      });
      expect(result?.equivalent).toBeUndefined();
      expect(decision).toMatchObject({ conditionStatus: 'missing_fact' });
    },
  );
  it('keeps the relation unresolved when both dates but no relationship were supplied', async () => {
    const { result } = await run(question, [matched, second, relation]);
    expect(result).toMatchObject({
      coverage: 'partial',
      supporting: true,
      remainingRequirements: [
        { type: 'conclusion', anchor: question, context: 'current_question' },
      ],
    });
  });
  it('distinguishes conflict from no facts without accepting either', async () => {
    const conflict = await run(question, [
      matched,
      { ...missing, conditionStatus: 'conflict' },
      relation,
    ]);
    expect(conflict.result).toBeUndefined();
    expect(conflict.decision).toMatchObject({
      conditionStatus: 'conflict',
      rejected: ['conditions_mismatch'],
    });
    const absent = await run(question, [
      { ...missing, questionPartId: 'Q1' },
      missing,
      relation,
    ]);
    expect(absent.result).toBeUndefined();
    expect(absent.decision).toMatchObject({ conditionStatus: 'missing_fact' });
    expect(absent.decision).not.toHaveProperty('rejected');
  });
  it('needs distinct evidence before treating an event relationship as fully answered', async () => {
    const third = { ...second, questionPartId: 'Q3' };
    expect(
      (await run(question, [matched, second, third])).result,
    ).toBeUndefined();
    const withLink = [
      sources[0],
      {
        ...sources[1],
        answerMd:
          sources[1].answerMd +
          ' The Age of Reason was already under way when the Bastille fell.',
      },
    ];
    const { result } = await run(
      question,
      [matched, second, { ...third, evidenceIds: ['E4'] }],
      {},
      withLink,
    );
    expect(result?.coverage).toBe('full');
    expect(result?.equivalent).toBeUndefined();
  });
  it('does not treat an overlong answer as a single fact', async () => {
    const withSentences = (n: number) => [
      { ...sources[0], answerMd: 'The movement began earlier. '.repeat(n) },
    ];
    expect(
      (await run(question, [], {}, withSentences(31))).payload,
    ).toHaveProperty('questionParts');
    expect(
      (await run(question, [], {}, withSentences(32))).payload,
    ).not.toHaveProperty('questionParts');
  });
  it('requires all IDs exactly once, correct ownership and no mixed or contradictory fields', async () => {
    for (const bad of [
      { ...matched, evidenceIds: ['E3'] },
      { ...matched, evidenceIds: ['E1', 'E1'] },
      { ...matched, evidenceIds: ['E99'] },
      { ...matched, cardId: 'unknown' },
      { ...matched, questionPartId: 'Q2' },
      { ...matched, questionPartId: 'Q99' },
      { ...matched, excerpts: ['invented'] },
      { ...matched, conditionStatus: 'missing_fact' },
      { ...matched, conditionStatus: 'guess' },
      { ...matched, part: 'free text' },
    ]) {
      expect(
        (await run(question, [bad, missing, relation])).result,
      ).toBeUndefined();
    }
    for (const extra of [
      { conditionsMatch: false },
      { coverage: 'full' },
      { support: [matched] },
      { equivalent: true },
      { scope: 'wrong' },
    ]) {
      expect(
        (await run(question, [matched, missing, relation], extra)).result,
      ).toBeUndefined();
    }
    expect((await run(question, [matched, missing])).result).toBeUndefined();
    expect(
      (
        await run(question, [
          matched,
          missing,
          { ...second, questionPartId: 'Q3' },
        ])
      ).result,
    ).toBeUndefined();
  });
  it('keeps independently answerable clauses separate and verifies both cards for full coverage', async () => {
    const a = { ...matched, evidenceIds: ['E1'] },
      b = { ...second, evidenceIds: ['E2'] };
    const single = await run(pair, [a, missing], {}, galleries);
    expect(single.result).toMatchObject({
      scope: 'When did the North Gallery open',
      coverage: 'partial',
      missingRequirements: ['when did the South Gallery open?'],
    });
    expect(single.result?.supporting).toBeUndefined();
    const both = await run(pair, [b, a], {}, galleries);
    const swapped = [
      { ...b, questionPartId: 'Q1' },
      { ...a, questionPartId: 'Q2' },
    ];
    expect((await run(pair, swapped, {}, galleries)).result).toBeUndefined();
    expect(both.result).toMatchObject({
      coverage: 'full',
      selections: [
        { cardId: 'a', excerpts: [galleries[0].answerMd] },
        { cardId: 'b', excerpts: [galleries[1].answerMd] },
      ],
    });
    expect(
      (await run(pair, [a, { ...a, questionPartId: 'Q2' }], {}, galleries))
        .result,
    ).toBeUndefined();
  });
  it.each([
    'Did the Enlightenment begin in 1789?',
    'If A started when B ended, why?',
    'When A changes, when does B change?',
    'When did it start and when did it end?',
    'Did the movement not begin with the revolt?',
    'Did the lecture begin with a joke?',
    'When did A begin and when did its successor end?',
    '请分析始于改革的社会变化',
    '启蒙运动并非始于攻占巴士底狱吗？',
    'Did X begin before １７８９?',
    'When did A begin and when did B begin and when did C begin?',
  ])(
    'keeps proposals, ambiguous or dependent queries on existing paths: %s',
    async (query) => {
      expect(
        (await run(query, [matched, missing, relation])).payload,
      ).not.toHaveProperty('questionParts');
    },
  );
  it('retains the normal continuation protocol', async () => {
    expect(
      (await run(question, [], {}, sources, 'Tell me more.')).payload,
    ).not.toHaveProperty('questionParts');
  });
});

describe('professor question retrieval', () => {
  it('indexes the last paragraph, one-letter variables and answer-only terms', () => {
    const question = 'What is T?';
    const answerMd = 'An explanation.\n'.repeat(300) + '最终条件 Ω';
    const parts = qaParts([
      {
        cardId: 'a',
        type: 'professor_qa',
        approvedPayload: { question, answerMd },
      },
    ]);
    expect(parts[0].answerTerms).toContain('条件');
    expect(qaTerms('m 与 M 不相同')).toEqual(
      expect.arrayContaining(['m', 'case4d']),
    );
    expect(
      parts
        .slice(1)
        .map((p) => p.text.slice(question.length + 1))
        .join(''),
    ).toBe(answerMd);
    expect(
      fuseQa([
        [{ cardId: 'a' }, { cardId: 'a' }],
        [{ cardId: 'b' }, { cardId: 'a' }],
      ]),
    ).toEqual(['a', 'b']);
  });
  it('keeps a formula together when a long answer crosses a window boundary', () => {
    const formula = '$$' + 'x = 1 +\n'.repeat(100) + '1$$';
    const answerMd = 'a'.repeat(2100) + formula + 'b'.repeat(100);
    const parts = qaParts([
      {
        cardId: 'm',
        type: 'professor_qa',
        approvedPayload: { question: 'Why?', answerMd },
      },
    ]);
    expect(parts.some((p) => p.text.includes(formula))).toBe(true);
    expect(
      parts
        .slice(1)
        .map((p) => p.text.slice(5))
        .join(''),
    ).toBe(answerMd);
  });
  it('rejects changed units even if the model claims full coverage', async () => {
    const answerMd = 'A 5 cm extension is within the elastic limit.';
    const answer = {
      cardId: 'a',
      question: 'What happens at 5 cm?',
      answerMd,
    };
    const reason = jest.fn();
    const decision = await assessProfessorAnswer(
      {
        name: 'fixture',
        async *stream() {
          yield await Promise.resolve(
            JSON.stringify({
              cardId: 'a',
              coverage: 'full',
              missingRequirements: [],
              conditionsMatch: true,
              support: [
                {
                  part: 'extension',
                  need: 'conclusion',
                  provides: 'conclusion',
                  excerpts: [answerMd],
                },
              ],
            }),
          );
        },
      },
      { model: 'fixture', apiKey: 'unused', baseUrl: 'local' },
      'Is a 5 m extension elastic?',
      [answer],
      'en',
      undefined,
      undefined,
      reason,
    );
    expect(decision).toBeUndefined();
    expect(reason).toHaveBeenCalledWith('unit_condition_changed');
  });
  it('rejects selection criteria offered as a definition even with a verbatim quote and a full verdict', async () => {
    const question = 'What is a sensor?';
    const quote = 'Choose the sensor to suit the environment.';
    const report = jest.fn();
    const decision = await assessProfessorAnswer(
      {
        name: 'fixture',
        async *stream() {
          yield await Promise.resolve(
            JSON.stringify({
              cardId: 'a',
              coverage: 'full',
              conditionsMatch: true,
              missingRequirements: [],
              support: [
                {
                  part: 'sensor',
                  need: 'definition',
                  provides: 'selection',
                  excerpts: [quote],
                },
              ],
            }),
          );
        },
      },
      { model: 'fixture', apiKey: 'unused', baseUrl: 'local' },
      question,
      [{ cardId: 'a', question: 'How do I choose a sensor?', answerMd: quote }],
      'en',
      undefined,
      undefined,
      report,
    );
    expect(decision).toBeUndefined();
    expect(report).toHaveBeenCalledWith('unsupported_evidence');
  });
  it.each([
    [
      'Compare A and B.',
      ['A', 'Compare'],
      ['definition', 'relationship'],
      false,
    ],
    [
      'Compare A and B.',
      ['A', 'B', 'Compare'],
      ['definition', 'definition', 'relationship'],
      true,
    ],
    ['甲与乙有何区别？', ['甲', '区别'], ['definition', 'relationship'], false],
    [
      '甲与乙有何区别？',
      ['甲', '乙', '区别'],
      ['definition', 'definition', 'relationship'],
      true,
    ],
    ['Is the equilibrium stable?', ['stable'], ['criterion'], false],
    ['该平衡是否稳定？', ['平衡', '稳定'], ['criterion', 'conclusion'], true],
  ] as const)(
    'checks both sides or the basis for a judgment in %s',
    async (question, parts, roles, accepted) => {
      const excerpts = parts.map((part) => 'Evidence for ' + part + '.');
      const support = parts.map((part, i) => ({
        part,
        need: roles[i],
        provides: roles[i],
        excerpts: [excerpts[i]],
      }));
      const decision = await assessProfessorAnswer(
        {
          name: 'fixture',
          async *stream() {
            yield await Promise.resolve(
              JSON.stringify({
                cardId: 'a',
                coverage: 'full',
                conditionsMatch: true,
                missingRequirements: [],
                support,
              }),
            );
          },
        },
        { model: 'fixture', apiKey: 'unused', baseUrl: 'local' },
        question,
        [{ cardId: 'a', question, answerMd: excerpts.join(' ') }],
        'auto',
      );
      expect(decision?.coverage).toBe(accepted ? 'full' : undefined);
    },
  );
  it.each([
    {
      cardId: 'ok',
      coverage: 'partial',
      conditionsMatch: true,
      scope: 'quest',
      missingRequirements: ['invented search terms'],
      excerpts: ['example'],
    },
    {
      cardId: 'ok',
      coverage: 'partial',
      conditionsMatch: true,
      scope: 'question',
      missingRequirements: ['question'],
      excerpts: ['example'],
    },
    {
      cardId: 'ok',
      coverage: 'partial',
      conditionsMatch: true,
      excerpts: ['example'],
    },
    {
      cardId: 'else',
      coverage: 'full',
      conditionsMatch: true,
      excerpts: ['example'],
    },
    {
      cardId: 'ok',
      coverage: 'full',
      conditionsMatch: false,
      excerpts: ['example'],
    },
    {
      cardId: 'ok',
      coverage: 'full',
      conditionsMatch: true,
      excerpts: ['invented'],
    },
  ])(
    'abstains on incomplete, contradictory or ungrounded verdicts',
    async (verdict) => {
      expect(
        await assessProfessorAnswer(
          {
            name: 'fake',
            async *stream() {
              yield await Promise.resolve(
                JSON.stringify({
                  missingRequirements: [],
                  ...verdict,
                  support: [
                    {
                      part: 'question',
                      need: 'fact',
                      provides: 'fact',
                      excerpts: verdict.excerpts,
                    },
                  ],
                }),
              );
            },
          },
          { apiKey: 'test', baseUrl: 'local', model: 'test' },
          'question',
          [
            {
              cardId: 'ok',
              question: 'question',
              answerMd: 'example',
            },
          ],
          'en',
        ),
      ).toBeUndefined();
    },
  );
  it.each([
    ['malformed', 'invalid_verdict'],
    ['provider failure', 'decision_provider_error'],
  ])('records %s without adopting a candidate', async (response, expected) => {
    const report = jest.fn();
    const decision = await assessProfessorAnswer(
      {
        name: 'fixture',
        async *stream() {
          if (response === 'provider failure')
            throw new Error('provider unavailable');
          yield await Promise.resolve(response);
        },
      },
      { apiKey: 'fixture', baseUrl: 'local', model: 'test' },
      'Why?',
      [{ cardId: 'a', question: 'Why?', answerMd: 'A reason.' }],
      'en',
      undefined,
      undefined,
      report,
    );
    expect(decision).toBeUndefined();
    expect(report).toHaveBeenCalledWith(expected);
  });

  it('defaults learner courses to the admin path and preserves explicit rollout lists', () => {
    const env = jest.replaceProperty(process, 'env', {});
    try {
      expect(qaRollout('another-course')).toBe('on');
    } finally {
      env.restore();
    }
    expect(qaRollout('one', '', '')).toBe('off');
    expect(qaRollout('one', 'two', 'three')).toBe('off');
    expect(qaRollout('one', 'one', '')).toBe('on');
    expect(qaRollout('one', 'one', 'one')).toBe('shadow');
  });
});
