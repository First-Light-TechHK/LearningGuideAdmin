import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { CommerceCoursesService } from './commerce-courses.service';
import type { LegacyRevision } from './course-write';
import { effectiveLessonNumber } from './lesson-numbering';

const noopRevision: LegacyRevision = () => Promise.resolve(() => undefined);
const previousAppEnv = process.env.APP_ENV;

function useEnv(value: string | undefined) {
  if (value === undefined) delete process.env.APP_ENV;
  else process.env.APP_ENV = value;
}

afterEach(() => {
  useEnv(previousAppEnv);
});

function p2002() {
  return new Prisma.PrismaClientKnownRequestError('duplicate', {
    code: 'P2002',
    meta: { target: ['code'] },
    clientVersion: '6.19.3',
  });
}

function informationService(options: {
  env: string;
  course?: { code: string; learningLanguages: string[]; categoryId: string | null };
  categories?: Record<string, string>;
  lessons?: Array<{ id: string; code: string; sortOrder: number; archivedAt?: Date | null }>;
  codeUpdateError?: Error;
}) {
  useEnv(options.env);
  const course = options.course ?? {
    code: 'S001',
    learningLanguages: ['en-GB'],
    categoryId: 'cat-science',
  };
  const categories = options.categories ?? {
    'cat-science': 'Science',
    'cat-society': 'Society',
  };
  const lessons = (options.lessons ?? []).map((lesson) => ({
    archivedAt: null,
    ...lesson,
  }));
  const tx = {
    commerceCourse: {
      findUniqueOrThrow: jest.fn().mockImplementation(() => Promise.resolve({ ...course })),
      findUnique: jest.fn().mockImplementation(({ select }: { select?: { liveVersionId?: boolean } }) =>
        Promise.resolve(select?.liveVersionId ? { liveVersionId: null } : { ...course }),
      ),
      update: jest.fn().mockImplementation(({ data }: { data: { code?: string; hasDraft?: boolean } }) => {
        if (data.code && options.codeUpdateError) return Promise.reject(options.codeUpdateError);
        if (data.code) course.code = data.code;
        return Promise.resolve({});
      }),
    },
    courseCatalogueEntry: {
      findUnique: jest.fn().mockImplementation(({ where, select }: { where: { id: string }; select?: { name?: boolean } }) => {
        const name = categories[where.id];
        if (!name) return Promise.resolve(null);
        if (select?.name) return Promise.resolve({ name });
        return Promise.resolve({ id: where.id, status: 'ACTIVE', parentId: null });
      }),
    },
    lesson: {
      findMany: jest.fn().mockImplementation(() => Promise.resolve(lessons)),
      update: jest.fn().mockImplementation(({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const row = lessons.find((lesson) => lesson.id === where.id);
        if (row) Object.assign(row, data);
        return Promise.resolve(row);
      }),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    courseLocalization: { upsert: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    $transaction: jest.fn((run: (client: typeof tx) => Promise<unknown>) => run(tx)),
  };
  const publishing = {
    recordHistory: jest.fn().mockResolvedValue({}),
    completenessForDraft: jest.fn(),
  };
  const service = new CommerceCoursesService(
    prisma as never,
    {} as never,
    publishing as never,
  );
  jest.spyOn(service, 'detail').mockResolvedValue({} as never);
  return { service, tx, prisma, publishing, lessons };
}

describe('Sandbox Course ID rules in updateInformation', () => {
  it('rejects a Course ID that does not match the effective category prefix before writing', async () => {
    const { service, tx, publishing } = informationService({
      env: 'SANDBOX',
      course: { code: 'S001', learningLanguages: ['en-GB'], categoryId: null },
      categories: { 'cat-science': 'Science' },
    });

    await expect(
      service.updateInformation('c1', { categoryId: 'cat-science', code: 'C123' }, null, noopRevision),
    ).rejects.toMatchObject({
      response: {
        code: 'COURSE_CODE_INVALID',
        message: 'Course ID must be S followed by 3 digits for Science.',
        details: { field: 'code' },
      },
    });
    expect(tx.commerceCourse.update).not.toHaveBeenCalled();
    expect(tx.lesson.findMany).not.toHaveBeenCalled();
    expect(publishing.recordHistory).not.toHaveBeenCalled();
  });

  it('validates against the stored category when no category is being changed', async () => {
    const { service, tx } = informationService({
      env: 'SANDBOX',
      course: { code: 'S001', learningLanguages: ['en-GB'], categoryId: 'cat-science' },
      categories: { 'cat-science': 'Science' },
    });
    await expect(
      service.updateInformation('c1', { code: 'C123' }, null, noopRevision),
    ).rejects.toMatchObject({
      response: {
        code: 'COURSE_CODE_INVALID',
        message: 'Course ID must be S followed by 3 digits for Science.',
      },
    });
    expect(tx.commerceCourse.update).not.toHaveBeenCalled();
  });

  it('cascades a Course ID change to every lesson code and sortOrder (including archived lessons)', async () => {
    const archivedAt = new Date('2026-01-01T00:00:00Z');
    const { service, tx, publishing } = informationService({
      env: 'SANDBOX',
      course: { code: 'S001', learningLanguages: ['en-GB'], categoryId: 'cat-science' },
      categories: { 'cat-science': 'Science' },
      lessons: [
        { id: 'la', code: 'S001-L01', sortOrder: 1 },
        { id: 'lb', code: 'L003', sortOrder: 3 },
        { id: 'lx', code: 'S001-L09', sortOrder: 9, archivedAt },
      ],
    });
    await service.updateInformation('c1', { code: 's002' }, 'emp-1', noopRevision);

    expect(tx.commerceCourse.update).toHaveBeenCalledWith({
      where: { id: 'c1' },
      data: { code: 'S002' },
    });
    expect(publishing.recordHistory).toHaveBeenCalledWith(
      'c1',
      'CHANGE_COURSE_CODE',
      { from: 'S001', to: 'S002' },
      'emp-1',
      undefined,
      tx,
    );
    expect(tx.lesson.update).toHaveBeenCalledWith({
      where: { id: 'la' },
      data: { code: 'S002-L01', sortOrder: 1 },
    });
    expect(tx.lesson.update).toHaveBeenCalledWith({
      where: { id: 'lb' },
      data: { code: 'S002-L03', sortOrder: 3 },
    });
    expect(tx.lesson.update).toHaveBeenCalledWith({
      where: { id: 'lx' },
      data: { code: 'S002-L09', sortOrder: 9 },
    });
  });

  it('gives an archived lesson with the same effective number a retired code instead of failing on a duplicate target', async () => {
    const archivedAt = new Date('2026-01-01T00:00:00Z');
    const { service, tx, lessons } = informationService({
      env: 'SANDBOX',
      course: { code: 'S001', learningLanguages: ['en-GB'], categoryId: 'cat-science' },
      categories: { 'cat-science': 'Science' },
      lessons: [
        { id: 'la', code: 'S001-L01', sortOrder: 1 },
        // Legacy restore leftover: no trailing digit, so the effective number falls back to sortOrder.
        { id: 'lx', code: '~tmp-00000000-0000-4000-8000-00000000000a', sortOrder: 1, archivedAt },
      ],
    });
    await service.updateInformation('c1', { code: 'S002' }, null, noopRevision);

    const active = lessons.find((lesson) => lesson.id === 'la')!;
    const archived = lessons.find((lesson) => lesson.id === 'lx')!;
    expect(active).toMatchObject({ code: 'S002-L01', sortOrder: 1 });
    expect(archived.archivedAt).toBeInstanceOf(Date);
    expect(archived.code).toBe('~retired-lx-L01');
    expect(effectiveLessonNumber(archived)).toBe(1);
    expect(tx.lesson.update).toHaveBeenCalledWith({
      where: { id: 'lx' },
      data: { code: '~retired-lx-L01', sortOrder: 1 },
    });
  });

  it('maps a residual lesson P2002 during cascade to 409 LESSON_CODE_DUPLICATE', async () => {
    const { service, tx } = informationService({
      env: 'SANDBOX',
      course: { code: 'S001', learningLanguages: ['en-GB'], categoryId: 'cat-science' },
      categories: { 'cat-science': 'Science' },
      lessons: [{ id: 'la', code: 'S001-L01', sortOrder: 1 }],
    });
    tx.lesson.update.mockRejectedValueOnce(p2002());
    await expect(
      service.updateInformation('c1', { code: 'S002' }, null, noopRevision),
    ).rejects.toMatchObject({
      response: { code: 'LESSON_CODE_DUPLICATE', details: { field: 'code' } },
    });
  });

  it('maps a conflicting Course ID to 409 COURSE_CODE_DUPLICATE without cascading', async () => {
    const { service, tx, publishing } = informationService({
      env: 'SANDBOX',
      codeUpdateError: p2002(),
      lessons: [{ id: 'la', code: 'S001-L01', sortOrder: 1 }],
    });
    await expect(
      service.updateInformation('c1', { code: 'S002' }, null, noopRevision),
    ).rejects.toMatchObject({
      response: { code: 'COURSE_CODE_DUPLICATE', details: { field: 'code' } },
    });
    expect(tx.lesson.findMany).not.toHaveBeenCalled();
    expect(publishing.recordHistory).not.toHaveBeenCalled();
  });

  it('keeps the generic Course ID rule and cascades for categories without a prefix', async () => {
    const { service, tx } = informationService({
      env: 'SANDBOX',
      course: { code: 'C010', learningLanguages: ['en-GB'], categoryId: 'cat-society' },
      categories: { 'cat-society': 'Society' },
      lessons: [{ id: 'la', code: 'C010-L01', sortOrder: 1 }],
    });
    await service.updateInformation('c1', { code: 'Society-2026_A' }, null, noopRevision);
    expect(tx.commerceCourse.update).toHaveBeenCalledWith({
      where: { id: 'c1' },
      data: { code: 'SOCIETY-2026_A' },
    });
    expect(tx.lesson.update).toHaveBeenCalledWith({
      where: { id: 'la' },
      data: { code: 'SOCIETY-2026_A-L01', sortOrder: 1 },
    });
  });

  it('leaves non-Sandbox validation and lesson codes unchanged', async () => {
    const { service, tx } = informationService({
      env: 'DEV',
      course: { code: 'C001', learningLanguages: ['en-GB'], categoryId: 'cat-science' },
      lessons: [{ id: 'la', code: 'L001', sortOrder: 1 }],
    });
    await service.updateInformation('c1', { code: 'SCI_2026-A' }, null, noopRevision);
    expect(tx.commerceCourse.update).toHaveBeenCalledWith({
      where: { id: 'c1' },
      data: { code: 'SCI_2026-A' },
    });
    expect(tx.lesson.findMany).not.toHaveBeenCalled();
    expect(tx.lesson.update).not.toHaveBeenCalled();
  });
});

function createCourseService(options: { env: string; categoryName?: string | null }) {
  useEnv(options.env);
  const keys: string[] = [];
  const tx = {
    $queryRaw: jest.fn().mockImplementation((_parts: TemplateStringsArray, ...values: unknown[]) => {
      if (values.length) keys.push(String(values[0]));
      return Promise.resolve([{ n: 1 }]);
    }),
    courseCodeReservation: { findUnique: jest.fn().mockResolvedValue(null) },
    courseCatalogueEntry: {
      findUnique: jest.fn().mockImplementation(({ where, select }: { where: { id: string }; select?: { name?: boolean } }) => {
        if (select?.name) {
          return Promise.resolve(options.categoryName === undefined ? null : { name: options.categoryName });
        }
        return Promise.resolve({ id: where.id, status: 'ACTIVE', parentId: null });
      }),
    },
    commerceCourse: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockImplementation(({ data }: { data: { code: string } }) =>
        Promise.resolve({ id: 'new-course', ...data }),
      ),
    },
  };
  const prisma = {
    $transaction: jest.fn((run: (client: typeof tx) => Promise<unknown>) => run(tx)),
  };
  const publishing = { recordHistory: jest.fn().mockResolvedValue({}) };
  const service = new CommerceCoursesService(prisma as never, {} as never, publishing as never);
  jest.spyOn(service, 'detail').mockResolvedValue({ id: 'new-course' } as never);
  return { service, tx, keys };
}

const createBody = (categoryId: string) => ({
  titles: { 'en-GB': 'Modeling Life', 'zh-CN': '建模人生' },
  defaultContentLanguage: 'en-GB',
  learningLanguages: ['en-GB'],
  learningMode: 'VIDEO_AND_TEXT',
  categoryId,
});

describe('Sandbox next-code and createCourse allocation', () => {
  function nextCodeService(options: { env: string; categories?: Record<string, string>; taken?: string[] }) {
    useEnv(options.env);
    const categories = options.categories ?? { 'cat-science': 'Science', 'cat-society': 'Society' };
    const taken = new Set(options.taken ?? []);
    const prisma = {
      courseCatalogueEntry: {
        findUnique: jest.fn().mockImplementation(({ where, select }: { where: { id: string }; select?: { name?: boolean } }) => {
          if (!categories[where.id]) return Promise.resolve(null);
          return Promise.resolve(select?.name ? { name: categories[where.id] } : { id: where.id });
        }),
      },
      courseCodeReservation: {
        findUnique: jest.fn().mockImplementation(({ where }: { where: { code: string } }) =>
          Promise.resolve(taken.has(where.code) ? { code: where.code } : null),
        ),
      },
      $queryRaw: jest.fn().mockImplementation(([sql]: TemplateStringsArray) =>
        Promise.resolve(sql.includes('SELECT') ? [{ next: 1 }] : [{ n: 1 }]),
      ),
    };
    const service = new CommerceCoursesService(prisma as never, {} as never, {} as never);
    return { service, prisma };
  }

  it('uses the category prefix counter and skips reserved codes in Sandbox', async () => {
    const { service, prisma } = nextCodeService({ env: 'SANDBOX', taken: ['S001'] });
    await expect(service.nextCode('cat-science')).resolves.toEqual({ code: 'S002' });
    expect(prisma.courseCatalogueEntry.findUnique).toHaveBeenCalledWith({
      where: { id: 'cat-science' },
      select: { name: true },
    });
    expect(prisma.$queryRaw.mock.calls[0][1]).toBe('course:S');
  });

  it('falls back to the global C counter for categories without a prefix, unknown categories, or missing categoryId', async () => {
    const society = nextCodeService({ env: 'SANDBOX' });
    await expect(society.service.nextCode('cat-society')).resolves.toEqual({ code: 'C001' });
    expect(society.prisma.$queryRaw.mock.calls[0][1]).toBe('course');
    await expect(society.service.nextCode('missing')).resolves.toEqual({ code: 'C001' });
    await expect(society.service.nextCode()).resolves.toEqual({ code: 'C001' });
  });

  it('keeps the global C counter outside Sandbox even for Science', async () => {
    const { service, prisma } = nextCodeService({ env: 'DEV' });
    await expect(service.nextCode('cat-science')).resolves.toEqual({ code: 'C001' });
    expect(prisma.$queryRaw.mock.calls[0][1]).toBe('course');
    expect(prisma.courseCatalogueEntry.findUnique).not.toHaveBeenCalled();
  });

  it('allocates S001 from the category prefix counter when creating a Science course in Sandbox', async () => {
    const { service, tx, keys } = createCourseService({ env: 'SANDBOX', categoryName: 'Science' });
    await service.createCourse(createBody('cat-science'), 'emp-1');
    expect(tx.commerceCourse.create.mock.calls[0][0].data.code).toBe('S001');
    expect(keys).toEqual(['course:S']);
  });

  it.each([
    ['Chinese Humanities', 'cat-e', 'E001', 'course:E'],
    ['European Humanities', 'cat-w', 'W001', 'course:W'],
  ])('allocates the %s prefix on create', async (categoryName, categoryId, expectedCode, expectedKey) => {
    const { service, tx, keys } = createCourseService({ env: 'SANDBOX', categoryName });
    await service.createCourse(createBody(categoryId), 'emp-1');
    expect(tx.commerceCourse.create.mock.calls[0][0].data.code).toBe(expectedCode);
    expect(keys).toEqual([expectedKey]);
  });

  it('keeps the global C counter for Society and for non-Sandbox courses', async () => {
    const society = createCourseService({ env: 'SANDBOX', categoryName: 'Society' });
    await society.service.createCourse(createBody('cat-society'), null);
    expect(society.tx.commerceCourse.create.mock.calls[0][0].data.code).toBe('C001');
    expect(society.keys).toEqual(['course']);

    const dev = createCourseService({ env: 'DEV', categoryName: 'Science' });
    await dev.service.createCourse(createBody('cat-science'), null);
    expect(dev.tx.commerceCourse.create.mock.calls[0][0].data.code).toBe('C001');
    expect(dev.keys).toEqual(['course']);
  });
});

type LessonRow = {
  id: string;
  courseId: string;
  code: string;
  sortOrder: number;
  archivedAt: Date | null;
};

function lessonService(options: {
  env: string;
  courseCode?: string;
  lessons?: Array<Partial<LessonRow> & { id: string; code: string; sortOrder: number }>;
}) {
  useEnv(options.env);
  const courseCode = options.courseCode ?? 'S001';
  const state = {
    lessons: (options.lessons ?? []).map((lesson) => ({
      courseId: 'c1',
      archivedAt: null,
      ...lesson,
    })) as LessonRow[],
    nextId: 1,
  };
  const sorted = (rows: LessonRow[]) => [...rows];
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{ n: 2 }]),
    commerceCourse: {
      findUniqueOrThrow: jest.fn().mockResolvedValue({
        defaultContentLanguage: 'en-GB',
        revision: 1,
        code: courseCode,
      }),
      findUnique: jest.fn().mockResolvedValue({ liveVersionId: null }),
      update: jest.fn().mockResolvedValue({}),
    },
    lesson: {
      findMany: jest.fn().mockImplementation(({ where, orderBy }: {
        where?: { courseId?: string; archivedAt?: null; id?: { in: string[] } };
        orderBy?: { sortOrder?: 'asc' | 'desc' };
      }) => {
        let rows = state.lessons.filter((lesson) => (!where?.courseId || lesson.courseId === where.courseId));
        if (where?.archivedAt === null) rows = rows.filter((lesson) => lesson.archivedAt === null);
        if (where?.id?.in) rows = rows.filter((lesson) => where.id!.in!.includes(lesson.id));
        if (orderBy?.sortOrder === 'desc') rows.sort((a, b) => b.sortOrder - a.sortOrder);
        else if (orderBy?.sortOrder === 'asc') rows.sort((a, b) => a.sortOrder - b.sortOrder);
        return Promise.resolve(sorted(rows));
      }),
      findFirst: jest.fn().mockImplementation(({ where, orderBy }: {
        where: { courseId: string; archivedAt: null };
        orderBy: { sortOrder: 'asc' | 'desc' };
      }) => {
        const rows = state.lessons.filter(
          (lesson) => lesson.courseId === where.courseId && lesson.archivedAt === null,
        );
        rows.sort((a, b) => orderBy.sortOrder === 'desc' ? b.sortOrder - a.sortOrder : a.sortOrder - b.sortOrder);
        return Promise.resolve(rows[0] ? { sortOrder: rows[0].sortOrder } : null);
      }),
      findUnique: jest.fn().mockImplementation(({ where }: {
        where: { id?: string; courseId_code?: { courseId: string; code: string } };
      }) => {
        if (where.id) return Promise.resolve(state.lessons.find((lesson) => lesson.id === where.id) ?? null);
        if (where.courseId_code) {
          return Promise.resolve(
            state.lessons.find(
              (lesson) =>
                lesson.courseId === where.courseId_code!.courseId &&
                lesson.code === where.courseId_code!.code,
            ) ?? null,
          );
        }
        return Promise.resolve(null);
      }),
      create: jest.fn().mockImplementation(({ data }: {
        data: { courseId: string; code: string; sortOrder: number };
      }) => {
        const row: LessonRow = {
          id: `new-${state.nextId++}`,
          courseId: data.courseId,
          code: data.code,
          sortOrder: data.sortOrder,
          archivedAt: null,
        };
        state.lessons.push(row);
        return Promise.resolve(row);
      }),
      update: jest.fn().mockImplementation(({ where, data }: {
        where: { id: string };
        data: Partial<LessonRow>;
      }) => {
        const row = state.lessons.find((lesson) => lesson.id === where.id);
        if (!row) throw new Error(`missing lesson ${where.id}`);
        if (
          data.code &&
          state.lessons.some(
            (lesson) => lesson.id !== row.id && lesson.courseId === row.courseId && lesson.code === data.code,
          )
        ) {
          throw p2002();
        }
        // Mimic the two-statement transaction: a temp code is visible to the
        // next update, while the conflict check still uses the live table.
        Object.assign(row, data);
        return Promise.resolve(row);
      }),
      updateMany: jest.fn().mockImplementation(({ where, data }: {
        where: { id?: string; courseId?: string; archivedAt?: null };
        data: Partial<LessonRow>;
      }) => {
        const rows = state.lessons.filter(
          (lesson) =>
            (!where.id || lesson.id === where.id) &&
            (!where.courseId || lesson.courseId === where.courseId) &&
            (where.archivedAt !== null || lesson.archivedAt === null),
        );
        for (const row of rows) Object.assign(row, data);
        return Promise.resolve({ count: rows.length });
      }),
    },
    lessonLocalization: { upsert: jest.fn().mockResolvedValue({}) },
    lessonLegacyWrite: { upsert: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    $transaction: jest.fn((run: (client: typeof tx) => Promise<unknown>) => run(tx)),
  };
  const publishing = {
    recordHistory: jest.fn().mockResolvedValue({}),
    completenessForDraft: jest.fn(),
  };
  const service = new CommerceCoursesService(
    prisma as never,
    {} as never,
    publishing as never,
  );
  jest.spyOn(service, 'detail').mockResolvedValue({} as never);
  return { service, tx, prisma, state };
}

