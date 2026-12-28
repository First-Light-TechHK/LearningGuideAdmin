import { CourseAuthoringService } from './course-authoring.service';
import { MediaUploadService } from './media-upload.service';
import type { CommerceCourseConfig } from './commerce.config';

import type { MediaUploadSession } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';

// Lightweight unit fixture. Real concurrent updates are covered by media-upload.pg.spec.ts.
function sessions() {
  type Changes = Omit<Partial<MediaUploadSession>, 'revision' | 'stagingWrites'> & {
    revision?: { increment: number };
    stagingWrites?: number | { increment: number } | { decrement: number };
  };
  let row: MediaUploadSession | undefined;

  function update(current: MediaUploadSession, data: Changes) {
    const { revision, stagingWrites, ...fields } = data;
    let count = current.stagingWrites;
    if (typeof stagingWrites === 'number') count = stagingWrites;
    else if (stagingWrites && 'increment' in stagingWrites) count += stagingWrites.increment;
    else if (stagingWrites) count -= stagingWrites.decrement;
    return {
      ...current,
      ...fields,
      revision: current.revision + (revision?.increment ?? 0),
      stagingWrites: count,
    };
  }

  return {
    mediaUploadSession: {
      create: ({ data }: { data: MediaUploadSession }) =>
        Promise.resolve(
          (row = {
            ...data,
            id: 'upload',
            phase: 'UPLOADING',
            revision: 0,
            pendingKeys: [],
            stagingWrites: 0,
            stagingWriteUntil: null,
            leaseUntil: null,
            assetId: null,
          }),
        ),
      findUnique: ({
        where,
      }: {
        where: { id: string; courseId: string; owner: string };
      }) =>
        Promise.resolve(
          row &&
            row.id === where.id &&
            row.courseId === where.courseId &&
            row.owner === where.owner
            ? row
            : null,
        ),
      updateManyAndReturn: ({
        where,
        data,
      }: {
        where: { revision: number };
        data: Changes;
      }) => {
        if (!row || row.revision !== where.revision) return Promise.resolve([]);
        row = update(row, data);
        return Promise.resolve([row]);
      },
      updateMany: ({ data }: { data: Changes }) => {
        if (!row) return Promise.resolve({ count: 0 });
        row = update(row, data);
        return Promise.resolve({ count: 1 });
      },
      deleteMany: () => {
        row = undefined;
        return Promise.resolve({ count: 1 });
      },
    },
  } as unknown as PrismaService;
}

const MB = 1024 * 1024;

function config(
  overrides: Partial<CommerceCourseConfig> = {},
): CommerceCourseConfig {
  return {
    maxVideoBytes: 50 * MB,
    maxImageBytes: 4 * MB,
    maxAudioBytes: 10 * MB,
    maxPdfBytes: 10 * MB,
    maxModelBytes: 5 * MB,
    ...overrides,
  } as CommerceCourseConfig;
}

function fakeStorage() {
  const files = new Map<string, Buffer>();
  return {
    files,
    mediaUploadKey: (session: string, id: string) => session + '/' + id,
    mediaUploadStagingKey: (session: string, name: string) => 'media-session-' + session + '/' + name,
    putStaging: jest.fn((key: string, bytes: Buffer) => {
      files.set(key, bytes);
      return Promise.resolve();
    }),
    getStaging: jest.fn((key: string) =>
      Promise.resolve(files.get(key) as Buffer),
    ),
    hasStaging: jest.fn((key: string) => Promise.resolve(files.has(key))),
    removeStaging: jest.fn((key: string) => {
      files.delete(key);
      return Promise.resolve();
    }),
    clearMediaUploadStaging: jest.fn((id: string) => {
      for (const key of [...files.keys()])
        if (key.startsWith('media-session-' + id + '/')) files.delete(key);
      return Promise.resolve();
    }),
  };
}

