import { normalizeHeader, sheetCell, type SheetTable } from './sheet-table';

type LessonRef = { code: string; sortOrder: number };
type TargetResult = { code: string } | { error: string };
type RowError = { row: number; message: string };

/** A code is stable. "Lesson 1" refers only to the current, unique position.
 * Never derive one from the other, or switch to another course from a cell. */
export function lessonResolver(
  courseCode: string,
  lessons: readonly LessonRef[],
) {
  const byCode = new Map<string, LessonRef | null>();
  const byOrder = new Map<number, LessonRef | null>();
  for (const lesson of lessons) {
    const key = lesson.code.trim().toUpperCase();
    byCode.set(key, byCode.has(key) ? null : lesson);
    byOrder.set(
      lesson.sortOrder,
      byOrder.has(lesson.sortOrder) ? null : lesson,
    );
  }

  return (courseId: string, lessonId: string, label: string): TargetResult => {
    if (
      courseId &&
      courseId.toUpperCase() !== courseCode.trim().toUpperCase()
    ) {
      return {
        error: 'Course ID ' + courseId + ' does not match ' + courseCode,
      };
    }
    const explicit = byCode.get(lessonId.toUpperCase());
    if (lessonId && !explicit) {
      return {
        error:
          'Lesson ID ' +
          lessonId +
          (explicit === null ? ' is ambiguous' : " doesn't exist"),
      };
    }
    if (label) {
      const match = /^(?:Lesson\s*)?(\d+)$/i.exec(label);
      const position = match ? Number(match[1]) : 0;
      const numbered = position > 0 ? byOrder.get(position) : undefined;
      if (!numbered || (explicit && explicit !== numbered)) {
        return {
          error:
            'Cannot uniquely match ' +
            label +
            (lessonId ? ' with Lesson ID ' + lessonId : ''),
        };
      }
      return { code: numbered.code };
    }
    if (!explicit) return { error: 'Lesson ID or Lesson is required' };
    return { code: explicit.code };
  };
}

export function duplicateTargetColumn(headers: readonly string[]) {
  const names = headers.map(normalizeHeader);
  return ['Course ID', 'Lesson ID', 'Lesson'].find((column) => {
    const key = normalizeHeader(column);
    return names.indexOf(key) !== names.lastIndexOf(key);
  });
}

// SheetJS omits empty rows from object arrays but keeps their physical index.
export function importRowNumber(row: Record<string, unknown>, index: number) {
  return typeof row.__rowNum__ === 'number' ? row.__rowNum__ + 1 : index + 2;
}

/** Escaping the write transaction avoids marking a rejected upload as a new draft. */
export class ImportTargetError extends Error {
  constructor(
    readonly rowsRead: number,
    readonly errors: RowError[],
  ) {
    super(errors[0].message);
  }
}

export function prepareImportRows(
  table: SheetTable,
  courseCode: string,
  lessons: readonly LessonRef[],
  contentFields: readonly string[],
) {
  const duplicate = duplicateTargetColumn(table.headers);
  if (duplicate) {
    throw new ImportTargetError(0, [
      { row: 1, message: 'Duplicate column: ' + duplicate },
    ]);
  }
  const resolve = lessonResolver(courseCode, lessons);
  const errors: RowError[] = [];
  const prepared: SheetTable['rows'] = [];
  for (const [index, row] of table.rows.entries()) {
    if (!contentFields.some((field) => sheetCell(row, field))) continue;
    const rowNo = importRowNumber(row, index);
    const target = resolve(
      sheetCell(row, 'Course ID'),
      sheetCell(row, 'Lesson ID'),
      sheetCell(row, 'Lesson'),
    );
    if ('error' in target) errors.push({ row: rowNo, message: target.error });
    else {
      const idColumn =
        Object.keys(row).find((key) => normalizeHeader(key) === 'lessonid') ??
        'Lesson ID';
      prepared.push({ ...row, [idColumn]: target.code, __rowNum__: rowNo - 1 });
    }
  }
  if (errors.length)
    throw new ImportTargetError(prepared.length + errors.length, errors);
  return prepared;
}