type LessonUpdateCall = {
  where: { id: string };
  data: Record<string, unknown>;
};

function lessonUpdateCalls(tx: ReturnType<typeof lessonService>['tx']) {
  return tx.lesson.update.mock.calls as unknown as Array<[LessonUpdateCall]>;
}

/** Reorder may only change Lesson.code / Lesson.sortOrder, never lesson content or child rows. */
function expectOnlyLessonOrderWrites(tx: ReturnType<typeof lessonService>['tx']) {
  const calls = lessonUpdateCalls(tx);
  expect(calls.length).toBeGreaterThan(0);
  for (const [call] of calls) {
    expect(
      Object.keys(call.data).every(
        (key) => key === 'code' || key === 'sortOrder',
      ),
    ).toBe(true);
  }
  expect(tx.lesson.create).not.toHaveBeenCalled();
  expect(tx.lesson.updateMany).not.toHaveBeenCalled();
  expect(tx.lessonLocalization.upsert).not.toHaveBeenCalled();
  expect(tx.lessonLegacyWrite.upsert).not.toHaveBeenCalled();
  const courseCalls = tx.commerceCourse.update.mock.calls as unknown as Array<
    [{ data: Record<string, unknown> }]
  >;
  for (const [call] of courseCalls) {
    // The generic write wrapper only stamps draft state; no course content fields.
    expect(
      Object.keys(call.data).every(
        (key) => key === 'hasDraft' || key === 'lifecycleStatus',
      ),
    ).toBe(true);
  }
}

