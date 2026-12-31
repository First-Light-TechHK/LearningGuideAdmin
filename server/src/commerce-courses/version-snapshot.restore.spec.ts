import { Prisma } from '@prisma/client';

import {
  applyVersionSnapshotInTx,
  type SnapshotLesson,
  type VersionSnapshot,
} from './version-snapshot';
import { effectiveLessonNumber } from './lesson-numbering';
import { PublishingService } from './publishing.service';
import { lessonProjection } from './lesson-projection';

type LessonRow = {
  id: string;
  courseId: string;
  code: string;
  sortOrder: number;
  archivedAt: Date | null;
};
type ExhibitRow = {
  id: string;
  courseId: string;
  lessonId: string;
  code: string;
  sortOrder: number;
};

function p2002() {
  return new Prisma.PrismaClientKnownRequestError('duplicate', {
    code: 'P2002',
    meta: { target: ['courseId', 'code'] },
    clientVersion: '6.19.3',
  });
}

function snapshotLesson(input: {
  id: string;
  code: string;
  sortOrder: number;
  exhibits?: SnapshotLesson['exhibits'];
}): SnapshotLesson {
  return {
    id: input.id,
    code: input.code,
    sortOrder: input.sortOrder,
    localizations: [],
    exhibits: input.exhibits ?? [],
    learningPoints: [],
    triggers: [],
    readings: [],
    questions: [],
    applicationTest: null,
  };
}

function snapshot(
  code: string,
  lessons: SnapshotLesson[],
): VersionSnapshot {
  return {
    formatVersion: 2,
    capturedAt: '2026-12-24T00:00:00.000Z',
    course: {
      code,
      slug: 'slug',
      categoryId: null,
      coverAssetId: null,
      learningMode: 'VIDEO_AND_TEXT',
      defaultContentLanguage: 'en-GB',
      learningLanguages: [],
      localizations: [],
      lessons,
    },
  };
}

