import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  captureVersionSnapshot,
  type VersionSnapshot,
} from './version-snapshot';
import { CATEGORY_FIELDS, EXHIBIT_FIELDS } from './localized-fields';
import { parseLocalized, pickLocalized } from '../common/i18n/localized';

type SnapshotLesson = VersionSnapshot['course']['lessons'][number];
type SnapshotLocalization = VersionSnapshot['course']['localizations'][number];

/**
 * Portal v1 只读投影（设计文档 §22.2）：从 v2 数据重建 Portal 课程详情。
 *
 * P1b：线上内容来自 **live version 快照**，而不是工作区行。
 * 这样保存草稿不会提前改变 Portal，Publish 后才切换。
 */
@Injectable()
export class PortalProjectionService {
  constructor(private readonly prisma: PrismaService) {}

  async listCourses(limit = 50, pagination?: { afterId?: string }) {
    const summaries: ReturnType<PortalProjectionService['toSummary']>[] = [];
    let cursor: string | undefined;
    while (summaries.length < limit) {
      const take = limit - summaries.length;
      const rows = await this.prisma.commerceCourse.findMany({
        where: {
          liveStatus: 'ONLINE', liveVersionId: { not: null }, archivedAt: null,
          ...(pagination?.afterId ? { id: { gt: pagination.afterId } } : {}),
        },
        orderBy: pagination ? { id: 'asc' } : [{ updatedAt: 'desc' }, { id: 'desc' }],
        take,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        include: { category: true, cover: true, localizations: true },
      });
      if (!rows.length) break;
      const versions = await this.prisma.courseVersion.findMany({
        where: { id: { in: rows.map(row => row.liveVersionId).filter((id): id is string => Boolean(id)) } },
        select: { id: true, courseId: true, snapshotData: true },
      });
      const byId = new Map(versions.map(version => [version.id, version]));
      for (const row of rows) {
        const version = byId.get(row.liveVersionId ?? '');
        if (version && version.courseId === row.id) {
          summaries.push(this.toSummary(row, version.snapshotData as unknown as VersionSnapshot));
        }
      }
      cursor = rows[rows.length - 1].id;
      if (rows.length < take) break;
    }
    return summaries;
  }

  async getCourseById(id: string) {
    const row = await this.prisma.commerceCourse.findUnique({
      where: { id },
      include: {
        category: true,
        cover: true,
        localizations: true,
        trialRows: true,
        plans: {
          where: { active: true },
          orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        },
      },
    });
    if (
      !row ||
      row.liveStatus !== 'ONLINE' ||
      row.archivedAt ||
      !row.liveVersionId
    )
      return null;
    const version = await this.prisma.courseVersion.findUnique({
      where: { id: row.liveVersionId },
      select: { courseId: true, snapshotData: true },
    });
    if (!version || version.courseId !== row.id) return null;
    const snapshot = version.snapshotData as unknown as VersionSnapshot;
    return this.toDetail(row, snapshot);
  }