describe('Sandbox lesson create rules', () => {
  it.each([undefined, null, '', 'abc', 0, 1.5, 10000])(
    'rejects missing or invalid lessonNumber %p before opening a transaction',
    async (lessonNumber) => {
      const { service, prisma } = lessonService({ env: 'SANDBOX' });
      await expect(
        service.createLesson('c1', { titles: { 'en-GB': 'Intro' }, lessonNumber } as never, noopRevision),
      ).rejects.toMatchObject({
        response: { code: 'LESSON_NUMBER_INVALID', details: { field: 'lessonNumber' } },
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    },
  );

  it('creates the lesson with Lesson ID <Course ID>-L<NN>, sortOrder = Lesson Number, and rejects duplicates from deleted lessons', async () => {
    const archivedAt = new Date('2026-01-01T00:00:00Z');
    const created = lessonService({
      env: 'SANDBOX',
      lessons: [
        { id: 'l1', code: 'S001-L01', sortOrder: 1 },
        { id: 'l3', code: 'S001-L03', sortOrder: 3, archivedAt },
      ],
    });
    await expect(
      created.service.createLesson(
        'c1',
        { titles: { 'en-GB': 'Second' }, lessonNumber: '02' } as never,
        noopRevision,
      ),
    ).resolves.toEqual({});
    expect(created.tx.lesson.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        courseId: 'c1',
        code: 'S001-L02',
        sortOrder: 2,
      }),
    });

    const duplicate = lessonService({
      env: 'SANDBOX',
      lessons: [{ id: 'l3', code: 'S001-L03', sortOrder: 3, archivedAt }],
    });
    await expect(
      duplicate.service.createLesson('c1', { titles: { 'en-GB': 'Third' }, lessonNumber: 3 }, noopRevision),
    ).rejects.toMatchObject({
      response: {
        code: 'LESSON_NUMBER_DUPLICATE',
        message: 'Lesson Number 3 is already used in this course (including deleted lessons).',
        details: { field: 'lessonNumber', lessonNumber: 3 },
      },
    });
    expect(duplicate.tx.lesson.create).not.toHaveBeenCalled();
  });

  it('normalizes older active Lesson IDs and sortOrders after creating while leaving archived rows alone', async () => {
    const archivedAt = new Date('2026-01-01T00:00:00Z');
    const { service, state } = lessonService({
      env: 'SANDBOX',
      lessons: [
        { id: 'l1', code: 'L001', sortOrder: 4 },
        { id: 'l3', code: 'L003', sortOrder: 9 },
        { id: 'old', code: 'L009', sortOrder: 9, archivedAt },
      ],
    });
    await service.createLesson('c1', { titles: { 'en-GB': 'Second' }, lessonNumber: 2 }, noopRevision);
    expect(state.lessons.find((lesson) => lesson.id === 'l1')).toMatchObject({ code: 'S001-L01', sortOrder: 1 });
    expect(state.lessons.find((lesson) => lesson.id === 'l3')).toMatchObject({ code: 'S001-L03', sortOrder: 3 });
    expect(state.lessons.find((lesson) => lesson.id === 'old')).toMatchObject({ code: 'L009', sortOrder: 9 });
  });

  it('maps a P2002 code conflict to LESSON_NUMBER_DUPLICATE', async () => {
    const { service, tx } = lessonService({
      env: 'SANDBOX',
      lessons: [{ id: 'l1', code: 'L001', sortOrder: 1 }],
    });
    // Force the database unique constraint to win the race after the duplicate pre-check.
    tx.lesson.findMany.mockResolvedValueOnce([]);
    tx.lesson.create.mockRejectedValueOnce(p2002());
    await expect(
      service.createLesson('c1', { titles: { 'en-GB': 'Intro' }, lessonNumber: 1 }, noopRevision),
    ).rejects.toMatchObject({
      response: { code: 'LESSON_NUMBER_DUPLICATE', details: { field: 'lessonNumber', lessonNumber: 1 } },
    });
  });

  it('keeps the non-Sandbox allocator and ignores lessonNumber', async () => {
    const { service, tx, state } = lessonService({
      env: 'DEV',
      courseCode: 'C001',
      lessons: [{ id: 'old', code: 'L001', sortOrder: 1 }],
    });
    await service.createLesson('c1', { titles: { 'en-GB': 'Second' }, lessonNumber: 99 }, noopRevision);
    expect(tx.lesson.create.mock.calls[0][0].data).toMatchObject({
      courseId: 'c1',
      code: 'L002',
      sortOrder: 2,
    });
    expect(state.lessons.find((lesson) => lesson.id === 'old')).toMatchObject({
      code: 'L001',
      sortOrder: 1,
    });
  });
});

