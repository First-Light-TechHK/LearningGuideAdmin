import { ConflictException, PayloadTooLargeException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { portalTransport } from '../backoffice/modules/portalIntegration';
import type { NotificationEventInput } from '../backoffice/modules/notification/events';
import { createPortalNotificationsClient } from '../backoffice/modules/notification/portalNotificationsClient';
import type { PrismaService } from '../prisma/prisma.service';
import { PortalProjectionService } from './portal-projection.service';

type Tx = Prisma.TransactionClient;
type Change = { courseId: string; previous: number; revision: number };
type Operation = {
  id: string;
  source: string;
  changes: Change[];
  state: 'preparing' | 'apply' | 'cancel' | 'notify' | 'done' | 'cancelled';
  body: string | null;
  digest: string | null;
  launch: NotificationEventInput | null;
};
type Write<T> = (tx: Tx) => Promise<T>;
type WriteOptions<T> = {
  timeout?: number;
  activation?: boolean;
  trialPointsOnly?: boolean;
  launch?: (result: T, tx: Tx) => Promise<NotificationEventInput | null>;
};

export function courseSyncSource() {
  const source = process.env.COURSE_SYNC_SOURCE?.trim();
  if (source && !/^[a-zA-Z0-9._:-]{1,96}$/.test(source))
    throw new Error('Invalid course sync source');
  return source;
}

function unavailable() {
  return new ServiceUnavailableException('Course sync acknowledgement unavailable');
}

export class CourseSyncPending extends ServiceUnavailableException {
  constructor(operationId: string) {
    super({ code: 'COURSE_SYNC_PENDING', operationId, message: 'Course change pending confirmation' });
  }
}

function digestOf(body: string) {
  return createHash('sha256').update(body).digest('hex');
}

// Digest covers exactly the bytes sent, including field order. A proxy 2xx or
// a receipt for a different operation, phase or source never releases a fence.
async function deliver(body: string, digest = digestOf(body)) {
  if (digest !== digestOf(body)) throw unavailable();
  const envelope = JSON.parse(body) as { source: string; operationId: string; phase: string };
  const send = portalTransport({
    disconnected: unavailable, unavailable, problem: unavailable,
  }, { syncDigest: digest });
  const receipt = await send('POST', '/course-sync', envelope);
  if (receipt.source !== envelope.source || receipt.operationId !== envelope.operationId ||
      receipt.phase !== envelope.phase || receipt.digest !== digest) throw unavailable();
}

function envelope(op: Pick<Operation, 'source' | 'id' | 'changes'>, phase: string) {
  const body = JSON.stringify({ source: op.source, operationId: op.id, phase, changes: op.changes });
  // Keep this limit aligned with the authenticated Portal route. Reject
  // before COMMIT so the receiver never waits for an undeliverable operation.
  if (Buffer.byteLength(body) > 32 * 1024 * 1024)
    throw new PayloadTooLargeException('Course sync batch exceeds 32 MiB');
  return body;
}

// Reserve the complete impact set in a short transaction. Readers on Portal
// still see the previous revision until the durable restriction is acknowledged.
async function prepare(db: PrismaService, source: string, ids: string[], seed: boolean) {
  return db.$transaction(async tx => {
    const [active] = await tx.$queryRaw<{ source: string; ready: boolean }[]>`
      SELECT source, ready FROM "CourseSyncSource" WHERE singleton`;
    // Only the initial import may create intents until ready is acknowledged.
    // A concurrent edit could otherwise strand a restarting receiver behind
    // an in-flight change that needs that receiver to come back first.
    if (active?.source !== source || (!seed && !active.ready)) throw unavailable();
    const keys = Prisma.join([...new Set(ids)].sort());
    await tx.$executeRaw`INSERT INTO "CourseSyncHead" (course)
      SELECT unnest(ARRAY[${keys}]::text[]) ORDER BY 1 ON CONFLICT DO NOTHING`;
    const rows = await tx.$queryRaw<{course: string; revision: number; pending: string | null}[]>`
      SELECT * FROM "CourseSyncHead" WHERE course IN (${keys}) ORDER BY course FOR UPDATE`;
    if (seed && rows.some(row => row.revision !== 0)) return null;
    if (rows.some(row => row.pending !== null))
      throw new ConflictException({ code: 'COURSE_SYNC_BUSY', message: 'Course change awaiting confirmation' });
    if (rows.some(({course}) => !course || course.length > 128)) throw unavailable();
    const id = randomUUID();
    const changes = rows.map(({ course, revision }) => ({
      courseId: course, previous: revision, revision: revision + 1,
    }));
    envelope({source,id,changes}, 'restrict');
    await tx.$executeRaw`INSERT INTO "CourseSyncOperation" (id, source, state, changes, due)
      VALUES (${id}::uuid,${source},'preparing',${JSON.stringify(changes)}::jsonb,
        clock_timestamp() + interval '30 seconds')`;
    await tx.$executeRaw`UPDATE "CourseSyncHead" SET pending=${id}::uuid WHERE course IN (${keys})`;
    return { source, id, changes };
  });
}

async function complete(db: PrismaService, op: Operation, phase: 'apply' | 'cancel') {
  return db.$transaction(async tx => {
    const claimed = await tx.$executeRaw`UPDATE "CourseSyncOperation"
      SET state=CASE WHEN state='cancel' THEN 'cancelled'
        WHEN launch IS NULL THEN 'done' ELSE 'notify' END, due=clock_timestamp(), body=NULL
      WHERE id=${op.id}::uuid AND state=${phase}`;
    if (!claimed) return;
    for (const delta of op.changes) {
      const updated = await tx.$executeRaw`UPDATE "CourseSyncHead"
        SET revision=${phase === 'apply' ? delta.revision : delta.previous},
            confirmed=CASE WHEN ${phase}='apply' THEN ${op.id}::uuid ELSE confirmed END,
            pending=NULL
        WHERE course=${delta.courseId} AND pending=${op.id}::uuid AND revision=${delta.previous}`;
      if (!updated) throw unavailable();
    }
  });
}

async function resume(db: PrismaService, op: Operation) {
  if (op.state === 'apply') {
    if (!op.body || !op.digest) throw unavailable();
    await deliver(op.body, op.digest);
    await complete(db, op, 'apply');
  } else if (op.state === 'cancel') {
    await deliver(envelope(op, 'cancel'));
    await complete(db, op, 'cancel');
  } else if (op.state === 'notify') {
    // The notification API owns idempotency by course + first live version.
    if (!op.launch) throw unavailable();
    const receipt = await createPortalNotificationsClient().send('POST', '/events', { ...op.launch });
    if (receipt.ok !== true) throw unavailable();
    await db.$executeRaw`UPDATE "CourseSyncOperation" SET state='done',launch=NULL
      WHERE id=${op.id}::uuid AND state='notify'`;
  }
}

async function mutate<T>(db: PrismaService, source: string, ids: string[], write: Write<T>, options: WriteOptions<T>, seed = false) {
  const intent = await prepare(db, source, ids, seed);
  if (!intent) throw new ConflictException('Course already synchronized');
  let result: T;
  let event: Operation;
  try {
    await deliver(envelope(intent, 'restrict'));
    ({ result, event } = await db.$transaction(async tx => {
      // A recovering instance can cancel an abandoned intent. Holding this row
      // serializes cancellation with COMMIT, even after a lost COMMIT reply.
      const [held] = await tx.$queryRaw<{id:string}[]>`
        SELECT id FROM "CourseSyncOperation" WHERE id=${intent.id}::uuid
          AND state='preparing' FOR UPDATE`;
      if (!held) throw unavailable();
      await tx.$queryRaw`SELECT set_config('lg.course_sync',${intent.id},true)`;
      const result = await write(tx);
      const projection = new PortalProjectionService(db);
      const changes = [];
      for (const change of intent.changes) {
        const detail = await projection.getDeliveryCourse(change.courseId, tx);
        if (detail) {
          const ids = detail.sections.flatMap(s => s.lessons.map(l => l.id.trim()));
          if (!detail.publishedVersionId.trim() || ids.includes('') ||
              new Set(ids).size !== ids.length || ids.length !== detail.lessonCount) throw unavailable();
        }
        changes.push({ ...change, detail });
      }
      const body = envelope({ ...intent, changes }, 'apply');
      const digest = digestOf(body);
      const launch = await options.launch?.(result, tx) ?? null;
      await tx.$executeRaw`UPDATE "CourseSyncOperation" SET state='apply',
        body=${body}, digest=${digest}, launch=${launch ? JSON.stringify(launch) : null}::jsonb,
        due=clock_timestamp()+interval '15 seconds' WHERE id=${intent.id}::uuid`;
      return { result, event: { ...intent, state: 'apply' as const, body, digest, launch } };
    }, { timeout: options.timeout ?? 30000 }));
  } catch (error) {
    const [op] = await db.$queryRaw<Operation[]>`UPDATE "CourseSyncOperation"
      SET state='cancel', due=clock_timestamp()+interval '15 seconds'
      WHERE id=${intent.id}::uuid AND state='preparing' RETURNING *`.catch(() => []);
    if (!op) throw new CourseSyncPending(intent.id);
    await resume(db, op).catch(() => undefined); // Durable cancellation remains due.
    throw error;
  }
  try {
    await resume(db, event);
  } catch {
    throw new CourseSyncPending(intent.id);
  }
  return result;
}

export async function courseMutation<T>(
  db: PrismaService, id: string, write: Write<T>, options: WriteOptions<T> = {},
): Promise<T> {
  const source = courseSyncSource();
  if (source && (options.activation || await db.commerceCourse.findFirst({
    where: {
      id, archivedAt: null, liveStatus: { in: ['ONLINE','HIDDEN'] }, liveVersionId: { not: null },
      ...(options.trialPointsOnly ? { trialEnabled: true } : {}),
    },
    select: { id: true },
  }))) return mutate(db, source, [id], write, options);
  // A concurrent transition to live is guarded by the DB triggers.
  return db.$transaction(write, options.timeout ? { timeout: options.timeout } : undefined);
}

// A shared category is one operation. The guard also checks the actual set
// at mutation time; an intervening publish cannot be silently missed.
export async function categoryMutation<T>(db: PrismaService, id: string, write: Write<T>) {
  const source = courseSyncSource();
  if (!source) return db.$transaction(write);
  const rows = await db.$queryRaw<{id:string}[]>`SELECT c.id FROM "CommerceCourse" c
    JOIN "CourseVersion" v ON v.id=c."liveVersionId" AND v."courseId"=c.id
    WHERE c."archivedAt" IS NULL AND c."liveStatus" IN ('ONLINE','HIDDEN')
    AND (CASE WHEN v."snapshotData" #> '{course,categoryId}' IS NULL THEN c."categoryId"
      ELSE v."snapshotData" #>> '{course,categoryId}' END) = ${id}`;
  return rows.length ? mutate(db, source, rows.map(row => row.id), write, { }) : db.$transaction(write);
}

export async function initializeCourseSync(db: PrismaService, source: string) {
  await db.$transaction(async tx => {
    const created = await tx.$executeRaw`INSERT INTO "CourseSyncSource" (source,bootstrap)
      VALUES (${source},gen_random_uuid()) ON CONFLICT DO NOTHING`;
    if (!created) {
      const [row] = await tx.$queryRaw<{source:string}[]>`SELECT source FROM "CourseSyncSource" WHERE singleton`;
      if (row?.source !== source) throw new Error('Course sync source mismatch');
      return;
    }
    // Fence pre-cutover writers just once. No HTTP or per-course projection here.
    await tx.$executeRaw`LOCK TABLE "CommerceCourse","CourseCatalogueEntry","CourseVersion",
      "CourseMediaAsset","TrialSetting","LearningPoint","Lesson" IN SHARE MODE`;
    await tx.$executeRaw`INSERT INTO "CourseSyncHead" (course)
      SELECT id FROM "CommerceCourse" WHERE "liveVersionId" IS NOT NULL OR "archivedAt" IS NOT NULL`;
  });
}

// One bounded unit per claim. Attempts are interchangeable because the wire
// payload is immutable, the receiver is idempotent and completion checks state.
export async function relayCourseSync(db: PrismaService, source: string, accepting = () => true) {
  if (!accepting()) return false;
  const [op] = await db.$queryRaw<Operation[]>`WITH due AS (
    SELECT id FROM "CourseSyncOperation" WHERE source=${source}
      AND state NOT IN ('done','cancelled') AND due<=clock_timestamp()
      ORDER BY due,id LIMIT 1 FOR UPDATE SKIP LOCKED)
    UPDATE "CourseSyncOperation" o SET
      state=CASE WHEN state='preparing' THEN 'cancel' ELSE state END,
      attempts=attempts+1, due=clock_timestamp()+
        LEAST(300,15*(1 << LEAST(5,attempts))) * interval '1 second'
    FROM due WHERE o.id=due.id RETURNING o.*`;
  if (op) {
    await resume(db, op);
    return true;
  }
  const [config] = await db.$queryRaw<{bootstrap:string;ready:boolean}[]>`
    SELECT bootstrap, ready FROM "CourseSyncSource" WHERE source=${source}`;
  if (!config || config.ready || !accepting()) return false;
  const [head] = await db.$queryRaw<{course:string}[]>`
    SELECT course FROM "CourseSyncHead" WHERE revision=0 AND pending IS NULL ORDER BY course LIMIT 1`;
  if (head && accepting()) {
    await mutate(db, source, [head.course], async tx => {
      // Pin the publication while seeding this course, never across delivery.
      await tx.$queryRaw`SELECT id FROM "CommerceCourse" WHERE id=${head.course} FOR SHARE`;
    }, {}, true);
    return true;
  }
  const [pending] = await db.$queryRaw<{course:string}[]>`
    SELECT course FROM "CourseSyncHead" WHERE revision=0 OR pending IS NOT NULL LIMIT 1`;
  if (!pending && accepting()) {
    await deliver(envelope({ id: config.bootstrap, source, changes: [] }, 'ready'));
    await db.$executeRaw`UPDATE "CourseSyncSource" SET ready=true WHERE source=${source}`;
  }
  return false;
}
