import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import type { CoursePackageJob, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { appEnvName } from '../backoffice/lib/env';
import { tryRecordAuditEvent } from '../backoffice/repositories/auditRepository';
import { CourseStorageService } from './storage.service';
import { COMMERCE_CONFIG, type CommerceCourseConfig } from './commerce.config';
import { collectMediaRefs, PackageInspector, PackageError } from './package-inspector';
import {
  PackageImporter,
  ImportError,
  type ImportJob,
} from './package-importer';
import { courseCodeReservation, nextTemporaryCode } from './code-allocator';
import type {
  PackageManifest,
  PackageValidationReport,
} from './contracts/manifest';
import { runImportWorker } from './heavy-tasks';
import { PricingService } from './pricing.service';
import { PublishingService } from './publishing.service';

import {
  claimPackageValidation, hasUnsettledPackageStaging, reservePackageStaging,
  settlePackageStaging, type InputStage, type ValidationLease, type ValidationStage,
} from './package-validation-queue';

type UploadStage = 'UPLOADING' | 'UPLOADING_PACKAGE';

type ImportClaim = { id: string; kind: 'IMPORT'; status: 'IMPORTING'; lockedBy: string };

type ImportReport = JobReport & { pendingMediaKeys?: string[] };
const releaseImportLease = { lockedBy: null, lockedAt: null, heartbeatAt: null };
const packageLifecycleFields = {
  id: true, kind: true, status: true, stage: true, storageKey: true,
  lockedBy: true, heartbeatAt: true, nextAttemptAt: true, report: true,
} satisfies Prisma.CoursePackageJobSelect;
type PackageLifecycleJob = Prisma.CoursePackageJobGetPayload<{ select: typeof packageLifecycleFields }>;



function stagingAlreadyExists(error: unknown) {
  const fault = error as { code?: string; $metadata?: { httpStatusCode?: number } };
  return fault?.code === 'EEXIST' || fault?.$metadata?.httpStatusCode === 412;
}

function inactiveUpload() {
  return new PackageError(
    'RAW_UPLOAD_NOT_ACTIVE',
    409,
    'Upload is not in progress for this job.',
  );
}

/** Postgres INTEGER 的上限；CoursePackageJob.bytesTotal 是 Int 列。 */
const JOB_BYTE_TOTAL_MAX = 2_147_483_647;
/** 超过 Int 上限的声明体积存在 requestId（本子系统此前未使用该列），读取时还原。 */
const RAW_BYTES_TOTAL_MARKER = 'raw-bytes-total:';

/**
 * staging 存储（S3 桶 / 本地盘）不可用时给操作员看的文案。
 * 具体是桶不存在、无权限、凭证或网络问题由服务器日志里的原始错误栈定位；
 * 响应体不泄露桶名、端点或 SDK 细节。
 */
export const STORAGE_UNAVAILABLE_MESSAGE =
  '课程存储不可用，请联系运维检查课程存储桶与实例角色权限';

/** 人类可读的字节数：8 GB / 200 MB / 512 KB。 */
export function formatBytes(bytes: number): string {
  const GB = 1024 * 1024 * 1024;
  const MB = 1024 * 1024;
  const KB = 1024;
  if (bytes >= GB) return `${Number((bytes / GB).toFixed(2))} GB`;
  if (bytes >= MB) return `${Number((bytes / MB).toFixed(2))} MB`;
  if (bytes >= KB) return `${Number((bytes / KB).toFixed(2))} KB`;
  return `${bytes} B`;
}

/**
 * 把声明的总字节数写进 Int 列：≤ Int 上限直接存；更大的值把 Int 列封顶，
 * 真实值以 `raw-bytes-total:<n>` 记在 requestId（用于 4 GiB–8 GiB 的大包会话，
 * 避免 Prisma Int 溢出把用户请求变成 500）。
 */
export function encodeJobByteTotal(total: number): {
  bytesTotal: number;
  requestId: string | null;
} {
  if (total <= JOB_BYTE_TOTAL_MAX) {
    return { bytesTotal: total, requestId: null };
  }
  return {
    bytesTotal: JOB_BYTE_TOTAL_MAX,
    requestId: `${RAW_BYTES_TOTAL_MARKER}${total}`,
  };
}

function jobDeclaredBytes(job: {
  bytesTotal: number | null;
  requestId?: string | null;
}): number {
  const marker = job.requestId;
  if (typeof marker === 'string' && marker.startsWith(RAW_BYTES_TOTAL_MARKER)) {
    const parsed = Number(marker.slice(RAW_BYTES_TOTAL_MARKER.length));
    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
  }
  return job.bytesTotal ?? 0;
}

/**
 * 导出选择器（PRD §16.2，owner 2026-11-18 裁决以 PRD 为准）：
 * 产品导出路径只允许当前线上版本 —— 草稿、指定版本号/标签、versionId、sourceVersion
 * 等选择器一律 400 VALIDATION_ERROR，不提供任何非线上导出。
 */
export type ExportVersionSelector = { kind: 'live' };

const EXPORT_ONLY_LIVE_MESSAGE =
  'Only the current live version can be exported. Draft and specific-version selectors are not supported.';

/**
 * 导出请求体的类型校验：version / versionId / sourceVersion 只要出现就必须是字符串。
 * 否则（例如 version: 1）parseExportSelector 会把它当成未提供而默认导出 live —— 静默改变语义。
 */
export function assertExportSelectorBody(
  body:
    | { version?: unknown; versionId?: unknown; sourceVersion?: unknown }
    | null
    | undefined,
): void {
  for (const field of ['version', 'versionId', 'sourceVersion'] as const) {
    const value = body?.[field];
    if (value !== undefined && typeof value !== 'string') {
      throw new PackageError(
        'VALIDATION_ERROR',
        400,
        `${field} must be a string.`,
      );
    }
  }
}

export function parseExportSelector(
  body:
    | { version?: unknown; versionId?: unknown; sourceVersion?: unknown }
    | null
    | undefined,
): ExportVersionSelector {
  const asString = (value: unknown): string =>
    typeof value === 'string' ? value.trim() : '';
  // 旧字段一律拒绝（含 sourceVersion: 'live'）：产品导出不接受任何显式版本选择。
  if (asString(body?.versionId) || asString(body?.sourceVersion)) {
    throw new PackageError('VALIDATION_ERROR', 400, EXPORT_ONLY_LIVE_MESSAGE);
  }
  const raw = asString(body?.version);
  if (!raw || raw.toLowerCase() === 'live') return { kind: 'live' };
  throw new PackageError('VALIDATION_ERROR', 400, EXPORT_ONLY_LIVE_MESSAGE);
}

export interface JobReport {
  errors: PackageValidationReport['errors'];
  warnings: PackageValidationReport['warnings'];
}

export interface JobView {
  jobId: string;
  kind: string;
  status: string;
  stage: string | null;
  progress: number;
  error: string | null;
  courseId: string | null;
  sourceVersionId: string | null;
  fileLabel: string | null;
  package: {
    packageId: string;
    courseCode: string;
    slug: string;
    lessons: number;
    mediaFiles: number;
    incomplete: boolean;
  } | null;
  conflicts: unknown;
  /**
   * 等待确认阶段预先判定的 Course ID 冲突（仅「从包新建」的导入作业）：
   * 归档与发布记录独立，曾发布的课程也可能已归档。
   */
  conflict: {
    existingCourseCode: string;
    existingCourseId: string;
    live: boolean;
    archived: boolean;
  } | null;
  report: JobReport;
}

/**
 * 课程包导�?导出作业（DB 队列 + FOR UPDATE SKIP LOCKED，见设计文档 §20）�?
 * 上传 �?校验 �?AWAITING_CONFIRM �?确认导入；导�?�?READY �?下载�?
 */
@Injectable()
export class PackageJobsService {
  private readonly logger = new Logger(PackageJobsService.name);
  // 分块上传单块大小：远小于边缘（CloudFront/App Runner）的单请求限制，保证每块都快速完整传�?
  private static readonly RAW_CHUNK_BYTES = 5 * 1024 * 1024;
  // 允许分块比约定略大一点点的容差（避免末端对齐误差导致误判�?
  private static readonly RAW_CHUNK_SLACK_BYTES = 1024;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: CourseStorageService,
    private readonly inspector: PackageInspector,
    private readonly importer: PackageImporter,
    private readonly pricing: PricingService,
    private readonly publishing: PublishingService,
    @Inject(COMMERCE_CONFIG) private readonly config: CommerceCourseConfig,
  ) {}

  // ===== 原始素材分块上传的公共小工具 =====

  /** 分块�?staging 中的键（�?index 块）�?*/
  private rawChunkKey(jobId: string, index: number): string {
    return this.storage.stagingKey(jobId, `rawchunk/${index}`);
  }

  /** 按总字节数推算应有的分块数量（至少 1 块）�?*/
  private chunkCountFor(bytesTotal: number): number {
    return Math.max(
      1,
      Math.ceil(bytesTotal / PackageJobsService.RAW_CHUNK_BYTES),
    );
  }

  private async requireUploadingJob(jobId: string, stage: UploadStage) {
    const job = await this.prisma.coursePackageJob.findUnique({
      where: { id: jobId },
    });
    if (!job)
      throw new PackageError('PACKAGE_JOB_NOT_FOUND', 404, 'Job not found.');
    if (job.status !== 'VALIDATING' || job.stage !== stage)
      throw inactiveUpload();
    return job;
  }

  /** 幂等键命中则返回既有作业，否�?null�?*/
  private findJobByIdempotencyKey(idempotencyKey?: string) {
    if (!idempotencyKey) return Promise.resolve(null);
    return this.prisma.coursePackageJob.findUnique({
      where: { idempotencyKey },
    });
  }

  /** 生成未被占用的兜底课程编号：TEMP001、TEMP002…（基于现有 TEMP* 课程自增）。 */
  private async nextTempCourseCode(): Promise<string> {
    const rows = await this.prisma.courseCodeReservation.findMany({
      where: { code: { startsWith: 'TEMP' } },
      select: { code: true },
    });
    return nextTemporaryCode(rows.map(({ code }) => code));
  }

  /** 只读诊断：确认当前存储驱动（S3 或本地）。 */
  storageInfo() {
    return this.storage.describe();
  }

  /**
   * staging 存储是导入同步链路唯一的共享外部依赖。驱动/SDK 抛出的原始错误
   * 不是 HttpException，若不转换会被全局过滤器兜底成 500「服务器内部错误」。
   * 这里统一映射为 503 STORAGE_UNAVAILABLE（操作员可读），原始错误（含堆栈）
   * 只写服务器日志，供运维定位桶/角色/网络问题。
   */
  private storageUnavailable(
    error: unknown,
    operation: string,
    key: string,
  ): PackageError {
    this.logger.error(
      `Course staging storage ${operation} failed for ${key}: ${
        error instanceof Error ? error.message : String(error)
      }`,
      error instanceof Error ? error.stack : undefined,
    );
    return new PackageError(
      'STORAGE_UNAVAILABLE',
      HttpStatus.SERVICE_UNAVAILABLE,
      STORAGE_UNAVAILABLE_MESSAGE,
    );
  }

  private async writeStaging(key: string, bytes: Buffer): Promise<void> {
    try {
      await this.storage.putStaging(key, bytes, true);
    } catch (error) {
      if (!stagingAlreadyExists(error)) throw this.storageUnavailable(error, 'put', key);
      const stored = await this.storage.getStaging(key).catch((cause: unknown) => {
        throw this.storageUnavailable(cause, 'get', key);
      });
      if (!stored.equals(bytes)) throw new PackageError('PACKAGE_CONFLICT', 409, 'Staged package differs from this upload.');
    }
  }

  private async stagingExists(key: string): Promise<boolean> {
    try {
      return await this.storage.hasStaging(key);
    } catch (error) {
      throw this.storageUnavailable(error, 'probe', key);
    }
  }

  // ===== 导入 =====
  async createImportJob(
    file: { name: string; bytes: Buffer },
    actorEmployeeId: string | null,
    idempotencyKey?: string,
    targetCourseId?: string,
  ) {
    if (file.bytes.length > this.config.packageDirectUploadBytes) {
      throw new PackageError('VALIDATION_ERROR', 400,
        `Package exceeds the direct upload limit (${formatBytes(this.config.packageDirectUploadBytes)}); use the chunked upload instead.`);
    }
    return this.createDirectInput(file, actorEmployeeId, 'PACKAGE_INPUT', idempotencyKey, targetCourseId ?? null);
  }

  async createRawImportJob(
    file: { name: string; bytes: Buffer },
    actorEmployeeId: string | null,
    idempotencyKey?: string,
  ) {
    if (file.bytes.length > this.config.packageMaxBytes) {
      throw new PackageError('VALIDATION_ERROR', 400,
        `Raw materials archive exceeds the package size limit (${formatBytes(this.config.packageMaxBytes)}).`);
    }
    return this.createDirectInput(file, actorEmployeeId, 'RAW_INPUT', idempotencyKey, null);
  }

  private async createDirectInput(
    file: { name: string; bytes: Buffer },
    actorEmployeeId: string | null,
    stage: InputStage,
    idempotencyKey: string | undefined,
    courseId: string | null,
  ) {
    const previous = await this.findJobByIdempotencyKey(idempotencyKey);
    if (previous && (previous.stage !== stage || previous.status !== 'VALIDATING')) return this.getJob(previous.id);
    const packageHash = CourseStorageService.sha256(file.bytes);
    if (previous && (previous.actorEmployeeId !== actorEmployeeId || previous.courseId !== courseId ||
      previous.packageHash !== packageHash || jobDeclaredBytes(previous) !== file.bytes.length)) {
      throw new PackageError('PACKAGE_CONFLICT', 409, 'This upload key is already used for a different package.');
    }
    const raw = stage === 'RAW_INPUT';
    const jobId = previous?.id ?? randomUUID();
    const storageKey = this.storage.stagingKey(jobId, raw ? 'raw.zip' : 'package.zip');
    if (!previous) {
      // The intended bytes and destination exist before the first storage PUT.
      await this.prisma.coursePackageJob.create({ data: {
        id: jobId, kind: 'IMPORT', status: 'VALIDATING', stage, actorEmployeeId, courseId,
        idempotencyKey: idempotencyKey ?? null, sourceFileName: file.name,
        ...encodeJobByteTotal(file.bytes.length), packageHash, storageKey, progress: 0,
        nextAttemptAt: new Date(Date.now() + this.config.jobStaleMs),
      } });
    }
    await this.writePackageStaging({ id: jobId, stage }, storageKey, () => this.writeStaging(storageKey, file.bytes));
    await this.queueDirectInput(jobId, stage, file.bytes.length);
    if (raw) this.dispatchValidation(jobId);
    else await this.runQueuedImport(jobId);
    return this.getJob(jobId);
  }

  private async queueDirectInput(jobId: string, stage: InputStage, bytes: number) {
    await this.prisma.coursePackageJob.updateMany({
      where: { id: jobId, kind: 'IMPORT', status: 'VALIDATING', stage },
      data: { stage: stage === 'RAW_INPUT' ? 'RAW_QUEUED' : 'PACKAGE_QUEUED',
        nextAttemptAt: null, progress: stage === 'RAW_INPUT' ? 5 : 10,
        bytesReceived: Math.min(JOB_BYTE_TOTAL_MAX, bytes) },
    });
  }

  /** A direct PUT may have finished even if no request survived to queue it. */
  private async recoverDirectInput() {
    const now = new Date();
    const input = await this.prisma.coursePackageJob.findFirst({
      where: { kind: 'IMPORT', status: 'VALIDATING', stage: { in: ['RAW_INPUT', 'PACKAGE_INPUT'] }, nextAttemptAt: { lte: now } },
      orderBy: [{ nextAttemptAt: 'asc' }, { id: 'asc' }],
    });
    if (!input?.storageKey || !input.packageHash) return;
    const deferred = await this.prisma.coursePackageJob.updateMany({
      where: { id: input.id, status: 'VALIDATING', stage: input.stage, nextAttemptAt: input.nextAttemptAt },
      data: { nextAttemptAt: new Date(now.getTime() + Math.max(30_000, this.config.jobStaleMs)) },
    });
    if (!deferred.count) return;
    if (!await this.storage.hasStaging(input.storageKey)) return;
    const bytes = await this.storage.getStaging(input.storageKey);
    if (bytes.length !== jobDeclaredBytes(input) || CourseStorageService.sha256(bytes) !== input.packageHash) return;
    await this.queueDirectInput(input.id, input.stage as InputStage, bytes.length);
  }

  private async writePackageStaging<T>(owner: { id: string; stage: string; lockedBy?: string }, key: string, write: () => Promise<T>) {
    const receipt = await reservePackageStaging(this.prisma, owner, key);
    if (!receipt) throw inactiveUpload();
    let settled = false;
    try {
      const result = await write();
      settled = true;
      return result;
    } catch (error) {
      // Conditional creation rejected by the object store performed no write.
      settled = stagingAlreadyExists(error) || (error instanceof PackageError && error.code === 'PACKAGE_CONFLICT');
      throw error;
    } finally {
      if (settled) await settlePackageStaging(this.prisma, receipt).catch(() => {
        this.logger.warn(`Storage outcome remained registered for ${owner.id}`);
      });
    }
  }

  private async discardIfCancelled(jobId: string) {
    const row = await this.prisma.coursePackageJob.findUnique({
      where: { id: jobId },
      select: { status: true },
    });
    if (row?.status === 'CANCELLED')
      await this.storage.clearStagingPrefix(jobId);
  }

  /**
   * 分块上传会话：大素材包（�?150MB+）单�?POST 会被 CloudFront/App Runner
   * 的回源限制中途切断。这里改成前端分块、逐块上传，每块都是小请求�?
   * 这里只建作业，返�?jobId 与建议块大小�?
   */
  async createRawUploadSession(
    file: { name: string; bytesTotal: number },
    actorEmployeeId: string | null,
    idempotencyKey?: string,
  ) {
    const existing = await this.findJobByIdempotencyKey(idempotencyKey);
    if (existing)
      return {
        jobId: existing.id,
        chunkSize: PackageJobsService.RAW_CHUNK_BYTES,
      };
    if (!Number.isSafeInteger(file.bytesTotal) || file.bytesTotal <= 0) {
      throw new PackageError(
        'INVALID_INPUT',
        400,
        'bytesTotal must be a positive integer for a chunked upload.',
      );
    }
    // 创建会话时就按扩展名白名单预校验，避免 raw.exe/7z 白传完到 complete 才失败。
    if (!/\.zip$/i.test((file.name ?? '').trim())) {
      throw new PackageError(
        'PACKAGE_INVALID_ZIP',
        400,
        'Raw course materials must be uploaded as a .zip archive.',
      );
    }
    if (file.bytesTotal > this.config.packageMaxBytes) {
      throw new PackageError(
        'VALIDATION_ERROR',
        400,
        `Raw materials archive exceeds the package size limit (${formatBytes(
          this.config.packageMaxBytes,
        )}).`,
      );
    }
    const jobId = randomUUID();
    const encodedTotal = encodeJobByteTotal(file.bytesTotal);
    await this.prisma.coursePackageJob.create({
      data: {
        id: jobId,
        kind: 'IMPORT',
        status: 'VALIDATING',
        stage: 'UPLOADING',
        actorEmployeeId,
        idempotencyKey: idempotencyKey ?? null,
        sourceFileName: file.name,
        bytesTotal: encodedTotal.bytesTotal,
        requestId: encodedTotal.requestId,
        bytesReceived: 0,
        progress: 0,
      },
    });
    return { jobId, chunkSize: PackageJobsService.RAW_CHUNK_BYTES };
  }

  appendRawChunk(jobId: string, index: number, bytes: Buffer) {
    return this.appendChunk(jobId, index, bytes, 'UPLOADING');
  }

  appendPackageChunk(jobId: string, index: number, bytes: Buffer) {
    return this.appendChunk(jobId, index, bytes, 'UPLOADING_PACKAGE');
  }

  // A cancelled upload may finish a PUT after the prefix was cleared. A winner
  // still assembling chunks owns them until its own finally block runs.
  private async reconcileChunk(jobId: string, key: string, stage: UploadStage) {
    const row = await this.prisma.coursePackageJob.findUnique({
      where: { id: jobId },
      select: { status: true, stage: true, progress: true },
    });
    if (row?.status === 'VALIDATING' && row.stage === stage) return row.progress ?? 0;
    // Only a known terminal job can have this shared input removed. A lease or
    // a finished validation can still own it, and an unknown row grants no cleanup.
    if (row?.status === 'CANCELLED' || row?.status === 'FAILED') await this.storage.removeStaging(key);
    throw inactiveUpload();
  }

  // Sequential uploads normally need no additional storage requests. For a
  // resumed, uneven or capped prefix, use object lengths, never an estimate.
  private async prefixLength(jobId: string, index: number): Promise<number> {
    let length = 0;
    for (let i = 0; i < index; i++) {
      const key = this.rawChunkKey(jobId, i);
      const size = await this.storage
        .stagingSize(key)
        .catch((error: unknown) => {
          throw this.storageUnavailable(error, 'size', key);
        });
      if (size === null)
        throw new PackageError(
          'RAW_UPLOAD_INCOMPLETE',
          400,
          'Missing previous chunk.',
        );
      length += size;
    }
    return length;
  }

  // A failed follow-up read must never authorize a deletion or a second claim.
  // This handles transient outages while the process lives, not crash recovery.
  private retryObservation(jobId: string, check: () => Promise<void>) {
    const retry = (attempt: number) => {
      if (attempt === 3) {
        this.logger.error(`Upload outcome unresolved for ${jobId}`);
        return;
      }
      const timer = setTimeout(
        () => {
          void check().catch(() => retry(attempt + 1));
        },
        250 * 4 ** attempt,
      );
      timer.unref?.();
    };
    retry(0);
  }

  private async appendChunk(
    jobId: string,
    index: number,
    bytes: Buffer,
    stage: UploadStage,
  ) {
    const job = await this.requireUploadingJob(jobId, stage);
    const total = jobDeclaredBytes(job);
    const count = this.chunkCountFor(total);
    if (!Number.isInteger(index) || index < 0 || index >= count) {
      throw new PackageError('INVALID_INPUT', 400, 'Invalid chunk index.');
    }
    const width = PackageJobsService.RAW_CHUNK_BYTES;
    const offset = index * width;
    const left = count - index - 1;
    const limit = width + PackageJobsService.RAW_CHUNK_SLACK_BYTES;
    if (!bytes.length || bytes.length > limit)
      throw new PackageError('VALIDATION_ERROR', 400, 'Invalid chunk size.');
    // Older progress estimates may equal the nominal offset by coincidence.
    // Verify the actual lengths before accepting the last immutable slice.
    const capped =
      offset > JOB_BYTE_TOTAL_MAX && job.bytesReceived === JOB_BYTE_TOTAL_MAX;
    const prefix =
      left > 0 && (job.bytesReceived === offset || capped)
        ? offset
        : await this.prefixLength(jobId, index);
    const received = prefix + bytes.length;
    const remaining = total - received;
    if ((!capped || !left) && (remaining < left || remaining > left * limit))
      throw new PackageError(
        'VALIDATION_ERROR',
        400,
        'Chunk does not fit the declared upload size.',
      );
    const key = this.rawChunkKey(jobId, index);
    const progress = Math.min(85, Math.round(((index + 1) / count) * 85));
    const bytesReceived = Math.min(JOB_BYTE_TOTAL_MAX, received);
    try {
      await this.putChunk(jobId, key, stage, bytes);
      const updated = await this.prisma.coursePackageJob.updateMany({
        where: {
          id: jobId,
          status: 'VALIDATING',
          stage,
          OR: [
            { bytesReceived: null },
            { bytesReceived: { lt: bytesReceived } },
            { progress: { lt: progress } },
          ],
        },
        data: { progress, bytesReceived },
      });
      return {
        jobId,
        progress: updated.count
          ? progress
          : await this.reconcileChunk(jobId, key, stage),
      };
    } catch (error) {
      if (!(error instanceof PackageError))
        this.retryObservation(jobId, () => this.discardIfCancelled(jobId));
      throw error;
    }
  }

  private async putChunk(
    jobId: string,
    key: string,
    stage: UploadStage,
    bytes: Buffer,
  ) {
    try {
      await this.writePackageStaging({ id: jobId, stage }, key, () => this.storage.putStaging(key, bytes, true));
    } catch (error) {
      // Never assume that a failed acknowledgement means the object is absent.
      await this.reconcileChunk(jobId, key, stage);
      if (!stagingAlreadyExists(error)) throw this.storageUnavailable(error, 'put', key);
      const prior = await this.storage
        .getStaging(key)
        .catch((cause: unknown) => {
          throw this.storageUnavailable(cause, 'get', key);
        });
      if (!prior.equals(bytes))
        throw new PackageError(
          'PACKAGE_CONFLICT',
          409,
          'Chunk content differs from the accepted upload.',
        );
    }
  }

  completeRawUpload(jobId: string) {
    return this.completeUpload(jobId, 'UPLOADING');
  }

  completePackageUpload(jobId: string) {
    return this.completeUpload(jobId, 'UPLOADING_PACKAGE');
  }

  private async completeUpload(jobId: string, stage: UploadStage): Promise<JobView> {
    const next = stage === 'UPLOADING' ? 'RAW_QUEUED' : 'PACKAGE_QUEUED';
    const job = await this.prisma.coursePackageJob.findUnique({ where: { id: jobId } });
    if (!job) throw new PackageError('PACKAGE_JOB_NOT_FOUND', 404, 'Job not found.');
    if (job.kind === 'IMPORT' && job.status === 'VALIDATING' && job.stage === next) {
      this.dispatchValidation(jobId);
      return this.getJob(jobId);
    }
    if (job.status !== 'VALIDATING' || job.stage !== stage) throw inactiveUpload();
    const total = jobDeclaredBytes(job);
    if (!total) throw new PackageError('INVALID_INPUT', 400, 'Missing upload size.');
    const count = this.chunkCountFor(total);
    for (let i = 0; i < count; i++) {
      if (!(await this.stagingExists(this.rawChunkKey(jobId, i)))) {
        throw new PackageError('RAW_UPLOAD_INCOMPLETE', 400, `Missing chunk ${i + 1}/${count}.`);
      }
    }
    const queued = await this.prisma.coursePackageJob.updateMany({
      where: { id: jobId, kind: 'IMPORT', status: 'VALIDATING', stage },
      data: { ...releaseImportLease, stage: next, progress: 88, nextAttemptAt: null },
    }).catch(async (error: unknown) => {
      const current = await this.prisma.coursePackageJob.findUnique({ where: { id: jobId } }).catch(() => null);
      if (current?.status === 'VALIDATING' && current.stage === next) return { count: 1 };
      throw error;
    });
    if (!queued.count) {
      const current = await this.prisma.coursePackageJob.findUnique({ where: { id: jobId } });
      if (current?.status !== 'VALIDATING' || current.stage !== next) throw inactiveUpload();
    }
    this.dispatchValidation(jobId);
    return this.getJob(jobId);
  }

  private dispatchValidation(jobId: string) {
    void this.runQueuedImport(jobId).catch(() => this.logger.warn(`Package ${jobId} remains queued for validation`));
  }

  /**
   * 本地目录导入：服务端直接读取仓库内素材目录（�?docs/modeling-life），
   * 打包为原始素�?ZIP 后走原始素材导入流程。用于规避浏览器上传超大文件中断�?
   */
  // ===== 课程包分块上传（> 200 MB 的 .lgcourse.zip）=====
  // 与原始素材分块共用块大小与 staging 键，但 complete 后不做 Excel 转换，直接校验课程包。
  // 直传上限（PACKAGE_DIRECT_UPLOAD_BYTES，默认 200 MB）只约束单次 POST；分块通道可到 PACKAGE_MAX_BYTES。

  /** 建分块会话：只落作业与声明体积，包体随后逐块上传。 */
  async createPackageUploadSession(
    file: { name: string; bytesTotal: number },
    actorEmployeeId: string | null,
    idempotencyKey?: string,
    targetCourseId?: string,
  ) {
    const existing = await this.findJobByIdempotencyKey(idempotencyKey);
    if (existing)
      return {
        jobId: existing.id,
        chunkSize: PackageJobsService.RAW_CHUNK_BYTES,
      };
    if (!Number.isSafeInteger(file.bytesTotal) || file.bytesTotal <= 0) {
      throw new PackageError(
        'INVALID_INPUT',
        400,
        'bytesTotal must be a positive integer for a chunked upload.',
      );
    }
    const name = (file.name ?? '').trim();
    if (!/\.zip$/i.test(name)) {
      throw new PackageError(
        'PACKAGE_INVALID_ZIP',
        400,
        'Course packages must be uploaded as a .zip archive.',
      );
    }
    if (file.bytesTotal > this.config.packageMaxBytes) {
      throw new PackageError(
        'VALIDATION_ERROR',
        400,
        `Package exceeds the package size limit (${formatBytes(
          this.config.packageMaxBytes,
        )}).`,
      );
    }
    const jobId = randomUUID();
    const encodedTotal = encodeJobByteTotal(file.bytesTotal);
    await this.prisma.coursePackageJob.create({
      data: {
        id: jobId,
        kind: 'IMPORT',
        status: 'VALIDATING',
        stage: 'UPLOADING_PACKAGE',
        actorEmployeeId,
        courseId: targetCourseId ?? null,
        idempotencyKey: idempotencyKey ?? null,
        sourceFileName: name,
        bytesTotal: encodedTotal.bytesTotal,
        requestId: encodedTotal.requestId,
        bytesReceived: 0,
        progress: 0,
      },
    });
    return { jobId, chunkSize: PackageJobsService.RAW_CHUNK_BYTES };
  }

  async createLocalRawImportJob(
    options: { dir?: string; courseCode?: string; slug?: string },
    actorEmployeeId: string | null,
  ) {
    const rel = (options.dir || 'docs/modeling-life').trim();
    const repoRoot = path.resolve(process.cwd(), '..');
    const base = path.resolve(repoRoot, rel);
    if (base !== repoRoot && !base.startsWith(repoRoot + path.sep)) {
      throw new PackageError(
        'RAW_DIR_INVALID',
        400,
        'Directory is outside the repository.',
      );
    }
    // 递归收集子目录文件（flatten �?zip 根：素材/模板可能放在嵌套文件夹里�?
    const files: { name: string; full: string }[] = [];
    const walk = async (dir: string): Promise<void> => {
      let entries: string[];
      try {
        entries = await fs.readdir(dir);
      } catch {
        if (dir === base) {
          throw new PackageError(
            'RAW_DIR_NOT_FOUND',
            404,
            `Directory not found: ${rel}`,
          );
        }
        return;
      }
      for (const name of entries) {
        if (
          name.startsWith('.') ||
          name.startsWith('~$') ||
          name === '__MACOSX'
        )
          continue;
        const full = path.join(dir, name);
        const stat = await fs.stat(full);
        if (stat.isDirectory()) await walk(full);
        else if (stat.isFile()) files.push({ name, full });
      }
    };
    await walk(base);
    if (!files.length) {
      throw new PackageError(
        'RAW_DIR_EMPTY',
        400,
        `Directory has no importable files: ${rel}`,
      );
    }
    const zip = new JSZip();
    for (const file of files) {
      zip.file(file.name, await fs.readFile(file.full));
    }
    const bytes = await zip.generateAsync({ type: 'nodebuffer' });
    return this.createRawImportJob(
      { name: `${path.basename(base)}.zip`, bytes },
      actorEmployeeId,
    );
  }

  async runQueuedImport(jobId?: string) {
    if (!jobId) await this.recoverDirectInput();
    const lease = await claimPackageValidation(this.prisma, this.config.jobStaleMs, jobId);
    if (!lease) return false;
    const owned = { id: lease.id, kind: 'IMPORT', status: 'VALIDATING', stage: lease.stage, lockedBy: lease.lockedBy } as const;
    const heartbeat = this.keepImportAlive(owned);
    let tmp: string | undefined;
    try {
      tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'lg-package-'));
      const raw = lease.stage === 'RAW_QUEUED';
      const input = path.join(tmp, raw ? 'raw.zip' : 'package.zip');
      const receipt = await this.readValidationInput(lease, input);
      let packagePath = input;
      let outputName: string | undefined;
      if (raw) {
        packagePath = path.join(tmp, 'package.zip');
        const converted = await runImportWorker<{ courseCode: string }>('raw', {
          rawPath: input, outPath: packagePath, courseCode: await this.nextTempCourseCode(),
        });
        outputName = `${converted.courseCode}.lgcourse.zip`;
      }
      const outDir = path.join(tmp, 'files');
      await fs.mkdir(outDir, { recursive: true });
      const result = await runImportWorker<{ manifest: PackageManifest; report: PackageValidationReport; files: string[] }>(
        'inspect', { packagePath, outDir, config: this.config },
      );
      const failed = result.report.errors.length > 0;
      const attemptPrefix = `validation/${lease.lockedBy}`;
      const manifestKey = this.storage.stagingKey(lease.id, `${attemptPrefix}/__manifest.json`);
      if (!failed) {
        await this.writePackageStaging(lease, this.storage.stagingKey(lease.id, attemptPrefix), async () => {
          for (const name of result.files) {
            const bytes = await fs.readFile(path.join(outDir, name));
            await this.storage.putStaging(this.storage.stagingKey(lease.id, `${attemptPrefix}/${name}`), bytes);
          }
          await this.storage.putStaging(manifestKey, Buffer.from(JSON.stringify(result.manifest)));
        });
      }
      const packageReceipt = raw ? await this.hashPackageFile(packagePath) : receipt;
      await this.prisma.coursePackageJob.updateMany({
        where: owned,
        data: { ...releaseImportLease, status: failed ? 'FAILED' : 'AWAITING_CONFIRM',
          stage: 'VALIDATED', nextAttemptAt: failed ? new Date() : null, progress: 100,
          ...(outputName ? { sourceFileName: outputName } : {}), ...encodeJobByteTotal(packageReceipt.bytes),
          storageKey: failed ? lease.storageKey : manifestKey, packageHash: packageReceipt.hash,
          manifest: result.manifest as unknown as Prisma.InputJsonValue,
          report: { errors: result.report.errors, warnings: result.report.warnings } as unknown as Prisma.InputJsonValue,
          error: result.report.errors[0]?.message ?? null },
      });
    } catch (error) {
      await this.prisma.coursePackageJob.updateMany({
        where: owned,
        data: { ...releaseImportLease, status: 'FAILED', stage: 'FAILED', nextAttemptAt: new Date(), progress: 100,
          error: error instanceof Error ? error.message : 'Package validation failed' },
      });
    } finally {
      if (heartbeat) clearInterval(heartbeat);
      if (tmp) await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
    }
    return true;
  }

  private async readValidationInput(lease: ValidationLease, file: string) {
    const total = jobDeclaredBytes(lease);
    const input = lease.storageKey;
    const handle = await fs.open(file, 'w');
    const digest = createHash('sha256');
    try {
      const count = input ? 1 : this.chunkCountFor(total);
      for (let i = 0; i < count; i++) {
        const bytes = await this.storage.getStaging(input ?? this.rawChunkKey(lease.id, i));
        digest.update(bytes);
        await handle.writeFile(bytes);
      }
      if ((await handle.stat()).size !== total) throw new Error('Package size does not match the upload.');
    } finally {
      await handle.close();
    }
    const hash = digest.digest('hex');
    if (input && lease.packageHash && lease.packageHash !== hash) throw new Error('Package checksum does not match the upload.');
    return { bytes: total, hash };
  }

  private async hashPackageFile(file: string) {
    const handle = await fs.open(file, 'r');
    const digest = createHash('sha256');
    let bytes = 0;
    try {
      for await (const chunk of handle.createReadStream()) {
        digest.update(chunk);
        bytes += chunk.length;
      }
    } finally {
      await handle.close();
    }
    return { bytes, hash: digest.digest('hex') };
  }

  private extractedFileKey(job: Pick<CoursePackageJob, 'id' | 'storageKey'>, name: string) {
    const manifest = job.storageKey;
    if (manifest?.startsWith(`${job.id}/validation/`) && manifest.endsWith('/__manifest.json')) {
      return `${path.posix.dirname(manifest)}/${name}`;
    }
    return this.storage.stagingKey(job.id, name);
  }

  /** Admin-only Sandbox recovery entry point for an already validated import. */
  async recoverInvalidLiveImport(jobId: string, reason: string, actorEmployeeId: string | null) {
    if (appEnvName() !== 'SANDBOX' || !this.config.sandboxResetEnabled) {
      throw new PackageError('RECOVERY_DISABLED', 403, 'Sandbox recovery is disabled.');
    }
    if (typeof reason !== 'string' || !reason.trim()) {
      throw new PackageError('RECOVERY_REASON_REQUIRED', 400, 'A recovery reason is required.');
    }
    const active = await this.prisma.sandboxResetJob.count({ where: { status: { in: ['QUEUED', 'RUNNING'] } } });
    if (active) throw new PackageError('SANDBOX_MAINTENANCE', 409, 'A sandbox reset is active.');
    const result = await this.confirmImport(jobId, { overwriteDraft: true }, actorEmployeeId, true);
    if (!('courseId' in result)) throw new PackageError('RECOVERY_NOT_APPLICABLE', 409, 'The course could not be recovered.');
    await tryRecordAuditEvent({ eventName: 'SANDBOX_LIVE_POINTER_RECOVERED', actorEmployeeId, targetEmployeeId: null,
      action: 'SANDBOX_RECOVERY', newValue: JSON.stringify({ jobId, reason: reason.trim(), courseId: result.courseId }), result: 'SUCCESS' });
    return result;
  }

  async confirmImport(
    jobId: string,
    body: {
      onConflict?: 'ABORT' | 'CREATE_NEW_COURSE' | 'NEW_VERSION';
      reassignCodes?: boolean;
      overwriteDraft?: boolean;
    },
    actorEmployeeId: string | null,
    recoverInvalidLive = false,
  ) {
    const job = await this.readImportOutcome(jobId);
    if (!job)
      throw new PackageError('PACKAGE_JOB_NOT_FOUND', 404, 'Job not found.');

    const request = body ?? {};
    const onConflict = request.onConflict ?? 'ABORT';
    if (
      onConflict !== 'ABORT' &&
      onConflict !== 'CREATE_NEW_COURSE' &&
      onConflict !== 'NEW_VERSION'
    ) {
      throw new PackageError(
        'VALIDATION_ERROR',
        400,
        'onConflict must be ABORT, CREATE_NEW_COURSE or NEW_VERSION.',
      );
    }

    // 先条件认领（AWAITING_CONFIRM → IMPORTING），再读 staging manifest：
    // 双击或两人同时确认时只有一个请求能往下走；另一个明确得到 409 PACKAGE_CONFLICT，
    // 不会两个都因为"包已不在"而报错，更不会把同一个包导入两次。
    const owned: ImportClaim = { id: jobId, kind: 'IMPORT', status: 'IMPORTING', lockedBy: randomUUID() };
    const claimedAt = new Date();
    let claimed: number;
    try {
      ({ count: claimed } = await this.prisma.coursePackageJob.updateMany({
        where: { id: jobId, kind: owned.kind, status: 'AWAITING_CONFIRM' },
        data: {
          status: owned.status,
          lockedBy: owned.lockedBy,
          lockedAt: claimedAt,
          heartbeatAt: claimedAt,
          progress: 0,
        },
      }));
    } catch (error) {
      // The claim can commit before its reply is lost. Only the caller
      // whose attempt owns the row can apply its confirmation options.
      const current = await this.prisma.coursePackageJob.findUnique({
        where: { id: jobId },
        select: { kind: true, status: true, lockedBy: true },
      }).catch(() => null);
      if (current?.kind !== owned.kind || current.status !== owned.status || current.lockedBy !== owned.lockedBy) throw error;
      claimed = 1;
    }
    if (claimed === 0) {
      const current = await this.prisma.coursePackageJob.findUnique({
        where: { id: jobId },
        select: { status: true },
      });
      throw new PackageError(
        'PACKAGE_CONFLICT',
        409,
        `Import job is already being processed (status=${current?.status ?? job.status}).`,
      );
    }
    const heartbeat = this.keepImportAlive(owned);
    try {
      return await this.confirmClaimedImport(job, owned, { ...request, onConflict }, actorEmployeeId, recoverInvalidLive);
    } finally {
      if (heartbeat) clearInterval(heartbeat);
    }
  }

  private async confirmClaimedImport(
    job: CoursePackageJob,
    owned: ImportClaim,
    request: {
      onConflict: 'ABORT' | 'CREATE_NEW_COURSE' | 'NEW_VERSION';
      reassignCodes?: boolean;
      overwriteDraft?: boolean;
    },
    actorEmployeeId: string | null,
    recoverInvalidLive: boolean,
  ) {
    const jobId = job.id;
    const onConflict = request.onConflict;
    // 认领后在真正写库前发现"不该继续"（包丢失/冲突/已上线）时，把作业放回
    // AWAITING_CONFIRM，用户才能换冲突策略、取消或重新上传。
    let claimReleased = false;
    const releaseClaim = async (): Promise<void> => {
      if (claimReleased) return;
      claimReleased = true;
      await this.prisma.coursePackageJob
        .updateMany({
          where: owned,
          data: { ...releaseImportLease, status: 'AWAITING_CONFIRM', progress: job.progress ?? 100 },
        })
        .catch(() => undefined);
    };

    // 读取已校验的包清单（用于判定 Course ID 冲突）
    let manifest: PackageManifest;
    try {
      const manifestBytes = await this.storage.getStaging(
        this.extractedFileKey(job, '__manifest.json'),
      );
      manifest = JSON.parse(manifestBytes.toString('utf8')) as PackageManifest;
    } catch {
      await releaseClaim();
      throw new PackageError(
        'PACKAGE_MANIFEST_MISSING',
        409,
        'Package manifest is no longer available; please re-upload the package.',
      );
    }

    // 目标课程：来自「导入到已有课程」（Versions 页）时直接写入该课草稿，始终允许。
    let targetCourseId: string | null = job.courseId;
    if (recoverInvalidLive && targetCourseId) {
      await releaseClaim();
      throw new PackageError('RECOVERY_NOT_APPLICABLE', 409, 'Recovery requires an import from a validated package with matching Course ID.');
    }

    if (!targetCourseId) {
      // 从包新建：按 Course ID（Excel 中的 Course ID 字段）判断是否已存在
      const [existing, reservation] = await Promise.all([
        this.prisma.commerceCourse.findFirst({
          where: { code: manifest.course.code },
          select: { id: true, code: true, liveVersionId: true, archivedAt: true },
        }),
        courseCodeReservation(this.prisma, manifest.course.code),
      ]).catch(async (error: unknown) => {
        await releaseClaim();
        throw error;
      });
      // Never infer an overwrite target from a previous or ambiguous ID.
      if (reservation && reservation.courseId !== existing?.id) {
        await releaseClaim();
        throw new PackageError(
          'PACKAGE_CONFLICT',
          409,
          `Course ID ${manifest.course.code} is reserved. Choose an unused ID or import into the original course using its current ID.`,
        );
      }
      if (existing) {
        if (existing.archivedAt) {
          await releaseClaim();
          throw new PackageError(
            'PACKAGE_CONFLICT',
            409,
            `Course ${existing.code} was previously deleted. Course IDs cannot be reused.`,
          );
        }
        if (existing.liveVersionId && recoverInvalidLive) {
          const valid = await this.prisma.courseVersion.findFirst({ where: { id: existing.liveVersionId, courseId: existing.id }, select: { id: true } });
          if (valid) { await releaseClaim(); throw new PackageError('RECOVERY_NOT_APPLICABLE', 409, 'The current live version is valid; recovery is refused.'); }
        } else if (existing.liveVersionId) {
          // 已上线课程：拒绝，避免影响线上内容（保持作业可取消，不置为 FAILED）
          await releaseClaim();
          return {
            jobId,
            status: job.status,
            refused: 'COURSE_ALREADY_LIVE' as const,
            existingCourseCode: existing.code,
            message: `Course ${existing.code} is already live. The import is refused: only draft courses (never published) can be overwritten, so live content is never affected.`,
          };
        }
        if (recoverInvalidLive && !existing.liveVersionId) {
          await releaseClaim();
          throw new PackageError('RECOVERY_NOT_APPLICABLE', 409, 'The course has no corrupt live pointer.');
        }
        // 用户显式确认覆盖 → 替换该草稿课程的沙盒草稿内容（保留原有覆盖行为）
        if (!request.overwriteDraft) {
          await releaseClaim();
          // 文档 §15.5：ABORT 且存在冲突 → 409 PACKAGE_CONFLICT（不再用 200 + requiresOverwrite 模糊表达）
          if (onConflict === 'ABORT') {
            throw new PackageError(
              'PACKAGE_CONFLICT',
              409,
              `Course ${existing.code} already exists. The Course ID must not already exist in this Admin, or the import is refused (onConflict=ABORT).`,
            );
          }
          // CREATE_NEW_COURSE / NEW_VERSION 尚未实现：明确 4xx，绝不静默按覆盖处理
          throw new PackageError(
            'PACKAGE_CONFLICT_STRATEGY_UNSUPPORTED',
            422,
            `onConflict=${onConflict} is not implemented yet; use ABORT (409 on conflict) or overwriteDraft=true to replace the existing draft.`,
          );
        }
        // 覆盖既有草稿
        targetCourseId = existing.id;
      } else if (recoverInvalidLive) {
        await releaseClaim();
        throw new PackageError('RECOVERY_NOT_APPLICABLE', 409, 'No matching course exists for this package.');
      } else if (onConflict === 'NEW_VERSION') {
        // NEW_VERSION 只适用于"目标已存在同 code"；没有目标时明确拒绝，不静默新建
        await releaseClaim();
        throw new PackageError(
          'PACKAGE_CONFLICT_STRATEGY_UNSUPPORTED',
          422,
          'NEW_VERSION requires an existing course with this Course ID; it is not implemented yet.',
        );
      }
    }
    const currentReport = (job.report as JobReport | null) ?? { errors: [], warnings: [] };
    const pendingMediaKeys: string[] = [];
    const receipt: ImportJob = {
      draftOnly: !job.courseId && !recoverInvalidLive,
      reserveMedia: async (storageKey) => {
        pendingMediaKeys.push(storageKey);
        await this.prisma.coursePackageJob.update({
          where: owned,
          data: { report: { ...currentReport, pendingMediaKeys } as unknown as Prisma.InputJsonValue },
        });
      },
      commit: async (tx, result) => {
        const warningKeys = new Set(
          (currentReport.warnings ?? []).map(
            (warning) => `${warning.code}|${warning.path ?? ''}`,
          ),
        );
        const report: JobReport = {
          errors: currentReport.errors ?? [],
          warnings: [...(currentReport.warnings ?? [])],
        };
        for (const warning of result.warnings ?? []) {
          const key = `${warning.code}|${warning.path ?? ''}`;
          if (warningKeys.has(key)) continue;
          warningKeys.add(key);
          report.warnings.push(warning);
        }
        await tx.coursePackageJob.update({
          where: owned,
          data: {
            ...releaseImportLease,
            status: 'READY',
            progress: 100,
            courseId: result.courseId,
            stage: 'COMMITTED',
            nextAttemptAt: new Date(),
            report: report as unknown as Prisma.InputJsonValue,
          },
        });
      },
    };
    let courseId: string;
    try {
      const files = await this.loadStagingFiles(job, manifest);
      const result = targetCourseId
        ? await this.importer.importIntoExistingCourse(
            targetCourseId,
            manifest,
            files,
            actorEmployeeId,
            job.sourceFileName,
            recoverInvalidLive,
            receipt,
          )
        : await this.importer.importPackage(
            manifest,
            files,
            {
              onConflict,
              reassignCodes: request.reassignCodes ?? false,
              actorEmployeeId,
              sourceFileName: job.sourceFileName,
            },
            receipt,
          );
      courseId = result.courseId;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Import failed';
      const failed = await this.prisma.coursePackageJob.updateMany({
        where: owned,
        data: { ...releaseImportLease, status: 'FAILED', error: message, nextAttemptAt: new Date() },
      });
      // A committed receipt is authoritative even after a connection error.
      const saved = failed.count
        ? null
        : await this.prisma.coursePackageJob.findUnique({
            where: { id: jobId },
            select: { status: true, stage: true, courseId: true },
          });
      if (
        saved?.status !== 'READY' ||
        saved.stage !== 'COMMITTED' ||
        !saved.courseId
      ) {
        if (error instanceof ImportError)
          throw new PackageError(error.code, error.status, message);
        throw new PackageError('INTERNAL_ERROR', 500, message);
      }
      courseId = saved.courseId;
    }

    await this.cleanupPackageStorage({ ...job, status: 'READY', stage: 'COMMITTED' }).catch(() => {
      this.logger.warn(`Staging cleanup failed for committed import ${jobId}`);
    });
    try {
      const plans = await this.prisma.coursePlan.findMany({
        where: { courseId, active: true },
        select: { id: true },
      });
      await Promise.all(
        plans.map((plan) =>
          this.pricing.syncPlan(courseId, plan.id).catch(() => undefined),
        ),
      );
    } catch {
      this.logger.warn(
        'Post-import plan lookup failed for committed import ' + jobId,
      );
    }
    return { jobId, status: 'READY', courseId };
  }

  private keepImportAlive(owned: ImportClaim | { id: string; kind: 'IMPORT'; status: 'VALIDATING'; stage: ValidationStage; lockedBy: string }) {
    if (!this.config.jobStaleMs) return;
    let refreshing = false;
    const timer = setInterval(() => {
      if (refreshing) return;
      refreshing = true;
      void this.prisma.coursePackageJob.updateMany({
        where: owned,
        data: { heartbeatAt: new Date() },
      }).then(({ count }) => {
        if (!count) clearInterval(timer);
      }).catch(() => {
        this.logger.warn(`Import ${owned.id} lease refresh failed`);
      }).finally(() => { refreshing = false; });
    }, Math.max(1, Math.floor(this.config.jobStaleMs / 3)));
    timer.unref?.();
    return timer;
  }

  /** Recover lease-proven jobs and terminal storage even when nobody opens their status. */
  async reconcilePackageJobs() {
    const now = new Date();
    const expiredBefore = new Date(now.getTime() - this.config.jobStaleMs);
    const staged = [{ storageKey: { not: null } }, { nextAttemptAt: { not: null } }] satisfies Prisma.CoursePackageJobWhereInput[];
    const candidates = await this.prisma.coursePackageJob.findMany({
      where: {
        AND: [
          { OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
          { OR: [
            { kind: 'IMPORT', status: 'IMPORTING', lockedBy: { not: null }, heartbeatAt: { lt: expiredBefore } },
            { kind: 'IMPORT', status: 'READY', stage: 'COMMITTED', OR: staged },
            { status: { in: ['FAILED', 'CANCELLED'] }, OR: [...staged,
              { kind: 'IMPORT', report: { path: ['pendingMediaKeys'], array_contains: [] } }] },
          ] },
        ],
      },
      select: packageLifecycleFields,
      orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
      take: 4,
    });
    for (const job of candidates) {
      // A failed storage call remains due for another attempt, without keeping
      // unrelated jobs behind the same broken object on every pass.
      const retryAt = new Date(now.getTime() + Math.max(30_000, this.config.jobPollMs));
      if (job.status === 'IMPORTING') {
        if (!await this.expireImportLease(job, expiredBefore, retryAt)) continue;
        await this.cleanupPackageStorage({ ...job, status: 'FAILED', stage: 'INTERRUPTED' }).catch(() => {
          this.logger.warn(`Interrupted import ${job.id} needs storage cleanup`);
        });
        continue;
      }
      const reserved = await this.prisma.coursePackageJob.updateMany({
        where: { id: job.id, kind: job.kind, status: job.status, stage: job.stage, nextAttemptAt: job.nextAttemptAt },
        data: { nextAttemptAt: retryAt },
      });
      if (!reserved.count) continue;
      await this.cleanupPackageStorage(job).catch(() => {
        this.logger.warn(`Course package ${job.id} needs storage cleanup`);
      });
    }
  }

  private async expireImportLease(job: PackageLifecycleJob, expiredBefore: Date, retryAt: Date) {
    if (job.kind !== 'IMPORT' || job.status !== 'IMPORTING' || !job.lockedBy || !job.heartbeatAt ||
      job.heartbeatAt >= expiredBefore) return false;
    const expired = await this.prisma.coursePackageJob.updateMany({
      where: { id: job.id, kind: 'IMPORT', status: 'IMPORTING', lockedBy: job.lockedBy,
        heartbeatAt: { lt: expiredBefore } },
      data: { ...releaseImportLease, status: 'FAILED', stage: 'INTERRUPTED', nextAttemptAt: retryAt,
        error: 'Import was interrupted. Check the current draft before starting a new import.' },
    });
    return expired.count > 0;
  }

  private pendingImportMedia(job: PackageLifecycleJob) {
    const report = job.report as ImportReport | null;
    return job.kind === 'IMPORT' && (job.status === 'FAILED' || job.status === 'CANCELLED') &&
      Array.isArray(report?.pendingMediaKeys) ? report.pendingMediaKeys : [];
  }

  private async cleanupPackageStorage(job: PackageLifecycleJob) {
    if (job.status !== 'FAILED' && job.status !== 'CANCELLED' &&
      !(job.kind === 'IMPORT' && job.status === 'READY' && job.stage === 'COMMITTED')) return;
    // Once the job is terminal, no new write can register. Read before the
    // sweep: an unresolved earlier PUT might land after this deletion.
    const outstanding = job.kind === 'IMPORT' && await hasUnsettledPackageStaging(this.prisma, job.id);
    const keys = this.pendingImportMedia(job);
    if (keys.length) {
      const referenced = await this.prisma.courseMediaAsset.findMany({
        where: { storageKey: { in: keys } }, select: { storageKey: true },
      });
      const protectedKeys = new Set(referenced.map((asset) => asset.storageKey));
      for (const key of keys) if (!protectedKeys.has(key)) await this.storage.removeMedia(key);
    }
    await this.storage.clearStagingPrefix(job.id);
    const report = job.report as ImportReport | null;
    const hasMediaLedger = job.kind === 'IMPORT' && (job.status === 'FAILED' || job.status === 'CANCELLED') &&
      Array.isArray(report?.pendingMediaKeys);
    await this.prisma.coursePackageJob.updateMany({
      where: { id: job.id, kind: job.kind, status: job.status, stage: job.stage },
      data: { storageKey: null, nextAttemptAt: outstanding ? new Date(Date.now() + Math.max(30_000, this.config.jobStaleMs)) : null, ...(hasMediaLedger ? { report: {
        errors: report?.errors ?? [], warnings: report?.warnings ?? [],
      } as unknown as Prisma.InputJsonValue } : {}) },
    });
  }

  private async readImportOutcome(jobId: string) {
    const where = { id: jobId };
    let job = await this.prisma.coursePackageJob.findUnique({ where });
    if (job?.kind !== 'IMPORT') return job;
    const now = new Date();
    const expiredBefore = new Date(now.getTime() - this.config.jobStaleMs);
    if (job.status === 'IMPORTING' && job.heartbeatAt && job.heartbeatAt < expiredBefore) {
      await this.expireImportLease(job, expiredBefore, now);
      job = await this.prisma.coursePackageJob.findUnique({ where });
    }
    if (job && ((job.status === 'READY' && job.stage === 'COMMITTED') || job.status === 'FAILED' ||
      job.status === 'CANCELLED') && (job.storageKey || job.nextAttemptAt || this.pendingImportMedia(job).length)) {
      await this.cleanupPackageStorage(job).catch(() => {
        this.logger.warn(`Course package ${jobId} needs storage cleanup`);
      });
    }
    return job;
  }

  private async loadStagingFiles(
    job: Pick<CoursePackageJob, 'id' | 'storageKey'>,
    manifest: PackageManifest,
  ): Promise<Map<string, Buffer>> {
    const files = new Map<string, Buffer>();
    for (const [, path] of collectMediaRefs(manifest.course)) files.set(path, Buffer.alloc(0));
    for (const rel of [...files.keys()]) {
      try {
        const bytes = await this.storage.getStaging(this.extractedFileKey(job, rel));
        files.set(rel, bytes);
      } catch {
        // 缺失由导入阶段报 PACKAGE_MEDIA_INVALID
      }
    }
    return files;
  }

  async cancelJob(jobId: string) {
    const job = await this.prisma.coursePackageJob.findUnique({
      where: { id: jobId },
    });
    if (!job)
      throw new PackageError('PACKAGE_JOB_NOT_FOUND', 404, 'Job not found.');
    // 条件取消：与"确认导入"同时发生时，已开始导入的任务不会被标成已取消、删掉暂存文�?
    const cancelled = await this.prisma.coursePackageJob.updateMany({
      where: { id: jobId, status: { notIn: ['READY', 'IMPORTING'] } },
      data: { ...releaseImportLease, status: 'CANCELLED', cancelRequested: true, nextAttemptAt: new Date() },
    });
    if (cancelled.count === 0) {
      throw new PackageError(
        'PACKAGE_JOB_NOT_FOUND',
        409,
        'Job cannot be cancelled.',
      );
    }
    await this.cleanupPackageStorage({ ...job, status: 'CANCELLED' });
    return { jobId, status: 'CANCELLED' };
  }

  async getJob(jobId: string): Promise<JobView> {
    const job = await this.readImportOutcome(jobId);
    if (!job)
      throw new PackageError('PACKAGE_JOB_NOT_FOUND', 404, 'Job not found.');
    const manifest = job.manifest as PackageManifest | null;
    const report = job.report as JobReport | null;
    // An old importer could write the draft before saving the job result.
    // Age cannot distinguish that commit from a genuinely abandoned attempt.
    const legacyOutcomeUnknown = job.kind === 'IMPORT' && job.status === 'IMPORTING' && !job.heartbeatAt &&
      job.updatedAt?.getTime() < Date.now() - this.config.jobStaleMs;
    return {
      jobId: job.id,
      kind: job.kind,
      status: job.status,
      stage: job.stage,
      progress: job.progress ?? 0,
      error: legacyOutcomeUnknown
        ? 'The outcome of this older import is unknown. Check the course draft and import history before starting another import.'
        : job.error,
      courseId: job.courseId,
      sourceVersionId: job.sourceVersionId,
      fileLabel: job.fileLabel,
      package: manifest
        ? {
            packageId: manifest.packageId,
            courseCode: manifest.course.code,
            slug: manifest.course.slug,
            lessons: manifest.course.lessons?.length ?? 0,
            mediaFiles: this.countMedia(manifest),
            incomplete: manifest.incomplete,
          }
        : null,
      conflicts: job.conflicts,
      conflict: await this.detectCourseCodeConflict(job, manifest),
      report: { errors: report?.errors ?? [], warnings: report?.warnings ?? [] },
    };
  }

  /**
   * 仅对「从包新建」的导入作业，在 Course ID 已存在时给出预判：
   * 只有未归档且从未发布的课程可以直接覆盖草稿。
   */
  private async detectCourseCodeConflict(
    job: { courseId: string | null; kind: string },
    manifest: PackageManifest | null,
  ): Promise<{
    existingCourseCode: string;
    existingCourseId: string;
    live: boolean;
    archived: boolean;
  } | null> {
    if (!manifest || job.courseId || job.kind !== 'IMPORT') return null;
    const existing = await this.prisma.commerceCourse.findFirst({
      where: { code: manifest.course.code },
      select: { id: true, code: true, liveVersionId: true, archivedAt: true },
    });
    if (!existing) return null;
    return {
      existingCourseCode: existing.code,
      existingCourseId: existing.id,
      live: Boolean(existing.liveVersionId),
      archived: Boolean(existing.archivedAt),
    };
  }

  private countMedia(manifest: PackageManifest): number {
    // Old job reports can reference the source Admin. They remain readable even
    // though a fresh import of those non-portable references is refused.
    return new Set(collectMediaRefs(manifest.course, { reportOnly: true }).map(([, path]) => path)).size;
  }

  async listJobs(actorEmployeeId: string | null, kinds?: readonly string[]) {
    if (kinds && kinds.length === 0) return [];
    return this.prisma.coursePackageJob.findMany({
      where: {
        ...(actorEmployeeId ? { actorEmployeeId } : {}),
        ...(kinds ? { kind: { in: kinds as never[] } } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: {
        id: true,
        kind: true,
        status: true,
        progress: true,
        sourceFileName: true,
        courseId: true,
        error: true,
        createdAt: true,
      },
    });
  }

  // ===== 导出 =====
  // PRD §16.2（owner 2026-11-18 裁决以 PRD 为准）：产品导出只允许当前线上版本；
  // 草稿 / 指定版本选择器在 parseExportSelector 里直接 400，导出前仍走 assertExportable 的 3 步门禁。
  async startExport(
    courseId: string,
    actorEmployeeId: string | null,
    body?: {
      version?: unknown;
      versionId?: unknown;
      sourceVersion?: unknown;
    } | null,
  ) {
    assertExportSelectorBody(body);
    // 选择器校验：非线上选择器 → 400 VALIDATION_ERROR，且不创建作业（先于任何查询）。
    parseExportSelector(body);
    const course = await this.prisma.commerceCourse.findUnique({
      where: { id: courseId },
      select: { code: true },
    });
    if (!course) {
      throw new PackageError('COURSE_NOT_FOUND', 404, 'Course not found.');
    }
    // 线上版本必须存在且 3 步完整（未发布/不完整时给出明确 4xx）。
    const exportable = await this.publishing.assertExportable(courseId);
    const sourceVersionId = exportable.versionId;
    const label = exportable.versionLabel;
    const fileLabel = `${exportable.courseCode}_${label}.zip`;
    const jobId = randomUUID();
    await this.prisma.coursePackageJob.create({
      data: {
        id: jobId,
        kind: 'EXPORT',
        status: 'EXPORTING',
        courseId,
        actorEmployeeId,
        sourceVersionId,
        fileLabel,
        progress: 0,
      },
    });
    return {
      jobId,
      status: 'EXPORTING',
      versionId: sourceVersionId,
      versionLabel: label,
      fileName: fileLabel,
    };
  }
}
