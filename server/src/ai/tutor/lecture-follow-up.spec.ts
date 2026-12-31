import {
  followUpEvidenceMatches,
  lectureContext,
  lectureGapLookup,
  lectureLookup,
  resolveLectureFollowUp,
} from './lecture-follow-up';

const anchor = '为什么状态变量要有数值和单位？';
const user = (content: string) => ({ role: 'user', content });

describe('Lecture gap retrieval', () => {
  const prior = 'How does heating affect the pressure in a sealed vessel?';
  const title = 'The gas laws';
  const context = lectureContext(
    [user(prior), { role: 'assistant', content: 'Unverified answer' }],
    [{ question: title, cardId: 'gas' }],
  );

  it.each([
    [
      'Would that same explanation work in an open vessel?',
      'that same explanation',
    ],
    ['请用中文说明刚才的条件改变后有什么影响？', '刚才的条件'],
  ])(
    'resolves missing references in %s without assistant prose',
    (current, gap) => {
      const lookup = lectureGapLookup(
        current,
        [gap, gap],
        context,
        'changed_conditions',
        [title, 'Atmospheric pressure'],
      );
      expect(lookup.split('\n')).toEqual([
        current,
        title,
        prior,
        'Atmospheric pressure',
      ]);
      expect(lectureGapLookup(current, [gap], context, undefined)).toContain(
        prior,
      );
      for (const intent of ['independent', 'clarify'] as const) {
        expect(lectureGapLookup(current, [gap], context, intent, [title])).toBe(
          current,
        );
      }
    },
  );

  it('keeps explicitly independent subquestions scoped and uses available anchors for short follow-ups', () => {
    const next = 'What is a phase diagram?';
    expect(
      lectureGapLookup(
        'Can you explain this? ' + next,
        [next],
        context,
        undefined,
        [title],
      ),
    ).toBe(next);
    expect(
      lectureGapLookup(
        'At altitude?',
        ['At altitude?'],
        context,
        'changed_conditions',
      ),
    ).toContain(prior);
    expect(lectureGapLookup('Why?', ['Why?'], context, undefined)).toContain(
      prior,
    );
    expect(lectureGapLookup(next, [], undefined, undefined)).toBe(next);
  });

  it('retains both original comparison subjects in a bounded lexical search for an inherited contrast', () => {
    const original = 'How do convection and radiation transfer energy?';
    const transfer =
      'Would that same detailed explanation also work for an insulated container inside a new vacuum chamber?';
    const linked = {
      previousQuestion: original,
      previousAnswer: 'unverified',
      cardIds: [],
    };
    const query = lectureGapLookup(
      transfer,
      [transfer],
      linked,
      'changed_conditions',
      [],
      true,
    );
    expect(query).toBe(original + '\n' + transfer);
    expect(
      lectureGapLookup(transfer, [transfer], linked, 'independent', [], true),
    ).toBe(transfer);
  });

  it('bounds the query and includes only distinct missing spans beyond the current question', () => {
    const query = lectureGapLookup(
      'Does that hold?',
      ['temperature', ' temperature ', ''],
      undefined,
      'continue',
      [title, title, 'v'.repeat(800)],
    );
    expect(query.split('\n')).toEqual([
      'Does that hold?',
      'temperature',
      title,
      'v'.repeat(300),
    ]);
    expect(
      lectureGapLookup('x'.repeat(9000), [], context, 'continue'),
    ).toHaveLength(8000);
  });
});

describe('Lecture follow-up goal', () => {
  it('keeps bounded history for implicit references but resets on a topic change', () => {
    const prior = 'What caused the pressure to rise?';
    const history = [
      user(prior),
      { role: 'assistant', content: 'a'.repeat(2400) },
    ];
    const context = lectureContext(history, [
      { question: prior, cardId: 'pressure' },
    ]);
    expect(context?.previousAnswer).toHaveLength(1200);
    expect(context?.cardIds).toEqual(['pressure']);
    for (const text of [
      'Does that still work at altitude?',
      '换成中文。刚才的条件变了呢？',
    ]) {
      expect(lectureLookup(text, context)).toContain(prior);
      expect(lectureLookup(text, context, 'independent')).toBe(text);
    }
    expect(lectureLookup('What is a matrix?', context)).toBe(
      'What is a matrix?',
    );
    expect(
      lectureLookup('At altitude?', context, 'changed_conditions'),
    ).toContain(prior);
    expect(lectureContext([user(prior)], [])).toBeUndefined();
  });

  it('keeps the full question across languages and consecutive examples', () => {
    const goal = resolveLectureFollowUp('Can you give an example?', [
      user(anchor),
      user('可以解释一下吗？'),
    ]);
    expect(goal).toMatchObject({ kind: 'example', anchor, ambiguous: false });
    expect(goal?.target).toContain(anchor);
    expect(
      resolveLectureFollowUp('再举一个，换成动物种群', [
        user(anchor),
        user('可以举个例子吗？'),
      ]),
    ).toMatchObject({ kind: 'example', anchor, anotherExample: true });
  });

  it('starts a new topic when the user asks a complete question and clarifies multiple anchors', () => {
    expect(
      resolveLectureFollowUp('那轨迹是什么？', [user(anchor)]),
    ).toBeUndefined();
    expect(
      resolveLectureFollowUp('可以解释一下吗？', [
        user('什么是轨迹？什么是状态空间？'),
      ]),
    ).toMatchObject({ ambiguous: true });
    expect(resolveLectureFollowUp('这个呢？', [user(anchor)])).toMatchObject({
      kind: 'explain',
      ambiguous: false,
    });
  });

  it('carries forward the latest replacement unit without inheriting an earlier topic', () => {
    const question = '如果改用华氏度呢？';
    const goal = resolveLectureFollowUp(question, [user(anchor)])!;
    expect(goal.kind).toBe('condition');
    expect(followUpEvidenceMatches(goal, question, ['The room is 30°C.'])).toBe(
      false,
    );
    expect(
      followUpEvidenceMatches(goal, question, [
        '86°F is the same temperature as 30°C.',
      ]),
    ).toBe(true);
    const next = resolveLectureFollowUp('可以举个例子吗？', [
      user(anchor),
      user(question),
    ])!;
    expect(
      followUpEvidenceMatches(next, '可以举个例子吗？', ['The room is 30°C.']),
    ).toBe(false);
    expect(
      resolveLectureFollowUp('可以举个例子吗？', [
        user(anchor),
        user(question),
        user('什么是轨迹？'),
      ])?.changes,
    ).toEqual([]);
  });

  it('requires a measurement example for the anchored quantitative question', () => {
    const goal = resolveLectureFollowUp('可以举个例子吗？', [user(anchor)])!;
    expect(
      followUpEvidenceMatches(goal, '可以举个例子吗？', [
        'Sharks and tuna form a state space.',
      ]),
    ).toBe(false);
    expect(
      followUpEvidenceMatches(goal, '可以举个例子吗？', [
        '30°C describes the measured temperature.',
      ]),
    ).toBe(true);
  });

  it('distinguishes a request for the lecture wording from one for the professor QA', () => {
    expect(
      resolveLectureFollowUp('你刚才说的那句话，讲稿里怎么写？', [user(anchor)])
        ?.quotationSource,
    ).toBe('course_context');
    expect(
      resolveLectureFollowUp('可以引用教授的问答原文吗？', [user(anchor)])
        ?.quotationSource,
    ).toBe('professor_qa');
  });
});
