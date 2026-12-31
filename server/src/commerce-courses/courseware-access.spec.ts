import type { ExecutionContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ModuleRef } from '@nestjs/core';
import { BackofficeAccessGuard } from '../backoffice/nest/backoffice-access.guard';
import type { PrismaService } from '../prisma/prisma.service';
import { CoursewareService } from './courseware.service';
import type { CourseStorageService } from './storage.service';

test('even on loopback a hidden audience requires a configured service token', async () => {
  const request = {
    method: 'GET',
    path: '/api/portal/v1/courseware/slug/lesson',
    socket: { remoteAddress: '127.0.0.1' },
    headers: { 'x-enrolled-course-id': 'course', 'x-api-key': 'fixture' },
  };
  const ctx = {
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
  const authorize = (token: string) =>
    new BackofficeAccessGuard(
      new ConfigService({ AUTH_TOKEN: token }),
      {} as ModuleRef,
    ).canActivate(ctx);
  await expect(authorize(' ')).rejects.toMatchObject({ status: 401 });
  await expect(authorize('other')).rejects.toMatchObject({ status: 401 });
  await expect(authorize('fixture')).resolves.toBe(true);
});

function fixture() {
  const course = {
    id: 'course',
    liveStatus: 'HIDDEN',
    liveVersionId: 'current',
    archivedAt: null as Date | null,
  };
  const version = {
    id: 'v',
    status: 'PUBLISHED',
    withdrawnAt: null as Date | null,
    deletedAt: null as Date | null,
    files: { 'index.html': 'text/html' },
  };
  const items = [{ id: 'ref', scope: 'lesson', versionId: 'v' }];
  const lessons = [{ id: 'lesson', courseware: { items } }];
  const lookup = jest.fn(({ where }: { where: { id: string } }) =>
    ['current', 'previous'].includes(where.id)
      ? { id: where.id, snapshotData: { course: { lessons } } }
      : null,
  );
  const db = {
    commerceCourse: { findUnique: () => course },
    courseVersion: { findFirst: lookup },
    coursewareVersion: {
      findMany: () => [version],
      findUnique: () => version,
    },
  };
  const getMedia = jest.fn(() => Buffer.from('fixture'));
  const service = new CoursewareService(
    db as unknown as PrismaService,
    { getMedia } as unknown as CourseStorageService,
  );
  const list = (id?: string) => service.published('slug', 'lesson', id);
  const available = (id?: string, release = 'previous') =>
    service.availability('slug', 'lesson', release, 'ref', id);
  const file = (id?: string) =>
    service.publishedFile(
      'slug',
      'lesson',
      'previous',
      'ref',
      'index.html',
      id,
    );
  return { course, version, lookup, getMedia, list, available, file };
}

test('Hidden requires a matching course for every operation and Offline remains unavailable', async () => {
  const { course, lookup, getMedia, list, available, file } = fixture();
  const denied = async (id?: string) => {
    await expect(list(id)).resolves.toEqual([]);
    await expect(available(id)).rejects.toMatchObject({ status: 404 });
    await expect(file(id)).rejects.toMatchObject({ status: 404 });
  };
  await denied();
  await denied('different-course');
  course.liveStatus = 'OFFLINE';
  await denied('course');
  course.liveStatus = 'HIDDEN';
  course.archivedAt = new Date();
  await denied('course');
  expect(lookup).not.toHaveBeenCalled();
  expect(getMedia).not.toHaveBeenCalled();
  course.archivedAt = null;
  course.liveStatus = 'ONLINE';
  await expect(list()).resolves.toHaveLength(1);
});

test('enrolled access preserves course binding and withdrawn or deleted versions stay unavailable', async () => {
  const { version, lookup, getMedia, list, available, file } = fixture();
  await expect(list('course')).resolves.toMatchObject([
    { releaseId: 'current' },
  ]);
  await expect(available('course')).resolves.toEqual({ available: true });
  await expect(file('course')).resolves.toMatchObject({ type: 'text/html' });
  expect(lookup).toHaveBeenLastCalledWith(
    expect.objectContaining({ where: { id: 'previous', courseId: 'course' } }),
  );
  await expect(available('course', 'foreign')).rejects.toMatchObject({
    status: 404,
  });
  version.withdrawnAt = new Date();
  await expect(available('course')).rejects.toMatchObject({ status: 410 });
  await expect(file('course')).rejects.toMatchObject({ status: 410 });
  version.deletedAt = new Date();
  await expect(file('course')).rejects.toMatchObject({
    response: { code: 'COURSEWARE_DELETED' },
  });
  expect(getMedia).toHaveBeenCalledTimes(1);
});
