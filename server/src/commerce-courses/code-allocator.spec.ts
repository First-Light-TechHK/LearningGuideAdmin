import {
  allocateCourseCode,
  nextTemporaryCode,
  peekCourseCode,
  formatApplicationCode,
  formatCourseCode,
  formatExhibitCode,
  formatKnowledgeCode,
  formatLearningPointCode,
  formatLessonCode,
  lessonNumber,
} from './code-allocator';

describe('Course IDs reserved by manual edits and older packages', () => {
  it('skips retained C numbers for both preview and actual allocation', async () => {
    let next = 17;
    const db = {
      courseCodeReservation: {
        findUnique: ({ where }: { where: { code: string } }) =>
          Promise.resolve(where.code === 'C017' ? { code: 'C017' } : null),
      },
      $queryRaw: ([sql]: TemplateStringsArray) =>
        Promise.resolve(sql.includes('SELECT') ? [{ next }] : [{ n: next++ }]),
    };
    await expect(peekCourseCode(db as never)).resolves.toBe('C018');
    await expect(allocateCourseCode(db as never)).resolves.toBe('C018');
    expect(next).toBe(19);
  });

  it('increments temporary IDs exactly and finds a free gap at the length limit', () => {
    expect(nextTemporaryCode([])).toBe('TEMP001');
    expect(nextTemporaryCode(['TEMP002', 'TEMP009', 'TEMPERATURE'])).toBe(
      'TEMP010',
    );
    expect(nextTemporaryCode(['TEMP9007199254740992'])).toBe(
      'TEMP9007199254740993',
    );
    expect(
      nextTemporaryCode(['TEMP001', 'TEMP003', 'TEMP' + '9'.repeat(60)]),
    ).toBe('TEMP002');
  });
});

describe('code formats', () => {
  it('pads Course, Lesson and Exhibit IDs to three digits and grows past 999', () => {
    expect(formatCourseCode(1)).toBe('C001');
    expect(formatCourseCode(42)).toBe('C042');
    expect(formatCourseCode(1000)).toBe('C1000');
    expect(formatLessonCode(4)).toBe('L004');
    expect(formatExhibitCode(12)).toBe('E012');
  });

  it('builds question IDs from the lesson number and a sequence, both at least two digits', () => {
    expect(formatKnowledgeCode(2, 1)).toBe('K-0201');
    expect(formatKnowledgeCode(12, 7)).toBe('K-1207');
    expect(formatKnowledgeCode(2, 101)).toBe('K-02101');
    expect(formatApplicationCode(2, 1)).toBe('A-0201');
  });

  it('numbers learning points V1 and T1 without padding', () => {
    expect(formatLearningPointCode('VIDEO', 1)).toBe('V1');
    expect(formatLearningPointCode('TEXT', 12)).toBe('T12');
  });
});

describe('lessonNumber', () => {
  it('reads the trailing digits of a lesson code', () => {
    expect(lessonNumber('L003')).toBe(3);
    expect(lessonNumber('L3')).toBe(3);
    expect(lessonNumber('Lesson-12')).toBe(12);
  });

  it('uses the fallback when the code has no trailing number', () => {
    expect(lessonNumber('INTRO', 5)).toBe(5);
    expect(lessonNumber('INTRO')).toBe(0);
  });
});
