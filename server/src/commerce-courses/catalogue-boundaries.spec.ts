import { PortalProjectionService } from './portal-projection.service';

function fixture() {
  const rows = ['a', 'b', 'c'].map((id) => ({
    id,
    slug: id,
    code: id,
    liveVersionId: id,
    categoryId: 'cat',
    coverAssetId: 'cover',
  }));
  const versions = rows.map((row) => ({
    id: row.id,
    courseId: row.id,
    snapshotData: {
      course: {
        categoryId: 'cat',
        coverAssetId: 'cover',
        defaultContentLanguage: 'en-GB',
        localizations: [
          { language: 'en-GB', title: row.id },
          { language: 'zh-CN', title: row.id === 'b' ? null : '标题' },
        ],
        lessons: [],
      },
      visibleStudyLessonIds: [],
    },
  }));
  const courseCatalogueEntry = {
    findMany: jest.fn().mockResolvedValue([{ id: 'cat', name: 'Category', localized: {} }]),
  };
  const prisma = {
    // The snapshot uses a joined row. Retain the separate delegates for the
    // legacy array endpoint and the same mutable fixtures for both contracts.
    $queryRaw: jest.fn().mockImplementation(async () => {
      const [category] = await courseCatalogueEntry.findMany();
      return rows.map(row => ({
        ...row, category,
        snapshotData: versions.find(v => v.id === row.liveVersionId && v.courseId === row.id)?.snapshotData ?? null,
      }));
    }),
    commerceCourse: { findMany: jest.fn().mockResolvedValue(rows) },
    courseVersion: { findMany: jest.fn().mockResolvedValue(versions) },
    courseCatalogueEntry,
    courseMediaAsset: { findMany: jest.fn().mockResolvedValue([]) },
  };
  return {
    prisma,
    rows,
    versions,
    service: new PortalProjectionService(prisma as never),
  };
}

test('snapshot keeps hidden status, distinguishes cleared and missing categories, and checks cover ownership', async () => {
  const { prisma, rows, versions, service } = fixture();
  const category = { id: 'cat', name: 'Science', localized: {} };
  const joined = rows.map((row, i) => ({
    ...row, category, liveStatus: i === 0 ? 'HIDDEN' : 'ONLINE', snapshotData: versions[i].snapshotData,
  }));
  Reflect.deleteProperty(joined[0].snapshotData.course, 'categoryId');
  Object.assign(joined[1].snapshotData.course, { categoryId: null });
  Object.assign(joined[1], { category: null });
  Object.assign(joined[2].snapshotData.course, { categoryId: 'missing' });
  Object.assign(joined[2], { category: null });
  prisma.$queryRaw.mockResolvedValueOnce(joined);
  prisma.courseMediaAsset.findMany.mockResolvedValueOnce([{ id: 'cover', courseId: 'b', storageKey: 'cover.jpg' }]);
  const cursor = "after'quoted";
  const page = await service.listCourseSnapshot(3, { afterId: cursor, includeHidden: true });
  expect(page).toMatchObject({
    completeness: 'partial', nextAfterId: 'c', unavailableIds: ['c'],
    courses: [
      { id: 'a', category: 'Science', liveStatus: 'HIDDEN', coverUrl: null },
      { id: 'b', category: null, coverUrl: '/api/portal/v1/media/b/cover' },
    ],
  });
  expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
  expect(prisma.commerceCourse.findMany).not.toHaveBeenCalled();
  expect(prisma.courseVersion.findMany).not.toHaveBeenCalled();
});

test('an empty snapshot page avoids the optional media lookup', async () => {
  const { prisma, service } = fixture();
  prisma.$queryRaw.mockResolvedValueOnce([]);
  expect(await service.listCourseSnapshot()).toEqual({
    courses: [], completeness: 'complete', nextAfterId: null, unavailableIds: [],
  });
  expect(prisma.courseMediaAsset.findMany).not.toHaveBeenCalled();
});

