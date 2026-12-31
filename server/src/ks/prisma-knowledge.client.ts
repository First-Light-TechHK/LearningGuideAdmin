import { selectApplication } from '../commerce-courses/published-applications';
import { knowledgeApplications } from './published-assessments';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { lockCourseRow } from '../prisma/course-lock';
import {
  EMBEDDING_QUERY_CLIENT,
  type EmbeddingQueryClient,
} from './contract/embedding-client';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { searchProfessorQa } from './professor-qa-search';
import { TurnEmbeddings, type RemoteTurn } from './turn-embeddings';
import { mergeRetrievedChunks, retrievalTerms } from './keyword-retrieval';
import {
  APPLICATION_ASSESSMENT_PAGE_TITLE,
  type KnowledgeClient,
  type KnowledgeCourse,
  type KnowledgeRelease,
  type KnowledgeReleaseMeta,
  type KnowledgeReleasePage,
  type LearnerTutorMatch,
  type RetrievedChunk,
  type TutorCourseRef,
} from './contract/knowledge-client';

/** RAG 检索参数（对齐系统设计 §9.4） */
const RETRIEVAL_TOP_K = 6;
const RETRIEVAL_SCORE_THRESHOLD = 0.35;

function searchableRelease(parameter: '$1' | '$2'): string {
  return `EXISTS (
    SELECT 1
    FROM "Release" r
    JOIN "Course" c ON c.id = r."courseId"
    LEFT JOIN "CommerceCourse" source ON source.id = c."commerceCourseId"
    WHERE r.id = ${parameter}
      AND NULLIF(c."retiredSource", 'null'::jsonb) IS NULL
      AND (c."commerceCourseId" IS NULL OR
          (source.id IS NOT NULL AND source."archivedAt" IS NULL))
  )`;
}

const COURSE_FIELDS = {
  id: true,
  title: true,
  externalId: true,
  currentReleaseId: true,
  aiTestReleaseId: true,
  aiTutorOnline: true,
} as const;

const COURSE_STATE_FIELDS = {
  ...COURSE_FIELDS,
  retiredSource: true,
  commerceCourse: { select: { id: true, slug: true, archivedAt: true } },
} as const;

function tutorCourse({
  retiredSource,
  commerceCourse,
  ...course
}: Prisma.CourseGetPayload<{
  select: typeof COURSE_STATE_FIELDS;
}>): KnowledgeCourse {
  const inactive = Boolean(retiredSource || commerceCourse?.archivedAt);
  return {
    ...course,
    ...(commerceCourse && commerceCourse.id === course.externalId
      ? { learnerSlug: commerceCourse.slug }
      : {}),
    ...(inactive ? { inactive: true, aiTutorOnline: false } : {}),
  };
}

/**
 * KnowledgeClient 的 KS 侧实现：直接读 KS 的表。
 * 同进程时注入给 Agent；独立部署时由 KsInternalController 对外提供同样的数据。
 */
@Injectable()
export class PrismaKnowledgeClient implements KnowledgeClient {
  private englishProjectionRetryAt = 0;
  constructor(
    private readonly prisma: PrismaService,
    @Inject(EMBEDDING_QUERY_CLIENT)
    private readonly embedding: EmbeddingQueryClient,
  ) {}

  forTutorTurn(remote?: RemoteTurn) {
    const turn = new TurnEmbeddings(this.embedding, remote);
    let wikiDegraded = false;
    return {
      get wikiDegraded() {
        return wikiDegraded;
      },
      get embeddingToken() {
        return turn.token;
      },
      retrieveProfessorQa: (
        courseId: string,
        releaseId: string,
        query: string,
        allowed: string[],
        teaching?: string[],
      ) =>
        this.retrieveProfessorQa(
          courseId,
          releaseId,
          query,
          allowed,
          teaching,
          turn.client(releaseId),
        ),
      retrieveChunks: (releaseId: string, query: string, topK?: number) =>
        this.retrieveChunks(
          releaseId,
          query,
          topK,
          turn.client(releaseId),
          () => {
            wikiDegraded = true;
          },
        ),
    };
  }

  retrieveProfessorQa(
    courseId: string,
    releaseId: string,
    query: string,
    allowedIds: string[],
    teachingIds?: string[],
    embedding = this.embedding,
  ) {
    return searchProfessorQa(
      this.prisma,
      embedding,
      courseId,
      releaseId,
      query,
      allowedIds,
      teachingIds,
    );
  }

  async getCourse(courseId: string): Promise<KnowledgeCourse | null> {
    const course = await this.prisma.course.findUnique({
      where: { id: courseId },
      select: COURSE_STATE_FIELDS,
    });
    return course ? tutorCourse(course) : null;
  }

