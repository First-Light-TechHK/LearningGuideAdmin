import { professorCredit } from './course-credits';
import { applicationQuestions } from './application-questions';
import { createHash } from 'node:crypto';
import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  captureVersionSnapshot,
  isVersionSnapshot,
  snapshotCategoryId,
  snapshotUnderstanding,
  type VersionSnapshot,
} from './version-snapshot';
import { CATEGORY_FIELDS, EXHIBIT_FIELDS } from './localized-fields';
import { parseLocalized } from '../common/i18n/localized';
import { snapshotAssetIds } from './content-hash';
import { lessonVideoDuration } from './lesson-video-segments';
import { lessonProjection } from './lesson-projection';
import { customLessonNumberingEnabled, effectiveLessonNumber } from './lesson-numbering';
import { learnerSnapshot } from './published-applications';

type SnapshotLesson = VersionSnapshot['course']['lessons'][number];

// Older imports can contain control characters that invalidate the entire
// learner payload. Clean only the exhibit display copy, never the snapshot
// used by the editor, package export or publication checks.
function withReadableExhibits(lesson: SnapshotLesson): SnapshotLesson {
  if (!lesson.exhibits?.length) return lesson;
  const clean = (text: string) =>
    text.replace(/\p{Cc}/gu, (char) =>
      char.charCodeAt(0) < 32 && !'\n\r\t'.includes(char) ? ' ' : char,
    );
  const exhibits = lesson.exhibits.map((entry) => {
    const localized = parseLocalized(entry.localized, EXHIBIT_FIELDS);
    for (const fields of Object.values(localized)) {
      if (fields.title) fields.title = clean(fields.title);
      if (fields.description) fields.description = clean(fields.description);
    }
    const sourceText = entry.sourceText ? clean(entry.sourceText) : entry.sourceText;
    return { ...entry, localized, sourceText };
  });
  return { ...lesson, exhibits };
}

function titleMap(localizations: Array<{ language: string; title: string }>) {
  return Object.fromEntries(
    localizations
      .map(({ language, title }) => [language, typeof title === 'string' ? title.trim() : ''] as const)
      .filter(([, title]) => title.length > 0),
  );
}

function summaryMap(localizations: Array<{ language: string; description: string | null }>) {
  return Object.fromEntries(
    localizations
      .map(({ language, description }) => [language, typeof description === 'string' ? description.trim() : ''] as const)
      .filter(([, summary]) => summary.length > 0),
  );
}

