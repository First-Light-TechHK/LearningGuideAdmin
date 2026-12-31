import { PublishingService } from './publishing.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { TrialService } from './trial.service';
import type { CommerceCourseConfig } from './commerce.config';

/**
 * Notification P0：COURSE_NEW_LAUNCH 在课程第一次变为 ONLINE 时发出，
 * 不看发布时的 notifyLearners 勾选（PRD 第 5 节）。
 */
const COURSE_ID = 'course-1';
const LIVE_VERSION_ID = 'version-9';

type Fake = {
  onlineCount: number;
  missingVersion?: boolean;
  unavailableCourseware?: boolean;
  archivedAt?: Date;
  publishedCategoryId?: string | null;
  lastPublishDetail: unknown;
  liveStatus: 'ONLINE' | 'HIDDEN' | 'OFFLINE';
};

function buildService(fake: Fake): PublishingService {
  const published = {
    code: 'C001',
    slug: 'published-course',
    defaultContentLanguage: 'zh-CN',
    localizations: [{ language: 'zh-CN', title: '已上线的课程' }],
    lessons: [],
    categoryId: fake.publishedCategoryId === undefined ? 'live-category' : fake.publishedCategoryId,
  };
  const tx = {
    discoveryBanner: { updateMany: jest.fn() },
    $queryRaw: jest.fn()
      .mockResolvedValueOnce([{ id: COURSE_ID }]) // Target row lock.
      .mockResolvedValueOnce([published])
      .mockResolvedValue([]), // No competing online course.
    commerceCourse: {
      update: jest.fn(),
      findUnique: jest.fn((args: { select: Record<string, unknown> }) =>
        Promise.resolve(
          'liveVersionId' in args.select
            ? {
                id: COURSE_ID,
                liveVersionId: LIVE_VERSION_ID,
                liveStatus: fake.liveStatus,
                archivedAt: fake.archivedAt ?? null,
              }
            : {
                code: 'C001',
                slug: 'renaissance-in-florence',
                defaultContentLanguage: 'en-GB',
                localizations: [{ language: 'en-GB', title: 'Renaissance' }],
                category: {
                  name: 'Art',
                  localized: { 'en-GB': { name: 'Art History' } },
                },
              },
        ),
      ),
    },
    courseVersion: {
      findUnique: jest.fn().mockResolvedValue({
        snapshotData: {
          course: {
            lessons: fake.unavailableCourseware
              ? [{ courseware: { items: [{ versionId: 'withdrawn' }] } }]
              : [],
          },
        },
      }),
      findFirst: jest.fn(({ where }: { where: { id: string; courseId: string } }) => {
        if (fake.missingVersion || where.id !== LIVE_VERSION_ID || where.courseId !== COURSE_ID) return null;
        return {
          course: { categoryId: 'draft-category' },
          snapshotData: {
            course: published,
          },
        };
      }),
    },
    courseCatalogueEntry: {
      findUnique: jest.fn(({ where }: { where: { id: string } }) =>
        where.id === 'live-category'
          ? { name: 'Science', localized: { 'zh-CN': { name: '科学' } } }
          : { name: 'Draft category', localized: {} },
      ),
    },
    courseAuthoringActivity: {
      create: jest.fn(async ({ data }: { data: { detail?: unknown } }) => {
        const detail = data.detail as { to?: string } | undefined;
        if (detail?.to === 'ONLINE') fake.onlineCount += 1;
        return {};
      }),
      count: jest.fn().mockResolvedValue(fake.onlineCount),
      findFirst: jest
        .fn()
        .mockResolvedValue(
          fake.lastPublishDetail === undefined
            ? null
            : { detail: fake.lastPublishDetail },
        ),
    },
  };
  const prisma = {
    ...tx,
    $transaction: jest.fn((operation: (client: typeof tx) => unknown) => operation(tx)),
  };
  return new PublishingService(
    prisma as unknown as PrismaService,
    {} as TrialService,
    {} as CommerceCourseConfig,
  );
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('COURSE_NEW_LAUNCH hook on the first ONLINE', () => {
  const realFetch = globalThis.fetch;
  const saved = {
    base: process.env.PORTAL_NOTIFICATIONS_BASE_URL,
    token: process.env.PORTAL_NOTIFICATIONS_TOKEN,
  };
  let fetchStub: jest.Mock;

  beforeEach(() => {
    process.env.PORTAL_NOTIFICATIONS_BASE_URL = 'http://portal.test';
    process.env.PORTAL_NOTIFICATIONS_TOKEN = 'test-token';
    fetchStub = jest.fn(() =>
      Promise.resolve(new Response('{"ok":true}', { status: 200 })),
    );
    globalThis.fetch = fetchStub as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    for (const [name, value] of [
      ['PORTAL_NOTIFICATIONS_BASE_URL', saved.base],
      ['PORTAL_NOTIFICATIONS_TOKEN', saved.token],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const goOnline = (fake: Partial<Fake>) =>
    buildService({
      onlineCount: 0,
      lastPublishDetail: { notifyLearners: true },
      liveStatus: 'OFFLINE',
      ...fake,
    }).changeStatus(COURSE_ID, { status: 'ONLINE', reason: 'Launch' }, null);

  it('requires an archived course to be restored before it can go online', async () => {
    await expect(goOnline({ archivedAt: new Date(0) })).rejects.toMatchObject({
      response: { code: 'COURSE_ARCHIVED' },
    });
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it('blocks unavailable courseware before sending a launch notification', async () => {
    await expect(
      goOnline({ unavailableCourseware: true }),
    ).rejects.toMatchObject({
      response: { code: 'COURSEWARE_REFERENCE_UNAVAILABLE' },
    });
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it('sends the event once on the first ONLINE', async () => {
    await goOnline({});
    await flush();
    expect(fetchStub).toHaveBeenCalledTimes(1);
    const [url, init] = fetchStub.mock.calls[0] as [string, RequestInit];
    expect(url.endsWith('/api/integration/notifications/events')).toBe(true);
    const body = JSON.parse(String(init.body)) as {
      eventType: string;
      eventKey: string;
      params: Record<string, string>;
    };
    expect(body.eventType).toBe('COURSE_NEW_LAUNCH');
    expect(body.eventKey).toBe(`course:${COURSE_ID}:${LIVE_VERSION_ID}`);
    expect(Object.keys(body.params).sort()).toEqual([
      'category_name',
      'course_link',
      'course_title',
    ]);
  });

  it('links to the exact listed course and uses its published title, language and category despite a new draft', async () => {
    await goOnline({});
    await flush();
    const [, init] = fetchStub.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as { params: Record<string, string> };
    expect(body.params).toEqual({
      course_title: '已上线的课程',
      category_name: '科学',
      course_link: '/zh-CN/portal/courses/published-course?adminCourseId=course-1',
    });
  });

  it('keeps a deliberately uncategorised snapshot separate from the draft category', async () => {
    await goOnline({ publishedCategoryId: null });
    await flush();
    const [, init] = fetchStub.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as { params: Record<string, string> };
    expect(body.params.category_name).toBe('');
  });

  it('never sends draft content if the listed version is unavailable or belongs to another course', async () => {
    await goOnline({ missingVersion: true });
    await flush();
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it('sends the event even when notifyLearners was not ticked (PRD section 5)', async () => {
    await goOnline({ lastPublishDetail: { notifyLearners: false } });
    await flush();
    expect(fetchStub).toHaveBeenCalledTimes(1);
  });

  it('sends nothing when an earlier ONLINE transition is already in the audit', async () => {
    await goOnline({ onlineCount: 2 });
    await flush();
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it('sends nothing for an ONLINE no-op retry', async () => {
    await buildService({
      onlineCount: 1,
      lastPublishDetail: { notifyLearners: true },
      liveStatus: 'ONLINE',
    }).changeStatus(COURSE_ID, { status: 'ONLINE', reason: 'Retry' }, null);
    await flush();
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it.each(['HIDDEN', 'OFFLINE'] as const)(
    'sends nothing when the status changes to %s',
    async (status) => {
      await buildService({
        onlineCount: 1,
        lastPublishDetail: { notifyLearners: true },
        liveStatus: 'ONLINE',
      }).changeStatus(COURSE_ID, { status, reason: 'Pause' }, null);
      await flush();
      expect(fetchStub).not.toHaveBeenCalled();
    },
  );

  it('still returns the status change when the Portal call fails', async () => {
    fetchStub.mockRejectedValue(new Error('portal down'));
    await expect(goOnline({})).resolves.toEqual({
      from: 'OFFLINE',
      to: 'ONLINE',
      reason: 'Launch',
    });
    await flush();
  });
});