  async getCourseByExternalId(
    externalId: string,
  ): Promise<KnowledgeCourse | null> {
    const source = await this.prisma.commerceCourse.findUnique({
      where: { slug: externalId },
      select: { archivedAt: true, ksCourse: { select: COURSE_STATE_FIELDS } },
    });
    if (source?.archivedAt) return null;
    if (source?.ksCourse) return tutorCourse(source.ksCourse);
    const candidates = await this.prisma.course.findMany({
      where: {
        externalId,
        retiredSource: { equals: Prisma.DbNull },
        OR: [
          { commerceCourseId: null },
          { commerceCourse: { archivedAt: null } },
        ],
      },
      select: COURSE_STATE_FIELDS,
      take: 2,
    });
    const course = candidates.length === 1 ? candidates[0] : null;
    return course ? tutorCourse(course) : null;
  }

  async getPublishedApplication(
    courseId: string,
    versionId: string,
    lessonId: string,
    language: string,
    assessmentId?: string,
  ) {
    const row = await this.prisma.courseVersion.findFirst({
      where: {
        id: versionId,
        courseId,
        OR: [
          { wentLiveAt: { not: null } },
          { course: { liveVersionId: versionId } },
        ],
      },
      select: { snapshotData: true },
    });
    const tests = knowledgeApplications(row?.snapshotData).filter(
      (item) => item.lessonId === lessonId && item.language === language,
    );
    if (!assessmentId && tests.some((item) => item.assessmentId)) return null;
    return selectApplication(tests, assessmentId)?.test ?? null;
  }

  async resolveLearnerTutor(ref: TutorCourseRef): Promise<LearnerTutorMatch> {
    if (ref.source === 'commerce') {
      const row = await this.prisma.course.findUnique({
        where: { commerceCourseId: ref.key },
        select: COURSE_STATE_FIELDS,
      });
      if (!row?.commerceCourse) return null;
      const course = tutorCourse(row);
      return course.inactive ? null : course;
    }

    const candidates = await this.prisma.course.findMany({
      where: {
        externalId: ref.key,
        id: ref.knowledgeCourseId,
        commerceCourseId: null,
        retiredSource: { equals: Prisma.DbNull },
      },
      select: COURSE_STATE_FIELDS,
      take: 2,
    });
    if (candidates.length > 1) return 'ambiguous';
    return candidates[0] ? tutorCourse(candidates[0]) : null;
  }

  async listCourses(
    options: { mappedOnly?: boolean } = {},
  ): Promise<KnowledgeCourse[]> {
    const rows = await this.prisma.course.findMany({
      where: options.mappedOnly
        ? {
            externalId: { not: null },
            retiredSource: { equals: Prisma.DbNull },
            OR: [
              { commerceCourseId: null },
              { commerceCourse: { archivedAt: null } },
            ],
          }
        : undefined,
      select: COURSE_STATE_FIELDS,
      orderBy: { title: 'asc' },
    });
    return rows.map(tutorCourse);
  }

  getReleaseMeta(releaseId: string): Promise<KnowledgeReleaseMeta | null> {
    return this.prisma.release.findUnique({
      where: { id: releaseId },
      select: { id: true, courseId: true, versionTag: true },
    });
  }

  async getRelease(releaseId: string): Promise<KnowledgeRelease | null> {
    const release = await this.prisma.release.findUnique({
      where: { id: releaseId },
      select: {
        id: true,
        courseId: true,
        versionTag: true,
        snapshotData: true,
        course: { select: COURSE_STATE_FIELDS },
        _count: { select: { knowledgeChunks: true } },
      },
    });
    if (!release || (release.course && tutorCourse(release.course).inactive))
      return null;
    const snapshot = release.snapshotData as {
      pages?: KnowledgeReleasePage[];
      teachingPackage?: unknown;
      socraticPackage?: KnowledgeRelease['socraticPackage'];
      applicationPlans?: KnowledgeRelease['applicationPlans'];
    } | null;
    return {
      id: release.id,
      courseId: release.courseId,
      versionTag: release.versionTag,
      pages: snapshot?.pages ?? [],
      ...(snapshot?.applicationPlans?.version === 1
        ? { applicationPlans: snapshot.applicationPlans }
        : {}),
      ...(snapshot?.teachingPackage === undefined
        ? {}
        : { teachingPackage: snapshot.teachingPackage }),
      ...(snapshot?.socraticPackage?.version === 1
        ? { socraticPackage: snapshot.socraticPackage }
        : {}),
      indexedChunkCount: release._count.knowledgeChunks,
    };
  }

  getCourseDraftPages(
    courseId: string,
    pageIds: string[],
  ): Promise<KnowledgeReleasePage[]> {
    return this.prisma.page.findMany({
      where: { courseId, id: { in: pageIds } },
      select: { id: true, title: true, contentMd: true },
    });
  }

