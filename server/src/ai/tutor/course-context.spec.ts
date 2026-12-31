import { createHash } from 'node:crypto';
import {
  boundedQuestionExcerpt,
  comparisonSubjects,
  buildTutorContext,
  loadTutorRelease,
  type passageSource,
} from './course-context';
import type {
  KnowledgeClient,
  KnowledgeRelease,
} from '../../ks/contract/knowledge-client';

const release: KnowledgeRelease = {
  id: 'r1',
  courseId: 'c1',
  versionTag: 'v1',
  pages: [
    { title: 'Lesson 1', contentMd: 'State variables describe a model.' },
    {
      title: '全书七章精华提炼',
      contentMd: 'Later chapters cover eigenvalues.',
    },
  ],
};

describe('母版式 Release 上下文', () => {
  describe('supplemental Wiki retrieval for a selected image', () => {
    const marker = '[The crossing](refobj:crossing)';
    const place = 'Where were they rescued?';
    const direction = 'Which way were they heading?';
    const query = 'The crossing — ' + place + ' ' + direction;
    const passage =
      marker +
      '\n\nThey headed towards the French coast. They were rescued in the town of Dover.';
    const speed = 'exact speed of the boat';
    const chunk = (content: string, tokenCount = 30) => ({
      content,
      tokenCount,
      pageTitle: 'Voyage',
      heading: null,
      score: 1,
    });
    async function lookup(
      primary: ReturnType<typeof chunk>[],
      gaps: string[],
      withImage = true,
      part = place + ' ' + direction,
    ) {
      const retrieveChunks = jest
        .fn()
        .mockResolvedValueOnce(primary)
        .mockResolvedValue([chunk('Additional evidence')]);
      const result = await buildTutorContext(
        {
          retrieveChunks,
          imageFocus: withImage
            ? {
                id: 'crossing',
                names: ['The crossing'],
                part,
              }
            : undefined,
        },
        {
          ...release,
          pages: [{ title: 'Voyage', contentMd: 'x'.repeat(26000) }],
        },
        query,
        [],
        'wiki',
        [],
        gaps,
      );
      return {
        calls: retrieveChunks.mock.calls.map((args: string[]) => args[1]),
        passages: result.passages,
      };
    }

    it('uses attached assertions, retaining the passage and both facts', async () => {
      const result = await lookup(
        [chunk('Introduction'), chunk(passage)],
        ['The crossing', 'where they were rescued'],
      );
      expect(result.calls).toEqual([query]);
      expect(result.passages).toContain(passage);
    });

    it('keeps a focused search when only the entire measurement was marked missing', async () => {
      const part = 'the exact speed of the boat in miles per hour.';
      const result = await lookup(
        [chunk(passage)],
        ['The crossing'],
        true,
        part,
      );
      expect(result.calls).toEqual([query, part]);
    });

    it('recognises a shared subject and a repeated preposition in the published paragraph', async () => {
      const body =
        marker +
        '\n\nThey left the harbour at 4:00 a.m. in a boat, and headed towards the French coast. Later they were rescued in in the town of Dover.';
      const result = await lookup([chunk(body)], [place, direction]);
      expect(result.calls).toEqual([query]);
    });

    it('skips a supported gap but keeps a missing measurement and its evidence', async () => {
      const result = await lookup([chunk(passage)], [place, speed]);
      expect(result.calls).toEqual([query, speed]);
      expect(result.passages).toEqual(
        expect.arrayContaining([passage, 'Additional evidence']),
      );
    });

    it('looks for a missing second fact even if the first was answered', async () => {
      const result = await lookup(
        [chunk(marker + '\n\nThey were rescued in Dover.')],
        [place, direction],
      );
      expect(result.calls).toEqual([query, direction]);
    });

    it('retains the linked answer even if an earlier gap needs more evidence', async () => {
      const result = await lookup(
        [
          ...Array.from({ length: 5 }, (_, i) => chunk('Distractor ' + i)),
          chunk(passage),
        ],
        [speed, place],
      );
      expect(result.calls).toEqual([query, speed]);
      expect(result.passages).toContain(passage);
      expect(result.passages).toContain('Additional evidence');
    });

    it('does not transfer direction from a different actor', async () => {
      const body = marker + '\n\nThey watched as he headed towards Paris.';
      expect((await lookup([chunk(body)], [direction])).calls).toEqual([
        query,
        direction,
      ]);
    });

    it.each([
      marker + '\n\nThey were rescued in 1900.',
      marker + '\n\nThey were rescued in June.',
      marker + '\n\nThey were rescued at Christmas.',
      marker + '\n\nThey were not rescued in Dover.',
      marker + '\n\nIt was unclear whether they were rescued in Dover.',
      marker + '\n\nWhere were they rescued?',
      marker + '\n\nHe was rescued in Dover.',
      marker + '\n\nThey were rescued in a storm.',
      marker + '\n\nThey were rescued.\n\nThe next stop was Dover.',
      marker + '\n\n[Next](refobj:other)\n\nThey were rescued in Dover.',
      passage.replace('refobj:crossing', 'refobj:other'),
    ])('keeps the lookup without an attached answer in %s', async (body) => {
      expect((await lookup([chunk(body)], [place])).calls).toEqual([
        query,
        place,
      ]);
    });

    it('does not rely on oversized evidence or change ordinary Lecture', async () => {
      expect((await lookup([chunk(passage, 8001)], [place])).calls).toEqual([
        query,
        place,
      ]);
      expect((await lookup([chunk(passage)], [place], false)).calls).toEqual([
        query,
        place,
      ]);
    });
  });

  it.each([
    ["What's the difference between a basin and a ridge?", 'basin', 'ridge'],
    ['流域和山脊有什么区别？', '流域', '山脊'],
  ])(
    'retrieves the missing side once while retaining the first side: %s',
    async (question, first, second) => {
      const chunk = (content: string) => ({
        pageTitle: 'Terrain',
        heading: 'Shapes',
        content,
        score: 1,
        tokenCount: 8,
      });
      const search = jest.fn((_id: string, q: string) =>
        Promise.resolve([chunk(q === second ? second : first)]),
      );
      const result = await buildTutorContext(
        { retrieveChunks: search },
        {
          ...release,
          pages: [{ title: 'Book', contentMd: 'x'.repeat(25000) }],
        },
        question,
        [],
        'wiki',
        [],
        comparisonSubjects(question),
      );
      expect(search.mock.calls.map((c) => c[1])).toEqual([question, second]);
      expect(result.passages).toEqual([second, first]);
    },
  );
  it('keeps a scoped exercise excerpt within budget at a complete character boundary', () => {
    const content = '题'.repeat(12000);
    const excerpt = boundedQuestionExcerpt(content);
    expect(content.startsWith(excerpt)).toBe(true);
    expect(Buffer.byteLength(excerpt)).toBe(31998);
    expect(boundedQuestionExcerpt('  Q3: Example  ')).toBe('Q3: Example');
  });
  it.each([
    '几乎相同的初始测量为何导致不同的长期预测？',
    'Can similar initial measurements lead to different long-term predictions?',
  ])(
    'includes the sensitive dependence concept when retrieving evidence for %s',
    async (query) => {
      const retrieveChunks = jest.fn().mockResolvedValue([]);
      const large = {
        ...release,
        pages: [{ title: 'book', contentMd: 'x'.repeat(25000) }],
      };
      await buildTutorContext({ retrieveChunks }, large, query);
      expect(retrieveChunks).toHaveBeenCalledWith(
        'r1',
        expect.stringContaining('Sensitive dependence on initial conditions'),
      );
    },
  );
  it('Yong 小包按 Page 顺序使用完整 Wiki Markdown，Jack 保持结构化来源', async () => {
    const retrieveChunks = jest.fn();
    const knowledge = {
      retrieveChunks,
    } as unknown as KnowledgeClient;
    const sources: ReturnType<typeof passageSource>[] = [];
    const yong = await buildTutorContext(
      knowledge,
      release,
      'state',
      [],
      'wiki',
      sources,
    );
    expect(sources.map((source) => source.pageTitle)).toEqual(
      release.pages.map((page) => page.title),
    );
    const jack = await buildTutorContext(knowledge, release, 'state');
    expect(yong.text).toBe(
      '# Lesson 1\n\nState variables describe a model.\n\n# 全书七章精华提炼\n\nLater chapters cover eigenvalues.',
    );
    expect(jack.text).toContain('"sourceLevel":"lesson"');
    expect(retrieveChunks).not.toHaveBeenCalled();
  });
  it('小包包含全部正文及来源层级，不依赖 embedding 检索', async () => {
    const retrieveChunks = jest.fn();
    const result = await buildTutorContext(
      { retrieveChunks },
      release,
      'What is a state?',
    );
    expect(result.strategy).toBe('snapshot');
    expect(result.text).toContain('State variables');
    expect(result.text).toContain('Later chapters');
    expect(result.text).toContain('"sourceLevel":"lesson"');
    expect(result.text).toContain('"sourceLevel":"course_digest"');
    expect(retrieveChunks).not.toHaveBeenCalled();
  });

  it('空正文明确失败，大包使用受预算检索且不截取伪造的完整快照', async () => {
    const retrieveChunks = jest.fn();
    retrieveChunks.mockResolvedValue([
      {
        pageTitle: 'Lesson 1',
        heading: 'State',
        content: 'Selected evidence',
        score: 1,
        tokenCount: 20,
      },
    ]);
    const knowledge = { retrieveChunks } as unknown as KnowledgeClient;
    await expect(
      buildTutorContext(knowledge, { ...release, pages: [] }, 'state'),
    ).rejects.toThrow('没有可用正文');
    const large = {
      ...release,
      pages: [{ title: 'Lesson 1', contentMd: 'x'.repeat(25000) }],
    };
    const result = await buildTutorContext(knowledge, large, 'state');
    expect(result.strategy).toBe('retrieval');
    expect(result.text).toContain('Selected evidence');
    expect(retrieveChunks).toHaveBeenCalledWith('r1', 'state');
  });

  it('缺版本、跨课版本和服务失败均不降级为无知识回答', async () => {
    const getRelease = jest
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ ...release, courseId: 'other' })
      .mockRejectedValueOnce(new Error('KS unavailable'));
    const knowledge = { getRelease } as unknown as KnowledgeClient;
    await expect(loadTutorRelease(knowledge, 'c1', 'r1')).rejects.toThrow(
      '不存在',
    );
    await expect(loadTutorRelease(knowledge, 'c1', 'r1')).rejects.toThrow(
      '不属于',
    );
    await expect(loadTutorRelease(knowledge, 'c1', 'r1')).rejects.toThrow(
      'KS unavailable',
    );
  });

  it('大包保留课程摘要中的积分定义及课时边界，不再被 1100 预算挤掉', async () => {
    const sources: ReturnType<typeof passageSource>[] = [];
    const retrieveChunks = jest.fn().mockResolvedValue([
      {
        pageTitle: 'Lesson 1',
        heading: 'Scope',
        content:
          'Lesson 1 covers vectors; integration is developed in Chapter 2.',
        score: 0.4,
        tokenCount: 800,
      },
      {
        pageTitle: '全书七章精华提炼',
        heading: '第二章：导数与积分',
        content: '积分把小块累积起来；已知变化率可以还原总量。',
        score: 0.2,
        tokenCount: 380,
      },
      {
        pageTitle: 'Too large',
        heading: null,
        content: 'This oversized chunk must not displace complete evidence.',
        score: 0.9,
        tokenCount: 8001,
      },
    ]);
    const result = await buildTutorContext(
      { retrieveChunks },
      {
        ...release,
        pages: [{ title: 'Lesson 1', contentMd: 'x'.repeat(25000) }],
      },
      '什么是积分？',
      [],
      'wiki',
      sources,
    );
    expect(sources).toEqual([
      {
        pageTitle: 'Lesson 1',
        heading: 'Scope',
        sourceLevel: 'lesson',
        contentHash: createHash('sha256')
          .update(
            'Lesson 1 covers vectors; integration is developed in Chapter 2.',
          )
          .digest('hex'),
      },
      {
        pageTitle: '全书七章精华提炼',
        heading: '第二章：导数与积分',
        sourceLevel: 'course_digest',
        contentHash: createHash('sha256')
          .update('积分把小块累积起来；已知变化率可以还原总量。')
          .digest('hex'),
      },
    ]);
    expect(result.text).toContain('Lesson 1 covers vectors');
    expect(result.text).toContain('积分把小块累积起来');
    expect(result.text).toContain('"sourceLevel":"course_digest"');
    expect(result.text).not.toContain('oversized chunk');
  });
});
