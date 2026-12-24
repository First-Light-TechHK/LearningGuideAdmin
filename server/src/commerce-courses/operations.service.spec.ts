import { OperationsService } from './operations.service';

type PopularEntry = { courseId: string; sortOrder: number };

type PopularCourse = {
  id: string;
  code: string;
  slug: string;
  defaultContentLanguage: string;
  liveStatus: string;
  trialEnabled: boolean;
  archivedAt: Date | null;
  category: { id: string; name: string; localized: unknown } | null;
  localizations: Array<{ language: string; title: string }>;
  cover: null;
};

function course(
  id: string,
  overrides: Partial<PopularCourse> = {},
): PopularCourse {
  return {
    id,
    code: id.toUpperCase(),
    slug: id,
    defaultContentLanguage: 'en-GB',
    liveStatus: 'ONLINE',
    trialEnabled: true,
    archivedAt: null,
    category: { id: 'cat-1', name: 'Category', localized: {} },
    localizations: [{ language: 'en-GB', title: `Course ${id}` }],
    cover: null,
    ...overrides,
  };
}

function makeService(options: {
  entries?: PopularEntry[];
  state?: { publishedAt: Date | null; publishedBy: string | null } | null;
  courses?: PopularCourse[];
}) {
  const entries = options.entries ?? [];
  const courses = options.courses ?? [];
  const prisma = {
    popularCourseEntry: {
      findMany: jest
        .fn()
        .mockImplementation(
          ({ orderBy }: { orderBy: { sortOrder: 'asc' | 'desc' } }) =>
            Promise.resolve(
              [...entries].sort((a, b) =>
                orderBy.sortOrder === 'asc'
                  ? a.sortOrder - b.sortOrder
                  : b.sortOrder - a.sortOrder,
              ),
            ),
        ),
    },
    popularCoursesState: {
      findUnique: jest.fn().mockResolvedValue(options.state ?? null),
    },
    commerceCourse: {
      findMany: jest
        .fn()
        .mockImplementation(
          ({ where }: { where: { id: { in: string[] }; archivedAt: null } }) =>
            Promise.resolve(
              courses.filter(
                (item) =>
                  where.id.in.includes(item.id) &&
                  (where.archivedAt !== null || item.archivedAt === null),
              ),
            ),
        ),
    },
  };
  return { service: new OperationsService(prisma as never), prisma };
}

function makeStatefulService(options: {
  entries?: PopularEntry[];
  state?: { publishedAt: Date | null; publishedBy: string | null } | null;
  courses?: PopularCourse[];
} = {}) {
  let entries = [...(options.entries ?? [])];
  let state = options.state ? { ...options.state } : null;
  const courses = options.courses ?? [];
  const stateRow = () => (state ? { id: 'singleton', ...state } : null);
  const prisma = {
    popularCourseEntry: {
      findMany: jest.fn(
        ({ orderBy }: { orderBy: { sortOrder: 'asc' | 'desc' } }) =>
          Promise.resolve(
            [...entries].sort((a, b) =>
              orderBy.sortOrder === 'asc'
                ? a.sortOrder - b.sortOrder
                : b.sortOrder - a.sortOrder,
            ),
          ),
      ),
      deleteMany: jest.fn(() => {
        entries = [];
        return Promise.resolve({ count: 0 });
      }),
      create: jest.fn(({ data }: { data: PopularEntry }) => {
        entries.push(data);
        return Promise.resolve(data);
      }),
    },
    popularCoursesState: {
      findUnique: jest.fn(() => Promise.resolve(stateRow())),
      updateMany: jest.fn(
        ({
          where,
          data,
        }: {
          where: { id: string };
          data: { publishedAt?: Date | null; publishedBy?: string | null };
        }) => {
          if (!state || where.id !== 'singleton') {
            return Promise.resolve({ count: 0 });
          }
          state = { ...state, ...data };
          return Promise.resolve({ count: 1 });
        },
      ),
      upsert: jest.fn(
        ({
          create,
          update,
        }: {
          create: { publishedAt: Date; publishedBy: string | null };
          update: { publishedAt: Date; publishedBy: string | null };
        }) => {
          state = state
            ? { ...state, ...update }
            : {
                publishedAt: create.publishedAt,
                publishedBy: create.publishedBy,
              };
          return Promise.resolve(stateRow());
        },
      ),
    },
    commerceCourse: {
      findMany: jest.fn(
        ({ where }: { where: { id: { in: string[] }; archivedAt: null } }) =>
          Promise.resolve(
            courses.filter(
              (item) =>
                where.id.in.includes(item.id) &&
                (where.archivedAt !== null || item.archivedAt === null),
            ),
          ),
      ),
    },
    courseAuthoringActivity: {
      create: jest.fn(() => Promise.resolve({})),
    },
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation(
    (callback: (tx: typeof prisma) => Promise<unknown>) => callback(prisma),
  );
  return { service: new OperationsService(prisma as never), prisma };
}

describe('OperationsService.getPublishedPopular (Portal v1 运营位投影)', () => {
  it('returns the unpublished empty payload before Popular Courses is published', async () => {
    const entries = [{ courseId: 'course-a', sortOrder: 0 }];
    const courses = [course('course-a')];

    for (const state of [null, { publishedAt: null, publishedBy: null }]) {
      const { service } = makeService({ entries, state, courses });
      await expect(service.getPublishedPopular()).resolves.toEqual({
        published: false,
        courses: [],
      });
    }
  });

  it('returns published courses in ascending sortOrder', async () => {
    const { service, prisma } = makeService({
      entries: [
        { courseId: 'course-c', sortOrder: 2 },
        { courseId: 'course-a', sortOrder: 0 },
        { courseId: 'course-b', sortOrder: 1 },
      ],
      state: {
        publishedAt: new Date('2026-12-24T00:00:00.000Z'),
        publishedBy: 'emp-1',
      },
      courses: [course('course-a'), course('course-b'), course('course-c')],
    });

    await expect(service.getPublishedPopular()).resolves.toEqual({
      published: true,
      courses: [{ id: 'course-a' }, { id: 'course-b' }, { id: 'course-c' }],
    });
    expect(prisma.popularCourseEntry.findMany).toHaveBeenCalledWith({
      orderBy: { sortOrder: 'asc' },
    });
  });

  it('skips HIDDEN, OFFLINE, archived and deleted courses while keeping the rest in order', async () => {
    const { service, prisma } = makeService({
      entries: [
        { courseId: 'course-online', sortOrder: 0 },
        { courseId: 'course-hidden', sortOrder: 1 },
        { courseId: 'course-offline', sortOrder: 2 },
        { courseId: 'course-archived', sortOrder: 3 },
        { courseId: 'course-deleted', sortOrder: 4 },
        { courseId: 'course-online-2', sortOrder: 5 },
      ],
      state: {
        publishedAt: new Date('2026-12-24T00:00:00.000Z'),
        publishedBy: null,
      },
      courses: [
        course('course-online'),
        course('course-hidden', { liveStatus: 'HIDDEN' }),
        course('course-offline', { liveStatus: 'OFFLINE' }),
        course('course-archived', {
          archivedAt: new Date('2026-12-23T00:00:00.000Z'),
        }),
        course('course-online-2'),
      ],
    });

    await expect(service.getPublishedPopular()).resolves.toEqual({
      published: true,
      courses: [{ id: 'course-online' }, { id: 'course-online-2' }],
    });
    expect(prisma.commerceCourse.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: {
            in: [
              'course-online',
              'course-hidden',
              'course-offline',
              'course-archived',
              'course-deleted',
              'course-online-2',
            ],
          },
          archivedAt: null,
        },
      }),
    );
  });

  it('stays published with an empty list when every configured course is no longer online', async () => {
    const { service } = makeService({
      entries: [{ courseId: 'course-hidden', sortOrder: 0 }],
      state: {
        publishedAt: new Date('2026-12-24T00:00:00.000Z'),
        publishedBy: null,
      },
      courses: [course('course-hidden', { liveStatus: 'HIDDEN' })],
    });

    await expect(service.getPublishedPopular()).resolves.toEqual({
      published: true,
      courses: [],
    });
  });

  it('keeps the admin read model unchanged (invalid entries remain visible with their flags)', async () => {
    const { service } = makeService({
      entries: [
        { courseId: 'course-online', sortOrder: 0 },
        { courseId: 'course-hidden', sortOrder: 1 },
      ],
      state: {
        publishedAt: new Date('2026-12-24T00:00:00.000Z'),
        publishedBy: 'emp-1',
      },
      courses: [
        course('course-online'),
        course('course-hidden', { liveStatus: 'HIDDEN' }),
      ],
    });

    const popular = await service.getPopular();
    expect(popular.items.map((item) => [item.courseId, item.invalid])).toEqual([
      ['course-online', false],
      ['course-hidden', true],
    ]);
    expect(popular.publishedAt).toEqual(new Date('2026-12-24T00:00:00.000Z'));
  });
});

