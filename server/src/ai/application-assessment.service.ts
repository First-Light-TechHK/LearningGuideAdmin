import {
  BadGatewayException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { setTimeout as wait } from 'node:timers/promises';
import {
  findLearnerTutor,
  isApplicationAssessmentPage,
  KNOWLEDGE_CLIENT,
  type KnowledgeClient,
  type TutorCourseRef,
} from '../ks/contract/knowledge-client';
import {
  APPLICATION_FEEDBACK_SCHEMA,
  InvalidApplicationFeedbackError,
  parseApplicationFeedback,
  type ApplicationAssessmentRequest,
  type ApplicationAssessmentResult,
} from '../contracts/application-assessment';
import { AiConfigService } from './ai-config.service';
import { LlmTimeoutError } from './providers/llm-provider.interface';
import {
  OpenRouterHttpError,
  OpenRouterTransportError,
} from './providers/openrouter.provider';
import { ProviderRegistry } from './providers/provider.registry';
import { RateLimitService } from './rate-limit.service';
import { buildTutorContext, loadTutorRelease } from './tutor/course-context';
import { applicationReference } from './application-reference';
import { readPromptFile } from './prompt-files';

const prompt = readPromptFile('application-assessment.md');
const DEADLINE_MS = 60_000;

function providerFailureDetails(error: unknown) {
  if (
    error instanceof OpenRouterTransportError ||
    error instanceof LlmTimeoutError
  )
    return { upstreamStage: error.stage, upstreamCodes: error.codes };
  if (error instanceof OpenRouterHttpError)
    return {
      upstreamStatus: error.upstreamStatus,
      upstreamDiagnostic: error.diagnostic || undefined,
    };
  return {};
}

function evaluationFailureCode(
  stage: string,
  error: unknown,
  timedOut: boolean,
) {
  if (timedOut || error instanceof LlmTimeoutError)
    return 'ASSESSMENT_MODEL_TIMEOUT';
  switch (stage) {
    case 'release':
      return 'ASSESSMENT_RELEASE_UNAVAILABLE';
    case 'retrieval':
      return 'ASSESSMENT_KNOWLEDGE_UNAVAILABLE';
    case 'completion':
    case 'json':
    case 'schema':
      return 'ASSESSMENT_FEEDBACK_INVALID';
    case 'provider':
      if (error instanceof OpenRouterTransportError)
        return 'ASSESSMENT_MODEL_CONNECTION_FAILED';
      if (error instanceof OpenRouterHttpError) {
        if (error.diagnostic === 'invalid_json_response')
          return 'ASSESSMENT_FEEDBACK_INVALID';
        if (error.upstreamStatus === 429)
          return 'ASSESSMENT_MODEL_RATE_LIMITED';
      }
      return 'ASSESSMENT_MODEL_UNAVAILABLE';
    case 'runtime':
      return 'ASSESSMENT_MODEL_UNAVAILABLE';
    default:
      return undefined;
  }
}

function assessmentRequestId(requestId: string | undefined) {
  return requestId && /^[0-9a-f-]{36}$/i.test(requestId)
    ? requestId
    : undefined;
}

async function beforeTimeout<T>(
  work: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  let abort: () => void = () => undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        abort = () => reject(new Error('ASSESSMENT_TIMEOUT'));
        if (signal.aborted) abort();
        else signal.addEventListener('abort', abort, { once: true });
      }),
    ]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

@Injectable()
export class ApplicationAssessmentService {
  private readonly logger = new Logger(ApplicationAssessmentService.name);
  constructor(
    @Inject(KNOWLEDGE_CLIENT) private readonly knowledge: KnowledgeClient,
    private readonly configs: AiConfigService,
    private readonly providers: ProviderRegistry,
    private readonly limits: RateLimitService,
  ) {}

  private async availableCourse(
    externalCourseId: string,
    courseRef?: TutorCourseRef,
  ) {
    const course = await findLearnerTutor(
      this.knowledge,
      externalCourseId,
      courseRef,
    );
    if (!course) throw new NotFoundException('COURSE_NOT_FOUND');
    if (!course.aiTutorOnline) throw new ForbiddenException('AI_TUTOR_OFFLINE');
    return course;
  }

  async currentRelease(
    externalCourseId: string,
    requestId?: string,
    courseRef?: TutorCourseRef,
  ) {
    const startedAt = Date.now();
    try {
      const course = await this.availableCourse(externalCourseId, courseRef);
      if (!course.currentReleaseId)
        throw new ConflictException('NO_LIVE_RELEASE');
      this.logger.log(
        JSON.stringify({
          requestId: assessmentRequestId(requestId),
          event: 'release_resolved',
          releaseId: course.currentReleaseId,
          elapsedMs: Date.now() - startedAt,
        }),
      );
      return { releaseId: course.currentReleaseId };
    } catch (error) {
      this.logger.warn(
        JSON.stringify({
          requestId: assessmentRequestId(requestId),
          event: 'failed',
          stage: 'resolve_release',
          elapsedMs: Date.now() - startedAt,
          status: error instanceof HttpException ? error.getStatus() : 500,
        }),
      );
      throw error;
    }
  }

