import { PreviewService } from './preview.service';
import type { VersionSnapshot } from './version-snapshot';

type SnapshotLesson = VersionSnapshot['course']['lessons'][number];

function completeLesson(
  id: string,
  code: string,
  sortOrder: number,
  title: string,
): SnapshotLesson {
  return {
    id,
    code,
    sortOrder,
    localizations: [
      {
        language: 'en-GB',
        title,
        description: 'Summary',
        videoAssetId: `${id}-en`,
        videoDurationSeconds: 120,
        textHtml: null,
        textLearningPoints: [],
      },
      {
        language: 'zh-CN',
        title: `${title}（中文）`,
        description: '摘要',
        videoAssetId: `${id}-zh`,
        videoDurationSeconds: 120,
        textHtml: null,
        textLearningPoints: [],
      },
    ],
    exhibits: [],
    learningPoints: ['en-GB', 'zh-CN'].map((language) => ({
      language,
      code: 'V1',
      title: 'Start here',
      source: 'VIDEO',
      timeSeconds: 0,
      anchorHeading: null,
      sortOrder: 0,
    })),
    triggers: [],
    readings: [
      {
        language: 'en-GB',
        type: 'BOOK',
        title: 'A book',
        author: 'An author',
        whyRecommended: 'Further reading',
        sortOrder: 0,
      },
    ],
    questions: [],
    applicationTest: null,
  };
}

function snapshotWith(lessons: SnapshotLesson[]): VersionSnapshot {
  return {
    formatVersion: 2,
    capturedAt: '2026-12-24T00:00:00.000Z',
    course: {
      code: 'S001',
      slug: 's001',
      categoryId: null,
      coverAssetId: null,
      learningMode: 'VIDEO_ONLY',
      defaultContentLanguage: 'en-GB',
      learningLanguages: ['en-GB', 'zh-CN'],
      localizations: [
        {
          language: 'en-GB',
          title: 'Course',
          shortDescription: 'Summary',
          overview: 'Overview',
          whatYouLearn: [],
          provides: [],
        },
      ],
      lessons,
    },
  };
}

function previewService(snapshot: VersionSnapshot) {
  const prisma = {
    commerceCourse: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'c1',
        slug: 's001',
        code: 'S001',
        defaultContentLanguage: 'en-GB',
        learningMode: 'VIDEO_ONLY',
        learningLanguages: ['en-GB', 'zh-CN'],
        category: null,
        cover: null,
      }),
    },
    coursePlan: { findMany: jest.fn().mockResolvedValue([]) },
    courseVersion: {
      findFirst: jest.fn().mockResolvedValue({ versionLabel: null, snapshotData: snapshot }),
    },
    courseMediaAsset: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const trial = {
    get: jest.fn().mockResolvedValue({ enabled: false, rows: [] }),
  };
  return new PreviewService(prisma as never, trial as never);
}

describe('PreviewService lesson numbering (BUG-0470)', () => {
  const previousAppEnv = process.env.APP_ENV;
  afterEach(() => {
    if (previousAppEnv === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = previousAppEnv;
  });

  it('uses the Lesson Number in Sandbox even after incomplete lessons are filtered out', async () => {
    process.env.APP_ENV = 'SANDBOX';
    const incomplete = completeLesson('l1', 'S001-L01', 1, 'First lesson');
    // Default-language content is the required one; an incomplete lesson must miss it.
    incomplete.localizations[0].title = '';
    const snapshot = snapshotWith([
      incomplete,
      completeLesson('l3', 'S001-L03', 3, 'Third lesson'),
    ]);
    const preview = await previewService(snapshot).preview('c1', 'v1');
    expect(preview.lessons.map((lesson) => [lesson.id, lesson.index, lesson.lessonNumber])).toEqual([
      ['l3', 1, 3],
    ]);
  });

  it('keeps non-consecutive Lesson Numbers for complete lessons in Sandbox', async () => {
    process.env.APP_ENV = 'SANDBOX';
    const snapshot = snapshotWith([
      completeLesson('l1', 'S001-L01', 1, 'First lesson'),
      completeLesson('l3', 'S001-L03', 3, 'Third lesson'),
    ]);
    const preview = await previewService(snapshot).preview('c1', 'v1');
    expect(preview.lessons.map((lesson) => [lesson.index, lesson.lessonNumber])).toEqual([
      [1, 1],
      [2, 3],
    ]);
  });

  it('omits lessonNumber outside Sandbox so positional numbering is unchanged', async () => {
    process.env.APP_ENV = 'DEV';
    const snapshot = snapshotWith([
      completeLesson('l1', 'L001', 1, 'First lesson'),
      completeLesson('l3', 'L003', 2, 'Third lesson'),
    ]);
    const preview = await previewService(snapshot).preview('c1', 'v1');
    expect(preview.lessons.map((lesson) => lesson.index)).toEqual([1, 2]);
    expect(
      preview.lessons.map((lesson) => Object.prototype.hasOwnProperty.call(lesson, 'lessonNumber')),
    ).toEqual([false, false]);
  });
});