function fakeAuthoring() {
  return {
    findMediaUploadReceipt: jest.fn().mockResolvedValue(null),
    ensureCourseExists: jest.fn(() => Promise.resolve()),
    uploadMedia: jest.fn(() =>
      Promise.resolve({ id: 'asset-1', kind: 'VIDEO' }),
    ),
  };
}

describe('MediaUploadService', () => {
  it('创建分块会话时按扩展名和大小提前拒绝，避免白传大文件', async () => {
    const service = new MediaUploadService(
      fakeAuthoring() as never,
      fakeStorage() as never,
      config(),
      sessions(),
    );
    await expect(
      service.createSession(
        'course-1',
        {
          fileName: 'clip.exe',
          bytesTotal: 1024,
        },
        'owner',
      ),
    ).rejects.toMatchObject({ response: { code: 'MEDIA_INVALID' } });
    await expect(
      service.createSession(
        'course-1',
        {
          fileName: 'clip.mp4',
          bytesTotal: 51 * MB,
        },
        'owner',
      ),
    ).rejects.toMatchObject({ response: { code: 'MEDIA_TOO_LARGE' } });
  });

  it('逐块上传后合并成完整文件并登记媒体资产', async () => {
    const authoring = fakeAuthoring();
    const storage = fakeStorage();
    const service = new MediaUploadService(
      authoring as never,
      storage as never,
      config(),
      sessions(),
    );
    const total = MediaUploadService.CHUNK_BYTES + 1024;
    const session = await service.createSession(
      'course-1',
      {
        fileName: 'lesson.mp4',
        bytesTotal: total,
      },
      'owner',
    );
    const first = Buffer.alloc(MediaUploadService.CHUNK_BYTES, 1);
    const second = Buffer.alloc(1024, 2);
    await service.appendChunk('course-1', session.sessionId, 0, first, 'owner');
    const view = await service.appendChunk(
      'course-1',
      session.sessionId,
      1,
      second,
      'owner',
    );
    expect(view.progress).toBe(99);
    expect(view.bytesReceived).toBe(total);

    await service.complete('course-1', session.sessionId, 'owner');
    const passed = (authoring.uploadMedia.mock.calls[0] as unknown[])[1] as {
      originalname: string;
      buffer: Buffer;
    };
    expect(passed.originalname).toBe('lesson.mp4');
    expect(passed.buffer.length).toBe(total);
    expect(passed.buffer.subarray(0, 4)).toEqual(Buffer.from([1, 1, 1, 1]));
    expect(storage.clearMediaUploadStaging).toHaveBeenCalled();
  });

  it('缺块时拒绝合并，并提示重试', async () => {
    const service = new MediaUploadService(
      fakeAuthoring() as never,
      fakeStorage() as never,
      config(),
      sessions(),
    );
    const total = MediaUploadService.CHUNK_BYTES + 10;
    const session = await service.createSession(
      'course-1',
      {
        fileName: 'lesson.mp4',
        bytesTotal: total,
      },
      'owner',
    );
    await service.appendChunk(
      'course-1',
      session.sessionId,
      0,
      Buffer.alloc(MediaUploadService.CHUNK_BYTES, 1),
      'owner',
    );
    await expect(
      service.complete('course-1', session.sessionId, 'owner'),
    ).rejects.toMatchObject({
      response: { code: 'UPLOAD_INCOMPLETE' },
    });
  });

  it('取消会话后状态查询返回 404，并清理分块', async () => {
    const storage = fakeStorage();
    const service = new MediaUploadService(
      fakeAuthoring() as never,
      storage as never,
      config(),
      sessions(),
    );
    const session = await service.createSession(
      'course-1',
      {
        fileName: 'lesson.mp4',
        bytesTotal: 10,
      },
      'owner',
    );
    await service.cancel('course-1', session.sessionId, 'owner');
    expect(storage.clearMediaUploadStaging).toHaveBeenCalledWith(
      session.sessionId,
    );
    await expect(
      service.status('course-1', session.sessionId, 'owner'),
    ).rejects.toThrow();
  });
});

