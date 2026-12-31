import { Injectable, Logger } from '@nestjs/common';
import { appendFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type {
  ApprovedLocale,
  TranslationFailure,
} from '../common/approved-translation';
import type { LlmStreamFailureStage } from './providers/llm-provider.interface';
import type { AiRateLimitChannel } from './rate-limit.service';
import type { ImageRecoveryTrace } from './tutor/lecture-image-recovery';
import type { LectureDecision } from './tutor/professor-qa-coverage';
import type { LearnerTiming } from './tutor/learner-chat-budget';
import type { passageSource } from './tutor/course-context';

/** 日志目录（相对后端启动目录；已在 .gitignore 中排除） */
const LOG_DIR = resolve(process.cwd(), 'app-logs');

/** 用户提问 / 模型回答的预览长度上限（字符） */
const PREVIEW_LIMIT = 80;

/** 错误信息保留长度上限（字符） */
const ERROR_LIMIT = 300;

/** 单次对话的结束状态：正常结束 / 出错 / 客户端中断 */
export type AiChatStatus = 'ok' | 'error' | 'aborted';

/** 单次对话日志条目（§4.4.2 第 7 步，2026-10-22 用户拍板） */
export interface AiChatLogEntry {
  ts?: string;
  requestId?: string;
  courseId: string;
  releaseId: string | null;
  mode: 'LECTURE' | 'SOCRATIC';
  /** 2026-10-22：区分后台测试对话与 Portal 学员对话 */
  channel: 'admin' | 'learner';
  /** 2026-10-28：Portal 学员 userId；后台测试/直播间不传 */
  userId?: string;
  provider: string;
  model: string;
  historyCount: number;
  latencyMs: number;
  status: AiChatStatus;
  timingMs?: LearnerTiming;
  deadlineExceeded?: boolean;
  promptHash?: string;
  socratic?: import('./tutor/socratic-dialogue').SocraticLog &
    import('./tutor/ordinary-socratic').OrdinaryDiagnostic;
  socraticDecision?: import('./tutor/socratic-dialogue').PersonalDecision;
  retrieval?: {
    languages: Array<'en' | 'zh' | 'original'>;
    fallback: boolean;
    failure?: 'retrieval_evidence_lost';
    focusedLookup?: 'hit' | 'empty' | 'no_terms' | 'budget';
    factLookup?: 'requested' | 'budget' | 'failed';
    factStatus?: import('./tutor/lecture-chronology').FactStatus;
    factFallback?: boolean;
  };
  followUpRouting?: {
    kind:
      | 'example'
      | 'explain'
      | 'reason'
      | 'condition'
      | 'quotation'
      | 'source'
      | 'clarify';
    anchorHash?: string;
    anchorQaId?: string;
    result:
      | 'professor_qa'
      | 'definition'
      | 'course_context'
      | 'source'
      | 'clarify'
      | 'unavailable';
    reason?: string;
  };
  evidence?: {
    route:
      'course_context' | 'reviewed' | 'direct_clarification' | 'direct_answer';
    context:
      | 'not_requested'
      | 'disabled'
      | 'snapshot'
      | 'published_question'
      | 'retrieval'
      | 'retrieval_empty';
    sources: ReturnType<typeof passageSource>[];
    questionMatch?: 'unique' | 'scoped';
    linkedSource?: ReturnType<typeof passageSource>;
  };
  teaching?: {
    packageHash: string;
    topic: string | null;
    turnCategory: string;
    qaId?: string;
    qaCoverage?: 'full' | 'partial';
    orderedLecture?: {
      decisions?: LectureDecision[];
      removedDuringPreparation?: string[];
      supportingEvidenceIds?: string[];
      omittedEvidenceIds?: string[];
      finalCoverage?: 'full' | 'partial' | 'none';
      matches: Array<{
        cardId: string;
        source:
          'qa_question' | 'qa_similar_question' | 'qa_retrieval' | 'definition';
        coverage: 'full' | 'partial';
      }>;
      translations?: Array<{
        cardId: string;
        sourceLocale: ApprovedLocale;
        targetLocale: ApprovedLocale;
        route: 'inline' | 'notice';
        failure?: TranslationFailure;
      }>;
      gapCount: number;
      wiki?: 'used' | 'unavailable';
    };
    definitionRouting?: {
      intent:
        | 'definition'
        | 'mixed'
        | 'explain'
        | 'example'
        | 'quotation'
        | 'clarify';
      conceptOrigin: 'current_question' | 'previous_question';
      mainCardIds: string[];
      courseLookup:
        'not_needed' | 'uncovered_request' | 'follow_up' | 'course_script';
    };
    qaEvidenceRanges?: Array<{ start: number; length: number }>;
    qaSearch?: {
      rollout: 'on' | 'shadow' | 'off';
      source?: 'exact' | 'retrieval';
      status: string;
      candidates: string[];
      teachingCandidates?: string[];
      accepted?: string;
      generation?: string;
      retrievalMs?: number;
      decisionMs?: number;
      reason?: string;
    };
    selectedCardIds: string[];
    sourceIds: string[];
    excluded: Array<{ cardId: string; reason: string }>;
    objectIds: string[];
    exhibitCandidateIds?: string[];
    imageRecovery?: ImageRecoveryTrace;
    outcome: string;
    field4Hash?: string;
  };
  error?: string;
  upstreamError?: { stage?: LlmStreamFailureStage; codes: string[] };
  finishReason?: string | null;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    reasoningTokens?: number;
  };
  /** Per provider call, including classification and translation before generation. */
  modelCalls?: Array<{
    purpose:
      | 'socratic_decision'
      | 'generation'
      | 'translation'
      | 'qa_matching'
      | 'lecture_classification';
    model: string;
    latencyMs: number;
    finishReason?: string | null;
    usage?: AiChatLogEntry['usage'];
  }>;
  attempts?: Array<{
    attempt: number;
    finishReason?: string | null;
    usage?: {
      inputTokens?: number;
      outputTokens?: number;
      reasoningTokens?: number;
    };
    answerChars: number;
    latencyMs: number;
    maxOutputTokens: number;
    reasoningEffort?: 'low' | 'none' | 'minimal';
  }>;
  question: string;
  answer: string;
}

