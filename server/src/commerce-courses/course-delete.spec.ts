import { NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { CommerceCoursesService } from './commerce-courses.service';
import { OperationsService } from './operations.service';
import { HISTORY_ACTIONS, PublishingService } from './publishing.service';
import { runCourseWrite } from './course-write';

describe('CommerceCoursesService.archiveCourse (soft-delete)', () => {
  function makeDeps(course: Record<string, unknown> | null) {
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValue(
          course && !course.archivedAt ? [{ id: course.id }] : [],
        ),
      commerceCourse: {
        findUnique: jest.fn().mockResolvedValue(course),
        update: jest.fn().mockResolvedValue({}),
      },
      popularCourseEntry: {
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      popularCoursesState: {
        findUnique: jest.fn().mockResolvedValue(null),
        update: jest.fn().mockResolvedValue({}),
      },
      discoveryBanner: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      courseAuthoringActivity: {
        create: jest.fn().mockResolvedValue({}),
      },
    };
    const prisma = {
      commerceCourse: {
        findUnique: jest.fn().mockResolvedValue(course),
      },
      $transaction: jest.fn((fn: (client: typeof tx) => Promise<unknown>) =>
        fn(tx),
      ),
    };
    const publishing = {
      completenessForDraft: jest.fn(),
      recordHistory: jest.fn(),
    };
    const service = new CommerceCoursesService(
      prisma as never,
      {} as never,
      publishing as never,
    );
    return { service, prisma, tx };
  }

  it('soft-deletes an active course, forces OFFLINE, clears Operations references, and logs history', async () => {
    const { service, tx } = makeDeps({
      id: 'course-1',
      code: 'C013',
      liveStatus: 'ONLINE',
      liveVersionId: 'ver-1',
      archivedAt: null,
    });

    const result = await service.archiveCourse('course-1', 'emp-admin');

    expect(result.deleted).toBe(true);
    expect(result.id).toBe('course-1');
    expect(result.code).toBe('C013');
    expect(typeof result.archivedAt).toBe('string');
    expect(tx.$queryRaw).toHaveBeenNthCalledWith(
      1,
      ['SELECT id FROM "Course" WHERE "commerceCourseId" = ', ' FOR UPDATE'],
      'course-1',
    );
    expect(tx.$queryRaw.mock.invocationCallOrder[1]).toBeLessThan(
      tx.commerceCourse.findUnique.mock.invocationCallOrder[0],
    );
    expect(tx.commerceCourse.update).toHaveBeenCalledWith({
      where: { id: 'course-1' },
      data: {
        archivedAt: new Date(result.archivedAt),
        liveStatus: 'OFFLINE',
      },
    });
    expect(tx.popularCourseEntry.deleteMany).toHaveBeenCalledWith({
      where: { courseId: 'course-1' },
    });
    expect(tx.popularCoursesState.findUnique).toHaveBeenCalledWith({
      where: { id: 'singleton' },
    });
    expect(tx.popularCoursesState.update).not.toHaveBeenCalled();
    expect(tx.discoveryBanner.updateMany).toHaveBeenNthCalledWith(1, {
      where: { courseId: 'course-1' },
      data: { courseId: null, enabled: false },
    });
    expect(tx.discoveryBanner.updateMany).toHaveBeenNthCalledWith(2, {
      where: { publishedCourseId: 'course-1' },
      data: {
        publishedEnabled: false,
        publishedCourseId: null,
        publishedLocalized: Prisma.DbNull,
      },
    });
    expect(tx.courseAuthoringActivity.create).toHaveBeenCalledWith({
      data: {
        courseId: 'course-1',
        actorEmployeeId: 'emp-admin',
        action: HISTORY_ACTIONS.DELETE_COURSE,
        detail: {
          courseCode: 'C013',
          fromLiveStatus: 'ONLINE',
          published: true,
        },
      },
    });
  });

  it('removes the archived course from the published Popular snapshot while preserving order and publish metadata', async () => {
    const publishedAt = new Date('2026-12-24T00:00:00.000Z');
    const { service, tx } = makeDeps({
      id: 'course-1',
      code: 'C013',
      liveStatus: 'ONLINE',
      liveVersionId: 'ver-1',
      archivedAt: null,
    });
    tx.popularCoursesState.findUnique.mockResolvedValue({
      id: 'singleton',
      publishedItems: [
        { courseId: 'course-0', sortOrder: 0 },
        { courseId: 'course-1', sortOrder: 1 },
        { courseId: 'course-2', sortOrder: 2 },
      ],
      publishedAt,
      publishedBy: 'emp-1',
    });

    await service.archiveCourse('course-1', 'emp-admin');

    expect(tx.popularCoursesState.update).toHaveBeenCalledWith({
      where: { id: 'singleton' },
      data: {
        publishedItems: [
          { courseId: 'course-0', sortOrder: 0 },
          { courseId: 'course-2', sortOrder: 2 },
        ],
      },
    });
  });

  it('writes an empty published Popular snapshot when the archived course was the only published item', async () => {
    const publishedAt = new Date('2026-12-24T00:00:00.000Z');
    const { service, tx } = makeDeps({
      id: 'course-1',
      code: 'C013',
      liveStatus: 'ONLINE',
      liveVersionId: 'ver-1',
      archivedAt: null,
    });
    tx.popularCoursesState.findUnique.mockResolvedValue({
      id: 'singleton',
      publishedItems: [{ courseId: 'course-1', sortOrder: 0 }],
      publishedAt,
      publishedBy: 'emp-1',
    });

    await service.archiveCourse('course-1', 'emp-admin');

    expect(tx.popularCoursesState.update).toHaveBeenCalledWith({
      where: { id: 'singleton' },
      data: { publishedItems: [] },
    });
  });

  it('does not revive the old published Popular or Banner snapshot after archive, unarchive and going Online again', async () => {
    const publishedAt = new Date('2026-12-24T00:00:00.000Z');
    const localized = {
      'en-GB': {
        headline: 'Learn with us',
        subheading: 'Start a trial today',
        buttonLabel: 'Start trial',
      },
      'zh-CN': {
        headline: '和我们一起学习',
        subheading: '今天开始试看',
        buttonLabel: '开始试看',
      },
    };
    const normalizeJson = (value: unknown): unknown =>
      value === Prisma.DbNull || value === Prisma.JsonNull ? null : value;
    const state = {
      courses: [
        {
          id: 'course-1',
          code: 'C013',
          slug: 'course-1',
          defaultContentLanguage: 'en-GB',
          liveStatus: 'ONLINE',
          trialEnabled: true,
          liveVersionId: 'ver-1',
          archivedAt: null as Date | null,
          category: null,
          localizations: [{ language: 'en-GB', title: 'Course 1' }],
          cover: null,
        },
        {
          id: 'course-2',
          code: 'C014',
          slug: 'course-2',
          defaultContentLanguage: 'en-GB',
          liveStatus: 'ONLINE',
          trialEnabled: true,
          liveVersionId: 'ver-2',
          archivedAt: null as Date | null,
          category: null,
          localizations: [{ language: 'en-GB', title: 'Course 2' }],
          cover: null,
        },
      ],
      popular: {
        id: 'singleton',
        publishedItems: [
          { courseId: 'course-1', sortOrder: 0 },
          { courseId: 'course-2', sortOrder: 1 },
        ] as unknown,
        publishedAt: publishedAt as Date | null,
        publishedBy: 'emp-1' as string | null,
      },
      banner: {
        id: 'singleton',
        enabled: true,
        courseId: 'course-1' as string | null,
        localized: localized as unknown,
        publishedEnabled: true,
        publishedCourseId: 'course-1' as string | null,
        publishedLocalized: localized as unknown,
        publishedAt: publishedAt as Date | null,
        publishedBy: 'emp-1' as string | null,
      },
      entries: [] as Array<{ courseId: string; sortOrder: number }>,
    };
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'course-1' }]),
      commerceCourse: {
        findUnique: jest.fn(({ where }: { where: { id: string } }) =>
          Promise.resolve(
            state.courses.find((course) => course.id === where.id) ?? null,
          ),
        ),
        update: jest.fn(
          ({
            where,
            data,
          }: {
            where: { id: string };
            data: Record<string, unknown>;
          }) => {
            const course = state.courses.find((item) => item.id === where.id);
            if (course) Object.assign(course, data);
            return Promise.resolve(course);
          },
        ),
      },
      popularCourseEntry: {
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      popularCoursesState: {
        findUnique: jest.fn(() => Promise.resolve({ ...state.popular })),
        update: jest.fn(({ data }: { data: Record<string, unknown> }) => {
          if (Object.prototype.hasOwnProperty.call(data, 'publishedItems')) {
            state.popular.publishedItems = normalizeJson(data.publishedItems);
          }
          return Promise.resolve(state.popular);
        }),
      },
      discoveryBanner: {
        updateMany: jest.fn(
          ({
            where,
            data,
          }: {
            where: Record<string, unknown>;
            data: Record<string, unknown>;
          }) => {
            const matches = Object.entries(where).every(
              ([key, value]) =>
                (state.banner as Record<string, unknown>)[key] === value,
            );
            if (!matches) return Promise.resolve({ count: 0 });
            for (const [key, value] of Object.entries(data)) {
              (state.banner as Record<string, unknown>)[key] =
                key === 'publishedLocalized' || key === 'localized'
                  ? normalizeJson(value)
                  : value;
            }
            return Promise.resolve({ count: 1 });
          },
        ),
      },
      courseAuthoringActivity: {
        create: jest.fn().mockResolvedValue({}),
      },
    };
    const prisma = {
      $transaction: jest.fn(
        (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
      ),
      commerceCourse: {
        findMany: jest.fn(
          ({
            where,
          }: {
            where: { id?: { in: string[] } | string; liveStatus?: string };
          }) =>
            Promise.resolve(
              state.courses.filter((course) => {
                if (where.liveStatus && course.liveStatus !== where.liveStatus) {
                  return false;
                }
                if (typeof where.id === 'string') return course.id === where.id;
                return where.id?.in.includes(course.id) ?? true;
              }),
            ),
        ),
        findUnique: jest.fn(({ where }: { where: { id: string } }) =>
          Promise.resolve(
            state.courses.find((course) => course.id === where.id) ?? null,
          ),
        ),
      },
      popularCourseEntry: {
        findMany: jest.fn().mockResolvedValue(state.entries),
      },
      popularCoursesState: {
        findUnique: jest.fn(() => Promise.resolve({ ...state.popular })),
      },
      discoveryBanner: {
        findUnique: jest.fn(() => Promise.resolve({ ...state.banner })),
      },
      employee: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const service = new CommerceCoursesService(
      prisma as never,
      {} as never,
      { completenessForDraft: jest.fn(), recordHistory: jest.fn() } as never,
    );

    await service.archiveCourse('course-1', 'emp-admin');

    expect(state.popular.publishedItems).toEqual([
      { courseId: 'course-2', sortOrder: 1 },
    ]);
    expect(state.popular.publishedAt).toBe(publishedAt);
    expect(state.popular.publishedBy).toBe('emp-1');
    expect(state.banner.publishedEnabled).toBe(false);
    expect(state.banner.publishedCourseId).toBeNull();
    expect(state.banner.publishedLocalized).toBeNull();
    expect(state.banner.publishedAt).toBe(publishedAt);
    expect(state.banner.publishedBy).toBe('emp-1');

    const unarchived = await service.unarchiveCourse(
      'course-1',
      'emp-admin',
      'Restore',
    );
    expect(unarchived).toMatchObject({ archivedAt: null, liveStatus: 'OFFLINE' });
    // Simulate PublishingService.changeStatus('ONLINE') after unarchive.
    state.courses[0].liveStatus = 'ONLINE';

    const operations = new OperationsService(prisma as never);
    await expect(operations.getPublishedPopular()).resolves.toEqual({
      published: true,
      courses: [{ id: 'course-2' }],
    });
    await expect(operations.getPublishedBanner()).resolves.toEqual({
      published: true,
      banner: null,
    });
  });

  it('rejects already-archived or missing courses with COURSE_NOT_FOUND', async () => {
    const archived = makeDeps({
      id: 'course-1',
      code: 'C013',
      liveStatus: 'OFFLINE',
      liveVersionId: null,
      archivedAt: new Date('2026-12-01T00:00:00Z'),
    });
    await expect(
      archived.service.archiveCourse('course-1', 'emp-admin'),
    ).rejects.toThrow(NotFoundException);
    expect(archived.tx.commerceCourse.update).not.toHaveBeenCalled();

    const missing = makeDeps(null);
    await expect(
      missing.service.archiveCourse('missing', 'emp-admin'),
    ).rejects.toThrow(NotFoundException);
  });

  it('records the explicit archive reason through the existing soft-delete workflow', async () => {
    const { service, tx } = makeDeps({
      id: 'course-1',
      code: 'C013',
      liveStatus: 'ONLINE',
      archivedAt: null,
    });
    await service.archiveCourse('course-1', 'emp-admin', 'Replace the course');
    expect(tx.popularCourseEntry.deleteMany).toHaveBeenCalled();
    expect(tx.courseAuthoringActivity.create.mock.calls).toMatchObject([
      [
        {
          data: {
            action: HISTORY_ACTIONS.ARCHIVE,
            reason: 'Replace the course',
          },
        },
      ],
    ]);
  });

  it('unarchives an existing course without making it visible to learners', async () => {
    const { service, tx } = makeDeps({
      id: 'course-1',
      code: 'C013',
      liveStatus: 'OFFLINE',
      archivedAt: new Date('2026-12-01T00:00:00Z'),
    });
    tx.commerceCourse.update.mockResolvedValue({
      archivedAt: null,
      liveStatus: 'OFFLINE',
    });
    await expect(
      service.unarchiveCourse('course-1', 'emp-admin', 'Review'),
    ).resolves.toEqual({
      archivedAt: null,
      liveStatus: 'OFFLINE',
    });
    expect(tx.commerceCourse.update).toHaveBeenCalledWith({
      where: { id: 'course-1' },
      data: { archivedAt: null, liveStatus: 'OFFLINE' },
      select: { archivedAt: true, liveStatus: true },
    });
    expect(tx.courseAuthoringActivity.create.mock.calls).toMatchObject([
      [{ data: { action: HISTORY_ACTIONS.UNARCHIVE, reason: 'Review' } }],
    ]);
  });

  it('blocks detail(), assertExists(), and PublishingService.changeStatus() on archived courses', async () => {
    const archivedRow = {
      id: 'course-1',
      code: 'C013',
      liveStatus: 'OFFLINE',
      liveVersionId: 'ver-1',
      archivedAt: new Date('2026-12-01T00:00:00Z'),
    };
    const { service, prisma } = makeDeps(archivedRow);

    await expect(service.detail('course-1')).rejects.toThrow(NotFoundException);
    await expect(service.assertExists('course-1')).rejects.toThrow(
      NotFoundException,
    );

    const publishing = new PublishingService(
      prisma as never,
      {} as never,
      { versionNumberingMode: 'sandbox' } as never,
    );
    await expect(
      publishing.changeStatus(
        'course-1',
        { status: 'ONLINE', reason: 're-enable' },
        'emp-admin',
      ),
    ).rejects.toThrow(NotFoundException);
  });

  it('rejects a draft edit when the course has already been archived', async () => {
    const write = jest.fn();
    const tx = {
      $queryRaw: jest.fn((parts: TemplateStringsArray) =>
        Promise.resolve(
          parts.join('').includes('"archivedAt" IS NULL')
            ? []
            : [{ id: 'course-1' }],
        ),
      ),
      commerceCourse: {
        findUnique: jest.fn().mockResolvedValue({ liveVersionId: null }),
        update: jest.fn(),
      },
    };
    const prisma = {
      $transaction: (operation: (client: typeof tx) => unknown) =>
        operation(tx),
    };
    await expect(
      runCourseWrite(prisma as never, 'course-1', write),
    ).rejects.toMatchObject({
      response: { code: 'COURSE_NOT_FOUND' },
    });
    expect(write).not.toHaveBeenCalled();
    expect(tx.commerceCourse.update).not.toHaveBeenCalled();
  });

  it('rejects a status change if the course was archived before the transaction acquired its lock', async () => {
    const tx = { $queryRaw: jest.fn().mockResolvedValue([]) };
    const prisma = {
      commerceCourse: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'course-1',
          liveVersionId: 'version-1',
          liveStatus: 'ONLINE',
          archivedAt: null,
        }),
        update: jest.fn(),
      },
      courseAuthoringActivity: { create: jest.fn() },
      $transaction: jest.fn(
        (operation: (client: typeof tx) => Promise<unknown>) => operation(tx),
      ),
    };
    const publishing = new PublishingService(
      prisma as never,
      {} as never,
      {} as never,
    );
    await expect(
      publishing.changeStatus(
        'course-1',
        { status: 'HIDDEN', reason: 'test' },
        null,
      ),
    ).rejects.toMatchObject({
      response: { code: 'COURSE_NOT_FOUND' },
    });
    expect(prisma.commerceCourse.update).not.toHaveBeenCalled();
  });
});
