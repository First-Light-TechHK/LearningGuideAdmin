import { compileTeachingPackage } from '../ai/tutor/teaching-package-publication';
import { lectureReferenceMarkdown } from '../ai/tutor/lecture-references';
import { prepareReviewedLecture } from '../ai/tutor/lecture-teaching';
import { mergeApprovedCards } from './teaching-card-publication';
import type { PrismaService } from '../prisma/prisma.service';
import { TeachingCardsService } from './teaching-cards.service';
import { migrateReferenceContent } from './reference-card-content';

const draft = {
  type: 'concept',
  topic: '*',
  conceptId: 'vector',
  canonicalPoint: 'A vector is an element of a vector space.',
  bilingual: {
    conceptLabel: { en: 'Vector', zh: '向量' },
    summary: { en: 'Element of a vector space', zh: '向量空间的元素' },
    triggers: { en: ['vector'], zh: ['向量'] },
  },
  approvedPayload: {},
  useWhen: ['*'],
  doNotUseWhen: [],
  links: [],
  evidence: ['A vector is an element of a vector space.'],
  priority: 10,
};

// Modeling Life, Lesson 1, student dialogue about the cup of coffee.
const line = '所以在我们这个例子里，我们唯一关注的变量就是温度，其他都不考虑？';
const page = {
  id: 'lesson-1',
  title: '状态空间与向量',
  contentMd: 'S（中文）：' + line,
};
const definition = {
  type: 'concept',
  evidence: [line],
  approvedPayload: {
    definitionName: '状态变量',
    answerMd: '状态变量是描述系统在某一时刻状态的量。',
    sourcePageId: page.id,
  },
};

function setup() {
  const cards = {
    create: jest.fn<
      void,
      [{ data: Parameters<typeof mergeApprovedCards>[1][number] }]
    >(),
    findMany: jest.fn().mockResolvedValue([]),
    findFirst: jest.fn(),
    update: jest.fn<
      void,
      [
        {
          data: {
            draft: Record<string, unknown>;
            approved: Record<string, unknown>;
          };
        },
      ]
    >(),
  };
  const tx = {
    $executeRaw: jest.fn(),
    page: { findMany: jest.fn().mockResolvedValue([page]) },
    course: {
      findUnique: jest.fn().mockResolvedValue({ id: 'c' }),
      findUniqueOrThrow: jest
        .fn()
        .mockResolvedValue({ commerceCourseId: 'catalogue' }),
    },
    tutorTeachingCard: cards,
  };
  const service = new TeachingCardsService({
    $transaction: (fn: (client: typeof tx) => unknown) => fn(tx),
  } as unknown as PrismaService);
  return { service, cards };
}