  /** 与删除 Release 共用 Course 行锁，锁内复查版本仍属于该课程（QA 2026-10-27 A7） */
  setTestRelease(
    courseId: string,
    releaseId: string,
  ): Promise<KnowledgeCourse> {
    return this.prisma.$transaction(async (tx) => {
      await lockCourseRow(tx, courseId);
      const release = await tx.release.findUnique({
        where: { id: releaseId },
        select: { courseId: true },
      });
      if (!release || release.courseId !== courseId) {
        throw new NotFoundException('发布版本不存在或不属于该课程');
      }
      const course = await tx.course.findUniqueOrThrow({
        where: { id: courseId },
        select: COURSE_FIELDS,
      });
      if (course.aiTestReleaseId === releaseId) return course;
      return tx.course.update({
        where: { id: courseId },
        data: { aiTestReleaseId: releaseId },
        select: COURSE_FIELDS,
      });
    });
  }

  setTutorOnline(courseId: string, online: boolean): Promise<KnowledgeCourse> {
    return this.prisma.$transaction(async (tx) => {
      await lockCourseRow(tx, courseId);
      const course = await tx.course.findUniqueOrThrow({
        where: { id: courseId },
        select: COURSE_FIELDS,
      });
      if (course.aiTutorOnline === online) return course;
      return tx.course.update({
        where: { id: courseId },
        data: { aiTutorOnline: online },
        select: COURSE_FIELDS,
      });
    });
  }

  /**
   * RAG 混合检索：向量召回（topK=6，阈值=0.35）与课程关键词召回按排名融合。
   * 两路均限定指定 Release，并复查所属课程是否仍然可用。
   */
  async retrieveChunks(
    releaseId: string,
    query: string,
    topK: number = RETRIEVAL_TOP_K,
    embedding = this.embedding,
    onKeywordOnly?: () => void,
  ): Promise<RetrievedChunk[]> {
    if (!query?.trim()) return [];

    const vector = await embedding.embedQuery(query).catch(() => undefined);
    if (!vector) onKeywordOnly?.();
    const readSemantic = (queryVector: number[]) =>
      this.prisma.$queryRawUnsafe<RetrievedChunk[]>(
        `SELECT "pageId", "pageTitle", "heading", "content",
             1 - (embedding <=> $1::vector(1536)) AS score, "tokenCount"
         FROM "KnowledgeChunk" WHERE "releaseId" = $2
           AND lower(btrim("pageTitle")) <> $4
           AND ${searchableRelease('$2')}
         ORDER BY embedding <=> $1::vector(1536), "sortOrder", id LIMIT $3`,
        JSON.stringify(queryVector),
        releaseId,
        topK,
        APPLICATION_ASSESSMENT_PAGE_TITLE,
      );
    const terms = retrievalTerms(query);
    const readLexical = (includeEnglish: boolean) =>
      this.prisma.$queryRawUnsafe<RetrievedChunk[]>(
        `
        SELECT "pageId", "pageTitle", "heading", "content",
               0::double precision AS score,
               "tokenCount"
        FROM "KnowledgeChunk"
        WHERE "releaseId" = $1
          AND lower(btrim("pageTitle")) <> $4
          AND ${searchableRelease('$1')}
          AND EXISTS (
            SELECT 1 FROM unnest($2::text[]) AS term
            WHERE strpos(lower("content"), term) > 0
               OR strpos(lower(COALESCE("heading", '')), term) > 0
               ${includeEnglish ? 'OR strpos(lower(COALESCE("searchTextEn", \'\')), term) > 0' : ''}
          )
        ORDER BY (
          SELECT SUM(
            CASE WHEN strpos(lower(COALESCE("heading", '')), term) > 0 THEN 2 ELSE 0 END
            + CASE WHEN strpos(lower("content"), term) > 0
                        ${includeEnglish ? 'OR strpos(lower(COALESCE("searchTextEn", \'\')), term) > 0' : ''} THEN 1 ELSE 0 END
          ) FROM unnest($2::text[]) AS term
        ) DESC, "sortOrder" ASC, "id" ASC
        LIMIT $3
      `,
        releaseId,
        terms,
        topK,
        APPLICATION_ASSESSMENT_PAGE_TITLE,
      );
    const read = async (includeEnglish: boolean) => {
      if (!terms.length) {
        return [vector ? await readSemantic(vector) : [], []];
      }
      if (!vector) {
        return [[], await readLexical(includeEnglish)];
      }
      // A concurrent rebuild must not mix lexical and vector rows from two snapshots.
      return this.prisma.$transaction(
        [readSemantic(vector), readLexical(includeEnglish)],
        { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
      );
    };
    const includeEnglish = Date.now() >= this.englishProjectionRetryAt;
    let results: RetrievedChunk[][];
    try {
      results = await read(includeEnglish);
    } catch (err) {
      if (
        !terms.length ||
        !includeEnglish ||
        !(err instanceof Prisma.PrismaClientKnownRequestError) ||
        err.code !== 'P2010' ||
        err.meta?.code !== '42703'
      )
        throw err;
      this.englishProjectionRetryAt = Date.now() + 30_000;
      results = await read(false);
    }
    const [rows, lexical] = results;

    return mergeRetrievedChunks(
      rows.filter((r) => r.score >= RETRIEVAL_SCORE_THRESHOLD),
      lexical,
      topK,
    );
  }
}
