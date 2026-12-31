import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { EmbeddingService } from '../ai/embedding/embedding.service';
import { isApplicationAssessmentPage } from '../ks/contract/knowledge-client';
import { ChunkingService } from './chunking.service';

/** Release 快照中的 Page 结构 */
interface SnapshotPage {
  id: string;
  title: string;
  contentMd?: string;
}

interface SnapshotData {
  pages?: SnapshotPage[];
}

export type ReleaseIndexStatus = 'building' | 'ready' | 'missing' | 'failed';

/**
 * 索引服务（RAG，2026-10-26 新增）。
 * 发布 Release 时异步调用：分块 → embedding → 写入 KnowledgeChunk 表。
 * 失败保留已有索引，Release 列表显示状态。
 */
@Injectable()
export class IndexingService {
  private readonly logger = new Logger(IndexingService.name);
  private readonly running = new Map<string, Promise<void>>();
  private readonly failed = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly chunking: ChunkingService,
    private readonly embedding: EmbeddingService,
  ) {}

  /**
   * 为指定 Release 构建向量索引。
   * 同一 Release 内按出处和位置更新分块，提交前旧索引仍可读。
   */
  indexRelease(releaseId: string): Promise<void> {
    const running = this.running.get(releaseId);
    if (running) return running;
    this.failed.delete(releaseId);
    const job = this.buildIndex(releaseId).finally(() => {
      this.running.delete(releaseId);
    });
    this.running.set(releaseId, job);
    return job;
  }

  status(releaseId: string, chunkCount: number): ReleaseIndexStatus {
    if (this.running.has(releaseId)) return 'building';
    if (this.failed.has(releaseId)) return 'failed';
    return chunkCount > 0 ? 'ready' : 'missing';
  }

  private async buildIndex(releaseId: string): Promise<void> {
    const startedAt = Date.now();
    const context = `releaseId=${releaseId}`;
    let stage = 'snapshot';
    let writeBatch: number | undefined;
    try {
      const release = await this.prisma.release.findUnique({
        where: { id: releaseId },
        select: { id: true, snapshotData: true },
      });
      if (!release) {
        this.logger.warn(`索引失败 ${context} stage=${stage}：版本不存在`);
        return;
      }

      const snapshot = release.snapshotData as unknown as SnapshotData;
      const pages = snapshot?.pages;
      if (!Array.isArray(pages)) {
        this.failed.add(releaseId);
        this.logger.warn(`索引失败 ${context} stage=${stage}：版本无页面`);
        return;
      }

      // 1. 分块
      stage = 'chunking';
      const allChunks: Array<{
        pageId: string | null;
        pageOrder: number;
        pageTitle: string;
        heading: string | null;
        content: string;
        sortOrder: number;
        tokenCount: number;
      }> = [];

      let order = 0;
      const nextPageOrder = new Map<string | null, number>();
      for (const page of pages) {
        if (isApplicationAssessmentPage(page.title)) continue;
        const content = page.contentMd?.trim();
        if (!content) continue;
        const chunks = this.chunking.chunkPage(page.title, content, order);
        const pageId = page.id || null;
        let pageOrder = nextPageOrder.get(pageId) ?? 0;
        for (const c of chunks) {
          allChunks.push({
            pageId,
            pageOrder: pageOrder++,
            pageTitle: c.pageTitle,
            heading: c.heading,
            content: c.content,
            sortOrder: c.sortOrder,
            tokenCount: c.tokenCount,
          });
        }
        nextPageOrder.set(pageId, pageOrder);
        order += chunks.length;
      }

      // 2. 批量 embedding
      stage = 'embedding';
      // Only the text is embedded. Each source still owns its original row and order.
      const texts = [...new Set(allChunks.map((c) => c.content))];
      const embeddings = texts.length
        ? await this.embedding.embedTexts(texts, releaseId)
        : [];
      const byText = new Map<string, string>();
      for (const [i, text] of texts.entries()) {
        const vector = embeddings[i];
        if (vector?.length !== 1536 || !vector.every(Number.isFinite)) {
          throw new Error('Missing or invalid chunk embedding');
        }
        byText.set(text, JSON.stringify(vector));
      }

      const chunks = allChunks.map((chunk) => ({
        ...chunk,
        embedding: byText.get(chunk.content)!,
      }));

      stage = 'database';
      const applied = await this.prisma.$transaction(
        async (tx) => {
          // Validate the same page snapshot again after taking the release lock.
          const [release] = await tx.$queryRaw<{ samePages: boolean }[]>`
            SELECT ("snapshotData"->'pages' = ${JSON.stringify(pages)}::jsonb) AS "samePages"
            FROM "Release" WHERE id = ${releaseId} FOR UPDATE
          `;
          if (!release) return false;
          if (!release.samePages) throw new Error('Release pages changed during indexing');

          if (chunks.length === 0) {
            await tx.knowledgeChunk.deleteMany({ where: { releaseId } });
            return true;
          }
          // Recover the page-local position from existing global order. Earlier
          // pages can change order without changing this source or its projection.
          type Source = { pageId: string | null; pageOrder: number };
          const current = await tx.$queryRaw<(Source & { id: string })[]>`
            SELECT id, "pageId",
              (dense_rank() OVER (PARTITION BY "pageId" ORDER BY "sortOrder") - 1)::integer AS "pageOrder"
            FROM "KnowledgeChunk" WHERE "releaseId" = ${releaseId}
            ORDER BY id
          `;
          const identity = ({ pageId, pageOrder }: Source) =>
            JSON.stringify([pageId, pageOrder]);
          const bySource = new Map(current.map((chunk) => [identity(chunk), chunk.id]));
          const retained = new Set<string>();

          const batchSize = 20;
          for (let i = 0; i < chunks.length; i += batchSize) {
            writeBatch = i / batchSize + 1;
            const values = chunks.slice(i, i + batchSize).map((chunk) => {
              const id = bySource.get(identity(chunk)) ?? null;
              if (id) retained.add(id);
              return Prisma.sql`(COALESCE(${id}::text, gen_random_uuid()::text),
                ${releaseId}, ${chunk.pageId}, ${chunk.pageTitle}, ${chunk.heading},
                ${chunk.content}, ${chunk.embedding}::vector(1536),
                ${chunk.sortOrder}::integer, ${chunk.tokenCount}::integer, now())`;
            });
            await tx.$executeRaw(Prisma.sql`
              INSERT INTO "KnowledgeChunk" AS existing
                (id, "releaseId", "pageId", "pageTitle", heading, content, embedding,
                 "sortOrder", "tokenCount", "createdAt")
              VALUES ${Prisma.join(values)}
              ON CONFLICT (id) DO UPDATE SET
                "pageTitle" = EXCLUDED."pageTitle", heading = EXCLUDED.heading,
                content = EXCLUDED.content, embedding = EXCLUDED.embedding,
                "tokenCount" = EXCLUDED."tokenCount", "sortOrder" = EXCLUDED."sortOrder",
                "searchTextEn" = CASE WHEN existing.content = EXCLUDED.content
                                      THEN existing."searchTextEn" END
              WHERE existing."releaseId" = EXCLUDED."releaseId"
                AND (existing."pageTitle", existing.heading, existing.content,
                     existing.embedding, existing."tokenCount", existing."sortOrder")
                IS DISTINCT FROM
                    (EXCLUDED."pageTitle", EXCLUDED.heading, EXCLUDED.content,
                     EXCLUDED.embedding, EXCLUDED."tokenCount", EXCLUDED."sortOrder")
            `);
          }
          writeBatch = undefined;
          const stale = current.filter(({ id }) => !retained.has(id)).map(({ id }) => id);
          if (stale.length) {
            await tx.$executeRaw`DELETE FROM "KnowledgeChunk"
              WHERE "releaseId" = ${releaseId} AND id = ANY(${stale}::text[])`;
          }
          return true;
        },
        { timeout: 120_000, maxWait: 15_000 },
      );
      if (!applied) return;
      if (chunks.length === 0) {
        this.failed.add(releaseId);
        this.logger.warn(`索引失败 ${context} stage=chunking：分块结果为空`);
        return;
      }

      const elapsed = Date.now() - startedAt;
      this.logger.log(
        `Release ${releaseId} 索引完成：${allChunks.length} chunks，耗时 ${elapsed}ms`,
      );
    } catch (err) {
      this.failed.add(releaseId);
      // Prisma 的错误信息首行常为空，原先只记录 message 会得到一条空白错误。
      const detail =
        err instanceof Error ? err.stack || err.message : String(err);
      const batch = writeBatch === undefined ? '' : ` batch=${writeBatch}`;
      this.logger.error(
        `索引失败 ${context} stage=${stage}${batch} elapsedMs=${Date.now() - startedAt}：${detail.replace(/\s+/g, ' ').slice(0, 500)}`,
      );
    }
  }
}
