import type { EvaluationExecution } from './evaluation-execution';
import { withSocraticOpening } from './tutor/socratic-opening';
import { teachingContent } from './tutor/teaching-content';
import { languageRequest, teachingLanguage } from './tutor/teaching-language';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  TUTOR_IMAGE_SOURCE,
  type TutorImageSource,
} from '../contracts/tutor-image';
import {
  recoverLectureImages,
  type ImageRecoveryTrace,
} from './tutor/lecture-image-recovery';
import { createHash, randomUUID } from 'node:crypto';
import {
  KNOWLEDGE_CLIENT,
  findLearnerTutor,
  parseTutorCourseRef,
  type KnowledgeClient,
} from '../ks/contract/knowledge-client';
import {
  AiChatLogger,
  type AiChatLogEntry,
  type AiChatStatus,
} from './ai-chat-logger';
import { AiConfigService } from './ai-config.service';
import { ChatHistoryItemDto, ChatStreamDto } from './dto/chat-stream.dto';
import { DialogueTestStreamDto } from './dto/dialogue-test-stream.dto';
import { LearnerChatStreamDto } from './dto/learner-chat-stream.dto';
import { LearnerChatBudget } from './tutor/learner-chat-budget';
import { LlmTimeoutError } from './providers/llm-provider.interface';
import {
  OpenRouterHttpError,
  OpenRouterTransportError,
} from './providers/openrouter.provider';
import { ProviderRegistry } from './providers/provider.registry';
import { compileMotherbaseDialogue } from './tutor/motherbase-dialogue';
import { prepareReviewedLecture } from './tutor/lecture-teaching';
import {
  retrievalQueries,
  translateSearchText,
} from './tutor/retrieval-language';
import {
  resolveOrderedLecture,
  type LectureEntries,
} from './tutor/ordered-lecture';
import {
  asksForCourseScript,
  asksForDefinition,
  asksForScript,
  stripDefinitionCourseContext,
} from './tutor/definition-request';
import { lectureQuestionLookup } from './tutor/lecture-question-reference';
import {
  asksForAnswerSource,
  lectureSourceSummary,
  matchingLectureSources,
  readLectureTrace,
  splitSourceRequest,
  writeLectureTrace,
  type LectureSource,
  type TutorRunMetadata,
} from './tutor/lecture-turn-source';
import {
  followUpEvidenceMatches,
  lectureFollowUpKind,
  resolveLectureFollowUp,
} from './tutor/lecture-follow-up';
import {
  lectureLanguage,
  translateLectureText,
} from './tutor/lecture-language';
import {
  approvedBodyLocale,
  approvedGlossary,
  isApprovedLocale,
  translateApprovedBody,
} from '../common/approved-translation';
import {
  assessProfessorAnswer,
  qaRollout,
  type ProfessorAnswer,
} from './tutor/professor-qa-coverage';
import {
  exhibitEvidence,
  exhibitDisplay,
  hasExplicitFormula,
  exhibitsForAnswer,
  linkedExhibitPassage,
  previousExhibitIds,
} from './tutor/lecture-exhibits';
import {
  type LectureReference,
  createLectureReferenceStream,
  lectureReferenceMarkdown,
} from './tutor/lecture-references';
import { validateTutorTurn } from './tutor/validator';
import { classifyLectureTopic } from './tutor/lecture-topic-classifier';
import {
  guidanceRules,
  guidedReply,
  studentAttempt,
  type GuidanceState,
} from './tutor/socratic-guidance';
import { tableAnswer } from './tutor/table-answer';
import { readingListAnswer } from './tutor/reading-list';
import {
  runSocraticTurn,
  socraticPromptHash,
  type SocraticState,
} from './tutor/socratic-dialogue';
import {
  readSocraticTrace,
  writeSocraticTrace,
  type SocraticScope,
} from './tutor/socratic-trace';
import {
  buildTutorContext,
  loadTutorRelease,
  passageSource,
  publishedQuestionContext,
  comparisonSubjects,
} from './tutor/course-context';
import {
  RateLimitService,
  type AiRateLimitChannel,
} from './rate-limit.service';

/** 学员端语言指令（已删除，2026-10-29）：
 * - main.md 第 5 节 LANGUAGE 已正式覆盖（含 language switch 不放松 1-4 节约束）
 * - LOCALE_INSTRUCTION 硬编码冗余，不再追加
 */

const MAX_CONTEXT_MESSAGES = 20;

/**
 * AI 对话编排（§4.4.2）：限流 → 加载配置 → 聚合知识库上下文 →
 * 组装 Prompt → Provider 流式调用。
 * 对话不落库（§4.3.2 拍板）；每次对话结束后由 AiChatLogger 旁路写运行日志
 * （§4.4.2 第 7 步，2026-10-22 拍板）。
 */
@Injectable()
export class AiChatService {
  constructor(
    // 课程与 Release 快照归 KS 所有，只经契约读取（docs/Engine_Split_Implementation.md）
    @Inject(KNOWLEDGE_CLIENT) private readonly knowledge: KnowledgeClient,
    private readonly configs: AiConfigService,
    private readonly registry: ProviderRegistry,
    private readonly rateLimit: RateLimitService,
    private readonly chatLogger: AiChatLogger,
    @Optional()
    @Inject(TUTOR_IMAGE_SOURCE)
    private readonly images?: TutorImageSource,
  ) {}

  /** 后台测试对话：读「测试所选 Release」（aiTestReleaseId ?? currentReleaseId） */
  async *streamChat(
    dto: ChatStreamDto,
    signal?: AbortSignal,
    onComplete?: (runtime: TutorRunMetadata) => void,
    ownerId?: string,
  ): AsyncGenerator<string> {
    yield* this.run({
      courseIdHint: dto.courseId,
      message: dto.message,
      mode: dto.mode,
      history: dto.history,
      conversationId: dto.conversationId,
      socraticOwner: ownerId && `admin:${ownerId}`,
      locale: dto.locale ?? null,
      channel: 'admin',
      quota: 'admin-test',
      quotaIdentity: ownerId,
      signal,
      onComplete,
      resolve: async () => {
        const course = await this.knowledge.getCourse(dto.courseId);
        if (!course) throw new NotFoundException('课程不存在');
        if (course.inactive)
          throw new ForbiddenException({
            code: 'KNOWLEDGE_COURSE_INACTIVE',
            message:
              'This knowledge course is inactive. Its content is available for download.',
          });
        const releaseId = course.aiTestReleaseId ?? course.currentReleaseId;
        if (dto.expectedReleaseId && dto.expectedReleaseId !== releaseId) {
          throw new ConflictException('测试版本已变化，请刷新后重试');
        }
        return {
          courseId: course.id,
          courseTitle: course.title,
          // §4.3.1/§5.2（2026-10-20）：后台测试对话读「测试所选 Release」
          releaseId,
        };
      },
    });
  }

  /** 路线参数只作用于本次后台试跑，不写回课程配置或发布指针。 */
  async *streamDialogueTest(
    dto: DialogueTestStreamDto,
    signal?: AbortSignal,
    evaluation?: EvaluationExecution,
    onComplete?: (runtime: TutorRunMetadata) => void,
    ownerId?: string,
  ): AsyncGenerator<string> {
    if (!this.configs.availableModels().includes(dto.model)) {
      throw new BadRequestException('模型不在可用列表中');
    }
    yield* this.run({
      courseIdHint: dto.courseId,
      message: dto.message,
      mode: dto.mode,
      history: dto.history,
      conversationId: dto.conversationId,
      socraticOwner: ownerId && `test:${ownerId}`,
      locale: evaluation?.locale ?? dto.locale ?? null,
      channel: 'admin',
      quota: evaluation?.batch ? 'batch-test' : 'admin-test',
      quotaIdentity: evaluation?.batch ? undefined : ownerId,
      signal,
      evaluation,
      onComplete,
      testRoute: { model: dto.model, useKnowledge: dto.useKnowledge },
      resolve: async () => {
        const course = await this.knowledge.getCourse(dto.courseId);
        if (!course) throw new NotFoundException('课程不存在');
        return {
          courseId: course.id,
          courseTitle: course.title,
          releaseId: dto.releaseId,
        };
      },
    });
  }

  /**
   * 学员端对话按课程来源查找，只读上线 Release。
   */
  async *streamLearnerChat(
    dto: LearnerChatStreamDto,
    signal?: AbortSignal,
    onComplete?: (runtime: TutorRunMetadata) => void,
    requestId?: string,
  ): AsyncGenerator<string> {
    const budget =
      dto.channel === 'study-group' ? undefined : new LearnerChatBudget(signal);
    const stream = this.run({
      requestId,
      budget,
      courseIdHint: dto.externalCourseId,
      coursewareContext:
        dto.channel === 'study-group' ? undefined : dto.coursewareContext,
      message: dto.message,
      mode: dto.channel === 'study-group' ? 'LECTURE' : dto.mode,
      history: dto.history,
      conversationId: dto.conversationId,
      socraticOwner: dto.userId && `learner:${dto.userId}`,
      locale: dto.locale,
      channel: 'learner',
      quota:
        dto.channel === 'study-group'
          ? 'study-group'
          : dto.userId
            ? dto.mode === 'SOCRATIC'
              ? 'socratic'
              : 'lecture'
            : 'portal',
      quotaIdentity:
        dto.channel === 'study-group' ? dto.groupSessionId : dto.userId,
      regenerate: dto.regenerate,
      userId: dto.userId,
      signal: budget?.signal ?? signal,
      onComplete,
      resolve: async () => {
        const course = await findLearnerTutor(
          this.knowledge,
          dto.externalCourseId,
          parseTutorCourseRef(
            dto.courseRef?.source,
            dto.courseRef?.key,
            dto.courseRef?.knowledgeCourseId,
          ),
        );
        if (!course) throw new NotFoundException('课程不存在');
        if (!course.aiTutorOnline) {
          throw new ForbiddenException('该课程 AI 导师未开放');
        }
        if (!course.currentReleaseId) {
          throw new ConflictException('该课程尚未发布可用版本');
        }
        if (
          dto.expectedReleaseId &&
          dto.expectedReleaseId !== course.currentReleaseId
        ) {
          throw new ConflictException('上线版本已变化，请刷新后重试');
        }
        return {
          courseId: course.id,
          courseTitle: course.title,
          releaseId: course.currentReleaseId,
        };
      },
    });
    yield* budget ? budget.guard(stream) : stream;
  }