describe('media upload confirmation', () => {
  const bytes = Buffer.concat([
    Buffer.from('000000186674797069736f6d', 'hex'),
    Buffer.alloc(12),
  ]);
  const input = { fileName: 'Lesson1视频课件.mp4', bytesTotal: bytes.length };

  it('does not let another employee or another course write, cancel or acknowledge this upload', async () => {
    const storage = fakeStorage();
    const service = new MediaUploadService(
      fakeAuthoring() as never,
      storage as never,
      config(),
      sessions(),
    );
    const { sessionId } = await service.createSession('c1', input, 'owner');
    await expect(
      service.appendChunk('c1', sessionId, 0, bytes, 'other'),
    ).rejects.toThrow();
    await service.appendChunk('c1', sessionId, 0, bytes, 'owner');
    await service.cancel('c2', sessionId, 'owner');
    await service.cancel('c1', sessionId, 'other');
    expect(storage.files.size).toBe(1);
    await expect(service.complete('c1', sessionId, 'other')).rejects.toThrow();
    expect((await service.status('c1', sessionId, 'owner')).bytesReceived).toBe(
      bytes.length,
    );
  });

  it('reuses only the matching unexpired receipt after concurrent completion or a lost response', async () => {
    const storage = {
      ...fakeStorage(),
      mediaKey: (course: string, asset: string) => course + '/' + asset,
      putMedia: jest.fn(),
    };
    let stored: Record<string, unknown> = {};
    const database = sessions();
    const prisma = {
      $transaction: (fn: (tx: PrismaService) => unknown) =>
        fn({
          ...database,
          courseMediaAsset: prisma.courseMediaAsset,
        } as unknown as PrismaService),
      commerceCourse: { findUnique: () => Promise.resolve({ id: 'c1' }) },
      courseMediaAsset: {
        create: jest.fn(({ data }: { data: Record<string, unknown> }) => {
          stored = { ...data, createdAt: new Date() };
          return { id: data.id, originalName: data.originalName };
        }),
        findFirst: jest.fn(
          ({
            where,
          }: {
            where: {
              id: string;
              courseId: string;
              createdBy: string;
              createdAt: { gte: Date };
            };
          }) =>
            stored.id === where.id &&
            stored.courseId === where.courseId &&
            stored.createdBy === where.createdBy &&
            (stored.createdAt as Date) >= where.createdAt.gte
              ? {
                  id: stored.id,
                  originalName: stored.originalName,
                  durationSeconds: null,
                }
              : null,
        ),
      },
    };
    const makeService = () =>
      new MediaUploadService(
        new CourseAuthoringService(prisma as never, storage as never, config()),
        storage as never,
        config(),
        database,
      );
    const first = makeService();
    const { sessionId } = await first.createSession('c1', input, 'owner');
    await first.appendChunk('c1', sessionId, 0, bytes, 'owner');
    const [asset, duplicate] = await Promise.all([
      first.complete('c1', sessionId, 'owner'),
      first.complete('c1', sessionId, 'owner'),
    ]);
    expect(duplicate).toEqual(asset);
    expect(asset.id).not.toBe(sessionId);
    expect(stored.createdBy).toBe('owner');
    const second = makeService();
    await second.cancel('c1', sessionId, 'owner');
    await expect(second.complete('c1', sessionId, 'owner')).resolves.toEqual(
      asset,
    );
    await expect(second.complete('c1', asset.id, 'owner')).rejects.toThrow();
    await expect(second.complete('c1', sessionId, 'other')).rejects.toThrow();
    await expect(second.complete('c2', sessionId, 'owner')).rejects.toThrow();
    stored.createdAt = new Date(0);
    await expect(second.complete('c1', sessionId, 'owner')).rejects.toThrow();
    expect(storage.putMedia).toHaveBeenCalledTimes(1);
    expect(prisma.courseMediaAsset.create).toHaveBeenCalledTimes(1);
    expect(storage.files.size).toBe(0);
  });
});
