import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { OperationsService } from './operations.service';
import { PublishingService } from './publishing.service';
import { TrialService } from './trial.service';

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

type BannerRow = {
  id: string;
  enabled: boolean;
  courseId: string | null;
  localized: unknown;
  publishedEnabled: boolean;
  publishedCourseId: string | null;
  publishedLocalized: unknown;
  publishedAt: Date | null;
  publishedBy: string | null;
};

type PopularStateRow = {
  id: string;
  publishedItems: unknown;
  publishedAt: Date | null;
  publishedBy: string | null;
};

type HomepageBannerRow = {
  id: string;
  enabled: boolean;
  slides: unknown;
  publishedEnabled: boolean;
  publishedSlides: unknown;
  publishedAt: Date | null;
  publishedBy: string | null;
};

function homepageSlides() {
  return {
    'en-GB': [
      { title: 'Slide one', text: 'Learn anything', cta: 'Start now', href: '/courses' },
      { title: 'Slide two', text: 'Practice daily', cta: 'Explore', href: '/courses?tab=two' },
      { title: 'Slide three', text: 'Get certified', cta: 'Join', href: 'https://example.com/join' },
    ],
    'zh-CN': [
      { title: '第一张', text: '学习任何内容', cta: '立即开始', href: '/courses' },
      { title: '第二张', text: '每日练习', cta: '探索', href: '/courses?tab=two' },
      { title: '第三张', text: '获得认证', cta: '加入', href: 'https://example.com/join' },
    ],
  };
}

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

