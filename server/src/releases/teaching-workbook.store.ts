import {
  Injectable,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  TeachingImportError,
  type TeachingImportIssue,
} from './teaching-import-issues';
import type { WorkbookKind } from './teaching-import-files';

export type UploadOwner = { id: string; courseId: string; employeeId: string };
export type UploadStart = UploadOwner & {
  bytes: number;
  kinds: WorkbookKind[];
};
export type Chunk = {
  part: number;
  bytes: number;
  digest: string;
  object: string;
};
export type Upload = UploadStart & {
  state:
    | 'uploading'
    | 'waiting'
    | 'reading'
    | 'ready'
    | 'saving'
    | 'saved'
    | 'failed'
    | 'cancelled';
  revision: number;
  readAttempts: number;
  document: string | null;
  digest: string | null;
  issues: TeachingImportIssue[] | null;
  unconfirmed: boolean;
  signature: string | null;
  saved: number | null;
};
export type Update = Pick<Upload, 'state'> &
  Partial<
    Pick<
      Upload,
      'document' | 'digest' | 'issues' | 'signature' | 'saved' | 'unconfirmed'
    >
  >;
export class StaleWorkbook extends ConflictException {}
export const changed = () => new StaleWorkbook('TEACHING_SHEET_CHANGED');
const expired = () =>
  new TeachingImportError([{ code: 'workbookSessionExpired' }]);

