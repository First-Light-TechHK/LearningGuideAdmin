import { CatalogueSourceService } from './catalogue-source.service';
import type { PrismaService } from '../prisma/prisma.service';

describe('CatalogueSourceService', () => {
  const findMany = jest.fn();
  const db = { commerceCourse: { findMany } } as unknown as PrismaService;
  const service = new CatalogueSourceService(db);

  it('shows offline courses only when requested by the directory', async () => {
    const candidates = [
      { id: 'online', code: 'C001', liveStatus: 'ONLINE', archivedAt: null },
      { id: 'offline', code: 'C002', liveStatus: 'OFFLINE', archivedAt: null },
      { id: 'hidden', code: 'C003', liveStatus: 'HIDDEN', archivedAt: null },
      {
        id: 'archived',
        code: 'C004',
        liveStatus: 'ONLINE',
        archivedAt: new Date(),
      },
    ];
    findMany.mockImplementation(
      ({
        where,
      }: {
        where: {
          archivedAt: Date | null;
          liveStatus: string | { in: string[] };
        };
      }) => {
        const statuses =
          typeof where.liveStatus === 'string'
            ? [where.liveStatus]
            : where.liveStatus.in;
        return Promise.resolve(
          candidates
            .filter(
              (course) =>
                statuses.includes(course.liveStatus) &&
                course.archivedAt === where.archivedAt,
            )
            .map((course) => ({
              ...course,
              slug: course.id,
              defaultContentLanguage: 'en-GB',
              localizations: [],
              ksCourse: null,
            })),
        );
      },
    );
    expect(
      (await service.listCourses()).map((course) => course.externalId),
    ).toEqual(['online']);
    expect(await service.listCourses(undefined, true)).toMatchObject([
      { externalId: 'online', courseStatus: 'active' },
      { externalId: 'offline', courseStatus: 'offline', localCourseId: null },
    ]);
    await expect(service.getCourse('offline')).resolves.toBeNull();
  });

  it('uses immutable identities, preserves equal names and reads current titles', async () => {
    const base = {
      archivedAt: null,
      defaultContentLanguage: 'zh-CN',
      localizations: [
        { language: 'en-GB', title: 'Systems' },
        { language: 'zh-CN', title: '   ' },
      ],
    };
    const rows = [
      {
        ...base,
        id: 'source-1',
        code: 'C001',
        slug: 'a',
        liveStatus: 'ONLINE',
        ksCourse: { id: 'ks-1', externalId: 'older-a' as string | null },
      },
      {
        ...base,
        id: 'source-2',
        code: 'C027',
        slug: 'modeling-life',
        liveStatus: 'ONLINE',
        ksCourse: null,
      },
    ];
    findMany.mockResolvedValue(rows);
    expect(await service.listCourses()).toEqual([
      expect.objectContaining({
        externalId: 'source-1',
        courseCode: 'C001',
        legacyExternalId: 'older-a',
        localCourseId: 'ks-1',
        title: 'Systems',
        lessons: [],
      }),
      expect.objectContaining({
        externalId: 'source-2',
        courseCode: 'C027',
        localCourseId: null,
        title: 'Systems',
        courseStatus: 'active',
      }),
    ]);
    rows[1].localizations = [{ language: 'zh-CN', title: '系统动力学' }];
    rows[1].ksCourse = { id: 'ks-2', externalId: null };
    expect(await service.getCourse('source-2')).toMatchObject({
      title: '系统动力学',
      localCourseId: 'ks-2',
      legacyExternalId: undefined,
    });
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { archivedAt: null, liveStatus: 'ONLINE' },
      }),
    );
  });
});
