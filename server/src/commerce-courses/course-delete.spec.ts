import { NotFoundException } from '@nestjs/common';

import { CommerceCoursesService } from './commerce-courses.service';
import { HISTORY_ACTIONS, PublishingService } from './publishing.service';

describe('CommerceCoursesService.archiveCourse (soft-delete)', () => {
  function makeDeps(course: Record<string, unknown> | null) {
    const tx = {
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
    expect(tx.commerceCourse.update).toHaveBeenCalledWith({
      where: { id: 'course-1' },
      data: {
        archivedAt: expect.any(Date),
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
});