describe('Sandbox lesson update rules', () => {
  it('renumbers a lesson by updating its code and sortOrder in the same transaction', async () => {
    const { service, tx, state } = lessonService({
      env: 'SANDBOX',
      lessons: [
        { id: 'l1', code: 'S001-L01', sortOrder: 1 },
        { id: 'l3', code: 'S001-L03', sortOrder: 3 },
      ],
    });
    await service.updateLesson('c1', 'l1', { lessonNumber: 2 }, noopRevision);
    expect(tx.lesson.update).toHaveBeenCalledWith({
      where: { id: 'l1' },
      data: { code: 'S001-L02', sortOrder: 2 },
    });
    expect(state.lessons.find((lesson) => lesson.id === 'l1')).toMatchObject({
      code: 'S001-L02',
      sortOrder: 2,
    });
  });

  it('rejects a duplicate number against active or deleted lessons without writing', async () => {
    const archivedAt = new Date('2026-01-01T00:00:00Z');
    const { service, tx } = lessonService({
      env: 'SANDBOX',
      lessons: [
        { id: 'l1', code: 'S001-L01', sortOrder: 1 },
        { id: 'l2', code: 'S001-L02', sortOrder: 2, archivedAt },
      ],
    });
    await expect(
      service.updateLesson('c1', 'l1', { lessonNumber: 2 }, noopRevision),
    ).rejects.toMatchObject({
      response: {
        code: 'LESSON_NUMBER_DUPLICATE',
        message: 'Lesson Number 2 is already used in this course (including deleted lessons).',
        details: { field: 'lessonNumber', lessonNumber: 2 },
      },
    });
    expect(tx.lesson.update).not.toHaveBeenCalled();
  });

  it('maps a P2002 race on renumbering to LESSON_NUMBER_DUPLICATE', async () => {
    const { service, tx } = lessonService({
      env: 'SANDBOX',
      lessons: [{ id: 'l1', code: 'S001-L01', sortOrder: 1 }],
    });
    tx.lesson.findMany.mockResolvedValueOnce([]);
    tx.lesson.update.mockRejectedValueOnce(p2002());
    await expect(
      service.updateLesson('c1', 'l1', { lessonNumber: 2 }, noopRevision),
    ).rejects.toMatchObject({
      response: { code: 'LESSON_NUMBER_DUPLICATE', details: { field: 'lessonNumber', lessonNumber: 2 } },
    });
  });

  it('keeps the code immutability error and non-Sandbox behavior', async () => {
    const sandbox = lessonService({
      env: 'SANDBOX',
      lessons: [{ id: 'l1', code: 'S001-L01', sortOrder: 1 }],
    });
    await expect(
      sandbox.service.updateLesson('c1', 'l1', { code: 'S001-L02' }, noopRevision),
    ).rejects.toMatchObject({ response: { code: 'LESSON_ID_IMMUTABLE' } });

    const dev = lessonService({
      env: 'DEV',
      lessons: [{ id: 'l1', code: 'L001', sortOrder: 1 }],
    });
    await dev.service.updateLesson('c1', 'l1', { lessonNumber: 5, title: 'Updated' }, noopRevision);
    expect(dev.tx.lesson.update).not.toHaveBeenCalled();
    expect(dev.tx.lessonLocalization.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ update: { title: 'Updated' } }),
    );
    expect(dev.state.lessons[0]).toMatchObject({ code: 'L001', sortOrder: 1 });
  });
});

