import { PrismaKnowledgeClient } from '../ks/prisma-knowledge.client';
import { publishedAssessmentLinks } from '../ks/published-assessments';
import { assessmentSource } from './application-reference';

const question = 'What proportion do you expect?';
const majority = {
  enabled: true,
  scenario: question,
  referenceAnswer: '70%',
  assessmentCriteria: 'Select seven\nDivide by ten',
};
const minority = {
  ...majority,
  referenceAnswer: '30%',
  assessmentCriteria: 'Select three\nDivide by ten\nCheck the complement',
};
const course = {
  id: 'knowledge',
  title: 'Shares',
  externalId: 'shares',
  currentReleaseId: null,
  aiTestReleaseId: null,
  aiTutorOnline: true,
};
const ref = { source: 'commerce' as const, key: 'shares' };

function snapshot(first: object) {
  return {
    visibleStudyLessonIds: ['l1', 'l2'],
    course: {
      localizations: [],
      defaultContentLanguage: 'en-GB',
      learningLanguages: ['en-GB'],
      lessons: [
        { id: 'l1', code: 'L1', ...first },
        { id: 'l2', code: 'L2', applicationTest: minority },
      ],
    },
  };
}

it('A04 A06 A10 E04 isolates lessons, rejects stale identities and returns to the original single test', async () => {
  const original = snapshot({ applicationTest: majority });
  const links = publishedAssessmentLinks(ref.key, original);
  const tests = [
    { assessmentId: 'a', ...majority },
    { assessmentId: 'b', ...minority },
  ];
  const versions = new Map([
    ['single', original],
    ['future', snapshot({ applicationTests: tests })],
    ['reordered', snapshot({ applicationTests: [...tests].reverse() })],
    [
      'missing',
      snapshot({ applicationTest: { ...majority, referenceAnswer: '' } }),
    ],
  ]);
  const client = new PrismaKnowledgeClient(
    {
      courseVersion: {
        findFirst: ({ where }: { where: { courseId: string; id: string } }) =>
          Promise.resolve(
            where.courseId === ref.key && versions.has(where.id)
              ? { snapshotData: versions.get(where.id) }
              : null,
          ),
      },
    } as never,
    {} as never,
  );
  const read = (
    courseVersionId: string,
    lessonId: string,
    assessmentId?: string,
    bindingId?: string,
    contentLanguage = 'en-GB',
  ) =>
    assessmentSource(client, course, ref, {
      courseVersionId,
      lessonId,
      assessmentId,
      bindingId,
      contentLanguage,
      externalCourseId: ref.key,
      question,
      answer: '50%',
      locale: 'en-GB',
      userId: 'learner',
      evaluationId: 'evaluation',
    });

  const first = await read('single', 'l1');
  const second = await read('single', 'l2');
  expect(first.binding).toMatchObject({
    contentMarkdown: majority.referenceAnswer,
    assessmentCriteria: majority.assessmentCriteria,
  });
  expect(second.binding).toMatchObject({
    contentMarkdown: minority.referenceAnswer,
    assessmentCriteria: minority.assessmentCriteria,
  });
  const pinned = first.binding.bindingId;
  expect(pinned).toBeTruthy();
  await expect(read('single', 'l2', undefined, pinned)).rejects.toThrow(
    'ASSESSMENT_SOURCE_CHANGED',
  );
  for (const version of ['future', 'reordered']) {
    for (const test of tests) {
      const result = await read(version, 'l1', test.assessmentId);
      expect(result.binding).toMatchObject({
        contentMarkdown: test.referenceAnswer,
        assessmentCriteria: test.assessmentCriteria,
      });
    }
    for (const id of [undefined, 'default', 'forged']) {
      await expect(read(version, 'l1', id)).rejects.toThrow(
        'ASSESSMENT_SOURCE_CHANGED',
      );
    }
  }
  for (const version of ['unknown', 'missing']) {
    await expect(read(version, 'l1')).rejects.toThrow(
      'ASSESSMENT_SOURCE_CHANGED',
    );
  }
  await expect(
    read('single', 'l1', undefined, pinned, 'zh-CN'),
  ).rejects.toThrow('ASSESSMENT_SOURCE_CHANGED');
  expect(await read('single', 'l1', undefined, pinned)).toEqual(first);
  expect(publishedAssessmentLinks(ref.key, original)).toEqual(links);
});
