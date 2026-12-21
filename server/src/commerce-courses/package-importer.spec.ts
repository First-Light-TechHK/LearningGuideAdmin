import {
  assertRecoverableLivePointer,
  PackageImporter,
  probeVideoDurationSeconds,
  resolvePackageTrialCutoffs,
} from './package-importer';
import type { PackageManifest } from './contracts/manifest';
import { Prisma } from '@prisma/client';

/** 构造一个不含媒体的最小课程包清单（lessons 为空，便于聚焦冲突/slug 逻辑）。 */
function manifestWith(code: string, slug: string): PackageManifest {
  return {
    format: 'lg-course-package',
    formatVersion: 1,
    packageId: 'pkg_test',
    exportedAt: new Date().toISOString(),
    source: {},
    incomplete: false,
    course: {
      code,
      slug,
      category: '',
      learningMode: 'VIDEO_ONLY',
      learningLanguages: ['en-GB'],
      defaultContentLanguage: 'en-GB',
      localized: { 'en-GB': { title: 'Modeling life' } },
      lessons: [],
      trial: { enabled: false, lessons: [] },
      pricing: [],
    },
  };
}

/**
 * 极简 Prisma mock：只实现 importPackage 用到的查询与写入。
 * - code 查询永远返回 null（模拟 Course ID 未占用）；
 * - slug 查询按 occupiedSlugs 返回是否占用。
 */
function fakePrisma(occupiedSlugs: Set<string>) {
  const createdCourses: Array<{ code: string; slug: string }> = [];
  const findFirst = ({
    where,
  }: {
    where: { code?: string; slug?: string };
  }) => {
    if (where.code !== undefined) return Promise.resolve(null);
    if (where.slug !== undefined)
      return Promise.resolve(
        occupiedSlugs.has(where.slug) ? { id: 'existing' } : null,
      );
    return Promise.resolve(null);
  };
  const prisma = {
    commerceCourse: { findFirst },
    courseCodeReservation: { findUnique: jest.fn().mockResolvedValue(null) },
    $transaction: (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        commerceCourse: {
          create: ({ data }: { data: { code: string; slug: string } }) => {
            createdCourses.push({ code: data.code, slug: data.slug });
            return Promise.resolve(data);
          },
        },
        courseAuthoringActivity: { create: () => Promise.resolve({}) },
      }),
    _createdCourses: createdCourses,
  };
  return prisma;
}

function importer(prisma: unknown): PackageImporter {
  // 无媒体、无分类时不会用到 storage/config，传占位即可
  return new PackageImporter(prisma as never, {} as never, {} as never);
}

const options = {
  onConflict: 'ABORT' as const,
  reassignCodes: false,
  actorEmployeeId: null,
};

describe('PackageImporter.importPackage — Course ID vs slug 冲突', () => {
  it('rechecks manifests staged before the overview limit changed on both write routes', async () => {
    const manifest = manifestWith('SCI001', 'modeling-life');
    manifest.course.localized['en-GB'].overview = 'x'.repeat(1001);
    const target = importer(fakePrisma(new Set()));
    const error = { status: 422, code: 'COURSE_OVERVIEW_TOO_LONG' };
    await expect(
      target.importPackage(manifest, new Map(), options),
    ).rejects.toMatchObject(error);
    await expect(
      target.importIntoExistingCourse('c', manifest, new Map(), null),
    ).rejects.toMatchObject(error);
  });

  it('keeps the Course ID and uniquifies a collided slug instead of refusing the import', async () => {
    const prisma = fakePrisma(new Set(['modeling-life']));
    await importer(prisma).importPackage(
      manifestWith('SCI001', 'modeling-life'),
      new Map(),
      options,
    );
    expect(prisma._createdCourses).toHaveLength(1);
    // Course ID 必须保留 SCI001（不能被 slug 冲突误判为「课程已存在」）
    expect(prisma._createdCourses[0].code).toBe('SCI001');
    // slug 被占用则自动追加序号
    expect(prisma._createdCourses[0].slug).toBe('modeling-life-2');
  });

  it('keeps the original slug when it is free', async () => {
    const prisma = fakePrisma(new Set());
    await importer(prisma).importPackage(
      manifestWith('SCI001', 'modeling-life'),
      new Map(),
      options,
    );
    expect(prisma._createdCourses[0]).toMatchObject({
      code: 'SCI001',
      slug: 'modeling-life',
    });
  });

  it('refuses when the Course ID itself already exists', async () => {
    // code 查询返回既有课程 → 触发 ABORT
    const prisma = {
      commerceCourse: {
        findFirst: ({ where }: { where: { code?: string } }) =>
          Promise.resolve(
            where.code !== undefined ? { id: 'x', code: where.code } : null,
          ),
      },
      $transaction: () => Promise.resolve({}),
    };
    await expect(
      importer(prisma).importPackage(
        manifestWith('SCI001', 'modeling-life'),
        new Map(),
        options,
      ),
    ).rejects.toMatchObject({ code: 'PACKAGE_CONFLICT' });
  });
});

