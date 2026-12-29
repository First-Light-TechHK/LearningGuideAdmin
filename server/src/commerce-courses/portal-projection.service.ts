import { professorCredit } from './course-credits';
import { applicationQuestions } from './application-questions';
import { createHash } from 'node:crypto';
import {
  Injectable,
  Logger,
  PreconditionFailedException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma, type CommerceCourse, type CourseCatalogueEntry } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  captureVersionSnapshot,
  isVersionSnapshot,
  snapshotCategoryId,
  snapshotUnderstanding,
  snapshotUnderstandingCandidates,
  type SnapshotUnderstanding,
  type VersionSnapshot,
} from './version-snapshot';
import { CATEGORY_FIELDS, EXHIBIT_FIELDS } from './localized-fields';
import { parseLocalized } from '../common/i18n/localized';
import { snapshotAssetIds } from './content-hash';
import { lessonVideoDuration } from './lesson-video-segments';
import { lessonProjection } from './lesson-projection';
import { customLessonNumberingEnabled, effectiveLessonNumber } from './lesson-numbering';
import { parseTextStructure } from './text-structure';
import { learnerSnapshot } from './published-applications';

type SnapshotPageRow = Pick<CommerceCourse,
  'id' | 'slug' | 'code' | 'liveStatus' | 'liveVersionId' | 'categoryId' | 'coverAssetId' |
  'subtitle' | 'level' | 'tags' | 'referencePrice' | 'discount'
> & {
  snapshotData: unknown;
  category: Pick<CourseCatalogueEntry, 'id' | 'name' | 'localized'> | null;
};

type SnapshotLesson = VersionSnapshot['course']['lessons'][number];

type PublishedMediaIndex = { coverAssetId?: string | null } & (
  | { assetIds: ReadonlySet<string> }
  | { assetError: unknown }
);

const MAX_MEDIA_VERSIONS = 64;
const MAX_RETAINED_MEDIA_IDS = 4096;