describe('Sandbox lesson delete and reorder rules', () => {
  it('archives without compacting the remaining sortOrders in Sandbox', async () => {
    const { service, tx, state } = lessonService({
      env: 'SANDBOX',
      lessons: [
        { id: 'l1', code: 'S001-L01', sortOrder: 1 },
        { id: 'l2', code: 'S001-L03', sortOrder: 3 },
        { id: 'l3', code: 'S001-L05', sortOrder: 5 },
      ],
    });
    await service.deleteLesson('c1', 'l2', noopRevision);
    expect(state.lessons.find((lesson) => lesson.id === 'l2')?.archivedAt).toBeInstanceOf(Date);
    expect(state.lessons.find((lesson) => lesson.id === 'l1')).toMatchObject({ sortOrder: 1 });
    expect(state.lessons.find((lesson) => lesson.id === 'l3')).toMatchObject({ sortOrder: 5 });
    expect(tx.lesson.update).not.toHaveBeenCalled();
  });

  it('keeps the existing sortOrder compaction outside Sandbox', async () => {
    const { service, tx, state } = lessonService({
      env: 'DEV',
      lessons: [
        { id: 'l1', code: 'L001', sortOrder: 1 },
        { id: 'l2', code: 'L002', sortOrder: 2 },
        { id: 'l3', code: 'L003', sortOrder: 3 },
      ],
    });
    await service.deleteLesson('c1', 'l2', noopRevision);
    expect(tx.lesson.update).toHaveBeenCalledWith({
      where: { id: 'l3' },
      data: { sortOrder: 2 },
    });
    expect(state.lessons.find((lesson) => lesson.id === 'l3')?.sortOrder).toBe(2);
  });

});

