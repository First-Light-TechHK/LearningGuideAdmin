import { applicationQuestions, validApplicationQuestionId } from './application-questions';
import { importedUnderstanding } from './package-importer';

it('preserves disabled questions through package import and respects explicit empty lists', () => {
  const questions = [
    { id: 'one', question: 'Same', referenceAnswer: 'First' },
    { id: 'two', question: 'Same', referenceAnswer: 'Second' },
  ];
  const test = { enabled: false, scenario: 'Same', referenceAnswer: 'First', questions };
  expect(importedUnderstanding({ applicationTest: test }).applicationTest).toMatchObject(test);
  expect(applicationQuestions({ ...test, questions: [] })).toEqual([]);
  expect(applicationQuestions({ scenario: 'Old', referenceAnswer: 'Answer' })).toEqual([
    { id: 'legacy', question: 'Old', referenceAnswer: 'Answer' },
  ]);
});

it('accepts stable question tokens that can travel unmodified in a request header', () => {
  for (const invalid of ['题目一', 'a\rb', 'a\nb', '', ' q1', 'q1 ', 'A'.repeat(101)]) {
    expect(validApplicationQuestionId(invalid)).toBe(false);
  }
  for (const valid of ['legacy', 'A-100', 'custom_1', '8d35b516-91a4-4b05-ba04-1ed79516d1a2']) {
    expect(validApplicationQuestionId(valid)).toBe(true);
  }
});