describe('probeVideoDurationSeconds（导入时按真实文件探测）', () => {
  /** ftyp 签名 + 可选 mvhd（version 0，timescale 1000）。 */
  function mp4(seconds: number | null): Buffer {
    const ftyp = Buffer.alloc(24);
    ftyp.writeUInt32BE(24, 0);
    ftyp.write('ftyp', 4, 'ascii');
    ftyp.write('isom', 8, 'ascii');
    if (seconds === null) return Buffer.concat([ftyp, Buffer.alloc(24)]);
    const mvhd = Buffer.alloc(28);
    mvhd.write('mvhd', 0, 'ascii');
    mvhd.writeUInt8(0, 4);
    mvhd.writeUInt32BE(1000, 4 + 12);
    mvhd.writeUInt32BE(Math.round(seconds * 1000), 4 + 16);
    return Buffer.concat([ftyp, mvhd]);
  }

  it('reads the mvhd timescale/duration for mp4 and mov', () => {
    expect(probeVideoDurationSeconds('mp4', mp4(3))).toBe(3);
    expect(probeVideoDurationSeconds('mov', mp4(692.4))).toBe(692);
  });

  it('returns null when the container has no mvhd, is empty, or is not ISO BMFF', () => {
    expect(probeVideoDurationSeconds('mp4', mp4(null))).toBeNull();
    expect(probeVideoDurationSeconds('mp4', mp4(0))).toBeNull();
    expect(probeVideoDurationSeconds('webm', mp4(3))).toBeNull();
    expect(probeVideoDurationSeconds('mp4', Buffer.alloc(0))).toBeNull();
  });

  it('reads WebM Segment Info duration and rejects truncated EBML', () => {
    const duration = Buffer.alloc(8);
    duration.writeDoubleBE(4200);
    const webm = Buffer.concat([
      Buffer.from('1a45dfa38018538067901549a9668b448988', 'hex'),
      duration,
    ]);
    expect(probeVideoDurationSeconds('webm', webm)).toBe(4);
    expect(probeVideoDurationSeconds('webm', webm.subarray(0, -2))).toBeNull();
  });
});

describe('PackageImporter — 竞态下的冲突策略错误码', () => {
  it('does not recreate a previously used ID or silently overwrite its owner', async () => {
    const prisma = fakePrisma(new Set());
    prisma.courseCodeReservation.findUnique.mockResolvedValue({ courseId: 'original' });
    await expect(importer(prisma).importPackage(
      manifestWith(' s001 ', 'unrelated'), new Map(), options,
    )).rejects.toMatchObject({ code: 'PACKAGE_CONFLICT', status: 409 });
    expect(prisma.courseCodeReservation.findUnique).toHaveBeenCalledWith({
      where: { code: 'S001' }, select: { courseId: true },
    });
    expect(prisma._createdCourses).toHaveLength(0);
  });

  it('reports a competing claim made after inspection as a package conflict', async () => {
    const prisma = fakePrisma(new Set());
    prisma.$transaction = jest.fn().mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('duplicate', {
        code: 'P2002', meta: { target: ['code'] }, clientVersion: '6.19.3',
      }),
    );
    await expect(importer(prisma).importPackage(
      manifestWith('S001', 'new'), new Map(), options,
    )).rejects.toMatchObject({ code: 'PACKAGE_CONFLICT', status: 409 });
  });

  it('rechecks the target under lock after media transfer and before touching the draft', async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ archivedAt: null, code: 'BIO-2026' }]),
      commerceCourse: { update: jest.fn() },
    };
    const prisma = {
      commerceCourse: { findUnique: jest.fn().mockResolvedValue({ id: 'course', code: 'C016' }) },
      $transaction: (run: (db: typeof tx) => Promise<unknown>) => run(tx),
    };
    await expect(importer(prisma).importIntoExistingCourse(
      'course', manifestWith('C016', 'original'), new Map(), null,
    )).rejects.toMatchObject({
      code: 'PACKAGE_COURSE_ID_MISMATCH', status: 422,
      message: expect.stringMatching(/C016.*BIO-2026/),
    });
    expect(tx.commerceCourse.update).not.toHaveBeenCalled();
  });

  it('确认后课程 ID 才出现时，CREATE_NEW_COURSE 返回 422 STRATEGY_UNSUPPORTED', async () => {
    const prisma = {
      commerceCourse: {
        findFirst: ({ where }: { where: { code?: string } }) =>
          Promise.resolve(
            where.code ? { id: 'existing', code: where.code } : null,
          ),
      },
    };
    await expect(
      importer(prisma).importPackage(
        manifestWith('SCI001', 'modeling-life'),
        new Map(),
        {
          ...options,
          onConflict: 'CREATE_NEW_COURSE',
        },
      ),
    ).rejects.toMatchObject({
      code: 'PACKAGE_CONFLICT_STRATEGY_UNSUPPORTED',
      status: 422,
    });
  });
});

