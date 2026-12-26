import { professorCredit, localizedProfessorName } from './course-credits';
import { overviewProblem } from './course-overview';
import { bindImportedHeadings } from './text-structure';
import { packageTextIssues } from './package-text';
import { Injectable, Inject } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type {
  PackageManifest,
  PackageLessonLocalization,
  PackageLesson,
  PackageExhibit,
  PackageValidationIssue,
  PackageTrial,
} from './contracts/manifest';
import { packageVideos, packageVideoLearningPoints, packageVideoTriggers } from './contracts/manifest';
import { deliveryIssue } from './lesson-delivery';
import { imageSources } from './inline-images';
import { invalidPackageImage, packageImageDigest } from './package-images';
import { CourseStorageService } from './storage.service';
import { COMMERCE_CONFIG, type CommerceCourseConfig } from './commerce.config';
import {
  courseCodeReservation,
  formatApplicationCode,
  formatKnowledgeCode,
  lessonNumber,
} from './code-allocator';
import { validateMediaFile } from './media-validate';
import { probeVideoDurationSeconds } from './media-duration';
export { probeVideoDurationSeconds } from './media-duration';
import { applyVersionSnapshotInTx, type SnapshotUnderstanding, type VersionSnapshot } from './version-snapshot';
import { HISTORY_ACTIONS } from './publishing.service';
import { disablePublishedDiscoveryBanner } from './course-write';

export interface ImportOptions {
  onConflict: 'ABORT' | 'CREATE_NEW_COURSE' | 'NEW_VERSION';
  reassignCodes: boolean;
  actorEmployeeId: string | null;
  /** 上传的原始文件名（PRD §16.3 History 显示）。 */
  sourceFileName?: string | null;
}

function requireCurrentCourseCode(packageCode: string, currentCode: string) {
  if (packageCode !== currentCode) {
    throw new ImportError(
      'PACKAGE_COURSE_ID_MISMATCH',
      422,
      `Package Course ID ${packageCode} does not match the current Course ID ${currentCode}. Use a package with the current ID or restore the original ID before importing.`,
    );
  }
}

function reservedCourseCode(code: string) {
  return new ImportError(
    'PACKAGE_CONFLICT',
    409,
    `Course ID ${code} is in use or reserved by a previous course version. Choose an unused ID or import into the original course using its current ID.`,
  );
}

