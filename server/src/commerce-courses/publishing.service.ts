import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { courseMutation, courseSyncSource } from './course-sync';
import { courseLaunchEventKey, emitNotificationEvent, type NotificationEventInput } from '../backoffice/modules/notification/events';
import {
  COMMERCE_CONFIG,
  type CommerceCourseConfig,
  type VersionNumberingMode,
} from './commerce.config';
import {
  computeCompleteness,
  canExport,
  type CourseCompleteness,
} from './completeness';
import {
  applyVersionSnapshotInTx,
  captureVersionSnapshot,
  retainPublishedContentIds,
  isVersionSnapshot,
  snapshotCategoryId,
  completenessTrial,
  loadBrokenAssetIds,
  snapshotToCompletenessInput,
  type VersionSnapshot,
} from './version-snapshot';
import { TrialService } from './trial.service';
import { snapshotContentHash, versionWithContentHash } from './content-hash';
import { employeeNames, operatorName } from './employee-names';
import { oneOf } from './input';
import { requirePublishedCourseware } from './courseware-lifecycle';
import { checkPublishedIdentity } from './published-title';
import {
  disablePublishedDiscoveryBanner,
  lockCourse,
  type LegacyRevision,
} from './course-write';
import { draftRevision } from './draft-revision';

export interface VersionLabelResult {
  label: string;
  series: number;
  minor: number;
}

/** 课程首次发布事件需要的展示字段（eventKey 之外）。纯函数，便于单测回退规则。 */
export type CourseLaunchSource = {
  code: string;
  slug: string;
  defaultContentLanguage: string | null;
  localizations: Array<{ language: string; title: string | null }>;
  category: { name: string; localized: unknown } | null;
};

export function courseLaunchEventParams(course: CourseLaunchSource): {
  courseTitle: string;
  categoryName: string;
  courseLink: string;
} {
  const preferred =
    course.localizations.find(
      (item) => item.language === course.defaultContentLanguage,
    ) ?? course.localizations[0];
  const courseTitle = preferred?.title?.trim() || course.code;
  const localized =
    course.category?.localized &&
    typeof course.category.localized === 'object' &&
    !Array.isArray(course.category.localized)
      ? (course.category.localized as Record<string, unknown>)
      : {};
  const lang = course.defaultContentLanguage || 'en-GB';
  const entry = localized[lang] ?? localized['en-GB'];
  const rawName =
    entry && typeof entry === 'object' && !Array.isArray(entry)
      ? (entry as Record<string, unknown>).name
      : undefined;
  const categoryName = typeof rawName === 'string' ? rawName.trim() : '';
  return {
    courseTitle,
    categoryName: categoryName || course.category?.name || '',
    courseLink: `/${lang === 'zh-CN' ? 'zh-CN' : 'en-GB'}/portal/courses/${encodeURIComponent(course.slug)}`,
  };
}

/** Refuse publishing when the validated draft changed while waiting for the row lock. */
export function assertPublishRevision(expected: number, current: number): void {
  if (expected !== current) throw new ConflictException({ code: 'COURSE_CHANGED', message: 'The course changed during publication. Reload and retry.' });
}

/** 纯函数：下一次发布的版本编号（PRD §15.3）。 */
export function nextVersionLabel(
  mode: VersionNumberingMode,
  last: {
    versionSeries: number;
    versionMinor: number;
    exportedAt?: Date | string | null;
  } | null,
): VersionLabelResult {
  if (mode === 'production') {
    const minor = (last?.versionMinor ?? 0) + 1;
    return { label: `Version ${minor}`, series: 0, minor };
  }
  if (!last) return { label: '1.1', series: 1, minor: 1 };
  if (last.exportedAt) {
    const series = last.versionSeries + 1;
    return { label: `${series}.1`, series, minor: 1 };
  }
  const minor = last.versionMinor + 1;
  return {
    label: `${last.versionSeries}.${minor}`,
    series: last.versionSeries,
    minor,
  };
}