function fullBannerLocalized() {
  return {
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
}

function makeService(
  options: {
    entries?: PopularEntry[];
    state?: Partial<PopularStateRow> | null;
    banner?: Partial<BannerRow> | null;
    homepageBanner?: Partial<HomepageBannerRow> | null;
    courses?: PopularCourse[];
    employees?: Array<{ employeeId: string; loginEmail: string }>;
  } = {},
) {
  let entries = (options.entries ?? []).map((entry) => ({ ...entry }));
  let state: PopularStateRow | null = options.state
    ? {
        id: 'singleton',
        publishedItems: null,
        publishedAt: null,
        publishedBy: null,
        ...options.state,
      }
    : null;
  let banner: BannerRow | null = options.banner
    ? {
        id: 'singleton',
        enabled: false,
        courseId: null,
        localized: null,
        publishedEnabled: false,
        publishedCourseId: null,
        publishedLocalized: null,
        publishedAt: null,
        publishedBy: null,
        ...options.banner,
      }
    : null;
  let homepageBanner: HomepageBannerRow | null = options.homepageBanner
    ? {
        id: 'singleton',
        enabled: false,
        slides: null,
        publishedEnabled: false,
        publishedSlides: null,
        publishedAt: null,
        publishedBy: null,
        ...options.homepageBanner,
      }
    : null;
  const courses = options.courses ?? [];
  const employees = options.employees ?? [
    { employeeId: 'emp-1', loginEmail: 'alice@example.com' },
    { employeeId: 'emp-2', loginEmail: 'bob@example.com' },
  ];
  const normalizeJson = (value: unknown): unknown =>
    value === Prisma.DbNull || value === Prisma.JsonNull ? null : value;

  const filterCourses = (where: {
    id?: { in: string[] } | string;
    archivedAt?: null;
    liveStatus?: string;
  }) =>
    courses.filter((item) => {
      if (where.id) {
        if (typeof where.id === 'string') {
          if (item.id !== where.id) return false;
        } else if (!where.id.in.includes(item.id)) {
          return false;
        }
      }
      if (where.archivedAt === null && item.archivedAt !== null) return false;
      if (where.liveStatus && item.liveStatus !== where.liveStatus) return false;
      return true;
    });

  const prisma = {
    $queryRaw: jest.fn((sql: TemplateStringsArray, param?: string | Prisma.Sql) => {
      const statement = sql.join('');
      if (statement.includes('FOR UPDATE') && typeof param === 'string')
        return Promise.resolve(filterCourses({ id: param }));
      if (statement.includes('FOR SHARE') && typeof param === 'object') {
        return Promise.resolve(
          filterCourses({ id: { in: param.values as string[] }, archivedAt: null }),
        );
      }
      return Promise.resolve([]);
    }),
    $executeRaw: jest.fn((_sql: TemplateStringsArray, desired: string) => {
      const next = JSON.parse(desired) as PopularEntry[];
      entries = next.map(({ courseId, sortOrder }) => ({ courseId, sortOrder }));
      return Promise.resolve(entries.length);
    }),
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
        entries.push({ ...data });
        return Promise.resolve(data);
      }),
    },
    popularCoursesState: {
      findUnique: jest.fn(() =>
        Promise.resolve(state ? { ...state } : null),
      ),
      upsert: jest.fn(
        ({
          create,
          update,
        }: {
          create: Partial<PopularStateRow>;
          update: Partial<PopularStateRow>;
        }) => {
          if (state) {
            state = {
              ...state,
              ...update,
              ...(Object.prototype.hasOwnProperty.call(update, 'publishedItems')
                ? { publishedItems: normalizeJson(update.publishedItems) }
                : {}),
            } as PopularStateRow;
          } else {
            state = {
              id: 'singleton',
              publishedItems: normalizeJson(create.publishedItems ?? null),
              publishedAt: create.publishedAt ?? null,
              publishedBy: create.publishedBy ?? null,
            };
          }
          return Promise.resolve({ ...state });
        },
      ),
    },
    commerceCourse: {
      findMany: jest.fn(
        ({
          where,
        }: {
          where: {
            id?: { in: string[] } | string;
            archivedAt?: null;
            liveStatus?: string;
          };
        }) => Promise.resolve(filterCourses(where)),
      ),
      findUnique: jest.fn(({ where }: { where: { id: string } }) =>
        Promise.resolve(filterCourses(where)[0] ?? null),
      ),
    },
    discoveryBanner: {
      findUnique: jest.fn(() => Promise.resolve(banner ? { ...banner } : null)),
      updateMany: jest.fn(({ where, data }: {
        where: Partial<BannerRow>;
        data: Partial<BannerRow>;
      }) => {
        const row = banner;
        if (!row || Object.entries(where).some(([key, value]) => row[key as keyof BannerRow] !== value)) {
          return Promise.resolve({ count: 0 });
        }
        Object.assign(row, data);
        return Promise.resolve({ count: 1 });
      }),
      upsert: jest.fn(
        ({
          create,
          update,
        }: {
          create: Partial<BannerRow>;
          update: Partial<BannerRow>;
        }) => {
          const apply = (data: Partial<BannerRow>): Partial<BannerRow> => ({
            ...data,
            ...(Object.prototype.hasOwnProperty.call(data, 'localized')
              ? { localized: normalizeJson(data.localized) }
              : {}),
            ...(Object.prototype.hasOwnProperty.call(
              data,
              'publishedLocalized',
            )
              ? { publishedLocalized: normalizeJson(data.publishedLocalized) }
              : {}),
          });
          if (banner) {
            banner = { ...banner, ...apply(update) } as BannerRow;
          } else {
            banner = {
              id: 'singleton',
              enabled: false,
              courseId: null,
              localized: null,
              publishedEnabled: false,
              publishedCourseId: null,
              publishedLocalized: null,
              publishedAt: null,
              publishedBy: null,
              ...apply(create),
            } as BannerRow;
          }
          return Promise.resolve({ ...banner });
        },
      ),
    },
    homepageBanner: {
      findUnique: jest.fn(() =>
        Promise.resolve(homepageBanner ? { ...homepageBanner } : null),
      ),
      upsert: jest.fn(
        ({
          create,
          update,
        }: {
          create: Partial<HomepageBannerRow>;
          update: Partial<HomepageBannerRow>;
        }) => {
          const apply = (
            data: Partial<HomepageBannerRow>,
          ): Partial<HomepageBannerRow> => ({
            ...data,
            ...(Object.prototype.hasOwnProperty.call(data, 'slides')
              ? { slides: normalizeJson(data.slides) }
              : {}),
            ...(Object.prototype.hasOwnProperty.call(
              data,
              'publishedSlides',
            )
              ? { publishedSlides: normalizeJson(data.publishedSlides) }
              : {}),
          });
          if (homepageBanner) {
            homepageBanner = {
              ...homepageBanner,
              ...apply(update),
            } as HomepageBannerRow;
          } else {
            homepageBanner = {
              id: 'singleton',
              enabled: false,
              slides: null,
              publishedEnabled: false,
              publishedSlides: null,
              publishedAt: null,
              publishedBy: null,
              ...apply(create),
            } as HomepageBannerRow;
          }
          return Promise.resolve({ ...homepageBanner });
        },
      ),
    },
    employee: {
      findMany: jest.fn(
        ({ where }: { where: { employeeId: { in: string[] } } }) =>
          Promise.resolve(
            employees
              .filter((item) => where.employeeId.in.includes(item.employeeId))
              .map((item) => ({
                employeeId: item.employeeId,
                loginEmail: item.loginEmail,
              })),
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
  return {
    service: new OperationsService(prisma as never),
    prisma,
    entries: () => entries.map((entry) => ({ ...entry })),
    state: () => (state ? { ...state } : null),
    banner: () => (banner ? { ...banner } : null),
    homepageBanner: () => (homepageBanner ? { ...homepageBanner } : null),
  };
}

describe('Discovery Banner eligibility changes', () => {
  it.each(['HIDDEN', 'OFFLINE', 'trial disabled'])(
    'keeps the snapshot hidden after %s until another explicit publish',
    async (reason) => {
      const featured = { ...course('course-a'), liveVersionId: 'live', lessons: [], trialRows: [] };
      const { service, prisma, banner } = makeService({ courses: [featured, course('course-b')] });
      const localized = fullBannerLocalized();
      await service.publish('banner', 'emp-1', undefined, {
        banner: { enabled: true, courseId: featured.id, localized },
      });
      await service.saveBanner({ enabled: true, courseId: 'course-b', localized });
      const before = banner();
      const trial = new TrialService(prisma as never);
      const publishing = new PublishingService(prisma as never, trial, {} as never);
      Object.assign(prisma.commerceCourse, {
        update: jest.fn(({ data }: { data: Partial<PopularCourse> }) =>
          Promise.resolve(Object.assign(featured, data))),
      });
      Object.assign(prisma, {
        trialSetting: { deleteMany: jest.fn() },
        courseVersion: {
          findUnique: jest.fn().mockResolvedValue({
            snapshotData: { course: { lessons: featured.lessons } },
          }),
        },
      });
      Object.assign(prisma.courseAuthoringActivity, { count: jest.fn().mockResolvedValue(1) });
      const change = async (eligible: boolean) => {
        if (reason === 'trial disabled') {
          await trial.save(featured.id, { enabled: eligible });
        } else {
          await publishing.changeStatus(featured.id, {
            status: eligible ? 'ONLINE' : reason, reason: 'Visibility change',
          }, null);
        }
      };
      await change(false);
      await expect(service.getPublishedBanner()).resolves.toEqual({ published: true, banner: null });
      expect(banner()).toEqual({ ...before, publishedEnabled: false });
      await change(true);
      await expect(service.getPublishedBanner()).resolves.toEqual({ published: true, banner: null });
      expect(banner()).toEqual({ ...before, publishedEnabled: false });
      await expect(service.getBanner()).resolves.toMatchObject({
        enabled: true, courseId: 'course-b', invalid: false, publishedEnabled: false,
      });
      await service.publish('banner', 'emp-2');
      await expect(service.getBanner()).resolves.toMatchObject({ publishedEnabled: true });
      await expect(service.getPublishedBanner()).resolves.toEqual({
        published: true, banner: { courseId: 'course-b', localized },
      });
    },
  );

  it('rejects a banner that loses eligibility between validation and the publish transaction', async () => {
    const featured = course('course-a');
    const { service, prisma } = makeService({ courses: [featured] });
    prisma.$transaction.mockImplementationOnce((run: (tx: typeof prisma) => Promise<unknown>) => {
      featured.trialEnabled = false;
      return run(prisma);
    });
    await expect(service.publish('banner', 'emp-1', undefined, {
      banner: { enabled: true, courseId: featured.id, localized: fullBannerLocalized() },
    })).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.$queryRaw).toHaveBeenCalledWith(
      expect.arrayContaining([expect.stringContaining('FOR UPDATE')]), featured.id,
    );
    expect(prisma.discoveryBanner.upsert).not.toHaveBeenCalled();
    expect(prisma.courseAuthoringActivity.create).not.toHaveBeenCalled();
  });
});

describe('OperationsService.getPublishedPopular (Portal v1 运营位投影)', () => {
  it('returns the unpublished empty payload before Popular Courses is published', async () => {
    const entries = [{ courseId: 'course-a', sortOrder: 0 }];
    const courses = [course('course-a')];

    for (const state of [null, { publishedAt: null, publishedBy: null }]) {
      const { service, prisma } = makeService({ entries, state, courses });
      await expect(service.getPublishedPopular()).resolves.toEqual({
        published: false,
        courses: [],
      });
      expect(prisma.popularCourseEntry.findMany).not.toHaveBeenCalled();
    }
  });

  it('returns the published snapshot in ascending sortOrder without reading working entries', async () => {
    const { service, prisma } = makeService({
      entries: [{ courseId: 'course-working', sortOrder: 0 }],
      state: {
        publishedAt: new Date('2026-12-24T00:00:00.000Z'),
        publishedBy: 'emp-1',
        publishedItems: [
          { courseId: 'course-c', sortOrder: 2 },
          { courseId: 'course-a', sortOrder: 0 },
          { courseId: 'course-b', sortOrder: 1 },
        ],
      },
      courses: [
        course('course-a'),
        course('course-b'),
        course('course-c'),
        course('course-working'),
      ],
    });

    await expect(service.getPublishedPopular()).resolves.toEqual({
      published: true,
      courses: [{ id: 'course-a' }, { id: 'course-b' }, { id: 'course-c' }],
    });
    expect(prisma.popularCourseEntry.findMany).not.toHaveBeenCalled();
  });

  it('skips HIDDEN, OFFLINE, archived and deleted courses while keeping the rest in order', async () => {
    const { service, prisma } = makeService({
      state: {
        publishedAt: new Date('2026-12-24T00:00:00.000Z'),
        publishedBy: null,
        publishedItems: [
          { courseId: 'course-online', sortOrder: 0 },
          { courseId: 'course-hidden', sortOrder: 1 },
          { courseId: 'course-offline', sortOrder: 2 },
          { courseId: 'course-archived', sortOrder: 3 },
          { courseId: 'course-deleted', sortOrder: 4 },
          { courseId: 'course-online-2', sortOrder: 5 },
        ],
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
    expect(prisma.commerceCourse.findMany).toHaveBeenCalledWith({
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
        liveStatus: 'ONLINE',
      },
      select: { id: true, liveStatus: true },
    });
  });

  it('stays published with an empty list when every configured course is no longer online', async () => {
    const { service } = makeService({
      state: {
        publishedAt: new Date('2026-12-24T00:00:00.000Z'),
        publishedBy: null,
        publishedItems: [{ courseId: 'course-hidden', sortOrder: 0 }],
      },
      courses: [course('course-hidden', { liveStatus: 'HIDDEN' })],
    });

    await expect(service.getPublishedPopular()).resolves.toEqual({
      published: true,
      courses: [],
    });
  });

  it('treats missing or malformed publishedItems as an empty snapshot and never leaks working entries', async () => {
    for (const publishedItems of [null, undefined, {}, 'bad', [{ nope: 1 }]]) {
      const { service, prisma } = makeService({
        entries: [{ courseId: 'course-working', sortOrder: 0 }],
        state: {
          publishedAt: new Date('2026-12-24T00:00:00.000Z'),
          publishedBy: 'emp-1',
          publishedItems,
        },
        courses: [course('course-working')],
      });

      await expect(service.getPublishedPopular()).resolves.toEqual({
        published: true,
        courses: [],
      });
      expect(prisma.popularCourseEntry.findMany).not.toHaveBeenCalled();
    }
  });

  it('keeps the admin read model unchanged and resolves the operator display name', async () => {
    const { service } = makeService({
      entries: [
        { courseId: 'course-online', sortOrder: 0 },
        { courseId: 'course-hidden', sortOrder: 1 },
      ],
      state: {
        publishedAt: new Date('2026-12-24T00:00:00.000Z'),
        publishedBy: 'emp-1',
        publishedItems: [{ courseId: 'course-online', sortOrder: 0 }],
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
    expect(popular.publishedBy).toBe('alice');

    const unpublished = makeService({ entries: [] });
    await expect(unpublished.service.getPopular()).resolves.toMatchObject({
      publishedAt: null,
      publishedBy: null,
    });
  });
});

describe('OperationsService.savePopular publication semantics', () => {
  it('keeps the previous published snapshot after save and updates it only on publish', async () => {
    const { service, prisma } = makeService({
      entries: [{ courseId: 'course-a', sortOrder: 0 }],
      courses: [course('course-a'), course('course-b')],
    });
    await service.publish('popular', 'emp-1', 'initial');
    await expect(service.getPublishedPopular()).resolves.toEqual({
      published: true,
      courses: [{ id: 'course-a' }],
    });
    const firstPublishedAt = (await service.getPopular()).publishedAt;
    const upsertsAfterPublish =
      prisma.popularCoursesState.upsert.mock.calls.length;

    const saved = await service.savePopular([
      { courseId: 'course-b' },
      { courseId: 'course-a' },
    ]);
    expect(saved.publishedAt).toEqual(firstPublishedAt);
    expect(saved.publishedBy).toBe('alice');
    expect(saved.items.map((item) => item.courseId)).toEqual([
      'course-b',
      'course-a',
    ]);
    expect(prisma.popularCoursesState.upsert).toHaveBeenCalledTimes(
      upsertsAfterPublish,
    );
    await expect(service.getPublishedPopular()).resolves.toEqual({
      published: true,
      courses: [{ id: 'course-a' }],
    });

    await service.publish('popular', 'emp-2', 're-published');
    await expect(service.getPublishedPopular()).resolves.toEqual({
      published: true,
      courses: [{ id: 'course-b' }, { id: 'course-a' }],
    });
    expect((await service.getPopular()).publishedBy).toBe('bob');
  });

  it('does not withdraw the live snapshot when an empty list is saved', async () => {
    const { service } = makeService({
      entries: [{ courseId: 'course-a', sortOrder: 0 }],
      courses: [course('course-a')],
    });
    await service.publish('popular', 'emp-1');
    const saved = await service.savePopular([]);

    expect(saved.items).toEqual([]);
    expect(saved.publishedAt).not.toBeNull();
    await expect(service.getPublishedPopular()).resolves.toEqual({
      published: true,
      courses: [{ id: 'course-a' }],
    });
  });

  it('keeps an unpublished list unpublished without creating a state row', async () => {
    const { service, prisma } = makeService({
      courses: [course('course-a')],
    });
    await service.savePopular([{ courseId: 'course-a' }]);

    await expect(service.getPublishedPopular()).resolves.toEqual({
      published: false,
      courses: [],
    });
    expect(prisma.popularCoursesState.upsert).not.toHaveBeenCalled();
  });

  it('keeps save validation errors for limits, duplicates, missing and non-online courses', async () => {
    const { service } = makeService({
      courses: [
        course('course-a'),
        course('course-hidden', { liveStatus: 'HIDDEN' }),
      ],
    });

    await expect(
      service.savePopular(
        Array.from({ length: 7 }, (_, index) => ({
          courseId: `course-${index}`,
        })),
      ),
    ).rejects.toMatchObject({ response: { code: 'POPULAR_LIMIT' } });
    await expect(
      service.savePopular([
        { courseId: 'course-a' },
        { courseId: 'course-a' },
      ]),
    ).rejects.toMatchObject({ response: { code: 'POPULAR_DUPLICATE' } });
    await expect(
      service.savePopular([{ courseId: 'missing' }]),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.savePopular([{ courseId: 'course-hidden' }]),
    ).rejects.toMatchObject({ response: { code: 'POPULAR_ONLINE_ONLY' } });
  });
});

describe('OperationsService.getBanner / getPublishedBanner', () => {
  it('keeps the admin read model and resolves the operator display name', async () => {
    const localized = fullBannerLocalized();
    const { service } = makeService({
      courses: [course('course-a')],
      banner: {
        enabled: true,
        courseId: 'course-a',
        localized,
        publishedAt: new Date('2026-12-24T00:00:00.000Z'),
        publishedBy: 'emp-1',
        publishedEnabled: true,
        publishedCourseId: 'course-a',
        publishedLocalized: localized,
      },
    });

    const banner = await service.getBanner();
    expect(banner.enabled).toBe(true);
    expect(banner.invalid).toBe(false);
    expect(banner.localized).toEqual(localized);
    expect(banner.publishedAt).toEqual(new Date('2026-12-24T00:00:00.000Z'));
    expect(banner.publishedBy).toBe('alice');

    const unpublished = makeService({ courses: [course('course-a')] });
    await expect(unpublished.service.getBanner()).resolves.toMatchObject({
      publishedAt: null,
      publishedBy: null,
    });
  });

  it('returns unpublished when there is no banner row or no publishedAt', async () => {
    for (const banner of [
      null,
      { publishedAt: null, publishedEnabled: true, publishedCourseId: 'course-a' },
    ]) {
      const { service } = makeService({
        courses: [course('course-a')],
        banner,
      });
      await expect(service.getPublishedBanner()).resolves.toEqual({
        published: false,
        banner: null,
      });
    }
  });

  it('returns banner:null when published but display is disabled', async () => {
    const { service } = makeService({
      courses: [course('course-a')],
      banner: {
        publishedAt: new Date('2026-12-24T00:00:00.000Z'),
        publishedEnabled: false,
        publishedCourseId: 'course-a',
        publishedLocalized: fullBannerLocalized(),
      },
    });

    await expect(service.getPublishedBanner()).resolves.toEqual({
      published: true,
      banner: null,
    });
  });

  it.each<[string, PopularCourse | undefined]>([
    ['missing', undefined],
    ['hidden', course('course-a', { liveStatus: 'HIDDEN' })],
    ['offline', course('course-a', { liveStatus: 'OFFLINE' })],
    [
      'archived',
      course('course-a', { archivedAt: new Date('2026-12-23T00:00:00.000Z') }),
    ],
    ['trial off', course('course-a', { trialEnabled: false })],
  ])(
    'returns banner:null when the published course is %s',
    async (_label, publishedCourse) => {
      const { service } = makeService({
        courses: publishedCourse ? [publishedCourse] : [],
        banner: {
          publishedAt: new Date('2026-12-24T00:00:00.000Z'),
          publishedEnabled: true,
          publishedCourseId: 'course-a',
          publishedLocalized: fullBannerLocalized(),
        },
      });

      await expect(service.getPublishedBanner()).resolves.toEqual({
        published: true,
        banner: null,
      });
    },
  );

  it.each<[string, unknown]>([
    [
      'missing zh-CN field',
      {
        ...fullBannerLocalized(),
        'zh-CN': {
          ...fullBannerLocalized()['zh-CN'],
          buttonLabel: undefined,
        },
      },
    ],
    [
      'blank en-GB field',
      {
        ...fullBannerLocalized(),
        'en-GB': {
          ...fullBannerLocalized()['en-GB'],
          headline: '   ',
        },
      },
    ],
    ['missing language', { 'en-GB': fullBannerLocalized()['en-GB'] }],
    ['malformed', null],
  ])(
    'returns banner:null when published copy is invalid (%s)',
    async (_label, publishedLocalized) => {
      const { service } = makeService({
        courses: [course('course-a')],
        banner: {
          publishedAt: new Date('2026-12-24T00:00:00.000Z'),
          publishedEnabled: true,
          publishedCourseId: 'course-a',
          publishedLocalized,
        },
      });

      await expect(service.getPublishedBanner()).resolves.toEqual({
        published: true,
        banner: null,
      });
    },
  );

  it('returns the published snapshot for a valid banner and ignores working fields', async () => {
    const publishedLocalized = {
      ...fullBannerLocalized(),
      'fr-FR': { headline: 'Bonjour', subheading: 'X', buttonLabel: 'Y' },
    };
    const { service } = makeService({
      courses: [course('course-a')],
      banner: {
        enabled: false,
        courseId: null,
        localized: null,
        publishedAt: new Date('2026-12-24T00:00:00.000Z'),
        publishedEnabled: true,
        publishedCourseId: 'course-a',
        publishedLocalized,
      },
    });

    await expect(service.getPublishedBanner()).resolves.toEqual({
      published: true,
      banner: {
        courseId: 'course-a',
        localized: fullBannerLocalized(),
      },
    });
  });
});

describe('OperationsService.publish snapshots and atomicity', () => {
  it('publishes saved working data when called without a payload', async () => {
    const localized = fullBannerLocalized();
    const { service, state, banner, prisma } = makeService({
      entries: [
        { courseId: 'course-b', sortOrder: 1 },
        { courseId: 'course-a', sortOrder: 0 },
      ],
      courses: [course('course-a'), course('course-b')],
      banner: { enabled: true, courseId: 'course-a', localized },
    });

    await service.publish('both', 'emp-1', 'reason');

    expect(state()).toMatchObject({
      publishedBy: 'emp-1',
      publishedItems: [
        { courseId: 'course-a', sortOrder: 0 },
        { courseId: 'course-b', sortOrder: 1 },
      ],
    });
    expect(state()?.publishedAt).toBeInstanceOf(Date);
    expect(banner()).toMatchObject({
      publishedBy: 'emp-1',
      publishedEnabled: true,
      publishedCourseId: 'course-a',
      publishedLocalized: localized,
    });
    expect(banner()?.publishedAt).toBeInstanceOf(Date);
    await expect(service.getPublishedPopular()).resolves.toEqual({
      published: true,
      courses: [{ id: 'course-a' }, { id: 'course-b' }],
    });
    await expect(service.getPublishedBanner()).resolves.toEqual({
      published: true,
      banner: { courseId: 'course-a', localized },
    });
    expect(prisma.courseAuthoringActivity.create).toHaveBeenCalledWith({
      data: {
        courseId: null,
        actorEmployeeId: 'emp-1',
        action: 'OPERATIONS_PUBLISH',
        detail: { section: 'both', reason: 'reason' },
      },
    });
  });

  it('atomically saves and publishes form payloads', async () => {
    const localized = fullBannerLocalized();
    const { service, prisma } = makeService({
      entries: [{ courseId: 'course-a', sortOrder: 0 }],
      courses: [course('course-a'), course('course-b')],
    });

    await service.publish('both', 'emp-1', 'from form', {
      popular: {
        items: [{ courseId: 'course-b' }, { courseId: 'course-a' }],
      },
      banner: {
        enabled: true,
        courseId: 'course-a',
        localized,
      },
    });

    expect((await service.getPopular()).items.map((item) => item.courseId)).toEqual([
      'course-b',
      'course-a',
    ]);
    await expect(service.getPublishedPopular()).resolves.toEqual({
      published: true,
      courses: [{ id: 'course-b' }, { id: 'course-a' }],
    });
    const savedBanner = await service.getBanner();
    expect(savedBanner).toMatchObject({
      enabled: true,
      courseId: 'course-a',
      localized,
      publishedBy: 'alice',
    });
    await expect(service.getPublishedBanner()).resolves.toEqual({
      published: true,
      banner: { courseId: 'course-a', localized },
    });
    expect(prisma.courseAuthoringActivity.create).toHaveBeenCalledWith({
      data: {
        courseId: null,
        actorEmployeeId: 'emp-1',
        action: 'OPERATIONS_PUBLISH',
        detail: { section: 'both', reason: 'from form' },
      },
    });
  });

  it('keeps published Banner changes frozen after save and applies them on publish', async () => {
    const oldCopy = fullBannerLocalized();
    const newCopy = {
      'en-GB': {
        headline: 'New headline',
        subheading: 'New subheading',
        buttonLabel: 'New button',
      },
      'zh-CN': {
        headline: '新主标题',
        subheading: '新副标题',
        buttonLabel: '新按钮',
      },
    };
    const { service } = makeService({
      courses: [course('course-a'), course('course-b')],
      banner: {
        enabled: true,
        courseId: 'course-a',
        localized: oldCopy,
        publishedAt: new Date('2026-12-24T00:00:00.000Z'),
        publishedBy: 'emp-1',
        publishedEnabled: true,
        publishedCourseId: 'course-a',
        publishedLocalized: oldCopy,
      },
    });

    const saved = await service.saveBanner({
      enabled: true,
      courseId: 'course-b',
      localized: newCopy,
    });
    expect(saved).toMatchObject({ courseId: 'course-b', localized: newCopy });
    expect(saved.publishedAt).toEqual(new Date('2026-12-24T00:00:00.000Z'));
    await expect(service.getPublishedBanner()).resolves.toEqual({
      published: true,
      banner: { courseId: 'course-a', localized: oldCopy },
    });

    await service.publish('banner', 'emp-2');
    await expect(service.getPublishedBanner()).resolves.toEqual({
      published: true,
      banner: { courseId: 'course-b', localized: newCopy },
    });
  });

  it('leaves working data and published snapshots untouched when payload validation fails', async () => {
    const localized = fullBannerLocalized();
    const publishedAt = new Date('2026-12-24T00:00:00.000Z');
    const makeWorld = () =>
      makeService({
        entries: [{ courseId: 'course-a', sortOrder: 0 }],
        state: {
          publishedAt,
          publishedBy: 'emp-1',
          publishedItems: [{ courseId: 'course-a', sortOrder: 0 }],
        },
        banner: {
          enabled: false,
          courseId: null,
          localized: null,
          publishedAt,
          publishedBy: 'emp-1',
          publishedEnabled: true,
          publishedCourseId: 'course-a',
          publishedLocalized: localized,
        },
        courses: [
          course('course-a'),
          course('course-b'),
          course('course-hidden', { liveStatus: 'HIDDEN' }),
          course('course-trial-off', { trialEnabled: false }),
        ],
      });

    const cases: Array<{
      name: string;
      section: 'popular' | 'banner' | 'both';
      payload: Parameters<OperationsService['publish']>[3];
    }> = [
      {
        name: 'popular empty',
        section: 'popular',
        payload: { popular: { items: [] } },
      },
      {
        name: 'popular over 6',
        section: 'popular',
        payload: {
          popular: {
            items: Array.from({ length: 7 }, (_, index) => ({
              courseId: `course-${index}`,
            })),
          },
        },
      },
      {
        name: 'popular duplicate',
        section: 'popular',
        payload: {
          popular: {
            items: [{ courseId: 'course-b' }, { courseId: 'course-b' }],
          },
        },
      },
      {
        name: 'popular non-online',
        section: 'popular',
        payload: { popular: { items: [{ courseId: 'course-hidden' }] } },
      },
      {
        name: 'popular deleted',
        section: 'popular',
        payload: { popular: { items: [{ courseId: 'course-deleted' }] } },
      },
      {
        name: 'banner missing course',
        section: 'banner',
        payload: {
          banner: { enabled: true, courseId: null, localized },
        },
      },
      {
        name: 'banner non-online course',
        section: 'banner',
        payload: {
          banner: { enabled: true, courseId: 'course-hidden', localized },
        },
      },
      {
        name: 'banner trial disabled',
        section: 'banner',
        payload: {
          banner: { enabled: true, courseId: 'course-trial-off', localized },
        },
      },
      {
        name: 'banner missing language copy',
        section: 'banner',
        payload: {
          banner: {
            enabled: true,
            courseId: 'course-a',
            localized: {
              ...localized,
              'zh-CN': {
                ...localized['zh-CN'],
                buttonLabel: '  ',
              },
            },
          },
        },
      },
      {
        name: 'valid popular with invalid banner',
        section: 'both',
        payload: {
          popular: { items: [{ courseId: 'course-b' }] },
          banner: { enabled: true, courseId: 'course-hidden', localized },
        },
      },
    ];

    for (const testCase of cases) {
      const world = makeWorld();
      await expect(
        world.service.publish(
          testCase.section,
          'emp-2',
          'bad payload',
          testCase.payload,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(world.entries()).toEqual([
        { courseId: 'course-a', sortOrder: 0 },
      ]);
      expect(world.state()).toMatchObject({
        publishedAt,
        publishedBy: 'emp-1',
        publishedItems: [{ courseId: 'course-a', sortOrder: 0 }],
      });
      expect(world.banner()).toMatchObject({
        enabled: false,
        courseId: null,
        localized: null,
        publishedAt,
        publishedBy: 'emp-1',
        publishedEnabled: true,
        publishedCourseId: 'course-a',
        publishedLocalized: localized,
      });
      const { prisma } = world;
      const dynamic = testCase.name === 'popular non-online' || testCase.name === 'popular deleted';
      expect(prisma.$transaction).toHaveBeenCalledTimes(dynamic ? 1 : 0);
      expect(prisma.$queryRaw.mock.calls.filter(([sql]) => sql.join('').includes('FOR SHARE')))
        .toHaveLength(dynamic ? 1 : 0);
      if (dynamic) expect(prisma.commerceCourse.findMany).not.toHaveBeenCalled();
      expect(prisma.$executeRaw).not.toHaveBeenCalled();
      expect(prisma.popularCoursesState.upsert).not.toHaveBeenCalled();
      expect(prisma.discoveryBanner.upsert).not.toHaveBeenCalled();
      expect(prisma.homepageBanner.upsert).not.toHaveBeenCalled();
      expect(prisma.courseAuthoringActivity.create).not.toHaveBeenCalled();
    }
  });

  it('rejects a course taken offline before the locked read without partially publishing either section', async () => {
    const featured = course('course-b');
    const world = makeService({
      courses: [course('course-a'), featured],
      entries: [{ courseId: 'course-a', sortOrder: 0 }],
    });
    const { prisma } = world;
    const before = [world.entries(), world.state(), world.banner()];
    prisma.$transaction.mockImplementationOnce((run: (tx: typeof prisma) => Promise<unknown>) => {
      featured.liveStatus = 'OFFLINE';
      return run(prisma);
    });
    await expect(world.service.publish('both', 'emp-1', undefined, {
      popular: { items: [{ courseId: featured.id }] },
      banner: { enabled: true, courseId: 'course-a', localized: fullBannerLocalized() },
    })).rejects.toMatchObject({
      response: { code: 'OPERATIONS_INVALID', message: 'Replace or remove courses that are no longer Online before publishing.' },
    });
    expect(prisma.$queryRaw.mock.calls.filter(([sql]) => sql.join('').includes('FOR SHARE'))).toHaveLength(1);
    expect(prisma.commerceCourse.findMany).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(prisma.popularCoursesState.upsert).not.toHaveBeenCalled();
    expect(prisma.discoveryBanner.upsert).not.toHaveBeenCalled();
    expect(prisma.courseAuthoringActivity.create).not.toHaveBeenCalled();
    expect([world.entries(), world.state(), world.banner()]).toEqual(before);
  });
});

describe('OperationsService Homepage Banner', () => {
  const emptySlide = { title: '', text: '', cta: '', href: '' };

  it('normalizes GET to 3 slots per language (padding missing, truncating extras) and resolves the operator', async () => {
    const { service } = makeService({
      homepageBanner: {
        enabled: true,
        slides: {
          'en-GB': [
            { title: '  One  ', text: ' Text 1 ', cta: 'Go', href: '/one' },
            { title: 'Two', text: 'Text 2', cta: 'Go', href: '/two' },
            { title: 'Three', text: 'Text 3', cta: 'Go', href: 'https://example.com/3' },
            { title: 'Four', text: 'Text 4', cta: 'Go', href: '/four' },
          ],
          'zh-CN': [
            { title: '第一张', text: '正文', cta: '开始', href: '/zh-one' },
          ],
          'fr-FR': [{ title: 'Bonjour', text: 'X', cta: 'Y', href: '/fr' }],
        },
        publishedAt: new Date('2026-12-24T00:00:00.000Z'),
        publishedBy: 'emp-1',
      },
    });

    const home = await service.getHomepageBanners();
    expect(home.enabled).toBe(true);
    expect(home.publishedAt).toEqual(new Date('2026-12-24T00:00:00.000Z'));
    expect(home.publishedBy).toBe('alice');
    expect(home.slides['en-GB']).toHaveLength(3);
    expect(home.slides['en-GB'][0]).toEqual({
      title: 'One',
      text: 'Text 1',
      cta: 'Go',
      href: '/one',
    });
    expect(home.slides['en-GB']).toHaveLength(3);
    expect(home.slides['zh-CN']).toEqual([
      { title: '第一张', text: '正文', cta: '开始', href: '/zh-one' },
      emptySlide,
      emptySlide,
    ]);
    expect(home.slides).not.toHaveProperty('fr-FR');
  });

  it('returns normalized empty slides and no operator before the row is saved', async () => {
    const { service } = makeService({});
    await expect(service.getHomepageBanners()).resolves.toEqual({
      enabled: false,
      slides: { 'en-GB': [emptySlide, emptySlide, emptySlide], 'zh-CN': [emptySlide, emptySlide, emptySlide] },
      publishedAt: null,
      publishedBy: null,
    });
  });

  it('saveHomepageBanners only updates working data and never touches the published snapshot', async () => {
    const oldSlides = homepageSlides();
    const newSlides = {
      'en-GB': oldSlides['en-GB'].map((slide, index) => ({
        ...slide,
        title: `New EN ${index + 1}`,
      })),
      'zh-CN': oldSlides['zh-CN'].map((slide, index) => ({
        ...slide,
        title: `新中文 ${index + 1}`,
      })),
    };
    const publishedAt = new Date('2026-12-24T00:00:00.000Z');
    const { service, prisma } = makeService({
      homepageBanner: {
        enabled: false,
        slides: null,
        publishedEnabled: true,
        publishedSlides: oldSlides,
        publishedAt,
        publishedBy: 'emp-1',
      },
    });

    const saved = await service.saveHomepageBanners({
      enabled: true,
      slides: newSlides,
    });
    expect(saved.enabled).toBe(true);
    expect(saved.slides).toEqual(newSlides);
    expect(saved.publishedAt).toEqual(publishedAt);
    expect(saved.publishedBy).toBe('alice');
    await expect(service.getPublishedHomepageBanners()).resolves.toEqual({
      published: true,
      slides: oldSlides,
    });
    const lastCall = prisma.homepageBanner.upsert.mock.calls.at(-1);
    if (!lastCall) throw new Error('Expected homepage banner upsert');
    const [upsert] = lastCall;
    expect(upsert.update).not.toHaveProperty('publishedEnabled');
    expect(upsert.update).not.toHaveProperty('publishedSlides');
    expect(upsert.update).not.toHaveProperty('publishedAt');
    expect(upsert.update).not.toHaveProperty('publishedBy');

    await service.publish('home-banner', 'emp-2', 'apply new carousel');
    await expect(service.getPublishedHomepageBanners()).resolves.toEqual({
      published: true,
      slides: newSlides,
    });
    expect((await service.getHomepageBanners()).publishedBy).toBe('bob');
  });

  it('getPublishedHomepageBanners returns unpublished when the row is missing or has no publishedAt', async () => {
    for (const homepageBanner of [
      null,
      { publishedAt: null, publishedEnabled: true, publishedSlides: homepageSlides() },
    ]) {
      const { service } = makeService({ homepageBanner });
      await expect(service.getPublishedHomepageBanners()).resolves.toEqual({
        published: false,
        slides: null,
      });
    }
  });

  it('getPublishedHomepageBanners returns slides:null when published but hidden', async () => {
    const { service } = makeService({
      homepageBanner: {
        publishedAt: new Date('2026-12-24T00:00:00.000Z'),
        publishedEnabled: false,
        publishedSlides: homepageSlides(),
      },
    });
    await expect(service.getPublishedHomepageBanners()).resolves.toEqual({
      published: true,
      slides: null,
    });
  });

  it.each<[string, unknown]>([
    ['missing slides', null],
    ['malformed slides', 'nope'],
    ['empty language', {}],
    ['fewer than 3 slides', { 'en-GB': homepageSlides()['en-GB'].slice(0, 2), 'zh-CN': homepageSlides()['zh-CN'] }],
    ['blank title', { ...homepageSlides(), 'zh-CN': [{ ...homepageSlides()['zh-CN'][0], title: '   ' }, ...homepageSlides()['zh-CN'].slice(1)] }],
    ['missing cta', { ...homepageSlides(), 'en-GB': [{ ...homepageSlides()['en-GB'][0], cta: '' }, ...homepageSlides()['en-GB'].slice(1)] }],
    ['bad href', { ...homepageSlides(), 'en-GB': [{ ...homepageSlides()['en-GB'][0], href: 'example.com' }, ...homepageSlides()['en-GB'].slice(1)] }],
  ])(
    'getPublishedHomepageBanners returns slides:null when published snapshot is invalid (%s)',
    async (_label, publishedSlides) => {
      const { service } = makeService({
        homepageBanner: {
          publishedAt: new Date('2026-12-24T00:00:00.000Z'),
          publishedEnabled: true,
          publishedSlides,
        },
      });
      await expect(service.getPublishedHomepageBanners()).resolves.toEqual({
        published: true,
        slides: null,
      });
    },
  );

  it('getPublishedHomepageBanners returns a valid snapshot containing only title/text/cta/href', async () => {
    const valid = homepageSlides();
    const publishedSlides = {
      'en-GB': [
        { ...valid['en-GB'][0], image: '/portal/banner1.png', eyebrow: 'ignored' },
        valid['en-GB'][1],
        valid['en-GB'][2],
      ],
      'zh-CN': valid['zh-CN'],
      'fr-FR': [{ title: 'Bonjour', text: 'X', cta: 'Y', href: '/fr' }],
    };
    const { service } = makeService({
      homepageBanner: {
        enabled: false,
        slides: null,
        publishedAt: new Date('2026-12-24T00:00:00.000Z'),
        publishedEnabled: true,
        publishedSlides,
      },
    });

    await expect(service.getPublishedHomepageBanners()).resolves.toEqual({
      published: true,
      slides: valid,
    });
  });

  it('publish(home-banner) with payload writes working data, published snapshot and history atomically', async () => {
    const slides = homepageSlides();
    const { service, prisma } = makeService({});

    await service.publish('home-banner', 'emp-1', 'launch carousel', {
      homeBanner: { enabled: true, slides },
    });

    const home = await service.getHomepageBanners();
    expect(home).toMatchObject({
      enabled: true,
      slides,
      publishedBy: 'alice',
    });
    expect(home.publishedAt).toBeInstanceOf(Date);
    await expect(service.getPublishedHomepageBanners()).resolves.toEqual({
      published: true,
      slides,
    });
    expect(prisma.courseAuthoringActivity.create).toHaveBeenCalledWith({
      data: {
        courseId: null,
        actorEmployeeId: 'emp-1',
        action: 'OPERATIONS_PUBLISH',
        detail: { section: 'home-banner', reason: 'launch carousel' },
      },
    });
  });

  it('keeps both scoped to Popular Courses and Discovery Banner even when homeBanner is supplied', async () => {
    const localized = fullBannerLocalized();
    const slides = homepageSlides();
    const { service, prisma, homepageBanner } = makeService({
      entries: [{ courseId: 'course-a', sortOrder: 0 }],
      courses: [course('course-a')],
      banner: { enabled: true, courseId: 'course-a', localized },
    });

    await service.publish('both', 'emp-1', 'both only', {
      popular: { items: [{ courseId: 'course-a' }] },
      banner: { enabled: true, courseId: 'course-a', localized },
      homeBanner: { enabled: true, slides },
    });

    expect(homepageBanner()).toBeNull();
    await expect(service.getPublishedHomepageBanners()).resolves.toEqual({
      published: false,
      slides: null,
    });
    expect(prisma.homepageBanner.upsert).not.toHaveBeenCalled();
    expect(prisma.courseAuthoringActivity.create).toHaveBeenCalledWith({
      data: {
        courseId: null,
        actorEmployeeId: 'emp-1',
        action: 'OPERATIONS_PUBLISH',
        detail: { section: 'both', reason: 'both only' },
      },
    });
  });

  it('publish(home-banner) without payload publishes the saved working data', async () => {
    const slides = homepageSlides();
    const { service } = makeService({
      homepageBanner: {
        enabled: true,
        slides,
        publishedEnabled: false,
        publishedSlides: null,
        publishedAt: null,
        publishedBy: null,
      },
    });

    await service.publish('home-banner', 'emp-2');

    await expect(service.getPublishedHomepageBanners()).resolves.toEqual({
      published: true,
      slides,
    });
    const home = await service.getHomepageBanners();
    expect(home.enabled).toBe(true);
    expect(home.slides).toEqual(slides);
    expect(home.publishedBy).toBe('bob');
  });

  it('publishes a hidden Homepage Banner snapshot when enabled=false and slides are empty or missing', async () => {
    const payloads = [
      { enabled: false },
      { enabled: false, slides: null },
      { enabled: false, slides: {} },
      {
        enabled: false,
        slides: {
          'en-GB': [{ title: 'Only one', text: '', cta: '', href: '' }],
        },
      },
    ];
    for (const homeBanner of payloads) {
      const { service } = makeService({});
      await expect(
        service.publish('home-banner', 'emp-1', 'hide', { homeBanner }),
      ).resolves.toMatchObject({ section: 'home-banner' });
      const home = await service.getHomepageBanners();
      expect(home.enabled).toBe(false);
      expect(home.publishedAt).toBeInstanceOf(Date);
      await expect(service.getPublishedHomepageBanners()).resolves.toEqual({
        published: true,
        slides: null,
      });
    }
  });

  it('leaves working data and published snapshot untouched when Homepage Banner publish validation fails', async () => {
    const publishedAt = new Date('2026-12-24T00:00:00.000Z');
    const valid = homepageSlides();
    const makeWorld = () =>
      makeService({
        homepageBanner: {
          enabled: false,
          slides: { 'en-GB': [valid['en-GB'][0]], 'zh-CN': [] },
          publishedEnabled: true,
          publishedSlides: valid,
          publishedAt,
          publishedBy: 'emp-1',
        },
      });
    const twoSlides = {
      'en-GB': valid['en-GB'].slice(0, 2),
      'zh-CN': valid['zh-CN'],
    };
    const fourSlides = {
      'en-GB': [...valid['en-GB'], valid['en-GB'][0]],
      'zh-CN': valid['zh-CN'],
    };
    const withField = (
      language: 'en-GB' | 'zh-CN',
      index: number,
      field: 'title' | 'text' | 'cta' | 'href',
      value: string,
    ) => ({
      ...valid,
      [language]: valid[language].map((slide, slideIndex) =>
        slideIndex === index ? { ...slide, [field]: value } : slide,
      ),
    });
    const cases: Array<[string, unknown]> = [
      ['enabled with no slides', { enabled: true }],
      ['enabled with two slides', { enabled: true, slides: twoSlides }],
      ['enabled with four slides', { enabled: true, slides: fourSlides }],
      ['missing zh-CN', { enabled: true, slides: { 'en-GB': valid['en-GB'] } }],
      ['blank title', { enabled: true, slides: withField('zh-CN', 0, 'title', '   ') }],
      ['blank text', { enabled: true, slides: withField('en-GB', 1, 'text', '') }],
      ['blank cta', { enabled: true, slides: withField('zh-CN', 2, 'cta', ' ') }],
      ['blank href', { enabled: true, slides: withField('en-GB', 0, 'href', '') }],
      ['relative href without slash', { enabled: true, slides: withField('en-GB', 0, 'href', 'courses') }],
      ['non-https absolute href', { enabled: true, slides: withField('zh-CN', 1, 'href', 'http://example.com') }],
      ['ftp href', { enabled: true, slides: withField('zh-CN', 1, 'href', 'ftp://example.com') }],
    ];

    for (const [label, homeBanner] of cases) {
      const world = makeWorld();
      await expect(
        world.service.publish(
          'home-banner',
          'emp-2',
          'bad payload',
          { homeBanner },
        ),
      ).rejects.toMatchObject({
        response: { code: 'OPERATIONS_INVALID' },
      });
      expect(world.homepageBanner()).toMatchObject({
        enabled: false,
        slides: { 'en-GB': [valid['en-GB'][0]], 'zh-CN': [] },
        publishedEnabled: true,
        publishedSlides: valid,
        publishedAt,
        publishedBy: 'emp-1',
      });
      expect(world.prisma.$transaction).not.toHaveBeenCalled();
      expect(world.prisma.courseAuthoringActivity.create).not.toHaveBeenCalled();
      void label;
    }
  });

  it('rejects invalid publish sections with BadRequestException 400 without writing History', async () => {
    const { service, prisma } = makeService({ courses: [course('course-a')] });
    for (const section of ['', 'homepage-banner', 'POPULAR', 'all', 'popular,banner']) {
      await expect(
        service.publish(section, 'emp-1', 'bad section'),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
    await expect(
      service.publish(null as never, 'emp-1', 'bad section'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.courseAuthoringActivity.create).not.toHaveBeenCalled();
  });

  it('rejects malformed publish payloads with 400/409 instead of TypeError 500', async () => {
    const { service, prisma } = makeService({ courses: [course('course-a')] });
    const cases: Array<[string, string, unknown]> = [
      ['popular is null', 'popular', { popular: null }],
      ['popular is a string', 'popular', { popular: 'nope' }],
      ['popular.items not array', 'popular', { popular: { items: 'nope' } }],
      ['popular item null', 'popular', { popular: { items: [null] } }],
      ['popular item not object', 'popular', { popular: { items: ['course-a'] } }],
      ['popular courseId not string', 'popular', { popular: { items: [{ courseId: 42 }] } }],
      ['popular sortOrder not number', 'popular', { popular: { items: [{ courseId: 'course-a', sortOrder: 'x' }] } }],
      ['banner is null', 'banner', { banner: null }],
      ['banner is a string', 'banner', { banner: 'nope' }],
      ['banner localized not object', 'banner', { banner: { enabled: false, localized: 'nope' } }],
      ['homeBanner is null', 'home-banner', { homeBanner: null }],
      ['homeBanner is a string', 'home-banner', { homeBanner: 'nope' }],
      ['homeBanner.slides not object', 'home-banner', { homeBanner: { enabled: true, slides: 'nope' } }],
      ['homeBanner.slides language not array', 'home-banner', { homeBanner: { enabled: true, slides: { 'en-GB': 'nope' } } }],
      ['homeBanner.slides item not object', 'home-banner', { homeBanner: { enabled: true, slides: { 'en-GB': [null] } } }],
      ['homeBanner.slides item field not string', 'home-banner', { homeBanner: { enabled: true, slides: { 'en-GB': [{ title: 1 }] } } }],
    ];

    for (const [label, section, payload] of cases) {
      await expect(
        service.publish(section, 'emp-1', label, payload as never),
      ).rejects.toMatchObject({
        status: 400,
      });
    }
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.courseAuthoringActivity.create).not.toHaveBeenCalled();
  });
});
