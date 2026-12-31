import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  NotFoundException,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { acceptingWork, whenReady } from '../common/runtime-lifecycle';
import { randomUUID } from 'node:crypto';
import { CourseStorageService } from '../commerce-courses/storage.service';
import { FilesService } from '../files/files.service';
import { TeachingCardsService } from './teaching-cards.service';
import {
  readTeachingWorkbookSheets,
  selectedWorkbookKinds,
  TEACHING_SHEET_BYTES,
  TEACHING_WORKBOOK_ROW_LIMIT,
  type WorkbookKind,
  type WorkbookSheet,
  isTextSheet,
} from './teaching-import-files';
import {
  TeachingImportError,
  WorkbookCommitUnconfirmed,
} from './teaching-import-issues';
import {
  TeachingWorkbookStore,
  StaleWorkbook,
  changed,
  type Upload,
} from './teaching-workbook.store';
import { transferHash } from './teaching-sheet-rows';

export const TEACHING_CHUNK_BYTES = 5 * 1024 * 1024;
type Review = Awaited<
  ReturnType<TeachingCardsService['previewTeachingWorkbook']>
> & {
  skippedSheets: string[];
  version: number;
  formulas: {
    row: number;
    code: string;
    digest: string;
    original: string;
    locked: boolean;
  }[];
};
type Document = {
  sheets?: WorkbookSheet[];
  review?: Review;
  originalFormulas?: WorkbookSheet;
  overrides?: Record<string, string>;
};

function formulaSources(sheets: WorkbookSheet[], original?: WorkbookSheet) {
  const sheet = sheets.find((s) => s.kind === 'latex');
  return (sheet?.rows ?? []).map((row, index) => ({
    row: row.row,
    code: row.values[0],
    digest: transferHash(row.values[3]),
    original: original?.rows[index].values[3] ?? row.values[3],
    locked:
      !!sheet?.issues?.length ||
      row.errors.includes(3) ||
      !!row.issues?.some((issue) => issue.column === 3),
  }));
}

