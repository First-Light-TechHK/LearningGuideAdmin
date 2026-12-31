import {
  applicationQuestions,
  perQuestionRows,
  validApplicationQuestionId,
  validMarkingCriteria,
} from './application-questions';
import { importedUnderstanding } from './package-importer';
import { selectApplication } from './published-applications';
import JSZip from 'jszip';
import { buildCoursePackageFromSnapshot } from './exporter';
import type { PackageManifest } from './contracts/manifest';

it('requires a unique test identity when two assessments share a question ID', () => {
  const tests = ['test1', 'test2'].map((assessmentId) => ({
    assessmentId,
    questionId: 'a',
  }));
  expect(selectApplication(tests)).toBeNull();
  expect(selectApplication(tests, 'test2')).toBe(tests[1]);
  expect(selectApplication(tests, 'unknown')).toBeNull();
  expect(selectApplication([tests[0]])).toBe(tests[0]);
  expect(selectApplication([tests[0], tests[0]], 'test1')).toBeNull();
});

it('preserves disabled questions through package import and respects explicit empty lists', () => {
  const questions = [
    { id: 'one', question: 'Same', referenceAnswer: 'First' },
    {
      id: 'two',
      question: 'Same',
      referenceAnswer: 'Second',
      assessmentCriteria: 'Explain why',
    },
  ];
  const test = { enabled: false, scenario: 'Same', referenceAnswer: 'First', questions };
  expect(importedUnderstanding({ applicationTest: test }).applicationTest).toMatchObject(test);
  expect(applicationQuestions(test)).toEqual(questions);
  expect(applicationQuestions({ ...test, questions: [] })).toEqual([]);
  expect(applicationQuestions({ scenario: 'Old', referenceAnswer: 'Answer' })).toEqual([
    { id: 'legacy', question: 'Old', referenceAnswer: 'Answer' },
  ]);
});

it('preserves effective standards and IDs in a published ZIP and on reimport', async () => {
  const test = {
    enabled: true,
    scenario: 'Same',
    referenceAnswer: '30%',
    assessmentCriteria: 'Shared',
    questions: [
      {
        id: 'b',
        question: 'Same',
        referenceAnswer: '30%',
        assessmentCriteria: 'Count\nDivide',
      },
      { id: 'a', question: 'Same', referenceAnswer: '70%' },
    ],
  };
  const course = {
    code: 'C1',
    slug: 'c1',
    defaultContentLanguage: 'en-GB',
    learningLanguages: ['en-GB'],
    localizations: [],
    plans: [],
    trialRows: [],
    trialEnabled: false,
    lessons: [
      {
        id: 'l',
        code: 'L1',
        sortOrder: 1,
        localizations: [],
        readings: [],
        questions: [],
        learningPoints: [],
        triggers: [],
        exhibits: [],
        applicationTest: test,
      },
    ],
  };
  const db = {
    commerceCourse: { findUnique: () => Promise.resolve(course) },
    courseVersion: {
      findUnique: () =>
        Promise.resolve({
          courseId: 'c',
          versionLabel: '1.0',
          snapshotData: { course },
        }),
    },
    courseMediaAsset: { findMany: () => Promise.resolve([]) },
  };
  const pkg = await buildCoursePackageFromSnapshot(
    db as never,
    {} as never,
    'c',
    { environment: 'SANDBOX', versionId: 'v' },
  );
  const zip = await JSZip.loadAsync(pkg.bytes);
  const manifest = JSON.parse(
    await zip.file('manifest.json')!.async('string'),
  ) as PackageManifest;
  const packaged = manifest.course.lessons[0];
  expect(packaged.applicationTest).not.toHaveProperty('assessmentCriteria');
  const expected = {
    ...test,
    assessmentCriteria: null,
    questions: [
      { ...test.questions[0], gradingPolicy: 'per-question-v1' },
      {
        ...test.questions[1],
        gradingPolicy: 'per-question-v1',
        assessmentCriteria: 'Shared',
      },
    ],
  };
  expect(importedUnderstanding(packaged).applicationTest).toEqual(expected);
  expect(
    importedUnderstanding({ applicationTest: test }).applicationTest,
  ).toEqual(expected);
  expect(test.questions[1]).not.toHaveProperty('assessmentCriteria');
});

it('converts old single questions once without rewriting the stored reference or ID', () => {
  const old = {
    scenario: 'Q',
    referenceAnswer: 'A',
    assessmentCriteria: ' A\r\n\n B ',
  };
  const rows = perQuestionRows(old);
  expect(rows).toEqual([
    {
      id: 'legacy',
      question: 'Q',
      referenceAnswer: 'A',
      gradingPolicy: 'per-question-v1',
      assessmentCriteria: old.assessmentCriteria,
    },
  ]);
  expect(applicationQuestions({ questions: rows })).toEqual(rows);
  expect(
    perQuestionRows({ ...old, assessmentCriteria: '  ' })[0],
  ).not.toHaveProperty('assessmentCriteria');
  expect(() => perQuestionRows({ ...old, questions: rows })).toThrow();
  expect(() => perQuestionRows({ questions: [...rows, ...rows] })).toThrow();
  for (const assessmentCriteria of [null, '', ' - ', {}, 123]) {
    expect(() =>
      applicationQuestions({ questions: [{ ...rows[0], assessmentCriteria }] }),
    ).toThrow();
  }
});

it('counts nonempty marking criteria and rejects empty list markers', () => {
  expect(validMarkingCriteria('item\r\n\r\n'.repeat(100))).toBe(true);
  expect(validMarkingCriteria('item\n'.repeat(101))).toBe(false);
  for (const value of [
    '\n ',
    '1.',
    'Explain\n*',
    '2)',
    '•',
    '（1）',
    '1）',
    '—',
    '...',
  ]) {
    expect(validMarkingCriteria(value)).toBe(false);
  }
});

it('accepts stable question tokens that can travel unmodified in a request header', () => {
  for (const invalid of ['题目一', 'a\rb', 'a\nb', '', ' q1', 'q1 ', 'A'.repeat(101)]) {
    expect(validApplicationQuestionId(invalid)).toBe(false);
  }
  for (const valid of ['legacy', 'A-100', 'custom_1', '8d35b516-91a4-4b05-ba04-1ed79516d1a2']) {
    expect(validApplicationQuestionId(valid)).toBe(true);
  }
});