function readableTitle(loc: { title: string } | undefined, entries: Array<{ title: string }>, fallback: string) {
  return (typeof loc?.title === 'string' && loc.title.trim()) ||
    entries.find(entry => typeof entry?.title === 'string' && entry.title.trim())?.title.trim() || fallback;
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

@Injectable()
export class PortalProjectionService {
  private readonly logger = new Logger(PortalProjectionService.name);
  constructor(private readonly prisma: PrismaService) {}

  private async optionalCovers(ids: string[]) {
    if (!ids.length) return [];
    return this.optionalCoverRead(
      () => this.prisma.courseMediaAsset.findMany({
        where: { id: { in: ids } },
        select: { id: true, courseId: true, storageKey: true },
      }),
      [],
    );
  }

  private async optionalCoverRead<T>(load: () => Promise<T>, fallback: T): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        load(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('cover timeout')), 1500);
        }),
      ]);
    } catch {
      this.logger.warn('Course cover decoration unavailable');
      return fallback;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async listCourseSnapshot(limit = 50, pagination: { afterId?: string; includeHidden?: boolean } = {}) {
    const rows = await this.prisma.commerceCourse.findMany({
      where: {
        liveStatus: pagination.includeHidden ? { in: ['ONLINE', 'HIDDEN'] } : 'ONLINE',
        archivedAt: null,
        ...(pagination.afterId ? { id: { gt: pagination.afterId } } : {}),
      },
      orderBy: { id: 'asc' }, take: limit,
    });
    const versions = rows.length ? await this.prisma.courseVersion.findMany({
      where: { id: { in: rows.map(row => row.liveVersionId).filter((id): id is string => Boolean(id)) } },
      select: { id: true, courseId: true, snapshotData: true },
    }) : [];
    const byId = new Map(versions.map(version => [version.id, version]));
    const unavailableIds: string[] = [];
    const entries: Array<{ row: typeof rows[number]; snapshot: VersionSnapshot }> = [];
    for (const row of rows) {
      const version = byId.get(row.liveVersionId ?? '');
      if (!version || version.courseId !== row.id || !isVersionSnapshot(version.snapshotData)) {
        unavailableIds.push(row.id);
        continue;
      }
      entries.push({ row, snapshot: version.snapshotData });
    }
    const categoryIds = [...new Set(entries.map(({ row, snapshot }) => snapshotCategoryId(snapshot, row.categoryId)).filter((id): id is string => Boolean(id)))];
    const coverIds = [...new Set(entries.map(({ row, snapshot }) => snapshotCoverAssetId(snapshot, row.coverAssetId)).filter((id): id is string => Boolean(id)))];
    const [categories, covers] = await Promise.all([
      categoryIds.length ? this.prisma.courseCatalogueEntry.findMany({
        where: { id: { in: categoryIds } }, select: { id: true, name: true, localized: true },
      }) : [],
      this.optionalCovers(coverIds),
    ]);
    const categoryById = new Map(categories.map(category => [category.id, category]));
    const coverById = new Map(covers.map(cover => [`${cover.courseId}:${cover.id}`, cover]));
    const courses = [];
    for (const { row, snapshot } of entries) {
      const categoryId = snapshotCategoryId(snapshot, row.categoryId);
      const coverId = snapshotCoverAssetId(snapshot, row.coverAssetId);
      if (categoryId && !categoryById.has(categoryId)) {
        unavailableIds.push(row.id);
        continue;
      }
      try {
        courses.push(this.toSummary({
          ...row, category: categoryId ? categoryById.get(categoryId) ?? null : null,
          cover: coverId ? coverById.get(`${row.id}:${coverId}`) ?? null : null,
        }, learnerSnapshot(snapshot)));
      } catch {
        unavailableIds.push(row.id);
        this.logger.warn('Course snapshot projection unavailable');
      }
    }
    return {
      courses, completeness: unavailableIds.length ? 'partial' as const : 'complete' as const,
      unavailableIds, nextAfterId: rows.length === limit ? rows[rows.length - 1].id : null,
    };
  }

  async listCourses(limit = 50, pagination?: { afterId?: string; includeHidden?: boolean }) {
    const summaries: ReturnType<PortalProjectionService['toSummary']>[] = [];
    let cursor: string | undefined;
    while (summaries.length < limit) {
      const take = limit - summaries.length;
      const rows = await this.prisma.commerceCourse.findMany({
        where: {
          liveStatus: pagination?.includeHidden ? { in: ['ONLINE', 'HIDDEN'] } : 'ONLINE', archivedAt: null,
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
        if (!version || version.courseId !== row.id) throw new ServiceUnavailableException('Course snapshot unavailable');
        const snapshot = version.snapshotData;
        if (!isVersionSnapshot(snapshot)) throw new ServiceUnavailableException('Course snapshot unavailable');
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
        this.optionalCovers(coverIds),
      ]);
      const categoryById = new Map(
        categories.map((category) => [category.id, category]),
      );
      const coverByCourseAndId = new Map(
        covers.map((cover) => [`${cover.courseId}:${cover.id}`, cover]),
      );
      for (const { row, snapshot } of entries) {
        const categoryId = snapshotCategoryId(snapshot, row.categoryId);
        if (categoryId && !categoryById.has(categoryId)) throw new ServiceUnavailableException('Course category unavailable');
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
      row.archivedAt
    )
      return null;
    if (!row.liveVersionId) throw new ServiceUnavailableException('Course snapshot unavailable');
    const version = await this.prisma.courseVersion.findUnique({
      where: { id: row.liveVersionId },
      select: { courseId: true, snapshotData: true },
    });
    if (!version || version.courseId !== row.id) throw new ServiceUnavailableException('Course snapshot unavailable');
    const snapshot = version.snapshotData;
    if (!isVersionSnapshot(snapshot)) throw new ServiceUnavailableException('Course snapshot unavailable');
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
    if (!isVersionSnapshot(snapshot) || !snapshotAssetIds(learnerSnapshot(snapshot), courseId).includes(assetId)) return null;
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
      if (!isVersionSnapshot(snapshot) || !snapshotAssetIds(snapshot, courseId).includes(assetId)) return null;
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
    if (!coverAssetId) return null;
    return this.optionalCoverRead(() => this.coverById(courseId, coverAssetId), null);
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
      title: readableTitle(loc, snapshot.course.localizations, row.slug),
      publishedVersionId: row.liveVersionId,
      titlesByLanguage: titleMap(snapshot.course.localizations),
      shortDescriptionsByLanguage: Object.fromEntries(snapshot.course.localizations
        .map(loc => [loc.language, loc.shortDescription ?? ''])),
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
    const lessons = snapshot.course.lessons.map(withReadableExhibits).sort(
      (a, b) => a.sortOrder - b.sortOrder,
    );
    return {
      id: row.id,
      slug: snapshot.course.slug ?? row.slug,
      code: snapshot.course.code ?? row.code,
      title: readableTitle(loc, snapshot.course.localizations, row.slug),
      titlesByLanguage: titleMap(snapshot.course.localizations),
      shortDescriptionsByLanguage: Object.fromEntries(snapshot.course.localizations
        .map(loc => [loc.language, loc.shortDescription ?? ''])),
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
              const stable = trialRow && 'cutoffs' in trialRow
                ? trialRow.cutoffs as Record<string, { textLpCode?: string | null }> | null : null;
              if (stable?.[language] && Object.prototype.hasOwnProperty.call(stable[language], 'textLpCode')) {
                const requested = isPublic ? stable[language].textLpCode ?? null : null;
                const points = lesson.learningPoints.filter(point => point.source === 'TEXT' && point.language === language && point.code === requested);
                const code = points.length === 1 ? requested : null;
                const matches = code ? draftPoints.filter(point => point.language === language && point.code === code) : [];
                return { id: matches.length === 1 ? matches[0].id : null, code };
              }
              const configured = trialRow?.textCutoffByLanguage as Record<string, string | null> | undefined;
              const id = !isPublic ? null : configured && Object.prototype.hasOwnProperty.call(configured, language)
                ? configured[language]
                : language === defaultLanguage ? trialRow?.textCutoffLearningPointId ?? null : null;
              const confirmedCode = language === defaultLanguage
                ? trialRow?.confirmedTextCutoffCode
                : null;
              const code = id
                ? confirmedCode ?? draftPoints.find((point) => point.id === id && point.language === language)?.code ?? null
                : null;
              const matches = lesson.learningPoints.filter(point => point.source === 'TEXT' && point.language === language && point.code === code);
              return { id: matches.length === 1 ? id : null, code: matches.length === 1 ? code : null };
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
                    resources: lessonProjection.resources(lesson, language, row.id),
                    durationSeconds: lessonVideoDuration(lesson.id, language, localized),
                    contents: lessonProjection.rebuildContents(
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
            const assessmentByLanguage = Object.fromEntries(
              [...requestedLanguages].map((language) => {
                const definition = snapshotUnderstanding(
                  lesson,
                  language,
                  snapshot.course.defaultContentLanguage,
                );
                const questions = definition.questions
                  .filter((question) => question.enabled)
                  .map(({ code, question, referenceAnswer }) => ({
                    id: code,
                    prompt: question,
                    referenceAnswer: referenceAnswer ?? '',
                  }));
                const rows = definition.applicationTest?.enabled ? applicationQuestions(definition.applicationTest) : [];
                const valid = rows.length > 0 && rows.every(q => q.id && q.question.trim() && q.referenceAnswer.trim());
                const application = valid ? {
                  id: lesson.code,
                  paragraphs: [rows[0].question],
                  reference: [rows[0].referenceAnswer],
                  ...(Array.isArray(definition.applicationTest?.questions) ? { questions: rows.map(q => ({ id: q.id, paragraphs: [q.question], reference: [q.referenceAnswer] })) } : {}),
                  revision: createHash('sha256').update(JSON.stringify([lesson.id, language, rows, definition.applicationTest?.assessmentCriteria])).digest('hex'),
                } : null;
                return [language, { knowledge: questions, application }];
              }),
            );
            const hasAuthoredAssessments = Object.values(assessmentByLanguage).some(definition =>
              definition.knowledge.length || definition.application);
            return {
              id: lesson.id,
              ...(customLessonNumberingEnabled()
                ? { lessonNumber: effectiveLessonNumber(lesson) }
                : {}),
              ...(hasAuthoredAssessments ? { assessmentByLanguage } : {}),
              title: lessonLoc?.title ?? lesson.code,
              titlesByLanguage: titleMap(lesson.localizations),
              summariesByLanguage: summaryMap(lesson.localizations),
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
              contents: lessonProjection.rebuildContents(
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

  private localizedDetail(localization: VersionSnapshot['course']['localizations'][number]) {
    return {
      ...(localization.licensor ? { licensor: localization.licensor } : {}),
      ...professorCredit(localization.professorName),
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


}
