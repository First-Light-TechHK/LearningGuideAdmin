import { PrismaKnowledgeClient } from '../ks/prisma-knowledge.client';
import { TeachingCardsService } from '../releases/teaching-cards.service';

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
  expect(await get('b', 'zh-CN')).toBeNull();
  expect(await get('c')).toBeNull();
  expect(await get('hidden')).toBeNull();
  const result = await new TeachingCardsService(
    prisma as never,
  ).listApplications('ks');
  expect(result.items).toHaveLength(3);
  expect(JSON.stringify(result)).not.toMatch(
    /referenceAnswer|assessmentCriteria|中文|判断依据/,
  );
});