describe('lesson reorder outside Sandbox', () => {
  it('moves the active Lesson ID slots with the new order and leaves no temporary code', async () => {
    const { service, tx, state } = lessonService({
      env: 'DEV',
      courseCode: 'C001',
      lessons: [
        { id: 'l1', code: 'L001', sortOrder: 1 },
        { id: 'l2', code: 'L002', sortOrder: 2 },
        { id: 'l3', code: 'L003', sortOrder: 3 },
      ],
    });
    await service.reorderLessons('c1', ['l3', 'l1', 'l2'], noopRevision);
    expect(
      state.lessons.map((lesson) => [lesson.id, lesson.code, lesson.sortOrder]),
    ).toEqual([
      ['l1', 'L002', 2],
      ['l2', 'L003', 3],
      ['l3', 'L001', 1],
    ]);
    const ordered = [...state.lessons].sort(
      (a, b) => a.sortOrder - b.sortOrder,
    );
    expect(ordered.map((lesson) => [lesson.id, lesson.code])).toEqual([
      ['l3', 'L001'],
      ['l1', 'L002'],
      ['l2', 'L003'],
    ]);
    expect(state.lessons.some((lesson) => lesson.code.startsWith('~tmp-'))).toBe(
      false,
    );
    expectOnlyLessonOrderWrites(tx);
  });

  it('assigns only the active Lesson ID slots and never touches archived lessons', async () => {
    const archivedAt = new Date('2026-01-01T00:00:00Z');
    const { service, tx, state } = lessonService({
      env: 'DEV',
      lessons: [
        { id: 'l1', code: 'L001', sortOrder: 1 },
        { id: 'l2', code: 'L002', sortOrder: 2, archivedAt },
        { id: 'l3', code: 'L003', sortOrder: 2 },
      ],
    });
    await service.reorderLessons('c1', ['l3', 'l1'], noopRevision);
    expect(state.lessons.find((lesson) => lesson.id === 'l3')).toMatchObject({
      code: 'L001',
      sortOrder: 1,
    });
    expect(state.lessons.find((lesson) => lesson.id === 'l1')).toMatchObject({
      code: 'L003',
      sortOrder: 2,
    });
    const archived = state.lessons.find((lesson) => lesson.id === 'l2');
    expect(archived).toMatchObject({ code: 'L002', sortOrder: 2 });
    expect(archived?.archivedAt).toBe(archivedAt);
    const activeCodes = state.lessons
      .filter((lesson) => !lesson.archivedAt)
      .map((lesson) => lesson.code)
      .sort();
    expect(activeCodes).toEqual(['L001', 'L003']);
    expectOnlyLessonOrderWrites(tx);
  });

  it('rotates imported custom Lesson IDs without adding or dropping codes', async () => {
    const { service, tx, state } = lessonService({
      env: 'DEV',
      lessons: [
        { id: 'l1', code: 'LS-3', sortOrder: 1 },
        { id: 'l2', code: 'LS-1', sortOrder: 2 },
        { id: 'l3', code: 'LS-2', sortOrder: 3 },
      ],
    });
    await service.reorderLessons('c1', ['l3', 'l1', 'l2'], noopRevision);
    expect(state.lessons.find((lesson) => lesson.id === 'l3')).toMatchObject({
      code: 'LS-3',
      sortOrder: 1,
    });
    expect(state.lessons.find((lesson) => lesson.id === 'l1')).toMatchObject({
      code: 'LS-1',
      sortOrder: 2,
    });
    expect(state.lessons.find((lesson) => lesson.id === 'l2')).toMatchObject({
      code: 'LS-2',
      sortOrder: 3,
    });
    expect(new Set(state.lessons.map((lesson) => lesson.code))).toEqual(
      new Set(['LS-3', 'LS-1', 'LS-2']),
    );
    expectOnlyLessonOrderWrites(tx);
  });

  it('is a no-op when the order is unchanged and already aligned', async () => {
    const { service, tx, prisma } = lessonService({
      env: 'DEV',
      lessons: [
        { id: 'l1', code: 'L001', sortOrder: 1 },
        { id: 'l2', code: 'L002', sortOrder: 2 },
        { id: 'l3', code: 'L003', sortOrder: 3 },
      ],
    });
    await service.reorderLessons('c1', ['l1', 'l2', 'l3'], noopRevision);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.lesson.update).not.toHaveBeenCalled();
    expect(tx.commerceCourse.update).not.toHaveBeenCalled();
  });
});