test('unreferenced media do not increase the cover rows loaded for a fixed catalogue page', async () => {
  async function readPage(extra: number) {
    const { prisma, service } = fixture();
    // Include other assets of the same course. Filtering by course alone is insufficient.
    const assets = ['cover', ...Array.from({ length: extra }, (_, i) => 'unused-' + i)]
      .map(id => ({ id, courseId: 'a', storageKey: id + '.jpg' }));
    let loaded = 0;
    type Query = { where?: { id?: string | { equals?: string; in?: string[] } } };
    prisma.courseMediaAsset.findMany.mockImplementation(async ({ where }: Query = {}) => {
      const key = where?.id;
      const ids = typeof key === 'string' ? [key] : key?.in ?? (key?.equals && [key.equals]);
      const rows = assets.filter(asset => !ids || ids.includes(asset.id));
      loaded += rows.length;
      return rows;
    });
    const { courses } = await service.listCourseSnapshot(3);
    return { covers: courses.map(course => course.coverUrl), loaded };
  }

  const baseline = await readPage(0);
  expect(baseline.covers).toEqual(['/api/portal/v1/media/a/cover', null, null]);
  const expanded = await readPage(100);
  expect(expanded.covers).toEqual(baseline.covers);
  expect(expanded.loaded).toBeLessThanOrEqual(baseline.loaded);
});

test('legacy null title and optional cover failure preserve all courses', async () => {
  const { prisma, service } = fixture();
  prisma.courseMediaAsset.findMany.mockRejectedValue(new Error('unavailable'));
  const page = await service.listCourseSnapshot(3);
  expect(page).toMatchObject({
    completeness: 'complete',
    unavailableIds: [],
    nextAfterId: 'c',
  });
  expect(page.courses.map((c) => c.id)).toEqual(['a', 'b', 'c']);
  expect(page.courses[1].titlesByLanguage).toEqual({ 'en-GB': 'b' });
  expect(await service.listCourses()).toHaveLength(3);
});

test('required reads fail closed and unavailable rows preserve the scan cursor', async () => {
  const { prisma, versions, service } = fixture();
  prisma.courseCatalogueEntry.findMany.mockRejectedValueOnce(
    new Error('category unavailable'),
  );
  await expect(service.listCourseSnapshot(3)).rejects.toThrow(
    'category unavailable',
  );
  versions[1].courseId = 'foreign';
  expect(await service.listCourseSnapshot(3)).toMatchObject({
    completeness: 'partial',
    unavailableIds: ['b'],
    nextAfterId: 'c',
    courses: [{ id: 'a' }, { id: 'c' }],
  });
  await expect(service.listCourses()).rejects.toThrow();
});

test('an online course without a live pointer is unavailable, not withdrawn', async () => {
  const { rows, service } = fixture();
  rows[1].liveVersionId = null as never;
  expect(await service.listCourseSnapshot(3)).toMatchObject({
    completeness: 'partial',
    unavailableIds: ['b'],
    nextAfterId: 'c',
  });
});

test('a late cover result cannot change the response or poison a later read', async () => {
  jest.useFakeTimers();
  try {
    const { prisma, service } = fixture();
    let finish!: (value: never[]) => void;
    prisma.courseMediaAsset.findMany.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const pending = service.listCourseSnapshot(3);
    await jest.advanceTimersByTimeAsync(1501);
    expect((await pending).courses).toHaveLength(3);
    finish([]);
    expect((await service.listCourseSnapshot(3)).completeness).toBe('complete');
  } finally {
    jest.useRealTimers();
  }
});

test('a stalled optional cover cannot hold a published detail or its next read', async () => {
  jest.useFakeTimers();
  try {
    const { rows, versions } = fixture();
    const findFirst = jest.fn()
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockRejectedValueOnce(new Error('unavailable'))
      .mockResolvedValue({ storageKey: 'cover.png' });
    const service = new PortalProjectionService({
      commerceCourse: { findUnique: async () => ({ ...rows[0], liveStatus: 'ONLINE', trialRows: [], plans: [] }) },
      courseVersion: { findUnique: async () => versions[0] },
      courseCatalogueEntry: { findUnique: async () => ({ name: 'Science' }) },
      courseMediaAsset: { findFirst },
    } as never);
    const stalled = service.getCourseById('a');
    await jest.advanceTimersByTimeAsync(1501);
    expect(await Promise.race([stalled, Promise.resolve('blocked')])).toMatchObject({ id: 'a', sections: expect.any(Array) });
    expect(await service.getCourseById('a')).toMatchObject({ id: 'a' });
    expect((await service.getCourseById('a'))?.coverUrl).toBe('/api/portal/v1/media/a/cover');
    expect(findFirst.mock.calls[0][0].where).toEqual({ id: 'cover', courseId: 'a' });
  } finally {
    jest.useRealTimers();
  }
});

