import { Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { EmbeddingService } from '../ai/embedding/embedding.service';
import type { PrismaService } from '../prisma/prisma.service';
import { ChunkingService } from './chunking.service';
import { IndexingService } from './indexing.service';

describe('IndexingService', () => {
  afterEach(() => jest.restoreAllMocks());

  const vector = (first = 1) => [first, ...Array<number>(1535).fill(0)];

  function setup(contentMd = 'Body') {
    const tx = {
      $queryRaw: jest.fn(async (sql: TemplateStringsArray) =>
        sql[0].includes('dense_rank') ? [] : [{ samePages: true }],
      ),
      $executeRaw: jest.fn<Promise<number>, [Prisma.Sql]>(),
      knowledgeChunk: { deleteMany: jest.fn() },
    };
    const prisma = {
      release: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'r1',
          snapshotData: {
            pages: [{ id: 'p1', title: 'L1', contentMd }],
          },
        }),
      },
      $transaction: jest.fn((run: (client: typeof tx) => Promise<void>) =>
        run(tx),
      ),
    };
    const embedding = { embedTexts: jest.fn() };
    const indexing = new IndexingService(
      prisma as unknown as PrismaService,
      new ChunkingService(),
      embedding as unknown as EmbeddingService,
    );
    return { indexing, prisma, tx, embedding };
  }

  it('does not embed dedicated assessment pages', async () => {
    const { indexing, prisma, embedding } = setup();
    prisma.release.findUnique.mockResolvedValue({
      id: 'r1',
      snapshotData: {
        pages: [
          { id: 'lesson', title: 'Lesson', contentMd: 'Lesson content.' },
          {
            id: 'assessment',
            title: 'APPLICATION ASSESSMENT',
            contentMd: 'C1: rubric',
          },
        ],
      },
    });
    embedding.embedTexts.mockResolvedValue([vector()]);

    await indexing.indexRelease('r1');

    expect(embedding.embedTexts).toHaveBeenCalledTimes(1);
    expect(embedding.embedTexts).toHaveBeenCalledWith(
      ['Lesson content.'],
      'r1',
    );
  });

  it('deduplicates builds and allows retry after an embedding failure without deleting existing chunks', async () => {
    const error = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    const { indexing, prisma, tx, embedding } = setup();
    embedding.embedTexts
      .mockRejectedValueOnce(new Error('unavailable'))
      .mockResolvedValueOnce([vector()]);

    expect(indexing.status('r1', 0)).toBe('missing');
    const build = indexing.indexRelease('r1');
    expect(indexing.status('r1', 0)).toBe('building');
    expect(indexing.indexRelease('r1')).toBe(build);
    await build;
    expect(indexing.status('r1', 12)).toBe('failed');
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(embedding.embedTexts).toHaveBeenCalledWith(['Body'], 'r1');
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('releaseId=r1 stage=embedding'),
    );

    await indexing.indexRelease('r1');
    expect(embedding.embedTexts).toHaveBeenCalledTimes(2);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(indexing.status('r1', 1)).toBe('ready');
  });

  it('clears a validated release with no indexable text without calling embedding', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {});
    const { indexing, tx, embedding } = setup(' ');

    await indexing.indexRelease('r1');

    expect(indexing.status('r1', 0)).toBe('failed');
    expect(embedding.embedTexts).not.toHaveBeenCalled();
    expect(tx.knowledgeChunk.deleteMany).toHaveBeenCalledWith({
      where: { releaseId: 'r1' },
    });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('releaseId=r1 stage=chunking'),
    );
  });

  it('embeds each exact text once per build without dropping page references across batches', async () => {
    const { indexing, prisma, tx, embedding } = setup();
    const texts = ['Same', 'same', '中文'];
    const pages = Array.from({ length: 21 }, (_, i) => ({
      title: 'Lesson',
      id: 'page-' + i,
      contentMd: texts[i % texts.length],
    }));
    prisma.release.findUnique.mockResolvedValue({
      id: 'r1',
      snapshotData: { pages },
    });
    embedding.embedTexts.mockImplementation((input: string[]) =>
      Promise.resolve(input.map((text) => vector(texts.indexOf(text) + 1))),
    );

    await indexing.indexRelease('r1');
    expect(indexing.status('r1', pages.length)).toBe('ready');
    const values = tx.$executeRaw.mock.calls.flatMap(([query]) => query.values);
    for (const { id } of pages) expect(values).toContain(id);
    expect(embedding.embedTexts).toHaveBeenCalledWith(texts, 'r1');

    await indexing.indexRelease('r1');
    expect(embedding.embedTexts).toHaveBeenCalledTimes(2);
    expect(embedding.embedTexts).toHaveBeenLastCalledWith(texts, 'r1');
  });

  it('logs the failed database batch', async () => {
    const error = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    const content = Array.from(
      { length: 21 },
      (_, i) => `# Section ${i + 1}\nBody`,
    ).join('\n');
    const { indexing, tx, embedding } = setup(content);
    embedding.embedTexts.mockResolvedValue(
      Array.from({ length: 21 }, () => vector()),
    );
    tx.$executeRaw
      .mockResolvedValueOnce(20)
      .mockRejectedValueOnce(new Error('write failed'));

    await indexing.indexRelease('r1');

    expect(indexing.status('r1', 12)).toBe('failed');
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('releaseId=r1 stage=database batch=2'),
    );
  });

  it('does not touch rows if the page snapshot changes during embedding', async () => {
    const { indexing, tx, embedding } = setup();
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    tx.$queryRaw.mockResolvedValue([{ samePages: false }]);
    embedding.embedTexts.mockResolvedValue([vector()]);

    await indexing.indexRelease('r1');

    expect(indexing.status('r1', 1)).toBe('failed');
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('pages changed'));
  });

  it('indexes a Chinese passage directly without writing an English projection', async () => {
    const content = '欧拉法把变化率乘以步长后加到当前状态。';
    const { indexing, tx, embedding } = setup(content);
    embedding.embedTexts.mockResolvedValue([vector()]);
    await indexing.indexRelease('r1');
    expect(indexing.status('r1', 1)).toBe('ready');
    expect(embedding.embedTexts).toHaveBeenCalledWith([content], 'r1');
    const sql = tx.$executeRaw.mock.calls[0]?.[0];
    expect(sql?.values).toContain(content);
    expect(embedding.embedTexts).toHaveBeenCalledTimes(1);
  });
});