  /** 产出文本增量流；失败由控制器转 SSE 错误帧。 */
  private async *run(input: {
    requestId?: string;
    budget?: LearnerChatBudget;
    /** 课程解析失败时用于日志的兜底 id（后台为 UUID，学员为 externalId） */
    courseIdHint: string;
    coursewareContext?: string;
    message: string;
    mode: 'LECTURE' | 'SOCRATIC';
    history?: ChatHistoryItemDto[];
    conversationId?: string;
    socraticOwner?: string;
    locale: 'en-GB' | 'zh-CN' | null;
    channel: 'admin' | 'learner';
    /** 限流分桶（2026-10-23）：直播间与后台测试各自单独配额，默认按学员个人对话计 */
    quota?: AiRateLimitChannel;
    quotaIdentity?: string;
    regenerate?: boolean;
    /** Portal 学员 userId（2026-10-28）：用于日志审计和用户级限流分桶；后台测试/直播间不传 */
    userId?: string;
    signal?: AbortSignal;
    evaluation?: EvaluationExecution;
    onComplete?: (runtime: TutorRunMetadata) => void;
    testRoute?: { model: string; useKnowledge: boolean };
    resolve: () => Promise<{
      courseId: string;
      courseTitle: string;
      releaseId: string | null;
    }>;
  }): AsyncGenerator<string> {
    const startedAt = Date.now();
    const requestId = input.requestId ?? randomUUID();
    const { budget } = input;
    const isGatewayTimeout = (error: unknown): error is OpenRouterHttpError =>
      !!budget &&
      error instanceof OpenRouterHttpError &&
      error.upstreamStatus === 504;
    const history = (input.history ?? [])
      .filter(
        (item) =>
          (item.role === 'user' || item.role === 'assistant') &&
          item.content?.trim(),
      )
      .slice(-MAX_CONTEXT_MESSAGES);
    let courseId = input.courseIdHint;
    let releaseId: string | null = null;
    let providerName = 'unknown';
    let model = 'unknown';
    let answer = '';
    let promptHash: string | undefined;
    let teaching: AiChatLogEntry['teaching'];
    let socratic: AiChatLogEntry['socratic'];
    let socraticState: SocraticState | GuidanceState | undefined;
    let socraticScope: Omit<SocraticScope, 'question' | 'answer'> | undefined;
    let followUpRouting: AiChatLogEntry['followUpRouting'];
    let evidenceLog: AiChatLogEntry['evidence'];
    const retrieval: NonNullable<AiChatLogEntry['retrieval']> = {
      languages: [],
      fallback: false,
    };
    const turnEvidence: LectureSource[] = [];
    let finished = false;
    let status: AiChatStatus = 'ok';
    let errorText: string | undefined;
    let upstreamError: AiChatLogEntry['upstreamError'];
    let finishReason: string | null | undefined;
    let usage:
      | {
          inputTokens?: number;
          outputTokens?: number;
          reasoningTokens?: number;
        }
      | undefined;
    const attempts: NonNullable<AiChatLogEntry['attempts']> = [];
    let recorded = false;
    const progress = (stage: string, attempt?: number) => {
      if (recorded) return;
      void this.chatLogger
        .writeProgress({
          requestId,
          stage,
          elapsedMs: Date.now() - startedAt,
          courseId,
          releaseId,
          mode: input.mode,
          channel: input.quota ?? 'portal',
          ...(attempt === undefined ? {} : { attempt }),
        })
        .catch(() => undefined);
    };

    const record = () => {
      if (recorded) return;
      progress(status);
      recorded = true;
      void this.chatLogger
        .write({
          requestId,
          courseId,
          releaseId,
          mode: input.mode,
          channel: input.channel,
          ...(input.userId ? { userId: input.userId } : {}),
          provider: providerName,
          model,
          historyCount: history.length,
          latencyMs: Date.now() - startedAt,
          ...(budget ? { timingMs: budget.snapshot() } : {}),
          ...(budget?.expired ? { deadlineExceeded: true } : {}),
          status,
          promptHash,
          teaching,
          socratic,
          followUpRouting,
          evidence: evidenceLog,
          ...(retrieval.languages.length ? { retrieval } : {}),
          error: errorText,
          upstreamError,
          finishReason,
          usage,
          attempts: attempts.slice(),
          question: input.message,
          answer,
        })
        .catch(() => {
          /* AiChatLogger 内部已兜底；此处防未来替换实现后 unhandled rejection */
        });
    };
    if (budget) {
      budget.onInterrupted = () => {
        status = budget.expired ? 'error' : 'aborted';
        if (budget.expired) errorText = 'AI Tutor request deadline exceeded';
        record();
      };
    }
    try {
      progress('started');
      const resolved = await input.resolve();
      budget?.signal.throwIfAborted();
      courseId = resolved.courseId;
      releaseId = resolved.releaseId;
      // 2026-10-29：没有可用版本（aiTestReleaseId 和 currentReleaseId 都 null）时直接拒绝，
      // 避免用空知识上下文回答（QA：新建课程未发布版本也能打开对话）
      if (!releaseId) {
        throw new BadRequestException('该课程没有可用的测试或上线版本');
      }
      await this.rateLimit.assertAllowed(
        courseId,
        input.quota ?? 'portal',
        input.quotaIdentity,
        input.regenerate,
      );
      progress('release_resolved');
      budget?.signal.throwIfAborted();
      const release = await loadTutorRelease(
        this.knowledge,
        courseId,
        releaseId,
      );
      budget?.signal.throwIfAborted();
      budget?.enter('teaching');
      const readChunks: KnowledgeClient['retrieveChunks'] = (...args) =>
        this.knowledge.retrieveChunks(...args);
      const retrieveChunks =
        budget?.timed('retrieval', readChunks) ?? readChunks;
      const assessEvidence =
        budget?.timed('matching', assessProfessorAnswer) ??
        assessProfessorAnswer;
      const translateQuery =
        budget?.timed('translation', translateSearchText) ??
        translateSearchText;
      const translateBody =
        budget?.timed('translation', translateApprovedBody) ??
        translateApprovedBody;
      const translateLecture =
        budget?.timed('translation', translateLectureText) ??
        translateLectureText;
      const usesLectureKnowledge =
        input.mode === 'LECTURE' && input.testRoute?.useKnowledge !== false;
      const { question, includeSource } = usesLectureKnowledge
        ? splitSourceRequest(input.message)
        : { question: input.message.trim(), includeSource: false };
      const previousUser = history.findLast((item) => item.role === 'user');
      const previousAssistant = history.at(-1);
      let dialogueRun:
        ReturnType<AiConfigService['resolveTutorRun']> | undefined;
      const resolveDialogueRun = () =>
        (dialogueRun ??= this.configs
          .resolveTutorRun(courseId, release.id, input.mode)
          .then((current) =>
            input.evaluation
              ? {
                  ...input.evaluation.snapshot,
                  runtime: {
                    ...input.evaluation.snapshot.runtime,
                    apiKey: current.runtime.apiKey,
                  },
                }
              : current,
          ));
      const pack = release.socraticPackage;
      if (
        input.mode === 'SOCRATIC' &&
        input.conversationId &&
        input.socraticOwner
      ) {
        socraticScope = {
          owner: input.socraticOwner,
          conversationId: input.conversationId,
          courseId,
          releaseId,
        };
      }
      const scope =
        socraticScope && previousUser && previousAssistant?.role === 'assistant'
          ? {
              ...socraticScope,
              question: previousUser.content,
              answer: previousAssistant.content,
            }
          : undefined;
      const trace = previousAssistant?.socraticTrace;
      const previousState =
        scope && input.testRoute?.useKnowledge !== false
          ? readSocraticTrace(trace, scope)
          : undefined;
      const guidance = scope
        ? readSocraticTrace(trace, scope, true)
        : undefined;
      const firstAttempt = studentAttempt(guidance?.firstAttempt, history);
      const priorTurn = previousState ?? guidance;
      const language = teachingLanguage(
        question,
        priorTurn?.view,
        input.locale,
      );
      const delivery =
        input.mode === 'SOCRATIC'
          ? teachingContent({
              release,
              version: release.id,
              externalId:
                input.channel === 'learner' ? input.courseIdHint : undefined,
              owner: JSON.stringify([
                input.socraticOwner,
                input.conversationId,
              ]),
              language,
              previous: priorTurn?.view,
              signal: input.signal,
              connect: async () => {
                const { runtime } = await resolveDialogueRun();
                return {
                  provider: this.registry.get(runtime.provider),
                  runtime: {
                    ...runtime,
                    model: input.testRoute?.model ?? runtime.model,
                  },
                };
              },
            })
          : undefined;
      const remember = (state?: SocraticState | GuidanceState) => {
        if (!delivery) return state;
        if (
          !state &&
          !delivery.view.locked &&
          !delivery.outcomes.length &&
          !priorTurn?.view?.locked
        )
          return;
        return {
          ...(state ?? { cardId: '', answered: [], lowMisses: 0 }),
          view: delivery.view,
        };
      };
      const access = delivery && languageRequest(question);
      if (access && delivery) {
        providerName = 'local';
        answer =
          access === 'switch'
            ? language.locale === 'zh-CN'
              ? '接下来我会用中文。'
              : 'I’ll continue in English.'
            : delivery.render(
                await delivery.recall(question, access === 'original'),
              );
        socraticState = remember(priorTurn);
        yield answer;
        finished = true;
        return;
      }
      const lookup =
        input.testRoute?.useKnowledge !== false
          ? tableAnswer(
              release.teachingPackage,
              question,
              lectureLanguage(question, previousUser?.content, input.locale),
            )
          : undefined;
      if (lookup !== undefined) {
        input.signal?.throwIfAborted();
        socraticState = previousState ?? guidance;
        providerName = 'local';
        progress('table_direct_answer');
        answer = lookup;
        yield answer;
        finished = true;
        return;
      }
      const reading =
        input.testRoute?.useKnowledge !== false
          ? readingListAnswer(
              release.teachingPackage,
              question,
              lectureLanguage(question, previousUser?.content, input.locale),
              input.mode === 'SOCRATIC',
            )
          : undefined;
      if (reading !== undefined) {
        input.signal?.throwIfAborted();
        socraticState = previousState ?? guidance;
        providerName = 'local';
        progress('reading_list_direct_answer');
        answer = reading;
        yield answer;
        finished = true;
        return;
      }
      if (
        socraticScope &&
        input.testRoute?.useKnowledge !== false &&
        pack?.version === 1 &&
        pack.misunderstandings.length
      ) {
        const { runtime, dialoguePrompts } = await resolveDialogueRun();
        const decisionModel = input.testRoute?.model ?? runtime.model;
        const turn = await runSocraticTurn({
          pack,
          prompts: dialoguePrompts,
          state: previousState,
          guidance,
          firstAttempt: previousState
            ? studentAttempt(previousState.firstAttempt, history)
            : firstAttempt,
          message: question,
          topic: previousUser?.content ?? '',
          locale: language.locale,
          pages: release.pages,
          practiceSeed: input.conversationId,
          retrievePracticePassages: async (topic) => {
            const context = await buildTutorContext(
              { retrieveChunks },
              release,
              topic,
            );
            return context.strategy === 'retrieval'
              ? (context.passages ?? [])
              : undefined;
          },
          provider: this.registry.get(runtime.provider),
          runtime: {
            apiKey: runtime.apiKey,
            baseUrl: runtime.baseUrl,
            model: decisionModel,
          },
          signal: input.signal,
        });
        socratic = turn.log;
        if (turn.blocks) {
          model = decisionModel;
          providerName = runtime.provider;
          promptHash = socraticPromptHash;
          const visible = await delivery!.present(turn.blocks);
          socraticState = remember(
            visible ? (turn.resumeGuidance ?? turn.state) : priorTurn,
          );
          answer = delivery!.render(visible?.join('\n\n') ?? delivery!.notice);
          if (
            visible &&
            !guidance &&
            !previousState?.questionId &&
            turn.state?.questionId &&
            ['matched', 'correction_check'].includes(turn.log.action)
          ) {
            answer = withSocraticOpening(answer, language.locale === 'zh-CN', {
              start: turn.log.action === 'matched' ? 'card' : 'correction',
            });
          }
          yield answer;
          finished = true;
          return;
        }
      }
      const previousEvidence =
        usesLectureKnowledge &&
        previousUser &&
        previousAssistant?.role === 'assistant'
          ? readLectureTrace(previousAssistant.lectureTrace, {
              courseId,
              releaseId,
              question: previousUser.content,
            })
          : [];
      const matchingSources = matchingLectureSources(
        question,
        previousEvidence,
      );
      const anchorSources =
        matchingSources.length === 1
          ? matchingSources
          : matchingSources.filter(
                (item) => item.question === matchingSources[0]?.question,
              ).length === matchingSources.length
            ? matchingSources
            : [];
      const comparison =
        input.mode === 'LECTURE' ? comparisonSubjects(question) : [];
      const continuation =
        input.mode === 'LECTURE'
          ? resolveLectureFollowUp(
              question,
              history,
              anchorSources[0]?.question,
              previousEvidence.length > 1 && anchorSources.length === 0,
            )
          : undefined;
      const conceptFollowUp = continuation?.kind;
      const previousQuestion = history.findLast(
        (item) =>
          item.role === 'user' &&
          (!conceptFollowUp || !lectureFollowUpKind(item.content)),
      )?.content;
      const lastTurn = history.at(-1);
      const reference =
        input.mode === 'LECTURE' && input.testRoute?.useKnowledge !== false
          ? lectureQuestionLookup(
              question,
              release.pages,
              lectureLanguage(question, previousQuestion, input.locale),
              lastTurn?.role === 'assistant' ? lastTurn.content : undefined,
            )
          : undefined;
      const resolvedQuestion =
        reference && reference.kind !== 'clarify' ? reference : undefined;
      let queryRuntime:
        ReturnType<AiConfigService['resolveRuntime']> | undefined;
      const resolveQueryRuntime = () =>
        (queryRuntime ??= this.configs.resolveRuntime(
          courseId,
          release.id,
          input.mode,
        )).catch(() => undefined);
      let chineseContent: boolean | undefined;
      const queries = retrievalQueries(
        async (text, language) => {
          const runtime = await resolveQueryRuntime();
          if (!runtime?.apiKey) return;
          return translateQuery(
            this.registry.get(runtime.provider),
            {
              apiKey: runtime.apiKey,
              baseUrl: runtime.baseUrl,
              model: input.testRoute?.model ?? runtime.model,
            },
            text,
            language,
            input.signal,
          );
        },
        () =>
          (chineseContent ??=
            release.pages.some((page) =>
              /\p{Script=Han}/u.test(page.title + (page.contentMd ?? '')),
            ) ||
            /\p{Script=Han}/u.test(
              JSON.stringify(release.teachingPackage ?? null),
            )),
        (language, fallback) => {
          if (!retrieval.languages.includes(language))
            retrieval.languages.push(language);
          retrieval.fallback ||= fallback;
        },
      );
      const retrieveWiki = async (id: string, query: string, topK?: number) => {
        const english =
          orderedQuery === query && ordered && ordered.gaps.length > 1
            ? (
                await Promise.all(
                  ordered.gaps.map((gap) => queries.english(gap)),
                )
              ).join('\n')
            : await queries.english(query);
        input.signal?.throwIfAborted();
        const read = (text: string) =>
          topK === undefined
            ? retrieveChunks(id, text)
            : retrieveChunks(id, text, topK);
        const primary = await read(english).then(
          (chunks) => ({ chunks, error: undefined }),
          (error: unknown) => ({ chunks: [], error }),
        );
        input.signal?.throwIfAborted();
        const local = await queries.fallback(query, english);
        if (!local || local === english) {
          if (primary.error instanceof Error) throw primary.error;
          if (primary.error !== undefined)
            throw new Error('Wiki retrieval failed', { cause: primary.error });
          return primary.chunks;
        }
        if (primary.chunks.length) {
          const runtime = await resolveQueryRuntime();
          const evidence =
            runtime?.apiKey &&
            (await assessEvidence(
              this.registry.get(runtime.provider),
              {
                apiKey: runtime.apiKey,
                baseUrl: runtime.baseUrl,
                model: input.testRoute?.model ?? runtime.model,
              },
              query,
              primary.chunks.slice(0, 6).map((chunk, index) => ({
                cardId: String(index),
                question: [chunk.pageTitle, chunk.heading]
                  .filter(Boolean)
                  .join(' '),
                answerMd: chunk.content,
              })),
              lectureLanguage(question, previousQuestion, input.locale),
              input.signal,
            ));
          if (evidence && evidence.coverage === 'full') return primary.chunks;
        }
        input.signal?.throwIfAborted();
        queries.usedFallback(local);
        const extra = await read(local).catch(() => []);
        const ranked = new Map(
          [...extra, ...primary.chunks].map(
            (chunk) =>
              [
                JSON.stringify([chunk.pageTitle, chunk.heading, chunk.content]),
                chunk,
              ] as const,
          ),
        );
        return [...ranked.values()].slice(0, topK ?? 6);
      };
      const recall = this.knowledge.retrieveProfessorQa?.bind(this.knowledge);
      const recallQa =
        budget && recall ? budget.timed('retrieval', recall) : recall;
      const recallQaInEnglish = async (
        query: string,
        ids: string[],
        teachingIds?: string[],
      ) => {
        const english = await queries.english(query);
        const read = (text: string) =>
          teachingIds
            ? recallQa!(courseId, release.id, text, ids, teachingIds)
            : recallQa!(courseId, release.id, text, ids);
        let attempted = false;
        const fallback = async () => {
          if (attempted) return;
          attempted = true;
          const native = await queries.fallback(query, english);
          if (!native) return;
          input.signal?.throwIfAborted();
          queries.usedFallback(native);
          return read(native).catch(() => undefined);
        };
        const primary = await read(english);
        return {
          result:
            primary.cardIds.length || primary.teachingCardIds?.length
              ? primary
              : ((await fallback()) ?? primary),
          fallback,
        };
      };
      let passages: string[] = [];
      const sources: ReturnType<typeof passageSource>[] = [];
      let contextStrategy: NonNullable<AiChatLogEntry['evidence']>['context'] =
        input.testRoute?.useKnowledge === false ? 'disabled' : 'not_requested';
      const buildContext = async (
        query: string,
        topics: string[] = [],
        referenceOffset = 0,
      ) => {
        if (input.testRoute?.useKnowledge === false) return '';
        if (resolvedQuestion) {
          const context = await publishedQuestionContext(
            { retrieveChunks: retrieveWiki },
            release,
            resolvedQuestion.source,
            query,
            sources,
          );
          passages = context.passages;
          contextStrategy = 'published_question';
          progress('context_published_question');
          return context.text;
        }
        const context = await buildTutorContext(
          { retrieveChunks: retrieveWiki },
          release,
          query,
          topics,
          'wiki',
          sources,
          input.mode === 'LECTURE'
            ? [
                ...topicsToCheck,
                ...comparisonSubjects(orderedQuery ?? question),
              ]
            : undefined,
          referenceOffset,
        );
        contextStrategy =
          context.text === null ? 'retrieval_empty' : context.strategy;
        progress(`context_${context.strategy}`);
        passages = context.passages ?? [];
        return context.text;
      };

      const display =
        input.mode === 'LECTURE' ? exhibitDisplay(question) : 'auto';
      const suppressImages = display === 'words' || display === 'no-image';
      const canDisplay = (ref: LectureReference) =>
        display !== 'words' &&
        !(suppressImages && ref.kind === 'image') &&
        !(display === 'image' && ref.kind !== 'image');
      const priorObjects = previousExhibitIds(history, release.id);
      const rollout = qaRollout(courseId);
      const orderedEnabled =
        usesLectureKnowledge &&
        rollout === 'on' &&
        !reference &&
        !continuation &&
        !priorObjects.length &&
        display === 'auto' &&
        !asksForScript.test(stripDefinitionCourseContext(question));
      let orderedEntries: LectureEntries | undefined;
      let orderedQuery: string | undefined;
      let approvedPrefix = '';
      let eligible: ProfessorAnswer[] = [];
      let eligibleTeaching: string[] = [];
      let rankedCards: string[] = [];
      let rankedParts = new Map<string, number>();
      let topicsToCheck: string[] = [];
      let qaLanguage = '';
      let qaSearch: NonNullable<AiChatLogEntry['teaching']>['qaSearch'];
      let reviewed: ReturnType<typeof prepareReviewedLecture> | undefined =
        input.mode === 'LECTURE' &&
        input.testRoute?.useKnowledge !== false &&
        release.teachingPackage !== undefined
          ? prepareReviewedLecture(
              release,
              question,
              previousQuestion,
              undefined,
              priorObjects,
              input.locale,
              rollout === 'off'
                ? undefined
                : {
                    ...(orderedEnabled
                      ? {
                          collectOrdered: (entries: LectureEntries) => {
                            orderedEntries = entries;
                          },
                        }
                      : {}),
                    collect: (cards, language, teachingIds) => {
                      eligible = cards;
                      qaLanguage = language;
                      eligibleTeaching = teachingIds;
                    },
                  },
            )
          : undefined;
      if (reference?.kind === 'clarify') {
        input.signal?.throwIfAborted();
        providerName = 'local';
        model = 'question-reference';
        answer = reference.answer;
        evidenceLog = {
          route: 'direct_clarification',
          context: 'not_requested',
          sources: [],
        };
        promptHash = createHash('sha256')
          .update(JSON.stringify([release.id, question, answer]))
          .digest('hex');
        progress('question_reference_clarification');
        yield answer;
        input.signal?.throwIfAborted();
        finished = true;
        return;
      }
      if (resolvedQuestion) reviewed = undefined;
      const externalCourseId =
        input.channel === 'learner' ? input.courseIdHint : undefined;
      const answerLanguage =
        delivery?.view.locale ??
        lectureLanguage(question, previousQuestion, input.locale);
      const renderApproved = async (
        text: string,
        references: LectureReference[],
        translate = true,
        published?: { cardId: string; original: string },
      ) => {
        const allowed = new Map(
          references.filter(canDisplay).map((ref) => [ref.id, ref]),
        );
        const sourceLanguage = published
          ? approvedBodyLocale(published.original)
          : /\p{Script=Han}/u.test(text)
            ? 'zh-CN'
            : 'en-GB';
        if (
          translate &&
          published &&
          isApprovedLocale(answerLanguage) &&
          answerLanguage !== sourceLanguage
        ) {
          const trace = {
            cardId: published.cardId,
            sourceLocale: sourceLanguage,
            targetLocale: answerLanguage,
          };
          const routing = teaching?.orderedLecture;
          const translations = routing
            ? (routing.translations ??= [])
            : undefined;
          const runtime = await resolveQueryRuntime();
          const result = runtime?.apiKey
            ? await translateBody(
                this.registry.get(runtime.provider),
                {
                  apiKey: runtime.apiKey,
                  baseUrl: runtime.baseUrl,
                  model: input.testRoute?.model ?? runtime.model,
                },
                text,
                answerLanguage,
                approvedGlossary(release.teachingPackage),
                { signal: input.signal },
              )
            : { failure: 'no_provider' as const };
          text =
            'body' in result
              ? result.body
              : answerLanguage === 'zh-CN'
                ? '找到了对应的已发布内容，但暂时无法提供完整的中文译文。你可以说「查看原文」。'
                : 'I found the relevant published content, but a complete English translation is temporarily unavailable. You can ask “Show me the original”.';
          translations?.push(
            'body' in result
              ? { ...trace, route: 'inline' }
              : { ...trace, route: 'notice', failure: result.failure },
          );
        } else if (translate && answerLanguage !== sourceLanguage) {
          const runtime = await this.configs
            .resolveRuntime(courseId, release.id, input.mode)
            .catch(() => undefined);
          if (runtime?.apiKey) {
            text =
              (await translateLecture(
                this.registry.get(runtime.provider),
                {
                  apiKey: runtime.apiKey,
                  baseUrl: runtime.baseUrl,
                  model: input.testRoute?.model ?? runtime.model,
                },
                text,
                question,
                answerLanguage,
                input.signal,
              )) ?? text;
          }
        }
        input.signal?.throwIfAborted();
        let rendered = text.replace(
          /!?\[[^\]\r\n]*\]\(refobj:([a-z0-9-]+)\)/g,
          (_link, id: string) => {
            const reference = allowed.get(id);
            if (!reference) return '';
            if (!teaching?.objectIds.includes(id)) teaching?.objectIds.push(id);
            return lectureReferenceMarkdown(
              reference,
              courseId,
              externalCourseId,
              release.id,
            );
          },
        );
        if (externalCourseId)
          rendered = rendered.replaceAll(
            `/api/files/images/${courseId}/`,
            `/api/user/courses/${encodeURIComponent(externalCourseId)}/images/`,
          );
        return rendered;
      };
      const entriesFor = (part: string) => {
        let entries: LectureEntries | undefined;
        prepareReviewedLecture(
          release,
          part,
          undefined,
          undefined,
          [],
          input.locale,
          {
            collectOrdered: (value) => {
              entries = value;
            },
          },
        );
        return entries!;
      };
      let ordered:
        Awaited<ReturnType<typeof resolveOrderedLecture>> | undefined;
      const sourceNote = () =>
        lectureSourceSummary(turnEvidence, answerLanguage === 'zh-CN');
      const turnNotes = () =>
        [
          ...(ordered?.clarifications.map(
            (part) =>
              (answerLanguage === 'zh-CN'
                ? '这一问指的是哪个概念？'
                : 'Which concept does this part refer to?') +
              '\n> ' +
              part,
          ) ?? []),
          includeSource ? sourceNote() : '',
        ]
          .filter(Boolean)
          .join('\n\n');
      const withTurnNotes = (text: string) =>
        [text, turnNotes()].filter(Boolean).join('\n\n');
      if (usesLectureKnowledge && asksForAnswerSource(question)) {
        input.signal?.throwIfAborted();
        turnEvidence.push(...matchingSources);
        const note = sourceNote();
        followUpRouting = {
          kind: 'source',
          result: note ? 'source' : 'clarify',
        };
        answer =
          note ||
          (answerLanguage === 'zh-CN'
            ? '你想核对哪一段的来源？可以贴出对应的句子。'
            : 'Which part would you like me to source? You can paste the sentence here.');
        providerName = 'local';
        model = 'lecture-source';
        evidenceLog = {
          route: note ? 'direct_answer' : 'direct_clarification',
          context: contextStrategy,
          sources,
        };
        yield answer;
        input.signal?.throwIfAborted();
        finished = true;
        return;
      }
      if (
        usesLectureKnowledge &&
        continuation?.kind === 'quotation' &&
        !reference &&
        !priorObjects.length
      ) {
        const requestedKind = continuation.quotationSource;
        const selected = matchingSources.filter((source) =>
          requestedKind === 'professor_qa'
            ? source.kind === 'professor_qa'
            : requestedKind === 'course_context'
              ? source.kind === 'wiki'
              : true,
        );
        if (selected.length === 1) {
          const source = selected[0];
          const entries =
            release.teachingPackage === undefined
              ? undefined
              : entriesFor(source.question);
          let original: string | undefined;
          if (source.kind === 'wiki' && source.contentHash) {
            original = release.pages
              .find(
                ({ title, contentMd }) =>
                  title === source.title &&
                  contentMd?.trim() &&
                  passageSource(title, null, contentMd.trim()).contentHash ===
                    source.contentHash,
              )
              ?.contentMd?.trim();
            if (!original) {
              await buildContext(source.question).catch(() => null);
              input.signal?.throwIfAborted();
              const index = sources.findIndex(
                (item) =>
                  [item.pageTitle, item.heading].filter(Boolean).join(' — ') ===
                    source.title && item.contentHash === source.contentHash,
              );
              original = passages[index];
            }
          } else if (source.kind === 'professor_qa') {
            original = entries?.qa.find(
              ({ cardId }) => cardId === source.cardId,
            )?.answerMd;
          } else {
            original = entries?.definitions.find(
              ({ cardId }) => cardId === source.cardId,
            )?.text;
          }
          providerName = 'local';
          model = 'lecture-source';
          if (original) {
            turnEvidence.push(source);
            const text = await renderApproved(
              original,
              entries?.references(original) ?? [],
              false,
            );
            answer = [text, sourceNote()].filter(Boolean).join('\n\n');
          } else {
            answer =
              answerLanguage === 'zh-CN'
                ? '当前发布版本无法核实上一轮引用的原文。'
                : 'I could not verify the original wording cited in the previous answer.';
          }
          evidenceLog = {
            route: original ? 'direct_answer' : 'direct_clarification',
            context: contextStrategy,
            sources,
          };
          yield answer;
          input.signal?.throwIfAborted();
          finished = true;
          return;
        }
        if (selected.length > 1 && !requestedKind) {
          turnEvidence.push(...selected);
          const prompt =
            answerLanguage === 'zh-CN'
              ? '你想查看哪条内容的原文？'
              : 'Which entry would you like me to quote?';
          answer = [prompt, sourceNote()].join('\n\n');
          providerName = 'local';
          model = 'lecture-source';
          followUpRouting = { kind: 'quotation', result: 'clarify' };
          evidenceLog = {
            route: 'direct_clarification',
            context: contextStrategy,
            sources,
          };
          yield answer;
          input.signal?.throwIfAborted();
          finished = true;
          return;
        }
      }
      if (
        orderedEntries &&
        reviewed &&
        reviewed.kind !== 'reference' &&
        !('exhibitClarification' in reviewed) &&
        !(reviewed.kind === 'wiki' && reviewed.focus)
      ) {
        ordered = await resolveOrderedLecture(
          question,
          orderedEntries,
          entriesFor,
          recallQa,
          async (part, candidates, requiresDefinition) => {
            const runtime = await resolveQueryRuntime();
            return runtime?.apiKey
              ? assessEvidence(
                  this.registry.get(runtime.provider),
                  {
                    apiKey: runtime.apiKey,
                    baseUrl: runtime.baseUrl,
                    model: input.testRoute?.model ?? runtime.model,
                  },
                  part,
                  candidates,
                  answerLanguage,
                  input.signal,
                  undefined,
                  undefined,
                  { checkEquivalence: true, requiresDefinition },
                )
              : undefined;
          },
          courseId,
          release.id,
          input.signal,
          queries,
        );
        teaching = {
          ...reviewed.trace,
          outcome: ordered.approved.length
            ? 'ordered_lecture'
            : 'wiki_fallback',
          selectedCardIds: [
            ...new Set(ordered.approved.map(({ cardId }) => cardId)),
          ],
          sourceIds: [],
          excluded: [],
          orderedLecture: {
            matches: ordered.approved.map(({ cardId, source, coverage }) => ({
              cardId,
              source,
              coverage,
            })),
            gapCount: ordered.gaps.length,
          },
        };
        const approved = await Promise.all(
          ordered.approved.map((part) =>
            renderApproved(part.text, part.references, true, part),
          ),
        );
        ordered.approved.forEach((part, index) => {
          if (!approved[index].trim()) return;
          turnEvidence.push({
            kind: part.source === 'definition' ? 'definition' : 'professor_qa',
            cardId: part.cardId,
            title: part.title,
            question: part.question,
          });
        });
        approvedPrefix = [
          ...new Set(approved.filter((text) => text.trim())),
        ].join('\n\n');
        if (!ordered.gaps.length) {
          answer = withTurnNotes(approvedPrefix);
          if (!answer.trim())
            throw new ConflictException('LECTURE_APPROVED_ANSWER_EMPTY');
          providerName = 'local';
          model = 'approved-content';
          evidenceLog = {
            route: 'direct_answer',
            context: contextStrategy,
            sources,
          };
          promptHash = createHash('sha256')
            .update(JSON.stringify([teaching.packageHash, question, answer]))
            .digest('hex');
          progress('reviewed_direct_answer');
          yield answer;
          input.signal?.throwIfAborted();
          finished = true;
          return;
        }
        if (approvedPrefix || ordered.clarifications.length)
          orderedQuery = ordered.gaps.join('\n');
        if (approvedPrefix) {
          answer = approvedPrefix + '\n\n';
          yield answer;
          input.signal?.throwIfAborted();
        }
        if (
          reviewed.kind !== 'wiki' &&
          !(
            reviewed.kind === 'clarify' &&
            comparison.length > 1 &&
            !approvedPrefix
          )
        )
          reviewed = undefined;
      }
      const directCandidate =
        !ordered && reviewed?.kind === 'wiki'
          ? reviewed.directCandidate
          : undefined;
      const reviewDefinition = () => {
        if (
          reviewed?.kind === 'reviewed' &&
          'definition' in reviewed &&
          reviewed.definition
        )
          return reviewed;
        if (!directCandidate) return undefined;
        const result = prepareReviewedLecture(
          release,
          question,
          previousQuestion,
          undefined,
          priorObjects,
          input.locale,
          { rankedCards, rankedParts, ignoreProfessorQa: true },
        );
        if (
          result.kind === 'reviewed' &&
          'definition' in result &&
          result.definition
        )
          return result;
      };
      const preferredDefinition = reviewDefinition();
      const definitionRequest = preferredDefinition?.definition;
      const definitionParts = definitionRequest?.requests;
      const courseScriptOnly =
        !!definitionParts?.remaining.length &&
        definitionParts.remaining.every(asksForCourseScript);
      const definitionFirst = !!(
        definitionRequest?.uniqueDefinition ||
        definitionRequest?.inherited ||
        courseScriptOnly
      );
      if (definitionFirst) reviewed = preferredDefinition;
      const scopedQa =
        definitionParts?.covered.length && !definitionFirst
          ? definitionParts.remaining
          : undefined;
      const scriptRequests =
        scopedQa?.filter(
          (part) =>
            asksForCourseScript(part) && definitionRequest?.gaps.includes(part),
        ) ?? [];
      const qaQuestion = scopedQa
        ? scopedQa.filter((part) => !asksForCourseScript(part)).join('\n')
        : question;
      const followsDefinition =
        continuation &&
        definitionRequest?.inherited &&
        definitionRequest.names.some((name) =>
          asksForDefinition(continuation.anchor, name),
        ) &&
        continuation.kind !== 'condition' &&
        (continuation.kind !== 'quotation' ||
          (continuation.quotationSource === 'course_context' &&
            !!preferredDefinition?.trace.sourceIds.length)) &&
        !continuation.anotherExample;
      const scopedFollowUp =
        !resolvedQuestion &&
        !priorObjects.length &&
        input.testRoute?.useKnowledge !== false &&
        display !== 'image' &&
        reviewed?.kind !== 'reference' &&
        !(reviewed?.kind === 'wiki' && reviewed.focus) &&
        !hasExplicitFormula(question) &&
        (!followsDefinition || anchorSources.length > 0)
          ? continuation
          : undefined;
      let followUpContext: string | undefined;
      if (scopedFollowUp) {
        const { anchor, target, kind, previousAnswer, anotherExample } =
          scopedFollowUp;
        const language = lectureLanguage(question, anchor, input.locale);
        followUpRouting = {
          kind,
          ...(anchor
            ? { anchorHash: createHash('sha256').update(anchor).digest('hex') }
            : {}),
          result: 'clarify',
        };
        if (
          !scopedFollowUp.ambiguous &&
          reviewed?.trace.outcome !== 'ambiguous_definition_follow_up'
        ) {
          const runtime = await this.configs.resolveRuntime(
            courseId,
            release.id,
            input.mode,
          );
          const provider = this.registry.get(runtime.provider);
          const settings = {
            ...runtime,
            model: input.testRoute?.model ?? runtime.model,
          };
          const requiredRole =
            kind === 'example' || kind === 'reason' || kind === 'quotation'
              ? kind
              : undefined;
          const assessment = {
            request: question,
            requiredRole,
            previousAnswer,
            anotherExample,
          };
          const validateExcerpts = (excerpts: string[]) => {
            const valid = followUpEvidenceMatches(
              scopedFollowUp,
              question,
              excerpts,
            );
            if (!valid && followUpRouting)
              followUpRouting.reason = 'follow_up_constraints_missing';
            return valid;
          };
          const assess = (
            text: string,
            candidates: ProfessorAnswer[],
            requirement?: typeof assessment,
          ) =>
            runtime.apiKey
              ? assessEvidence(
                  provider,
                  settings,
                  text,
                  candidates,
                  language,
                  input.signal,
                  anchor,
                  (reason) => {
                    if (followUpRouting) followUpRouting.reason = reason;
                  },
                  requirement,
                )
              : undefined;
          const courseQuote =
            scopedFollowUp.quotationSource === 'course_context';
          if (!courseQuote && release.teachingPackage !== undefined) {
            try {
              let anchorCandidates: ProfessorAnswer[] = [];
              const priorSelection = prepareReviewedLecture(
                release,
                anchor,
                undefined,
                undefined,
                [],
                input.locale,
                {
                  collect: (cards) => {
                    anchorCandidates = cards;
                  },
                  collectOrdered: (entries) => {
                    if (!anchorCandidates.length) anchorCandidates = entries.qa;
                  },
                },
              );
              const exact =
                priorSelection.kind === 'wiki'
                  ? priorSelection.directCandidate
                  : undefined;
              const claimedQa = anchorSources.find(
                ({ kind }) => kind === 'professor_qa',
              );
              let anchorQa = claimedQa
                ? anchorCandidates.find(
                    ({ cardId }) => cardId === claimedQa.cardId,
                  )
                : exact;
              if (
                !anchorQa &&
                rollout === 'on' &&
                anchorCandidates.length &&
                this.knowledge.retrieveProfessorQa
              ) {
                const recalled = await recallQaInEnglish(
                  anchor,
                  anchorCandidates.map(({ cardId }) => cardId),
                );
                const tried = new Set<string>();
                const verify = async (ids: string[]) => {
                  const candidates = anchorCandidates.filter(
                    ({ cardId }) => ids.includes(cardId) && !tried.has(cardId),
                  );
                  candidates.forEach(({ cardId }) => tried.add(cardId));
                  const evidence = candidates.length
                    ? await assess(anchor, candidates)
                    : undefined;
                  return evidence?.coverage === 'full'
                    ? candidates.find(
                        ({ cardId }) => cardId === evidence.cardId,
                      )
                    : undefined;
                };
                anchorQa = await verify(recalled.result.cardIds);
                if (!anchorQa) {
                  const native = await recalled.fallback();
                  if (native) anchorQa = await verify(native.cardIds);
                }
              }
              if (anchorQa) {
                followUpRouting.anchorQaId = anchorQa.cardId;
                const evidence = await assess(target, [anchorQa], assessment);
                if (
                  evidence?.coverage === 'full' &&
                  validateExcerpts(evidence.excerpts)
                ) {
                  const selection = prepareReviewedLecture(
                    release,
                    question,
                    anchor,
                    undefined,
                    [],
                    input.locale,
                    { professorEvidence: evidence },
                  );
                  if (
                    selection.kind === 'reviewed' &&
                    selection.trace.qaId === anchorQa.cardId
                  ) {
                    reviewed = selection;
                    turnEvidence.push({
                      kind: 'professor_qa',
                      title: anchorQa.question,
                      cardId: anchorQa.cardId,
                      question: anchor,
                    });
                    followUpRouting.result = 'professor_qa';
                  }
                }
              }
            } catch {
              input.signal?.throwIfAborted();
              followUpRouting.reason = 'anchor_qa_unavailable';
            }
          }
          const professorQuote =
            scopedFollowUp.quotationSource === 'professor_qa';
          if (
            followUpRouting.result === 'clarify' &&
            !courseQuote &&
            !professorQuote &&
            kind !== 'quotation' &&
            release.teachingPackage !== undefined
          ) {
            const entries = entriesFor(anchor);
            const claimedDefinition = anchorSources.find(
              ({ kind }) => kind === 'definition',
            );
            const definition = claimedDefinition
              ? entries.definitions.find(
                  ({ cardId }) => cardId === claimedDefinition.cardId,
                )
              : entries.definition;
            if (definition) {
              const evidence = await assess(
                target,
                [
                  {
                    cardId: definition.cardId,
                    question: anchor,
                    answerMd: definition.text,
                  },
                ],
                assessment,
              );
              if (
                evidence?.coverage === 'full' &&
                validateExcerpts(evidence.excerpts)
              ) {
                followUpContext = JSON.stringify({
                  definition: definition.name,
                  evidence: evidence.excerpts,
                });
                turnEvidence.push({
                  kind: 'definition',
                  title: definition.name,
                  cardId: definition.cardId,
                  question: anchor,
                });
                followUpRouting.result = 'definition';
                reviewed = undefined;
              }
            }
          }
          if (followUpRouting.result === 'clarify' && !professorQuote) {
            try {
              await buildContext(target);
              const candidates = (
                sources.length && !passages.length
                  ? release.pages
                      .filter((p) => p.contentMd?.trim())
                      .map((p) => p.contentMd ?? '')
                  : passages
              ).flatMap((body, index) =>
                body.trim()
                  ? [
                      {
                        cardId: String(index),
                        question: sources[index]?.pageTitle ?? '',
                        answerMd: body,
                      },
                    ]
                  : [],
              );
              const evidence = await assess(target, candidates, assessment);
              const source = evidence && sources[Number(evidence.cardId)];
              if (
                evidence?.coverage === 'full' &&
                source &&
                validateExcerpts(evidence.excerpts)
              ) {
                sources.splice(0, sources.length, source);
                passages = evidence.excerpts;
                followUpContext = JSON.stringify({
                  reference: 'S1',
                  source: [source.pageTitle, source.heading]
                    .filter(Boolean)
                    .join(' — '),
                  evidence: passages.join('\n\n'),
                });
                followUpRouting.result = 'course_context';
                reviewed = undefined;
              }
            } catch {
              input.signal?.throwIfAborted();
              followUpRouting.reason = 'course_lookup_unavailable';
            }
          }
        }
        if (followUpRouting.result === 'clarify') {
          const ambiguous =
            scopedFollowUp.ambiguous ||
            reviewed?.trace.outcome === 'ambiguous_definition_follow_up';
          followUpRouting.result = ambiguous ? 'clarify' : 'unavailable';
          teaching = reviewed?.trace;
          if (teaching && ambiguous)
            teaching.definitionRouting = {
              intent: 'clarify',
              conceptOrigin: 'previous_question',
              mainCardIds: [],
              courseLookup: 'not_needed',
            };
          answer =
            language === 'zh-CN'
              ? ambiguous
                ? '你想进一步了解哪个概念，或哪一句话？'
                : '我在当前课程材料中没有找到能回答这个追问的依据。'
              : ambiguous
                ? 'Which question or statement would you like to follow up on?'
                : 'I could not find evidence for that follow-up in the current course materials.';
          evidenceLog = {
            route: 'direct_clarification',
            context: sources.length ? 'retrieval_empty' : contextStrategy,
            sources: [],
          };
          providerName = 'local';
          model = 'lecture-follow-up';
          promptHash = createHash('sha256')
            .update(JSON.stringify([release.id, question, answer]))
            .digest('hex');
          yield answer;
          input.signal?.throwIfAborted();
          finished = true;
          return;
        }
      }
      let definitionFilledQaGap = false;
      if (
        !resolvedQuestion &&
        !ordered &&
        !scopedFollowUp &&
        !definitionFirst &&
        qaQuestion.length > 0 &&
        qaQuestion.length <= 8000 &&
        (directCandidate ||
          (rollout !== 'off' &&
            (eligible.length || eligibleTeaching.length) &&
            this.knowledge.retrieveProfessorQa))
      ) {
        const started = Date.now();
        let candidates = directCandidate ? [directCandidate] : [];
        qaSearch = {
          rollout,
          source: directCandidate ? 'exact' : 'retrieval',
          status: directCandidate ? 'direct_match' : 'unavailable',
          candidates: candidates.map((c) => c.cardId),
        };
        try {
          const followUp = !!continuation;
          let recallFallback:
            | Awaited<ReturnType<typeof recallQaInEnglish>>['fallback']
            | undefined;
          if (!directCandidate && this.knowledge.retrieveProfessorQa) {
            const query =
              followUp && previousQuestion && question.length <= 7300
                ? 'Previous: ' +
                  previousQuestion.slice(-600) +
                  '\nCurrent: ' +
                  qaQuestion
                : qaQuestion;
            const { result, fallback } = await recallQaInEnglish(
              query,
              eligible.map((c) => c.cardId),
              eligibleTeaching,
            );
            recallFallback = fallback;
            input.signal?.throwIfAborted();
            if (rollout === 'on') {
              rankedCards = (result.teachingCardIds ?? [])
                .filter((id) => eligibleTeaching.includes(id))
                .slice(0, 5);
              rankedParts = new Map(
                (result.teachingParts ?? [])
                  .filter(
                    ({ cardId, part }) =>
                      rankedCards.includes(cardId) &&
                      Number.isSafeInteger(part) &&
                      part > 0,
                  )
                  .map(({ cardId, part }) => [cardId, part]),
              );
              if (rankedCards.length)
                reviewed = prepareReviewedLecture(
                  release,
                  question,
                  previousQuestion,
                  undefined,
                  priorObjects,
                  input.locale,
                  { rankedCards, rankedParts },
                );
            }
            candidates = [...new Set(result.cardIds)]
              .slice(0, 5)
              .flatMap((id) => eligible.filter((c) => c.cardId === id));
            qaSearch = {
              rollout,
              source: 'retrieval',
              status: result.status,
              candidates: candidates.map((c) => c.cardId),
              generation: result.generation,
              retrievalMs: Date.now() - started,
            };
            qaSearch.teachingCandidates = (result.teachingCardIds ?? []).filter(
              (id) => eligibleTeaching.includes(id),
            );
          }
          if (candidates.length) {
            const decisionStart = Date.now();
            const runtime = await this.configs.resolveRuntime(
              courseId,
              release.id,
              input.mode,
            );
            const verify = (selected: ProfessorAnswer[]) =>
              runtime.apiKey
                ? assessEvidence(
                    this.registry.get(runtime.provider),
                    {
                      apiKey: runtime.apiKey,
                      baseUrl: runtime.baseUrl,
                      model: input.testRoute?.model ?? runtime.model,
                    },
                    qaQuestion,
                    selected,
                    qaLanguage ||
                      lectureLanguage(question, previousQuestion, input.locale),
                    input.signal,
                    followUp ? previousQuestion?.slice(-600) : undefined,
                    (reason, missing) => {
                      if (qaSearch) qaSearch.reason = reason;
                      if (missing && (directCandidate || rollout === 'on'))
                        topicsToCheck = missing;
                    },
                  )
                : undefined;
            let evidence = await verify(candidates);
            if (
              rollout === 'on' &&
              runtime.apiKey &&
              evidence?.coverage !== 'full'
            ) {
              const native = await recallFallback?.();
              const seen = new Set(candidates.map(({ cardId }) => cardId));
              const extra = eligible.filter(
                ({ cardId }) =>
                  native?.cardIds.includes(cardId) && !seen.has(cardId),
              );
              if (extra.length) {
                const localized = await verify(extra);
                if (localized?.coverage === 'full' || !evidence)
                  evidence = localized;
                candidates = [...candidates, ...extra];
                qaSearch.candidates = candidates.map(({ cardId }) => cardId);
              }
            }
            qaSearch.decisionMs = Date.now() - decisionStart;
            if (!runtime.apiKey)
              qaSearch.reason = 'decision_runtime_unavailable';
            if (evidence && (directCandidate || rollout === 'on')) {
              const selected = prepareReviewedLecture(
                release,
                question,
                previousQuestion,
                undefined,
                priorObjects,
                input.locale,
                { professorEvidence: evidence },
              );
              if (
                selected.kind === 'reviewed' &&
                selected.trace.selectedCardIds.includes(evidence.cardId)
              ) {
                topicsToCheck = [
                  ...scriptRequests,
                  ...evidence.missingRequirements,
                ];
                const definitionReview = scopedQa
                  ? preferredDefinition
                  : evidence.coverage === 'partial'
                    ? reviewDefinition()
                    : undefined;
                const notes = definitionReview?.definition;
                if (definitionReview && notes) {
                  const remaining = topicsToCheck.filter(
                    (part) =>
                      !notes.names.some((name) =>
                        asksForDefinition(part, name),
                      ),
                  );
                  if (scopedQa || remaining.length < topicsToCheck.length) {
                    definitionFilledQaGap = true;
                    topicsToCheck = remaining;
                    reviewed = {
                      ...selected,
                      definition: { ...notes, gaps: remaining },
                      knowledge: [
                        definitionReview.knowledge,
                        selected.knowledge,
                      ].join('\n\n'),
                      outputContract:
                        'Use the approved professor answer for its covered question and the definition for the corresponding definition request. Search evidence supplied in this context may support remaining requests. Report unsupported parts. Attribute lecture quotations only to supplied lecture passages.',
                      references: [
                        ...new Map(
                          [
                            ...selected.references,
                            ...definitionReview.references,
                          ].map((ref) => [ref.id, ref]),
                        ).values(),
                      ],
                      trace: {
                        ...selected.trace,
                        selectedCardIds: [
                          ...new Set([
                            ...selected.trace.selectedCardIds,
                            ...definitionReview.trace.selectedCardIds,
                          ]),
                        ],
                        sourceIds: [
                          ...new Set([
                            ...selected.trace.sourceIds,
                            ...definitionReview.trace.sourceIds,
                          ]),
                        ],
                      },
                    };
                  }
                }
                if (!definitionFilledQaGap) reviewed = selected;
                qaSearch.accepted = evidence.cardId;
              } else qaSearch.reason = 'selection_unavailable';
            }
          }
        } catch {
          input.signal?.throwIfAborted();
          qaSearch.status = 'unavailable';
          qaSearch.reason ??= candidates.length
            ? 'decision_unavailable'
            : 'retrieval_unavailable';
        }
        if (
          candidates.length &&
          !qaSearch.accepted &&
          (directCandidate || rollout === 'on')
        ) {
          const definitionReview = reviewDefinition();
          if (definitionReview) reviewed = definitionReview;
        }
        if (
          candidates.length &&
          !qaSearch.accepted &&
          (directCandidate || rollout === 'on') &&
          reviewed &&
          reviewed.kind !== 'wiki' &&
          !('definition' in reviewed && reviewed.definition) &&
          !(
            reviewed.kind === 'clarify' &&
            reviewed.trace.outcome === 'no_applicable_evidence' &&
            comparison.length > 1
          )
        ) {
          teaching = {
            ...reviewed.trace,
            selectedCardIds: [],
            sourceIds: [],
            outcome: 'qa_course_fallback',
          };
          reviewed = undefined;
        }
      }
      const wiki = reviewed?.kind === 'wiki' ? reviewed : undefined;
      const wikiReferences =
        wiki?.wikiReferences ??
        (ordered ? orderedEntries?.wikiReferences() : undefined);
      if (reviewed?.kind === 'wiki') reviewed = undefined;
      if (
        !ordered &&
        reviewed &&
        'topicHints' in reviewed &&
        reviewed.topicHints.length &&
        question.length >= 12 &&
        ['ambiguous_match', 'no_applicable_evidence'].includes(
          reviewed.trace.outcome,
        )
      ) {
        const fallback = await this.configs
          .resolveRuntime(courseId, releaseId, input.mode)
          .catch(() => undefined);
        if (fallback?.apiKey) {
          progress('lecture_classification_start');
          const topic = await classifyLectureTopic(
            this.registry.get(fallback.provider),
            {
              apiKey: fallback.apiKey,
              baseUrl: fallback.baseUrl,
              model: input.testRoute?.model ?? fallback.model,
            },
            question,
            reviewed.topicHints,
            input.signal,
          );
          if (topic)
            reviewed = prepareReviewedLecture(
              release,
              question,
              previousQuestion,
              topic,
              priorObjects,
              input.locale,
              { rankedCards, rankedParts },
            );
        }
      }
      if (!ordered) teaching = reviewed?.trace ?? wiki?.trace ?? teaching;
      let fallbackContext: string | undefined;
      // 已知问题对象可以继续查正文，教学卡缺失本身不需要学生补充信息。
      if (
        reviewed?.kind === 'clarify' &&
        reviewed.trace.outcome === 'no_applicable_evidence' &&
        comparison.length > 1
      ) {
        const context = await buildContext(
          [...topicsToCheck, question].join(' '),
        ).catch(() => null);
        input.signal?.throwIfAborted();
        if (context?.trim()) {
          fallbackContext = context;
          reviewed = undefined;
          if (teaching) teaching.outcome = 'course_comparison_fallback';
        }
      } else if (
        reviewed?.kind === 'clarify' &&
        reviewed.trace.outcome === 'no_applicable_evidence' &&
        !reviewed.trace.exhibitCandidateIds.length &&
        hasExplicitFormula(question)
      ) {
        reviewed = undefined;
      } else if (
        reviewed?.kind === 'clarify' &&
        reviewed.searchCourse &&
        reviewed.trace.outcome === 'no_applicable_evidence' &&
        !reviewed.trace.exhibitCandidateIds.length
      ) {
        const context = await buildContext(question).catch(() => null);
        input.signal?.throwIfAborted();
        if (context?.trim()) {
          fallbackContext = context;
          reviewed = undefined;
          if (teaching) teaching.outcome = 'definition_course_fallback';
        }
      }
      if (teaching && qaSearch) teaching.qaSearch = qaSearch;
      if (
        teaching?.outcome === 'ambiguous_definition_follow_up' ||
        teaching?.outcome === 'ambiguous_definition_request'
      ) {
        teaching.definitionRouting = {
          intent: 'clarify',
          conceptOrigin:
            teaching.outcome === 'ambiguous_definition_request'
              ? 'current_question'
              : 'previous_question',
          mainCardIds: [],
          courseLookup: 'not_needed',
        };
      }
      if (wiki?.focus && teaching) {
        teaching.selectedCardIds.push(wiki.focus.cardId);
        teaching.outcome = wiki.followUp
          ? 'exhibit_follow_up'
          : 'exhibit_selected';
      }
      if (reviewed) {
        const accepted =
          reviewed.kind !== 'clarify' && reviewed.kind !== 'wiki';
        const validity = await validateTutorTurn({
          text: question,
          rules: [
            {
              reasonCode: 'REVIEWED_LECTURE_SCOPE',
              evaluate: () => ({
                action: accepted ? 'ACCEPT' : 'CLARIFY',
                confidence: 1,
              }),
            },
          ],
          ruleVersion: 'reviewed-lecture-v1',
          classifierVersion: 'rules-only',
          minimumConfidence: 1,
          classify: () => Promise.resolve(null),
        });
        progress(`validator_${validity.action.toLowerCase()}`);
      }
      if (reviewed?.directAnswer) {
        evidenceLog = {
          route:
            reviewed.kind === 'clarify'
              ? 'direct_clarification'
              : 'direct_answer',
          context: contextStrategy,
          sources: [],
        };
        input.signal?.throwIfAborted();
        providerName = 'local';
        model = 'approved-content';
        answer = await renderApproved(
          reviewed.directAnswer,
          'references' in reviewed ? (reviewed.references ?? []) : [],
        );
        if (!answer.trim())
          throw new ConflictException('LECTURE_APPROVED_ANSWER_EMPTY');
        progress('reviewed_direct_answer');
        promptHash = createHash('sha256')
          .update(JSON.stringify([teaching?.packageHash, question, answer]))
          .digest('hex');
        yield answer;
        input.signal?.throwIfAborted();
        finished = true;
        return;
      }
      const definition =
        reviewed && 'definition' in reviewed ? reviewed.definition : undefined;
      const onlyDefinition = definition?.uniqueDefinition;
      const courseGaps = definition
        ? [
            ...new Set([
              ...definition.gaps,
              ...topicsToCheck.filter(
                (part) =>
                  !onlyDefinition &&
                  !definition.names.some((name) =>
                    asksForDefinition(part, name),
                  ),
              ),
            ]),
          ]
        : topicsToCheck;
      const needsCourseContext =
        !reviewed ||
        (teaching?.qaCoverage === 'partial' &&
          (!definitionFilledQaGap || courseGaps.length > 0)) ||
        !!(definition && courseGaps.length);
      if (
        teaching &&
        definition &&
        (definition.requests.covered.length ||
          definition.inherited ||
          courseScriptOnly)
      ) {
        teaching.definitionRouting = {
          intent:
            definition.inherited ??
            (onlyDefinition
              ? 'definition'
              : definition.requests.covered.length
                ? 'mixed'
                : 'quotation'),
          conceptOrigin: definition.inherited
            ? 'previous_question'
            : 'current_question',
          mainCardIds: definition.cardIds,
          courseLookup: !needsCourseContext
            ? 'not_needed'
            : courseGaps.some(asksForCourseScript)
              ? 'course_script'
              : definition.inherited
                ? 'follow_up'
                : 'uncovered_request',
        };
      }
      budget?.enter('context');
      const [runConfig, context] = await Promise.all([
        resolveDialogueRun().catch((error: unknown) => {
          input.signal?.throwIfAborted();
          if (!approvedPrefix) throw error;
          return undefined;
        }),
        !needsCourseContext
          ? ''
          : (followUpContext ??
            fallbackContext ??
            buildContext(
              orderedQuery ??
                (definition
                  ? [
                      ...courseGaps,
                      ...definition.names,
                      ...(followsDefinition && continuation
                        ? [continuation.anchor]
                        : []),
                    ]
                  : [
                      ...courseGaps,
                      question,
                      ...(guidance ? [guidance.goal, guidance.question] : []),
                      ...(wiki?.focus?.names ?? []),
                    ]
                )
                  .filter(Boolean)
                  .join(' '),
              approvedPrefix && ordered && ordered.gaps.length > 1
                ? ordered.gaps
                : [],
              reviewed?.trace.sourceIds.length,
            ).catch((error: unknown) => {
              input.signal?.throwIfAborted();
              if (!definition && !definitionFilledQaGap && !approvedPrefix)
                throw error;
              contextStrategy = 'retrieval_empty';
              return null;
            })),
      ]);
      const markWikiUnavailable = (hasContext: boolean) => {
        if (teaching?.orderedLecture)
          teaching.orderedLecture.wiki = 'unavailable';
        return (
          (answerLanguage === 'zh-CN'
            ? hasContext
              ? '以下问题的课程依据已找到，但这次未能生成回答。'
              : '当前发布版本缺少能回答以下问题的课程依据。'
            : hasContext
              ? 'Course evidence was found, but an answer could not be generated for these questions.'
              : 'The current release has no available course evidence for these questions.') +
          '\n\n' +
          ordered?.gaps.map((gap) => '- ' + gap).join('\n')
        );
      };
      if (context === null) progress('retrieval_context_empty');
      if (teaching?.orderedLecture)
        teaching.orderedLecture.wiki = context?.trim() ? 'used' : 'unavailable';
      if (!runConfig || (approvedPrefix && !context?.trim())) {
        providerName = 'local';
        model = 'approved-content';
        evidenceLog = { route: 'reviewed', context: contextStrategy, sources };
        const missing = withTurnNotes(markWikiUnavailable(!!context?.trim()));
        answer += missing;
        promptHash = createHash('sha256')
          .update(JSON.stringify([teaching?.packageHash, question, answer]))
          .digest('hex');
        yield missing;
        input.signal?.throwIfAborted();
        finished = true;
        return;
      }
      const { runtime, dialoguePrompts } = runConfig;
      providerName = runtime.provider;
      model = input.testRoute?.model ?? runtime.model;
      progress('context_ready');
      const allowedWikiRefs = new Map(
        (wikiReferences ?? []).map((ref) => [ref.id, ref]),
      );
      const wikiRefsInText = new Map<string, LectureReference>();
      const wikiText = wikiReferences
        ? (context ?? '').replace(
            /!?\[[^\]\r\n]*\]\(refobj:([a-z0-9-]+)\)/g,
            (_match, id: string) => {
              const ref = allowedWikiRefs.get(id);
              if (
                !ref ||
                (wiki?.focus && (wiki.followUp || wiki.focus.ref.id !== id))
              )
                return '';
              wikiRefsInText.set(id, ref);
              return canDisplay(ref)
                ? ref.label + ' [[ref:' + id + ']]'
                : ref.label;
            },
          )
        : (context ?? '');
      const evidence = wiki
        ? exhibitEvidence(
            wiki.focus
              ? [wiki.focus]
              : wiki.exhibits
                  .filter(
                    (item) =>
                      wiki.mentionedFormulas.includes(item) ||
                      wikiRefsInText.has(item.ref.id),
                  )
                  .slice(0, 4),
          )
        : '';
      let linkedSource =
        reviewed && 'linkedSource' in reviewed
          ? reviewed.linkedSource
          : undefined;
      const linkedPassage =
        wiki?.focus && !context?.includes(`(refobj:${wiki.focus.ref.id})`)
          ? linkedExhibitPassage(
              release.pages,
              wiki.focus.ref.id,
              (title, body) => {
                linkedSource = passageSource(title, null, body);
              },
            )
          : '';
      const knowledgeText = [wikiText, evidence, linkedPassage]
        .filter(Boolean)
        .join('\n\n');
      const exhibitTurn =
        wiki ?? (reviewed?.kind === 'reviewed' ? reviewed : undefined);
      const refsForAnswer = (
        reviewed && 'references' in reviewed
          ? (reviewed.references ?? [])
          : [...wikiRefsInText.values()]
      ).filter(
        (ref) =>
          canDisplay(ref) &&
          (!exhibitTurn?.focus || ref.id === exhibitTurn.focus.ref.id),
      );
      if (
        wiki?.focus &&
        !wiki.followUp &&
        !refsForAnswer.some((ref) => ref.id === wiki.focus?.ref.id)
      )
        refsForAnswer.push(wiki.focus.ref);
      const citationNumbers =
        input.mode === 'LECTURE' ? new Set<number>() : undefined;
      const citationTitles: string[] = [];
      if (citationNumbers) {
        const reviewedText =
          reviewed?.kind === 'reviewed' ? reviewed.knowledge : '';
        for (const match of reviewedText.matchAll(/"reference":"S(\d+)"/g))
          citationNumbers.add(Number(match[1]));
        const offset = reviewed?.trace.sourceIds.length ?? 0;
        sources.forEach((source, index) => {
          const number = offset + index + 1;
          citationNumbers.add(number);
          citationTitles.push(
            '[' +
              number +
              '] ' +
              [source.pageTitle, source.heading].filter(Boolean).join(' — '),
          );
        });
      }
      const withLearnerImagePaths = (text: string) =>
        input.channel === 'learner'
          ? text.replaceAll(
              '/api/files/images/' + courseId + '/',
              '/api/user/courses/' +
                encodeURIComponent(input.courseIdHint) +
                '/images/',
            )
          : text;
      const compiled = compileMotherbaseDialogue({
        model,
        basePrompt: dialoguePrompts.basePrompt,
        socraticRules:
          input.mode === 'SOCRATIC'
            ? guidanceRules(guidance, firstAttempt) +
              ' Respond in ' +
              language.locale +
              '.'
            : undefined,
        modePrompt: [
          dialoguePrompts.modePrompt,
          approvedPrefix
            ? 'Answer only the remaining questions in the current message. Use the supplied course evidence, and identify any question it does not support.'
            : '',
          scopedFollowUp
            ? 'Answer the follow-up using its resolved question and only the verified evidence. Do not substitute a broadly related example. For a quotation, reproduce the actual approved wording verbatim and identify whether it is from the course script or a professor answer.\n' +
              scopedFollowUp.target
            : '',
          teaching?.qaId
            ? 'Answer the question directly. Keep internal evidence labels out of the response. Identify the source if the student asks for it or requests a quotation.'
            : '',
          citationNumbers
            ? citationNumbers.size
              ? 'Use only the citation numbers supplied in this turn. ' +
                citationTitles.join('\n')
              : 'This turn has no numbered sources. Do not add citation numbers or a Sources section.'
            : '',
          fallbackContext && comparison.length > 1
            ? 'Use evidence for each side of the comparison. Distinguish mathematical definitions from interpretations in a particular model. Do not infer a physical interpretation beyond what the course material supports. If evidence for one side is missing, say which side and what is missing.'
            : '',
          display === 'words'
            ? 'Use words only. Explain directly in prose without illustrations, equations or exhibit choices. Describe quantities in ordinary words. Omit coordinate tuples, variable symbols and math delimiters. Keep numbered source citations.'
            : display === 'no-image'
              ? 'Answer without images or image choices. Use equations if requested.'
              : display === 'image'
                ? 'Use only the selected exhibit and its supplied evidence. If unavailable say you could not locate it for this answer.'
                : '',
        ]
          .filter(Boolean)
          .join('\n\n'),
        coursewareContext: input.coursewareContext,
        knowledgeMarkdown: withLearnerImagePaths(knowledgeText),
        mode: input.mode,
        exhibits: exhibitTurn
          ? {
              allowedIds: refsForAnswer.map((ref) => ref.id),
              followUp: exhibitTurn.followUp,
            }
          : undefined,
        locale: input.locale,
        message: orderedQuery ?? (includeSource ? question : input.message),
        history: history.map(({ role, content }) => ({
          role,
          content: content.slice(0, 8000),
        })),
        ...(reviewed?.kind === 'reviewed'
          ? {
              reviewedLecture: {
                planner: JSON.stringify(reviewed.planner),
                course: JSON.stringify({
                  courseId,
                  releaseId,
                  topic: reviewed.trace.topic,
                }),
                knowledge: [
                  reviewed.knowledge,
                  needsCourseContext ? knowledgeText : '',
                ]
                  .filter(Boolean)
                  .join('\n\n'),
                outputContract: reviewed.outputContract,
              },
            }
          : {}),
      });
      const messages = compiled.messages;
      evidenceLog = {
        route: reviewed?.kind === 'reviewed' ? 'reviewed' : 'course_context',
        context: contextStrategy,
        sources,
        ...(resolvedQuestion ? { questionMatch: resolvedQuestion.kind } : {}),
        linkedSource,
      };
      if (teaching && compiled.field4Hash)
        teaching.field4Hash = compiled.field4Hash;
      promptHash = createHash('sha256')
        .update(JSON.stringify(messages))
        .digest('hex');
      const provider = this.registry.get(runtime.provider);
      const maxOutputTokens = compiled.maxOutputTokens;
      const attemptStartedAt = Date.now();
      const approvedImageUrls =
        display === 'auto' && !wiki?.focus && !refsForAnswer.length
          ? new Set(
              [
                ...withLearnerImagePaths(wikiText).matchAll(
                  /!\[[^\]\r\n]*\]\((\/api\/[^)\s]+)\)/g,
                ),
              ].map((match) => match[1]),
            )
          : undefined;
      const renderer =
        input.mode === 'LECTURE'
          ? createLectureReferenceStream(
              refsForAnswer,
              courseId,
              externalCourseId,
              !wiki && !ordered && !teaching?.qaId,
              releaseId,
              citationNumbers,
              approvedImageUrls,
            )
          : undefined;
      progress('provider_start', 1);
      budget?.signal.throwIfAborted();
      budget?.enter('generation');
      const prefixLength = answer.length;
      try {
        const gen = provider.stream({
          model,
          messages,
          apiKey: runtime.apiKey,
          baseUrl: runtime.baseUrl,
          temperature: compiled.temperature,
          maxOutputTokens,
          reasoningEffort: compiled.reasoningEffort,
          reasoningEnabled: compiled.reasoningEnabled,
          signal: input.signal,
          connectionTimeoutMs: 30_000,
          firstTokenTimeoutMs: budget ? 40_000 : 20_000,
          idleTimeoutMs: budget ? 20_000 : 15_000,
          onEvent: (event) => {
            if (event.type === 'finish') finishReason = event.reason;
            else usage = event.usage;
          },
        });
        let stream: AsyncIterable<string> = gen;
        const images = this.images;
        if (
          renderer &&
          display === 'auto' &&
          !exhibitTurn?.focus &&
          !exhibitTurn?.followUp &&
          images?.hasImage &&
          refsForAnswer.some((ref) => ref.kind === 'image')
        ) {
          const trace: ImageRecoveryTrace = {
            allowedIds: [],
            recoveredIds: [],
            missingIds: [],
            failedIds: [],
          };
          if (teaching) teaching.imageRecovery = trace;
          const hasImage = images.hasImage.bind(images);
          stream = recoverLectureImages(
            gen,
            refsForAnswer,
            (asset) => hasImage(courseId, asset),
            trace,
            input.signal,
          );
        }
        let draft = '';
        for await (const chunk of stream) {
          input.signal?.throwIfAborted();
          if (chunk) budget?.firstContent();
          if (input.mode === 'SOCRATIC') {
            draft += chunk;
            continue;
          }
          const delta = renderer ? renderer.write(chunk) : chunk;
          if (!delta) continue;
          if (answer.length === prefixLength) progress('first_delta', 1);
          answer += delta;
          yield delta;
        }
        if (finishReason === 'length') {
          throw new ConflictException('AI 回答达到输出上限，内容未完成');
        }
        if (input.mode === 'SOCRATIC' && draft.trim()) {
          const turn = guidedReply({
            raw: draft,
            state: guidance,
            message: question,
            knowledge: knowledgeText,
            zh: answerLanguage === 'zh-CN',
            history,
          });
          socratic = turn.log;
          const visible = await delivery!.message(turn.text);
          socraticState = remember(visible ? turn.state : priorTurn);
          answer = delivery!.render(visible ?? delivery!.notice);
          if (visible && turn.opening)
            answer = withSocraticOpening(
              answer,
              answerLanguage === 'zh-CN',
              turn.opening,
            );
          progress('first_delta', 1);
          yield answer;
          input.signal?.throwIfAborted();
        }
        if (
          !answer.slice(prefixLength).trim() &&
          !renderer?.requestedObjects.size &&
          !renderer?.objectIds.size
        ) {
          throw new ConflictException(
            'AI 服务返回空回答，请重试或检查模型配置',
          );
        }
        const matched =
          exhibitTurn && !exhibitTurn.followUp
            ? exhibitTurn.focus
              ? [exhibitTurn.focus]
              : display === 'image'
                ? exhibitsForAnswer(
                    exhibitTurn.exhibits.filter((item) =>
                      refsForAnswer.some((ref) => ref.id === item.ref.id),
                    ),
                    answer,
                    passages,
                  )
                : []
            : [];
        let tail =
          renderer?.finish(
            matched.length === 1 ? [matched[0].ref] : [],
            answer,
          ) ?? '';
        if (exhibitTurn?.followUp && exhibitTurn.focus)
          tail += `\n\n[exhibit:${release.id}:${exhibitTurn.focus.ref.id}]: #focus`;
        if (tail) {
          answer += tail;
          yield tail;
          input.signal?.throwIfAborted();
        }
        if (renderer) teaching?.objectIds.push(...renderer.objectIds);
        if (usesLectureKnowledge) {
          const cited = new Set(
            [
              ...answer
                .slice(prefixLength)
                .matchAll(/\[(S?\d+)(?:\s*[,，]\s*S?\d+)*\]/gi),
            ]
              .flatMap(([match]) => match.match(/\d+/g) ?? [])
              .map(Number),
          );
          const offset = reviewed?.trace.sourceIds.length ?? 0;
          sources.forEach((source, index) => {
            if (
              followUpRouting?.result === 'course_context' ||
              resolvedQuestion ||
              cited.has(offset + index + 1)
            ) {
              turnEvidence.push({
                kind: 'wiki',
                title: [source.pageTitle, source.heading]
                  .filter(Boolean)
                  .join(' — '),
                contentHash: source.contentHash,
                question: orderedQuery ?? continuation?.target ?? question,
              });
            }
          });
          const note = turnNotes();
          if (note) {
            answer += '\n\n' + note;
            yield '\n\n' + note;
            input.signal?.throwIfAborted();
          }
        }
        finished = true;
      } catch (error) {
        input.signal?.throwIfAborted();
        if (
          (budget && error instanceof LlmTimeoutError) ||
          isGatewayTimeout(error)
        )
          throw error;
        if (!approvedPrefix || answer.length !== prefixLength) throw error;
        const missing = withTurnNotes(markWikiUnavailable(true));
        answer += missing;
        yield missing;
        input.signal?.throwIfAborted();
        finished = true;
      } finally {
        attempts.push({
          attempt: 1,
          finishReason,
          usage,
          answerChars: answer.length - prefixLength,
          latencyMs: Date.now() - attemptStartedAt,
          maxOutputTokens,
        });
      }
    } catch (err) {
      if (input.signal?.aborted) {
        status = 'aborted';
      } else {
        status = 'error';
        if (
          err instanceof OpenRouterTransportError ||
          err instanceof LlmTimeoutError ||
          isGatewayTimeout(err)
        ) {
          const timedOut = !(err instanceof OpenRouterTransportError);
          errorText = err.message;
          upstreamError =
            err instanceof OpenRouterHttpError
              ? { stage: 'response_headers', codes: ['HTTP_504'] }
              : { stage: err.stage, codes: err.codes };
          throw new HttpException(
            {
              code: timedOut
                ? 'AI_TUTOR_UPSTREAM_TIMEOUT'
                : 'AI_TUTOR_UPSTREAM_UNAVAILABLE',
              message: 'AI 服务暂时不可用，请稍后重试',
            },
            timedOut ? HttpStatus.GATEWAY_TIMEOUT : HttpStatus.BAD_GATEWAY,
          );
        }
        errorText =
          err instanceof OpenRouterHttpError && err.diagnostic
            ? `${err.message} (${err.diagnostic})`
            : err instanceof Error
              ? err.message
              : String(err);
      }
      throw err;
    } finally {
      // 未正常结束且未报错 → 客户端断开（生成器被提前 return）
      if (!finished && status === 'ok') status = 'aborted';
      if (
        finished &&
        status === 'ok' &&
        !budget?.signal.aborted &&
        input.onComplete
      ) {
        const lectureTrace = releaseId
          ? writeLectureTrace(turnEvidence, {
              courseId,
              releaseId,
              question: input.message,
            })
          : undefined;
        input.onComplete({
          requestId,
          releaseId,
          model,
          promptHash,
          ...(lectureTrace ? { lectureTrace } : {}),
          ...(socraticState && socraticScope
            ? {
                socraticTrace: writeSocraticTrace(socraticState, {
                  ...socraticScope,
                  question: input.message,
                  answer,
                }),
              }
            : {}),
        });
      }
      record();
    }
  }
}
