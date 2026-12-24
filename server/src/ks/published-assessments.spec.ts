import { PrismaKnowledgeClient } from './prisma-knowledge.client';
import { publishedAssessmentLinks } from './published-assessments';
import {
  applicationLinks,
  applicationQuestionHash,
} from './contract/application-link';

const single = {
  scenario: 'Same?',
  referenceAnswer: '70%',
  assessmentCriteria: 'Seven',
  enabled: true,
};
const other = {
  ...single,
  referenceAnswer: '30%',
  assessmentCriteria: 'Three',
};
const scope = {
  courseId: 'c',
  lessonId: 'l',
  language: 'en-GB',
  questionHash: applicationQuestionHash('Same?'),
};
function snapshot(variant: object) {
  return {
    visibleStudyLessonIds: ['l'],
    course: {
      localizations: [],
      defaultContentLanguage: 'en-GB',
      learningLanguages: ['en-GB', 'zh-CN'],
      lessons: [
        { id: 'l', code: 'L1', ...variant },
        { id: 'hidden', code: 'L2', ...variant },
      ],
    },
  };
}
function read(data: unknown) {
  const db = {
    courseVersion: {
      findFirst: jest.fn().mockResolvedValue({ snapshotData: data }),
    },
  };
  const client = new PrismaKnowledgeClient(db as never, {} as never);
  return (id?: string) =>
    client.getPublishedApplication('c', 'v1', 'l', 'en-GB', id);
}
it('keeps the current single test with no new ID, with or without default in the request', async () => {
  const data = snapshot({ applicationTest: single });
  const get = read(data);
  expect(await get()).toEqual(single);
  expect(await get('default')).toEqual(single);
  expect(await get('different')).toBeNull();
  const links = publishedAssessmentLinks('c', data);
  expect(links).toEqual([{ ...scope, code: 'L1', title: 'Same?' }]);
  expect(applicationLinks(links)).toEqual([scope]);
});
it('uses an explicit published identity only in its own lesson and language', async () => {
  const data = snapshot({
    applicationTest: single,
    applicationTests: [
      { ...other, assessmentId: 'b', code: 'A-0102' },
      { ...single, assessmentId: 'a', code: 'A-0101' },
      { ...single, assessmentId: 'off', enabled: false },
    ],
    understandingByLanguage: {
      'zh-CN': { applicationTest: { ...single, scenario: '题目' } },
    },
  });
  const get = read(data);
  expect(await get('b')).toMatchObject(other);
  expect(await get('a')).toMatchObject(single);
  for (const id of [undefined, 'default', 'off', 'invalid'])
    expect(await get(id)).toBeNull();
  const links = publishedAssessmentLinks('c', data);
  expect(links).toHaveLength(3);
  expect(applicationLinks(links)).toEqual(
    expect.arrayContaining([
      { ...scope, assessmentId: 'b' },
      { ...scope, assessmentId: 'a' },
    ]),
  );
  expect(JSON.stringify(links)).not.toMatch(
    /70%|30%|Seven|Three|referenceAnswer|assessmentCriteria/,
  );
  expect(applicationLinks([{ ...scope, assessmentId: 'bad id' }])).toEqual([]);
});
it('never reverts to the single-test field when the explicit list is empty or ambiguous', async () => {
  for (const applicationTests of [
    [],
    [single],
    [
      { ...single, assessmentId: 'a' },
      { ...other, assessmentId: 'a' },
    ],
  ]) {
    const data = snapshot({ applicationTest: single, applicationTests });
    expect(await read(data)('a')).toBeNull();
    expect(publishedAssessmentLinks('c', data)).toEqual([]);
  }
});