export const HISTORY_ACTIONS = {
  PUBLISH: 'PUBLISH',
  DELETE_DRAFT: 'DELETE_DRAFT',
  DELETE_COURSE: 'DELETE_COURSE',
  RESTORE: 'RESTORE',
  EXPORT_PACKAGE: 'EXPORT_PACKAGE',
  IMPORT_PACKAGE: 'IMPORT_PACKAGE',
  CHANGE_STATUS: 'CHANGE_STATUS',
  ARCHIVE: 'ARCHIVE',
  UNARCHIVE: 'UNARCHIVE',
  OPERATIONS_PUBLISH: 'OPERATIONS_PUBLISH',
  CREATE_COURSE: 'CREATE_COURSE',
  CHANGE_COURSE_CODE: 'CHANGE_COURSE_CODE',
  ADD_LEARNING_LANGUAGE: 'ADD_LEARNING_LANGUAGE',
} as const;

/** Change status 只接受三种线上状态，且必须说明原因（PRD §21）。 */
export const LIVE_STATUSES = ['ONLINE', 'HIDDEN', 'OFFLINE'] as const;
export type LiveStatusValue = (typeof LIVE_STATUSES)[number];

export interface ChangeStatusInput {
  status: LiveStatusValue;
  reason: string;
}

/**
 * Change status 请求体的正式契约：status 必填且必须是三种状态之一，reason 必须是非空文字。
 *
 * 以前直接把 body 交给 Prisma：缺 status 时 `data.liveStatus = undefined` 被忽略，
 * 请求返回 200 却什么都不改（QA 黑盒复现）。现在形状错误显式拒绝：
 * status 缺失/非法 → 400 VALIDATION_ERROR（details.field=status）；
 * reason 缺失/空白 → 409 REASON_REQUIRED（保持原有业务码）。
 */
export function parseChangeStatusBody(body: unknown): ChangeStatusInput {
  const input =
    typeof body === 'object' && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
  const status = oneOf(input.status, LIVE_STATUSES, 'status');
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (!reason) {
    throw new ConflictException({
      code: 'REASON_REQUIRED',
      message: 'A reason is required to change status.',
    });
  }
  return { status, reason };
}

/** Restore records the source version number under the same course lock as
 * publication. Labels are display values and may repeat across releases. */
async function restoreSourceForMissingLessons(
  tx: Prisma.TransactionClient,
  courseId: string,
  label: string | null,
  next: VersionSnapshot,
  live: VersionSnapshot,
): Promise<VersionSnapshot | undefined> {
  if (label === null) return;
  const currentIds = new Set(live.course.lessons.map((lesson) => lesson?.id));
  if (next.course.lessons.every((lesson) => currentIds.has(lesson.id))) return;
  const restore = await tx.courseAuthoringActivity.findFirst({
    where: { courseId, action: HISTORY_ACTIONS.RESTORE },
    orderBy: { id: 'desc' },
    select: { versionNo: true },
  });
  if (!restore?.versionNo) return;
  const source = await tx.courseVersion.findUnique({
    where: { courseId_versionNo: { courseId, versionNo: restore.versionNo } },
    select: { versionLabel: true, snapshotData: true },
  });
  if (
    source?.versionLabel === label &&
    isVersionSnapshot(source.snapshotData)
  ) {
    return source.snapshotData;
  }
}

@Injectable()
export class PublishingService {
  private readonly logger = new Logger(PublishingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly trial: TrialService,
    @Inject(COMMERCE_CONFIG) private readonly config: CommerceCourseConfig,
  ) {}

