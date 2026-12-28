import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrismaService } from '../prisma/prisma.service';
import { CourseAuthoringService } from './course-authoring.service';
import { MediaUploadService } from './media-upload.service';
import { CourseStorageService } from './storage.service';
import type { CommerceCourseConfig } from './commerce.config';

const url = process.env.DATABASE_URL;
if (!url && process.env.CI === 'true')
  throw new Error('DATABASE_URL is required');
const describeDb = url ? describe : describe.skip;

describeDb('media upload handoff across two PostgreSQL clients', () => {
  const course = randomUUID();
  const owner = randomUUID();
  const bytes = Buffer.concat([
    Buffer.from('000000186674797069736f6d', 'hex'),
    Buffer.alloc(12),
  ]);
  const input = { fileName: 'lesson.mp4', bytesTotal: bytes.length };
  const db = new PrismaService({ datasourceUrl: url });
  const other = new PrismaService({ datasourceUrl: url });
  let root: string;
  let a: MediaUploadService;
  let b: MediaUploadService;
  let storage: CourseStorageService;
  let secondStore: CourseStorageService;
  let author: CourseAuthoringService;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'media-handoff-'));
    const config = {
      mediaRoot: join(root, 'media'),
      packageStagingRoot: join(root, 'staging'),
      maxVideoBytes: 10 * 1024 * 1024,
    } as CommerceCourseConfig;
    const service = (client: PrismaService, store: CourseStorageService) =>
      new MediaUploadService(
        new CourseAuthoringService(client, store, config),
        store,
        config,
        client,
      );
    storage = new CourseStorageService(config);
    author = new CourseAuthoringService(db, storage, config);
    a = new MediaUploadService(author, storage, config, db);
    secondStore = new CourseStorageService(config);
    b = service(other, secondStore);
    await db.commerceCourse.create({
      data: {
        id: course,
        code: course,
        slug: course,
        learningMode: 'VIDEO_AND_TEXT',
        learningLanguages: ['en-GB'],
      },
    });
  });
  afterAll(async () => {
    try {
      await db.commerceCourse.deleteMany({ where: { id: course } });
    } finally {
      await Promise.all([a?.onModuleDestroy(), b?.onModuleDestroy()]);
      await Promise.all([db.$disconnect(), other.$disconnect()]);
      if (root) await rm(root, { recursive: true, force: true });
    }
  });

  it('resumes on another instance and publishes one asset for concurrent completion', async () => {
    const total = MediaUploadService.CHUNK_BYTES + bytes.length;
    const { sessionId: id } = await a.createSession(
      course,
      { ...input, bytesTotal: total },
      owner,
    );
    const first = Buffer.alloc(MediaUploadService.CHUNK_BYTES);
    bytes.copy(first);
    await a.appendChunk(course, id, 0, first, owner);
    expect((await b.status(course, id, owner)).chunkIndices).toEqual([0]);
    await expect(b.complete(course, id, owner)).rejects.toMatchObject({
      response: { code: 'UPLOAD_INCOMPLETE' },
    });
    await b.appendChunk(course, id, 1, bytes, owner);
    const [ack, replayed] = await Promise.all([
      a.complete(course, id, owner),
      b.complete(course, id, owner),
    ]);
    expect(ack).toEqual(replayed);
    expect(await b.complete(course, id, owner)).toEqual(ack);
    await expect(b.complete(course, id, 'other')).rejects.toMatchObject({
      response: { code: 'UPLOAD_SESSION_NOT_FOUND' },
    });
    expect(
      await db.courseMediaAsset.count({ where: { courseId: course } }),
    ).toBe(1);
    const asset = await db.courseMediaAsset.findUniqueOrThrow({
      where: { id: ack.id },
    });
    expect(
      (await storage.getMedia(asset.storageKey)).equals(
        Buffer.concat([first, bytes]),
      ),
    ).toBe(true);
  });
  const missing = { response: { code: 'UPLOAD_SESSION_NOT_FOUND' } };

  it('merges concurrent chunk indices, counts replacements once and only cancels for the owner', async () => {
    const total = MediaUploadService.CHUNK_BYTES + bytes.length;
    const { sessionId: id } = await a.createSession(
      course,
      { ...input, bytesTotal: total },
      owner,
    );
    const first = Buffer.alloc(MediaUploadService.CHUNK_BYTES);
    bytes.copy(first);
    await Promise.all([
      a.appendChunk(course, id, 0, first, owner),
      b.appendChunk(course, id, 1, bytes, owner),
    ]);
    await b.appendChunk(course, id, 1, bytes, owner);
    await b.cancel(course, id, 'someone-else');
    await b.cancel('other-course', id, owner);
    await expect(
      b.appendChunk(course, id, 1, bytes, 'other'),
    ).rejects.toMatchObject(missing);
    expect(await a.status(course, id, owner)).toMatchObject({
      bytesReceived: total,
      chunkIndices: [0, 1],
      progress: 99,
    });
    await b.cancel(course, id, owner);
    await b.cancel(course, id, owner);
    await expect(a.status(course, id, owner)).rejects.toMatchObject(missing);
    await expect(a.complete(course, id, owner)).rejects.toMatchObject(missing);
    expect(await storage.hasStaging('media-session-' + id)).toBe(false);
  });

  it('does not publish a late PUT after another instance cancels', async () => {
    const { sessionId: id } = await a.createSession(course, input, owner);
    const put = storage.putStaging.bind(storage);
    let lateKey = '';
    jest
      .spyOn(storage, 'putStaging')
      .mockImplementationOnce(async (key, data) => {
        lateKey = key;
        await b.cancel(course, id, owner);
        await put(key, data);
      });
    await expect(
      a.appendChunk(course, id, 0, bytes, owner),
    ).rejects.toMatchObject(missing);
    expect(await storage.hasStaging(lateKey)).toBe(false);
    await expect(b.status(course, id, owner)).rejects.toMatchObject(missing);
  });

  it('sweeps a landed late chunk while cancellation still has an unresolved writer', async () => {
    const { sessionId: id } = await a.createSession(course, input, owner);
    const control = await a.createSession(course, input, 'control-owner');
    await a.appendChunk(course, control.sessionId, 0, bytes, 'control-owner');
    const controlBefore = await other.mediaUploadSession.findUniqueOrThrow({
      where: { id: control.sessionId },
    });
    const put = storage.putStaging.bind(storage);
    jest.spyOn(storage, 'putStaging').mockImplementationOnce(async (key, data) => {
      const cancelled = await b.cancel(course, id, owner);
      await put(key, data);
      expect(await secondStore.hasStaging(key)).toBe(true);

      // The request has not resumed to run its compensation. A separate
      // worker must be able to remove the object on its own.
      await b.purgeExpired();
      expect(await secondStore.hasStaging(key)).toBe(false);
      expect(cancelled).toEqual({ cancelled: true, cleanupConfirmed: false });
    });
    await expect(a.appendChunk(course, id, 0, bytes, owner)).rejects.toMatchObject(missing);
    expect(await b.cancel(course, id, owner)).toEqual({
      cancelled: true,
      cleanupConfirmed: true,
    });
    await expect(b.complete(course, id, owner)).rejects.toMatchObject(missing);
    expect(await other.mediaUploadSession.findUniqueOrThrow({
      where: { id: control.sessionId },
    })).toEqual(controlBefore);
    expect(await secondStore.getStaging(controlBefore.chunkKeys[0])).toEqual(bytes);
  });

  it('keeps an expired manifest until a late chunk writer can be swept safely', async () => {
    const { sessionId: id } = await a.createSession(course, input, owner);
    const epoch = new Date(0);
    const expire = (extra = {}) => other.mediaUploadSession.update({
      where: { id },
      data: { expiresAt: epoch, ...extra },
    });
    const put = storage.putStaging.bind(storage);
    jest.spyOn(storage, 'putStaging').mockImplementationOnce(async (key, data) => {
      await expire();
      await b.purgeExpired();
      await put(key, data);
      expect(await secondStore.hasStaging(key)).toBe(true);

      // Advance the cleanup job without waiting for the minute tick.
      expect(await other.mediaUploadSession.findUnique({ where: { id } }))
        .toMatchObject({ phase: 'CLEANING' });
      await expire();
      await b.purgeExpired();
      expect(await secondStore.hasStaging(key)).toBe(false);
      await expect(b.status(course, id, owner)).rejects.toMatchObject(missing);

      await expire({ stagingWriteUntil: epoch });
      await b.purgeExpired();
      expect(await other.mediaUploadSession.count({ where: { id } })).toBe(0);
    });
    await expect(a.appendChunk(course, id, 0, bytes, owner)).rejects.toMatchObject(missing);
  });

  it('reaps a late orphan after its manifest is gone and preserves other namespaces', async () => {
    const { sessionId: retired } = await a.createSession(course, input, owner);
    const { sessionId: active } = await a.createSession(course, input, 'other-owner');
    await a.appendChunk(course, active, 0, bytes, 'other-owner');
    const control = await other.mediaUploadSession.findUniqueOrThrow({
      where: { id: active },
    });

    await db.mediaUploadSession.update({
      where: { id: retired },
      data: { expiresAt: new Date(0) },
    });
    await a.purgeExpired();
    expect(await db.mediaUploadSession.count({ where: { id: retired } })).toBe(0);

    const orphan = storage.stagingKey('media-session-' + retired, 'chunk/late-writer');
    const unrelated = storage.stagingKey('media-session-' + retired + '-control', 'keep');
    const packageObject = storage.stagingKey('package-control', 'keep');
    for (const key of [orphan, unrelated, packageObject]) {
      await storage.putStaging(key, bytes);
    }

    // A failed membership check must not be interpreted as an absent row.
    const failedRead = new Error('synthetic PostgreSQL membership read failure');
    const findMany = other.mediaUploadSession.findMany.bind(other.mediaUploadSession);
    const query = jest.spyOn(other.mediaUploadSession, 'findMany')
      .mockImplementationOnce(findMany)
      .mockRejectedValueOnce(failedRead);
    try {
      await expect(b.purgeExpired()).rejects.toBe(failedRead);
      expect(await secondStore.getStaging(orphan)).toEqual(bytes);
    } finally {
      query.mockRestore();
    }

    // The originating request has exited without compensating its late PUT.
    await b.purgeExpired();
    expect(await secondStore.hasStaging(orphan)).toBe(false);
    for (const key of [control.chunkKeys[0], unrelated, packageObject]) {
      expect(await secondStore.getStaging(key)).toEqual(bytes);
    }
    expect(await other.mediaUploadSession.findUniqueOrThrow({
      where: { id: active },
    })).toEqual(control);
  });

  it('reopens only the missing chunk before retrying completion on another instance', async () => {
    const first = Buffer.alloc(MediaUploadService.CHUNK_BYTES);
    bytes.copy(first);
    const { sessionId: id } = await a.createSession(
      course, { ...input, bytesTotal: first.length + bytes.length }, owner,
    );
    await a.appendChunk(course, id, 0, first, owner);
    await a.appendChunk(course, id, 1, bytes, owner);
    const before = await other.mediaUploadSession.findUniqueOrThrow({ where: { id } });
    const count = await other.courseMediaAsset.count({ where: { courseId: course } });
    await storage.removeStaging(before.chunkKeys[1]);

    await expect(b.complete(course, id, owner)).rejects.toMatchObject({
      response: { code: 'UPLOAD_INCOMPLETE' },
    });
    expect(await a.status(course, id, owner)).toMatchObject({
      phase: 'UPLOADING',
      chunkIndices: [0],
      bytesReceived: first.length,
    });
    const retained = await secondStore.getStaging(before.chunkKeys[0]);
    expect(Buffer.isBuffer(retained)).toBe(true);
    expect(retained.equals(first)).toBe(true);
    expect(await other.courseMediaAsset.count({ where: { courseId: course } })).toBe(count);
    await expect(b.appendChunk(course, id, 1, bytes, 'foreign')).rejects.toMatchObject(missing);

    await b.appendChunk(course, id, 1, bytes, owner);
    const [ack, repeat] = await Promise.all([
      a.complete(course, id, owner),
      b.complete(course, id, owner),
    ]);
    expect(repeat).toEqual(ack);
    const asset = await other.courseMediaAsset.findUniqueOrThrow({ where: { id: ack.id } });
    const published = await secondStore.getMedia(asset.storageKey);
    expect(Buffer.isBuffer(published)).toBe(true);
    expect(published.equals(Buffer.concat([first, bytes]))).toBe(true);
    expect(await other.courseMediaAsset.count({ where: { courseId: course } })).toBe(count + 1);
  });

  it('keeps claimed bytes immutable during another worker’s cancellation or retry', async () => {
    const { sessionId: id } = await a.createSession(course, input, owner);
    await b.appendChunk(course, id, 0, bytes, owner);
    const read = storage.getStaging.bind(storage);
    jest.spyOn(storage, 'getStaging').mockImplementationOnce(async (key) => {
      expect((await b.status(course, id, owner)).phase).toBe('PROCESSING');
      await b.cancel(course, id, owner);
      await expect(
        b.appendChunk(course, id, 0, Buffer.alloc(bytes.length), owner),
      ).rejects.toMatchObject({ response: { code: 'UPLOAD_NOT_ACTIVE' } });
      return read(key);
    });
    const asset = await a.complete(course, id, owner);
    expect(await b.complete(course, id, owner)).toEqual(asset);
  });

  it('expires sessions and retries failed staging cleanup without reopening them', async () => {
    const { sessionId: id } = await a.createSession(course, input, owner);
    await b.appendChunk(course, id, 0, bytes, owner);
    await db.mediaUploadSession.update({
      where: { id },
      data: { expiresAt: new Date(0) },
    });
    jest
      .spyOn(storage, 'clearMediaUploadStaging')
      .mockRejectedValueOnce(new Error('simulated partial delete'));
    await expect(a.status(course, id, owner)).rejects.toMatchObject(missing);
    await expect(
      b.appendChunk(course, id, 0, bytes, owner),
    ).rejects.toMatchObject(missing);
    expect(await storage.hasStaging('media-session-' + id)).toBe(true);
    await db.mediaUploadSession.update({
      where: { id },
      data: { expiresAt: new Date(0) },
    });
    await expect(b.status(course, id, owner)).rejects.toMatchObject(missing);
    expect(await storage.hasStaging('media-session-' + id)).toBe(false);
    expect(await db.mediaUploadSession.count({ where: { id } })).toBe(0);
  });
  it('fences a paused writer after repeated handoff, keeps the winning bytes, and replays only for the owner', async () => {
    const { sessionId: id } = await a.createSession(course, input, owner);
    await a.appendChunk(course, id, 0, bytes, owner);
    let winner = '';
    let obsolete = '';
    let alsoObsolete = '';
    const secondPut = secondStore.putMedia.bind(secondStore);
    jest
      .spyOn(secondStore, 'putMedia')
      .mockImplementationOnce(async (key, body) => {
        alsoObsolete = key;
        await db.mediaUploadSession.update({
          where: { id },
          data: { leaseUntil: new Date(0) },
        });
        winner = (await a.complete(course, id, owner)).id;
        await secondPut(key, body);
      });
    const put = storage.putMedia.bind(storage);
    const originalCount = await db.courseMediaAsset.count({
      where: { courseId: course },
    });
    jest
      .spyOn(storage, 'putMedia')
      .mockImplementationOnce(async (key, body) => {
        obsolete = key;
        // A pauses inside the final PUT. Advance only this fixture's lease.
        await db.mediaUploadSession.update({
          where: { id },
          data: { leaseUntil: new Date(0) },
        });
        await expect(b.complete(course, id, 'other')).rejects.toMatchObject(
          missing,
        );
        expect((await b.complete(course, id, owner)).id).toBe(winner);
        // Delay the old write until after B has already completed cleanup.
        await put(key, body);
      });
    const stale = await a.complete(course, id, owner);
    expect(stale.id).toBe(winner);
    expect((await a.complete(course, id, owner)).id).toBe(winner);
    expect((await b.complete(course, id, owner)).id).toBe(winner);
    await expect(a.complete(course, id, 'different')).rejects.toMatchObject(
      missing,
    );
    await expect(b.complete('other-course', id, owner)).rejects.toMatchObject(
      missing,
    );
    expect(
      await db.courseMediaAsset.count({ where: { courseId: course } }),
    ).toBe(originalCount + 1);
    const asset = await db.courseMediaAsset.findUniqueOrThrow({
      where: { id: winner },
    });
    expect(new Set([asset.storageKey, obsolete, alsoObsolete]).size).toBe(3);
    expect(alsoObsolete).not.toBe('');
    expect(await storage.hasMedia(alsoObsolete)).toBe(false);
    expect(asset.storageKey).toBe(storage.mediaUploadKey(id, winner, 'mp4'));
    expect(await storage.hasMedia(obsolete)).toBe(false);
    expect(await storage.getMedia(asset.storageKey)).toEqual(bytes);
    await db.mediaUploadSession.update({
      where: { id },
      data: { expiresAt: new Date(0) },
    });
    await expect(a.status(course, id, owner)).rejects.toMatchObject(missing);
    expect(await storage.getMedia(asset.storageKey)).toEqual(bytes);
    expect(await db.mediaUploadSession.count({ where: { id } })).toBe(0);
  });
  it('sweeps a losing assembly that lands after the winning cleanup', async () => {
    const { sessionId: id } = await a.createSession(course, input, owner);
    await a.appendChunk(course, id, 0, bytes, owner);
    const put = storage.putMedia.bind(storage);
    let settleOld!: () => void;
    const waitForOld = new Promise<void>((resolve) => { settleOld = resolve; });
    let reportLate!: (value: { key: string; winner: string }) => void;
    const landed = new Promise<{ key: string; winner: string }>((resolve) => {
      reportLate = resolve;
    });
    jest.spyOn(storage, 'putMedia').mockImplementationOnce(async (key, body) => {
      await other.mediaUploadSession.update({
        where: { id },
        data: { leaseUntil: new Date(0) },
      });
      const winner = await b.complete(course, id, owner);
      await put(key, body);
      reportLate({ key, winner: winner.id });
      // The stale worker cannot run its own compensation yet.
      await waitForOld;
    });

    const completion = a.complete(course, id, owner);
    try {
      const { key, winner } = await Promise.race([
        landed,
        completion.then(() => { throw new Error('The older write was not paused'); }),
      ]);
      expect(await secondStore.getMedia(key)).toEqual(bytes);
      await b.purgeExpired();
      expect(await secondStore.hasMedia(key)).toBe(false);
      const asset = await other.courseMediaAsset.findUniqueOrThrow({ where: { id: winner } });
      expect(await secondStore.getMedia(asset.storageKey)).toEqual(bytes);
      expect((await other.mediaUploadSession.findUniqueOrThrow({ where: { id } })).assetId).toBe(winner);
    } finally {
      settleOld();
      await completion;
    }
  });

  it.each([
    { label: 'terminal sweep finishes before the deadline', finish: -1 },
    { label: 'terminal sweep crosses the deadline', finish: 1 },
    { label: 'writer settles during the terminal sweep', finish: -1, release: true },
    { label: 'expired sweep crosses the deadline', finish: 1, expired: true },
  ])('keeps a follow-up sweep for a late write when $label', async ({
    finish, release, expired,
  }) => {
    const { sessionId: id } = await a.createSession(course, input, owner);
    await a.appendChunk(course, id, 0, bytes, owner);
    const winner = await b.complete(course, id, owner);
    const asset = await other.courseMediaAsset.findUniqueOrThrow({ where: { id: winner.id } });
    const lesson = await other.lesson.create({
      data: {
        courseId: course, code: randomUUID(), sortOrder: 1,
        localizations: { create: { language: 'en-GB', title: 'fixture', videoAssetId: winner.id } },
      },
    });
    const control = await a.createSession(course, input, 'grace-control-owner');
    await a.appendChunk(course, control.sessionId, 0, bytes, 'grace-control-owner');
    const controlBefore = await other.mediaUploadSession.findUniqueOrThrow({
      where: { id: control.sessionId },
    });
    const previousKey = secondStore.mediaKey(course, randomUUID(), 'mp4');
    const nextKey = secondStore.mediaKey(course, randomUUID(), 'mp4');
    const deadline = Date.now() + 15 * 60_000;
    const now = new Date(deadline - 3);
    await other.mediaUploadSession.update({
      where: { id },
      data: {
        pendingKeys: [previousKey, nextKey],
        stagingWrites: 1,
        stagingWriteUntil: new Date(deadline),
        leaseUntil: now,
        ...(expired && { expiresAt: now }),
      },
    });
    await secondStore.putMedia(nextKey, bytes);

    // Keep Prisma, promise resolution and local file I/O on real timers.
    jest.useFakeTimers({
      now,
      doNotFake: [
        'hrtime', 'nextTick', 'performance', 'queueMicrotask',
        'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval',
        'setTimeout', 'clearTimeout',
      ],
    });
    const remove = secondStore.removeMedia.bind(secondStore);
    const deleted: string[] = [];
    let landed = false;
    const hook = jest.spyOn(secondStore, 'removeMedia').mockImplementation(async (key) => {
      await remove(key);
      if (key === previousKey || key === nextKey) deleted.push(key);
      if (key !== nextKey || landed) return;
      expect(deleted).toEqual([previousKey, nextKey]);
      landed = true;
      jest.setSystemTime(deadline - 2);
      await secondStore.putMedia(previousKey, bytes);
      if (release) {
        await other.mediaUploadSession.update({
          where: { id },
          data: { stagingWrites: { decrement: 1 } },
        });
      }
      jest.setSystemTime(deadline + finish);
    });

    try {
      await b.purgeExpired();
      expect(landed).toBe(true);
      expect(await secondStore.getMedia(previousKey)).toEqual(bytes);

      jest.setSystemTime(deadline + 60_000);
      await a.purgeExpired();
      expect(await secondStore.hasMedia(previousKey)).toBe(false);
      const terminal = await other.mediaUploadSession.findUnique({ where: { id } });
      if (expired) expect(terminal).toBeNull();
      else {
        expect(terminal).toMatchObject({ phase: 'DONE', leaseUntil: null, assetId: winner.id });
        expect(await a.complete(course, id, owner)).toEqual(winner);
      }
      const location = await other.lessonLocalization.findUniqueOrThrow({
        where: { lessonId_language: { lessonId: lesson.id, language: 'en-GB' } },
        select: { video: { select: { id: true, storageKey: true } } },
      });
      expect(location.video).toEqual({ id: winner.id, storageKey: asset.storageKey });
      expect(await secondStore.getMedia(asset.storageKey)).toEqual(bytes);
      expect(await other.mediaUploadSession.findUniqueOrThrow({
        where: { id: control.sessionId },
      })).toEqual(controlBefore);
      expect(await secondStore.getStaging(controlBefore.chunkKeys[0])).toEqual(bytes);
    } finally {
      hook.mockRestore();
      jest.useRealTimers();
    }
  });

  it('reclaims a final write that lands after its upload record was removed', async () => {
    const { sessionId: id } = await a.createSession(course, input, owner);
    await a.appendChunk(course, id, 0, bytes, owner);
    const control = await b.createSession(course, input, 'late-write-control');
    await b.appendChunk(course, control.sessionId, 0, bytes, 'late-write-control');
    const controlBefore = await other.mediaUploadSession.findUniqueOrThrow({
      where: { id: control.sessionId },
    });
    const ordinary = secondStore.mediaKey(course, randomUUID(), 'mp4');
    await secondStore.putMedia(ordinary, bytes);
    const put = storage.putMedia.bind(storage);
    let release!: () => void;
    const parked = new Promise<void>((resolve) => { release = resolve; });
    let landed!: (value: { oldKey: string; winnerId: string; lessonId: string }) => void;
    const late = new Promise<{ oldKey: string; winnerId: string; lessonId: string }>(
      (resolve) => { landed = resolve; },
    );
    jest.spyOn(storage, 'putMedia').mockImplementationOnce(async (oldKey, body) => {
      await other.mediaUploadSession.update({
        where: { id },
        data: { leaseUntil: new Date(0) },
      });
      const winner = await b.complete(course, id, owner);
      expect(await b.complete(course, id, owner)).toEqual(winner);
      const lesson = await other.lesson.create({
        data: {
          courseId: course, code: randomUUID(), sortOrder: 1,
          localizations: { create: { language: 'en-GB', title: 'fixture', videoAssetId: winner.id } },
        },
      });
      await other.mediaUploadSession.update({
        where: { id },
        data: { expiresAt: new Date(0), stagingWriteUntil: new Date(0) },
      });
      await b.purgeExpired();
      expect(await other.mediaUploadSession.findUnique({ where: { id } })).toBeNull();
      expect(await secondStore.hasMedia(oldKey)).toBe(false);
      await put(oldKey, body);
      landed({ oldKey, winnerId: winner.id, lessonId: lesson.id });
      // The losing process cannot issue its own compensation.
      await parked;
    });

    const losing = a.complete(course, id, owner).then(() => null, (error: unknown) => error);
    try {
      const { oldKey, winnerId, lessonId } = await Promise.race([
        late,
        losing.then((error) => { throw error ?? new Error('Expected a paused writer'); }),
      ]);
      expect(await secondStore.getMedia(oldKey)).toEqual(bytes);
      await b.purgeExpired();
      expect(await secondStore.hasMedia(oldKey)).toBe(false);
      const linked = await other.lessonLocalization.findUniqueOrThrow({
        where: { lessonId_language: { lessonId, language: 'en-GB' } },
        select: { video: { select: { id: true, storageKey: true } } },
      });
      expect(linked.video?.id).toBe(winnerId);
      expect(await secondStore.getMedia(linked.video!.storageKey)).toEqual(bytes);
      expect(await secondStore.getMedia(ordinary)).toEqual(bytes);
      expect(await other.mediaUploadSession.findUniqueOrThrow({
        where: { id: control.sessionId },
      })).toEqual(controlBefore);
      expect(await secondStore.getStaging(controlBefore.chunkKeys[0])).toEqual(bytes);
    } finally {
      release();
      await losing;
    }
  });

  it('keeps in-flight final objects and fails closed on an ownership read error', async () => {
    const { sessionId: id } = await a.createSession(course, input, owner);
    await a.appendChunk(course, id, 0, bytes, owner);
    const orphan = secondStore.mediaUploadKey(randomUUID(), randomUUID(), 'mp4');
    await secondStore.putMedia(orphan, bytes);
    const put = storage.putMedia.bind(storage);
    jest.spyOn(storage, 'putMedia').mockImplementationOnce(async (key, body) => {
      await put(key, body);
      const record = await other.mediaUploadSession.findUniqueOrThrow({ where: { id } });
      expect(record.phase).toBe('PROCESSING');
      expect(record.pendingKeys).toContain(key);
      const failed = new Error('synthetic ownership read failure');
      const query = jest.spyOn(other, '$queryRaw').mockRejectedValueOnce(failed);
      try {
        await expect(b.purgeExpired()).rejects.toBe(failed);
      } finally {
        query.mockRestore();
      }
      expect(await secondStore.getMedia(orphan)).toEqual(bytes);
      expect(await secondStore.getMedia(key)).toEqual(bytes);
      await b.purgeExpired();
      expect(await secondStore.hasMedia(orphan)).toBe(false);
      expect(await secondStore.getMedia(key)).toEqual(bytes);
    });
    const receipt = await a.complete(course, id, owner);
    expect(await b.complete(course, id, owner)).toEqual(receipt);
    const asset = await other.courseMediaAsset.findUniqueOrThrow({ where: { id: receipt.id } });
    expect(await secondStore.getMedia(asset.storageKey)).toEqual(bytes);
  });

  it('reconciles an acknowledgement lost after the database commit without deleting published bytes', async () => {
    const { sessionId: id } = await a.createSession(course, input, owner);
    await a.appendChunk(course, id, 0, bytes, owner);
    const upload = author.uploadMedia.bind(author);
    jest
      .spyOn(author, 'uploadMedia')
      .mockImplementationOnce(async (...args) => {
        await upload(...args);
        throw new Error('simulated post-commit disconnect');
      });
    const ack = await a.complete(course, id, owner);
    expect(await b.complete(course, id, owner)).toEqual(ack);
    const asset = await db.courseMediaAsset.findUniqueOrThrow({
      where: { id: ack.id },
    });
    expect(await storage.getMedia(asset.storageKey)).toEqual(bytes);
    expect(await storage.hasStaging('media-session-' + id)).toBe(false);
    // Simulate an old completed upload whose session existed only in memory.
    await db.mediaUploadSession.delete({ where: { id } });
    expect(await b.complete(course, id, owner)).toEqual(ack);
    await expect(b.complete(course, id, 'other')).rejects.toMatchObject(
      missing,
    );
  });

  it('removes a late chunk when storage writes it but loses its acknowledgement', async () => {
    const { sessionId: id } = await a.createSession(course, input, owner);
    const put = storage.putStaging.bind(storage);
    const lost = new Error('staging acknowledgement lost');
    let lateKey = '';
    jest.spyOn(storage, 'putStaging').mockImplementationOnce(async (key, data) => {
      lateKey = key;
      expect(await b.cancel(course, id, owner)).toMatchObject({ cancelled: true });
      await put(key, data);
      throw lost;
    });

    await expect(a.appendChunk(course, id, 0, bytes, owner)).rejects.toBe(lost);
    expect(lateKey).not.toBe('');
    expect(await secondStore.hasStaging(lateKey)).toBe(false);
    const row = await other.mediaUploadSession.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ phase: 'CANCELLED', chunkKeys: [], assetId: null });
    await expect(b.complete(course, id, owner)).rejects.toMatchObject(missing);
  });

  it.each(['staging read', 'final PUT acknowledgement'])(
    'retries completion on a separate client after a transient %s failure',
    async (fault) => {
      const { sessionId: id } = await a.createSession(course, input, owner);
      await a.appendChunk(course, id, 0, bytes, owner);
      const before = await other.mediaUploadSession.findUniqueOrThrow({ where: { id } });
      const originalCount = await other.courseMediaAsset.count({ where: { courseId: course } });
      const unavailable = new Error('temporary storage failure');
      let orphan = '';
      if (fault === 'staging read') {
        jest.spyOn(storage, 'getStaging').mockRejectedValueOnce(unavailable);
      } else {
        const put = storage.putMedia.bind(storage);
        jest.spyOn(storage, 'putMedia').mockImplementationOnce(async (key, body) => {
          orphan = key;
          await put(key, body);
          throw unavailable;
        });
      }

      await expect(a.complete(course, id, owner)).rejects.toBe(unavailable);
      const [deferred] = await other.$queryRaw<
        { phase: string; chunkKeys: string[]; assetId: string | null }[]
      >`SELECT phase, "chunkKeys", "assetId" FROM "MediaUploadSession" WHERE id = ${id}`;
      expect(deferred).toEqual({ phase: 'PROCESSING', chunkKeys: before.chunkKeys, assetId: null });
      expect(await other.courseMediaAsset.count({ where: { courseId: course } })).toBe(originalCount);

      const ack = await b.complete(course, id, owner);
      expect(await a.complete(course, id, owner)).toEqual(ack);
      const [finished] = await other.$queryRaw<
        { phase: string; chunkKeys: string[]; assetId: string | null }[]
      >`SELECT phase, "chunkKeys", "assetId" FROM "MediaUploadSession" WHERE id = ${id}`;
      expect(finished).toEqual({ phase: 'DONE', chunkKeys: [], assetId: ack.id });
      expect(await other.courseMediaAsset.count({ where: { courseId: course } })).toBe(originalCount + 1);
      const asset = await other.courseMediaAsset.findUniqueOrThrow({ where: { id: ack.id } });
      expect(asset.createdBy).toBe(owner);
      expect(await secondStore.getMedia(asset.storageKey)).toEqual(bytes);
      expect(await secondStore.hasStaging('media-session-' + id)).toBe(false);
      if (orphan) {
        expect(asset.storageKey).not.toBe(orphan);
        expect(await secondStore.hasMedia(orphan)).toBe(false);
      }
    },
  );

  it.each(['receipt replay', 'sweep'])(
    'removes staging after a successful commit and failed cleanup through %s',
    async (recovery) => {
      const { sessionId: id } = await a.createSession(course, input, owner);
      await a.appendChunk(course, id, 0, bytes, owner);
      jest.spyOn(storage, 'clearMediaUploadStaging').mockRejectedValueOnce(
        new Error('temporary staging cleanup failure'),
      );

      const ack = await a.complete(course, id, owner);
      expect(await secondStore.hasStaging('media-session-' + id)).toBe(true);
      if (recovery === 'sweep') await b.purgeExpired();
      else expect(await b.complete(course, id, owner)).toEqual(ack);
      expect(await secondStore.hasStaging('media-session-' + id)).toBe(false);
      const row = await other.mediaUploadSession.findUniqueOrThrow({ where: { id } });
      expect(row).toMatchObject({ phase: 'DONE', assetId: ack.id, leaseUntil: null });
      const asset = await other.courseMediaAsset.findUniqueOrThrow({ where: { id: ack.id } });
      expect(await secondStore.getMedia(asset.storageKey)).toEqual(bytes);
      expect(await b.complete(course, id, owner)).toEqual(ack);
    },
  );

  it('only confirms owner-scoped cancellation, retries failed cleanup and leaves completed receipts intact', async () => {
    const unknown = { cancelled: false, cleanupConfirmed: false };
    const confirmed = { cancelled: true, cleanupConfirmed: true };
    expect(await b.cancel(course, randomUUID(), owner)).toEqual(unknown);
    const { sessionId: id } = await a.createSession(course, input, owner);
    await a.appendChunk(course, id, 0, bytes, owner);
    expect(await b.cancel(course, id, 'foreign')).toEqual(unknown);
    expect(await b.cancel('another', id, owner)).toEqual(unknown);
    jest
      .spyOn(storage, 'clearMediaUploadStaging')
      .mockRejectedValueOnce(new Error('temporary failure'));
    expect(await a.cancel(course, id, owner)).toEqual({
      cancelled: true,
      cleanupConfirmed: false,
    });
    await expect(b.complete(course, id, owner)).rejects.toMatchObject(missing);
    expect(await b.cancel(course, id, owner)).toEqual(confirmed);
    expect(await a.cancel(course, id, owner)).toEqual(confirmed);
    expect(await a.cancel(course, id, 'foreign')).toEqual(unknown);
    expect(await storage.hasStaging('media-session-' + id)).toBe(false);
    await db.mediaUploadSession.update({
      where: { id },
      data: { expiresAt: new Date(0) },
    });
    expect(await a.cancel(course, id, owner)).toEqual(unknown);
    const completed = (await b.createSession(course, input, owner)).sessionId;
    await b.appendChunk(course, completed, 0, bytes, owner);
    const receipt = await a.complete(course, completed, owner);
    expect(await b.cancel(course, completed, owner)).toEqual(unknown);
    expect(await b.complete(course, completed, owner)).toEqual(receipt);
  });
});
