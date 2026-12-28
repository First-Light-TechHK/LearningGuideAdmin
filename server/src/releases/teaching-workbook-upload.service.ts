import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  type OnModuleDestroy,
} from '@nestjs/common';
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
  type TeachingImportIssue,
  WorkbookCommitUnconfirmed,
} from './teaching-import-issues';
import { transferHash } from './teaching-sheet-rows';

export const TEACHING_CHUNK_BYTES = 5 * 1024 * 1024;
const sessionTtl = 60 * 60 * 1000;
type State =
  | 'uploading'
  | 'waiting'
  | 'reading'
  | 'ready'
  | 'failed'
  | 'saving'
  | 'saved'
  | 'cancelled';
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
type Upload = {
  id: string;
  courseId: string;
  employeeId: string;
  bytes: number;
  kinds: WorkbookKind[];
  state: State;
  updatedAt: number;
  chunks: Map<number, string>;
  writes: Set<number>;
  sheets?: WorkbookSheet[];
  review?: Review;
  originalFormulas?: WorkbookSheet;
  overrides?: Record<string, string>;
  issues?: TeachingImportIssue[];
  saved?: number;
  unconfirmed?: { assets: Set<string>; signatures: Set<string> };
  signature?: string;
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
export class TeachingWorkbookUploadService implements OnModuleDestroy {
  private readonly active = new Map<string, Upload>();
  private readonly timer = setInterval(
    () => this.expire(),
    5 * 60 * 1000,
  ).unref();
  private reading = false;

  constructor(
    private readonly storage: CourseStorageService,
    private readonly files: FilesService,
    private readonly cards: TeachingCardsService,
  ) {}

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  private key(session: Upload, item: string) {
    return this.storage.stagingKey('teaching-workbook-' + session.id, item);
  }

  private async clean(session: Upload) {
    await this.storage
      .clearStagingPrefix('teaching-workbook-' + session.id)
      .catch(() => undefined);
  }

  private expire() {
    for (const session of this.active.values()) {
      if (
        Date.now() - session.updatedAt < sessionTtl ||
        session.writes.size ||
        ['reading', 'saving'].includes(session.state)
      )
        continue;
      this.active.delete(session.id);
      void this.clean(session);
    }
  }

  private session(courseId: string, employeeId: string, id: string) {
    this.expire();
    const session = this.active.get(id);
    if (
      !session ||
      session.courseId !== courseId ||
      session.employeeId !== employeeId
    )
      throw new TeachingImportError([{ code: 'workbookSessionExpired' }]);
    session.updatedAt = Date.now();
    return session;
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
    this.expire();
    if (
      [...this.active.values()].filter(
        (s) => !['failed', 'saved'].includes(s.state),
      ).length >= 12
    )
      throw new ServiceUnavailableException('TEACHING_TRANSFER_BUSY');
    const kinds = selectedWorkbookKinds(requested);
    const id = randomUUID();
    this.active.set(id, {
      id,
      courseId,
      employeeId,
      bytes,
      kinds,
      chunks: new Map(),
      writes: new Set(),
      state: 'uploading',
      updatedAt: Date.now(),
    });
    return { id, chunkSize: TEACHING_CHUNK_BYTES };
  }

  async append(
    courseId: string,
    employeeId: string,
    id: string,
    index: number,
    bytes: Buffer | undefined,
  ) {
    const session = this.session(courseId, employeeId, id);
    const expected = Math.min(
      TEACHING_CHUNK_BYTES,
      session.bytes - index * TEACHING_CHUNK_BYTES,
    );
    if (
      !Number.isSafeInteger(index) ||
      index < 0 ||
      expected <= 0 ||
      bytes?.length !== expected
    )
      throw new TeachingImportError([{ code: 'workbookChunkInvalid' }]);
    const hash = transferHash(bytes);
    if (session.chunks.get(index) === hash)
      return { received: session.chunks.size };
    if (
      session.state !== 'uploading' ||
      session.chunks.has(index) ||
      session.writes.has(index)
    )
      throw new ConflictException('TEACHING_SHEET_CHANGED');
    session.writes.add(index);
    try {
      await this.storage.putStaging(this.key(session, 'chunk/' + index), bytes);
      session.chunks.set(index, hash);
      return { received: session.chunks.size };
    } finally {
      session.writes.delete(index);
    }
  }

  finish(courseId: string, employeeId: string, id: string) {
    const session = this.session(courseId, employeeId, id);
    if (session.state !== 'uploading') return { state: session.state };
    if (session.chunks.size !== Math.ceil(session.bytes / TEACHING_CHUNK_BYTES))
      throw new TeachingImportError([{ code: 'workbookChunkMissing' }]);
    session.state = 'waiting';
    this.readNext();
    return { state: session.state };
  }

  private readNext() {
    if (this.reading) return;
    const next = [...this.active.values()].find(
      (session) => session.state === 'waiting',
    );
    if (!next) return;
    this.reading = true;
    next.state = 'reading';
    setImmediate(() => {
      void this.prepare(next).finally(() => {
        this.reading = false;
        this.readNext();
      });
    });
  }

  private async prepare(session: Upload) {
    try {
      const bytes = Buffer.allocUnsafe(session.bytes);
      for (let i = 0; i < session.chunks.size; i++) {
        const key = this.key(session, 'chunk/' + i);
        const chunk = await this.storage.getStaging(key);
        if (transferHash(chunk) !== session.chunks.get(i))
          throw new TeachingImportError([{ code: 'workbookChunkInvalid' }]);
        chunk.copy(bytes, i * TEACHING_CHUNK_BYTES);
        await this.storage.removeStaging(key);
      }
      const { sheets, skippedSheets } = await readTeachingWorkbookSheets(
        bytes,
        session.kinds,
      );
      for (const sheet of sheets)
        for (const row of sheet.rows) {
          if (!row.image?.bytes) continue;
          const staged = this.key(session, 'image/' + row.row);
          await this.storage.putStaging(staged, row.image.bytes);
          row.image = { ...row.image, bytes: undefined, staged };
        }
      if (session.state !== 'reading') return;
      session.sheets = sheets;
      session.originalFormulas = sheets.find((sheet) => sheet.kind === 'latex');
      session.review = {
        version: 0,
        formulas: formulaSources(sheets),
        ...(await this.cards.previewTeachingWorkbook(session.courseId, sheets)),
        skippedSheets,
      };
      if (session.state === 'reading') session.state = 'ready';
    } catch (error) {
      if (session.state !== 'cancelled') {
        session.state = 'failed';
        session.issues =
          error instanceof TeachingImportError
            ? error.issues
            : [{ code: 'workbookPreviewFailed' }];
      }
    } finally {
      if (session.state === 'cancelled' || session.state === 'failed')
        await this.clean(session);
      if (session.state === 'cancelled') this.active.delete(session.id);
      session.updatedAt = Date.now();
    }
  }

  status(courseId: string, employeeId: string, id: string) {
    const session = this.session(courseId, employeeId, id);
    return {
      state: session.state,
      review: session.review,
      issues: session.issues,
      saved: session.saved,
      saveUnconfirmed: session.unconfirmed ? true : undefined,
    };
  }

  async image(courseId: string, employeeId: string, id: string, row: number) {
    const session = this.session(courseId, employeeId, id);
    const image = session.sheets
      ?.find((sheet) => sheet.kind === 'image')
      ?.rows.find((candidate) => candidate.row === row)?.image;
    if (!image?.staged || !['ready', 'saving'].includes(session.state))
      throw new NotFoundException();
    return {
      bytes: await this.storage.getStaging(image.staged),
      extension: image.extension,
    };
  }

  async cancel(courseId: string, employeeId: string, id: string) {
    const session = this.session(courseId, employeeId, id);
    if (session.state === 'saving' || session.writes.size)
      throw new ConflictException('TEACHING_SHEET_CHANGED');
    const reading = session.state === 'reading';
    session.state = 'cancelled';
    if (!reading) {
      this.active.delete(id);
      await this.clean(session);
    }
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
    const session = this.session(courseId, employeeId, id);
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
    if (
      session.state !== 'ready' ||
      session.review !== previous ||
      previous.stamp !== review.stamp
    )
      throw new ConflictException('TEACHING_SHEET_CHANGED');
    session.overrides = overrides;
    session.sheets = sheets;
    session.review = {
      ...review,
      skippedSheets: previous.skippedSheets,
      version: version === undefined ? 0 : previous.version + 1,
      formulas: formulaSources(sheets, session.originalFormulas),
    };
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
    const session = this.session(courseId, employeeId, id);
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
    session.state = 'saving';
    const assets: string[] = [];
    let result: Awaited<
      ReturnType<TeachingCardsService['applyTransferWorkbook']>
    >;
    try {
      const images =
        session.sheets.find((sheet) => sheet.kind === 'image')?.rows ?? [];
      for (const row of images) {
        if (
          !selected.has('image:' + row.row) ||
          !row.image?.staged ||
          !row.image.asset
        )
          continue;
        // A preview binds the image name. Never replace an object that may have committed.
        if (session.unconfirmed?.assets.has(row.image.asset)) {
          const stored = await this.files.getImage(courseId, row.image.asset);
          if (!stored || transferHash(stored.bytes) !== row.image.hash)
            throw new WorkbookCommitUnconfirmed();
          continue;
        }
        const data = await this.storage.getStaging(row.image.staged);
        if (transferHash(data) !== row.image.hash)
          throw new TeachingImportError([
            {
              code: 'imageInvalid',
              sheet: 'Image References',
              cell: row.cells?.[3] ?? undefined,
            },
          ]);
        await this.files.stageReleaseImage(courseId, row.image.asset, data);
        assets.push(row.image.asset);
      }
      result = await this.cards.applyTransferWorkbook(
        courseId,
        session.sheets,
        picks,
        updatesOnly,
        employeeId,
        session.review.stamp,
        session.overrides,
      );
    } catch (error) {
      try {
        // A later reference sweep can reclaim orphans once the transaction settles.
        if (error instanceof WorkbookCommitUnconfirmed) {
          const pending = (session.unconfirmed ??= {
            assets: new Set<string>(),
            signatures: new Set<string>(),
          });
          pending.signatures.add(signature);
          for (const asset of assets) pending.assets.add(asset);
          throw error;
        }
        for (const asset of assets)
          await this.files.discardReleaseImage(courseId, asset);
        if (error instanceof HttpException) throw error;
        if (session.unconfirmed?.signatures.has(signature))
          throw new WorkbookCommitUnconfirmed();
        throw new TeachingImportError([{ code: 'workbookSaveFailed' }]);
      } finally {
        // A retry shares the reserved image names with this attempt.
        session.state = 'ready';
      }
    }
    const { saved, usedAssets } = result;
    session.unconfirmed = undefined;
    session.saved = saved;
    session.signature = signature;
    session.state = 'saved';
    session.sheets = undefined;
    session.originalFormulas = undefined;
    session.review = undefined;
    const retained = new Set(usedAssets);
    for (const asset of assets)
      if (!retained.has(asset))
        await this.files.discardReleaseImage(courseId, asset);
    await this.clean(session);
    return { saved };
  }
}
