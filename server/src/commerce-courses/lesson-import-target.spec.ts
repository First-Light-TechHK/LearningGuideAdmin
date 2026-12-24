import {
  ImportTargetError,
  lessonResolver,
  prepareImportRows,
} from './lesson-import-target';
import { readSheetTable } from './sheet-table';

describe('lesson import identity', () => {
  const reordered = [
    { code: 'L010', sortOrder: 1 },
    { code: 'legacy-7', sortOrder: 2 },
    { code: 'L001', sortOrder: 3 },
  ];
  const resolve = lessonResolver('SCI001', reordered);

  it('resolves the current position separately from stable and historical IDs', () => {
    expect(resolve('', '', 'Lesson 1')).toEqual({ code: 'L010' });
    expect(resolve('sci001', 'l001', '')).toEqual({ code: 'L001' });
    expect(resolve('SCI001', 'LEGACY-7', '2')).toEqual({ code: 'legacy-7' });
    expect(resolve('', 'L001', 'Lesson 1')).toHaveProperty('error');
    expect(resolve('', 'L999', 'Lesson 1')).toHaveProperty('error');
    expect(resolve('', '', 'Lesson 10')).toHaveProperty('error');
  });

  it('rejects an ambiguous position or duplicate ID rather than choosing by item order', () => {
    const ambiguous = lessonResolver('S001', [
      ...reordered,
      { code: 'l001', sortOrder: 1 },
    ]);
    expect(ambiguous('', '', 'Lesson 1')).toHaveProperty('error');
    expect(ambiguous('', 'L001', '')).toHaveProperty('error');
  });

  it('accepts a legacy alias with blank ID but refuses duplicate identity columns before row mapping', () => {
    const sheet = (csv: string) =>
      prepareImportRows(readSheetTable(Buffer.from(csv)), 'SCI001', reordered, [
        'Title',
      ]);
    expect(sheet('LessonID,Lesson,Title\n,Lesson 2,Two')).toMatchObject([
      { LessonID: 'legacy-7' },
    ]);
    expect(() =>
      sheet('Course ID,CourseID,Lesson,Title\nSCI001,E001,Lesson 2,Two'),
    ).toThrow(ImportTargetError);
  });
});
