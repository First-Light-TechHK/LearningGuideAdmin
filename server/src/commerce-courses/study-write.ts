import type { ReadingType } from '@prisma/client';
import type { CourseTx } from './course-write';
import { syncTextPointsInTx } from './text-points';
import {
  checkLessonListVersion,
  lessonListVersion,
} from './lesson-list-version';
import type { ReadingInput } from './reading-import';

export async function writeLessonFields(
  tx: CourseTx,
  lessonId: string,
  language: string,
  {
    title,
    description,
    textHtml,
  }: { title?: string; description?: string | null; textHtml?: string | null },
) {
  if (
    title === undefined &&
    description === undefined &&
    textHtml === undefined
  )
    return;
  await tx.lessonLocalization.upsert({
    where: { lessonId_language: { lessonId, language } },
    create: {
      lessonId,
      language,
      title: title ?? '',
      description: description ?? null,
      textHtml: textHtml ?? null,
    },
    update: {
      ...(title !== undefined ? { title } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(textHtml !== undefined ? { textHtml } : {}),
    },
  });

  if (textHtml !== undefined)
    return syncTextPointsInTx(tx, lessonId, language, textHtml);
}

export async function writeStudyReadings(
  tx: CourseTx,
  lessonId: string,
  rows: ReadingInput[],
  expectedVersion?: string | null,
) {
  const existing = await tx.recommendedReading.findMany({
    where: { lessonId },
  });
  if (expectedVersion !== undefined) {
    checkLessonListVersion(
      expectedVersion,
      lessonListVersion(lessonId, existing),
    );
  }
  const existingIds = new Set(existing.map((row) => row.id));
  const taken = new Set<string>();
  const found = rows.map((row) => {
    if (!row.id || !existingIds.has(row.id) || taken.has(row.id)) {
      return null;
    }
    taken.add(row.id);
    return row.id;
  });
  const stale = existing
    .filter((row) => !taken.has(row.id))
    .map((row) => row.id);
  if (stale.length > 0) {
    await tx.recommendedReading.deleteMany({
      where: { id: { in: stale } },
    });
  }

  const readings: Array<{
    id: string;
    type: string;
    title: string;
    author: string;
    whyRecommended: string;
    sortOrder: number;
  }> = [];
  for (const [index, row] of rows.entries()) {
    const data = {
      language: 'en-GB',
      type: row.type as ReadingType,
      title: row.title,
      author: row.author,
      whyRecommended: row.whyRecommended,
      sortOrder: index,
    };
    const id = found[index];
    const saved = id
      ? await tx.recommendedReading.update({ where: { id }, data })
      : await tx.recommendedReading.create({ data: { lessonId, ...data } });
    readings.push({
      id: saved.id,
      type: row.type,
      title: row.title,
      author: row.author,
      whyRecommended: row.whyRecommended,
      sortOrder: index,
    });
  }
  return { count: readings.length, readings };
}
