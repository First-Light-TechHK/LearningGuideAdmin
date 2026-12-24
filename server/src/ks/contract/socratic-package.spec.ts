import { compileSocraticPackage } from './socratic-package';
import {
  mapTeachingReferenceLinks,
  wikiTeachingReferenceIds,
} from './teaching-references';

const entry = (
  id: string,
  type: string,
  approvedPayload: Record<string, unknown>,
) => ({
  id,
  approved: { type, approvedPayload },
  approvedRevision: 1,
  reviewerId: 'editor',
});
const definition = entry('trajectory', 'concept', {
  definitionName: 'Trajectory',
  answerMd: 'A curve.',
});
const question = entry('low-question', 'professor_qa', {
  question: 'What changes?',
  answerMd: '**The state.**',
});
const misunderstanding = (parentId?: string) =>
  entry('speed', 'misunderstanding', {
    misunderstandingName: 'Speed',
    misunderstandingDescription: 'Shape determines speed.',
    answerMd: 'Shape **alone** is insufficient.',
    definitionIds: [definition.id],
    followUps: [{ cardId: question.id, depth: 'low' }],
    parentId,
  });

it.each([undefined, 'a'])(
  'preserves safe optional assessment identity %s on release',
  (assessmentId) => {
    const link = {
      courseId: 'c',
      lessonId: 'l',
      language: 'en-GB',
      questionHash: 'a'.repeat(64),
      ...(assessmentId && { assessmentId }),
    };
    const linked = entry('card', 'misunderstanding', {
      misunderstandingName: 'Test',
      answerMd: 'Correction',
      applicationLinks: [{ ...link, answer: 'private' }, {}],
    });
    expect(
      compileSocraticPackage([linked])?.misunderstandings[0].applicationLinks,
    ).toEqual([link]);
  },
);

it('compiles approved exact text and accepts incomplete depth coverage', () => {
  expect(
    compileSocraticPackage([definition, question, misunderstanding()]),
  ).toMatchObject({
    version: 1,
    coverageWarnings: [
      { cardId: 'speed', missingDepths: ['medium', 'high'], lowCount: 1 },
    ],
    misunderstandings: [
      {
        answerMd: 'Shape **alone** is insufficient.',
        questions: [
          {
            depth: 'low',
            question: 'What changes?',
            answerMd: '**The state.**',
          },
        ],
      },
    ],
  });
  expect(compileSocraticPackage([definition, question])).toBeUndefined();
});

it('publishes a correction without examples, definitions or questions', () => {
  const pack = compileSocraticPackage([
    entry('minimum', 'misunderstanding', {
      misunderstandingName: 'Sign',
      answerMd: 'Loss has a negative sign.',
    }),
  ]);
  expect(pack?.misunderstandings[0]).toMatchObject({
    description: '',
    definitions: [],
    questions: [],
  });
});

it('rejects missing published targets and parent cycles', () => {
  expect(() =>
    compileSocraticPackage([
      definition,
      { ...question, approvedRevision: null },
      misunderstanding(),
    ]),
  ).toThrow('invalid question');
  expect(() =>
    compileSocraticPackage([definition, question, misunderstanding('speed')]),
  ).toThrow('invalid parent');
});

it('keeps code spans and line endings intact when rendering a real reference', () => {
  const markdown =
    'See [figure](refobj:real).\r\n`[example](refobj:code)`\r\n```\r\n[fenced](refobj:code)\r\n```';
  expect(wikiTeachingReferenceIds(markdown)).toEqual(['real']);
  expect(mapTeachingReferenceLinks(markdown, (_link, id) => `<${id}>`)).toBe(
    markdown.replace('[figure](refobj:real)', '<real>'),
  );
});
