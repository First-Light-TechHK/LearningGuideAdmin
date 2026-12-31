import {
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';

export const APPLICATION_ASSESSMENT_PAGE_TITLE = 'application assessment';

export function isApplicationAssessmentPage(title: string): boolean {
  return title.trim().toLowerCase() === APPLICATION_ASSESSMENT_PAGE_TITLE;
}

/**
 * KS Engine 对 Agent Engine 的契约（v1）。
 *
 * Agent 只能通过这个接口读写 KS 的数据，不能直接查 KS 的表。
 * 同进程时由 KS 的 Prisma 实现注入；拆成独立服务后换成 HTTP 实现（/api/ks/v1/**），
 * Agent 代码不用改。字段只做加法：新增字段可选，调用方忽略不认识的字段。
 */

/** 课程在 Tutor 侧需要的字段 */
export interface KnowledgeCourse {
  id: string;
  title: string;
  /** 知识库外部课程标识，旧课程沿用原值。 */
  externalId: string | null;
  /** UUID 同步课程用于 Portal 学员 Tutor 查询的当前课程 slug。 */
  learnerSlug?: string;
  /** 学员侧读取的上线版本 */
  currentReleaseId: string | null;
  /** 后台测试对话读取的版本；null 时回退 currentReleaseId */
  aiTestReleaseId: string | null;
  aiTutorOnline: boolean;
  inactive?: boolean;
}

export type TutorCourseRef = {
  source: 'commerce' | 'legacy';
  key: string;
  knowledgeCourseId?: string;
};

export type LearnerTutorMatch = KnowledgeCourse | 'ambiguous' | null;

export function parseTutorCourseRef(
  source: unknown,
  key: unknown,
  knowledgeCourseId?: unknown,
): TutorCourseRef | undefined {
  if (
    source === undefined &&
    key === undefined &&
    knowledgeCourseId === undefined
  )
    return undefined;
  const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
  if (
    (source !== 'commerce' && source !== 'legacy') ||
    typeof key !== 'string' ||
    !key.trim() ||
    key.length > 100 ||
    (source === 'commerce' && !uuid.test(key)) ||
    (knowledgeCourseId !== undefined &&
      (source !== 'legacy' ||
        typeof knowledgeCourseId !== 'string' ||
        !uuid.test(knowledgeCourseId)))
  ) {
    throw new BadRequestException('AI 导师课程标识无效');
  }
  return { source, key, knowledgeCourseId };
}

export async function findLearnerTutor(
  knowledge: KnowledgeClient,
  externalId: string,
  ref?: TutorCourseRef,
): Promise<KnowledgeCourse | null> {
  if (!ref) return knowledge.getCourseByExternalId(externalId);
  const result = await knowledge.resolveLearnerTutor(ref);
  if (result === 'ambiguous') {
    throw new ConflictException({
      code: 'TUTOR_COURSE_MAPPING_CONFLICT',
      message: '旧知识库课程映射不唯一',
    });
  }
  return result;
}

/** Release 元数据（不含正文） */
export interface KnowledgeReleaseMeta {
  id: string;
  courseId: string;
  versionTag: string;
}

/** Release 快照中的一页 */
export interface KnowledgeReleasePage {
  id?: string;
  title: string;
  contentMd?: string;
  sectionTags?: Record<string, string[]>;
}

export interface KnowledgeRelease extends KnowledgeReleaseMeta {
  pages: KnowledgeReleasePage[];
  applicationPlans?: import('./application-plan').ApplicationPlans;
  teachingPackage?: unknown;
  socraticPackage?: import('./socratic-package').SocraticPackage;
  indexedChunkCount?: number;
}

/** RAG 检索结果（2026-10-26 新增） */
export interface RetrievedChunk {
  pageId?: string | null;
  pageTitle: string;
  heading: string | null;
  content: string;
  /** 余弦相似度分数；返回顺序由向量与关键词融合排名决定。 */
  score: number;
  tokenCount: number;
}

export interface ProfessorQaSearch {
  status: 'ready' | 'missing' | 'degraded';
  cardIds: string[];
  teachingCardIds?: string[];
  exactTeachingCardIds?: string[];
  teachingParts?: Array<{ cardId: string; part: number }>;
  generation?: string;
}

export type TutorRetrieval = Pick<
  KnowledgeClient,
  'retrieveProfessorQa' | 'retrieveChunks'
> & {
  /** A Wiki query fell back to keyword-only retrieval during this turn. */
  readonly wikiDegraded?: boolean;
};

export interface KnowledgeClient {
  /** One Tutor invocation only. Cache query vectors, never ranked evidence. */
  forTutorTurn?(): TutorRetrieval;
  getPublishedApplication?(
    courseId: string,
    versionId: string,
    lessonId: string,
    language: string,
    assessmentId?: string,
  ): Promise<{
    scenario: string;
    referenceAnswer: string;
    assessmentCriteria?: string | null;
    questions?: Array<{
      id: string;
      question: string;
      referenceAnswer: string;
      assessmentCriteria?: string;
      gradingPolicy?: 'per-question-v1';
    }>;
  } | null>;
  retrieveProfessorQa?(
    courseId: string,
    releaseId: string,
    query: string,
    allowedIds: string[],
    teachingIds?: string[],
  ): Promise<ProfessorQaSearch>;
  getCourse(courseId: string): Promise<KnowledgeCourse | null>;
  getCourseByExternalId(externalId: string): Promise<KnowledgeCourse | null>;
  resolveLearnerTutor(ref: TutorCourseRef): Promise<LearnerTutorMatch>;
  /** 按标题升序；mappedOnly 只返回已对应 Portal 课程的 */
  listCourses(options?: { mappedOnly?: boolean }): Promise<KnowledgeCourse[]>;
  getReleaseMeta(releaseId: string): Promise<KnowledgeReleaseMeta | null>;
  getRelease(releaseId: string): Promise<KnowledgeRelease | null>;
  /** Drafts are read only by the authenticated authoring workflow. */
  getCourseDraftPages?(
    courseId: string,
    pageIds: string[],
  ): Promise<KnowledgeReleasePage[]>;
  /**
   * RAG 混合检索：对 query 做向量及关键词召回，按融合排名返回当前 Release 的片段。
   * 返回空数组表示无相关结果或未建索引。
   */
  retrieveChunks(
    releaseId: string,
    query: string,
    topK?: number,
  ): Promise<RetrievedChunk[]>;
  /**
   * 以下两项是 Tutor 的设置，暂存在 KS 的 Course 表上；
   * 拆库时迁到 Agent 自己的库（见 docs/Engine_Split_Implementation.md）。
   */
  setTestRelease(courseId: string, releaseId: string): Promise<KnowledgeCourse>;
  setTutorOnline(courseId: string, online: boolean): Promise<KnowledgeCourse>;
}

/** Nest 注入令牌 */
export const KNOWLEDGE_CLIENT = Symbol('KNOWLEDGE_CLIENT');

/** KS 不可达或返回异常时抛出（503 KS_UNAVAILABLE）；Agent 据此降级，不当成课程不存在 */
export class KnowledgeUnavailableError extends ServiceUnavailableException {
  constructor(detail: string) {
    super({
      code: 'KS_UNAVAILABLE',
      message: `知识库服务暂不可用（${detail}）`,
    });
  }
}
