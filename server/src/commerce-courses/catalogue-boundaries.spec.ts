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
  const prisma = {
    commerceCourse: { findMany: jest.fn().mockResolvedValue(rows) },
    courseVersion: { findMany: jest.fn().mockResolvedValue(versions) },
    courseCatalogueEntry: {
      findMany: jest
        .fn()
        .mockResolvedValue([{ id: 'cat', name: 'Category', localized: {} }]),
    },
    courseMediaAsset: { findMany: jest.fn().mockResolvedValue([]) },
  };
  return {
    prisma,
    rows,
    versions,
    service: new PortalProjectionService(prisma as never),
  };
}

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