describe('lesson reorder inside Sandbox', () => {
  it('reassigns the active Lesson Number slots and Lesson IDs to the new order', async () => {
    const { service, tx, state } = lessonService({
      env: 'SANDBOX',
      courseCode: 'S001',
      lessons: [
        { id: 'l1', code: 'S001-L01', sortOrder: 1 },
        { id: 'l2', code: 'S001-L02', sortOrder: 2 },
        { id: 'l3', code: 'S001-L03', sortOrder: 3 },
      ],
    });
    await service.reorderLessons('c1', ['l3', 'l1', 'l2'], noopRevision);
    expect(
      state.lessons.map((lesson) => [lesson.id, lesson.code, lesson.sortOrder]),
    ).toEqual([
      ['l1', 'S001-L02', 2],
      ['l2', 'S001-L03', 3],
      ['l3', 'S001-L01', 1],
    ]);
    expect(state.lessons.some((lesson) => lesson.code.startsWith('~tmp-'))).toBe(
      false,
    );
    const ordered = [...state.lessons].sort(
      (a, b) => a.sortOrder - b.sortOrder,
    );
    expect(ordered.map((lesson) => [lesson.code, effectiveLessonNumber(lesson)])).toEqual([
      ['S001-L01', 1],
      ['S001-L02', 2],
      ['S001-L03', 3],
    ]);
    expectOnlyLessonOrderWrites(tx);
  });

  it('keeps missing Lesson Numbers and archived rows untouched', async () => {
    const archivedAt = new Date('2026-01-01T00:00:00Z');
    const { service, tx, state } = lessonService({
      env: 'SANDBOX',
      courseCode: 'S001',
      lessons: [
        { id: 'l1', code: 'S001-L02', sortOrder: 2 },
        { id: 'l2', code: 'S001-L05', sortOrder: 5 },
        { id: 'l3', code: 'S001-L03', sortOrder: 3, archivedAt },
        { id: 'l4', code: 'S001-L01', sortOrder: 1, archivedAt },
      ],
    });
    await service.reorderLessons('c1', ['l2', 'l1'], noopRevision);
    expect(state.lessons.find((lesson) => lesson.id === 'l2')).toMatchObject({
      code: 'S001-L02',
      sortOrder: 2,
    });
    expect(state.lessons.find((lesson) => lesson.id === 'l1')).toMatchObject({
      code: 'S001-L05',
      sortOrder: 5,
    });
    const archivedThree = state.lessons.find((lesson) => lesson.id === 'l3');
    expect(archivedThree).toMatchObject({ code: 'S001-L03', sortOrder: 3 });
    expect(archivedThree?.archivedAt).toBe(archivedAt);
    const archivedOne = state.lessons.find((lesson) => lesson.id === 'l4');
    expect(archivedOne).toMatchObject({ code: 'S001-L01', sortOrder: 1 });
    expect(archivedOne?.archivedAt).toBe(archivedAt);
    const activeCodes = state.lessons
      .filter((lesson) => !lesson.archivedAt)
      .map((lesson) => lesson.code)
      .sort();
    expect(activeCodes).toEqual(['S001-L02', 'S001-L05']);
    expectOnlyLessonOrderWrites(tx);
  });

  it('keeps the remaining active number slots when a lesson is archived', async () => {
    const archivedAt = new Date('2026-01-01T00:00:00Z');
    const { service, tx, state } = lessonService({
      env: 'SANDBOX',
      courseCode: 'S001',
      lessons: [
        { id: 'l1', code: 'S001-L02', sortOrder: 2 },
        { id: 'l2', code: 'S001-L05', sortOrder: 5, archivedAt },
        { id: 'l3', code: 'S001-L03', sortOrder: 3 },
      ],
    });
    await service.reorderLessons('c1', ['l3', 'l1'], noopRevision);
    expect(state.lessons.find((lesson) => lesson.id === 'l3')).toMatchObject({
      code: 'S001-L02',
      sortOrder: 2,
    });
    expect(state.lessons.find((lesson) => lesson.id === 'l1')).toMatchObject({
      code: 'S001-L03',
      sortOrder: 3,
    });
    const archived = state.lessons.find((lesson) => lesson.id === 'l2');
    expect(archived).toMatchObject({ code: 'S001-L05', sortOrder: 5 });
    expect(archived?.archivedAt).toBe(archivedAt);
    const activeCodes = state.lessons
      .filter((lesson) => !lesson.archivedAt)
      .map((lesson) => lesson.code)
      .sort();
    expect(activeCodes).toEqual(['S001-L02', 'S001-L03']);
    expectOnlyLessonOrderWrites(tx);
  });

  it('is a no-op when the order and Lesson Numbers are already aligned', async () => {
    const { service, tx, prisma } = lessonService({
      env: 'SANDBOX',
      courseCode: 'S001',
      lessons: [
        { id: 'l1', code: 'S001-L01', sortOrder: 1 },
        { id: 'l2', code: 'S001-L02', sortOrder: 2 },
        { id: 'l3', code: 'S001-L03', sortOrder: 3 },
      ],
    });
    await service.reorderLessons('c1', ['l1', 'l2', 'l3'], noopRevision);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.lesson.update).not.toHaveBeenCalled();
    expect(tx.commerceCourse.update).not.toHaveBeenCalled();
  });
});