describe('conditional enrolled first-page projection', () => {
  const revision = { vector: 'fixture-vector' };
  const page = (size = 1) => Array.from({ length: size }, (_, i) => ({
    id: String(i), liveVersionId: 'version', category: null, coverAssetId: null,
    snapshotData: { course: { localizations: [{ language: 'en-GB', title: 'Course' }], lessons: [] } },
  }));
  const pattern = /^"lg-catalogue-v1-[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}"$/;

  test('only an exact stable tag skips rebuilding the projection', async () => {
    const { prisma, service } = fixture();
    const raw = prisma.$queryRaw;
    const full = () => raw.mockResolvedValueOnce([revision]).mockResolvedValueOnce(page())
      .mockResolvedValueOnce([revision]);
    full();
    const fresh = await service.enrolledCatalogue();
    expect(fresh.etag).toMatch(pattern);
    expect(fresh.page?.courses).toHaveLength(1);
    raw.mockClear().mockResolvedValueOnce([revision]);
    expect(await service.enrolledCatalogue(fresh.etag!)).toEqual({ etag: fresh.etag, page: null });
    expect(raw).toHaveBeenCalledTimes(1);
    for (const value of ['*', 'W/' + fresh.etag, fresh.etag + ', "another"', '"unrelated"']) {
      full();
      expect(await service.enrolledCatalogue(value)).toEqual(fresh);
    }
  });

  test('no tag for an uninstalled authority, a racing commit, a full page or a broken version', async () => {
    const { prisma, service } = fixture();
    const raw = prisma.$queryRaw;
    raw.mockRejectedValueOnce(new Error('not installed')).mockResolvedValueOnce(page());
    expect((await service.enrolledCatalogue()).etag).toBeNull();
    raw.mockResolvedValueOnce([revision]).mockResolvedValueOnce(page())
      .mockResolvedValueOnce([{ vector: 'changed' }]);
    expect((await service.enrolledCatalogue()).etag).toBeNull();
    raw.mockResolvedValueOnce([revision]).mockResolvedValueOnce(page(200));
    expect(await service.enrolledCatalogue()).toMatchObject({ etag: null, page: { nextAfterId: '199' } });
    raw.mockResolvedValueOnce([revision]).mockResolvedValueOnce([{ id: 'bad' }]);
    expect(await service.enrolledCatalogue()).toMatchObject({
      etag: null, page: { completeness: 'partial', unavailableIds: ['bad'] },
    });
  });

  test('a late, failed or foreign cover never certifies a degraded response', async () => {
    jest.useFakeTimers();
    try {
      const { prisma, service } = fixture();
      const raw = prisma.$queryRaw;
      const call = () => {
        raw.mockResolvedValueOnce([revision]).mockResolvedValueOnce([{ ...page()[0], coverAssetId: 'img' }]);
        return service.enrolledCatalogue();
      };
      prisma.courseMediaAsset.findMany.mockImplementationOnce(() => new Promise(() => {}));
      const pending = call();
      await jest.advanceTimersByTimeAsync(1501);
      expect(await pending).toMatchObject({ etag: null, page: { completeness: 'complete' } });
      prisma.courseMediaAsset.findMany.mockRejectedValueOnce(new Error('failed'));
      expect((await call()).etag).toBeNull();
      prisma.courseMediaAsset.findMany.mockResolvedValueOnce([{ id: 'img', courseId: 'elsewhere' }]);
      expect((await call()).etag).toBeNull();
      prisma.courseMediaAsset.findMany.mockResolvedValueOnce([{ id: 'img', courseId: '0', storageKey: 'img' }]);
      const recovered = call();
      raw.mockResolvedValueOnce([revision]);
      expect((await recovered).etag).toMatch(pattern);
    } finally {
      jest.useRealTimers();
    }
  });
});