@Injectable()
export class TeachingWorkbookStore {
  constructor(private readonly db: PrismaService) {}
  async create(s: UploadStart) {
    await this.db.$transaction(async (tx) => {
      // Only admission, never object transfers, shares this lock.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(719305,1)`;
      const [capacity] = await tx.$queryRaw<
        { busy: boolean }[]
      >`SELECT count(*)>=12 AS busy FROM "TeachingWorkbookUpload"
       WHERE "courseId" IS NOT NULL AND "expiresAt">clock_timestamp() AND state NOT IN ('failed','saved','cancelled')`;
      if (capacity.busy)
        throw new ServiceUnavailableException('TEACHING_TRANSFER_BUSY');
      await tx.$executeRaw`INSERT INTO "TeachingWorkbookUpload"(id,"courseId","employeeId",bytes,kinds)
       VALUES(${s.id},${s.courseId},${s.employeeId},${s.bytes},${s.kinds}::text[])`;
    });
  }
  async get(owner: UploadOwner) {
    // A failed worker cannot keep its lease alive through client polling.
    const [s] = await this.db.$queryRaw<
      Upload[]
    >`UPDATE "TeachingWorkbookUpload" SET
     "expiresAt"=clock_timestamp()+interval '1 hour',
     state=CASE WHEN state='saving' AND "leaseUntil"<=now() THEN 'ready' ELSE state END,
     unconfirmed=CASE WHEN state='saving' AND "leaseUntil"<=now() THEN true ELSE unconfirmed END,
     revision=revision+CASE WHEN state='saving' AND "leaseUntil"<=now() THEN 1 ELSE 0 END,
     "leaseUntil"=CASE WHEN state='saving' AND "leaseUntil"<=now() THEN NULL ELSE "leaseUntil" END
     WHERE id=${owner.id} AND "courseId"=${owner.courseId} AND "employeeId"=${owner.employeeId}
       AND state<>'cancelled' AND "expiresAt">clock_timestamp() RETURNING *`;
    if (!s) throw expired();
    return s;
  }
  async change(s: Upload, u: Update, tx: Prisma.TransactionClient = this.db) {
    const [row] = await tx.$queryRaw<
      Upload[]
    >`UPDATE "TeachingWorkbookUpload" SET
     state=${u.state},revision=revision+1,"expiresAt"=clock_timestamp()+interval '1 hour',
     "leaseUntil"=CASE WHEN ${u.state}='saving' THEN clock_timestamp()+interval '2 minutes' END,
     document=${u.document === undefined ? s.document : u.document},digest=${u.digest === undefined ? s.digest : u.digest},
     unconfirmed=${u.unconfirmed ?? s.unconfirmed},issues=${u.issues ? JSON.stringify(u.issues) : null}::jsonb,
     saved=${u.saved ?? null}::int,signature=${u.signature ?? null}
     WHERE id=${s.id} AND "courseId"=${s.courseId} AND "employeeId"=${s.employeeId}
       AND state=${s.state} AND revision=${s.revision} AND "expiresAt">clock_timestamp()
       AND ("leaseUntil" IS NULL OR "leaseUntil">clock_timestamp() OR ${u.state}='cancelled')
       AND (${u.state}<>'cancelled' OR NOT EXISTS (
          SELECT FROM "TeachingWorkbookChunk" WHERE upload=${s.id} AND "writeUntil">clock_timestamp()))
     RETURNING *`;
    if (!row) throw changed();
    return row;
  }
  async parts(id: string) {
    return this.db.$queryRaw<
      Chunk[]
    >`SELECT part,bytes,digest,object FROM "TeachingWorkbookChunk"
     WHERE upload=${id} AND "writeUntil" IS NULL ORDER BY part`;
  }
  async reserve(s: Upload, c: Chunk) {
    await this.db.$transaction(async (tx) => {
      // Serialize reservations only with this upload's cancellation/finish.
      // Bumping revision forces a stale same-row cancellation to recheck.
      const alive =
        await tx.$executeRaw`UPDATE "TeachingWorkbookUpload" SET revision=revision+1
       WHERE id=${s.id} AND "courseId"=${s.courseId} AND "employeeId"=${s.employeeId}
       AND state='uploading' AND "expiresAt">clock_timestamp()`;
      if (alive !== 1) throw changed();
      const owned =
        await tx.$executeRaw`INSERT INTO "TeachingWorkbookChunk"(upload,part,bytes,digest,object,"writeUntil")
       VALUES (${s.id},${c.part},${c.bytes},${c.digest},${c.object},clock_timestamp()+interval '2 minutes')
       ON CONFLICT (upload,part) DO UPDATE SET bytes=excluded.bytes,object=excluded.object,
         digest=excluded.digest,"writeUntil"=excluded."writeUntil"
       WHERE "TeachingWorkbookChunk"."writeUntil"<=clock_timestamp()`;
      if (owned !== 1) throw changed();
    });
  }
  async settle(s: Upload, c: Chunk, ok: boolean) {
    if (!ok) {
      await this.db
        .$executeRaw`DELETE FROM "TeachingWorkbookChunk" WHERE upload=${s.id} AND part=${c.part}
         AND object=${c.object} AND "writeUntil" IS NOT NULL`;
      return;
    }
    const done = await this.db
      .$executeRaw`UPDATE "TeachingWorkbookChunk" SET "writeUntil"=NULL
     WHERE upload=${s.id} AND part=${c.part} AND object=${c.object} AND "writeUntil">clock_timestamp()
       AND EXISTS(SELECT FROM "TeachingWorkbookUpload" WHERE id=${s.id} AND state='uploading'
         AND "courseId"=${s.courseId} AND "expiresAt">clock_timestamp())`;
    if (done !== 1) throw changed();
  }
  async assertReading(s: Upload) {
    const rows = await this.db.$queryRaw<
      { id: string }[]
    >`SELECT id FROM "TeachingWorkbookUpload"
      WHERE id=${s.id} AND state='reading' AND revision=${s.revision} AND "courseId"=${s.courseId}
      AND "leaseUntil">clock_timestamp() AND "expiresAt">clock_timestamp()`;
    if (!rows.length) throw changed();
  }
  async claim(): Promise<Upload | undefined> {
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(719305,2)`;
      const [s] = await tx.$queryRaw<
        Upload[]
      >`UPDATE "TeachingWorkbookUpload" SET
         state='reading',"readAttempts"="readAttempts"+1,revision=revision+1,"leaseUntil"=clock_timestamp()+interval '2 minutes',
         "expiresAt"=clock_timestamp()+interval '1 hour'
       WHERE id=(
         SELECT id FROM "TeachingWorkbookUpload" WHERE "courseId" IS NOT NULL AND "expiresAt">clock_timestamp()
           AND (state='waiting' OR (state='reading' AND "leaseUntil"<=clock_timestamp()))
           AND NOT EXISTS (SELECT FROM "TeachingWorkbookUpload" WHERE state='reading' AND "leaseUntil">clock_timestamp())
         ORDER BY "createdAt",id LIMIT 1 FOR UPDATE SKIP LOCKED
       ) RETURNING *`;
      return s;
    });
  }
  async returnUnstarted(s: Upload) {
    // Only an unconsumed claim can be handed back. A successor or cancellation wins.
    await this.db.$executeRaw`UPDATE "TeachingWorkbookUpload"
       SET state='waiting',"leaseUntil"=NULL,"readAttempts"="readAttempts"-1,revision=revision+1
       WHERE id=${s.id} AND "courseId"=${s.courseId} AND "employeeId"=${s.employeeId}
         AND state='reading' AND revision=${s.revision} AND "readAttempts">0
         AND "expiresAt">clock_timestamp()`;
  }

  async expired() {
    return this.db.$queryRaw<
      { id: string }[]
    >`SELECT id FROM "TeachingWorkbookUpload"
     WHERE "expiresAt"<=clock_timestamp() OR "courseId" IS NULL ORDER BY "expiresAt" LIMIT 32 FOR UPDATE SKIP LOCKED`;
  }
  async forget(id: string) {
    await this.db
      .$executeRaw`DELETE FROM "TeachingWorkbookUpload" WHERE id=${id}
      AND ("expiresAt"<=clock_timestamp() OR "courseId" IS NULL)`;
  }
}
