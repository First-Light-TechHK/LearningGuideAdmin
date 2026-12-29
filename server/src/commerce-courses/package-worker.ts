import { randomUUID } from 'node:crypto';
import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { acceptingWork } from '../common/runtime-lifecycle';
import { PrismaService } from '../prisma/prisma.service';
import { CourseStorageService } from './storage.service';
import { COMMERCE_CONFIG, type CommerceCourseConfig } from './commerce.config';
import { buildCoursePackageFromSnapshot } from './exporter';
import { PublishingService } from './publishing.service';
import { PackageJobsService } from './package-jobs.service';

type ExportClaim = {
  id: string;
  courseId: string | null;
  sourceVersionId: string | null;
  actorEmployeeId: string | null;
  attempts: number;
  lockedBy: string;
  storageKey: string | null;
};

/**
 * 导出作业 worker（DB 队列 + FOR UPDATE SKIP LOCKED，见设计文档 §20）。
 * 每实例启动一个轮询循环，多实例安全。导入在 P1a 走同步校验+确认，导出走此 worker。
 */
@Injectable()
export class PackageWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PackageWorker.name);
  private timer: NodeJS.Timeout | null = null;
  private running?: Promise<void>;
  private stopped = false;
  private nextReconcileAt = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: CourseStorageService,
    private readonly publishing: PublishingService,
    @Inject(COMMERCE_CONFIG) private readonly config: CommerceCourseConfig,
    private readonly jobs: PackageJobsService,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => {
      void this.tick();
    }, this.config.jobPollMs);
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    await this.running;
  }

  private tick(): Promise<void> {
    if (this.stopped || !acceptingWork()) return Promise.resolve();
    return (this.running ??= this.runTick().finally(() => {
      this.running = undefined;
    }));
  }

  private async runTick(): Promise<void> {
    try {
      const now = Date.now();
      if (now >= this.nextReconcileAt) {
        this.nextReconcileAt = now + Math.max(1000, this.config.jobHeartbeatMs);
        await this.jobs.reconcilePackageJobs().catch(() => {
          this.logger.warn('Course package recovery scan failed');
        });
      }
      for (let i = 0; i < this.config.jobConcurrency; i++) {
        if (this.stopped || !acceptingWork()) break;
        const imported = await this.jobs.runQueuedImport().catch(() => {
          this.logger.warn('Course package validation will be retried');
          return false;
        });
        if (this.stopped || !acceptingWork()) break;
        const claimed = await this.claimExport();
        if (claimed) await this.runExport(claimed);
        if (!imported && !claimed) break;
      }
    } catch {
      this.logger.warn(
        'Export worker tick failed; check job and storage receipts.',
      );
    }
  }

  private async claimExport() {
    // A claim leases an attempt, not a process. A delayed heartbeat, success
    // or failure from an earlier attempt must not win after a reclaim.
    const owner = randomUUID();
    const rows = await this.prisma.$queryRaw<ExportClaim[]>`
      UPDATE "CoursePackageJob"
      SET "lockedBy" = ${owner}, "lockedAt" = statement_timestamp() AT TIME ZONE 'UTC',
          "heartbeatAt" = statement_timestamp() AT TIME ZONE 'UTC',
          "updatedAt" = statement_timestamp() AT TIME ZONE 'UTC',
          "attempts" = "attempts" + 1
      WHERE "id" = (
        SELECT "id" FROM "CoursePackageJob"
        WHERE "kind" = 'EXPORT' AND "status" = 'EXPORTING' AND NOT "cancelRequested"
          AND ("lockedBy" IS NULL OR "heartbeatAt" IS NULL OR
            "heartbeatAt" < (statement_timestamp() AT TIME ZONE 'UTC') -
              ${this.config.jobStaleMs}::double precision * interval '1 millisecond')
          AND ("nextAttemptAt" IS NULL OR "nextAttemptAt" <= statement_timestamp() AT TIME ZONE 'UTC')
        ORDER BY "createdAt", "id"
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      RETURNING "id", "courseId", "sourceVersionId", "actorEmployeeId", "attempts", "lockedBy", "storageKey";
    `;
    return rows[0] ?? null;
  }

  private keepAlive(job: ExportClaim) {
    let busy = false;
    const timer = setInterval(
      () => {
        if (busy) return;
        busy = true;
        void this.prisma.$executeRaw`
        UPDATE "CoursePackageJob" SET "heartbeatAt" = statement_timestamp() AT TIME ZONE 'UTC'
        WHERE id=${job.id} AND "kind"='EXPORT' AND "status"='EXPORTING'
          AND "attempts"=${job.attempts} AND "lockedBy"=${job.lockedBy} AND NOT "cancelRequested"
      `
          .then((count) => {
            if (count === 0) clearInterval(timer);
          })
          .catch(() =>
            this.logger.warn(`Export ${job.id} lease refresh failed`),
          )
          .finally(() => {
            busy = false;
          });
      },
      Math.max(1, Math.floor(this.config.jobStaleMs / 3)),
    );
    timer.unref?.();
    return timer;
  }

  private async runExport(job: ExportClaim): Promise<void> {
    const { id, attempts, lockedBy, courseId, sourceVersionId } = job;
    const where = {
      id,
      attempts,
      lockedBy,
      courseId,
      sourceVersionId,
      status: 'EXPORTING',
      kind: 'EXPORT',
      cancelRequested: false,
    } as const;
    const release = { lockedBy: null, lockedAt: null, heartbeatAt: null };
    let staged: string | undefined;
    let timer: NodeJS.Timeout | undefined;
    try {
      if (!courseId || !sourceVersionId)
        throw new Error(
          'Export failed: a published course version is required.',
        );
      const active = await this.prisma.coursePackageJob.updateMany({
        where,
        data: { progress: 30, stage: 'PACKING' },
      });
      if (!active.count) return;
      timer = this.keepAlive(job);
      if (job.storageKey) {
        try {
          await this.storage.removeStaging(job.storageKey);
        } catch {
          // Keep the inherited key discoverable. A later lease can retry cleanup.
          this.logger.warn(`Export ${id} could not clean up its abandoned package`);
          return;
        }
      }
      const built = await buildCoursePackageFromSnapshot(
        this.prisma,
        this.storage,
        courseId,
        {
          versionId: sourceVersionId,
          environment: this.config.environmentLabel,
        },
      );
      // Never overwrite another attempt's bytes, even if the upload commits
      // late. Record ownership before starting a possibly ambiguous upload.
      const storageKey = this.storage.stagingKey(
        id,
        `export-${attempts}-${randomUUID()}.zip`,
      );
      const reserved = await this.prisma.coursePackageJob.updateMany({
        where,
        data: { storageKey },
      });
      if (!reserved.count) return;
      staged = storageKey;
      await this.storage.putStaging(storageKey, built.bytes);
      const committed = await this.prisma.$transaction(async (tx) => {
        const winner = await tx.coursePackageJob.updateMany({
          where,
          data: {
            ...release,
            status: 'READY',
            progress: 100,
            stage: 'READY',
            storageKey,
            bytesTotal: built.bytes.length,
            fileLabel: built.fileName,
            error: null,
          },
        });
        if (!winner.count) return false;
        // The transition above is invisible until this same transaction
        // validates the current release and commits its marker and history.
        await this.publishing.markExported(
          tx,
          courseId,
          sourceVersionId,
          job.actorEmployeeId,
        );
        return true;
      });
      if (committed) return;
    } catch (error) {
      // COMMIT may have succeeded even if its response was lost. A guarded
      // write cannot turn READY, CANCELLED or a later attempt into FAILED.
      const message =
        error instanceof Error && error.message.startsWith('Export failed:')
          ? error.message
          : 'Export failed. Check the current published version and retry.';
      await this.prisma.coursePackageJob.updateMany({
        where,
        data: { ...release, status: 'FAILED', stage: 'FAILED', error: message },
      });
    } finally {
      if (timer) clearInterval(timer);
    }
    if (!staged) return;
    // An unhealthy database or an indeterminate receipt must never cost a
    // published package its bytes. Only clean our own unreferenced key.
    const receipt = await this.prisma.coursePackageJob.findUnique({
      where: { id },
      select: { storageKey: true, status: true },
    });
    if (!receipt) return;
    const terminalFailure = receipt.status === 'FAILED' || receipt.status === 'CANCELLED';
    if (receipt.storageKey === staged && !terminalFailure) return;
    try {
      await this.storage.removeStaging(staged);
      if (receipt.storageKey === staged) {
        await this.prisma.coursePackageJob.updateMany({
          where: { id, kind: 'EXPORT', storageKey: staged, status: receipt.status },
          data: { storageKey: null },
        });
      }
    } catch {
      this.logger.warn(`Export ${id} attempt ${attempts} needs staging cleanup`);
    }
  }

  /** 导出下载：按已提交的对象键读取，也支持历史 export.zip。 */
  async readExport(jobId: string): Promise<Buffer | null> {
    const job = await this.prisma.coursePackageJob.findUnique({
      where: { id: jobId },
    });
    if (
      !job ||
      job.kind !== 'EXPORT' ||
      job.status !== 'READY' ||
      !job.storageKey
    )
      return null;
    return this.storage.getStaging(job.storageKey);
  }
}