describe('OperationsService.savePopular publication semantics', () => {
  it('unpublishes saved changes until Popular Courses is published again', async () => {
    const { service, prisma } = makeStatefulService({
      entries: [{ courseId: 'course-a', sortOrder: 0 }],
      courses: [course('course-a'), course('course-b')],
    });
    await service.publish('popular', 'emp-1', 'initial');
    await expect(service.getPublishedPopular()).resolves.toEqual({
      published: true,
      courses: [{ id: 'course-a' }],
    });

    const saved = await service.savePopular([
      { courseId: 'course-b' },
      { courseId: 'course-a' },
    ]);
    expect(saved.publishedAt).toBeNull();
    expect(saved.publishedBy).toBeNull();
    expect(saved.items.map((item) => item.courseId)).toEqual([
      'course-b',
      'course-a',
    ]);
    await expect(service.getPublishedPopular()).resolves.toEqual({
      published: false,
      courses: [],
    });
    expect(prisma.popularCoursesState.updateMany).toHaveBeenCalledWith({
      where: { id: 'singleton' },
      data: { publishedAt: null, publishedBy: null },
    });

    await service.publish('popular', 'emp-2', 're-published');
    await expect(service.getPublishedPopular()).resolves.toEqual({
      published: true,
      courses: [{ id: 'course-b' }, { id: 'course-a' }],
    });
  });

  it('also unpublishes when an empty list is saved', async () => {
    const { service } = makeStatefulService({
      entries: [{ courseId: 'course-a', sortOrder: 0 }],
      courses: [course('course-a')],
    });
    await service.publish('popular', 'emp-1');
    await service.savePopular([]);

    await expect(service.getPublishedPopular()).resolves.toEqual({
      published: false,
      courses: [],
    });
  });

  it('keeps an unpublished list unpublished without creating a state row', async () => {
    const { service, prisma } = makeStatefulService({
      courses: [course('course-a')],
    });
    await service.savePopular([{ courseId: 'course-a' }]);

    await expect(service.getPublishedPopular()).resolves.toEqual({
      published: false,
      courses: [],
    });
    expect(prisma.popularCoursesState.updateMany).toHaveBeenCalledWith({
      where: { id: 'singleton' },
      data: { publishedAt: null, publishedBy: null },
    });
    expect(prisma.popularCoursesState.upsert).not.toHaveBeenCalled();
  });
});