  /**
   * 读取工作区（草稿）并计算完成度：先拍一份快照（只读），再走和线上版本相同的规则，
   * 所以课程详情、Publish 门禁和导出检查对同一份内容给出同样的 issues。
   */
  async completenessForDraft(
    courseId: string,
    db: PrismaService | Prisma.TransactionClient = this.prisma,
    currentSnapshot?: VersionSnapshot,
  ): Promise<CourseCompleteness> {
    const snapshot = currentSnapshot ?? (await captureVersionSnapshot(db, courseId));
    const [trial, brokenAssetIds] = await Promise.all([
      this.trial.get(courseId, db),
      loadBrokenAssetIds(db, courseId),
    ]);
    return computeCompleteness(
      snapshotToCompletenessInput(snapshot, completenessTrial(trial), {
        brokenAssetIds,
      }),
    );
  }

  /** 发布草稿：生成不可变版本，立即成为本环境线上版本。 */
  async publish(
    courseId: string,
    actorEmployeeId: string | null,
    options?: { notifyLearners?: boolean; confirmDuplicateTitle?: string },
    revision: LegacyRevision = draftRevision(actorEmployeeId, null),
  ) {
    const course = await this.prisma.commerceCourse.findUnique({
      where: { id: courseId },
      select: {
        id: true,
        code: true,
        liveVersionId: true,
        liveStatus: true,
        hasDraft: true,
        draftSourceType: true,
        draftSourceEnvironment: true,
        draftSourceVersionLabel: true,
        archivedAt: true,
        revision: true,
      },
    });
    if (!course)
      throw new NotFoundException({
        code: 'COURSE_NOT_FOUND',
        message: 'Course not found',
      });
    if (course.archivedAt) {
      throw new ConflictException({
        code: 'COURSE_ARCHIVED',
        message: 'Archived course cannot be published',
      });
    }
    if (!course.hasDraft) {
      throw new ConflictException({
        code: 'NO_DRAFT',
        message: 'There is no draft to publish.',
      });
    }

    const completeness = await this.completenessForDraft(courseId);
    if (!completeness.canPublish) {
      throw new ConflictException({
        code: 'PUBLISH_BLOCKED',
        message: completeness.publishBlockers.join(' '),
        blockers: completeness.publishBlockers,
        blockerCodes: completeness.publishBlockerCodes,
        incompleteLessons: completeness.incompleteLessons,
        issues: completeness.issues,
      });
    }

    // 锁住课程行后再取上一版本号、拍快照：两人同时点发布时第二个请求等第一个提交，
    // 然后看到草稿已发布返回 NO_DRAFT，不会撞 (courseId, versionNo) 唯一键变成 500。
    const publication = await courseMutation(this.prisma, courseId,
      async (tx) => {
        const [locked] = await tx.$queryRaw<
          {
            hasDraft: boolean;
            liveVersionId: string | null;
            liveStatus: 'ONLINE' | 'OFFLINE' | 'HIDDEN';
            archivedAt: Date | null;
            revision: number;
            draftSourceType: string | null;
            draftSourceEnvironment: string | null;
            draftSourceVersionLabel: string | null;
          }[]
        >`
          SELECT "hasDraft", "liveVersionId", "liveStatus", "archivedAt", "revision",
            "draftSourceType", "draftSourceEnvironment", "draftSourceVersionLabel"
          FROM "CommerceCourse"
          WHERE id = ${courseId} FOR UPDATE`;
        if (locked?.archivedAt) {
          throw new ConflictException({
            code: 'COURSE_ARCHIVED',
            message: 'Archived course cannot be published',
          });
        }
        if (!locked?.hasDraft) {
          throw new ConflictException({
            code: 'NO_DRAFT',
            message: 'There is no draft to publish.',
          });
        }
        assertPublishRevision(course.revision, locked.revision);
        const snapshot = await captureVersionSnapshot(tx, courseId);
        const lockedCompleteness = await this.completenessForDraft(
          courseId,
          tx,
          snapshot,
        );
        if (!lockedCompleteness.canPublish) {
          throw new ConflictException({
            code: 'PUBLISH_BLOCKED',
            message: lockedCompleteness.publishBlockers.join(' '),
            blockers: lockedCompleteness.publishBlockers,
            blockerCodes: lockedCompleteness.publishBlockerCodes,
            incompleteLessons: lockedCompleteness.incompleteLessons,
            issues: lockedCompleteness.issues,
          });
        }
        await requirePublishedCourseware(tx, snapshot.course.lessons);
        snapshot.visibleStudyLessonIds = lockedCompleteness.steps.content.lessons
          .filter((lesson) => lesson.studyComplete)
          .map((lesson) => lesson.lessonId);
        const source = this.resolveSource(locked);
        const contentHash = await snapshotContentHash(tx, snapshot, courseId);
        // 草稿改回了线上内容（PRD §15.1）：清掉草稿标记，不生成重复版本。
        const live = locked.liveVersionId
          ? await versionWithContentHash(tx, locked.liveVersionId)
          : null;
        if (live?.contentHash === contentHash) {
          // This path only reconciles metadata and returns NO_DRAFT.
          // Check the condition but never issue or consume a new revision.
          await revision(tx, courseId, 'check-only');
          await tx.commerceCourse.update({
            where: { id: courseId },
            data: {
              hasDraft: false,
              lifecycleStatus: 'LIVE',
              draftSourceType: null,
              draftSourceEnvironment: null,
              draftSourceVersionLabel: null,
            },
          });
          return null;
        }
        const onCommit = await revision(tx, courseId);
        if (locked.liveStatus === 'ONLINE' && locked.liveVersionId) {
          await checkPublishedIdentity(tx, courseId, options?.confirmDuplicateTitle, snapshot.course);
        }
        if (
          live?.courseId === courseId &&
          isVersionSnapshot(live.snapshotData)
        ) {
          const restored =
            locked.draftSourceType === 'RESTORE'
              ? await restoreSourceForMissingLessons(
                  tx,
                  courseId,
                  locked.draftSourceVersionLabel,
                  snapshot,
                  live.snapshotData,
                )
              : undefined;
          retainPublishedContentIds(snapshot, live.snapshotData, restored);
        }
        const last = await tx.courseVersion.findFirst({
          where: { courseId },
          orderBy: { versionNo: 'desc' },
          select: {
            versionNo: true,
            versionSeries: true,
            versionMinor: true,
            exportedAt: true,
          },
        });
        const numbering = nextVersionLabel(
          this.config.versionNumberingMode,
          last,
        );
        const created = await tx.courseVersion.create({
          data: {
            courseId,
            versionNo: (last?.versionNo ?? 0) + 1,
            versionLabel: numbering.label,
            versionSeries: numbering.series,
            versionMinor: numbering.minor,
            sourceEnvironment: source.environment,
            sourceVersionLabel: source.label,
            snapshotData: snapshot as unknown as Prisma.InputJsonValue,
            contentHash,
            wentLiveAt: new Date(),
            createdBy: actorEmployeeId,
          },
        });
        await tx.commerceCourse.update({
          where: { id: courseId },
          data: {
            liveVersionId: created.id,
            // 首次发布后为 Offline；之后发布保持当前状态（PRD §17）
            liveStatus: locked.liveVersionId ? locked.liveStatus : 'OFFLINE',
            lifecycleStatus: 'LIVE',
            hasDraft: false,
            draftSourceType: null,
            draftSourceEnvironment: null,
            draftSourceVersionLabel: null,
          },
        });
        await tx.courseAuthoringActivity.create({
          data: {
            courseId,
            versionNo: created.versionNo,
            actorEmployeeId,
            action: HISTORY_ACTIONS.PUBLISH,
            detail: {
              versionLabel: numbering.label,
              sourceEnvironment: source.environment,
              sourceVersionLabel: source.label,
              notifyLearners: Boolean(options?.notifyLearners),
            },
          },
        });
        return { version: created, onCommit };
      },
      { timeout: 30_000 },
    );
    if (!publication) {
      throw new ConflictException({
        code: 'NO_DRAFT',
        message: 'The draft is the same as the live version.',
      });
    }

    const { version, onCommit } = publication;
    onCommit();
    return {
      versionId: version.id,
      versionLabel: version.versionLabel,
      versionNo: version.versionNo,
    };
  }

