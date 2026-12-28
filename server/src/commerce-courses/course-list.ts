import { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { pickSummaryLocalization, summaryTitle } from './course-summary';
import { categoryRef } from './localized-fields';

export interface CourseListQuery {
  search?: string;
  lifecycleStatus?: string;
  liveStatus?: string;
  categoryId?: string;
  page?: number;
  pageSize?: number;
}

const summaryColumns = {
  id: true,
  code: true,
  slug: true,
  defaultContentLanguage: true,
  learningMode: true,
  learningLanguages: true,
  lifecycleStatus: true,
  liveStatus: true,
  liveVersionId: true,
  hasDraft: true,
  trialEnabled: true,
  updatedAt: true,
  category: { select: { id: true, name: true, localized: true } },
  localizations: {
    select: { language: true, title: true, shortDescription: true },
  },
} satisfies Prisma.CommerceCourseSelect;

type SummaryRow = Prisma.CommerceCourseGetPayload<{
  select: typeof summaryColumns;
}>;

type StatusCounts = {
  total: number;
  draft: number;
  published: number;
  online: number;
  hidden: number;
  offline: number;
};

export async function readCourseList(prisma: PrismaService, query: CourseListQuery) {
  const page = Math.max(1, query.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, query.pageSize ?? 10));
  const where: Prisma.CommerceCourseWhereInput = { archivedAt: null };
  if (query.lifecycleStatus)
    where.lifecycleStatus = query.lifecycleStatus as never;
  if (query.liveStatus) where.liveStatus = query.liveStatus as never;
  if (query.categoryId) where.categoryId = query.categoryId;
  if (query.search?.trim()) {
    const text = query.search.trim();
    where.OR = [
      { code: { contains: text, mode: 'insensitive' } },
      { slug: { contains: text, mode: 'insensitive' } },
      {
        localizations: {
          some: { title: { contains: text, mode: 'insensitive' } },
        },
      },
    ];
  }

  const { rows, total, counts, lessons, versions } = await prisma.$transaction(
    async (tx) => {
      const rows = await tx.commerceCourse.findMany({
        where,
        orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: summaryColumns,
      });
      // The status badges count all active rows, independently of the list filters.
      const [counts] = await tx.$queryRaw<StatusCounts[]>`
        SELECT count(*)::int AS total,
          (count(*) FILTER (WHERE "hasDraft"))::int AS draft,
          (count(*) FILTER (WHERE "liveVersionId" IS NOT NULL))::int AS published,
          (count(*) FILTER (WHERE "liveStatus" = 'ONLINE'))::int AS online,
          (count(*) FILTER (WHERE "liveStatus" = 'HIDDEN'))::int AS hidden,
          (count(*) FILTER (WHERE "liveStatus" = 'OFFLINE'))::int AS offline
        FROM "CommerceCourse"
        WHERE "archivedAt" IS NULL`;
      const total = Object.keys(where).length === 1
        ? counts.total
        : await tx.commerceCourse.count({ where });

      const lessons = rows.length
        ? await tx.lesson.groupBy({
            by: ['courseId'],
            where: { courseId: { in: rows.map(({ id }) => id) }, archivedAt: null },
            _count: { _all: true },
          })
        : [];
      const liveVersions = rows.flatMap(({ id, liveVersionId }) =>
        liveVersionId ? [{ courseId: id, id: liveVersionId }] : [],
      );
      const versions = liveVersions.length
        ? await tx.courseVersion.findMany({
            where: { OR: liveVersions },
            select: {
              courseId: true,
              versionLabel: true,
              wentLiveAt: true,
              createdAt: true,
            },
          })
        : [];
      return { rows, total, counts, lessons, versions };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 60_000 },
  );

  const lessonCounts = new Map(lessons.map((row) => [row.courseId, row._count._all]));
  const liveByCourse = new Map(versions.map((version) => [version.courseId, version]));
  return {
    courses: rows.map((row) => {
      const live = liveByCourse.get(row.id);
      return {
        ...toSummary(row, lessonCounts.get(row.id) ?? 0),
        liveVersionLabel: live?.versionLabel ?? null,
        liveVersionWentLiveAt:
          (live?.wentLiveAt ?? live?.createdAt)?.toISOString() ?? null,
      };
    }),
    total,
    page,
    pages: Math.max(1, Math.ceil(total / pageSize)),
    counts: { ...counts, notPublished: counts.total - counts.published },
  };
}

function toSummary(row: SummaryRow, lessonCount: number) {
  const localized = pickSummaryLocalization(
    row.localizations, row.defaultContentLanguage,
  );
  return {
    id: row.id,
    code: row.code,
    slug: row.slug,
    title: summaryTitle(row.localizations, row.defaultContentLanguage, row),
    subtitle: localized?.shortDescription ?? null,
    category: categoryRef(row.category),
    learningMode: row.learningMode,
    learningLanguages: row.learningLanguages,
    lessonCount,
    lifecycleStatus: row.lifecycleStatus,
    liveStatus: row.liveStatus,
    liveVersionId: row.liveVersionId,
    hasDraft: row.hasDraft,
    trialEnabled: row.trialEnabled,
    published: Boolean(row.liveVersionId),
    updatedAt: row.updatedAt,
  };
}
