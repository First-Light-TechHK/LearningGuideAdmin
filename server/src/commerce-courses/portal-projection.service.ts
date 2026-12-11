import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  captureVersionSnapshot,
  isVersionSnapshot,
  snapshotCategoryId,
  snapshotUnderstanding,
  snapshotToCompletenessInput,
  type VersionSnapshot,
} from './version-snapshot';
import { CATEGORY_FIELDS, EXHIBIT_FIELDS } from './localized-fields';
import { parseLocalized, pickLocalized } from '../common/i18n/localized';
import { snapshotAssetIds } from './content-hash';
import { lessonVideoDuration } from './lesson-video-segments';
import { computeCompleteness } from './completeness';
import { previewTextThroughPoint } from './text-structure';

function videoContentId(...parts: string[]) {
  return 'video-' + createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

type SnapshotLesson = VersionSnapshot['course']['lessons'][number];

function titleMap(localizations: Array<{ language: string; title: string }>) {
  return Object.fromEntries(
    localizations
      .map(({ language, title }) => [language, title.trim()] as const)
      .filter(([, title]) => title.length > 0),
  );
}

function snapshotCoverAssetId(
  snapshot: VersionSnapshot,
  fallback: string | null | undefined,
): string | null {
  const course = snapshot?.course as unknown as
    Record<string, unknown> | undefined;
  if (course && Object.prototype.hasOwnProperty.call(course, 'coverAssetId')) {
    return typeof course.coverAssetId === 'string' ? course.coverAssetId : null;
  }
  return fallback ?? null;
}

/**
 * Portal v1 只读投影（设计文档 §22.2）：从 v2 数据重建 Portal 课程详情。
 *
 * P1b：线上内容来自 **live version 快照**，而不是工作区行。
 * 这样保存草稿不会提前改变 Portal，Publish 后才切换。
 */
function canProjectLiveStatus(status: string, enrolledAudience: boolean) {
  return status === 'ONLINE' || enrolledAudience && status === 'HIDDEN';
}

function learnerSnapshot(snapshot: VersionSnapshot): VersionSnapshot {
  let visible = snapshot.visibleStudyLessonIds;
  if (!Array.isArray(visible)) {
    // Legacy projections with a partial snapshot retain their existing shape.
    // A complete publishable snapshot carries enough information to reapply the Study gate.
    if (!snapshot.course.learningLanguages?.length || !snapshot.course.learningMode) return snapshot;
    const completeness = computeCompleteness(snapshotToCompletenessInput(snapshot, {
      trialEnabled: false,
      trialRows: [],
    }));
    if (!completeness.canPublish) return snapshot;
    visible = completeness.steps.content.lessons
      .filter((lesson) => lesson.studyComplete)
      .map((lesson) => lesson.lessonId);
  }
  const ids = new Set(visible);
  return {
    ...snapshot,
    course: { ...snapshot.course, lessons: snapshot.course.lessons.filter((lesson) => ids.has(lesson.id)) },
  };
}

@Injectable()
export class PortalProjectionService {
  constructor(private readonly prisma: PrismaService) {}

  async listCourses(limit = 50, pagination?: { afterId?: string; includeHidden?: boolean }) {
    const summaries: ReturnType<PortalProjectionService['toSummary']>[] = [];
    let cursor: string | undefined;
    while (summaries.length < limit) {
      const take = limit - summaries.length;
      const rows = await this.prisma.commerceCourse.findMany({
        where: {
          liveStatus: pagination?.includeHidden ? { in: ['ONLINE', 'HIDDEN'] } : 'ONLINE', liveVersionId: { not: null }, archivedAt: null,
          ...(pagination?.afterId ? { id: { gt: pagination.afterId } } : {}),
        },
        orderBy: pagination ? { id: 'asc' } : [{ updatedAt: 'desc' }, { id: 'desc' }],
        take,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      if (!rows.length) break;
      const versions = await this.prisma.courseVersion.findMany({
        where: { id: { in: rows.map(row => row.liveVersionId).filter((id): id is string => Boolean(id)) } },
        select: { id: true, courseId: true, snapshotData: true },
      });
      const byId = new Map(versions.map(version => [version.id, version]));
      const entries = rows.flatMap((row) => {
        const version = byId.get(row.liveVersionId ?? '');
        if (!version || version.courseId !== row.id) return [];
        const snapshot = version.snapshotData;
        if (!isVersionSnapshot(snapshot)) return [];
        return [{ row, snapshot: learnerSnapshot(snapshot) }];
      });
      const categoryIds = [
        ...new Set(
          entries
            .map(({ row, snapshot }) =>
              snapshotCategoryId(snapshot, row.categoryId),
            )
            .filter((id): id is string => Boolean(id)),
        ),
      ];
      const coverIds = [
        ...new Set(
          entries
            .map(({ row, snapshot }) =>
              snapshotCoverAssetId(snapshot, row.coverAssetId),
            )
            .filter((id): id is string => Boolean(id)),
        ),
      ];
      const [categories, covers] = await Promise.all([
        categoryIds.length
          ? this.prisma.courseCatalogueEntry.findMany({
              where: { id: { in: categoryIds } },
              select: { id: true, name: true, localized: true },
            })
          : [],
        coverIds.length
          ? this.prisma.courseMediaAsset.findMany({
              where: { id: { in: coverIds } },
              select: { id: true, courseId: true, storageKey: true },
            })
          : [],
      ]);
      const categoryById = new Map(
        categories.map((category) => [category.id, category]),
      );
      const coverByCourseAndId = new Map(
        covers.map((cover) => [`${cover.courseId}:${cover.id}`, cover]),
      );
      for (const { row, snapshot } of entries) {
        const categoryId = snapshotCategoryId(snapshot, row.categoryId);
        const coverAssetId = snapshotCoverAssetId(snapshot, row.coverAssetId);
        const category = categoryId
          ? (categoryById.get(categoryId) ?? null)
          : null;
        const cover = coverAssetId
          ? (coverByCourseAndId.get(`${row.id}:${coverAssetId}`) ?? null)
          : null;
        summaries.push(this.toSummary({ ...row, category, cover }, snapshot));
      }
      cursor = rows[rows.length - 1].id;
      if (rows.length < take) break;
    }
    return summaries;
  }

  async getCourseById(id: string, enrolledAudience = false) {
    const row = await this.prisma.commerceCourse.findUnique({
      where: { id },
      include: {
        trialRows: true,
        lessons: {
          select: {
            id: true,
            learningPoints: {
              where: { source: 'TEXT' },
              select: { id: true, language: true, code: true },
            },
          },
        },
        plans: {
          where: { active: true },
          orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        },
      },
    });
    if (
      !row ||
      !canProjectLiveStatus(row.liveStatus, enrolledAudience) ||
      row.archivedAt ||
      !row.liveVersionId
    )
      return null;
    const version = await this.prisma.courseVersion.findUnique({
      where: { id: row.liveVersionId },
      select: { courseId: true, snapshotData: true },
    });
    if (!version || version.courseId !== row.id) return null;
    const snapshot = version.snapshotData;
    if (!isVersionSnapshot(snapshot)) return null;
    const { category, cover } = await this.snapshotPresentation(
      row.id,
      snapshot,
      {
        categoryId: row.categoryId,
        coverAssetId: row.coverAssetId,
      },
    );
    return {
      ...this.toDetail({ ...row, category, cover }, learnerSnapshot(snapshot)),
      ...(row.liveStatus === 'HIDDEN' ? { liveStatus: 'HIDDEN' as const } : {}),
      publishedVersionId: row.liveVersionId,
    };
  }

  /** 预览投影：草稿或指定版本，仅在 Portal preview token 校验通过后调用。 */
  async getPreviewCourse(courseId: string, versionId?: string) {
    const row = await this.prisma.commerceCourse.findUnique({
      where: { id: courseId },
      include: {
        trialRows: true,
        lessons: {
          select: {
            id: true,
            learningPoints: {
              where: { source: 'TEXT' },
              select: { id: true, language: true, code: true },
            },
          },
        },
        plans: {
          where: { active: true },
          orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        },
      },
    });
    if (!row || row.archivedAt) return null;

    let snapshot: VersionSnapshot;
    let versionLabel: string | null = null;
    if (versionId) {
      const version = await this.prisma.courseVersion.findFirst({
        where: { id: versionId, courseId },
        select: { snapshotData: true, versionLabel: true },
      });
      if (!version) return null;
      if (!isVersionSnapshot(version.snapshotData)) return null;
      snapshot = version.snapshotData;
      versionLabel = version.versionLabel;
    } else {
      snapshot = await captureVersionSnapshot(this.prisma, courseId);
    }

    const { category, cover } = await this.snapshotPresentation(
      row.id,
      snapshot,
      {
        categoryId: row.categoryId,
        coverAssetId: row.coverAssetId,
      },
    );
    return {
      ...this.toDetail({ ...row, category, cover }, snapshot),
      preview: {
        source: versionId ? 'version' : 'draft',
        versionLabel,
      },
    };
  }

  async getCoverBytes(courseId: string, enrolledAudience = false) {
    const course = await this.prisma.commerceCourse.findUnique({
      where: { id: courseId },
      select: {
        liveStatus: true,
        archivedAt: true,
        liveVersionId: true,
        coverAssetId: true,
      },
    });
    if (
      !course ||
      !canProjectLiveStatus(course.liveStatus, enrolledAudience) ||
      course.archivedAt ||
      !course.liveVersionId
    )
      return null;
    const version = await this.prisma.courseVersion.findFirst({
      where: { id: course.liveVersionId, courseId },
      select: { snapshotData: true },
    });
    if (!version) return null;
    const snapshot = version.snapshotData;
    if (!isVersionSnapshot(snapshot)) return null;
    return this.snapshotCover(courseId, snapshot, course.coverAssetId);
  }

  async getMediaBytes(courseId: string, assetId: string, enrolledAudience = false) {
    const course = await this.prisma.commerceCourse.findUnique({
      where: { id: courseId },
      select: { liveStatus: true, archivedAt: true, liveVersionId: true },
    });
    if (!course || !canProjectLiveStatus(course.liveStatus, enrolledAudience) || course.archivedAt || !course.liveVersionId)
      return null;
    const live = await this.prisma.courseVersion.findFirst({
      where: { id: course.liveVersionId, courseId },
      select: { snapshotData: true },
    });
    const snapshot = live?.snapshotData;
    if (!isVersionSnapshot(snapshot) || !snapshotAssetIds(learnerSnapshot(snapshot)).includes(assetId)) return null;
    const asset = await this.prisma.courseMediaAsset.findFirst({
      where: { id: assetId, courseId },
      select: { storageKey: true, extension: true, size: true },
    });
    if (!asset) return null;
    return {
      storageKey: asset.storageKey,
      extension: asset.extension,
      size: asset.size,
    };
  }

  /** 预览媒体（草稿/指定版本）：只要课程未归档即可，不要求已 ONLINE。 */
  async getPreviewCoverBytes(courseId: string, versionId?: string) {
    const course = await this.prisma.commerceCourse.findUnique({
      where: { id: courseId },
      select: { archivedAt: true, coverAssetId: true },
    });
    if (!course || course.archivedAt) return null;

    if (versionId) {
      const version = await this.prisma.courseVersion.findFirst({
        where: { id: versionId, courseId },
        select: { snapshotData: true },
      });
      if (!version) return null;
      const snapshot = version.snapshotData;
      if (!isVersionSnapshot(snapshot)) return null;
      return this.snapshotCover(courseId, snapshot, course.coverAssetId);
    }

    return course.coverAssetId
      ? this.coverById(courseId, course.coverAssetId)
      : null;
  }

  async getPreviewMediaBytes(courseId: string, assetId: string, versionId?: string) {
    const course = await this.prisma.commerceCourse.findUnique({
      where: { id: courseId },
      select: { archivedAt: true },
    });
    if (!course || course.archivedAt) return null;
    if (versionId) {
      const version = await this.prisma.courseVersion.findFirst({
        where: { id: versionId, courseId },
        select: { snapshotData: true },
      });
      const snapshot = version?.snapshotData;
      if (!isVersionSnapshot(snapshot) || !snapshotAssetIds(snapshot).includes(assetId)) return null;
    }
    const asset = await this.prisma.courseMediaAsset.findFirst({
      where: { id: assetId, courseId },
      select: { storageKey: true, extension: true, size: true },
    });
    if (!asset) return null;
    return {
      storageKey: asset.storageKey,
      extension: asset.extension,
      size: asset.size,
    };
  }

  private async snapshotPresentation(
    courseId: string,
    snapshot: VersionSnapshot,
    fallback: { categoryId: string | null; coverAssetId: string | null },
  ) {
    const categoryId = snapshotCategoryId(snapshot, fallback.categoryId);
    const [category, cover] = await Promise.all([
      categoryId
        ? this.prisma.courseCatalogueEntry.findUnique({
            where: { id: categoryId },
            select: { id: true, name: true, localized: true },
          })
        : null,
      this.snapshotCover(courseId, snapshot, fallback.coverAssetId),
    ]);
    return { category, cover };
  }

  private async snapshotCover(
    courseId: string,
    snapshot: VersionSnapshot,
    fallback?: string | null,
  ) {
    const coverAssetId = snapshotCoverAssetId(snapshot, fallback);
    return coverAssetId ? this.coverById(courseId, coverAssetId) : null;
  }

  private async coverById(courseId: string, assetId: string) {
    return this.prisma.courseMediaAsset.findFirst({
      where: { id: assetId, courseId },
      select: { storageKey: true, extension: true, size: true },
    });
  }

  private toSummary(
    row: {
      liveStatus?: string;
      id: string;
      slug: string;
      code: string;
      categoryId: string | null;
      coverAssetId: string | null;
      subtitle: string | null;
      level: string | null;
      tags: unknown;
      referencePrice: number | null;
      discount: number | null;
      category: { name: string; localized: unknown } | null;
      liveVersionId: string | null;
      cover: { storageKey: string } | null;
    },
    snapshot: VersionSnapshot,
  ) {
    const loc = this.pickLocalization(
      snapshot.course.localizations,
      snapshot.course.defaultContentLanguage,
    );
    const lessons = snapshot.course.lessons;
    return {
      id: row.id,
      ...(row.liveStatus === 'HIDDEN' ? { liveStatus: 'HIDDEN' as const } : {}),
      slug: snapshot.course.slug ?? row.slug,
      code: snapshot.course.code ?? row.code,
      title: loc?.title ?? row.slug,
      publishedVersionId: row.liveVersionId,
      titlesByLanguage: titleMap(snapshot.course.localizations),
      subtitle: row.subtitle ?? null,
      shortDescription: loc?.shortDescription ?? null,
      description: loc?.overview ?? null,
      category: row.category?.name ?? null,
      categoryLocalized: parseLocalized(
        row.category?.localized,
        CATEGORY_FIELDS,
      ),
      level: row.level ?? null,
      tags: row.tags ?? [],
      referencePrice: row.referencePrice ?? 0,
      discount: row.discount ?? 0,
      coverUrl: row.cover ? `/api/portal/v1/media/${row.id}/cover` : null,
      lessonCount: lessons.length,
      totalDurationSeconds: this.totalDuration(
        lessons,
        snapshot.course.defaultContentLanguage,
      ),
      learningMode: snapshot.course.learningMode ?? null,
      learningLanguages: snapshot.course.learningLanguages ?? [],
    };
  }

  private toDetail(
    row: {
      id: string;
      slug: string;
      code: string;
      subtitle: string | null;
      level: string | null;
      tags: unknown;
      referencePrice: number | null;
      discount: number | null;
      category: { name: string; localized: unknown } | null;
      cover: { storageKey: string } | null;
      trialEnabled: boolean;
      lessons?: Array<{ id: string; learningPoints: Array<{ id: string; language: string; code: string }> }>;
      trialRows: Array<{
        lessonId: string;
        status: string;
        videoCutoffSeconds?: number | null;
        textCutoffLearningPointId?: string | null;
        confirmedTextCutoffCode?: string | null;
        videoCutoffByLanguage?: unknown;
        textCutoffByLanguage?: unknown;
      }>;
      plans: Array<{
        id: string;
        name: string;
        termMonths: number;
        amountMinor: number;
        currency: string;
        stripeLookupKey: string | null;
        trialEligible: boolean;
      }>;
    },
    snapshot: VersionSnapshot,
    media?: { coverUrl: string | null; assetUrl: (assetId: string) => string },
  ) {
    void media;
    const loc = this.pickLocalization(
      snapshot.course.localizations,
      snapshot.course.defaultContentLanguage,
    );
    const publicLessonIds = new Set(
      row.trialRows
        .filter((trial) => row.trialEnabled && trial.status === 'READY')
        .map((trial) => trial.lessonId),
    );
    const trialRowByLesson = new Map(
      row.trialRows.map((trial) => [trial.lessonId, trial]),
    );
    const lessons = [...snapshot.course.lessons].sort(
      (a, b) => a.sortOrder - b.sortOrder,
    );
    return {
      id: row.id,
      slug: snapshot.course.slug ?? row.slug,
      code: snapshot.course.code ?? row.code,
      title: loc?.title ?? row.slug,
      titlesByLanguage: titleMap(snapshot.course.localizations),
      subtitle: row.subtitle ?? null,
      shortDescription: loc?.shortDescription ?? null,
      description: loc?.overview ?? null,
      category: row.category?.name ?? null,
      categoryLocalized: parseLocalized(
        row.category?.localized,
        CATEGORY_FIELDS,
      ),
      level: row.level ?? null,
      tags: row.tags ?? [],
      referencePrice: row.referencePrice ?? 0,
      discount: row.discount ?? 0,
      coverUrl: row.cover ? `/api/portal/v1/media/${row.id}/cover` : null,
      learningMode: snapshot.course.learningMode,
      learningLanguages: snapshot.course.learningLanguages ?? [],
      defaultContentLanguage: snapshot.course.defaultContentLanguage,
      whatYouLearn: loc?.whatYouLearn ?? [],
      provides: this.normalizeProvides(loc?.provides),
      detailByLanguage: Object.fromEntries(
        snapshot.course.localizations.map((entry) => [entry.language, this.localizedDetail(entry)]),
      ),
      lessonCount: lessons.length,
      totalDurationSeconds: this.totalDuration(
        lessons,
        snapshot.course.defaultContentLanguage,
      ),
      trial: {
        enabled: row.trialEnabled,
        lessonIds: [...publicLessonIds],
      },
      plans: row.plans.map((plan) => ({
        id: plan.id,
        name: plan.name,
        termMonths: plan.termMonths,
        amountMinor: plan.amountMinor,
        currency: plan.currency,
        lookupKey: plan.stripeLookupKey,
        trialEligible: plan.trialEligible,
      })),
      sections: [
        {
          id: 'all',
          title: 'Lessons',
          lessons: lessons.map((lesson) => {
            const lessonLoc = this.pickLocalization(
              lesson.localizations,
              snapshot.course.defaultContentLanguage,
            );
            const trialRow = trialRowByLesson.get(lesson.id);
            const isPublic = publicLessonIds.has(lesson.id);
            const defaultLanguage = snapshot.course.defaultContentLanguage;
            const draftPoints = row.lessons?.find((item) => item.id === lesson.id)?.learningPoints ?? [];
            const textCutoff = (language: string) => {
              const configured = trialRow?.textCutoffByLanguage as Record<string, string | null> | undefined;
              const id = !isPublic ? null : configured && Object.prototype.hasOwnProperty.call(configured, language)
                ? configured[language]
                : language === defaultLanguage ? trialRow?.textCutoffLearningPointId ?? null : null;
              const confirmedCode = language === defaultLanguage && id === trialRow?.textCutoffLearningPointId
                ? trialRow?.confirmedTextCutoffCode
                : null;
              const code = id
                ? confirmedCode ?? draftPoints.find((point) => point.id === id && point.language === language)?.code ?? null
                : null;
              return { id, code };
            };
            const defaultTextCutoff = textCutoff(lessonLoc?.language ?? defaultLanguage);
            const requestedLanguages = snapshot.course.learningLanguages?.length
              ? new Set(snapshot.course.learningLanguages)
              : new Set(lesson.localizations.map((localized) => localized.language));
            const mediaByLanguage = Object.fromEntries(
              lesson.localizations.filter((localized) => requestedLanguages.has(localized.language)).map((localized) => {
                const language = localized.language;
                const cutoff = textCutoff(language);
                return [
                  language,
                  {
                    summary: localized.description ?? null,
                    durationSeconds: lessonVideoDuration(lesson.id, language, localized),
                    contents: this.rebuildContents(
                      lesson,
                      snapshot,
                      row.id,
                      language,
                      isPublic ? cutoff.code : undefined,
                    ),
                    videoCutoffSeconds: isPublic
                      ? this.cutoffForLanguage(
                          trialRow?.videoCutoffByLanguage,
                          trialRow?.videoCutoffSeconds ?? null,
                          language,
                          snapshot.course.defaultContentLanguage,
                        )
                      : null,
                    textCutoffLearningPointId: cutoff.id,
                    textCutoffCode: cutoff.code,
                  },
                ];
              }),
            );
            const assessmentByLanguage = Object.fromEntries([...requestedLanguages].map(language => {
              const definition = snapshotUnderstanding(lesson, language, snapshot.course.defaultContentLanguage);
              const questions = definition.questions.filter(question => question.enabled)
                .map(({ code, question, referenceAnswer }) => ({ id: code, prompt: question, referenceAnswer: referenceAnswer ?? '' }));
              const application = definition.applicationTest?.enabled
                ? { id: lesson.code, paragraphs: [definition.applicationTest.scenario], reference: [definition.applicationTest.referenceAnswer ?? ''] }
                : null;
              return [language, { knowledge: questions, application }];
            }));
            const hasAuthoredAssessments = Object.values(assessmentByLanguage).some(definition =>
              definition.knowledge.length || definition.application);
            return {
              id: lesson.id,
              ...(hasAuthoredAssessments ? { assessmentByLanguage } : {}),
              title: lessonLoc?.title ?? lesson.code,
              titlesByLanguage: titleMap(lesson.localizations),
              summary: lessonLoc?.description ?? null,
              durationSeconds: lessonVideoDuration(lesson.id, lessonLoc?.language ?? '', lessonLoc),
              isPublic,
              // 试看截止点：正式 Portal 与 Admin 预览、学员视角预览共用同一份规则
              // （视频按秒、文本按截止 LP），避免三处各写一套。
              trial: isPublic
                ? {
                    videoCutoffSeconds: this.cutoffForLanguage(
                      trialRow?.videoCutoffByLanguage,
                      trialRow?.videoCutoffSeconds ?? null,
                      lessonLoc?.language,
                      snapshot.course.defaultContentLanguage,
                    ),
                    textCutoffLearningPointId: defaultTextCutoff.id,
                    textCutoffCode: defaultTextCutoff.code,
                  }
                : null,
              contents: this.rebuildContents(
                lesson, snapshot, row.id, defaultLanguage,
                isPublic ? defaultTextCutoff.code : undefined,
              ),
              mediaByLanguage,
            };
          }),
        },
      ],
    };
  }

  private rebuildContents(
    lesson: SnapshotLesson,
    snapshot: VersionSnapshot,
    courseId: string,
    language = snapshot.course.defaultContentLanguage,
    textCutoffCode?: string | null,
  ) {
    const loc = this.pickLocalization(
      lesson.localizations,
      language,
    );
    const contents: unknown[] = [];
    if (loc?.videoSegments?.length) {
      let offsetSeconds = 0;
      const firstSegmentId = loc.videoSegments[0].id;
      const isLegacyDefault = language === snapshot.course.defaultContentLanguage;
      const exhibitByCode = new Map(lesson.exhibits.map((exhibit) => [exhibit.code, exhibit]));
      for (const [index, segment] of loc.videoSegments.entries()) {
        const legacySegment = isLegacyDefault && segment.id.startsWith('legacy:');
        const rootId = legacySegment
          ? `${lesson.code}-video`
          : videoContentId(lesson.id, language, segment.id);
        const nodes = legacySegment ? this.buildVideoNodes(lesson, loc.language, courseId, segment.id, firstSegmentId) : (lesson.triggers ?? []).flatMap((trigger, triggerIndex) => {
          if (trigger.language !== loc.language || (trigger.videoSegmentId ?? firstSegmentId) !== segment.id ||
            trigger.timeSeconds === null || !trigger.exhibitCode) return [];
          const exhibit = exhibitByCode.get(trigger.exhibitCode);
          return exhibit ? [{
            id: videoContentId(rootId, exhibit.code, String(triggerIndex)),
            title: pickLocalized(parseLocalized(exhibit.localized, EXHIBIT_FIELDS), 'title', loc.language, exhibit.code),
            type: this.mapExhibitType(exhibit.type),
            url: exhibit.mediaAssetId ? this.mediaUrl(courseId, exhibit.mediaAssetId) : undefined,
            triggerTime: trigger.timeSeconds,
          }] : [];
        });
        const base = {
          id: rootId, type: 'video', title: '', mode: 'lecture',
          url: this.mediaUrl(courseId, segment.assetId), nodes,
          videoSegment: { id: segment.id, index, offsetSeconds, durationSeconds: segment.durationSeconds },
        };
        contents.push(base);
        const segmentPoints = lesson.learningPoints.filter((point) => point.language === loc.language && point.source === 'VIDEO' &&
          (point.videoSegmentId ?? firstSegmentId) === segment.id && point.timeSeconds !== null);
        if (segmentPoints.length > 0) {
          // Keep the established learner bookmark IDs and exhibit grouping for
          // old single-video lessons as they move to the segment projection.
          const videoPoints = [...segmentPoints].sort((a, b) =>
            (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || (a.timeSeconds ?? 0) - (b.timeSeconds ?? 0));
          const starts = videoPoints.map((point) => Math.max(0, Math.round(point.timeSeconds ?? 0)));
          const buckets: Array<typeof nodes> = videoPoints.map(() => []);
          const orderedIndices = videoPoints.map((_, pointIndex) => pointIndex)
            .sort((a, b) => starts[a] - starts[b] || a - b);
          for (const node of nodes) {
            let targetIndex = orderedIndices[0];
            for (const pointIndex of orderedIndices) {
              if (starts[pointIndex] <= node.triggerTime) targetIndex = pointIndex;
            }
            buckets[targetIndex].push(node);
          }
          const usedIds = new Set<string>();
          for (const [pointIndex, point] of videoPoints.entries()) {
            const codePart = point.code.replace(/[^a-zA-Z0-9_-]/g, '') || `V${pointIndex + 1}`;
            const pointId = legacySegment ? `${lesson.code}-video-${codePart}` : videoContentId(rootId, point.code);
            let id = pointId;
            let suffix = 2;
            while (usedIds.has(id)) id = `${pointId}-${suffix++}`;
            usedIds.add(id);
            contents.push({ ...base, id, title: point.title?.trim() || loc.title || lesson.code, startSeconds: starts[pointIndex], nodes: buckets[pointIndex] });
          }
        }
        offsetSeconds += segment.durationSeconds ?? 0;
      }
    } else if (loc?.videoAssetId) {
      const videoUrl = this.mediaUrl(courseId, loc.videoAssetId);
      const nodes = this.buildVideoNodes(lesson, loc.language, courseId);
      const videoPoints = [...(lesson.learningPoints ?? [])]
        .filter((lp) => lp.source === 'VIDEO' && lp.language === loc.language)
        .sort(
          (a, b) =>
            (a.sortOrder ?? 0) - (b.sortOrder ?? 0) ||
            (a.timeSeconds ?? 0) - (b.timeSeconds ?? 0),
        );
      if (videoPoints.length > 0) {
        const starts = videoPoints.map((lp) =>
          Math.max(0, Math.round(lp.timeSeconds ?? 0)),
        );
        const buckets: Array<typeof nodes> = videoPoints.map(() => []);
        const orderedIndices = videoPoints
          .map((_, index) => index)
          .sort((a, b) => starts[a] - starts[b] || a - b);
        for (const node of nodes) {
          let targetIndex = orderedIndices[0];
          for (const index of orderedIndices) {
            if (starts[index] <= node.triggerTime) targetIndex = index;
          }
          buckets[targetIndex].push(node);
        }
        const usedIds = new Set<string>();
        for (const [index, lp] of videoPoints.entries()) {
          const codePart =
            lp.code.replace(/[^a-zA-Z0-9_-]/g, '') || `V${index + 1}`;
          let id = `${lesson.code}-video-${codePart}`;
          let suffix = 2;
          while (usedIds.has(id)) {
            id = `${lesson.code}-video-${codePart}-${suffix++}`;
          }
          usedIds.add(id);
          contents.push({
            id,
            title: lp.title?.trim() || loc.title || lesson.code,
            type: 'video',
            mode: 'lecture',
            url: videoUrl,
            startSeconds: starts[index],
            nodes: buckets[index],
          });
        }
      } else {
        contents.push({
          id: `${lesson.code}-video`,
          title: loc.title || lesson.code,
          type: 'video',
          mode: 'lecture',
          url: videoUrl,
          nodes,
        });
      }
    }
    if (loc?.textHtml) {
      contents.push({
        id: `${lesson.code}-text`,
        title: loc.title || lesson.code,
        type: 'text',
        mode: 'lecture',
        html: loc.textHtml,
        ...(textCutoffCode !== undefined ? {
          previewHtml: previewTextThroughPoint(loc.textHtml, textCutoffCode, (lesson.learningPoints ?? [])
            .filter((point) => point.source === 'TEXT' && point.language === loc.language)),
        } : {}),
        nodes: [],
      });
    }
    return contents;
  }

  private buildVideoNodes(
    lesson: SnapshotLesson,
    language: string,
    courseId: string,
    videoSegmentId?: string,
    defaultVideoSegmentId?: string,
  ) {
    const usedIds = new Set<string>();
    const uniqueId = (base: string) => {
      const clean = base.replace(/[^a-zA-Z0-9_-]/g, '') || 'exhibit';
      let id = clean;
      let suffix = 2;
      while (usedIds.has(id)) id = `${clean}-${suffix++}`;
      usedIds.add(id);
      return id;
    };
    const nodes: Array<{
      id: string;
      title: string;
      type: string;
      url?: string;
      triggerTime: number;
    }> = [];
    for (const exhibit of lesson.exhibits) {
      const localized = parseLocalized(exhibit.localized, EXHIBIT_FIELDS);
      const title = pickLocalized(localized, 'title', language, exhibit.code);
      const allTriggers = lesson.triggers.filter(
        (entry) =>
          entry.exhibitCode === exhibit.code && entry.language === language,
      );
      const triggers = videoSegmentId
        ? allTriggers.filter((entry) => (entry.videoSegmentId ?? defaultVideoSegmentId) === videoSegmentId)
        : allTriggers;
      const url = exhibit.mediaAssetId
        ? this.mediaUrl(courseId, exhibit.mediaAssetId)
        : undefined;
      const type = this.mapExhibitType(exhibit.type);
      if (triggers.length > 0) {
        for (const trigger of triggers) {
          nodes.push({
            id: uniqueId(exhibit.code),
            title,
            type,
            url,
            triggerTime: Math.max(0, trigger.timeSeconds ?? 0),
          });
        }
      } else if (allTriggers.length === 0) {
        nodes.push({
          id: uniqueId(exhibit.code),
          title,
          type,
          url,
          triggerTime: 0,
        });
      }
    }
    return nodes;
  }

  private localizedDetail(localization: VersionSnapshot['course']['localizations'][number]) {
    return {
      shortDescription: localization.shortDescription ?? null,
      overview: localization.overview ?? null,
      whatYouLearn: localization.whatYouLearn ?? [],
      provides: this.normalizeProvides(localization.provides),
    };
  }

  /**
   * 规范化「本课程提供」输出（契约 `Portal_Projection_API.md`）：
   * 兼容数据库里按 `string[]` 或 `{ type?, key?, title?, text? }[]` 存储的条目，
   * 统一输出 `{ type?, title }[]` 供 Portal 展示。
   */
  private normalizeProvides(
    raw: unknown,
  ): Array<{ type?: string; title: string }> {
    if (!Array.isArray(raw)) return [];
    const items: Array<{ type?: string; title: string }> = [];
    for (const entry of raw) {
      if (typeof entry === 'string') {
        const title = entry.trim();
        if (title) items.push({ title });
        continue;
      }
      if (!entry || typeof entry !== 'object') continue;
      const record = entry as {
        type?: unknown;
        key?: unknown;
        title?: unknown;
        text?: unknown;
      };
      const title =
        typeof record.title === 'string'
          ? record.title.trim()
          : typeof record.text === 'string'
            ? record.text.trim()
            : '';
      if (!title) continue;
      const type =
        typeof record.type === 'string' && record.type.trim()
          ? record.type.trim()
          : typeof record.key === 'string' && record.key.trim()
            ? record.key.trim()
            : undefined;
      items.push(type ? { type, title } : { title });
    }
    return items;
  }

  private mediaUrl(courseId: string, assetId: string): string {
    return `/api/portal/v1/media/${courseId}/assets/${assetId}`;
  }

  /** 按语言取视频截止秒数，缺省回退到单语言字段。 */
  private cutoffForLanguage(
    byLanguage: unknown,
    fallback: number | null,
    language: string | undefined,
    defaultLanguage: string | undefined,
  ): number | null {
    if (byLanguage && typeof byLanguage === 'object') {
      const map = byLanguage as Record<string, unknown>;
      const value = language ? map[language] : undefined;
      if (typeof value === 'number') return value;
      if (value === null) return null;
      if (language !== defaultLanguage) return null;
    }
    return language === defaultLanguage ? fallback : null;
  }

  private pickLocalization<T extends { language: string }>(
    entries: T[] | undefined,
    language: string | undefined,
  ): T | undefined {
    if (!entries?.length) return undefined;
    return entries.find((entry) => entry.language === language) ?? entries[0];
  }

  private totalDuration(
    lessons: SnapshotLesson[],
    language: string | undefined,
  ): number {
    return lessons.reduce((sum, lesson) => {
      const loc = this.pickLocalization(lesson.localizations, language);
      return sum + (loc ? lessonVideoDuration(lesson.id, loc.language, loc) ?? 0 : 0);
    }, 0);
  }

  private mapExhibitType(type: string): string {
    if (type === 'IMAGE') return 'image';
    if (type === 'VIDEO') return 'video';
    if (type === 'MODEL3D') return 'model3d';
    return 'image';
  }
}
