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
  const text = textHtml === undefined
    ? undefined
    : await syncTextPointsInTx(tx, lessonId, language, textHtml);
  await tx.lessonLocalization.upsert({
    where: { lessonId_language: { lessonId, language } },
    create: {
      lessonId,
      language,
      title: title ?? '',
      description: description ?? null,
      textHtml: null,
      ...text,
    },
    update: {
      ...(title !== undefined ? { title } : {}),
      ...(description !== undefined ? { description } : {}),
      ...text,
    },
  });

  return text?.textHtml;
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
  const existingById = new Map(existing.map((row) => [row.id, row]));
  const taken = new Set<string>();
  const found = rows.map((row) => {
    const prior = row.id ? existingById.get(row.id) : undefined;
    if (!prior || taken.has(prior.id)) return undefined;
    taken.add(prior.id);
    return prior;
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
    const prior = found[index];
    let saved: { id: string };
    if (!prior) {
      saved = await tx.recommendedReading.create({
        data: { lessonId, ...data },
        select: { id: true },
      });
    } else if (
      prior.language !== data.language ||
      prior.type !== data.type ||
      prior.title !== data.title ||
      prior.author !== data.author ||
      prior.whyRecommended !== data.whyRecommended ||
      prior.sortOrder !== data.sortOrder
    ) {
      saved = await tx.recommendedReading.update({
        where: { id: prior.id },
        data,
        select: { id: true },
      });
    } else {
      saved = prior;
    }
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
