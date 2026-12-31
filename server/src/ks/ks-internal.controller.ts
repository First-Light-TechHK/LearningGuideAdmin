import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  SetTutorOnlineDto,
  SetTutorTestReleaseDto,
} from './dto/tutor-settings.dto';
import { PrismaKnowledgeClient } from './prisma-knowledge.client';
import { MAX_PUBLISHED_TEACHING_CARDS } from './contract/teaching-package-compiler';
import { parseTutorCourseRef } from './contract/knowledge-client';
import type { RemoteTurn } from './turn-embeddings';

function readTurn(value: unknown): RemoteTurn | undefined {
  if (!value || typeof value !== 'object') return;
  const { id, token } = value as Record<string, unknown>;
  if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id)) return;
  return { id, token: typeof token === 'string' ? token : undefined };
}

function found<T>(value: T | null, what: string): T {
  if (value === null) throw new NotFoundException(`${what}不存在`);
  return value;
}

/**
 * KS 内部接口 v1（/api/ks/v1/**）：KnowledgeClient 契约的 HTTP 形态，只给 Agent 调用。
 * 鉴权：Authorization: Bearer KS_SERVICE_TOKEN（route-access 的 internal 类）。
 * 只做加法；改字段含义要开 v2（docs/Engine_Split_Implementation.md）。
 */
@Controller('ks/v1')
export class KsInternalController {
  constructor(private readonly knowledge: PrismaKnowledgeClient) {}

  @Get('courses')
  listCourses(@Query('mapped') mapped?: string) {
    return this.knowledge.listCourses({ mappedOnly: mapped === 'true' });
  }

  @Get('courses/by-external/:externalId')
  async courseByExternalId(@Param('externalId') externalId: string) {
    return found(
      await this.knowledge.getCourseByExternalId(externalId),
      '课程',
    );
  }

  @Get('courses/learner-tutor/:source/:key')
  async learnerTutor(
    @Param('source') source: string,
    @Param('key') key: string,
    @Query('knowledgeCourseId') knowledgeCourseId?: unknown,
  ) {
    const ref = parseTutorCourseRef(source, key, knowledgeCourseId);
    return found(
      ref ? await this.knowledge.resolveLearnerTutor(ref) : null,
      '课程',
    );
  }

  @Get('courses/:id')
  async course(@Param('id') id: string) {
    return found(await this.knowledge.getCourse(id), '课程');
  }

  @Post('courses/:id/draft-pages')
  draftPages(@Param('id') id: string, @Body() body: { pageIds?: unknown }) {
    const ids = Array.isArray(body?.pageIds) ? (body.pageIds as unknown[]) : [];
    const pageIds = ids
      .slice(0, 8)
      .filter(
        (value): value is string =>
          typeof value === 'string' && /^[a-f0-9-]{36}$/i.test(value),
      );
    return this.knowledge.getCourseDraftPages(id, pageIds);
  }

  @Put('courses/:id/tutor-test-release')
  async setTestRelease(
    @Param('id') id: string,
    @Body() dto: SetTutorTestReleaseDto,
  ) {
    found(await this.knowledge.getCourse(id), '课程');
    return this.knowledge.setTestRelease(id, dto.releaseId);
  }

  @Put('courses/:id/tutor-online')
  async setTutorOnline(
    @Param('id') id: string,
    @Body() dto: SetTutorOnlineDto,
  ) {
    found(await this.knowledge.getCourse(id), '课程');
    return this.knowledge.setTutorOnline(id, dto.online);
  }

  @Get('releases/:id/meta')
  async releaseMeta(@Param('id') id: string) {
    return found(await this.knowledge.getReleaseMeta(id), '发布版本');
  }

  @Get('releases/:id')
  async release(@Param('id') id: string) {
    return found(await this.knowledge.getRelease(id), '发布版本');
  }

  /** RAG 向量检索（2026-10-26 新增）：Agent 调此接口获取相关知识片段 */
  @Post('releases/:id/qa/retrieve')
  retrieveProfessorQa(
    @Param('id') id: string,
    @Body()
    body: {
      courseId?: string;
      query?: string;
      allowedIds?: unknown;
      teachingIds?: unknown;
      turn?: unknown;
    },
  ) {
    const teachingIds = body?.teachingIds ?? [];
    if (
      !Array.isArray(teachingIds) ||
      teachingIds.length > MAX_PUBLISHED_TEACHING_CARDS ||
      !teachingIds.every(
        (id: unknown) => typeof id === 'string' && id.length <= 200,
      )
    )
      return { status: 'missing', cardIds: [] };
    if (
      typeof body?.courseId !== 'string' ||
      typeof body.query !== 'string' ||
      body.query.length > 8000 ||
      !Array.isArray(body.allowedIds) ||
      body.allowedIds.length > MAX_PUBLISHED_TEACHING_CARDS ||
      !body.allowedIds.every(
        (item: unknown) => typeof item === 'string' && item.length <= 200,
      )
    )
      return { status: 'missing', cardIds: [] };
    const scope = readTurn(body.turn);
    const scoped = scope && this.knowledge.forTutorTurn(scope);
    const result = (scoped ?? this.knowledge).retrieveProfessorQa(
      body.courseId,
      id,
      body.query,
      body.allowedIds as string[],
      teachingIds as string[],
    );
    if (!scoped) return result;
    return result.then((hits) =>
      scoped.embeddingToken
        ? { ...hits, embeddingToken: scoped.embeddingToken }
        : hits,
    );
  }

  @Post('releases/:id/chunks/retrieve')
  async retrieveChunks(
    @Param('id') id: string,
    @Body() body: { query: string; topK?: number; turn?: unknown },
  ) {
    const scope = readTurn(body.turn);
    if (!scope) return this.knowledge.retrieveChunks(id, body.query, body.topK);
    const scoped = this.knowledge.forTutorTurn(scope);
    const chunks = await scoped.retrieveChunks(id, body.query, body.topK);
    return {
      chunks,
      embeddingToken: scoped.embeddingToken,
      ...(scoped.wikiDegraded ? { wikiDegraded: true } : {}),
    };
  }
}
