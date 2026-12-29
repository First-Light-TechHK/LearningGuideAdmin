import { createHash, randomUUID } from 'node:crypto';
import { PortalProjectionService } from '../src/commerce-courses/portal-projection.service';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  connectionFor,
  createScratchDatabase,
  type ScratchDatabase,
} from './helpers/migration-db';

jest.setTimeout(120000);

const migration = '20261230210000_course_delivery_heads';
const source = 'migration-test';
const bootstrap = randomUUID();
type State = 'preparing' | 'apply' | 'cancel' | 'notify' | 'done' | 'cancelled';

describe('course delivery receipts across an existing database upgrade', () => {
  let db: ScratchDatabase;

  beforeEach(async () => {
    db = await createScratchDatabase();
    await db.applyMigrations({ before: migration });
  });

  afterEach(async () => {
    await db?.drop();
  });

  async function enable() {
    await db.client.query(
      `INSERT INTO "CourseSyncSource" (source, bootstrap, ready)
       VALUES ($1, $2, true)`,
      [source, bootstrap],
    );
  }

  async function head(course: string, revision: number, pending?: string) {
    await db.client.query(
      `INSERT INTO "CourseSyncHead" (course, revision, pending)
       VALUES ($1, $2, $3)`,
      [course, revision, pending ?? null],
    );
  }

  async function operation(
    state: State,
    items: [string, number][],
    options: {
      origin?: string;
      invalidDigest?: boolean;
      attempts?: number;
    } = {},
  ) {
    const id = randomUUID();
    const origin = options.origin ?? source;
    const changes = items.map(([courseId, revision]) => ({
      courseId,
      previous: revision - 1,
      revision,
    }));
    const body = JSON.stringify({
      source: origin,
      operationId: id,
      phase: 'apply',
      changes: changes.map((change) => ({ ...change, detail: null })),
    });
    const digest = options.invalidDigest
      ? 'invalid'
      : createHash('sha256').update(body).digest('hex');
    const launch = {
      eventType: 'COURSE_NEW_LAUNCH',
      eventKey: `course:${items[0][0]}:v1`,
    };
    await db.client.query(
      `INSERT INTO "CourseSyncOperation"
         (id, source, state, changes, body, digest, launch, attempts)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        id,
        origin,
        state,
        JSON.stringify(changes),
        state === 'apply' ? body : null,
        ['apply', 'done', 'notify'].includes(state) ? digest : null,
        state === 'notify' ? launch : null,
        options.attempts ?? 0,
      ],
    );
    return { operationId: id, digest };
  }

  // Compare every original field, including pending, due, attempts and body.
  async function snapshot() {
    const { rows } = await db.client.query<{
      heads: { course: string }[];
      operations: unknown;
      sources: unknown;
    }>(`SELECT
      ARRAY(SELECT to_jsonb(h) FROM "CourseSyncHead" h ORDER BY course) AS heads,
      ARRAY(SELECT to_jsonb(o) FROM "CourseSyncOperation" o ORDER BY id) AS operations,
      ARRAY(SELECT to_jsonb(s) FROM "CourseSyncSource" s) AS sources`);
    return rows[0];
  }

  async function upgrade(receipts: Record<string, string | null>) {
    const before = await snapshot();
    await db.applyMigrations({ only: migration });
    expect(await snapshot()).toEqual({
      ...before,
      heads: before.heads.map((row) => ({
        ...row,
        confirmed: receipts[row.course],
      })),
    });
  }

  async function rejectWithoutChanges() {
    const before = await snapshot();
    await expect(db.applyMigrations({ only: migration })).rejects.toThrow();
    await db.client.query('ROLLBACK');
    expect(await snapshot()).toEqual(before);
  }

  it('starts empty and enforces the receipt and reference constraints', async () => {
    await upgrade({});
    await head('seed', 0);
    await expect(head('unconfirmed', 1)).rejects.toMatchObject({
      code: '23514',
    });
    await expect(
      db.client.query(
        `INSERT INTO "CourseSyncHead" (course, revision, confirmed)
         VALUES ('missing', 1, $1)`,
        [randomUUID()],
      ),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('matches one batch by source, course and revision, never by recency', async () => {
    await enable();
    await head('a', 2);
    await head('b', 1);
    await head('c', 2);
    const batch = await operation('done', [
      ['a', 2],
      ['b', 1],
    ]);
    const other = await operation('done', [['c', 2]]);
    await operation('done', [['a', 1]]);
    await operation('done', [['a', 2]], { origin: 'retired' });
    await upgrade({
      a: batch.operationId,
      b: batch.operationId,
      c: other.operationId,
    });
    await expect(
      db.client.query(
        `UPDATE "CourseSyncHead" SET revision = 0 WHERE course = 'a'`,
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('rejects an absent valid receipt, then accepts the restored one', async () => {
    await enable();
    await head('a', 1);
    await head('b', 1);
    const valid = await operation('done', [['a', 1]]);
    await operation('done', [['b', 1]], { invalidDigest: true });
    await operation('done', [['b', 1]], { origin: 'retired' });
    await rejectWithoutChanges();
    const restored = await operation('done', [['b', 1]]);
    await upgrade({ a: valid.operationId, b: restored.operationId });
  });

  it('rejects competing acknowledgements until the ambiguity is resolved', async () => {
    await enable();
    await head('a', 1);
    const actual = await operation('done', [['a', 1]]);
    const duplicate = await operation('notify', [['a', 1]]);
    await rejectWithoutChanges();
    // Simulate an operator correcting the misattributed source on the old schema.
    await db.client.query(
      `UPDATE "CourseSyncOperation" SET source = 'retired' WHERE id = $1`,
      [duplicate.operationId],
    );
    await upgrade({ a: actual.operationId });
  });

  it('keeps the last delivery distinct from a retry, cancellation or first intent', async () => {
    await enable();
    await operation('cancelled', [['a', 1]]);
    const launch = await operation('notify', [['a', 1]], { attempts: 2 });
    const previous = await operation('done', [['b', 1]]);
    const retry = await operation('apply', [['a', 2]], { attempts: 3 });
    const cancel = await operation('cancel', [['b', 2]]);
    const first = await operation('preparing', [['c', 1]]);
    await head('a', 1, retry.operationId);
    await head('b', 1, cancel.operationId);
    await head('c', 0, first.operationId);
    await upgrade({ a: launch.operationId, b: previous.operationId, c: null });

    const reader = new PrismaService({ datasourceUrl: connectionFor(db.name) });
    try {
      const projection = new PortalProjectionService(reader);
      expect(await projection.deliveryHeads(source)).toEqual({
        source,
        bootstrap,
        ready: true,
        readyPending: false,
        heads: [
          {
            courseId: 'a',
            revision: 1,
            ...launch,
            pending: { ...retry, state: 'apply' },
          },
          {
            courseId: 'b',
            revision: 1,
            ...previous,
            pending: {
              operationId: cancel.operationId,
              state: 'cancel',
              digest: null,
            },
          },
          {
            courseId: 'c',
            revision: 0,
            operationId: null,
            digest: null,
            pending: {
              operationId: first.operationId,
              state: 'preparing',
              digest: null,
            },
          },
        ],
      });
    } finally {
      await reader.$disconnect();
    }
  });
});
