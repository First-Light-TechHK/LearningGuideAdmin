import { courseMutation } from './course-sync';
import { NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { draftRevision } from './draft-revision';
import { draftContentHash, versionContentHash } from './content-hash';

/**
 * 内容写入的唯一入口（一个用户动作 = 一个事务）。
 *
 * runCourseWrite 在一个事务内锁住课程行、校验并推进修订、写入正文和更新草稿状态。
 * 写入失败整个事务回滚，页面上已输入的内容由页面保留、可以重试；同一门课的两次写入排队执行，
 * 持有条件版本的旧请求会检查是否冲突，无条件旧写仍可覆盖正文。
 */

export type CourseTx = Prisma.TransactionClient;

/** Called with the course locked. Preserve the working form and publication history.
 * Restoring eligibility must not re-enable a previous Discovery Banner. */
export async function disablePublishedDiscoveryBanner(tx: CourseTx, courseId: string) {
  await tx.discoveryBanner.updateMany({
    where: { publishedCourseId: courseId, publishedEnabled: true },
    data: { publishedEnabled: false },
  });
}

/** 草稿和线上版本内容一致时的状态：No draft，来源（导入/恢复）也一并清掉。 */
export const CLEARED_DRAFT = {
  hasDraft: false,
  lifecycleStatus: 'LIVE',
  draftSourceType: null,
  draftSourceEnvironment: null,
  draftSourceVersionLabel: null,
} as const;

/** 锁住未归档的课程行直到事务结束；找不到可写课程时返回 404。 */
export async function lockCourse(
  tx: CourseTx,
  courseId: string,
): Promise<void> {
  const rows = await tx.$queryRaw<
    Array<{ id: string }>
  >`SELECT id FROM "CommerceCourse"
      WHERE id = ${courseId} AND "archivedAt" IS NULL FOR UPDATE`;
  if (rows.length === 0) {
    throw new NotFoundException({
      code: 'COURSE_NOT_FOUND',
      message: 'Course not found',
    });
  }
}

/**
 * 内容改过之后决定草稿状态：
 * - 草稿和线上版本内容相同（改了又改回来）→ No draft，并清掉导入/恢复来源；
 * - 否则 hasDraft = true，导入/恢复来源保留，直到 Publish 或 Delete draft。
 * 在写入所在的事务里调用，所以结果马上可见，不靠下次打开页面时再去纠正。
 */
export async function markDraftChanged(
  tx: CourseTx,
  courseId: string,
): Promise<void> {
  const course = await tx.commerceCourse.findUnique({
    where: { id: courseId },
    select: { liveVersionId: true },
  });
  if (!course) {
    throw new NotFoundException({
      code: 'COURSE_NOT_FOUND',
      message: 'Course not found',
    });
  }
  if (course.liveVersionId) {
    const draft = await draftContentHash(tx, courseId);
    const live = await versionContentHash(tx, course.liveVersionId);
    if (live && draft === live) {
      await tx.commerceCourse.update({
        where: { id: courseId },
        data: CLEARED_DRAFT,
      });
      return;
    }
  }
  await tx.commerceCourse.update({
    where: { id: courseId },
    data: { hasDraft: true, lifecycleStatus: 'WORKING' },
  });
}

export type LegacyLessonEdit = {
  lessonId: string;
  language?: string;
  fields: ('title' | 'description' | 'textHtml')[];
};

export type LegacyRevision = (
  tx: CourseTx,
  courseId: string,
  intent?: LegacyLessonEdit | 'check-only',
) => Promise<() => void>;

export async function runCourseWrite<T>(
  prisma: PrismaService,
  courseId: string,
  write: (tx: CourseTx) => Promise<T>,
  legacyRevision: LegacyRevision = draftRevision(null, null),
  edit?: LegacyLessonEdit | { hasChanges: (result: T) => boolean },
  projected = false,
): Promise<T> {
  const { result, onCommit } = await courseMutation(prisma, courseId,
    async (tx) => {
      // Imports may accept no rows. Check the condition and hold the same
      // course lock throughout, but advance only for a non-empty import.
      const conditional = edit !== undefined && 'hasChanges' in edit;
      const checked = await legacyRevision(
        tx,
        courseId,
        conditional ? 'check-only' : edit,
      );
      const result = await write(tx);
      if (conditional && !edit.hasChanges(result))
        return { result, onCommit: checked };
      const onCommit = conditional
        ? await legacyRevision(tx, courseId)
        : checked;
      await markDraftChanged(tx, courseId);
      return { result, onCommit };
    },
    { timeout: 60_000, trialPointsOnly: !projected },
  );
  onCommit();
  return result;
}
