import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { Prisma, type MediaUploadSession } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

import { acceptingWork } from '../common/runtime-lifecycle';
import { PrismaService } from '../prisma/prisma.service';
import { COMMERCE_CONFIG, type CommerceCourseConfig } from './commerce.config';
import { CourseAuthoringService } from './course-authoring.service';
import {
  CourseStorageService,
  type MediaUploadObject,
} from './storage.service';
import {
  MediaValidationError,
  describeMediaUpload,
  type MediaDescriptor,
} from './media-validate';

// Map a server-generated session to a namespaced UUID without exposing
// the session handle as a media ID. Only a live session can write an asset.
function uploadAssetId(sessionId: string) {
  const hash = createHash('sha256')
    .update('course-media-upload/v1:' + sessionId)
    .digest('hex');
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    '8' + hash.slice(13, 16),
    '8' + hash.slice(17, 20),
    hash.slice(20, 32),
  ].join('-');
}

type SessionPhase = 'UPLOADING' | 'PROCESSING';

export interface MediaSessionView {
  sessionId: string;
  chunkSize: number;
  bytesTotal: number;
  bytesReceived: number;
  progress: number;
  phase: SessionPhase;
  fileName: string;
  maxBytes: number;
  chunkIndices: number[];
}

function missing() {
  return new NotFoundException({
    code: 'UPLOAD_SESSION_NOT_FOUND',
    message: 'Upload session not found or expired. Upload the file again.',
  });
}

function processing() {
  return new BadRequestException({
    code: 'UPLOAD_NOT_ACTIVE',
    message: 'This upload is already being processed.',
  });
}

/**
 * The manifest lives in PostgreSQL so another replica can continue an upload.
 * Bytes stay in private staging (shared S3 or a shared filesystem). Never hold
 * a database connection across object I/O. Only one revision can enter PROCESSING.
 */