  /**
   * Notification P0：课程第一次变为 ONLINE 时发 COURSE_NEW_LAUNCH（eventKey=course+线上版本）。
   * PRD 第 5 节：开关只有模板的 On/Off，发布时的 notifyLearners 勾选不参与。异步执行，不阻塞状态变更。
   */
  private async courseNewLaunch(
    courseId: string,
    versionId: string,
    db: Prisma.TransactionClient = this.prisma,
  ): Promise<NotificationEventInput> {
    // The editable course may already contain the next draft. Read the exact
    // version that reached ONLINE, even if another publish has happened since.
    const version = await db.courseVersion.findFirst({
      where: { id: versionId, courseId },
      select: {
        snapshotData: true,
        course: { select: { categoryId: true, slug: true } },
      },
    });
    if (!version || !isVersionSnapshot(version.snapshotData)) {
      throw new Error('The listed course version is missing or invalid.');
    }
    const snapshot = version.snapshotData;
    const categoryId = snapshotCategoryId(snapshot, version.course.categoryId);
    const category = categoryId
      ? await db.courseCatalogueEntry.findUnique({
          where: { id: categoryId },
          select: { name: true, localized: true },
        })
      : null;
    const params = courseLaunchEventParams({
      ...snapshot.course,
      slug: snapshot.course.slug ?? version.course.slug,
      category,
    });
    return {
      eventType: 'COURSE_NEW_LAUNCH',
      eventKey: courseLaunchEventKey(courseId, versionId),
      params: {
        course_title: params.courseTitle,
        category_name: params.categoryName,
        course_link: params.courseLink + '?adminCourseId=' + encodeURIComponent(courseId),
      },
    };
  }

