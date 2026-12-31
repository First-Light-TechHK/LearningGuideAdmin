import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { LessonCourseware } from './courseware-package';
import type { SnapshotLesson } from './version-snapshot';

type VersionState = {
  id: string;
  status: string;
  archivedAt: Date | null;
  withdrawnAt: Date | null;
  deletedAt: Date | null;
};

export function lessonCourseware(value?: Prisma.JsonValue): LessonCourseware {
  return (value ?? {}) as unknown as LessonCourseware;
}

export function lockCoursewareVersions(
  tx: Prisma.TransactionClient,
  versionIds: string[],
  exclusive = false,
) {
  const ids = [...new Set(versionIds)];
  if (!ids.length) return Promise.resolve([]);
  // Course edits and payload revocations must see the same ordering at commit.
  return tx.$queryRaw<VersionState[]>`
    SELECT id, status, "archivedAt", "withdrawnAt", "deletedAt"
    FROM "CoursewareVersion" WHERE id IN (${Prisma.join(ids)})
    ORDER BY id ${exclusive ? Prisma.sql`FOR UPDATE` : Prisma.sql`FOR SHARE`}
  `;
}

export function lockSnapshotCourseware(
  tx: Prisma.TransactionClient,
  lessons: SnapshotLesson[],
) {
  return lockCoursewareVersions(
    tx,
    lessons.flatMap((lesson) =>
      (lessonCourseware(lesson.courseware).items ?? []).map(
        (item) => item.versionId,
      ),
    ),
  );
}

export async function requirePublishedCourseware(
  tx: Prisma.TransactionClient,
  lessons: SnapshotLesson[],
) {
  const versions = await lockSnapshotCourseware(tx, lessons);
  const usable = new Set(
    versions
      .filter(
        (version) =>
          version.status === 'PUBLISHED' &&
          !version.withdrawnAt &&
          !version.deletedAt,
      )
      .map((version) => version.id),
  );
  const missing = lessons.flatMap((lesson) =>
    (lessonCourseware(lesson.courseware).items ?? [])
      .filter((item) => !usable.has(item.versionId))
      .map((item) => ({
        lessonId: lesson.id,
        lessonCode: lesson.code,
        versionId: item.versionId,
      })),
  );
  if (missing.length) {
    throw new ConflictException({
      code: 'COURSEWARE_REFERENCE_UNAVAILABLE',
      message:
        'Replace or remove unavailable courseware in the affected lessons before publishing or going online.',
      details: { references: missing },
    });
  }
}
