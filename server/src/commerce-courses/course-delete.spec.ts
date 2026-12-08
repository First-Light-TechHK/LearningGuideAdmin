import { NotFoundException } from '@nestjs/common';

import { CommerceCoursesService } from './commerce-courses.service';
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
    expect(tx.discoveryBanner.updateMany).toHaveBeenCalledWith({
      where: { courseId: 'course-1' },
      data: { courseId: null, enabled: false },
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