@Injectable()
export class MediaUploadService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MediaUploadService.name);
  static readonly CHUNK_BYTES = 5 * 1024 * 1024;
  private static readonly CHUNK_SLACK_BYTES = 1024;
  private static readonly SESSION_TTL_MS = 6 * 60 * 60 * 1000;
  private static readonly LEASE_MS = 15000;
  // Keep cleaning terminal uploads while a chunk or final PUT may still land.
  private static readonly STAGING_WRITE_GRACE_MS = 15 * 60 * 1000;
  private timer?: NodeJS.Timeout;
  private maintenance?: Promise<void>;
  private orphanScan?: AsyncGenerator<string[]>;
  private orphanMediaScan?: AsyncGenerator<MediaUploadObject[]>;

  constructor(
    private readonly authoring: CourseAuthoringService,
    private readonly storage: CourseStorageService,
    @Inject(COMMERCE_CONFIG) private readonly config: CommerceCourseConfig,
    private readonly prisma: PrismaService,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => {
      if (!acceptingWork() || this.maintenance) return;
      this.maintenance = this.purgeExpired()
        .catch(() => this.logger.warn('Upload cleanup will retry.'))
        .finally(() => {
          this.maintenance = undefined;
        });
    }, 60000);
    this.timer.unref();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.maintenance;
    await this.orphanScan?.return(undefined);
    await this.orphanMediaScan?.return(undefined);
  }

  private expiry() {
    return new Date(Date.now() + MediaUploadService.SESSION_TTL_MS);
  }

  // A revision guards both chunk replacement and transitions between phases.
  // In particular, cancellation cannot delete the bytes of an active assembler.
  private async change(
    row: MediaUploadSession,
    patch: {
      chunkKeys?: string[];
      phase?: 'PROCESSING' | 'CLEANING' | 'CANCELLED';
      pendingKeys?: string[];
      leaseUntil?: Date;
      stagingWrites?: { increment: number } | { decrement: number };
      stagingWriteUntil?: Date;
    },
  ) {
    const cleaning = patch.phase === 'CLEANING';
    const [next] = await this.prisma.mediaUploadSession.updateManyAndReturn({
      where: {
        id: row.id,
        courseId: row.courseId,
        owner: row.owner,
        revision: row.revision,
        phase: row.phase,
        ...(patch.phase === 'PROCESSING' &&
          row.phase === 'PROCESSING' && { leaseUntil: { lte: new Date() } }),
        ...(!cleaning && { expiresAt: { gt: new Date() } }),
        // A paused assembler cannot discard recoverable bytes after its lease.
        ...(cleaning &&
          row.phase === 'PROCESSING' &&
          row.expiresAt.getTime() > Date.now() && {
            leaseUntil: { gt: new Date() },
          }),
      },
      data: {
        ...patch,
        revision: { increment: 1 },
        expiresAt: cleaning ? new Date(Date.now() + 60000) : this.expiry(),
      },
    });
    return next ?? null;
  }

  private stagingWritesSettled(
    row: Pick<MediaUploadSession, 'stagingWrites' | 'stagingWriteUntil'>,
  ) {
    return row.stagingWrites === 0 ||
      (row.stagingWriteUntil !== null && row.stagingWriteUntil.getTime() <= Date.now());
  }

  private async cleanup(id: string, pendingKeys: string[]) {
    await this.storage.clearMediaUploadStaging(id);
    for (const key of pendingKeys) await this.storage.removeMedia(key);
  }

  // Keep a tombstone on storage failure. A later sweep can repeat deletion
  // after a process exit or an S3 partial failure without reopening the upload.
  private async discard(row: MediaUploadSession) {
    const claimed = await this.change(row, { phase: 'CLEANING' });
    if (!claimed) return false;
    const canRetire = this.stagingWritesSettled(claimed);
    try {
      await this.cleanup(claimed.id, claimed.pendingKeys);
      if (!canRetire) return true;
      await this.prisma.mediaUploadSession.deleteMany({
        where: {
          id: claimed.id,
          courseId: claimed.courseId,
          owner: claimed.owner,
          revision: claimed.revision,
          phase: 'CLEANING',
        },
      });
    } catch {
      this.logger.warn('Upload staging cleanup will retry.');
    }
    return true;
  }

  async purgeExpired() {
    const now = new Date();
    const due = await this.prisma.mediaUploadSession.findMany({
      where: {
        OR: [
          { expiresAt: { lte: now } },
          {
            phase: { in: ['DONE', 'CANCELLED'] },
            leaseUntil: { lte: now },
          },
        ],
      },
      orderBy: { expiresAt: 'asc' },
      take: 32,
    });
    for (const row of due) {
      if (row.expiresAt <= now) await this.discard(row);
      else await this.cleanTerminal(row);
    }
    try {
      await this.reapOrphanedStaging();
    } finally {
      await this.reapOrphanedMedia();
    }
  }

  private async reapOrphanedMedia() {
    let page = await this.orphanMediaScan?.next();
    if (!page || page.done) {
      this.orphanMediaScan = this.storage.mediaUploadObjectPages();
      page = await this.orphanMediaScan.next();
    }
    if (page.done || page.value.length === 0) return;
    const objects = page.value;

    // A key is listed only after the writer reserved it. One statement
    // observes either the reservation's session or the committed asset.
    const candidates = Prisma.join(objects.map(({ sessionId, key }) =>
      Prisma.sql`(${sessionId}, ${key})`,
    ));
    const protectedKeys = await this.prisma.$queryRaw<{ key: string }[]>`
      SELECT candidate."key"
      FROM (VALUES ${candidates}) AS candidate("sessionId", "key")
      WHERE EXISTS (
        SELECT 1 FROM "MediaUploadSession" WHERE id = candidate."sessionId"
      ) OR EXISTS (
        SELECT 1 FROM "CourseMediaAsset" WHERE "storageKey" = candidate."key"
      )
    `;
    const keep = new Set(protectedKeys.map(({ key }) => key));
    for (const { key } of objects) {
      if (keep.has(key)) continue;
      try {
        await this.storage.removeMedia(key);
      } catch {
        this.logger.warn('Orphaned upload object cleanup will retry.');
      }
    }
  }

  private async reapOrphanedStaging() {
    let page = await this.orphanScan?.next();
    if (!page || page.done) {
      this.orphanScan = this.storage.mediaUploadStagingPages();
      page = await this.orphanScan.next();
    }
    if (page.done || page.value.length === 0) return;

    // A UUID is assigned before the first PUT and never reused. Existing rows
    // own their prefixes, including in-flight writers and terminal cleanup.
    const ids = page.value;
    const present = await this.prisma.mediaUploadSession.findMany({
      where: { id: { in: ids } },
      select: { id: true },
    });
    const keep = new Set(present.map(({ id }) => id));
    for (const id of ids) {
      if (keep.has(id)) continue;
      try {
        await this.storage.clearMediaUploadStaging(id);
      } catch {
        // Continue through the page. A future traversal will try this prefix again.
        this.logger.warn('Orphaned upload staging cleanup will retry.');
      }
    }
  }

  private async active(
    courseId: string,
    id: string,
    owner: string,
    includeCancelled = false,
  ) {
    for (;;) {
      const row = await this.prisma.mediaUploadSession.findUnique({
        where: { id, courseId, owner },
      });
      if (!row) return null;
      if (row.expiresAt.getTime() > Date.now())
        return row.phase === 'CLEANING' ||
          row.phase === 'DONE' ||
          (row.phase === 'CANCELLED' && !includeCancelled)
          ? null
          : row;
      if (await this.discard(row)) return null;
      // A concurrent append refreshed the lease. Re-read the winning manifest.
    }
  }

  private chunkBytes(row: MediaUploadSession, index: number) {
    return Math.min(
      MediaUploadService.CHUNK_BYTES,
      row.bytesTotal - index * MediaUploadService.CHUNK_BYTES,
    );
  }

  private view(session: MediaUploadSession): MediaSessionView {
    const chunkIndices = session.chunkKeys.flatMap((key, i) =>
      key ? [i] : [],
    );
    const bytesReceived = chunkIndices.reduce(
      (sum, i) => sum + this.chunkBytes(session, i),
      0,
    );
    return {
      sessionId: session.id,
      chunkSize: MediaUploadService.CHUNK_BYTES,
      bytesTotal: session.bytesTotal,
      bytesReceived,
      progress: Math.min(
        99,
        Math.round((bytesReceived / session.bytesTotal) * 100),
      ),
      phase: session.phase === 'PROCESSING' ? 'PROCESSING' : 'UPLOADING',
      fileName: session.fileName,
      maxBytes: session.maxBytes,
      chunkIndices,
    };
  }

  /** 各类型媒体单文件上限（字节）：前端用于在选文件前展示，服务端仍以同一份配置校验。 */
  limits() {
    return {
      imageBytes: this.config.maxImageBytes,
      videoBytes: this.config.maxVideoBytes,
      audioBytes: this.config.maxAudioBytes,
      pdfBytes: this.config.maxPdfBytes,
      modelBytes: this.config.maxModelBytes,
      chunkSize: MediaUploadService.CHUNK_BYTES,
    };
  }

  /** 开会话：先按扩展名与总大小做前置校验，避免用户白传几百 MB 才被拒绝。 */
  async createSession(
    courseId: string,
    body: { fileName?: string; bytesTotal?: number },
    owner: string,
  ): Promise<MediaSessionView> {
    await this.authoring.ensureCourseExists(courseId);
    const fileName = (body?.fileName ?? '').trim();
    const size = Number(body?.bytesTotal);
    const bytesTotal = Number.isSafeInteger(size) ? size : 0;
    let descriptor: MediaDescriptor;
    try {
      descriptor = describeMediaUpload(
        { name: fileName, bytesTotal },
        this.config,
      );
    } catch (error) {
      if (error instanceof MediaValidationError) {
        const code =
          error.code === 'too_large' ? 'MEDIA_TOO_LARGE' : 'MEDIA_INVALID';
        throw new BadRequestException({ code, message: error.message });
      }
      throw error;
    }
    const session = await this.prisma.mediaUploadSession.create({
      data: {
        courseId,
        owner,
        fileName,
        bytesTotal,
        mimeType: descriptor.mimeType,
        maxBytes: descriptor.maxBytes,
        chunkKeys: Array<string>(
          Math.ceil(bytesTotal / MediaUploadService.CHUNK_BYTES),
        ).fill(''),
        expiresAt: this.expiry(),
      },
    });
    return this.view(session);
  }

  async status(courseId: string, sessionId: string, owner: string) {
    const session = await this.active(courseId, sessionId, owner);
    if (!session) throw missing();
    return this.view(session);
  }

  private reserveStorageWrite(row: MediaUploadSession) {
    return {
      stagingWrites: { increment: 1 },
      stagingWriteUntil: new Date(
        Math.max(
          row.stagingWriteUntil?.getTime() ?? 0,
          Date.now() + MediaUploadService.STAGING_WRITE_GRACE_MS,
        ),
      ),
    };
  }

  private async reserveChunk(session: MediaUploadSession) {
    const { courseId, id, owner } = session;
    let current: MediaUploadSession | null = session;
    while (current?.phase === 'UPLOADING') {
      const reserved = await this.change(current, this.reserveStorageWrite(current));
      if (reserved) return reserved;
      current = await this.active(courseId, id, owner);
    }
    throw current ? processing() : missing();
  }

  private async releaseStorageWrite(
    reservation: Pick<MediaUploadSession, 'id' | 'courseId' | 'owner'>,
  ) {
    try {
      await this.prisma.mediaUploadSession.updateMany({
        where: {
          id: reservation.id,
          courseId: reservation.courseId,
          owner: reservation.owner,
          stagingWrites: { gt: 0 },
        },
        data: { stagingWrites: { decrement: 1 } },
      });
    } catch {
      this.logger.warn('Upload storage reservation may still need cleanup.');
    }
  }

  private async abandonChunk(reservation: MediaUploadSession, key: string) {
    try {
      await this.storage.removeStaging(key);
      await this.releaseStorageWrite(reservation);
    } catch {
      this.logger.warn('Upload staging cleanup will retry.');
    }
  }

  /** 写入单块（可重复写同一 index，用于前端重试；大小不符直接拒绝）。 */
  async appendChunk(
    courseId: string,
    sessionId: string,
    index: number,
    bytes: Buffer | undefined,
    owner: string,
  ): Promise<MediaSessionView> {
    let session = await this.active(courseId, sessionId, owner);
    if (!session) throw missing();
    if (session.phase !== 'UPLOADING') throw processing();
    if (!bytes?.length) {
      throw new BadRequestException({
        code: 'CHUNK_REQUIRED',
        message: 'No chunk uploaded.',
      });
    }
    const chunkIndex = Number(index);
    const expected = session.chunkKeys.length;
    if (
      !Number.isInteger(chunkIndex) ||
      chunkIndex < 0 ||
      chunkIndex >= expected
    ) {
      throw new BadRequestException({
        code: 'INVALID_CHUNK_INDEX',
        message: `Chunk index must be between 0 and ${expected - 1}.`,
      });
    }
    if (
      bytes.length >
      MediaUploadService.CHUNK_BYTES + MediaUploadService.CHUNK_SLACK_BYTES
    ) {
      throw new BadRequestException({
        code: 'CHUNK_TOO_LARGE',
        message: 'Chunk is larger than the agreed chunk size.',
      });
    }
    const expectedLength = this.chunkBytes(session, chunkIndex);
    if (bytes.length !== expectedLength) {
      throw new BadRequestException({
        code: 'CHUNK_SIZE_MISMATCH',
        message: `Chunk ${chunkIndex} should be ${expectedLength} bytes.`,
      });
    }
    // Each PUT has an immutable key, including retries for the same index.
    // A late PUT must never replace bytes already claimed for assembly.
    const key = this.storage.mediaUploadStagingKey(
      sessionId,
      'chunk/' + chunkIndex + '-' + randomUUID(),
    );
    // Reserve before storage I/O. Cancellation and expiry may clear the
    // prefix right away, but keep sweeping if this writer has not settled.
    const reservation = await this.reserveChunk(session);
    session = reservation;
    try {
      await this.storage.putStaging(key, bytes);
    } catch (error) {
      // A PUT can persist bytes even if its response is lost.
      await this.abandonChunk(reservation, key);
      throw error;
    }
    while (session?.phase === 'UPLOADING') {
      const previous = session.chunkKeys[chunkIndex];
      const chunkKeys = session.chunkKeys.slice();
      chunkKeys[chunkIndex] = key;
      const updated = await this.change(session, {
        chunkKeys,
        stagingWrites: { decrement: 1 },
      });
      if (updated) {
        if (previous)
          await this.storage.removeStaging(previous).catch(() => undefined);
        return this.view(updated);
      }
      session = await this.active(courseId, sessionId, owner);
    }
    // Cancellation or completion won the race. This key was never published.
    await this.abandonChunk(reservation, key);
    throw session ? processing() : missing();
  }

  private async receipt(courseId: string, sessionId: string, owner: string) {
    const record = await this.prisma.mediaUploadSession.findUnique({
      where: { id: sessionId, courseId, owner },
    });
    // The fallback also acknowledges successful uploads from before this migration.
    const result = await this.authoring.findMediaUploadReceipt(
      courseId,
      record?.assetId ?? uploadAssetId(sessionId),
      owner,
      new Date(Date.now() - MediaUploadService.SESSION_TTL_MS),
    );
    if (result && record?.phase === 'DONE' && record.leaseUntil)
      await this.cleanTerminal(record);
    return result;
  }

  async complete(courseId: string, sessionId: string, owner: string) {
    const deadline = Date.now() + 30000;
    for (;;) {
      const session = await this.active(courseId, sessionId, owner);
      if (!session) {
        const receipt = await this.receipt(courseId, sessionId, owner);
        if (receipt) return receipt;
        throw missing();
      }
      if (
        session.phase === 'PROCESSING' &&
        session.leaseUntil &&
        session.leaseUntil.getTime() > Date.now()
      ) {
        if (Date.now() >= deadline) throw processing();
        await wait(200);
        continue;
      }
      const missingIndex = session.chunkKeys.indexOf('');
      if (missingIndex >= 0)
        throw new BadRequestException({
          code: 'UPLOAD_INCOMPLETE',
          message:
            'Missing chunk ' +
            (missingIndex + 1) +
            '/' +
            session.chunkKeys.length +
            '. Retry the upload.',
        });

      // Different attempts must never write to the same final key. Clients
      // retain one opaque session handle and use only the committed asset ID.
      const id = session.pendingKeys.length
        ? randomUUID()
        : uploadAssetId(sessionId);
      const key = this.storage.mediaUploadKey(
        sessionId,
        id,
        extname(session.fileName).slice(1).toLowerCase(),
      );
      const claimed = await this.change(session, {
        phase: 'PROCESSING',
        pendingKeys: [...session.pendingKeys, key],
        leaseUntil: this.lease(),
        ...this.reserveStorageWrite(session),
      });
      if (claimed) return this.assemble(claimed, id, key);
    }
  }

  private lease() {
    return new Date(Date.now() + MediaUploadService.LEASE_MS);
  }

  private async assemble(session: MediaUploadSession, id: string, key: string) {
    const claim = {
      id: session.id,
      courseId: session.courseId,
      owner: session.owner,
      phase: 'PROCESSING',
      revision: session.revision,
    };
    const renew = setInterval(() => {
      void this.prisma.mediaUploadSession
        .updateMany({
          where: { ...claim, leaseUntil: { gt: new Date() } },
          data: { leaseUntil: this.lease() },
        })
        .catch(() => this.logger.warn('Upload lease renewal failed.'));
    }, MediaUploadService.LEASE_MS / 3);
    renew.unref();
    const previous = session.pendingKeys.filter((item) => item !== key);
    let missingChunk: number | undefined;
    let attemptedFinalWrite = false;
    try {
      const buffer = Buffer.allocUnsafe(session.bytesTotal);
      let offset = 0;
      for (const [i, partKey] of session.chunkKeys.entries()) {
        const part = await this.storage.getStaging(partKey).catch(async (error) => {
          // Only a confirmed absence reopens the slot. A temporary read failure
          // remains a resumable completion with the same manifest.
          if (await this.storage.hasStaging(partKey)) throw error;
          missingChunk = i;
          throw new BadRequestException({
            code: 'UPLOAD_INCOMPLETE',
            message: 'An uploaded chunk is missing. Retry the upload.',
          });
        });
        if (part.length !== this.chunkBytes(session, i))
          throw new BadRequestException({
            code: 'UPLOAD_INCOMPLETE',
            message: 'Assembled file size does not match. Retry the upload.',
          });
        part.copy(buffer, offset);
        offset += part.length;
      }
      if (offset !== session.bytesTotal)
        throw new BadRequestException({
          code: 'UPLOAD_INCOMPLETE',
          message: 'Assembled file size does not match. Retry the upload.',
        });
      attemptedFinalWrite = true;
      const result = await this.authoring.uploadMedia(
        session.courseId,
        {
          originalname: session.fileName,
          mimetype: session.mimeType,
          buffer,
        },
        undefined,
        {
          id,
          owner: session.owner,
          storageKey: key,
          // This runs in the asset insert transaction after all storage I/O.
          commit: async (tx) => {
            const now = new Date();
            const updated = await tx.mediaUploadSession.updateMany({
              where: {
                ...claim,
                leaseUntil: { gt: now },
                expiresAt: { gt: now },
              },
              data: {
                phase: 'DONE',
                assetId: id,
                pendingKeys: previous,
                chunkKeys: [],
                stagingWrites: { decrement: 1 },
                // DONE uses this timestamp to schedule cleanup independently
                // of the receipt TTL, including after a process exit.
                leaseUntil: now,
                expiresAt: this.expiry(),
                revision: { increment: 1 },
              },
            });
            if (!updated.count) throw processing();
          },
        },
      );
      // This claim prevents new reservations until commit. Other workers may
      // have settled meanwhile, so this is an upper bound on outstanding writes.
      await this.cleanTerminal({
        ...session,
        phase: 'DONE',
        revision: claim.revision + 1,
        pendingKeys: previous,
        stagingWrites: session.stagingWrites - 1,
      });
      return result;
    } catch (error) {
      const code =
        error instanceof BadRequestException &&
        (error.getResponse() as { code?: string }).code;
      // The claim check runs after the final PUT. A lost storage or database
      // response can leave the outcome uncertain, so let the sweep keep trying.
      if (
        !attemptedFinalWrite ||
        code === 'MEDIA_INVALID' ||
        code === 'UPLOAD_NOT_ACTIVE' ||
        error instanceof NotFoundException
      ) {
        await this.releaseStorageWrite(claim);
      }
      if (missingChunk !== undefined) {
        const chunkKeys = session.chunkKeys.slice();
        chunkKeys[missingChunk] = '';
        const now = new Date();
        const reopened = await this.prisma.mediaUploadSession.updateMany({
          where: {
            ...claim,
            leaseUntil: { gt: now },
            expiresAt: { gt: now },
          },
          data: {
            phase: 'UPLOADING',
            chunkKeys,
            leaseUntil: null,
            revision: { increment: 1 },
            expiresAt: this.expiry(),
          },
        });
        if (reopened.count) throw error;
      } else if (
        code === 'MEDIA_INVALID' ||
        code === 'UPLOAD_INCOMPLETE' ||
        error instanceof NotFoundException
      ) {
        if (await this.discard(session)) throw error;
      } else {
        // Release only this lease. The chunks and any unacknowledged final
        // key stay in the manifest until another attempt can reconcile them.
        const released = await this.prisma.mediaUploadSession.updateMany({
          where: claim,
          data: { leaseUntil: new Date(0) },
        });
        if (released.count) throw error;
      }

      // The claim may have been fenced or committed despite a lost response.
      const current = await this.prisma.mediaUploadSession.findUnique({
        where: {
          id: session.id,
          courseId: session.courseId,
          owner: session.owner,
        },
      });
      if (
        current?.pendingKeys.includes(key) &&
        current.revision !== session.revision &&
        current.assetId !== id
      )
        await this.storage.removeMedia(key).catch(() => undefined);
      const receipt = await this.receipt(
        session.courseId,
        session.id,
        session.owner,
      );
      if (receipt) return receipt;
      throw error;
    } finally {
      clearInterval(renew);
    }
  }

  private async cleanTerminal(
    row: Pick<
      MediaUploadSession,
      'id' | 'courseId' | 'owner' | 'revision' | 'phase' | 'pendingKeys' |
      'stagingWrites' | 'stagingWriteUntil'
    >,
  ) {
    // A writer may land after its key was swept, even if it settles or the
    // grace period ends before cleanup returns. Schedule one more sweep then.
    const canRetire = this.stagingWritesSettled(row);
    try {
      await this.cleanup(row.id, row.pendingKeys);
      if (!canRetire) return false;
      const result = await this.prisma.mediaUploadSession.updateMany({
        where: {
          id: row.id,
          courseId: row.courseId,
          owner: row.owner,
          revision: row.revision,
          phase: row.phase,
        },
        data: {
          leaseUntil: null,
          chunkKeys: [],
          stagingWrites: 0,
          stagingWriteUntil: null,
        },
      });
      return result.count === 1;
    } catch {
      this.logger.warn('Terminal upload cleanup will retry.');
      return false;
    }
  }

  // Keep a six-hour owner-scoped tombstone for an acknowledged cancellation.
  async cancel(courseId: string, sessionId: string, owner: string) {
    for (;;) {
      const session = await this.active(courseId, sessionId, owner, true);
      // Missing, foreign, completed, or already claimed sessions cannot be
      // acknowledged as cancelled. Never reveal which one it was.
      if (!session || session.phase === 'PROCESSING')
        return { cancelled: false, cleanupConfirmed: false };
      const cancelled =
        session.phase === 'CANCELLED'
          ? session
          : await this.change(session, {
              phase: 'CANCELLED',
              chunkKeys: [],
              leaseUntil: new Date(),
            });
      if (cancelled)
        return {
          cancelled: true,
          cleanupConfirmed:
            !cancelled.leaseUntil || (await this.cleanTerminal(cancelled)),
        };
    }
  }
}
