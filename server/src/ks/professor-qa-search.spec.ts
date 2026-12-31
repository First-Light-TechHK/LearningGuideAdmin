import { qaGeneration } from '../knowledge/professor-qa-parts';
import type { PrismaService } from '../prisma/prisma.service';
import { searchProfessorQa } from './professor-qa-search';

describe('Professor QA retrieval budget', () => {
  it.each(['ready', 'degraded'])(
    'makes one 4s attempt and keeps lexical hits when %s',
    async (status) => {
      const model = 'test-model';
      const query = jest
        .fn()
        .mockResolvedValueOnce([{ generation: qaGeneration(model) }])
        .mockResolvedValueOnce([{ cardId: 'lexical' }])
        .mockResolvedValueOnce([
          { cardId: 'semantic', kind: 'answer', part: 1 },
        ]);
      const db = {
        $queryRaw: query,
        $executeRaw: jest.fn(),
        $transaction: (reads: Promise<unknown>[]) => Promise.all(reads),
      } as unknown as PrismaService;
      const embedQuery = jest.fn();
      if (status === 'ready')
        embedQuery.mockResolvedValue(Array<number>(1536).fill(1));
      else
        embedQuery.mockRejectedValue(
          new DOMException('timeout', 'TimeoutError'),
        );

      const hits = await searchProfessorQa(
        db,
        { model, embedQuery },
        'course',
        'release',
        'question',
        ['lexical', 'semantic'],
      );
      expect(embedQuery).toHaveBeenCalledTimes(1);
      expect(embedQuery).toHaveBeenCalledWith('question', 4000);
      expect(hits.status).toBe(status);
      expect(hits.cardIds).toEqual(
        status === 'ready' ? ['lexical', 'semantic'] : ['lexical'],
      );
      expect(query).toHaveBeenCalledTimes(status === 'ready' ? 3 : 2);
    },
  );
});