  async evaluate(
    input: ApplicationAssessmentRequest,
    requestId?: string,
    courseRef?: TutorCourseRef,
  ): Promise<ApplicationAssessmentResult> {
    const startedAt = Date.now();
    const signal = AbortSignal.timeout(DEADLINE_MS);
    const trace = {
      evaluationId: input.evaluationId,
      requestId: assessmentRequestId(requestId),
    };
    let stage = 'course';
    let releaseId = input.releaseId;
    let providerName: string | undefined;
    let model: string | undefined;
    let finishReason: string | null = null;
    let retrievalMs: number | undefined;
    let generationMs: number | undefined;
    let modelAttempts = 0;
    try {
      const course = await beforeTimeout(
        this.availableCourse(input.externalCourseId, courseRef),
        signal,
      );
      if (!course.currentReleaseId)
        throw new ConflictException('NO_LIVE_RELEASE');
      releaseId ??= course.currentReleaseId;
      stage = 'release';
      const release = await beforeTimeout(
        loadTutorRelease(this.knowledge, course.id, releaseId, true),
        signal,
      );
      stage = 'quota';
      await beforeTimeout(
        this.limits.assertAllowed(course.id, 'portal', input.userId),
        signal,
      );
      const { assessmentCriteria, ...referenceAnswer } = applicationReference(
        release,
        input.question,
      );
      stage = 'runtime';
      const runtime = await beforeTimeout(
        this.configs.resolveRuntime(course.id, release.id, 'ASSESSMENT'),
        signal,
      );
      providerName = runtime.provider;
      model = runtime.model;
      stage = 'retrieval';
      const retrievalStartedAt = Date.now();
      const coursePages = release.pages.filter(
        (page) => !isApplicationAssessmentPage(page.title),
      );
      const courseKnowledge = await beforeTimeout(
        coursePages.length === 0 && release.pages.length > 0
          ? Promise.resolve('')
          : buildTutorContext(
              this.knowledge,
              { ...release, pages: coursePages },
              input.question,
            ).then(({ text }) => text ?? ''),
        signal,
      ).finally(() => {
        retrievalMs = Date.now() - retrievalStartedAt;
      });
      stage = 'provider';
      const provider = this.providers.get(runtime.provider);
      const completeStructured = provider.completeStructured?.bind(provider);
      if (!completeStructured) throw new Error('STRUCTURED_OUTPUT_UNAVAILABLE');
      const options = {
        ...runtime,
        messages: [
          { role: 'system' as const, content: prompt },
          {
            role: 'user' as const,
            content: JSON.stringify({
              locale: input.locale,
              question: input.question,
              studentAnswer: input.answer,
              courseKnowledge,
              referenceAnswer: referenceAnswer.contentMarkdown,
              ...(assessmentCriteria ? { assessmentCriteria } : {}),
            }),
          },
        ],
        maxOutputTokens: 3000,
        schema: APPLICATION_FEEDBACK_SCHEMA,
        signal,
      };
      const generationStartedAt = Date.now();
      const generateFeedback = async () => {
        signal.throwIfAborted();
        stage = 'provider';
        finishReason = null;
        modelAttempts++;
        const completion = await beforeTimeout(
          completeStructured(options),
          signal,
        );
        finishReason = completion.finishReason;
        stage = 'completion';
        if (
          finishReason !== 'stop' ||
          !completion.content ||
          completion.content.length > 24000
        )
          throw new Error('INVALID_APPLICATION_COMPLETION');
        stage = 'json';
        const value: unknown = JSON.parse(completion.content);
        stage = 'schema';
        return parseApplicationFeedback(value);
      };
      let feedback;
      try {
        feedback = await generateFeedback();
      } catch (error) {
        const retryable =
          error instanceof OpenRouterTransportError ||
          error instanceof LlmTimeoutError ||
          (error instanceof OpenRouterHttpError &&
            [500, 502, 503, 504].includes(error.upstreamStatus)) ||
          (evaluationFailureCode(stage, error, false) ===
            'ASSESSMENT_FEEDBACK_INVALID' &&
            [null, 'stop', 'length'].includes(finishReason));
        if (
          !retryable ||
          signal.aborted ||
          Date.now() - startedAt > DEADLINE_MS - 5000
        )
          throw error;
        this.logger.warn(
          JSON.stringify({
            ...trace,
            releaseId,
            provider: providerName,
            model,
            event: 'retrying',
            stage,
            finishReason,
            ...providerFailureDetails(error),
            elapsedMs: Date.now() - startedAt,
          }),
        );
        await wait(250, undefined, { signal });
        feedback = await generateFeedback();
      } finally {
        generationMs = Date.now() - generationStartedAt;
      }
      const status = feedback.needsReview ? 'needs_review' : 'evaluated';
      this.logger.log(
        JSON.stringify({
          ...trace,
          releaseId,
          provider: providerName,
          model,
          event: 'evaluated',
          status,
          finishReason,
          modelAttempts,
          retrievalMs,
          generationMs,
          elapsedMs: Date.now() - startedAt,
        }),
      );
      return {
        evaluationId: input.evaluationId,
        status,
        feedback,
        yourAnswer: input.answer,
        referenceAnswer,
        releaseId: release.id,
      };
    } catch (error) {
      this.logger.warn(
        JSON.stringify({
          ...trace,
          releaseId,
          provider: providerName,
          model,
          event: 'failed',
          stage,
          reason: signal.aborted ? 'timeout' : undefined,
          status:
            error instanceof HttpException ? error.getStatus() : undefined,
          ...providerFailureDetails(error),
          field:
            error instanceof InvalidApplicationFeedbackError
              ? error.field
              : undefined,
          finishReason,
          modelAttempts,
          retrievalMs,
          generationMs,
          elapsedMs: Date.now() - startedAt,
        }),
      );
      const code = evaluationFailureCode(stage, error, signal.aborted);
      if (!code && error instanceof HttpException) throw error;
      throw new BadGatewayException({
        code: code ?? 'APPLICATION_EVALUATION_FAILED',
        message: 'APPLICATION_EVALUATION_FAILED',
      });
    }
  }
}