  private resolveSource(course: {
    draftSourceType: string | null;
    draftSourceEnvironment: string | null;
    draftSourceVersionLabel: string | null;
  }): { environment: string | null; label: string | null } {
    if (
      course.draftSourceType === 'RESTORE' &&
      course.draftSourceVersionLabel
    ) {
      return { environment: null, label: course.draftSourceVersionLabel };
    }
    if (course.draftSourceType === 'IMPORT' && course.draftSourceVersionLabel) {
      return {
        environment: course.draftSourceEnvironment,
        label: course.draftSourceVersionLabel,
      };
    }
    if (this.config.versionNumberingMode === 'production') {
      return { environment: null, label: null };
    }
    return { environment: null, label: null };
  }

  /** Delete draft：用线上版本覆盖草稿；从未发布时不可用。 */
  async deleteDraft(
    courseId: string,
    actorEmployeeId: string | null,
    revision: LegacyRevision = draftRevision(actorEmployeeId, null),
  ) {
    // 锁住课程行再判断和覆盖：重复点击或与发布同时发生时按顺序执行，第二次看到没有草稿返回 409。
    const { result, onCommit } = await courseMutation(this.prisma, courseId,
      async (tx) => {
        const [course] = await tx.$queryRaw<
          {
            liveVersionId: string | null;
            hasDraft: boolean;
            archivedAt: Date | null;
          }[]
        >`
          SELECT "liveVersionId", "hasDraft", "archivedAt" FROM "CommerceCourse"
          WHERE id = ${courseId} FOR UPDATE`;
        if (!course || course.archivedAt)
          throw new NotFoundException({
            code: 'COURSE_NOT_FOUND',
            message: 'Course not found',
          });
        const onCommit = await revision(tx, courseId);
        if (!course.liveVersionId || !course.hasDraft) {
          throw new ConflictException({
            code: 'NO_DRAFT',
            message: 'There is no draft to delete. Publish a version first.',
          });
        }
        const live = await tx.courseVersion.findUnique({
          where: { id: course.liveVersionId, courseId },
          select: {
            id: true,
            versionNo: true,
            versionLabel: true,
            snapshotData: true,
          },
        });
        if (!live)
          throw new NotFoundException({
            code: 'VERSION_NOT_FOUND',
            message: 'Live version not found',
          });

        await applyVersionSnapshotInTx(
          tx,
          courseId,
          live.snapshotData as unknown as VersionSnapshot,
          'version',
        );
        await tx.commerceCourse.update({
          where: { id: courseId },
          data: {
            hasDraft: false,
            lifecycleStatus: 'LIVE',
            draftSourceType: null,
            draftSourceEnvironment: null,
            draftSourceVersionLabel: null,
          },
        });
        await tx.courseAuthoringActivity.create({
          data: {
            courseId,
            versionNo: live.versionNo,
            actorEmployeeId,
            action: HISTORY_ACTIONS.DELETE_DRAFT,
            detail: { keptVersion: live.versionLabel },
          },
        });
        return { result: { deleted: true, keptVersion: live.versionLabel }, onCommit };
      },
      { timeout: 60_000 },
    );
    onCommit();
    return result;
  }

