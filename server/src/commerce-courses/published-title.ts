import { createHash } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { VersionSnapshot } from './version-snapshot';

type Title = { language: string; title: string };
type Published = {
  code: string;
  slug: string;
  categoryId: string | null;
  localizations: Title[];
  versionId: string;
  versionLabel: string;
};

// Match Portal's slug and category fallbacks for legacy snapshots. Titles always come from the listed version.
const publishedIdentities = Prisma.sql`
  SELECT c.code, v.id AS "versionId",
         COALESCE(v."snapshotData"->'course'->>'slug', c.slug) AS slug,
         COALESCE(NULLIF(v."versionLabel", ''), v."versionNo"::text) AS "versionLabel",
         CASE WHEN v."snapshotData"->'course' ? 'categoryId'
           THEN v."snapshotData"->'course'->>'categoryId'
           ELSE c."categoryId" END AS "categoryId",
         v."snapshotData"->'course'->'localizations' AS localizations
  FROM "CommerceCourse" c
  JOIN "CourseVersion" v ON v.id = c."liveVersionId" AND v."courseId" = c.id
`;

function normalize(title: string) {
  return title.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

function titles(rows: Title[]) {
  return new Map(
    (Array.isArray(rows) ? rows : [])
      .filter(
        (row) =>
          typeof row?.language === 'string' &&
          typeof row.title === 'string' &&
          row.title.trim(),
      )
      .map((row) => [row.language, normalize(row.title)]),
  );
}

/** Called with the target course locked. URLs must be unique. A duplicate title requires explicit consent. */
export async function checkPublishedIdentity(
  tx: Prisma.TransactionClient,
  courseId: string,
  confirmation: unknown,
  draft?: VersionSnapshot['course'],
) {
  const [previous] = await tx.$queryRaw<
    Published[]
  >`${publishedIdentities} WHERE c.id = ${courseId}`;
  const target = draft ?? previous;
  if (!target) return;
  const changed = titles(target.localizations);
  if (draft && previous?.categoryId === draft.categoryId) {
    for (const [language, name] of titles(previous.localizations)) {
      if (changed.get(language) === name) changed.delete(language);
    }
  }
  const checkSlug = !draft || previous?.slug !== draft.slug;
  if (!changed.size && !checkSlug) return;

  // An edited draft can free a URL in CommerceCourse while the listed version still owns it.
  // Always lock URL before category, then read again in a separate READ COMMITTED statement.
  if (checkSlug) {
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(
      hashtext('course-publication-slug'), hashtext(${target.slug}))`;
  }
  if (changed.size) {
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(
      hashtext('course-publication'), hashtext(${target.categoryId ?? ''}))`;
  }
  const online = await tx.$queryRaw<Published[]>`
    SELECT * FROM (
      ${publishedIdentities}
      WHERE c.id <> ${courseId} AND c."archivedAt" IS NULL AND c."liveStatus" = 'ONLINE'
    ) AS live
    WHERE (${checkSlug} AND live.slug = ${target.slug})
       OR (${changed.size > 0} AND live."categoryId" IS NOT DISTINCT FROM ${target.categoryId}::text)
    ORDER BY live.code`;
  const owner = checkSlug && online.find((row) => row.slug === target.slug);
  if (owner) {
    throw new ConflictException({
      code: 'COURSE_SLUG_CONFLICT',
      message: 'Another online course already uses this course URL.',
      details: {
        courseCode: target.code,
        slug: target.slug,
        conflictingCode: owner.code,
        versionLabel: owner.versionLabel,
      },
    });
  }
  const conflicts = online.flatMap(
    ({ code, versionId, versionLabel, localizations }) =>
      (Array.isArray(localizations) ? localizations : [])
        .filter(
          (row) =>
            typeof row?.title === 'string' &&
            changed.get(row.language) === normalize(row.title),
        )
        .map(({ language, title }) => ({
          code,
          versionId,
          versionLabel,
          language,
          title,
        })),
  );
  if (!conflicts.length) return;

  // Consent is valid only for this action, course, target and exact set of live versions.
  const token = createHash('sha256')
    .update(
      JSON.stringify([
        draft ? 'publish' : 'list',
        courseId,
        previous?.versionId,
        target.categoryId,
        [...changed],
        conflicts,
      ]),
    )
    .digest('hex');
  if (confirmation !== token) {
    throw new ConflictException({
      code: 'COURSE_TITLE_CONFLICT',
      message:
        'Another course in this category is already online with the same title.',
      details: { courseCode: target.code, conflicts, confirmation: token },
    });
  }
}