export class ImportError extends Error {
  constructor(
    public code: string,
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Called inside the import transaction; serializes recovery against publishing. */
export async function assertRecoverableLivePointer(
  tx: Prisma.TransactionClient,
  courseId: string,
): Promise<void> {
  const rows = await tx.$queryRaw<Array<{ liveVersionId: string | null }>>`
    SELECT "liveVersionId" FROM "CommerceCourse" WHERE id = ${courseId} FOR UPDATE
  `;
  const id = rows[0]?.liveVersionId;
  if (
    !id ||
    (await tx.courseVersion.findFirst({
      where: { id, courseId },
      select: { id: true },
    }))
  ) {
    throw new ImportError(
      'RECOVERY_NOT_APPLICABLE',
      409,
      'Recovery requires a missing or foreign live version. A healthy or unpublished course cannot use this operation.',
    );
  }
}

/**
 * 学习点身份 key：`lesson|language|source|code`（与 schema 的 @@unique 顺序一致）。
 * 同一编号在 VIDEO / TEXT 下是两行，查找时必须带上 source，不能只用 lesson|code。
 */
function learningPointKey(
  lessonCode: string,
  language: string,
  source: 'VIDEO' | 'TEXT',
  code: string,
): string {
  return `${lessonCode}|${language}|${source}|${code}`;
}

interface ResolvedTrialCutoffs {
  videoCutoffByLanguage: Record<string, number | null>;
  textCutoffByLanguage: Record<string, string | null>;
  defaultVideoCutoffSeconds: number | null;
  defaultTextCutoffLearningPointId: string | null;
  hasUnresolvedTextCutoff: boolean;
}

export function resolvePackageTrialCutoffs(
  row: PackageTrial['lessons'][number],
  lessonCode: string,
  defaultLanguage: string,
  lpIdByKey: Map<string, string>,
  textPoints: Array<{ lessonCode: string; code: string; id: string }>,
  textPointIds?: Set<string>,
): ResolvedTrialCutoffs {
  const videoCutoffByLanguage = { ...(row.videoCutoffByLanguage ?? {}) };
  if (
    !Object.prototype.hasOwnProperty.call(
      videoCutoffByLanguage,
      defaultLanguage,
    ) &&
    row.videoCutoffSeconds !== undefined
  ) {
    videoCutoffByLanguage[defaultLanguage] = row.videoCutoffSeconds;
  }

  const textRefs = { ...(row.textCutoffByLanguage ?? {}) };
  const legacyTextLanguages = new Set<string>();
  if (
    !Object.prototype.hasOwnProperty.call(textRefs, defaultLanguage) &&
    row.textCutoffLearningPoint !== undefined
  ) {
    textRefs[defaultLanguage] = row.textCutoffLearningPoint;
    legacyTextLanguages.add(defaultLanguage);
  }
  const textCutoffByLanguage: Record<string, string | null> = {};
  let hasUnresolvedTextCutoff = false;
  for (const [language, ref] of Object.entries(textRefs)) {
    if (!ref) {
      textCutoffByLanguage[language] = null;
      continue;
    }
    const exact = lpIdByKey.get(
      learningPointKey(lessonCode, language, 'TEXT', ref),
    );
    if (exact) {
      textCutoffByLanguage[language] = exact;
      continue;
    }
    if (legacyTextLanguages.has(language)) {
      const matches = textPoints.filter(
        (point) => point.lessonCode === lessonCode && point.code === ref,
      );
      if (matches.length === 1) {
        textCutoffByLanguage[language] = matches[0].id;
        continue;
      }
      if (textPointIds?.has(ref)) {
        textCutoffByLanguage[language] = ref;
        continue;
      }
    }
    textCutoffByLanguage[language] = null;
    hasUnresolvedTextCutoff = true;
  }

  return {
    videoCutoffByLanguage,
    textCutoffByLanguage,
    defaultVideoCutoffSeconds: Object.prototype.hasOwnProperty.call(
      videoCutoffByLanguage,
      defaultLanguage,
    )
      ? videoCutoffByLanguage[defaultLanguage]
      : null,
    defaultTextCutoffLearningPointId: Object.prototype.hasOwnProperty.call(
      textCutoffByLanguage,
      defaultLanguage,
    )
      ? textCutoffByLanguage[defaultLanguage]
      : null,
    hasUnresolvedTextCutoff,
  };
}

interface ImportedMediaMeta {
  assetId: string;
  checksum: string;
  kind: string;
  extension: string;
  storageKey: string;
  mimeType: string;
  size: number;
  originalName: string;
  /** 视频文件从容器 mvhd 探测到的时长（秒）；非视频或探测失败为 null。 */
  durationSeconds?: number | null;
}

/** 包内 durationSeconds 合法（正数）就用它；否则用探测值（没有就是 null）。 */
function effectiveVideoDuration(
  declared: number | undefined,
  probed: number | null | undefined,
): number | null {
  if (
    typeof declared === 'number' &&
    Number.isFinite(declared) &&
    declared > 0
  ) {
    return Math.round(declared);
  }
  return probed ?? null;
}

export function importedUnderstanding(lesson: Pick<PackageLesson, 'knowledgeTest' | 'applicationTest'>): SnapshotUnderstanding {
  return {
    questions: (lesson.knowledgeTest?.questions ?? []).map((question, index) => ({
      code: question.code, question: question.question, referenceAnswer: question.referenceAnswer ?? null,
      sortOrder: index, enabled: true,
    })),
    applicationTest: lesson.applicationTest
      ? {
          ...(lesson.applicationTest.questions != null ? { questions: lesson.applicationTest.questions } : {}),
          scenario: lesson.applicationTest.scenario,
          referenceAnswer: lesson.applicationTest.referenceAnswer ?? null,
          assessmentCriteria: lesson.applicationTest.assessmentCriteria ?? null,
          enabled: lesson.applicationTest.enabled,
        }
      : null,
  };
}

function importedVideoFields(loc: PackageLessonLocalization, media: ReadonlyMap<string, ImportedMediaMeta>) {
  const videoSegments = loc.videoSegments?.map((segment) => {
    const asset = media.get(segment.file);
    if (!asset || asset.kind !== 'VIDEO') {
      throw new ImportError('PACKAGE_MEDIA_INVALID', 422, 'A lesson video segment file is missing or invalid.');
    }
    return {
      id: segment.id,
      assetId: asset.assetId,
      durationSeconds: asset.durationSeconds ?? effectiveVideoDuration(segment.durationSeconds, null),
    };
  });
  const first = videoSegments?.[0];
  const legacy = loc.video?.file ? media.get(loc.video.file) : undefined;
  return {
    videoAssetId: first?.assetId ?? legacy?.assetId ?? null,
    videoDurationSeconds: first?.durationSeconds ?? effectiveVideoDuration(loc.video?.durationSeconds, legacy?.durationSeconds),
    ...(videoSegments?.length ? { videoSegments } : {}),
  };
}


/** Recheck staged packages before either write path, even after a deployment. */
function assertPackageContent(manifest: PackageManifest) {
  for (const [language, copy] of Object.entries(manifest.course.localized)) {
    const problem = overviewProblem(copy?.overview, language);
    if (problem) throw new ImportError(problem.code, 422, problem.message);
  }
  for (const lesson of manifest.course.lessons ?? []) {
    const issue = packageTextIssues(lesson).find((item) => item.level === 'error');
    if (issue) throw new ImportError(issue.code, 422, issue.message);
  }
}

export interface PackageImportResult {
  courseId: string;
  /** 导入报告里追加的 warning（例如视频时长探测失败）。 */
  warnings: PackageValidationIssue[];
}

/**
 * 把已校验的课程包写入数据库（媒体先转存再到 DB，失败回滚）。
 * 结果固定创建 Working copy / HIDDEN（跨环境状态不搬运，见 §17.2）。
 */
@Injectable()
export class PackageImporter {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: CourseStorageService,
    @Inject(COMMERCE_CONFIG) private readonly config: CommerceCourseConfig,
  ) {}

  async importPackage(
    manifest: PackageManifest,
    files: Map<string, Buffer>,
    options: ImportOptions,
  ): Promise<PackageImportResult> {
    assertPackageContent(manifest);
    const { course } = manifest;

    // 冲突检测：Course ID（课程身份）与 slug（URL 标识）要分开判断。
    // - Course ID 已存在 → 按冲突策略处理（拒绝 / NEW_VERSION 未实现）；
    // - 仅 slug 撞车（Course ID 唯一）→ 自动追加序号生成唯一 slug，
    //   绝不能把「标题 slug 相同」误报成「Course ID 已存在」而拒绝导入。
    const targetCode = course.code;
    let targetSlug = course.slug;
    const existingByCode = await this.prisma.commerceCourse.findFirst({
      where: { code: course.code },
      select: { id: true, code: true },
    });
    if (existingByCode) {
      // PRD §9.2 / §16.3：Course ID 已存在时必须拒绝导入；已有课程请使用 Import package。
      // 正常路径由 package-jobs.service 先做冲突判定；这里只处理「确认后、写库前」的竞态。
      if (options.onConflict === 'ABORT') {
        throw new ImportError(
          'PACKAGE_CONFLICT',
          409,
          `Course ${existingByCode.code} already exists. The Course ID must not already exist in this Admin, or the import is refused.`,
        );
      }
      // CREATE_NEW_COURSE / NEW_VERSION 均未实现：按契约返回 422，而不是 409 PACKAGE_CONFLICT。
      throw new ImportError(
        'PACKAGE_CONFLICT_STRATEGY_UNSUPPORTED',
        422,
        `onConflict=${options.onConflict} is not implemented yet.`,
      );
    }
    const reserved = await courseCodeReservation(this.prisma, targetCode);
    if (reserved) throw reservedCourseCode(targetCode);
    const slugOwner = await this.prisma.commerceCourse.findFirst({
      where: { slug: targetSlug },
      select: { id: true },
    });
    if (slugOwner) {
      targetSlug = await this.uniqueSlug(targetSlug);
    }

    const courseId = randomUUID();
    // Rewriting package image references must not affect a retry of the same input.
    manifest = structuredClone(manifest);
    const mediaKeyMap = new Map<string, ImportedMediaMeta>();

    // 1) 媒体转存（视频顺手按 mvhd 探测时长；探测失败只产生 warning）
    let warnings: PackageValidationIssue[];
    try {
      warnings = await this.transferMedia(
        courseId,
        manifest,
        files,
        mediaKeyMap,
      );
    } catch (error) {
      await this.rollbackMedia(courseId, mediaKeyMap);
      throw error;
    }

    // 2) DB 写入
    try {
      await this.prisma.$transaction(async (tx) => {
        // Keep newly created categories in the same transaction as the imported course.
        const categoryId = await this.resolveCategory(course.category, tx);
        await this.writeCourse(
          tx,
          courseId,
          { targetCode, targetSlug, categoryId },
          manifest,
          mediaKeyMap,
        );
      });
    } catch (error) {
      await this.rollbackMedia(courseId, mediaKeyMap);
      if (error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002' && Array.isArray(error.meta?.target) &&
          error.meta.target.length === 1 && error.meta.target[0] === 'code') {
        throw reservedCourseCode(targetCode);
      }
      throw error;
    }

    return { courseId, warnings };
  }

  /**
   * 导入到已有课程（PRD §16，CM16）：只替换草稿，线上版本不变。
   * Course ID 必须一致；试看与价格按包更新；价格稍后由调用方在本环境 Stripe 重新创建。
   */
  async importIntoExistingCourse(
    courseId: string,
    manifest: PackageManifest,
    files: Map<string, Buffer>,
    actorEmployeeId: string | null,
    sourceFileName?: string | null,
    recoverInvalidLive = false,
  ): Promise<PackageImportResult> {
    assertPackageContent(manifest);
    const existing = await this.prisma.commerceCourse.findUnique({
      where: { id: courseId },
      select: { id: true, code: true, archivedAt: true },
    });
    if (!existing || existing.archivedAt)
      throw new ImportError('COURSE_NOT_FOUND', 404, 'Course not found.');
    requireCurrentCourseCode(manifest.course.code, existing.code);

    // Rewriting package image references must not affect a retry of the same input.
    manifest = structuredClone(manifest);
    const mediaKeyMap = new Map<string, ImportedMediaMeta>();
    let warnings: PackageValidationIssue[];
    try {
      warnings = await this.transferMedia(
        courseId,
        manifest,
        files,
        mediaKeyMap,
      );
      // 媒体资产必须先落库，applyVersionSnapshot 才能写入视频/展品外键。
      await this.createMediaRows(courseId, mediaKeyMap);
    } catch (error) {
      await this.rollbackMedia(courseId, mediaKeyMap);
      throw error;
    }

    try {
      await this.prisma.$transaction(
        async (tx) => {
          const lockedCourse = await tx.$queryRaw<
            Array<{ archivedAt: Date | null; code: string; trialEnabled: boolean }>
          >`
          SELECT "archivedAt", code, "trialEnabled" FROM "CommerceCourse" WHERE id = ${courseId} FOR UPDATE
        `;
          if (!lockedCourse[0] || lockedCourse[0].archivedAt)
            throw new ImportError('COURSE_NOT_FOUND', 404, 'Course not found.');
          requireCurrentCourseCode(manifest.course.code, lockedCourse[0].code);
          if (recoverInvalidLive)
            await assertRecoverableLivePointer(tx, courseId);
          const categoryId = await this.resolveCategory(
            manifest.course.category,
            tx,
          );
          const snapshot = this.snapshotFromPackage(
            manifest,
            categoryId,
            mediaKeyMap,
          );
          await applyVersionSnapshotInTx(tx, courseId, snapshot);
          await tx.commerceCourse.update({
            where: { id: courseId },
            data: {
              hasDraft: true,
              ...(recoverInvalidLive
                ? { liveVersionId: null, liveStatus: 'OFFLINE' as const }
                : {}),
              lifecycleStatus: 'WORKING',
              // 导入整包覆盖草稿：已打开的编辑页再保存会收到 409，而不是覆盖导入结果
              revision: { increment: 1 },
              revisionBy: null,
              trialEnabled: Boolean(manifest.course.trial?.enabled),
              draftSourceType: 'IMPORT',
              draftSourceEnvironment: manifest.source.environment ?? null,
              draftSourceVersionLabel: manifest.source.sourceVersion ?? null,
            },
          });
          if (recoverInvalidLive || !manifest.course.trial?.enabled || !lockedCourse[0].trialEnabled) {
            await disablePublishedDiscoveryBanner(tx, courseId);
          }

          // applyVersionSnapshot 可能复用/重建 Lesson 与 LP 行，必须重新从数据库取实际 ID。
          const actualLessons = await tx.lesson.findMany({
            where: { courseId, archivedAt: null },
            select: { id: true, code: true },
          });
          const lessonIdByCode = new Map(
            actualLessons.map((lesson) => [lesson.code, lesson.id]),
          );
          const lessonCodeById = new Map(
            actualLessons.map((lesson) => [lesson.id, lesson.code]),
          );
          // 学习点身份 = (lesson, language, source, code)：同一编号在 VIDEO / TEXT 下各有一行，
          // 试看的文本截止点只能落到 TEXT 行（包规范 §4.2、§14），不能落到同编号的 VIDEO 行。
          const learningPoints = await tx.learningPoint.findMany({
            where: { lesson: { courseId } },
            select: {
              id: true,
              lessonId: true,
              language: true,
              code: true,
              source: true,
            },
          });
          const lpIdByKey = new Map<string, string>();
          const textPoints: Array<{
            lessonCode: string;
            code: string;
            id: string;
          }> = [];
          const textPointIds = new Set<string>();
          for (const lp of learningPoints) {
            const lessonCode = lessonCodeById.get(lp.lessonId);
            if (!lessonCode) continue;
            lpIdByKey.set(
              learningPointKey(lessonCode, lp.language, lp.source, lp.code),
              lp.id,
            );
            if (lp.source === 'TEXT') {
              textPoints.push({ lessonCode, code: lp.code, id: lp.id });
              textPointIds.add(lp.id);
            }
          }
          await tx.trialSetting.deleteMany({ where: { courseId } });
          if (manifest.course.trial?.enabled) {
            for (const row of manifest.course.trial.lessons ?? []) {
              const lessonId = lessonIdByCode.get(row.lessonRef);
              if (!lessonId) continue;
              const cutoffs = resolvePackageTrialCutoffs(
                row,
                row.lessonRef,
                manifest.course.defaultContentLanguage,
                lpIdByKey,
                textPoints,
                textPointIds,
              );
              const status = cutoffs.hasUnresolvedTextCutoff
                ? 'RE_CONFIRM'
                : (row.status ?? 'READY');
              await tx.trialSetting.create({
                data: {
                  courseId,
                  lessonId,
                  videoCutoffSeconds: cutoffs.defaultVideoCutoffSeconds,
                  textCutoffLearningPointId:
                    cutoffs.defaultTextCutoffLearningPointId,
                  videoCutoffByLanguage: Object.keys(
                    cutoffs.videoCutoffByLanguage,
                  ).length
                    ? cutoffs.videoCutoffByLanguage
                    : undefined,
                  textCutoffByLanguage: Object.keys(
                    cutoffs.textCutoffByLanguage,
                  ).length
                    ? cutoffs.textCutoffByLanguage
                    : undefined,
                  status: status as never,
                },
              });
            }
          }

          await tx.coursePlan.updateMany({
            where: { courseId, active: true },
            data: { active: false },
          });
          for (const [index, plan] of (
            manifest.course.pricing ?? []
          ).entries()) {
            await tx.coursePlan.create({
              data: {
                id: randomUUID(),
                courseId,
                name: plan.name,
                scope: 'COURSE',
                scopeId: courseId,
                termMonths: plan.termMonths,
                device: 'WEB',
                amountMinor: plan.amountMinor,
                currency: (plan.currency || 'usd').toLowerCase(),
                stripeLookupKey: plan.lookupKey,
                sortOrder: index,
                active: true,
              },
            });
          }

          await tx.courseAuthoringActivity.create({
            data: {
              courseId,
              actorEmployeeId,
              action: HISTORY_ACTIONS.IMPORT_PACKAGE,
              detail: {
                packageId: manifest.packageId,
                fileName: sourceFileName ?? null,
                sourceEnvironment: manifest.source.environment ?? null,
                sourceVersionLabel: manifest.source.sourceVersion ?? null,
              },
            },
          });
        },
        { timeout: 60_000 },
      );
      return { courseId, warnings };
    } catch (error) {
      await this.rollbackMedia(courseId, mediaKeyMap);
      throw error;
    }
  }

  private snapshotFromPackage(
    manifest: PackageManifest,
    categoryId: string | null,
    mediaKeyMap: Map<string, ImportedMediaMeta>,
  ): VersionSnapshot {
    const { course } = manifest;
    const capturedAt = new Date().toISOString();
    return {
      formatVersion: 2,
      capturedAt,
      course: {
        code: course.code,
        slug: course.slug,
        categoryId,
        coverAssetId: course.cover
          ? (mediaKeyMap.get(course.cover)?.assetId ?? null)
          : null,
        learningMode: course.learningMode,
        defaultContentLanguage: course.defaultContentLanguage,
        learningLanguages: course.learningLanguages,
        localizations: Object.entries(course.localized).map(
          ([language, loc]) => ({
            language,
            title: loc.title,
            licensor: loc.licensor?.trim() || null,
            ...professorCredit(loc.professorName),
            shortDescription: loc.shortDescription ?? null,
            overview: loc.overview ?? null,
            whatYouLearn: loc.whatYouLearn ?? [],
            provides: loc.provides ?? [],
          }),
        ),
        lessons: [...(course.lessons ?? [])]
          .sort((a, b) => a.order - b.order)
          .map((lesson) => {
            const exhibits = (lesson.exhibits ?? []).map((exhibit) => ({
              code: exhibit.code,
              type: exhibit.type,
              mediaAssetId: exhibit.file
                ? (mediaKeyMap.get(exhibit.file)?.assetId ?? null)
                : null,
              thumbnailAssetId: exhibit.thumbnail
                ? (mediaKeyMap.get(exhibit.thumbnail)?.assetId ?? null)
                : null,
              sourceText: exhibit.source ?? null,
              localized: exhibit.localized,
            }));
            return {
              id: randomUUID(),
              code: lesson.code,
              sortOrder: lesson.order,
              localizations: Object.entries(lesson.localized).map(
                ([language, loc]) => ({
                  language,
                  title: loc.title,
                  description: loc.description ?? null,
                  ...importedVideoFields(loc, mediaKeyMap),
                  textHtml: loc.text
                    ? bindImportedHeadings(loc.text.html, loc.text.learningPoints ?? [])
                    : null,
                  textLearningPoints: loc.text?.learningPoints ?? [],
                }),
              ),
              exhibits,
              learningPoints: Object.entries(lesson.localized).flatMap(
                ([language, loc]) => [
                  ...packageVideoLearningPoints(loc).map((lp, index) => ({
                    language,
                    code: lp.code,
                    title: lp.title,
                    source: 'VIDEO',
                    videoSegmentId: lp.segmentId,
                    timeSeconds: lp.timeSeconds,
                    anchorHeading: null,
                    sortOrder: index,
                  })),
                  ...(loc.text?.learningPoints ?? []).map((lp, index) => ({
                    language,
                    code: lp.code,
                    title: lp.heading,
                    source: 'TEXT',
                    timeSeconds: null,
                    anchorHeading: lp.heading,
                    sortOrder: packageVideoLearningPoints(loc).length + index,
                  })),
                ],
              ),
              triggers: Object.entries(lesson.localized).flatMap(
                ([language, loc]) =>
                  packageVideoTriggers(loc).map((trigger) => ({
                    exhibitCode: trigger.exhibitRef,
                    language,
                    timeSeconds: trigger.timeSeconds,
                    endTimeSeconds: trigger.endTimeSeconds ?? null,
                    videoSegmentId: trigger.segmentId,
                  })),
              ),
              readings: Object.entries(lesson.recommendedReading ?? {}).flatMap(
                ([language, rows]) =>
                  (rows ?? []).map((row, index) => ({
                    language,
                    type: row.type,
                    title: row.title,
                    author: row.author ?? null,
                    whyRecommended: row.why ?? null,
                    sortOrder: index,
                  })),
              ),
              ...importedUnderstanding(lesson),
              ...(lesson.understandingByLanguage ? {
                understandingByLanguage: Object.fromEntries(Object.entries(lesson.understandingByLanguage)
                  .map(([language, variant]) => [language, importedUnderstanding(variant)])),
              } : {}),
            };
          }),
      },
    };
  }

  /** 生成未被占用的 slug：base、base-2、base-3…（slug 仅要求唯一，非课程身份）。 */
  private async uniqueSlug(base: string): Promise<string> {
    const root = (base || 'course').trim().toLowerCase() || 'course';
    for (let i = 2; i < 1000; i++) {
      const candidate = `${root}-${i}`;
      const taken = await this.prisma.commerceCourse.findFirst({
        where: { slug: candidate },
        select: { id: true },
      });
      if (!taken) return candidate;
    }
    return `${root}-${Date.now().toString(36)}`;
  }

  private async resolveCategory(
    name: string,
    db: Pick<Prisma.TransactionClient, 'courseCatalogueEntry'> = this.prisma,
  ): Promise<string | null> {
    const trimmed = (name ?? '').trim();
    if (!trimmed) return null;
    const existing = await db.courseCatalogueEntry.findFirst({
      where: { parentId: null, name: { equals: trimmed, mode: 'insensitive' } },
      select: { id: true },
    });
    if (existing) return existing.id;
    const max = await db.courseCatalogueEntry.aggregate({
      where: { parentId: null },
      _max: { sortOrder: true },
    });
    try {
      const created = await db.courseCatalogueEntry.create({
        data: {
          name: trimmed,
          description: '',
          status: 'ACTIVE',
          sortOrder: (max._max.sortOrder ?? 0) + 1,
        },
        select: { id: true },
      });
      return created.id;
    } catch {
      const again = await db.courseCatalogueEntry.findFirst({
        where: {
          parentId: null,
          name: { equals: trimmed, mode: 'insensitive' },
        },
        select: { id: true },
      });
      return again?.id ?? null;
    }
  }

  private async transferMedia(
    courseId: string,
    manifest: PackageManifest,
    files: Map<string, Buffer>,
    map: Map<string, ImportedMediaMeta>,
  ): Promise<PackageValidationIssue[]> {
    const { course } = manifest;
    const store = async (relPath: string, bytes = files.get(relPath)) => {
      const existing = map.get(relPath);
      if (existing) return existing.assetId;
      if (!bytes)
        throw new ImportError(
          'PACKAGE_MEDIA_INVALID',
          422,
          `Missing media: ${relPath}`,
        );
      let validated;
      try {
        validated = validateMediaFile(
          { name: relPath.split('/').pop() ?? relPath, bytes },
          this.config,
        );
      } catch {
        throw new ImportError(
          'PACKAGE_MEDIA_INVALID',
          422,
          `Invalid media: ${relPath}`,
        );
      }
      // 视频时长只从真实文件的容器头读取（mp4/mov 的 mvhd），不猜测其他格式。
      const durationSeconds =
        validated.kind === 'VIDEO'
          ? probeVideoDurationSeconds(validated.extension, bytes)
          : null;
      const checksum = CourseStorageService.sha256(bytes);
      const digest = packageImageDigest(relPath);
      if (digest && digest !== checksum) {
        throw new ImportError('PACKAGE_CHECKSUM_MISMATCH', 422, 'Lesson image checksum mismatch.');
      }
      const assetId = randomUUID();
      const storageKey = this.storage.mediaKey(
        courseId,
        assetId,
        validated.extension,
      );
      await this.storage.putMedia(storageKey, bytes);
      map.set(relPath, {
        assetId,
        checksum,
        kind: validated.kind,
        extension: validated.extension,
        storageKey,
        mimeType: validated.mimeType,
        size: validated.size,
        originalName: validated.originalName,
        durationSeconds,
      });
      return assetId;
    };

    const extractImages = async (html: string) => {
      const parts: string[] = [];
      let cursor = 0;
      for (const { src, start, end } of imageSources(html)) {
        if (invalidPackageImage(src)) {
          throw new ImportError('PACKAGE_MEDIA_INVALID', 422, 'Lesson images must be included in the package.');
        }
        // The raw Word converter and older packages may still use data URLs.
        const embedded = /^data:image\/(png|jpeg|gif|webp);base64,([a-zA-Z0-9+/=]+)$/i.exec(src);
        let id: string;
        if (embedded) {
          const bytes = Buffer.from(embedded[2], 'base64');
          const ext = embedded[1].toLowerCase().replace('jpeg', 'jpg');
          const path = 'media/inline/' + CourseStorageService.sha256(bytes) + '.' + ext;
          id = await store(path, bytes);
        } else if (packageImageDigest(src)) {
          id = await store(src);
        } else {
          continue;
        }
        parts.push(html.slice(cursor, start), '/api/backoffice/courses/', courseId, '/media/', id);
        cursor = end;
      }
      const result = cursor ? parts.join('') + html.slice(cursor) : html;
      if (deliveryIssue([{ html: result }])) {
        throw new ImportError('LESSON_DELIVERY_LIMIT', 422, 'Unsupported inline image or oversized lesson text.');
      }
      return result;
    };
    if (course.cover) await store(course.cover);
    for (const lesson of course.lessons ?? []) {
      for (const [, loc] of Object.entries(lesson.localized ?? {})) {
        if (loc.text?.html) loc.text.html = await extractImages(loc.text.html);
        for (const video of packageVideos(loc)) if (video.file) await store(video.file);
      }
      for (const ex of lesson.exhibits ?? []) {
        if (ex.file) await store(ex.file);
        if (ex.thumbnail) await store(ex.thumbnail);
      }
    }

    // 包内省略可选 durationSeconds 且文件里读不到时长：导入继续（时长落 null），
    // 但在导入报告里明确 warning；该课时在补齐时长前不能发布（completeness）。
    const warnings: PackageValidationIssue[] = [];
    const warned = new Set<string>();
    for (const lesson of course.lessons ?? []) {
      for (const [language, loc] of Object.entries(lesson.localized ?? {})) {
        for (const video of packageVideos(loc)) {
          const file = video.file;
          if (!file) continue;
          const declared = video.durationSeconds;
          const declaredValid =
            typeof declared === 'number' &&
            Number.isFinite(declared) &&
            declared > 0;
          if (declaredValid) continue;
          if (map.get(file)?.durationSeconds) continue;
          const key = `${lesson.code}|${language}|${file}`;
          if (warned.has(key)) continue;
          warned.add(key);
          warnings.push({
            level: 'warning',
            code: 'VIDEO_DURATION_UNREADABLE',
            path: `lessons.${lesson.code}.localized.${language}.video`,
            message: `Video duration could not be read from ${file} (${language}); the lesson cannot be published until a duration is set.`,
          });
        }
      }
    }
    return warnings;
  }

  /** 导入已有课程时补齐媒体资产行；新建课程在 writeCourse 的事务内创建。 */
  private async createMediaRows(
    courseId: string,
    map: Map<string, ImportedMediaMeta>,
  ): Promise<void> {
    if (map.size === 0) return;
    await this.prisma.courseMediaAsset.createMany({
      data: [...map.values()].map((meta) => ({
        id: meta.assetId,
        courseId,
        kind: meta.kind as never,
        originalName: meta.originalName,
        mimeType: meta.mimeType,
        extension: meta.extension,
        size: meta.size,
        storageKey: meta.storageKey,
        checksum: meta.checksum,
        durationSeconds: meta.durationSeconds,
      })),
    });
  }

  private async rollbackMedia(
    courseId: string,
    map: Map<string, ImportedMediaMeta>,
  ): Promise<void> {
    const ids = [...map.values()].map((m) => m.assetId);
    if (ids.length) {
      await this.prisma.courseMediaAsset
        .deleteMany({ where: { id: { in: ids }, courseId } })
        .catch(() => undefined);
    }
    await Promise.all(
      [...map.values()].map((m) => this.storage.removeMedia(m.storageKey)),
    );
  }

  private async writeCourse(
    tx: Prisma.TransactionClient,
    courseId: string,
    ids: { targetCode: string; targetSlug: string; categoryId: string | null },
    manifest: PackageManifest,
    mediaKeyMap: Map<string, ImportedMediaMeta>,
  ): Promise<void> {
    const { course } = manifest;

    const coverAssetId = course.cover
      ? (mediaKeyMap.get(course.cover)?.assetId ?? null)
      : null;

    await tx.commerceCourse.create({
      data: {
        id: courseId,
        code: ids.targetCode,
        slug: ids.targetSlug,
        categoryId: ids.categoryId,
        learningMode: course.learningMode,
        defaultContentLanguage: course.defaultContentLanguage,
        learningLanguages: course.learningLanguages,
        coverAssetId: null,
        lifecycleStatus: 'WORKING',
        liveStatus: 'HIDDEN',
        hasDraft: true,
        trialEnabled: Boolean(course.trial?.enabled),
        localizations: {
          create: Object.entries(course.localized).map(([language, loc]) => ({
            language,
            title: loc.title,
            licensor: loc.licensor?.trim() || null,
            professorName: localizedProfessorName(loc.professorName),
            shortDescription: loc.shortDescription ?? null,
            overview: loc.overview ?? null,
            whatYouLearn: loc.whatYouLearn ?? [],
            provides: (loc.provides ?? []) as unknown as Prisma.InputJsonValue,
          })),
        },
      },
    });

    // 媒体资产行（须在 CommerceCourse 之后，因 courseId 外键指向它）
    for (const meta of mediaKeyMap.values()) {
      await tx.courseMediaAsset.create({
        data: {
          id: meta.assetId,
          courseId,
          kind: meta.kind as never,
          originalName: meta.originalName,
          mimeType: meta.mimeType,
          extension: meta.extension,
          size: meta.size,
          storageKey: meta.storageKey,
          checksum: meta.checksum,
          durationSeconds: meta.durationSeconds,
        },
      });
    }

    if (coverAssetId) {
      await tx.commerceCourse.update({
        where: { id: courseId },
        data: { coverAssetId },
      });
    }

    // 课时
    const lessonIdByCode = new Map<string, string>();
    // 学习点身份 = (lesson, language, source, code)，见 schema 的 @@unique；
    // 试看的文本截止点只能绑 TEXT 行，不能绑同编号的 VIDEO 行。
    const lpIdByKey = new Map<string, string>();
    const textPoints: Array<{ lessonCode: string; code: string; id: string }> =
      [];
    const takenKnowledgeCodes = new Set<string>();
    for (const lesson of [...(course.lessons ?? [])].sort(
      (a, b) => a.order - b.order,
    )) {
      const lessonId = randomUUID();
      lessonIdByCode.set(lesson.code, lessonId);
      await tx.lesson.create({
        data: {
          id: lessonId,
          courseId,
          code: lesson.code,
          sortOrder: lesson.order,
          localizations: {
            create: Object.entries(lesson.localized).map(([language, loc]) => {
              const { videoSegments, ...legacyFields } = importedVideoFields(loc, mediaKeyMap);
              return {
                language,
                title: loc.title,
                description: loc.description ?? null,
                ...legacyFields,
                ...(videoSegments ? {
                  videoSegments: { create: videoSegments.map((segment, sortOrder) => ({ ...segment, sortOrder })) },
                } : {}),
                textHtml: loc.text
                  ? bindImportedHeadings(loc.text.html, loc.text.learningPoints ?? [])
                  : null,
                textLearningPoints: (loc.text?.learningPoints ?? []) as unknown as Prisma.InputJsonValue,
              };
            }),
          },
        },
      });

      // 展品
      const exhibitIdByCode = new Map<string, string>();
      for (const ex of lesson.exhibits ?? []) {
        const exhibitId = await this.createExhibit(
          tx,
          courseId,
          lessonId,
          ex,
          mediaKeyMap,
          exhibitIdByCode.size + 1,
        );
        exhibitIdByCode.set(ex.code, exhibitId);
      }

      // 学习点 + 触发器
      for (const [language, loc] of Object.entries(lesson.localized)) {
        const videoLps = packageVideoLearningPoints(loc);
        const textLps = loc.text?.learningPoints ?? [];
        let order = 0;
        for (const lp of videoLps) {
          const createdLp = await tx.learningPoint.create({
            data: {
              lessonId,
              language,
              code: lp.code,
              title: lp.title,
              source: 'VIDEO',
              videoSegmentId: lp.segmentId,
              timeSeconds: lp.timeSeconds,
              sortOrder: order++,
            },
          });
          lpIdByKey.set(
            learningPointKey(lesson.code, language, 'VIDEO', lp.code),
            createdLp.id,
          );
        }
        for (const lp of textLps) {
          const createdLp = await tx.learningPoint.create({
            data: {
              lessonId,
              language,
              code: lp.code,
              title: lp.heading,
              source: 'TEXT',
              anchorHeading: lp.heading,
              sortOrder: order++,
            },
          });
          lpIdByKey.set(
            learningPointKey(lesson.code, language, 'TEXT', lp.code),
            createdLp.id,
          );
          textPoints.push({
            lessonCode: lesson.code,
            code: lp.code,
            id: createdLp.id,
          });
        }
        for (const trigger of packageVideoTriggers(loc)) {
          const exId = exhibitIdByCode.get(trigger.exhibitRef);
          if (exId) {
            await tx.exhibitTrigger.create({
              data: {
                lessonId,
                exhibitId: exId,
                language,
                videoSegmentId: trigger.segmentId,
                timeSeconds: trigger.timeSeconds,
                endTimeSeconds: trigger.endTimeSeconds ?? null,
              },
            });
          }
        }
      }

      // 推荐阅读
      for (const [language, readings] of Object.entries(
        lesson.recommendedReading ?? {},
      )) {
        let order = 0;
        for (const r of readings ?? []) {
          await tx.recommendedReading.create({
            data: {
              lessonId,
              language,
              type: r.type,
              title: r.title,
              author: r.author ?? null,
              whyRecommended: r.why ?? null,
              sortOrder: order++,
            },
          });
        }
      }

      const variants = { ...lesson.understandingByLanguage, [course.defaultContentLanguage]: lesson };
      let knowledgeSequence = 0;
      let applicationSequence = 0;
      const lessonNo = lessonNumber(lesson.code, lesson.order ?? 0);
      for (const [language, variant] of Object.entries(variants)) {
        const definition = importedUnderstanding(variant);
        for (const question of definition.questions) {
          let code = question.code;
          while (!code || takenKnowledgeCodes.has(code)) code = formatKnowledgeCode(lessonNo, ++knowledgeSequence);
          takenKnowledgeCodes.add(code);
          await tx.knowledgeQuestion.create({ data: { ...question, lessonId, courseId, language, code } });
        }
        if (definition.applicationTest) {
          await tx.applicationTest.create({ data: {
            ...definition.applicationTest, lessonId, courseId, language,
            code: formatApplicationCode(lessonNo, ++applicationSequence),
          } });
        }
      }
    }

    // 试用截止点按语言 + TEXT 学习点 code 解析；旧包的单值字段继续作为默认语言兼容。
    if (course.trial?.enabled) {
      for (const row of course.trial.lessons ?? []) {
        const lessonId = lessonIdByCode.get(row.lessonRef);
        if (!lessonId) continue;
        const cutoffs = resolvePackageTrialCutoffs(
          row,
          row.lessonRef,
          course.defaultContentLanguage,
          lpIdByKey,
          textPoints,
        );
        const status = cutoffs.hasUnresolvedTextCutoff
          ? 'RE_CONFIRM'
          : (row.status ?? 'READY');
        await tx.trialSetting.create({
          data: {
            courseId,
            lessonId,
            videoCutoffSeconds: cutoffs.defaultVideoCutoffSeconds,
            textCutoffLearningPointId: cutoffs.defaultTextCutoffLearningPointId,
            videoCutoffByLanguage: Object.keys(cutoffs.videoCutoffByLanguage)
              .length
              ? cutoffs.videoCutoffByLanguage
              : undefined,
            textCutoffByLanguage: Object.keys(cutoffs.textCutoffByLanguage)
              .length
              ? cutoffs.textCutoffByLanguage
              : undefined,
            status: status as never,
          },
        });
      }
    }

    // 价格随包带入；Stripe 由导入完成后在同一环境重新创建
    for (const [index, plan] of (course.pricing ?? []).entries()) {
      await tx.coursePlan.create({
        data: {
          id: randomUUID(),
          courseId,
          name: plan.name,
          scope: 'COURSE',
          scopeId: courseId,
          termMonths: plan.termMonths,
          device: 'WEB',
          amountMinor: plan.amountMinor,
          currency: (plan.currency || 'usd').toLowerCase(),
          stripeLookupKey: plan.lookupKey,
          sortOrder: index,
          active: true,
        },
      });
    }

    // 审计
    await tx.courseAuthoringActivity.create({
      data: {
        courseId,
        action: 'IMPORT',
        detail: {
          manifestFormat: manifest.formatVersion,
          packageId: manifest.packageId,
        },
      },
    });
  }

  private async createExhibit(
    tx: Prisma.TransactionClient,
    courseId: string,
    lessonId: string,
    ex: PackageExhibit,
    mediaKeyMap: Map<string, ImportedMediaMeta>,
    sortOrder: number,
  ): Promise<string> {
    const exhibitId = randomUUID();
    await tx.exhibit.create({
      data: {
        id: exhibitId,
        lessonId,
        courseId,
        sortOrder,
        code: ex.code,
        type: ex.type,
        mediaAssetId: ex.file
          ? (mediaKeyMap.get(ex.file)?.assetId ?? null)
          : null,
        thumbnailAssetId: ex.thumbnail
          ? (mediaKeyMap.get(ex.thumbnail)?.assetId ?? null)
          : null,
        sourceText: ex.source ?? null,
        localized: ex.localized,
      },
    });
    return exhibitId;
  }
}
