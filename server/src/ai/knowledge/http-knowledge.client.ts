import { NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  KnowledgeUnavailableError,
  type KnowledgeClient,
  type KnowledgeCourse,
  type KnowledgeRelease,
  type KnowledgeReleaseMeta,
  type KnowledgeReleasePage,
  type LearnerTutorMatch,
  type TutorCourseRef,
  type RetrievedChunk,
  type ProfessorQaSearch,
  type TutorRetrieval,
} from '../../ks/contract/knowledge-client';

/** 读接口超时：KS 慢了不能拖住 Tutor（docs/Engine_Split_Implementation.md 规则 5） */
const DEFAULT_TIMEOUT_MS = 3_000;
// Allow for QA embedding plus KS index and vector reads, even when KS is remote.
const QA_RETRIEVAL_TIMEOUT_MS = 7_000;

interface Turn {
  id: string;
  tokens: Map<string, string>;
  wikiDegraded?: boolean;
}

function turnHint(turn: Turn | undefined, key: string) {
  return turn && { id: turn.id, token: turn.tokens.get(key) };
}

export interface HttpKnowledgeClientOptions {
  baseUrl: string;
  /** KS_SERVICE_TOKEN；为空时不带 Authorization（仅本地） */
  token?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * KnowledgeClient 的 HTTP 实现：Agent 独立部署时经 /api/ks/v1/** 调 KS。
 * 404 视为不存在（返回 null）；超时、5xx、无法解析一律抛 KnowledgeUnavailableError。
 */
export class HttpKnowledgeClient implements KnowledgeClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: HttpKnowledgeClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  getCourse(courseId: string): Promise<KnowledgeCourse | null> {
    return this.request('GET', `/courses/${encodeURIComponent(courseId)}`);
  }

  getCourseByExternalId(externalId: string): Promise<KnowledgeCourse | null> {
    return this.request(
      'GET',
      `/courses/by-external/${encodeURIComponent(externalId)}`,
    );
  }

  resolveLearnerTutor(ref: TutorCourseRef): Promise<LearnerTutorMatch> {
    const query = ref.knowledgeCourseId
      ? `?${new URLSearchParams({ knowledgeCourseId: ref.knowledgeCourseId })}`
      : '';
    return this.request(
      'GET',
      `/courses/learner-tutor/${ref.source}/${encodeURIComponent(ref.key)}${query}`,
    );
  }

  async listCourses(
    options: { mappedOnly?: boolean } = {},
  ): Promise<KnowledgeCourse[]> {
    const query = options.mappedOnly ? '?mapped=true' : '';
    return (
      (await this.request<KnowledgeCourse[]>('GET', `/courses${query}`)) ?? []
    );
  }

  getReleaseMeta(releaseId: string): Promise<KnowledgeReleaseMeta | null> {
    return this.request(
      'GET',
      `/releases/${encodeURIComponent(releaseId)}/meta`,
    );
  }

  getRelease(releaseId: string): Promise<KnowledgeRelease | null> {
    return this.request('GET', `/releases/${encodeURIComponent(releaseId)}`);
  }

  async getCourseDraftPages(
    courseId: string,
    pageIds: string[],
  ): Promise<KnowledgeReleasePage[]> {
    return (
      (await this.request<KnowledgeReleasePage[]>(
        'POST',
        `/courses/${encodeURIComponent(courseId)}/draft-pages`,
        { pageIds },
      )) ?? []
    );
  }

  setTestRelease(
    courseId: string,
    releaseId: string,
  ): Promise<KnowledgeCourse> {
    return this.write(
      `/courses/${encodeURIComponent(courseId)}/tutor-test-release`,
      { releaseId },
    );
  }

  setTutorOnline(courseId: string, online: boolean): Promise<KnowledgeCourse> {
    return this.write(`/courses/${encodeURIComponent(courseId)}/tutor-online`, {
      online,
    });
  }

  forTutorTurn(): TutorRetrieval {
    const turn: Turn = { id: randomUUID(), tokens: new Map() };
    return {
      get wikiDegraded() {
        return turn.wikiDegraded === true;
      },
      retrieveProfessorQa: (course, release, query, allowed, teaching) =>
        this.retrieveProfessorQa(
          course,
          release,
          query,
          allowed,
          teaching,
          turn,
        ),
      retrieveChunks: (release, query, topK) =>
        this.retrieveChunks(release, query, topK, turn),
    };
  }

  async retrieveProfessorQa(
    courseId: string,
    releaseId: string,
    query: string,
    allowedIds: string[],
    teachingIds?: string[],
    turn?: Turn,
  ): Promise<ProfessorQaSearch> {
    const key = JSON.stringify([releaseId, query]);
    const result = await this.request<
      ProfessorQaSearch & { embeddingToken?: string }
    >(
      'POST',
      '/releases/' + encodeURIComponent(releaseId) + '/qa/retrieve',
      { courseId, query, allowedIds, teachingIds, turn: turnHint(turn, key) },
      Math.max(this.timeoutMs, QA_RETRIEVAL_TIMEOUT_MS),
    );
    if (!result) return { status: 'missing', cardIds: [] };
    const { embeddingToken, ...hits } = result;
    if (embeddingToken) turn?.tokens.set(key, embeddingToken);
    return hits;
  }

  async retrieveChunks(
    releaseId: string,
    query: string,
    topK?: number,
    turn?: Turn,
  ): Promise<RetrievedChunk[]> {
    const key = JSON.stringify([releaseId, query]);
    const result = await this.request<
      | RetrievedChunk[]
      | {
          chunks: RetrievedChunk[];
          embeddingToken?: string;
          wikiDegraded?: boolean;
        }
    >('POST', `/releases/${encodeURIComponent(releaseId)}/chunks/retrieve`, {
      query,
      topK,
      turn: turnHint(turn, key),
    });
    if (!result || Array.isArray(result)) return result ?? [];
    if (turn && result.wikiDegraded) turn.wikiDegraded = true;
    if (result.embeddingToken) turn?.tokens.set(key, result.embeddingToken);
    return result.chunks;
  }

  private async write<T>(path: string, body: unknown): Promise<T> {
    const result = await this.request<T>('PUT', path, body);
    if (result === null) throw new NotFoundException('课程不存在');
    return result;
  }

  private async request<T>(
    method: 'GET' | 'PUT' | 'POST',
    path: string,
    body?: unknown,
    timeoutMs = this.timeoutMs,
  ): Promise<T | null> {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (this.options.token)
      headers.authorization = `Bearer ${this.options.token}`;
    if (body !== undefined) headers['content-type'] = 'application/json';

    let response: Response;
    let signal: AbortSignal | undefined;
    try {
      signal = AbortSignal.timeout(timeoutMs);
      response = await this.fetchImpl(`${this.baseUrl}/api/ks/v1${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal,
      });
    } catch (error) {
      const reason =
        signal?.aborted ||
        (error instanceof Error && error.name === 'TimeoutError')
          ? `超时 ${timeoutMs}ms`
          : '无法连接';
      throw new KnowledgeUnavailableError(reason);
    }
    if (response.status === 404) return null;
    if (!response.ok)
      throw new KnowledgeUnavailableError(`HTTP ${response.status}`);
    try {
      const envelope = (await response.json()) as { data?: T };
      return envelope.data ?? null;
    } catch {
      throw new KnowledgeUnavailableError(
        signal.aborted ? `超时 ${timeoutMs}ms` : '响应无法解析',
      );
    }
  }
}