  /** 预览投影：草稿或指定版本，仅在 Portal preview token 校验通过后调用。 */
  async getPreviewCourse(courseId: string, versionId?: string) {
    const row = await this.prisma.commerceCourse.findUnique({
      where: { id: courseId },
      include: {
        category: true,
        cover: true,
        localizations: true,
        trialRows: true,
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
      snapshot = version.snapshotData as unknown as VersionSnapshot;
      versionLabel = version.versionLabel;
    } else {
      snapshot = await captureVersionSnapshot(this.prisma, courseId);
    }

    return {
      ...this.toDetail(row, snapshot),
      preview: {
        source: versionId ? 'version' : 'draft',
        versionLabel,
      },
    };
  }

  async getCoverBytes(courseId: string) {
    const course = await this.prisma.commerceCourse.findUnique({
      where: { id: courseId },
      select: {
        liveStatus: true,
        archivedAt: true,
        liveVersionId: true,
        cover: { select: { storageKey: true, extension: true, size: true } },
      },
    });
    if (
      !course ||
      course.liveStatus !== 'ONLINE' ||
      course.archivedAt ||
      !course.cover ||
      !course.liveVersionId
    )
      return null;
    if (!await this.prisma.courseVersion.findFirst({ where: { id: course.liveVersionId, courseId }, select: { id: true } })) return null;
    return {
      storageKey: course.cover.storageKey,
      extension: course.cover.extension,
      size: course.cover.size,
    };
  }

  async getMediaBytes(courseId: string, assetId: string) {
    const course = await this.prisma.commerceCourse.findUnique({
      where: { id: courseId },
      select: { liveStatus: true, archivedAt: true, liveVersionId: true },
    });
    if (!course || course.liveStatus !== 'ONLINE' || course.archivedAt || !course.liveVersionId)
      return null;
    if (!await this.prisma.courseVersion.findFirst({ where: { id: course.liveVersionId, courseId }, select: { id: true } })) return null;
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
  async getPreviewCoverBytes(courseId: string) {
    const course = await this.prisma.commerceCourse.findUnique({
      where: { id: courseId },
      select: {
        archivedAt: true,
        cover: { select: { storageKey: true, extension: true, size: true } },
      },
    });
    if (!course || course.archivedAt || !course.cover) return null;
    return {
      storageKey: course.cover.storageKey,
      extension: course.cover.extension,
      size: course.cover.size,
    };
  }

  async getPreviewMediaBytes(courseId: string, assetId: string) {
    const course = await this.prisma.commerceCourse.findUnique({
      where: { id: courseId },
      select: { archivedAt: true },
    });
    if (!course || course.archivedAt) return null;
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

  private toSummary(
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
      localizations: SnapshotLocalization[];
      cover: { storageKey: string } | null;
    },
    snapshot: VersionSnapshot | null,
  ) {
    const loc =
      this.pickLocalization(
        snapshot?.course.localizations,
        snapshot?.course.defaultContentLanguage,
      ) ?? row.localizations[0];
    const lessons = snapshot?.course.lessons ?? [];
    return {
      id: row.id,
      slug: snapshot?.course.slug ?? row.slug,
      code: snapshot?.course.code ?? row.code,
      title: loc?.title ?? row.slug,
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
        snapshot?.course.defaultContentLanguage,
      ),
      learningMode: snapshot?.course.learningMode ?? null,
      learningLanguages: snapshot?.course.learningLanguages ?? [],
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
      localizations: SnapshotLocalization[];
      trialEnabled: boolean;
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
    const loc =
      this.pickLocalization(
        snapshot.course.localizations,
        snapshot.course.defaultContentLanguage,
      ) ?? row.localizations[0];
    const publicLessonIds = new Set(
      row.trialRows
        .filter((trial) => trial.status === 'READY')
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
            return {
              id: lesson.id,
              title: lessonLoc?.title ?? lesson.code,
              summary: lessonLoc?.description ?? null,
              durationSeconds: lessonLoc?.videoDurationSeconds ?? null,
              isPublic,
              // 试看截止点：正式 Portal 与 Admin 预览、学员视角预览共用同一份规则
              // （视频按秒、文本按截止 LP），避免三处各写一套。
              trial: isPublic
                ? {
                    videoCutoffSeconds: this.cutoffForLanguage(
                      trialRow?.videoCutoffByLanguage,
                      trialRow?.videoCutoffSeconds ?? null,
                      lessonLoc?.language,
                    ),
                    textCutoffLearningPointId:
                      trialRow?.textCutoffLearningPointId ?? null,
                    textCutoffCode: trialRow?.confirmedTextCutoffCode ?? null,
                  }
                : null,
              contents: this.rebuildContents(lesson, snapshot, row.id),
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
  ) {
    const loc = this.pickLocalization(
      lesson.localizations,
      snapshot.course.defaultContentLanguage,
    );
    const contents: unknown[] = [];
    if (loc?.videoAssetId) {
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
        nodes: [],
      });
    }
    return contents;
  }

  private buildVideoNodes(
    lesson: SnapshotLesson,
    language: string,
    courseId: string,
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
      const triggers = lesson.triggers.filter(
        (entry) =>
          entry.exhibitCode === exhibit.code && entry.language === language,
      );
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
      } else {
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
  ): number | null {
    if (byLanguage && typeof byLanguage === 'object') {
      const map = byLanguage as Record<string, unknown>;
      const value = language ? map[language] : undefined;
      if (typeof value === 'number') return value;
      if (value === null) return null;
    }
    return fallback;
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
      return sum + (loc?.videoDurationSeconds ?? 0);
    }, 0);
  }

  private mapExhibitType(type: string): string {
    if (type === 'IMAGE') return 'image';
    if (type === 'VIDEO') return 'video';
    if (type === 'MODEL3D') return 'model3d';
    return 'image';
  }
}