function validApplicationSource(definition: SnapshotUnderstanding) {
  const test = definition.applicationTest;
  if (!test?.enabled) return null;
  const rows = applicationQuestions(test);
  if (
    rows.length === 0 ||
    !rows.every((row) => row.id && row.question.trim() && row.referenceAnswer.trim())
  ) {
    return null;
  }
  return { test, rows };
}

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

  private async optionalCovers(ids: string[], unavailable?: () => void) {
    if (!ids.length) return [];
    return this.optionalCoverRead(
      () => this.prisma.courseMediaAsset.findMany({
        where: { id: { in: ids } },
        select: { id: true, courseId: true, storageKey: true },
      }),
      [],
      unavailable,
    );
  }

  private async optionalCoverRead<T>(load: () => Promise<T>, fallback: T, unavailable?: () => void): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        load(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('cover timeout')), 1500);
        }),
      ]);
    } catch {
      unavailable?.();
      this.logger.warn('Course cover decoration unavailable');
      return fallback;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async catalogueEtag(): Promise<string | null> {
    // The vector changes in the same PostgreSQL commit as the rows it protects.
    // This protocol version is specific to the enrolled first-page projection.
    // Bump its prefix when the projected representation changes.
    const [row] = await this.prisma.$queryRaw<Array<{ vector: string }>>`
      SELECT string_agg(revision::text, ',' ORDER BY slot) AS vector
      FROM "PortalCatalogueRevision"
      HAVING count(*) >= 16`.catch(() => []);
    // Includes a rolling upgrade with no validator table. Never substitute a
    // remembered version on read failure. The normal required reads still run.
    if (!row) return null;
    const h = createHash('sha256').update(row.vector).digest('hex');
    // Deterministic UUIDv8. Only a change token, never an access credential.
    const id = `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
    return `"lg-catalogue-v1-${id}"`;
  }

  async enrolledCatalogue(ifNoneMatch?: string) {
    const before = await this.catalogueEtag();
    if (before && ifNoneMatch === before) return { etag: before, page: null };

    let coversAvailable = true;
    const page = await this.readCourseSnapshot(200, { includeHidden: true }, () => {
      coversAvailable = false;
    });
    const stable = before && coversAvailable && page.completeness === 'complete'
      && !page.nextAfterId && before === await this.catalogueEtag();
    return { etag: stable ? before : null, page };
  }

  listCourseSnapshot(limit = 50, pagination: { afterId?: string; includeHidden?: boolean } = {}) {
    return this.readCourseSnapshot(limit, pagination);
  }

  private async readCourseSnapshot(
    limit: number,
    pagination: { afterId?: string; includeHidden?: boolean },
    coverUnavailable?: () => void,
  ) {
    // The cursor describes the scanned page, including broken live pointers.
    // Resolve the published version and category on the same snapshot. Covers
    // retain their independent timeout and fail-open decoration policy below.
    const visibility = pagination.includeHidden
      ? Prisma.sql`"liveStatus" IN ('ONLINE', 'HIDDEN')`
      : Prisma.sql`"liveStatus" = 'ONLINE'`;
    const cursor = pagination.afterId ? Prisma.sql`AND id > ${pagination.afterId}` : Prisma.empty;
    const rows = await this.prisma.$queryRaw<SnapshotPageRow[]>`
      SELECT page.*, v."snapshotData",
             CASE WHEN cat.id IS NOT NULL THEN jsonb_build_object(
               'id', cat.id, 'name', cat.name, 'localized', cat.localized
             ) END AS category
      FROM (
        SELECT id, slug, code, "liveStatus", "liveVersionId", "categoryId", "coverAssetId",
               subtitle, level, tags, "referencePrice", discount
        FROM "CommerceCourse"
        WHERE "archivedAt" IS NULL AND ${visibility} ${cursor}
        ORDER BY id LIMIT ${limit}
      ) page
      LEFT JOIN "CourseVersion" v ON v.id = page."liveVersionId" AND v."courseId" = page.id
      LEFT JOIN "CourseCatalogueEntry" cat ON cat.id = CASE
        -- Only a missing key inherits the legacy category. JSON null explicitly clears it.
        WHEN v."snapshotData" #> '{course,categoryId}' IS NULL THEN page."categoryId"
        WHEN jsonb_typeof(v."snapshotData" #> '{course,categoryId}') = 'string'
          THEN v."snapshotData" #>> '{course,categoryId}'
      END
      ORDER BY page.id`;
    const unavailableIds: string[] = [];
    const entries: Array<{ row: SnapshotPageRow; snapshot: VersionSnapshot }> = [];
    for (const row of rows) {
      if (!row.liveVersionId || !isVersionSnapshot(row.snapshotData)) {
        unavailableIds.push(row.id);
        continue;
      }
      entries.push({ row, snapshot: row.snapshotData });
    }
    const coverIds = [...new Set(entries.map(({ row, snapshot }) => snapshotCoverAssetId(snapshot, row.coverAssetId)).filter((id): id is string => Boolean(id)))];
    const covers = await this.optionalCovers(coverIds, coverUnavailable);
    const coverById = new Map(covers.map(cover => [`${cover.courseId}:${cover.id}`, cover]));
    const courses = [];
    for (const { row, snapshot } of entries) {
      const categoryId = snapshotCategoryId(snapshot, row.categoryId);
      const coverId = snapshotCoverAssetId(snapshot, row.coverAssetId);
      if (categoryId && row.category?.id !== categoryId) {
        unavailableIds.push(row.id);
        continue;
      }
      const cover = coverId ? coverById.get(`${row.id}:${coverId}`) ?? null : null;
      if (coverId && !cover) coverUnavailable?.();
      try {
        courses.push(this.toSummary({
          ...row, category: categoryId ? row.category : null,
          cover,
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

  // A single statement gives one MVCC snapshot, including an empty enrolment.
  // Keep confirmed apply separate from the in-flight intent on the same course.
  async deliveryHeads(source: string) {
    type Pending = { operationId: string; state: 'preparing' | 'apply' | 'cancel'; digest: string | null };
    const rows = await this.prisma.$queryRaw<Array<{
      bootstrap: string; ready: boolean; courseId: string | null; revision: number;
      operationId: string | null; digest: string | null; pending: Pending | null;
    }>>`
      SELECT s.bootstrap, s.ready, h.course AS "courseId", h.revision, a.id AS "operationId", a.digest,
        CASE WHEN h.pending IS NOT NULL THEN jsonb_build_object(
          'operationId', h.pending, 'state', p.state, 'digest', p.digest
        ) END AS pending
      FROM "CourseSyncSource" s
      LEFT JOIN "CourseSyncHead" h ON true
      LEFT JOIN "CourseSyncOperation" a ON a.id=h.confirmed AND a.source=s.source AND a.state IN ('done','notify')
      LEFT JOIN "CourseSyncOperation" p ON p.id=h.pending AND p.source=s.source
      WHERE s.source=${source} ORDER BY h.course`;
    if (!rows.length) throw new ServiceUnavailableException('Course sync source unavailable');
    const heads = [];
    for (const { courseId, revision, operationId, digest, pending } of rows) {
      if (courseId === null) continue;
      if ((revision > 0 && (!operationId || !digest || !/^[0-9a-f]{64}$/.test(digest))) ||
          (pending && (!['preparing','apply','cancel'].includes(pending.state) ||
            (pending.state === 'apply' ? !/^[0-9a-f]{64}$/.test(pending.digest ?? '') : pending.digest !== null)))) {
        throw new ServiceUnavailableException('Course sync receipt unavailable');
      }
      heads.push({ courseId, revision, operationId, digest, pending });
    }
    // A lost ready reply leaves the sender unconfirmed. Only the receiver
    // can prove it committed this exact bootstrap, using its durable receipt.
    const { bootstrap, ready } = rows[0];
    const readyPending = !ready && heads.every(h => h.revision > 0 && h.pending === null);
    return { source, bootstrap, ready, readyPending, heads };
  }

  // The learner adapter consumes course pricing fields, not Admin sales plans.
  // The ordinary v1 detail and preview endpoints keep their own full shape.
  async getDeliveryCourse(id: string, tx: Prisma.TransactionClient) {
    const detail = await this.getCourseById(id, true, tx);
    if (!detail) return null;
    const { plans: _salesPlans, ...course } = detail;
    return course;
  }

  async getCourseById(id: string, enrolledAudience = false, tx?: Prisma.TransactionClient) {
    const db = tx ?? this.prisma;
    const row = await db.commerceCourse.findUnique({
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
        plans: tx ? false : {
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
    const version = await db.courseVersion.findUnique({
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
      tx,
    );
    return {
      ...this.toDetail({ ...row, category, cover, plans: tx ? [] : row.plans }, learnerSnapshot(snapshot)),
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

  // Only immutable publication content is retained. The live course and
  // storage location must be resolved again for every segment and cover.
  private readonly mediaIndexes = new Map<string, Promise<PublishedMediaIndex | null>>();

  private publishedMediaIndex(courseId: string, versionId: string) {
    const key = JSON.stringify([courseId, versionId]);
    const cached = this.mediaIndexes.get(key);
    if (cached) return cached;

    const pending = this.prisma.courseVersion.findFirst({
      where: { id: versionId, courseId },
      select: { snapshotData: true },
    }).then<PublishedMediaIndex | null>(version => {
      const snapshot = version?.snapshotData;
      if (!isVersionSnapshot(snapshot)) return null;
      const coverAssetId = Object.hasOwn(snapshot.course, 'coverAssetId')
        ? snapshotCoverAssetId(snapshot, null)
        : undefined;
      try {
        return {
          coverAssetId,
          assetIds: new Set(snapshotAssetIds(learnerSnapshot(snapshot), courseId)),
        };
      } catch (assetError) {
        // A damaged lesson can prevent asset discovery without invalidating
        // an otherwise readable cover. Preserve that distinction.
        return { coverAssetId, assetError };
      }
    });
    if (this.mediaIndexes.size >= MAX_MEDIA_VERSIONS) {
      const oldest = this.mediaIndexes.keys().next();
      if (!oldest.done) this.mediaIndexes.delete(oldest.value);
    }
    this.mediaIndexes.set(key, pending);
    const forget = () => {
      if (this.mediaIndexes.get(key) === pending) this.mediaIndexes.delete(key);
    };
    void pending.then(index => {
      if (!index || 'assetError' in index || index.assetIds.size > MAX_RETAINED_MEDIA_IDS) forget();
    }, forget);
    return pending;
  }

  private async publishedMediaCourse(
    courseId: string,
    enrolledAudience: boolean,
    expectedVersionId?: string,
  ) {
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
    ) {
      return null;
    }
    if (expectedVersionId !== undefined && course.liveVersionId !== expectedVersionId) {
      throw new PreconditionFailedException('Published course media changed.');
    }
    return { ...course, liveVersionId: course.liveVersionId };
  }

  async getCoverBytes(
    courseId: string,
    enrolledAudience = false,
    expectedVersionId?: string,
  ) {
    const course = await this.publishedMediaCourse(courseId, enrolledAudience, expectedVersionId);
    if (!course) return null;
    const index = await this.publishedMediaIndex(courseId, course.liveVersionId);
    if (!index) return null;
    const fallbackCover = index.coverAssetId === undefined;
    const assetId = fallbackCover ? course.coverAssetId : index.coverAssetId;
    if (!assetId) return null;
    return this.optionalCoverRead(
      () => this.publishedMediaAsset(courseId, assetId, course.liveVersionId, enrolledAudience, fallbackCover),
      null,
    );
  }

  async getMediaBytes(
    courseId: string,
    assetId: string,
    enrolledAudience = false,
    expectedVersionId?: string,
  ) {
    const course = await this.publishedMediaCourse(courseId, enrolledAudience, expectedVersionId);
    if (!course) return null;
    const index = await this.publishedMediaIndex(courseId, course.liveVersionId);
    if (!index) return null;
    if ('assetError' in index) throw index.assetError;
    if (!index.assetIds.has(assetId)) return null;
    return this.publishedMediaAsset(courseId, assetId, course.liveVersionId, enrolledAudience);
  }

  private publishedMediaAsset(
    courseId: string,
    assetId: string,
    versionId: string,
    enrolledAudience: boolean,
    fallbackCover = false,
  ) {
    // The live pointer or visibility can change while loading the snapshot.
    // Match them again in the same statement that returns the storage key.
    return this.prisma.courseMediaAsset.findFirst({
      where: {
        id: assetId,
        courseId,
        course: {
          liveVersionId: versionId,
          archivedAt: null,
          liveStatus: enrolledAudience ? { in: ['ONLINE', 'HIDDEN'] } : 'ONLINE',
          versions: { some: { id: versionId } },
          ...(fallbackCover ? { coverAssetId: assetId } : {}),
        },
      },
      select: { storageKey: true, extension: true, size: true },
    });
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
    tx?: Prisma.TransactionClient,
  ) {
    const categoryId = snapshotCategoryId(snapshot, fallback.categoryId);
    // The outbox stores an authoritative snapshot. A failed optional cover
    // read or missing category must never be persisted as an empty policy.
    if (tx) {
      const category = categoryId ? (await tx.$queryRaw<{ name: string; localized: unknown }[]>
        `SELECT name,localized FROM "CourseCatalogueEntry" WHERE id=${categoryId} FOR SHARE`)[0] : null;
      const coverId = snapshotCoverAssetId(snapshot, fallback.coverAssetId);
      const cover = coverId ? await tx.courseMediaAsset.findFirst({
        where: { id: coverId, courseId }, select: { storageKey: true, extension: true, size: true },
      }) : null;
      if ((categoryId && !category) || (coverId && !cover))
        throw new ServiceUnavailableException('Incomplete course presentation');
      return { category, cover };
    }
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
    const lessons = snapshot.course.lessons.map(withReadableExhibits).sort(
      (a, b) => a.sortOrder - b.sortOrder,
    );
    // Operations can configure trial lessons while the draft and the
    // selected publication have different syllabuses.
    const lessonIds = new Set(lessons.map((lesson) => lesson.id));
    const publicLessonIds = new Set(
      row.trialRows
        .filter(
          (trial) => row.trialEnabled && trial.status === 'READY' && lessonIds.has(trial.lessonId),
        )
        .map((trial) => trial.lessonId),
    );
    const trialRowByLesson = new Map(
      row.trialRows.map((trial) => [trial.lessonId, trial]),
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
            const stableCutoffs = trialRow && 'cutoffs' in trialRow
              ? trialRow.cutoffs as Record<string, { textLpCode?: string | null }> | null : null;
            const configuredTextCutoffs = trialRow?.textCutoffByLanguage as Record<string, string | null> | undefined;
            const resolveTextCutoff = (language: string) => {
              if (stableCutoffs?.[language] && Object.prototype.hasOwnProperty.call(stableCutoffs[language], 'textLpCode')) {
                const requested = isPublic ? stableCutoffs[language].textLpCode ?? null : null;
                const points = lesson.learningPoints.filter(point => point.source === 'TEXT' && point.language === language && point.code === requested);
                const code = points.length === 1 ? requested : null;
                const matches = code ? draftPoints.filter(point => point.language === language && point.code === code) : [];
                return { id: matches.length === 1 ? matches[0].id : null, code };
              }
              const id = !isPublic ? null : configuredTextCutoffs && Object.prototype.hasOwnProperty.call(configuredTextCutoffs, language)
                ? configuredTextCutoffs[language]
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
            const missingOrNullTextCutoff = (language: string) => {
              if (stableCutoffs?.[language] && Object.prototype.hasOwnProperty.call(stableCutoffs[language], 'textLpCode')) {
                return !isPublic || stableCutoffs[language].textLpCode == null;
              }
              if (configuredTextCutoffs && Object.prototype.hasOwnProperty.call(configuredTextCutoffs, language)) {
                return configuredTextCutoffs[language] == null;
              }
              return true;
            };
            const textPointsByLanguage = (language: string) =>
              lesson.learningPoints
                .map((point, index) => ({ point, index }))
                .filter(({ point }) => point.source === 'TEXT' && point.language === language)
                .sort((a, b) => (a.point.sortOrder ?? 0) - (b.point.sortOrder ?? 0) || a.index - b.index)
                .map(({ point }) => point);
            const defaultTextCutoff = resolveTextCutoff(defaultLanguage);
            // A missing non-default cutoff falls back to the default language's
            // boundary, but that code belongs to the default LP set. Resolve it in
            // the target language's own LP space so previewHtml never receives a
            // foreign code (and never becomes empty for otherwise readable text).
            const mappedFallbackTextCutoff = (language: string) => {
              if (!defaultTextCutoff.code) return { id: null, code: null };
              const localized = lesson.localizations.find((entry) => entry.language === language);
              if (!localized?.textHtml) return { id: null, code: null };
              const targetPoints = textPointsByLanguage(language);
              const targetHeadings = parseTextStructure(localized.textHtml);
              const defaultIndex = textPointsByLanguage(defaultLanguage)
                .findIndex((point) => point.code === defaultTextCutoff.code);
              const targetPoint = targetPoints.find((point) => point.code === defaultTextCutoff.code)
                ?? (defaultIndex >= 0 && targetPoints.length
                  ? targetPoints[Math.min(defaultIndex, targetPoints.length - 1)]
                  : undefined);
              const headingCode = targetPoint || defaultIndex < 0 || !targetHeadings.length
                ? null
                : targetHeadings[Math.min(defaultIndex, targetHeadings.length - 1)]?.code ?? null;
              const code = targetPoint?.code ?? headingCode
                ?? (targetPoints.length === 0 && targetHeadings.length === 0 ? defaultTextCutoff.code : null);
              if (!code) return { id: null, code: null };
              const matches = draftPoints.filter((point) => point.language === language && point.code === code);
              return { id: matches.length === 1 ? matches[0].id : null, code };
            };
            const textCutoff = (language: string) => {
              if (language === defaultLanguage) return defaultTextCutoff;
              if (missingOrNullTextCutoff(language)) return mappedFallbackTextCutoff(language);
              return resolveTextCutoff(language);
            };
            const requestedLanguages = snapshot.course.learningLanguages?.length
              ? new Set(snapshot.course.learningLanguages)
              : new Set(lesson.localizations.map((localized) => localized.language));
            if (defaultLanguage) requestedLanguages.add(defaultLanguage);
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
                          defaultLanguage,
                        )
                      : null,
                    textCutoffLearningPointId: cutoff.id,
                    textCutoffCode: cutoff.code,
                  },
                ];
              }),
            );
            const buildAssessment = (language: string) => {
              const candidates = snapshotUnderstandingCandidates(lesson, language, defaultLanguage);
              const questionSource = candidates.find((candidate) => candidate.understanding.questions.length > 0);
              let questions = (questionSource?.understanding.questions ?? [])
                .filter((question) => question.enabled)
                .map(({ code, question, referenceAnswer }) => ({
                  id: code,
                  prompt: question,
                  referenceAnswer: referenceAnswer ?? '',
                }));
              let applicationSource: {
                language: string;
                test: NonNullable<SnapshotUnderstanding['applicationTest']>;
                rows: ReturnType<typeof applicationQuestions>;
              } | undefined;
              for (const candidate of candidates) {
                const source = validApplicationSource(candidate.understanding);
                if (source) {
                  applicationSource = { language: candidate.language, ...source };
                  break;
                }
              }
              // If the whole definition is absent for the requested/default/en-GB
              // chain, prefer another language that actually authored tests over
              // dropping the assessment field for this language.
              if (!questionSource && !applicationSource) {
                const otherLanguages = [...new Set([
                  ...Object.keys(lesson.understandingByLanguage ?? {}),
                  defaultLanguage,
                ])].filter((candidateLanguage) =>
                  !candidates.some((candidate) => candidate.language === candidateLanguage));
                for (const other of otherLanguages) {
                  const definition = snapshotUnderstanding(lesson, other, defaultLanguage);
                  const otherQuestions = definition.questions
                    .filter((question) => question.enabled)
                    .map(({ code, question, referenceAnswer }) => ({
                      id: code,
                      prompt: question,
                      referenceAnswer: referenceAnswer ?? '',
                    }));
                  const otherApplication = validApplicationSource(definition);
                  if (otherQuestions.length || otherApplication) {
                    questions = otherQuestions;
                    if (otherApplication) {
                      applicationSource = { language: other, ...otherApplication };
                    }
                    break;
                  }
                }
              }
              const application = applicationSource ? {
                id: lesson.code,
                paragraphs: [applicationSource.rows[0].question],
                reference: [applicationSource.rows[0].referenceAnswer],
                ...(Array.isArray(applicationSource.test.questions) ? {
                  questions: applicationSource.rows.map((row) => ({
                    id: row.id,
                    paragraphs: [row.question],
                    reference: [row.referenceAnswer],
                  })),
                } : {}),
                revision: createHash('sha256').update(JSON.stringify([
                  lesson.id,
                  applicationSource.language,
                  applicationSource.rows,
                  applicationSource.test.assessmentCriteria,
                ])).digest('hex'),
              } : null;
              return { knowledge: questions, application };
            };
            const assessmentByLanguage = Object.fromEntries(
              [...requestedLanguages].map((language) => [language, buildAssessment(language)]),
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
                      defaultLanguage,
                      defaultLanguage,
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

  /** 按语言取视频截止秒数；非默认语言缺失或显式 null 回退默认语言。 */
  private cutoffForLanguage(
    byLanguage: unknown,
    fallback: number | null,
    language: string | undefined,
    defaultLanguage: string | undefined,
  ): number | null {
    const map = byLanguage && typeof byLanguage === 'object'
      ? byLanguage as Record<string, unknown>
      : undefined;
    const read = (target?: string): { kind: 'value' | 'null' | 'missing'; value?: number } => {
      if (!map || !target || !Object.prototype.hasOwnProperty.call(map, target)) {
        return { kind: 'missing' };
      }
      const value = map[target];
      if (typeof value === 'number') return { kind: 'value', value };
      if (value === null) return { kind: 'null' };
      return { kind: 'missing' };
    };
    const defaultRead = read(defaultLanguage);
    const defaultEffective = defaultRead.kind === 'value'
      ? defaultRead.value!
      : defaultRead.kind === 'null' ? null : fallback ?? null;
    const requestedRead = read(language);
    if (language === defaultLanguage) return defaultEffective;
    return requestedRead.kind === 'value' ? requestedRead.value! : defaultEffective;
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