describe('sandbox live pointer recovery', () => {
  it('allows only an existing corrupt pointer and rejects healthy or unpublished courses', async () => {
    const tx = {
      $queryRaw: jest.fn(),
      courseVersion: { findFirst: jest.fn() },
    };
    tx.$queryRaw.mockResolvedValue([{ liveVersionId: 'v1' }]);
    tx.courseVersion.findFirst.mockResolvedValue(null);
    await expect(
      assertRecoverableLivePointer(tx as never, 'c1'),
    ).resolves.toBeUndefined();
    tx.courseVersion.findFirst.mockResolvedValue({ id: 'v1' });
    await expect(
      assertRecoverableLivePointer(tx as never, 'c1'),
    ).rejects.toMatchObject({ code: 'RECOVERY_NOT_APPLICABLE' });
    tx.$queryRaw.mockResolvedValue([{ liveVersionId: null }]);
    await expect(
      assertRecoverableLivePointer(tx as never, 'c1'),
    ).rejects.toMatchObject({ code: 'RECOVERY_NOT_APPLICABLE' });
  });
});

describe('resolvePackageTrialCutoffs — package language compatibility', () => {
  const ids = new Map([
    ['L001|en-GB|TEXT|T1', 'en-id'],
    ['L001|zh-CN|TEXT|T2', 'zh-id'],
  ]);
  const textPoints = [
    { lessonCode: 'L001', code: 'T1', id: 'en-id' },
    { lessonCode: 'L001', code: 'T2', id: 'zh-id' },
  ];

  it('preserves explicit nulls instead of reviving the legacy default scalar', () => {
    const result = resolvePackageTrialCutoffs(
      {
        lessonRef: 'L001',
        videoCutoffSeconds: 60,
        videoCutoffByLanguage: { 'en-GB': null },
        textCutoffLearningPoint: 'T1',
        textCutoffByLanguage: { 'en-GB': null },
      },
      'L001',
      'en-GB',
      ids,
      textPoints,
    );
    expect(result.defaultVideoCutoffSeconds).toBeNull();
    expect(result.defaultTextCutoffLearningPointId).toBeNull();
    expect(result.textCutoffByLanguage).toEqual({ 'en-GB': null });
  });

  it('fills a missing default language from the legacy scalar while retaining other languages', () => {
    const result = resolvePackageTrialCutoffs(
      {
        lessonRef: 'L001',
        videoCutoffSeconds: 60,
        videoCutoffByLanguage: { 'zh-CN': 90 },
        textCutoffLearningPoint: 'T1',
        textCutoffByLanguage: { 'zh-CN': 'T2' },
      },
      'L001',
      'en-GB',
      ids,
      textPoints,
    );
    expect(result.defaultVideoCutoffSeconds).toBe(60);
    expect(result.videoCutoffByLanguage).toEqual({ 'zh-CN': 90, 'en-GB': 60 });
    expect(result.defaultTextCutoffLearningPointId).toBe('en-id');
    expect(result.textCutoffByLanguage).toEqual({
      'zh-CN': 'zh-id',
      'en-GB': 'en-id',
    });
  });
});
