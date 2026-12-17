import type { ExecutionContext } from '@nestjs/common';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { ConflictException } from '@nestjs/common';

import { CommerceCoursesController } from './commerce-courses.controller';
import { runCourseWrite, type LegacyRevision } from './course-write';
import type { PrismaService } from '../prisma/prisma.service';
import { draftRevision, etagFor, parseIfMatch } from './draft-revision';

function staleContext(ifMatch: string) {
  const request = {
    method: 'PUT',
    params: { id: 'course-1' },
    headers: { 'if-match': ifMatch },
    employee: { employeeId: 'editor-2' },
  };
  const response = { setHeader: jest.fn() };
  return {
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => response,
    }),
  } as unknown as ExecutionContext;
}

describe('transactional draft revision claims', () => {
  const write = jest.fn();

  function attempt(current: {
    revision: number;
    revisionBy: string | null;
    archivedAt?: Date | null;
  }) {
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValue(current.archivedAt ? [] : [current]),
      employee: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { employeeId: 'editor-1', loginEmail: 'anna.li@example.org' },
          ]),
      },
    };
    const prisma = {
      $transaction: (fn: (client: typeof tx) => Promise<unknown>) => fn(tx),
    } as unknown as PrismaService;
    return runCourseWrite(
      prisma,
      'course-1',
      write,
      draftRevision('editor-2', 3),
    );
  }

  async function stale(current: {
    revision: number;
    revisionBy: string | null;
  }): Promise<ConflictException> {
    try {
      await attempt(current);
    } catch (error) {
      return error as ConflictException;
    }
    throw new Error('expected COURSE_STALE');
  }

  it('returns course not found for a stale editor of an archived course', async () => {
    await expect(
      attempt({
        revision: 7,
        revisionBy: 'editor-1',
        archivedAt: new Date(),
      }),
    ).rejects.toMatchObject({
      response: { code: 'COURSE_NOT_FOUND' },
    });
    expect(write).not.toHaveBeenCalled();
  });

  it('names the other operator in the PRD sentence and gives details', async () => {
    const error = await stale({ revision: 7, revisionBy: 'editor-1' });
    expect(error.getStatus()).toBe(409);
    expect(error.getResponse()).toMatchObject({
      code: 'COURSE_STALE',
      message:
        'This course was updated by anna.li. Reload to see the latest changes.',
      details: {
        revision: 7,
        updatedBy: 'editor-1',
        updatedByName: 'anna.li',
      },
    });
  });

  it('says someone else when nobody is recorded as the last editor', async () => {
    const error = await stale({ revision: 7, revisionBy: null });
    expect(error.getResponse()).toMatchObject({
      message:
        'This course was updated by someone else. Reload to see the latest changes.',
      details: { revision: 7, updatedBy: null, updatedByName: null },
    });
  });
});

describe('draft revision ETag', () => {
  it('formats a strong ETag', () => {
    expect(etagFor(7)).toBe('"r7"');
  });

  it('reads strong and weak forms of our own ETag', () => {
    expect(parseIfMatch('"r7"')).toBe(7);
    expect(parseIfMatch(' W/"r12" ')).toBe(12);
    expect(parseIfMatch(['"r3"', '"r4"'])).toBe(3);
  });

  it('skips the check for a missing, wildcard or foreign ETag', () => {
    expect(parseIfMatch(undefined)).toBeNull();
    expect(parseIfMatch('*')).toBeNull();
    expect(parseIfMatch('W/"9c-xTJ3PwqgRCBWIVKoeuJDzzvkMpg"')).toBeNull();
  });
});

describe('legacy controller plumbing', () => {
  type Parameter = {
    index: number;
    data?: string;
    factory?: (
      data: string | undefined,
      ctx: ExecutionContext,
    ) => LegacyRevision;
  };
  const handlers = [
    'updateCourse',
    'updateInformation',
    'updateLocalization',
    'createLesson',
    'createExhibit',
    'updateExhibit',
    'updateLesson',
    'deleteLesson',
    'reorderLessons',
    'uploadCover',
    'deleteCover',
    'setLessonVideoSegments',
    'setLessonVideo',
    'reorderExhibits',
    'deleteExhibit',
    'importReadings',
    'saveKnowledgeTest',
    'saveApplicationTest',
    'importUnderstanding',
    'publish',
    'deleteDraft',
    'restore',
    'saveLearningPoints',
    'saveTriggers',
    'saveReadings',
  ];

  it.each(handlers)(
    '%s hands its conditional write to the service',
    (method) => {
      const parameters = Reflect.getMetadata(
        ROUTE_ARGS_METADATA,
        CommerceCoursesController,
        method,
      ) as Record<string, Parameter>;
      const decorated = Object.values(parameters).filter((p) => p.factory);
      expect(decorated).toHaveLength(1);
      const [param] = decorated;
      const revision = param.factory!(param.data, staleContext('"r3"'));
      expect(typeof revision).toBe('function');
      const args: unknown[] = Array.from({ length: param.index }, () => ({}));
      args.push(revision);
      const observed = jest.fn();
      const service = {
        [method === 'saveLearningPoints' ? 'saveVideoLearningPoints' : method]:
          observed,
      };
      const handler =
        CommerceCoursesController.prototype[
          method as keyof CommerceCoursesController
        ];
      Reflect.apply(
        handler,
        { courses: service, authoring: service, publishing: service },
        args,
      );
      expect(observed).toHaveBeenCalledTimes(1);
      expect(observed.mock.calls[0].at(-1)).toBe(revision);
    },
  );
});