  /** Restore：把版本快照写入草稿，发布后才影响线上。 */
  async restore(
    courseId: string,
    versionId: string,
    actorEmployeeId: string | null,
    revision: LegacyRevision = draftRevision(actorEmployeeId, null),
  ) {
    const version = await this.prisma.courseVersion.findUnique({
      where: { id: versionId },
    });
    if (!version || version.courseId !== courseId) {
      throw new NotFoundException({
        code: 'VERSION_NOT_FOUND',
        message: 'Version not found',
      });
    }
    // 标记草稿、写快照、记历史在同一事务里：中途失败不会留下"有草稿但内容没恢复"的半成品。
    const onCommit = await courseMutation(this.prisma, courseId,
      async (tx) => {
        const commit = await revision(tx, courseId);
        await tx.commerceCourse.update({
          where: { id: courseId },
          data: {
            hasDraft: true,
            lifecycleStatus: 'WORKING',
            draftSourceType: 'RESTORE',
            draftSourceEnvironment: null,
            draftSourceVersionLabel: version.versionLabel,
          },
        });
        await applyVersionSnapshotInTx(
          tx,
          courseId,
          version.snapshotData as unknown as VersionSnapshot,
          'version',
        );
        await tx.courseAuthoringActivity.create({
          data: {
            courseId,
            versionNo: version.versionNo,
            actorEmployeeId,
            action: HISTORY_ACTIONS.RESTORE,
            detail: { restoredFrom: version.versionLabel },
          },
        });
        return commit;
      },
      { timeout: 60_000 },
    );
    onCommit();
    return { restoredFrom: version.versionLabel, hasDraft: true };
  }