/** 本地时区的 YYYY-MM-DD（日志按自然日分文件） */
function today(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 压平空白并截断，避免日志换行与超长内容 */
function preview(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/**
 * AI 对话运行日志（§4.4.2 第 7 步）：
 * 每次对话结束后旁路追加一行 JSON 到 `app-logs/ai-chat-YYYY-MM-DD.log`。
 * 只记录元数据与短预览——**绝不写 apiKey / baseUrl / 完整 Prompt**；
 * 写盘失败仅告警，不影响对话主流程。会话本身仍不落库（§4.3.2）。
 */
@Injectable()
export class AiChatLogger {
  private readonly logger = new Logger(AiChatLogger.name);

  async write(entry: AiChatLogEntry): Promise<void> {
    try {
      await mkdir(LOG_DIR, { recursive: true });
      const line = JSON.stringify({
        ts: entry.ts ?? new Date().toISOString(),
        ...(entry.requestId ? { requestId: entry.requestId } : {}),
        courseId: entry.courseId,
        releaseId: entry.releaseId,
        mode: entry.mode,
        channel: entry.channel,
        ...(entry.userId ? { userId: entry.userId } : {}),
        provider: entry.provider,
        model: entry.model,
        historyCount: entry.historyCount,
        latencyMs: entry.latencyMs,
        ...(entry.timingMs ? { timingMs: entry.timingMs } : {}),
        ...(entry.deadlineExceeded ? { deadlineExceeded: true } : {}),
        status: entry.status,
        ...(entry.promptHash ? { promptHash: entry.promptHash } : {}),
        ...(entry.socratic ? { socratic: entry.socratic } : {}),
        ...(entry.socraticDecision
          ? { socraticDecision: entry.socraticDecision }
          : {}),
        ...(entry.retrieval ? { retrieval: entry.retrieval } : {}),
        ...(entry.followUpRouting
          ? { followUpRouting: entry.followUpRouting }
          : {}),
        ...(entry.evidence ? { evidence: entry.evidence } : {}),
        ...(entry.teaching ? { teaching: entry.teaching } : {}),
        ...(entry.error ? { error: preview(entry.error, ERROR_LIMIT) } : {}),
        ...(entry.upstreamError ? { upstreamError: entry.upstreamError } : {}),
        ...(entry.finishReason === undefined
          ? {}
          : { finishReason: entry.finishReason }),
        ...(entry.usage ? { usage: entry.usage } : {}),
        ...(entry.modelCalls ? { modelCalls: entry.modelCalls } : {}),
        ...(entry.attempts ? { attempts: entry.attempts } : {}),
        questionChars: entry.question.length,
        answerChars: entry.answer.length,
        question: preview(entry.question, PREVIEW_LIMIT),
        answer: preview(entry.answer, PREVIEW_LIMIT),
      });
      await appendFile(
        join(LOG_DIR, `ai-chat-${today()}.log`),
        `${line}\n`,
        'utf8',
      );
    } catch (err) {
      this.logger.warn(`AI 对话日志写入失败：${(err as Error).message}`);
    }
  }

  async writeProgress(entry: {
    requestId: string;
    stage: string;
    elapsedMs: number;
    courseId: string;
    releaseId: string | null;
    mode: 'LECTURE' | 'SOCRATIC';
    channel: AiRateLimitChannel;
    attempt?: number;
  }): Promise<void> {
    try {
      await mkdir(LOG_DIR, { recursive: true });
      await appendFile(
        join(LOG_DIR, `ai-chat-progress-${today()}.log`),
        `${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`,
        'utf8',
      );
    } catch (err) {
      this.logger.warn(`AI 对话阶段日志写入失败：${(err as Error).message}`);
    }
  }
}
