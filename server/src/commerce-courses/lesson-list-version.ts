import { ConflictException } from '@nestjs/common';
import { createHash } from 'node:crypto';

/** Hash the persisted scalar fields independently of SQL row and column order. */
export function lessonListVersion(
  scope: string,
  rows: readonly { id: string }[],
): string {
  const ordered = [...rows].sort((a, b) => a.id.localeCompare(b.id));
  const values = ordered.map((row) =>
    Object.entries(row).sort(([a], [b]) => a.localeCompare(b)),
  );
  return createHash('sha256')
    .update(JSON.stringify([scope, values]))
    .digest('hex');
}

export function checkLessonListVersion(expected: string | null, current: string): void {
  // A versioned editor without a list baseline predates this API. Refresh its bundle.
  if (expected === null) {
    throw new ConflictException({
      code: 'LESSON_EDITOR_OUTDATED',
      message: 'Refresh this browser tab to load the updated course editor before saving.',
    });
  }
  if (expected !== current) {
    throw new ConflictException({
      code: 'LESSON_LIST_STALE',
      message: 'This lesson list has changed. Reload and review the latest rows before saving.',
    });
  }
}