  /** Change status：Online / Hidden / Offline，必须填原因；不生成版本。 */
  async changeStatus(
    courseId: string,
    body: unknown,
    actorEmployeeId: string | null,
  ) {
    const { status, reason } = parseChangeStatusBody(body);
    const transition = await courseMutation(
      this.prisma,
      courseId,
      async (tx) => {
        await lockCourse(tx, courseId);
        const course = await tx.commerceCourse.findUnique({
          where: { id: courseId },
          select: { liveVersionId: true, liveStatus: true, archivedAt: true },
        });
        if (!course) {
          throw new NotFoundException({
            code: 'COURSE_NOT_FOUND',
            message: 'Course not found',
          });
        }
        if (course.archivedAt) {
          throw new ConflictException({
            code: 'COURSE_ARCHIVED',
            message: 'Unarchive the course before changing its status.',
          });
        }
        if (!course.liveVersionId) {
          throw new ConflictException({
            code: 'NOT_PUBLISHED',
            message: 'Publish the course first.',
          });
        }
        if (status === 'ONLINE') {
          const version = await tx.courseVersion.findUnique({
            where: { id: course.liveVersionId },
            select: { snapshotData: true },
          });
          if (version) {
            const snapshot = version.snapshotData as unknown as VersionSnapshot;
            await requirePublishedCourseware(tx, snapshot.course.lessons);
          }
        }
        const from = course.liveStatus;
        if (status === 'ONLINE' && from !== 'ONLINE') {
          await checkPublishedIdentity(
            tx,
            courseId,
            (body as Record<string, unknown>).confirmDuplicateTitle,
          );
        }
        const priorOnlineCount =
          status === 'ONLINE' && from !== 'ONLINE'
            ? await tx.courseAuthoringActivity.count({
                where: {
                  courseId,
                  action: HISTORY_ACTIONS.CHANGE_STATUS,
                  detail: { path: ['to'], equals: 'ONLINE' },
                },
              })
            : 0;
        await tx.commerceCourse.update({
          where: { id: courseId },
          data: { liveStatus: status },
        });
        // Also cover courses already hidden/offline when this rule was introduced.
        if (status !== 'ONLINE' || from !== 'ONLINE') {
          await disablePublishedDiscoveryBanner(tx, courseId);
        }
        await tx.courseAuthoringActivity.create({
          data: {
            courseId,
            actorEmployeeId,
            action: HISTORY_ACTIONS.CHANGE_STATUS,
            detail: { from, to: status, reason },
            reason,
          },
        });
        return {
          from,
          liveVersionId: course.liveVersionId,
          firstOnlineTransition:
            status === 'ONLINE' && from !== 'ONLINE' && priorOnlineCount === 0,
        };
      },
      {
        activation: true,
        launch: async (result, tx) =>
          result.firstOnlineTransition
            ? this.courseNewLaunch(courseId, result.liveVersionId, tx)
            : null,
      },
    );
    const { from, liveVersionId, firstOnlineTransition } = transition;
    if (firstOnlineTransition && !courseSyncSource()) {
      void this.courseNewLaunch(courseId, liveVersionId).then(input => emitNotificationEvent(input)).catch((error) => {
        this.logger.warn(
          `COURSE_NEW_LAUNCH event could not be prepared: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });
    }
    return { from, to: status, reason };
  }

  async listVersions(courseId: string) {
    const course = await this.prisma.commerceCourse.findUnique({
      where: { id: courseId },
      select: { liveVersionId: true },
    });
    if (!course)
      throw new NotFoundException({
        code: 'COURSE_NOT_FOUND',
        message: 'Course not found',
      });
    const versions = await this.prisma.courseVersion.findMany({
      where: { courseId },
      orderBy: { versionNo: 'desc' },
      select: {
        id: true,
        versionNo: true,
        versionLabel: true,
        versionSeries: true,
        versionMinor: true,
        sourceEnvironment: true,
        sourceVersionLabel: true,
        wentLiveAt: true,
        exportedAt: true,
        createdAt: true,
        createdBy: true,
      },
    });
    const names = await employeeNames(
      this.prisma,
      versions.map((version) => version.createdBy),
    );
    return versions.map((version) => ({
      ...version,
      publishedBy: operatorName(names, version.createdBy),
      isLive: version.id === course.liveVersionId,
    }));
  }

  async getVersion(courseId: string, versionId: string) {
    const version = await this.prisma.courseVersion.findUnique({
      where: { id: versionId },
      select: {
        id: true,
        courseId: true,
        versionNo: true,
        versionLabel: true,
        sourceEnvironment: true,
        sourceVersionLabel: true,
        snapshotData: true,
        wentLiveAt: true,
        exportedAt: true,
      },
    });
    if (!version || version.courseId !== courseId) {
      throw new NotFoundException({
        code: 'VERSION_NOT_FOUND',
        message: 'Version not found',
      });
    }
    return version;
  }

  /** 导出前检查：线上版本必须存在且 3 步完成（PRD §16.2）。 */
  async assertExportable(
    courseId: string,
    db: PrismaService | Prisma.TransactionClient = this.prisma,
  ) {
    const course = await db.commerceCourse.findUnique({
      where: { id: courseId },
      select: {
        id: true,
        code: true,
        liveVersionId: true,
      },
    });
    if (!course)
      throw new NotFoundException({
        code: 'COURSE_NOT_FOUND',
        message: 'Course not found',
      });
    if (!course.liveVersionId) {
      throw new ConflictException({
        code: 'EXPORT_REQUIRES_LIVE_VERSION',
        message: 'Publish the course before exporting.',
      });
    }
    const live = await db.courseVersion.findUnique({
      where: { id: course.liveVersionId },
      select: { id: true, courseId: true, versionLabel: true, snapshotData: true },
    });
    if (!live || live.courseId !== courseId)
      throw new ConflictException({
        code: 'LIVE_VERSION_INTEGRITY_ERROR',
        message: 'The current live version is missing or belongs to another course. Restore the correct version from a verified backup, or follow the Sandbox recovery procedure; do not export until repaired.',
      });
    const trial = await this.trial.get(courseId, db);
    const completeness = computeCompleteness(
      snapshotToCompletenessInput(
        live.snapshotData as unknown as VersionSnapshot,
        completenessTrial(trial),
        { brokenAssetIds: await loadBrokenAssetIds(db, courseId) },
      ),
    );
    if (!canExport(completeness)) {
      throw new ConflictException({
        code: 'VERSION_INCOMPLETE',
        message:
          'This version is incomplete. Complete all 3 steps, publish, then export.',
        blockers: [
          ...completeness.steps.courseInformation.missing,
          ...completeness.steps.content.missing,
          ...completeness.steps.trial.missing,
        ],
      });
    }
    return {
      versionId: live.id,
      versionLabel: live.versionLabel,
      courseCode: (live.snapshotData as unknown as VersionSnapshot).course.code ?? course.code,
    };
  }

  async markExported(
    tx: Prisma.TransactionClient,
    courseId: string,
    versionId: string,
    actorEmployeeId: string | null,
  ) {
    // Publish takes this lock before deciding which series to use. An
    // already-published Offline course is valid. A different release is not.
    await lockCourse(tx, courseId);
    const current = await this.assertExportable(courseId, tx);
    if (current.versionId !== versionId) {
      throw new ConflictException(
        'Export failed: the published version changed. Retry with the current version.',
      );
    }
    const version = await tx.courseVersion.update({
      where: { id: versionId, courseId },
      data: { exportedAt: new Date(), exportedBy: actorEmployeeId },
      select: { id: true, courseId: true, versionNo: true, versionLabel: true },
    });
    await tx.courseAuthoringActivity.create({
      data: {
        courseId: version.courseId,
        versionNo: version.versionNo,
        actorEmployeeId,
        action: HISTORY_ACTIONS.EXPORT_PACKAGE,
        detail: { versionLabel: version.versionLabel },
      },
    });
    return version;
  }

  /** History：只读、分页（PRD §21）。 */
  async listHistory(
    courseId: string,
    query: { page?: number; pageSize?: number },
  ) {
    const page = Math.max(1, query.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, query.pageSize ?? 20));
    const where = { courseId };
    const [rows, total] = await Promise.all([
      this.prisma.courseAuthoringActivity.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.courseAuthoringActivity.count({ where }),
    ]);
    const names = await employeeNames(
      this.prisma,
      rows.map((row) => row.actorEmployeeId),
    );
    return {
      items: rows.map((row) => ({
        id: row.id.toString(),
        time: row.createdAt,
        operator: operatorName(names, row.actorEmployeeId),
        action: row.action,
        versionNo: row.versionNo,
        detail: row.detail,
      })),
      total,
      page,
      pages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  /** 写一条 History；传入事务连接时，和事务里的写入同成同败。 */
  async recordHistory(
    courseId: string | null,
    action: string,
    detail: unknown,
    actorEmployeeId: string | null,
    versionNo?: number,
    db: PrismaService | Prisma.TransactionClient = this.prisma,
  ) {
    return db.courseAuthoringActivity.create({
      data: {
        courseId,
        versionNo: versionNo ?? null,
        action,
        detail: detail ?? {},
        actorEmployeeId,
      },
    });
  }
}