function fakeDb(options: {
  courseCode: string;
  lessons: Array<Omit<LessonRow, 'courseId' | 'archivedAt'> & { archivedAt?: Date | null }>;
  exhibits?: Array<Omit<ExhibitRow, 'courseId'>>;
}) {
  const course = { code: options.courseCode };
  const lessons: LessonRow[] = options.lessons.map((lesson) => ({
    courseId: 'c1',
    archivedAt: null,
    ...lesson,
  }));
  let exhibits: ExhibitRow[] = (options.exhibits ?? []).map((exhibit) => ({
    courseId: 'c1',
    ...exhibit,
  }));
  let generated = 0;

  const tx = {
    commerceCourse: {
      findUnique: jest.fn().mockImplementation(() =>
        Promise.resolve({
          id: 'c1',
          code: course.code,
          learningLanguages: [],
          learningMode: 'VIDEO_AND_TEXT',
          slug: 'slug',
          defaultContentLanguage: 'en-GB',
          liveVersionId: null,
        }),
      ),
      update: jest.fn().mockImplementation(({ data }: { data: Record<string, unknown> }) => {
        if (typeof data.code === 'string') course.code = data.code;
        return Promise.resolve(course);
      }),
    },
    trialSetting: { findMany: jest.fn().mockResolvedValue([]) },
    learningPoint: {
      findMany: jest.fn().mockResolvedValue([]),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      create: jest.fn().mockResolvedValue({}),
    },
    lesson: {
      findMany: jest.fn().mockImplementation(({ where }: { where?: { courseId?: string } } = {}) =>
        Promise.resolve(
          lessons
            .filter((lesson) => !where?.courseId || lesson.courseId === where.courseId)
            .map((lesson) => ({ ...lesson })),
        ),
      ),
      update: jest.fn().mockImplementation(({ where, data }: {
        where: { id: string };
        data: Partial<LessonRow>;
      }) => {
        const row = lessons.find((lesson) => lesson.id === where.id);
        if (!row) throw new Error(`missing lesson ${where.id}`);
        if (
          data.code &&
          lessons.some(
            (lesson) =>
              lesson.id !== row.id &&
              lesson.courseId === row.courseId &&
              lesson.code === data.code,
          )
        ) {
          throw p2002();
        }
        Object.assign(row, data);
        return Promise.resolve({ ...row });
      }),
      updateMany: jest.fn().mockImplementation(({ where, data }: {
        where: { courseId: string; archivedAt: null; code: { notIn: string[] } };
        data: Partial<LessonRow>;
      }) => {
        const rows = lessons.filter(
          (lesson) =>
            lesson.courseId === where.courseId &&
            (where.archivedAt === null ? lesson.archivedAt === null : true) &&
            !where.code.notIn.includes(lesson.code),
        );
        for (const row of rows) Object.assign(row, data);
        return Promise.resolve({ count: rows.length });
      }),
      upsert: jest.fn().mockImplementation(({ where, create, update }: {
        where: { id: string };
        create: { id: string; courseId: string; code: string; sortOrder: number };
        update: { code: string; sortOrder: number; archivedAt: null };
      }) => {
        const existing = lessons.find((lesson) => lesson.id === where.id);
        if (existing) {
          if (
            lessons.some(
              (lesson) =>
                lesson.id !== existing.id &&
                lesson.courseId === existing.courseId &&
                lesson.code === update.code,
            )
          ) {
            throw p2002();
          }
          Object.assign(existing, {
            code: update.code,
            sortOrder: update.sortOrder,
            archivedAt: 'archivedAt' in update ? update.archivedAt : existing.archivedAt,
          });
          return Promise.resolve({ ...existing });
        }
        if (
          lessons.some(
            (lesson) =>
              lesson.courseId === create.courseId && lesson.code === create.code,
          )
        ) {
          throw p2002();
        }
        const row: LessonRow = {
          id: create.id,
          courseId: create.courseId,
          code: create.code,
          sortOrder: create.sortOrder,
          archivedAt: null,
        };
        lessons.push(row);
        return Promise.resolve({ ...row });
      }),
    },
    exhibit: {
      findMany: jest.fn().mockImplementation(({ where }: {
        where: { courseId: string; OR?: Array<{ courseId: string } | { id: { in: string[] } }> };
      }) => {
        const idList = where.OR?.find((entry): entry is { id: { in: string[] } } =>
          'id' in entry,
        )?.id.in ?? [];
        return Promise.resolve(
          exhibits
            .filter(
              (exhibit) =>
                exhibit.courseId === where.courseId || idList.includes(exhibit.id),
            )
            .map((exhibit) => ({ ...exhibit })),
        );
      }),
      deleteMany: jest.fn().mockImplementation(({ where }: { where: { lessonId: string } }) => {
        const before = exhibits.length;
        exhibits = exhibits.filter((exhibit) => exhibit.lessonId !== where.lessonId);
        return Promise.resolve({ count: before - exhibits.length });
      }),
      create: jest.fn().mockImplementation(({ data }: {
        data: {
          id?: string;
          lessonId: string;
          courseId: string;
          code: string;
          sortOrder: number;
          type: string;
          mediaAssetId: string | null;
          thumbnailAssetId: string | null;
          sourceText: string | null;
          localized: unknown;
        };
      }) => {
        const id = data.id ?? `generated-exhibit-${++generated}`;
        if (exhibits.some((exhibit) => exhibit.id === id)) {
          throw p2002();
        }
        const row: ExhibitRow = {
          id,
          courseId: data.courseId,
          lessonId: data.lessonId,
          code: data.code,
          sortOrder: data.sortOrder,
        };
        exhibits.push(row);
        return Promise.resolve({ ...row });
      }),
    },
    exhibitTrigger: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      create: jest.fn().mockResolvedValue({}),
    },
    lessonLocalization: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      create: jest.fn().mockResolvedValue({}),
    },
    recommendedReading: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      create: jest.fn().mockResolvedValue({}),
    },
    knowledgeQuestion: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue({}),
    },
    applicationTest: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue({}),
    },
    courseLocalization: { upsert: jest.fn().mockResolvedValue({}) },
  };
  return { tx, course, lessons, exhibits: () => exhibits };
}

const previousAppEnv = process.env.APP_ENV;
afterEach(() => {
  if (previousAppEnv === undefined) delete process.env.APP_ENV;
  else process.env.APP_ENV = previousAppEnv;
});

