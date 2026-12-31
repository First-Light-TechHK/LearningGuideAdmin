import { PrismaKnowledgeClient } from '../ks/prisma-knowledge.client';
import { TeachingCardsService } from '../releases/teaching-cards.service';
import { learnerSnapshot } from './published-applications';

it('resolves only published visible lesson variants and exposes just question labels for linking', async () => {
  const en = { scenario: 'Same?', referenceAnswer: 'English', enabled: true };
  const zh = { ...en, referenceAnswer: '中文', assessmentCriteria: '判断依据' };
  const snapshotData = {
    visibleStudyLessonIds: ['a', 'b', 'c'],
    course: {
      localizations: [],
      defaultContentLanguage: 'en-GB',
      learningLanguages: ['en-GB', 'zh-CN'],
      lessons: [
        {
          id: 'a',
          code: 'L1',
          applicationTest: en,
          understandingByLanguage: { 'zh-CN': { applicationTest: zh } },
        },
        {
          id: 'b',
          code: 'L2',
          applicationTest: { ...en, referenceAnswer: 'Other lesson' },
        },
        { id: 'c', applicationTest: { ...en, enabled: false } },
        { id: 'hidden', applicationTest: en },
      ],
    },
  };
  const findFirst = jest.fn().mockResolvedValue({ snapshotData });
  const prisma = {
    courseVersion: { findFirst },
    course: {
      findUniqueOrThrow: jest.fn().mockResolvedValue({
        commerceCourse: { id: 'commerce', liveVersionId: 'published' },
      }),
    },
  };
  const reader = new PrismaKnowledgeClient(prisma as never, {} as never);
  const get = (lesson: string, language = 'en-GB') =>
    reader.getPublishedApplication('commerce', 'published', lesson, language);
  expect(await get('a')).toMatchObject(en);
  expect(findFirst).toHaveBeenCalledWith({
    where: {
      courseId: 'commerce',
      id: 'published',
      OR: [
        { wentLiveAt: { not: null } },
        { course: { liveVersionId: 'published' } },
      ],
    },
    select: { snapshotData: true },
  });
  expect(await get('a', 'zh-CN')).toMatchObject(zh);
  expect(await get('b')).toMatchObject({ referenceAnswer: 'Other lesson' });
  expect(await get('b', 'zh-CN')).toMatchObject({ referenceAnswer: 'Other lesson' });
  expect(await get('c')).toBeNull();
  expect(await get('hidden')).toBeNull();
  const result = await new TeachingCardsService(
    prisma as never,
  ).listApplications('ks');
  // Published assessment links stay with authored languages; fallback copies are lookup-only.
  expect(result.items).toHaveLength(3);
  expect(JSON.stringify(result)).not.toMatch(
    /referenceAnswer|assessmentCriteria|中文|判断依据/,
  );

  const questions = [
    {
      id: 'legacy',
      question: 'Same?',
      referenceAnswer: 'First',
      gradingPolicy: 'per-question-v1',
    },
    {
      id: 'b',
      question: 'Same?',
      referenceAnswer: 'Second',
      gradingPolicy: 'per-question-v1',
      assessmentCriteria: 'Private criterion',
    },
  ];
  findFirst.mockResolvedValue({
    snapshotData: {
      ...snapshotData,
      course: {
        ...snapshotData.course,
        lessons: [
          {
            id: 'a',
            code: 'L1',
            applicationTest: { ...en, referenceAnswer: 'First', questions },
          },
        ],
      },
    },
  });
  expect((await get('a'))?.questions).toEqual(questions);
  const links = await new TeachingCardsService(
    prisma as never,
  ).listApplications('ks');
  expect(links.items).toHaveLength(2);
  expect(JSON.stringify(links)).not.toMatch(
    /referenceAnswer|assessmentCriteria|Private criterion|gradingPolicy/,
  );
});

it('reconstructs legacy Study visibility without hiding lessons that only lack a non-default translation', () => {
  const lesson = (id: string, code: string) => ({
    id,
    code,
    sortOrder: 1,
    localizations: [
      {
        language: 'en-GB',
        title: 'Lesson',
        description: 'Summary',
        videoAssetId: 'video',
        videoDurationSeconds: 120,
        textHtml: null,
        textLearningPoints: null,
      },
      {
        language: 'zh-CN',
        title: '第一课',
        description: '说明',
        videoAssetId: null,
        videoDurationSeconds: null,
        textHtml: null,
        textLearningPoints: null,
      },
    ],
    learningPoints: [
      { language: 'en-GB', code: 'V1', title: 'Start', source: 'VIDEO', timeSeconds: 1, anchorHeading: null, sortOrder: 0 },
    ],
    triggers: [],
    exhibits: [],
    readings: [
      { language: 'en-GB', type: 'BOOK', title: 'A book', author: 'An author', whyRecommended: 'Why', sortOrder: 0 },
    ],
    questions: [],
    applicationTest: null,
  });
  const snapshotData: any = {
    formatVersion: 2,
    capturedAt: '2026-12-02T00:00:00Z',
    course: {
      code: 'C1',
      slug: 'c1',
      categoryId: 'cat',
      coverAssetId: 'cover',
      learningMode: 'VIDEO_ONLY',
      defaultContentLanguage: 'en-GB',
      learningLanguages: ['en-GB', 'zh-CN'],
      localizations: ['en-GB', 'zh-CN'].map((language) => ({
        language,
        title: 'Course',
        shortDescription: 'Short',
        overview: 'Overview',
        whatYouLearn: ['a', 'b', 'c', 'd'],
        provides: ['1', '2', '3', '4'],
      })),
      lessons: [lesson('complete', 'L001'), lesson('missing-default', 'L002')],
    },
  };
  snapshotData.course.lessons[1].localizations[0].videoAssetId = null;
  const visible = learnerSnapshot(snapshotData as never);
  expect(visible.course.lessons.map((item) => item.id)).toEqual(['complete']);
  expect(visible.course.lessons[0].id).toBe('complete');
});