describe('teaching entry types', () => {
  it('validates and publishes a book with its entire recommendation reason', async () => {
    const { service, cards } = setup();
    const reason = 'First paragraph.\n\nSecond paragraph, with every detail.';
    const payload = {
      kind: 'book',
      code: '',
      name: 'A Book [Part 1]',
      author: 'A. Author',
      explanation: reason,
      value: reason,
    };
    const save = (patch: Record<string, string>) =>
      service.save(
        'c',
        undefined,
        undefined,
        { type: 'ref_obj', approvedPayload: { ...payload, ...patch } },
        'editor',
      );
    for (const field of ['name', 'author', 'explanation', 'value']) {
      await expect(save({ [field]: '  ' })).rejects.toThrow();
    }
    await expect(save({ sourceUrl: 'file:///book' })).rejects.toThrow();
    expect(cards.create).not.toHaveBeenCalled();
    await save({});
    const { data } = cards.create.mock.calls[0][0];
    const stored = (data.approved as { approvedPayload: { code: string } })
      .approvedPayload;
    expect(stored.code).toMatch(/^BK-/);
    expect(data).toMatchObject({
      approved: {
        approvedPayload: { ...payload, code: stored.code },
      },
    });
    const authored = mergeApprovedCards(undefined, [data]);
    expect(authored).toMatchObject({
      cards: [
        {
          approvedPayload: {
            refObjects: [
              {
                kind: 'book',
                title: payload.name,
                author: payload.author,
                value: reason,
              },
            ],
          },
        },
      ],
    });
  });

  const misunderstanding = {
    type: 'misunderstanding',
    approvedPayload: {
      misunderstandingName: 'Model as a complete copy',
      misunderstandingDescription: 'A useful model must capture every detail.',
      answerMd: 'A model keeps details relevant to its purpose.',
      definitionIds: ['definition'],
      followUps: [{ cardId: 'question', depth: 'low' }],
    },
  };
  const dependencies = [
    { id: 'definition', draft: { type: 'concept' } },
    { id: 'question', draft: { type: 'professor_qa' } },
  ];

  it('keeps only scoped application keys on the card and rejects a different course', async () => {
    const { service, cards } = setup();
    cards.findMany.mockResolvedValue(dependencies);
    const link = {
      courseId: 'catalogue',
      lessonId: 'lesson',
      language: 'en-GB',
      questionHash: 'a'.repeat(64),
    };
    const save = (courseId: string) =>
      service.save(
        'c',
        undefined,
        undefined,
        {
          ...misunderstanding,
          approvedPayload: {
            ...misunderstanding.approvedPayload,
            applicationLinks: [{ ...link, courseId, answer: 'discard' }],
          },
        },
        'editor',
      );
    await save('catalogue');
    const approved = cards.create.mock.calls[0][0].data.approved;
    expect(approved).toMatchObject({
      approvedPayload: { applicationLinks: [link] },
    });
    expect(JSON.stringify(approved)).not.toContain('discard');
    await expect(save('other')).rejects.toThrow('INVALID_APPLICATION_LINK');
  });

  it('allows editing an existing misunderstanding with a historical source', async () => {
    const { service, cards } = setup();
    const legacy = {
      ...misunderstanding,
      evidence: ['A passage that was removed from the course.'],
      approvedPayload: {
        ...misunderstanding.approvedPayload,
        sourcePageId: 'removed-page',
      },
    };
    cards.findMany.mockResolvedValue(dependencies);
    cards.findFirst.mockResolvedValue({ revision: 1, draft: legacy });
    await service.save('c', 'issue', 1, legacy, 'editor');
    expect(cards.update.mock.calls[0][0].data.draft).toMatchObject({
      evidence: legacy.evidence,
      approvedPayload: { sourcePageId: 'removed-page' },
    });
  });

  it.each([0, 1, 2, 3, 4, 5, 6, 7])(
    'saves optional misconception fields (%i)',
    async (mask) => {
      const { service, cards } = setup();
      cards.findMany.mockResolvedValue(dependencies);
      const {
        misunderstandingName,
        answerMd,
        misunderstandingDescription,
        definitionIds,
        followUps,
      } = misunderstanding.approvedPayload;
      await service.save(
        'c',
        undefined,
        undefined,
        {
          type: 'misunderstanding',
          approvedPayload: {
            misunderstandingName,
            answerMd,
            ...(mask & 1 && { misunderstandingDescription }),
            ...(mask & 2 && { definitionIds }),
            ...(mask & 4 && { followUps }),
          },
        },
        'editor',
      );
      expect(cards.create.mock.calls[0][0].data.approved).toMatchObject({
        approvedPayload: {
          misunderstandingDescription:
            mask & 1 ? misunderstandingDescription : '',
          definitionIds: mask & 2 ? definitionIds : [],
          followUps: mask & 4 ? followUps : [],
        },
      });
    },
  );

  it('validates misunderstanding links, depth, and parent cycles before saving', async () => {
    const { service, cards } = setup();
    cards.findMany.mockResolvedValue(dependencies);
    await service.save('c', undefined, undefined, misunderstanding, 'editor');
    expect(cards.create.mock.calls[0][0].data.approved).toMatchObject({
      links: ['definition', 'question'],
    });
    cards.create.mockClear();
    for (const patch of [
      { definitionIds: 'definition' },
      { followUps: 'question' },
      { misunderstandingName: '' },
      { answerMd: '' },
      { followUps: [{ cardId: 'question', depth: 'other' }] },
      { definitionIds: ['question'] },
      { parentId: 'definition' },
    ]) {
      await expect(
        service.save(
          'c',
          undefined,
          undefined,
          {
            ...misunderstanding,
            approvedPayload: { ...misunderstanding.approvedPayload, ...patch },
          },
          'editor',
        ),
      ).rejects.toThrow();
    }
    cards.findMany.mockResolvedValue([
      ...dependencies,
      {
        id: 'parent',
        draft: {
          type: 'misunderstanding',
          approvedPayload: { parentId: 'issue' },
        },
      },
    ]);
    await expect(
      service.save(
        'c',
        'issue',
        1,
        {
          ...misunderstanding,
          approvedPayload: {
            ...misunderstanding.approvedPayload,
            parentId: 'parent',
          },
        },
        'editor',
      ),
    ).rejects.toThrow('MISUNDERSTANDING_LINK_INVALID');
    expect(cards.create).not.toHaveBeenCalled();
    expect(cards.update).not.toHaveBeenCalled();
  });

  it('creates a linked Professor Q&A in the same transaction and keeps it out of the current Tutor package', async () => {
    const { service, cards } = setup();
    const related = {
      key: 'new:qa',
      draft: {
        type: 'professor_qa',
        approvedPayload: {
          question: 'What does a map omit?',
          answerMd: 'Street names.',
        },
      },
    };
    cards.create.mockImplementationOnce(({ data }) => data as never);
    cards.findMany.mockImplementationOnce(() =>
      Promise.resolve([
        dependencies[0],
        {
          id: cards.create.mock.calls[0][0].data.id,
          draft: { type: 'professor_qa' },
        },
      ]),
    );
    await service.save(
      'c',
      undefined,
      undefined,
      {
        ...misunderstanding,
        approvedPayload: {
          ...misunderstanding.approvedPayload,
          followUps: [{ cardId: related.key, depth: 'high' }],
        },
      },
      'editor',
      undefined,
      [related],
    );
    const [question, issue] = cards.create.mock.calls.map(
      ([call]) => call.data,
    );
    expect(question.approved).toMatchObject({
      approvedPayload: { socraticOnly: true },
    });
    expect(issue.approved).toMatchObject({
      approvedPayload: { followUps: [{ cardId: question.id, depth: 'high' }] },
    });
    expect(mergeApprovedCards(undefined, [question, issue])).toBeUndefined();
  });

  it('saves a misunderstanding with a new definition and one low follow-up without source excerpts', async () => {
    const { service, cards } = setup();
    cards.create.mockImplementation(({ data }) => data as never);
    cards.findMany.mockImplementation(() =>
      Promise.resolve(
        cards.create.mock.calls.map(([{ data }]) => ({
          id: data.id,
          draft: data.approved,
        })),
      ),
    );

    await service.save(
      'c',
      undefined,
      undefined,
      {
        type: 'misunderstanding',
        evidence: [],
        approvedPayload: {
          misunderstandingName: '一个英文单词一定等于一个 Token',
          misunderstandingDescription: '学生按英文单词数直接计算 Token 数。',
          answerMd: '一个英文单词可能被分成一个或多个 Token。',
          definitionIds: ['new:definition'],
          followUps: [{ cardId: 'new:question', depth: 'low' }],
        },
      },
      'editor',
      undefined,
      [
        {
          key: 'new:definition',
          draft: {
            type: 'concept',
            evidence: [''],
            approvedPayload: {
              definitionName: 'Token',
              answerMd: 'Token 是分词器切分文本得到的单位。',
            },
          },
        },
        {
          key: 'new:question',
          draft: {
            type: 'professor_qa',
            evidence: [''],
            approvedPayload: {
              question:
                '假设分词器把 unhappy 切成 [un] [happy]，这里有几个 Token？',
              answerMd: '有两个 Token，分别是 [un] 和 [happy]。',
            },
          },
        },
      ],
    );

    const [linkedDefinition, linkedQuestion, issue] =
      cards.create.mock.calls.map(([call]) => call.data);
    expect(linkedDefinition.approved).toMatchObject({
      type: 'concept',
      evidence: [],
    });
    expect(linkedQuestion.approved).toMatchObject({
      type: 'professor_qa',
      evidence: [],
      approvedPayload: { socraticOnly: true },
    });
    expect(issue.approved).toMatchObject({
      approvedPayload: {
        definitionIds: [linkedDefinition.id],
        followUps: [{ cardId: linkedQuestion.id, depth: 'low' }],
      },
    });
  });

  it('stores a single name and explanation while publishing a v1-compatible reference', async () => {
    const { service, cards } = setup();
    const content = {
      code: 'L3-F02',
      name: '状态向量',
      explanation: '每个分量代表一个种群。',
      kind: 'latex',
      value: 'x+y',
    };
    await service.save(
      'c',
      undefined,
      undefined,
      {
        type: 'ref_obj',
        approvedPayload: content,
        referenceAliases: ['Former-02'],
      },
      'editor',
    );
    const data = cards.create.mock.calls[0][0].data;
    expect(data.approved).toEqual({
      type: 'ref_obj',
      approvedPayload: content,
      referenceAliases: ['Former-02'],
    });
    const authored = mergeApprovedCards(
      {
        cards: [],
        glossary: [
          {
            conceptId: data.id,
            label: { en: 'Old name', zh: '' },
            aliases: { en: [], zh: [] },
          },
        ],
      },
      [data],
    )!;
    const pkg = compileTeachingPackage({
      courseId: 'c',
      releaseId: 'r',
      snapshot: { pages: [] },
      authored,
    });
    const [card] = pkg.cards;
    expect(card.bilingual.summary).toEqual({ en: content.explanation, zh: '' });
    expect(card.approvedPayload).toMatchObject({
      aliases: ['Former-02'],
      refObjects: [{ id: data.id, code: content.code, value: content.value }],
    });
    expect(
      migrateReferenceContent(
        {
          ...card,
          bilingual: {
            ...card.bilingual,
            conceptLabel: { en: '', zh: content.name },
            summary: { en: '', zh: content.explanation },
          },
        },
        data.id,
      ),
    ).toEqual(data.approved);
  });

  it('saves the main question, professor answer and references from a legacy payload', async () => {
    const { service, cards } = setup();
    const ref = {
      id: 'fig',
      label: '图',
      kind: 'latex',
      value: 'x',
      requires: [],
    };
    const answerMd = '教授的回答 [图](refobj:fig)';
    await service.save(
      'c',
      undefined,
      undefined,
      {
        type: 'professor_qa',
        approvedPayload: {
          question: '主问题？',
          answerMd,
          refObjects: [ref],
          variants: ['旧问法'],
          keywords: ['词'],
        },
      },
      'editor',
    );
    const saved = cards.create.mock.calls[0][0].data.approved;
    expect(saved).toMatchObject({
      bilingual: { triggers: { en: [], zh: ['主问题？'] } },
    });
    expect(saved).toHaveProperty('approvedPayload', {
      question: '主问题？',
      answerMd,
      refObjects: [ref],
    });
  });

  it('normalizes each line of similar questions and publishes the list', async () => {
    const { service, cards } = setup();
    const approvedPayload = {
      question: 'What is a state?',
      answerMd: 'The condition of the system at a given time.',
      similarQuestions: ['How do we define a state?', '状态是什么？'],
    };
    await service.save(
      'c',
      undefined,
      undefined,
      {
        type: 'professor_qa',
        approvedPayload: {
          ...approvedPayload,
          similarQuestions: [
            ' How do we define a state? \r\n\r\n状态是什么？ ',
            ' ',
          ],
        },
      },
      'editor',
    );
    const data = cards.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      draft: { approvedPayload },
      approved: { approvedPayload },
    });
    const pkg = compileTeachingPackage({
      courseId: 'c',
      releaseId: 'r',
      snapshot: { pages: [] },
      authored: mergeApprovedCards(undefined, [data])!,
    });
    expect(pkg.cards[0]).toMatchObject({
      approvedPayload,
      bilingual: { triggers: { en: [approvedPayload.question], zh: [] } },
    });
  });

  it('rejects similar questions containing non-text items', async () => {
    const { service, cards } = setup();
    await expect(
      service.save(
        'c',
        undefined,
        undefined,
        {
          type: 'professor_qa',
          approvedPayload: {
            question: 'Q',
            answerMd: 'A',
            similarQuestions: ['Another question?', 42],
          },
        },
        'editor',
      ),
    ).rejects.toThrow('INVALID_TEACHING_CARD');
    expect(cards.create).not.toHaveBeenCalled();
  });

  it('keeps similar questions when omitted and clears them on explicit updates', async () => {
    const { service, cards } = setup();
    const draft = {
      type: 'professor_qa',
      approvedPayload: { question: 'What is a state?', answerMd: 'Answer.' },
    };
    const similarQuestions = ['How do we define a state?'];
    cards.findFirst.mockResolvedValueOnce({
      revision: 1,
      draft: {
        ...draft,
        approvedPayload: { ...draft.approvedPayload, similarQuestions },
      },
    });
    await service.save('c', 'qa', 1, draft, 'editor');
    const first = cards.update.mock.calls[0][0].data;
    expect(first).toMatchObject({
      draft: { approvedPayload: { similarQuestions } },
      approved: { approvedPayload: { similarQuestions } },
    });

    cards.findFirst.mockResolvedValueOnce({ revision: 2, draft: first.draft });
    await service.save(
      'c',
      'qa',
      2,
      {
        ...draft,
        approvedPayload: { ...draft.approvedPayload, similarQuestions: [] },
      },
      'editor',
    );
    expect(cards.update.mock.calls[1][0].data).toMatchObject({
      draft: { approvedPayload: { similarQuestions: [] } },
      approved: { approvedPayload: { similarQuestions: [] } },
    });
  });

  it.each(['State variable', '状态变量', '状态 variable'])(
    'saves a language-neutral definition and publishes its bound passage: %s',
    async (name) => {
      const { service, cards } = setup();
      await service.save(
        'c',
        undefined,
        undefined,
        {
          ...definition,
          approvedPayload: {
            ...definition.approvedPayload,
            definitionName: name,
          },
        },
        'editor',
      );
      const data = cards.create.mock.calls[0][0].data;
      const authored = mergeApprovedCards(undefined, [data])!;
      const pkg = compileTeachingPackage({
        courseId: 'c',
        releaseId: 'r',
        snapshot: { pages: [page] },
        authored,
      });
      expect(pkg.sources[0].anchor.pageId).toBe(page.id);
      expect(pkg.cards[0].approvedPayload).toMatchObject({
        definitionName: name,
      });
    },
  );

  it('publishes a definition without a source and drops a stale page id', async () => {
    const { service, cards } = setup();
    await service.save(
      'c',
      undefined,
      undefined,
      { ...definition, evidence: [] },
      'editor',
    );
    const authored = mergeApprovedCards(undefined, [
      cards.create.mock.calls[0][0].data,
    ])!;
    const pkg = compileTeachingPackage({
      courseId: 'c',
      releaseId: 'r',
      snapshot: { pages: [page] },
      authored,
    });
    expect(pkg.sources).toEqual([]);
    expect(pkg.cards[0].sourceSupport).toEqual([]);
    expect(pkg.cards[0].approvedPayload).not.toHaveProperty('sourcePageId');
    const lecture = prepareReviewedLecture(
      {
        id: 'r',
        courseId: 'c',
        versionTag: 'test',
        pages: [page],
        teachingPackage: pkg,
      },
      '状态变量是什么？',
    );
    expect(lecture.kind).toBe('reviewed');
    expect(lecture.trace.selectedCardIds).toEqual([pkg.cards[0].cardId]);
    expect(lecture.trace.sourceIds).toEqual([]);
  });

  it.each([
    { ...definition, evidence: ['missing passage'] },
    {
      ...definition,
      approvedPayload: { ...definition.approvedPayload, definitionName: '  ' },
    },
    {
      ...definition,
      approvedPayload: {
        ...definition.approvedPayload,
        answerMd: '[Figure](refobj:figure)',
      },
    },
    {
      ...definition,
      approvedPayload: { ...definition.approvedPayload, answerMd: '$$x=1$$' },
    },
  ])('rejects incomplete or unbound definitions', async (invalid) => {
    const { service, cards } = setup();
    await expect(
      service.save('c', undefined, undefined, invalid, 'editor'),
    ).rejects.toThrow();
    expect(cards.create).not.toHaveBeenCalled();
  });

  it('retains the original bilingual content across edits without publishing the archive', async () => {
    const { service, cards } = setup();
    cards.findFirst.mockResolvedValue({ draft, revision: 1 });
    await service.save('c', 'old', 1, definition, 'editor');
    expect(cards.update.mock.calls[0][0].data.draft.legacyDefinition).toEqual(
      draft,
    );
    expect(cards.update.mock.calls[0][0].data.approved).not.toHaveProperty(
      'legacyDefinition',
    );
    cards.findFirst.mockResolvedValue({
      draft: { ...definition, legacyDefinition: draft },
      revision: 2,
    });
    await service.save('c', 'old', 2, definition, 'editor');
    expect(cards.update.mock.calls[1][0].data.draft.legacyDefinition).toEqual(
      draft,
    );
  });

  it.each([
    ['latex', 'T(t)', '用公式解释状态变量'],
    [
      'image',
      '12345678-1234-1234-1234-123456789012.png',
      '结合图片解释状态变量',
    ],
  ])(
    'replays a published definition by name or dialogue with its %s exhibit',
    async (kind, value, questionWithExhibit) => {
      const { service, cards } = setup();
      await service.save(
        'c',
        undefined,
        undefined,
        {
          type: 'ref_obj',
          bilingual: {
            conceptLabel: { en: 'Temperature' },
            summary: { en: 'Temperature over time' },
          },
          approvedPayload: {
            code: 'F-1',
            refObjects: [{ kind, value }],
          },
        },
        'editor',
      );
      const exhibit = cards.create.mock.calls[0][0].data;
      const answerMd =
        definition.approvedPayload.answerMd +
        ' [温度](refobj:' +
        exhibit.id +
        ')';
      await service.save(
        'c',
        undefined,
        undefined,
        {
          ...definition,
          approvedPayload: { ...definition.approvedPayload, answerMd },
        },
        'editor',
      );
      const saved = cards.create.mock.calls[1][0].data;
      const release = {
        id: 'r',
        versionTag: 'test',
        courseId: 'c',
        pages: [page],
        teachingPackage: compileTeachingPackage({
          courseId: 'c',
          releaseId: 'r',
          snapshot: { pages: [page] },
          authored: mergeApprovedCards(undefined, [exhibit, saved])!,
        }),
      };
      for (const question of [
        '什么是状态变量？',
        line + '这句话指什么？',
        questionWithExhibit,
      ]) {
        const result = prepareReviewedLecture(release, question);
        expect(result.kind).toBe('reviewed');
        expect(result.trace.selectedCardIds).toContain(saved.id);
        if (result.kind === 'reviewed') {
          expect(result.outputContract).toContain('supplementary definition');
          expect(result.knowledge).toContain(answerMd);
          expect(result.knowledge).toContain(line);
          const ref = result.references.find((item) => item.id === exhibit.id);
          expect(ref).toBeDefined();
          expect(
            lectureReferenceMarkdown(ref!, 'c', 'learner-course', release.id),
          ).toContain(
            kind === 'image'
              ? '/api/user/courses/learner-course/images/' + value
              : '$$' + value + '$$',
          );
        }
      }
    },
  );

  it.each(['concept', 'misreading'])(
    'publishes an English-only %s without fabricated translations',
    async (type) => {
      const { service, cards } = setup();
      const bilingual = {
        conceptLabel: { en: 'Vector', zh: '' },
        summary: { en: 'An element of a vector space.', zh: '' },
        triggers: { en: ['vector'], zh: [] },
      };
      await service.save(
        'c',
        undefined,
        undefined,
        { ...draft, type, bilingual },
        'editor',
      );
      expect(cards.create.mock.calls[0]).toMatchObject([
        { data: { approved: { type, bilingual } } },
      ]);
    },
  );
  it('writes the first revision and makes it available for release on create', async () => {
    const { service, cards } = setup();
    await service.save(
      'c',
      undefined,
      undefined,
      { ...draft, reviewerId: 'from-body' },
      'editor',
    );
    expect(cards.create).toHaveBeenCalledWith({
      data: {
        id: expect.any(String) as string,
        courseId: 'c',
        additionPosition: 0,
        draft,
        approved: draft,
        approvedRevision: 1,
        reviewerId: 'editor',
      },
    });
  });

  it.each(['frame', 'lens', 'source', 'boundary', 'teaching_move'])(
    'rejects creating or switching to the legacy type %s',
    async (type) => {
      const { service, cards } = setup();
      cards.findFirst.mockResolvedValue({ draft, revision: 1 });
      await expect(
        service.save('c', undefined, undefined, { ...draft, type }, 'editor'),
      ).rejects.toThrow('INVALID_TEACHING_CARD');
      await expect(
        service.save('c', 'card', 1, { ...draft, type }, 'editor'),
      ).rejects.toThrow('INVALID_TEACHING_CARD');
      expect(cards.create).not.toHaveBeenCalled();
      expect(cards.update).not.toHaveBeenCalled();
    },
  );

  it('allows an existing legacy draft to keep its type or switch to a current type', async () => {
    const { service, cards } = setup();
    const legacyDraft = { ...draft, type: 'frame' };
    cards.findFirst.mockResolvedValue({ draft: legacyDraft, revision: 1 });
    await service.save('c', 'card', 1, legacyDraft, 'editor');
    const updated = { ...draft, type: 'misreading' };
    await service.save('c', 'card', 1, updated, 'editor');
    expect(cards.update).toHaveBeenNthCalledWith(1, {
      where: { id: 'card' },
      data: {
        draft: legacyDraft,
        approved: legacyDraft,
        approvedRevision: 2,
        reviewerId: 'editor',
        revision: { increment: 1 },
      },
    });
    expect(cards.update).toHaveBeenNthCalledWith(2, {
      where: { id: 'card' },
      data: {
        draft: updated,
        approved: updated,
        approvedRevision: 2,
        reviewerId: 'editor',
        revision: { increment: 1 },
      },
    });
  });
});