describe('lesson reorder validation and failure handling', () => {
  it.each(['DEV', 'SANDBOX'])(
    'rejects malformed lesson id lists before opening a transaction (%s)',
    async (env) => {
      const { service, prisma } = lessonService({
        env,
        lessons: [{ id: 'l1', code: env === 'SANDBOX' ? 'S001-L01' : 'L001', sortOrder: 1 }],
      });
      await expect(
        service.reorderLessons('c1', ['l1', 'l1'], noopRevision),
      ).rejects.toMatchObject({ response: { code: 'LESSON_ORDER_INVALID' } });
      await expect(
        service.reorderLessons('c1', null as never, noopRevision),
      ).rejects.toMatchObject({ response: { code: 'LESSON_ORDER_INVALID' } });
      await expect(
        service.reorderLessons('c1', ['l1', 7] as never, noopRevision),
      ).rejects.toMatchObject({ response: { code: 'LESSON_ORDER_INVALID' } });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    },
  );

  it.each(['DEV', 'SANDBOX'])(
    'rejects archived, foreign, missing and incomplete lists without writing (%s)',
    async (env) => {
      const sandbox = env === 'SANDBOX';
      const code = (n: number) => (sandbox ? `S001-L0${n}` : `L00${n}`);
      const archivedAt = new Date('2026-01-01T00:00:00Z');
      const { service, tx } = lessonService({
        env,
        courseCode: 'S001',
        lessons: [
          { id: 'l1', code: code(1), sortOrder: 1 },
          { id: 'l3', code: code(3), sortOrder: 3 },
          { id: 'l2', code: code(2), sortOrder: 2, archivedAt },
          { id: 'other', code: sandbox ? 'S002-L01' : 'L001', sortOrder: 1, courseId: 'c2' },
        ],
      });
      await expect(
        service.reorderLessons('c1', ['l1', 'l2'], noopRevision),
      ).rejects.toMatchObject({ response: { code: 'LESSON_NOT_FOUND' } });
      await expect(
        service.reorderLessons('c1', ['l1', 'other'], noopRevision),
      ).rejects.toMatchObject({ response: { code: 'LESSON_NOT_FOUND' } });
      await expect(
        service.reorderLessons('c1', ['l1', 'missing'], noopRevision),
      ).rejects.toMatchObject({ response: { code: 'LESSON_NOT_FOUND' } });
      await expect(
        service.reorderLessons('c1', ['l1'], noopRevision),
      ).rejects.toMatchObject({
        response: {
          code: 'LESSON_ORDER_INCOMPLETE',
          details: { expected: 2, received: 1 },
        },
      });
      expect(tx.lesson.update).not.toHaveBeenCalled();
    },
  );

  it.each(['DEV', 'SANDBOX'])(
    'maps a P2002 code race during the final writes to 409 LESSON_CODE_DUPLICATE (%s)',
    async (env) => {
      const sandbox = env === 'SANDBOX';
      const { service, tx } = lessonService({
        env,
        courseCode: 'S001',
        lessons: [
          { id: 'l1', code: sandbox ? 'S001-L01' : 'L001', sortOrder: 1 },
          { id: 'l2', code: sandbox ? 'S001-L02' : 'L002', sortOrder: 2 },
        ],
      });
      const original = tx.lesson.update.getMockImplementation()!;
      let calls = 0;
      tx.lesson.update.mockImplementation((args: Parameters<typeof original>[0]) => {
        calls += 1;
        // Two placeholder writes happen first; fail the first final write.
        if (calls === 3) return Promise.reject(p2002());
        return original(args);
      });
      await expect(
        service.reorderLessons('c1', ['l2', 'l1'], noopRevision),
      ).rejects.toMatchObject({
        response: {
          code: 'LESSON_CODE_DUPLICATE',
          details: { field: 'code' },
        },
      });
      expect(calls).toBe(3);
    },
  );

  it.each(['DEV', 'SANDBOX'])(
    'checks the course revision before any lesson read or write (%s)',
    async (env) => {
      const sandbox = env === 'SANDBOX';
      const { service, tx } = lessonService({
        env,
        lessons: [
          { id: 'l1', code: sandbox ? 'S001-L01' : 'L001', sortOrder: 1 },
          { id: 'l2', code: sandbox ? 'S001-L02' : 'L002', sortOrder: 2 },
        ],
      });
      const stale: LegacyRevision = jest
        .fn()
        .mockRejectedValue(
          new ConflictException({ code: 'COURSE_STALE', message: 'stale' }),
        );
      await expect(
        service.reorderLessons('c1', ['l2', 'l1'], stale),
      ).rejects.toMatchObject({ response: { code: 'COURSE_STALE' } });
      expect(stale).toHaveBeenCalledWith(tx, 'c1', 'check-only');
      expect(tx.lesson.findMany).not.toHaveBeenCalled();
      expect(tx.lesson.update).not.toHaveBeenCalled();
    },
  );
});

describe('detail derives lessonNumber in every environment', () => {
  function detailService(
    env: 'DEV' | 'SANDBOX',
    lessons: Array<{ id: string; code: string; sortOrder: number }>,
  ) {
    useEnv(env);
    const rows = lessons.map((lesson) => ({
      ...lesson,
      localizations: [],
      exhibits: [],
      readings: [],
      questions: [],
      applicationTests: [],
      learningPoints: [],
      triggers: [],
      createdAt: new Date(0),
    }));
    const tx = {
      commerceCourse: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'c1',
          archivedAt: null,
          category: null,
          defaultContentLanguage: 'en-GB',
          learningLanguages: ['en-GB'],
          lessons: rows,
        }),
      },
    };
    const prisma = {
      $transaction: jest.fn((run: (client: typeof tx) => Promise<unknown>) => run(tx)),
    };
    const publishing = { completenessForDraft: jest.fn().mockResolvedValue({}) };
    return new CommerceCoursesService(
      prisma as never,
      {} as never,
      publishing as never,
    );
  }

  async function detailNumbers(service: CommerceCoursesService) {
    const detail = (await service.detail('c1')) as unknown as {
      lessons: Array<{ lessonNumber: number }>;
    };
    return detail.lessons.map((lesson) => lesson.lessonNumber);
  }

  it('uses sortOrder outside Sandbox even when the Lesson ID has a custom code', async () => {
    const service = detailService('DEV', [
      { id: 'l1', code: 'L009', sortOrder: 2 },
      { id: 'l2', code: 'INTRO', sortOrder: 7 },
    ]);
    expect(await detailNumbers(service)).toEqual([2, 7]);
  });

  it('keeps the effective Lesson Number inside Sandbox', async () => {
    const service = detailService('SANDBOX', [
      { id: 'l1', code: 'S001-L05', sortOrder: 2 },
      { id: 'l2', code: 'S001-L01', sortOrder: 9 },
    ]);
    expect(await detailNumbers(service)).toEqual([5, 1]);
  });
});

describe('rejects invalid course id errors remain BadRequestException', () => {
  it('uses the shared exception shape', () => {
    expect(new BadRequestException({ code: 'X' }).getStatus()).toBe(400);
  });
});
