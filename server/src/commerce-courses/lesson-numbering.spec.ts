import { BadRequestException } from '@nestjs/common';

import {
  allocateCourseCodeForPrefix,
  formatCourseCodeForPrefix,
  peekCourseCodeForPrefix,
} from './code-allocator';
import {
  courseCodePrefixForCategory,
  customLessonNumberingEnabled,
  effectiveLessonNumber,
  formatLessonId,
  parseLessonNumber,
} from './lesson-numbering';

describe('Sandbox custom lesson numbering helpers', () => {
  const previousAppEnv = process.env.APP_ENV;

  afterEach(() => {
    if (previousAppEnv === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = previousAppEnv;
  });

  it('only enables custom numbering in SANDBOX (case-insensitive)', () => {
    for (const value of ['SANDBOX', 'sandbox']) {
      process.env.APP_ENV = value;
      expect(customLessonNumberingEnabled()).toBe(true);
    }
    for (const value of [undefined, '', 'DEV', 'SIT', 'UAT', 'PPE', 'PROD']) {
      if (value === undefined) delete process.env.APP_ENV;
      else process.env.APP_ENV = value;
      expect(customLessonNumberingEnabled()).toBe(false);
    }
  });

  it('maps the three numbered categories to their prefix and leaves others alone', () => {
    expect(courseCodePrefixForCategory('Science')).toBe('S');
    expect(courseCodePrefixForCategory('  science  ')).toBe('S');
    expect(courseCodePrefixForCategory('Chinese Humanities')).toBe('E');
    expect(courseCodePrefixForCategory('CHINESE HUMANITIES')).toBe('E');
    expect(courseCodePrefixForCategory('European Humanities')).toBe('W');
    expect(courseCodePrefixForCategory('european humanities')).toBe('W');
    expect(courseCodePrefixForCategory('Society')).toBeNull();
    expect(courseCodePrefixForCategory('Other')).toBeNull();
    expect(courseCodePrefixForCategory(null)).toBeNull();
    expect(courseCodePrefixForCategory(undefined)).toBeNull();
  });

  it('formats category prefixes and Lesson IDs with padding', () => {
    expect(formatCourseCodeForPrefix('S', 1)).toBe('S001');
    expect(formatCourseCodeForPrefix('E', 12)).toBe('E012');
    expect(formatCourseCodeForPrefix('W', 1000)).toBe('W1000');
    expect(formatLessonId('S001', 1)).toBe('S001-L01');
    expect(formatLessonId('S001', 3)).toBe('S001-L03');
    expect(formatLessonId('S001', 100)).toBe('S001-L100');
  });

  it('derives the effective Lesson Number from the code, falling back to sortOrder', () => {
    expect(effectiveLessonNumber({ code: 'S001-L03', sortOrder: 3 })).toBe(3);
    expect(effectiveLessonNumber({ code: 'L003', sortOrder: 7 })).toBe(3);
    expect(effectiveLessonNumber({ code: 'INTRO', sortOrder: 5 })).toBe(5);
    expect(
      effectiveLessonNumber({
        code: '~retired-00000000-0000-4000-8000-000000000007-L01',
        sortOrder: 9,
      }),
    ).toBe(1);
    expect(
      effectiveLessonNumber({
        code: '~tmp-00000000-0000-4000-8000-000000000007',
        sortOrder: 4,
      }),
    ).toBe(4);
  });

  it('accepts whole numbers and digit strings from 1 to 9999', () => {
    for (const [input, expected] of [
      [1, 1],
      ['1', 1],
      [' 03 ', 3],
      [9999, 9999],
      ['9999', 9999],
    ] as const) {
      expect(parseLessonNumber(input)).toBe(expected);
    }
  });

  it.each([
    0,
    -1,
    1.5,
    10000,
    '0',
    '10000',
    '1.5',
    '1e2',
    'abc',
    '',
    '   ',
    null,
    undefined,
    {},
    true,
    NaN,
    Infinity,
  ])('rejects invalid Lesson Number %p with LESSON_NUMBER_INVALID', (input) => {
    let error: unknown;
    try {
      parseLessonNumber(input);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getResponse()).toMatchObject({
      code: 'LESSON_NUMBER_INVALID',
      details: { field: 'lessonNumber' },
    });
  });
});

describe('prefixed Course ID allocation', () => {
  it('peeks the next free code for a prefix without reserving it', async () => {
    let next = 1;
    const db = {
      courseCodeReservation: {
        findUnique: ({ where }: { where: { code: string } }) =>
          Promise.resolve(where.code === 'S001' ? { code: 'S001' } : null),
      },
      $queryRaw: ([sql]: TemplateStringsArray, ...values: unknown[]) => {
        expect(values).toContain('course:S');
        return Promise.resolve(sql.includes('SELECT') ? [{ next }] : [{ n: next++ }]);
      },
    };
    await expect(peekCourseCodeForPrefix(db as never, 'S')).resolves.toBe('S002');
    expect(next).toBe(1);
  });

  it('allocates a prefixed Course ID, skipping reservations and advancing its own counter', async () => {
    let next = 1;
    const keys: string[] = [];
    const db = {
      courseCodeReservation: {
        findUnique: ({ where }: { where: { code: string } }) =>
          Promise.resolve(where.code === 'E001' ? { code: 'E001' } : null),
      },
      $queryRaw: ([sql]: TemplateStringsArray, ...values: unknown[]) => {
        if (values.length) keys.push(String(values[0]));
        return Promise.resolve(sql.includes('SELECT') ? [{ next }] : [{ n: next++ }]);
      },
    };
    await expect(allocateCourseCodeForPrefix(db as never, 'E')).resolves.toBe('E002');
    expect(keys).toEqual(['course:E', 'course:E']);
  });
});