describe('applyVersionSnapshotInTx lesson identity resolution', () => {
  beforeEach(() => {
    process.env.APP_ENV = 'DEV';
  });

  it.each([
    'restore',
    'renumber after restore',
    'import supersedes restore',
    'mismatched version label',
    'prefix in use',
    'new UUID',
    'ambiguous source',
  ])(
    'preserves only verified historical IDs after a release gap: %s',
    async (scenario) => {
      const missing = snapshotLesson({
        id: 'u1',
        code: 'S001-L03',
        sortOrder: 3,
      });
      missing.contentIdPrefix = 'S001-L01';
      missing.localizations = [
        {
          language: 'en-GB',
          title: 'First',
          description: null,
          textHtml: '<h1>One</h1><p>Original</p>',
          textLearningPoints: [],
          videoAssetId: null,
          videoDurationSeconds: null,
        },
      ];
      const retained = snapshotLesson({
        id: 'u2',
        code: 'S001-L02',
        sortOrder: 2,
      });
      if (scenario === 'ambiguous source')
        retained.contentIdPrefix = missing.contentIdPrefix;
      const original = snapshot('S001', [retained, missing]);
      const historical = structuredClone(original);
      const live = snapshot('S001', [snapshotLesson(retained)]);
      if (scenario === 'prefix in use')
        live.course.lessons[0].contentIdPrefix = missing.contentIdPrefix;
      const db = fakeDb({
        courseCode: 'S001',
        lessons: [
          { id: 'u1', code: 'S001-L03', sortOrder: 3, archivedAt: new Date(0) },
          { id: 'u2', code: 'S001-L02', sortOrder: 2 },
        ],
      });
      const draft = {
        liveVersionId: 'live',
        liveStatus: 'OFFLINE',
        hasDraft: false,
        revision: 2,
      };
      const restored = {
        courseId: 'c1',
        versionNo: 1,
        versionLabel: '1.1',
        snapshotData: original,
      };
      const written = new Map<string, SnapshotLesson['localizations']>();
      db.tx.lessonLocalization.create.mockImplementation(
        ({
          data,
        }: {
          data: SnapshotLesson['localizations'][number] & { lessonId: string };
        }) => {
          written.set(data.lessonId, [data]);
          return Promise.resolve(data);
        },
      );
      db.tx.commerceCourse.update.mockImplementation(
        ({ data }: { data: Partial<typeof draft> }) =>
          Promise.resolve(Object.assign(draft, data)),
      );
      db.tx.commerceCourse.findUnique.mockImplementation(() =>
        Promise.resolve({
          ...live.course,
          ...draft,
          id: 'c1',
          lessons: db.lessons
            .filter((row) => !row.archivedAt)
            .map((row) => ({
              ...snapshotLesson(row),
              localizations: written.get(row.id) ?? [],
              applicationTests: [],
            })),
        }),
      );
      const activities: Array<{ action: string; versionNo: number }> = [];
      const tx = {
        ...db.tx,
        $queryRaw: jest.fn().mockResolvedValue([draft]),
        courseVersion: {
          findUnique: jest.fn(
            ({
              where,
            }: {
              where: {
                id?: string;
                courseId_versionNo?: { courseId: string; versionNo: number };
              };
            }) => {
              if (where.id === 'live')
                return {
                  courseId: 'c1',
                  contentHash: 'live-hash',
                  snapshotData: live,
                };
              const key = where.courseId_versionNo;
              return where.id === 'old' ||
                (key?.courseId === 'c1' && key.versionNo === 1)
                ? restored
                : null;
            },
          ),
          findFirst: jest.fn(),
          create: jest.fn(
            ({ data }: { data: { snapshotData: VersionSnapshot } }) => ({
              ...data,
              id: 'next',
            }),
          ),
        },
        courseAuthoringActivity: {
          create: jest.fn(
            ({ data }: { data: { action: string; versionNo: number } }) =>
              activities.push(data),
          ),
          findFirst: jest.fn(() =>
            activities.find((activity) => activity.action === 'RESTORE'),
          ),
        },
      };
      const service = new PublishingService(
        {
          ...tx,
          $transaction: (run: (client: typeof tx) => unknown) => run(tx),
        } as never,
        {} as never,
        {} as never,
      );
      const revision = () => Promise.resolve(() => undefined);
      jest.spyOn(service, 'completenessForDraft').mockResolvedValue({
        canPublish: true,
        steps: { content: { lessons: [] } },
      } as never);
      await service.restore('c1', 'old', null, revision);
      expect(draft).toMatchObject({
        liveVersionId: 'live',
        draftSourceType: 'RESTORE',
      });
      expect(db.lessons[0].archivedAt).toBeNull();
      if (scenario === 'renumber after restore')
        db.lessons[0].code = 'S001-L04';
      if (scenario === 'import supersedes restore')
        Object.assign(draft, { draftSourceType: 'IMPORT' });
      if (scenario === 'mismatched version label')
        Object.assign(draft, { draftSourceVersionLabel: '1.2' });
      if (scenario === 'new UUID') {
        db.lessons[0].id = 'replacement';
        written.set('replacement', written.get(missing.id)!);
      }
      await service.publish('c1', null, {}, revision);
      const released =
        tx.courseVersion.create.mock.calls[0][0].data.snapshotData;
      const lesson = released.course.lessons.find(
        (row) => row.id === db.lessons[0].id,
      )!;
      if (scenario === 'restore' || scenario === 'renumber after restore') {
        expect(
          lessonProjection.rebuildContents(lesson, released, 'c1'),
        ).toEqual(lessonProjection.rebuildContents(missing, original, 'c1'));
      } else {
        expect(lesson.contentIdPrefix).toBe(`lesson-${db.lessons[0].id}`);
      }
      expect(original).toEqual(historical);
      if (scenario === 'import supersedes restore') {
        expect(tx.courseAuthoringActivity.findFirst).not.toHaveBeenCalled();
        expect(tx.courseVersion.findUnique).toHaveBeenCalledTimes(2);
      } else {
        expect(tx.courseAuthoringActivity.findFirst).toHaveBeenCalledWith({
          where: { courseId: 'c1', action: 'RESTORE' },
          orderBy: { id: 'desc' },
          select: { versionNo: true },
        });
        expect(tx.courseVersion.findUnique).toHaveBeenCalledTimes(3);
      }
    },
  );

  it('keeps the existing no-op path when snapshot ids and codes all match', async () => {
    const db = fakeDb({
      courseCode: 'S001',
      lessons: [
        { id: 'u1', code: 'S001-L01', sortOrder: 1 },
        { id: 'u2', code: 'S001-L03', sortOrder: 3 },
      ],
    });
    await applyVersionSnapshotInTx(
      db.tx as never,
      'c1',
      snapshot('S001', [
        snapshotLesson({ id: 'u1', code: 'S001-L01', sortOrder: 1 }),
        snapshotLesson({ id: 'u2', code: 'S001-L03', sortOrder: 3 }),
      ]),
      'package',
    );
    expect(db.tx.lesson.update).not.toHaveBeenCalled();
    expect(db.lessons.map((lesson) => [lesson.id, lesson.code, lesson.sortOrder, lesson.archivedAt])).toEqual([
      ['u1', 'S001-L01', 1, null],
      ['u2', 'S001-L03', 3, null],
    ]);
  });

  it.each([
    ['original lesson', 'READY', 'T1'],
    ['different lesson', 'RE_CONFIRM', null],
    ['missing lesson', 'RE_CONFIRM', null],
    ['ambiguous lesson', 'RE_CONFIRM', null],
    ['unchanged code', 'READY', 'T1'],
    ['pending confirmation', 'RE_CONFIRM', 'T1'],
  ] as const)(
    'resolves a legacy text trial independently of display code: %s',
    async (owner, status, textLpCode) => {
      const original = snapshotLesson({ id: 'u1', code: 'L002', sortOrder: 1 });
      const other = snapshotLesson({ id: 'u2', code: 'L005', sortOrder: 2 });
      const point = {
        source: 'TEXT', language: 'en-GB', code: 'T1', title: 'End of trial',
        timeSeconds: null, anchorHeading: null, sortOrder: 1,
      };
      original.learningPoints = [{ ...point, code: owner === 'different lesson' ? 'T2' : 'T1' }];
      other.learningPoints = [{ ...point, code: owner === 'original lesson' ? 'T2' : 'T1' }];
      const live = snapshot('S001', [original, other]);
      const target = structuredClone(live);
      if (owner === 'missing lesson') live.course.lessons.shift();
      if (owner === 'ambiguous lesson')
        live.course.lessons.push(snapshotLesson({ id: 'u1', code: 'L006', sortOrder: 3 }));

      const db = fakeDb({
        courseCode: 'S001',
        lessons: owner === 'unchanged code' ? [original, other] : [
          { id: 'u1', code: 'L005', sortOrder: 1 },
          { id: 'u2', code: 'L002', sortOrder: 2 },
        ],
      });
      const trial = {
        id: 'trial-1', lessonId: 'u1',
        status: owner === 'pending confirmation' ? 'RE_CONFIRM' : 'READY',
        textCutoffLearningPointId: 'removed-point', confirmedTextCutoffCode: 'T1',
        cutoffs: { 'en-GB': { videoSeconds: 15 }, 'zh-CN': { textLpCode: 'T8' } },
      };
      db.tx.commerceCourse.findUnique.mockResolvedValue({ ...live.course, id: 'c1', liveVersionId: 'live' });
      const tx = {
        ...db.tx,
        courseVersion: { findUnique: async () => ({ courseId: 'c1', snapshotData: live }) },
        trialSetting: {
          findMany: async () => [trial],
          update: async ({ where, data }: { where: { id: string }; data: object }) => {
            expect(where.id).toBe(trial.id);
            return Object.assign(trial, data);
          },
        },
      };
      await applyVersionSnapshotInTx(tx as never, 'c1', target, 'version');
      expect(trial).toMatchObject({
        lessonId: 'u1', status,
        cutoffs: { 'en-GB': { videoSeconds: 15, textLpCode }, 'zh-CN': { textLpCode: 'T8' } },
      });
    },
  );

  it('restores an older version after lessons were renumbered, resolving rows by id', async () => {
    process.env.APP_ENV = 'SANDBOX';
    const db = fakeDb({
      courseCode: 'S001',
      lessons: [
        { id: 'u1', code: 'S001-L03', sortOrder: 3 },
        { id: 'u2', code: 'S001-L05', sortOrder: 5 },
      ],
    });
    await applyVersionSnapshotInTx(
      db.tx as never,
      'c1',
      snapshot('S001', [
        snapshotLesson({ id: 'u1', code: 'S001-L01', sortOrder: 1 }),
        snapshotLesson({ id: 'u2', code: 'S001-L02', sortOrder: 2 }),
      ]),
      'version',
    );
    expect(db.lessons.map((lesson) => [lesson.id, lesson.code, lesson.sortOrder, lesson.archivedAt])).toEqual([
      ['u1', 'S001-L01', 1, null],
      ['u2', 'S001-L02', 2, null],
    ]);
  });

  it('restores swapped Lesson Numbers without hitting the unique code constraint', async () => {
    process.env.APP_ENV = 'SANDBOX';
    const db = fakeDb({
      courseCode: 'S001',
      lessons: [
        { id: 'u1', code: 'S001-L02', sortOrder: 2 },
        { id: 'u2', code: 'S001-L01', sortOrder: 1 },
      ],
    });
    await applyVersionSnapshotInTx(
      db.tx as never,
      'c1',
      snapshot('S001', [
        snapshotLesson({ id: 'u1', code: 'S001-L01', sortOrder: 1 }),
        snapshotLesson({ id: 'u2', code: 'S001-L02', sortOrder: 2 }),
      ]),
      'version',
    );
    expect(db.lessons.map((lesson) => [lesson.id, lesson.code, lesson.sortOrder, lesson.archivedAt])).toEqual([
      ['u1', 'S001-L01', 1, null],
      ['u2', 'S001-L02', 2, null],
    ]);
  });

  it('restores lesson codes after the Course ID changed', async () => {
    process.env.APP_ENV = 'SANDBOX';
    const db = fakeDb({
      courseCode: 'S002',
      lessons: [
        { id: 'u1', code: 'S002-L01', sortOrder: 1 },
        { id: 'u2', code: 'S002-L03', sortOrder: 3 },
      ],
    });
    await applyVersionSnapshotInTx(
      db.tx as never,
      'c1',
      snapshot('S001', [
        snapshotLesson({ id: 'u1', code: 'S001-L01', sortOrder: 1 }),
        snapshotLesson({ id: 'u2', code: 'S001-L03', sortOrder: 3 }),
      ]),
      'version',
    );
    expect(db.course.code).toBe('S001');
    expect(db.lessons.map((lesson) => [lesson.id, lesson.code, lesson.sortOrder, lesson.archivedAt])).toEqual([
      ['u1', 'S001-L01', 1, null],
      ['u2', 'S001-L03', 3, null],
    ]);
  });

  it('moves an unrelated lesson holding a target code aside and archives it', async () => {
    process.env.APP_ENV = 'SANDBOX';
    const db = fakeDb({
      courseCode: 'S001',
      lessons: [
        { id: 'u1', code: 'S001-L03', sortOrder: 3 },
        { id: 'u3', code: 'S001-L01', sortOrder: 1 },
      ],
    });
    await applyVersionSnapshotInTx(
      db.tx as never,
      'c1',
      snapshot('S001', [
        snapshotLesson({ id: 'u1', code: 'S001-L01', sortOrder: 1 }),
      ]),
      'version',
    );
    const restored = db.lessons.find((lesson) => lesson.id === 'u1');
    const moved = db.lessons.find((lesson) => lesson.id === 'u3');
    expect(restored).toMatchObject({ code: 'S001-L01', sortOrder: 1, archivedAt: null });
    expect(moved?.archivedAt).toBeInstanceOf(Date);
    expect(moved?.code).toBe('~retired-u3-L01');
    expect(effectiveLessonNumber(moved!)).toBe(1);
    expect(db.lessons.some((lesson) => lesson.code.startsWith('~tmp-'))).toBe(false);
  });

  it('retires moved-aside lessons with a code that preserves their Lesson Number instead of keeping ~tmp-<uuid>', async () => {
    process.env.APP_ENV = 'SANDBOX';
    const movedId = '00000000-0000-4000-8000-000000000007';
    const db = fakeDb({
      courseCode: 'S001',
      lessons: [
        { id: 'u1', code: 'S001-L03', sortOrder: 3 },
        { id: movedId, code: 'S001-L01', sortOrder: 1 },
      ],
    });
    await applyVersionSnapshotInTx(
      db.tx as never,
      'c1',
      snapshot('S001', [
        snapshotLesson({ id: 'u1', code: 'S001-L01', sortOrder: 1 }),
      ]),
      'version',
    );
    const moved = db.lessons.find((lesson) => lesson.id === movedId)!;
    expect(moved.archivedAt).toBeInstanceOf(Date);
    expect(moved.code).toBe(`~retired-${movedId}-L01`);
    expect(effectiveLessonNumber(moved)).toBe(1);
    expect(db.lessons.some((lesson) => lesson.code.startsWith('~tmp-'))).toBe(false);
  });

  it('keeps exhibit identities when restoring a version whose lesson code changed', async () => {
    process.env.APP_ENV = 'SANDBOX';
    const db = fakeDb({
      courseCode: 'S001',
      lessons: [{ id: 'u1', code: 'S001-L02', sortOrder: 2 }],
      exhibits: [{ id: 'ex1', lessonId: 'u1', code: 'E001', sortOrder: 1 }],
    });
    await expect(
      applyVersionSnapshotInTx(
        db.tx as never,
        'c1',
        snapshot('S001', [
          snapshotLesson({
            id: 'u1',
            code: 'S001-L01',
            sortOrder: 1,
            exhibits: [
              {
                id: 'ex1',
                code: 'E001',
                sortOrder: 1,
                type: 'IMAGE',
                mediaAssetId: null,
                thumbnailAssetId: null,
                sourceText: null,
                localized: {},
              },
            ],
          }),
        ]),
        'version',
      ),
    ).resolves.toBeUndefined();
    expect(db.lessons.find((lesson) => lesson.id === 'u1')).toMatchObject({
      code: 'S001-L01',
      sortOrder: 1,
      archivedAt: null,
    });
    expect(db.exhibits()).toEqual([
      { id: 'ex1', courseId: 'c1', lessonId: 'u1', code: 'E001', sortOrder: 1 },
    ]);
  });
});