@Injectable()
export class TeachingWorkbookUploadService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(TeachingWorkbookUploadService.name);
  private stopped = false;
  private reading = false;
  private timer?: NodeJS.Timeout;
  private cancelStart?: () => void;
  private maintenance?: Promise<void>;
  private running?: Promise<void>;
  private claiming?: Promise<Upload | undefined>;

  onModuleInit() {
    const tick = () => {
      if (!this.live() || this.maintenance) return;
      this.maintenance = this.resume()
        .catch(() => this.logger.warn('Workbook recovery pending'))
        .finally(() => {
          this.maintenance = undefined;
        });
    };
    this.cancelStart = whenReady(() => {
      this.timer = setInterval(tick, 30000).unref();
      tick();
    });
  }
  private live() {
    return !this.stopped && acceptingWork();
  }

  constructor(
    private readonly storage: CourseStorageService,
    private readonly files: FilesService,
    private readonly cards: TeachingCardsService,
    private readonly records: TeachingWorkbookStore,
  ) {}

  async onModuleDestroy() {
    this.stopped = true;
    this.cancelStart?.();
    clearInterval(this.timer);
    await this.maintenance;
    // The previous reader can schedule a follow-up claim before it settles.
    await Promise.allSettled([this.claiming]);
    await this.running;
  }
  private key(session: Upload, item: string) {
    return this.storage.stagingKey(
      'teaching-workbook-' + session.id,
      item + '/' + randomUUID(),
    );
  }
  private async clean(id: string) {
    await this.storage.clearStagingPrefix('teaching-workbook-' + id);
  }
  // Only keys created by this losing reservation. A transport error alone
  // cannot prove rollback, so only a definitive conflict permits deletion.
  private async removeOrphan(key: string) {
    await this.storage
      .removeStaging(key)
      .catch(() => this.logger.warn('Workbook orphan cleanup pending'));
  }
  private async cleanup(id: string) {
    // Keep the terminal row for idempotent reads and a final sweep of late writes.
    await this.clean(id).catch(() =>
      this.logger.warn('Workbook cleanup pending'),
    );
  }
  async resume() {
    await this.readNext();
    for (const { id } of await this.records.expired()) {
      if (!this.live()) return;
      try {
        await this.clean(id);
        await this.records.forget(id);
      } catch {
        this.logger.warn('Workbook cleanup pending');
      }
    }
  }
  private async verified(key: string, digest: string) {
    const bytes = await this.storage.getStaging(key);
    if (transferHash(bytes) !== digest)
      throw new TeachingImportError([{ code: 'workbookChunkInvalid' }]);
    return bytes;
  }
  private async stage(key: string, bytes: Buffer, digest: string) {
    await this.storage.putStaging(key, bytes, true);
    await this.verified(key, digest);
  }
  private async session(
    courseId: string,
    employeeId: string,
    id: string,
  ): Promise<Upload & Document> {
    const s = await this.records.get({ courseId, employeeId, id });
    if (!s.document || !s.digest) return s;
    const bytes = await this.verified(s.document, s.digest);
    const payload = JSON.parse(bytes.toString('utf8'), (key, value: unknown) =>
      key === 'dependencies' && Array.isArray(value)
        ? new Map(value as [string, string][])
        : value,
    ) as Document;
    return {
      ...s,
      sheets: payload.sheets,
      originalFormulas: payload.originalFormulas,
      review: payload.review,
      overrides: payload.overrides,
    };
  }
  private async publish(s: Upload & Document) {
    const { sheets, originalFormulas, overrides, review } = s;
    const payload = Buffer.from(
      JSON.stringify(
        { sheets, originalFormulas, overrides, review },
        (_, v: unknown) => (v instanceof Map ? [...v] : v),
      ),
    );
    const document = this.key(s, 'preview'),
      digest = transferHash(payload);
    await this.stage(document, payload, digest);
    // Each reviewer writes a different immutable object; only one generation wins.
    try {
      await this.records.change(s, { state: 'ready', document, digest });
    } catch (error) {
      if (error instanceof StaleWorkbook) await this.removeOrphan(document);
      throw error;
    }
  }
  start(
    courseId: string,
    employeeId: string,
    fileName: unknown,
    bytes: unknown,
    requested: unknown,
  ) {
    if (typeof fileName !== 'string' || !/\.xlsx$/i.test(fileName.trim()))
      throw new TeachingImportError([{ code: 'fileType', expected: '.xlsx' }]);
    if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes <= 0)
      throw new TeachingImportError([{ code: 'workbookUnreadable' }]);
    if (bytes > TEACHING_SHEET_BYTES)
      throw new TeachingImportError([
        { code: 'fileSize', limit: TEACHING_SHEET_BYTES / (1024 * 1024) },
      ]);
    const kinds = selectedWorkbookKinds(requested);
    const id = randomUUID();
    return this.records
      .create({ id, courseId, employeeId, bytes, kinds })
      .then(() => ({ id, chunkSize: TEACHING_CHUNK_BYTES }));
  }

  async append(
    courseId: string,
    employeeId: string,
    id: string,
    index: number,
    bytes: Buffer | undefined,
  ) {
    const s = await this.records.get({ courseId, employeeId, id });
    const expected = Math.min(
      TEACHING_CHUNK_BYTES,
      s.bytes - index * TEACHING_CHUNK_BYTES,
    );
    if (
      !Number.isSafeInteger(index) ||
      index < 0 ||
      expected <= 0 ||
      bytes?.length !== expected
    )
      throw new TeachingImportError([{ code: 'workbookChunkInvalid' }]);
    const digest = transferHash(bytes),
      parts = await this.records.parts(id);
    const previous = parts.find((c) => c.part === index);
    if (previous?.digest === digest) return { received: parts.length };
    if (previous || s.state !== 'uploading') throw changed();
    const chunk = {
      part: index,
      digest,
      bytes: expected,
      object: this.key(s, 'chunk/' + index),
    };
    await this.records.reserve(s, chunk);
    try {
      await this.stage(chunk.object, bytes, digest);
    } catch (error) {
      await this.records.settle(s, chunk, false);
      throw error;
    }
    // If the acknowledgement is lost, the immutable object may already be committed.
    try {
      await this.records.settle(s, chunk, true);
    } catch (error) {
      if (error instanceof StaleWorkbook) await this.removeOrphan(chunk.object);
      throw error;
    }
    return { received: (await this.records.parts(id)).length };
  }
  async finish(courseId: string, employeeId: string, id: string) {
    const s = await this.records.get({ courseId, employeeId, id });
    if (s.state === 'uploading') {
      if (
        (await this.records.parts(id)).length !==
        Math.ceil(s.bytes / TEACHING_CHUNK_BYTES)
      )
        throw new TeachingImportError([{ code: 'workbookChunkMissing' }]);
      try {
        await this.records.change(s, { state: 'waiting' });
      } catch (error) {
        if (
          !(error instanceof StaleWorkbook) ||
          (await this.records.get(s)).state === 'uploading'
        )
          throw error;
      }
    }
    if (['uploading', 'waiting', 'reading'].includes(s.state))
      await this.readNext();
    return { state: (await this.records.get(s)).state };
  }
  private async readNext() {
    if (this.reading || !this.live()) return;
    this.reading = true;
    let next: Upload | undefined;
    try {
      this.claiming = this.records.claim();
      next = await this.claiming;
    } finally {
      this.claiming = undefined;
      if (!next) this.reading = false;
    }
    if (!next) return;
    const job = next;
    this.running = new Promise<void>((resolve) => setImmediate(resolve))
      .then(() =>
        this.live() ? this.prepare(job) : this.records.returnUnstarted(job),
      )
      .catch(() => this.logger.warn('Workbook lease pending recovery'))
      .finally(() => {
        this.reading = false;
        void this.readNext().catch(() =>
          this.logger.warn('Workbook queue retry pending'),
        );
      });
  }
  private async prepare(session: Upload & Document) {
    const images: string[] = [];
    try {
      const chunks = await this.records.parts(session.id);
      if (chunks.length !== Math.ceil(session.bytes / TEACHING_CHUNK_BYTES))
        throw new TeachingImportError([{ code: 'workbookChunkMissing' }]);
      const bytes = Buffer.alloc(session.bytes);
      for (const [i, c] of chunks.entries()) {
        if (!this.live()) {
          if (i === 0) await this.records.returnUnstarted(session);
          return;
        }
        const chunk = await this.verified(c.object, c.digest);
        if (
          c.part !== i ||
          chunk.length !== c.bytes ||
          c.bytes !==
            Math.min(
              TEACHING_CHUNK_BYTES,
              session.bytes - i * TEACHING_CHUNK_BYTES,
            )
        )
          throw new TeachingImportError([{ code: 'workbookChunkInvalid' }]);
        chunk.copy(bytes, i * TEACHING_CHUNK_BYTES);
      }
      if (!this.live()) return;
      await this.records.assertReading(session);
      const { sheets, skippedSheets } = await readTeachingWorkbookSheets(
        bytes,
        session.kinds,
      );
      for (const sheet of sheets)
        for (const row of sheet.rows) {
          if (!row.image?.bytes) continue;
          if (!this.live()) return;
          const staged = this.key(session, 'image/' + row.row);
          images.push(staged);
          await this.stage(staged, row.image.bytes, row.image.hash);
          row.image = { ...row.image, bytes: undefined, staged };
        }
      if (!this.live()) return;
      await this.records.assertReading(session);
      session.sheets = sheets;
      session.originalFormulas = sheets.find((s) => s.kind === 'latex');
      session.review = {
        version: 0,
        formulas: formulaSources(sheets),
        ...(await this.cards.previewTeachingWorkbook(session.courseId, sheets)),
        skippedSheets,
      };
      if (this.live()) await this.publish(session);
    } catch (error) {
      if (!this.live()) return;
      if (error instanceof StaleWorkbook) {
        for (const key of images) await this.removeOrphan(key);
      } else if (error instanceof HttpException || session.readAttempts >= 2) {
        await this.records.change(session, {
          state: 'failed',
          issues:
            error instanceof TeachingImportError
              ? error.issues
              : [{ code: 'workbookPreviewFailed' }],
        });
      } else {
        // Keep the manifest and originals for another reader after a transient I/O failure.
        throw error;
      }
    }
  }

  async status(courseId: string, employeeId: string, id: string) {
    const session = await this.session(courseId, employeeId, id);
    if (session.state === 'waiting' || session.state === 'reading')
      await this.readNext();
    return {
      state: session.state,
      review: session.review,
      issues: session.issues ?? undefined,
      saved: session.saved ?? undefined,
      saveUnconfirmed: session.unconfirmed ? true : undefined,
    };
  }
  async image(courseId: string, employeeId: string, id: string, row: number) {
    const s = await this.session(courseId, employeeId, id);
    const image = s.sheets
      ?.find((sheet) => sheet.kind === 'image')
      ?.rows.find((r) => r.row === row)?.image;
    if (!image?.staged || !['ready', 'saving'].includes(s.state))
      throw new NotFoundException();
    return {
      bytes: await this.verified(image.staged, image.hash),
      extension: image.extension,
    };
  }
  async cancel(courseId: string, employeeId: string, id: string) {
    const s = await this.records.get({ courseId, employeeId, id });
    if (s.state === 'saving') throw changed();
    await this.records.change(s, {
      state: 'cancelled',
      document: null,
      digest: null,
    });
    await this.cleanup(id);
    return { cancelled: true };
  }

  async review(
    courseId: string,
    employeeId: string,
    id: string,
    targets: unknown,
    version?: unknown,
    correction?: unknown,
  ) {
    const session = await this.session(courseId, employeeId, id);
    if (session.state !== 'ready' || !session.sheets || !session.review)
      throw new ConflictException('TEACHING_SHEET_CHANGED');
    if (
      !targets ||
      typeof targets !== 'object' ||
      Array.isArray(targets) ||
      Object.entries(targets).some(
        ([key, value]) =>
          (!/^(concept|professor_qa|misunderstanding):\d+(?::\d+:\d+)?$/.test(
            key,
          ) &&
            !(
              /^purpose:\d+$/.test(key) &&
              (value === 'dedicated' || value === 'general')
            )) ||
          typeof value !== 'string' ||
          value.length > 100,
      )
    )
      throw new BadRequestException('TEACHING_TRANSFER_SELECTION');
    const previous = session.review;
    if ((version ?? 0) !== previous.version)
      throw new ConflictException('TEACHING_SHEET_CHANGED');
    let sheets = session.sheets;
    if (correction !== undefined) {
      if (
        !correction ||
        typeof correction !== 'object' ||
        Array.isArray(correction) ||
        version === undefined
      )
        throw new BadRequestException('TEACHING_TRANSFER_SELECTION');
      const { kind, row, code, digest, value } = correction as Record<
        string,
        unknown
      >;
      const source = previous.formulas.find((entry) => entry.row === row);
      if (
        kind !== 'latex' ||
        !source ||
        source.locked ||
        source.digest !== digest ||
        source.code !== code
      )
        throw new ConflictException('TEACHING_SHEET_CHANGED');
      if (
        typeof value !== 'string' ||
        value.length > 2000 ||
        value.includes('\0')
      )
        throw new BadRequestException('TEACHING_TRANSFER_SELECTION');
      // Review a copy so a failed or racing preview cannot mutate the accepted rows.
      sheets = sheets.map((sheet) =>
        sheet.kind !== 'latex'
          ? sheet
          : {
              ...sheet,
              rows: sheet.rows.map((entry, index) => {
                if (entry.row !== row) return { ...entry };
                const original = session.originalFormulas!.rows[index];
                return {
                  ...original,
                  reservedId: entry.reservedId,
                  values: [...entry.values.slice(0, 3), value],
                  wordMath:
                    value === source.original ? original.wordMath : undefined,
                  nativeSourceMatches:
                    value === source.original
                      ? original.nativeSourceMatches
                      : undefined,
                };
              }),
            },
      );
    }
    const overrides = targets as Record<string, string>;
    const review = await this.cards.previewTeachingWorkbook(
      courseId,
      sheets,
      overrides,
    );
    if (previous.stamp !== review.stamp) throw changed();
    session.overrides = overrides;
    session.sheets = sheets;
    session.review = {
      ...review,
      skippedSheets: previous.skippedSheets,
      version: version === undefined ? 0 : previous.version + 1,
      formulas: formulaSources(sheets, session.originalFormulas),
    };
    await this.publish(session);
    return session.review;
  }

  async apply(
    courseId: string,
    employeeId: string,
    id: string,
    selection: unknown,
    updatesOnly: boolean,
    version?: unknown,
  ) {
    const session = await this.session(courseId, employeeId, id);
    if (
      !Array.isArray(selection) ||
      !selection.length ||
      selection.length > TEACHING_WORKBOOK_ROW_LIMIT
    )
      throw new BadRequestException('TEACHING_TRANSFER_SELECTION');
    const picks = (selection as unknown[]).map((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item))
        throw new BadRequestException('TEACHING_TRANSFER_SELECTION');
      const { kind, row, id, revision, binding } = item as Record<
        string,
        unknown
      >;
      if (
        typeof kind !== 'string' ||
        !session.kinds.includes(kind as WorkbookKind) ||
        typeof row !== 'number' ||
        !Number.isSafeInteger(row) ||
        (id !== undefined && typeof id !== 'string') ||
        (revision !== undefined && typeof revision !== 'number') ||
        (binding !== undefined && typeof binding !== 'string')
      )
        throw new BadRequestException('TEACHING_TRANSFER_SELECTION');
      return { kind: kind as WorkbookKind, row, id, revision, binding };
    });
    const signature = transferHash(
      JSON.stringify([updatesOnly, picks, version ?? 0]),
    );
    if (session.state === 'saved' && signature === session.signature)
      return { saved: session.saved };
    if (session.state !== 'ready' || !session.sheets || !session.review)
      throw new ConflictException('TEACHING_SHEET_CHANGED');
    if ((version ?? 0) !== session.review.version)
      throw new ConflictException('TEACHING_SHEET_CHANGED');
    const reviewed = new Map(
      session.review.sheets.flatMap((sheet) =>
        sheet.rows.map(
          (row) => [sheet.kind + ':' + row.row, { row, sheet }] as const,
        ),
      ),
    );
    for (const { kind, row, id, binding } of picks) {
      const expected = reviewed.get(kind + ':' + row);
      if (
        !expected ||
        !['new', 'update', 'choose', 'rename', 'recreate'].includes(
          expected.row.status,
        )
      )
        throw new ConflictException('TEACHING_SHEET_CHANGED');
      if (!isTextSheet(kind) && (expected.row.targetId ?? undefined) !== id)
        throw new ConflictException('TEACHING_SHEET_CHANGED');
      const planned =
        'binding' in expected.row ? expected.row.binding : undefined;
      if (planned !== binding)
        throw new ConflictException('TEACHING_SHEET_CHANGED');
    }
    const selected = new Set(picks.map((pick) => pick.kind + ':' + pick.row));
    const ids = picks.flatMap((pick) => (pick.id ? [pick.id] : []));
    if (
      selected.size !== picks.length ||
      new Set(ids).size !== ids.length ||
      (updatesOnly && picks.some((pick) => !pick.id))
    )
      throw new BadRequestException('TEACHING_TRANSFER_SELECTION');
    for (const pick of picks) {
      const found = reviewed.get(pick.kind + ':' + pick.row)!;
      const requires = 'requires' in found.row ? found.row.requires : undefined;
      const missing = requires?.find((required) => !selected.has(required.key));
      if (missing)
        throw new TeachingImportError([
          {
            code: 'workbookReferenceSelection',
            sheet: found.sheet.name,
            actual: missing.code,
          },
        ]);
    }
    const lease = await this.records.change(session, { state: 'saving' });
    const assets: string[] = [];
    let result: Awaited<
      ReturnType<TeachingCardsService['applyTransferWorkbook']>
    >;
    try {
      const images =
        session.sheets.find((sheet) => sheet.kind === 'image')?.rows ?? [];
      for (const row of images) {
        const image = row.image;
        if (!selected.has('image:' + row.row) || !image?.staged || !image.asset)
          continue;
        const data = await this.storage.getStaging(image.staged);
        if (transferHash(data) !== image.hash)
          throw new TeachingImportError([
            {
              code: 'imageInvalid',
              sheet: 'Image References',
              cell: row.cells?.[3] ?? undefined,
            },
          ]);
        // A timed-out saver may already have published this immutable asset.
        // Do not replace or discard it on a failed attempt.
        const stored = await this.files.getImage(courseId, image.asset);
        if (!stored)
          await this.files.stageReleaseImage(courseId, image.asset, data);
        const readable =
          stored ?? (await this.files.getImage(courseId, image.asset));
        if (!readable || transferHash(readable.bytes) !== image.hash)
          throw new WorkbookCommitUnconfirmed();
        assets.push(image.asset);
      }
      result = await this.cards.applyTransferWorkbook(
        courseId,
        session.sheets,
        picks,
        updatesOnly,
        employeeId,
        session.review.stamp,
        session.overrides,
        async (tx, saved) => {
          // The final generation check and the teaching writes MUST commit together.
          await this.records.change(
            lease,
            {
              state: 'saved',
              signature,
              saved,
              document: null,
              digest: null,
              unconfirmed: false,
            },
            tx,
          );
        },
      );
    } catch (error) {
      const uncertain =
        error instanceof WorkbookCommitUnconfirmed || session.unconfirmed;
      let current: Upload;
      try {
        current = await this.records.get(lease);
      } catch {
        throw new WorkbookCommitUnconfirmed();
      }
      if (current.state === 'saved' && current.signature === signature) {
        await this.cleanup(id);
        return { saved: current.saved };
      }
      if (current.state === 'saving' && current.revision === lease.revision)
        await this.records.change(lease, {
          state: 'ready',
          unconfirmed: uncertain,
        });
      if (error instanceof HttpException) throw error;
      if (uncertain) throw new WorkbookCommitUnconfirmed();
      throw new TeachingImportError([{ code: 'workbookSaveFailed' }]);
    }
    const retained = new Set(result.usedAssets);
    for (const asset of assets)
      if (!retained.has(asset))
        await this.files.discardReleaseImage(courseId, asset);
    await this.cleanup(id);
    return { saved: result.saved };
  }
}
