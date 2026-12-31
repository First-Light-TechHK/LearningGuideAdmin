import { Prisma } from '@prisma/client';
import {
  formatLearningPointCode,
  learningPointCounterKey,
} from './code-allocator';
import type { CourseTx } from './course-write';
import {
  matchTextPoints,
  parseTextStructure,
  stampLearningPoints,
} from './text-structure';

/** Reserve the first count free codes after the current counter in one upsert. */
async function allocateTextPointCodes(
  tx: CourseTx,
  key: string,
  count: number,
  takenCodes: ReadonlySet<string>,
): Promise<string[]> {
  const blocked = [...takenCodes].flatMap((code) => {
    const number = Number(code.slice(1));
    return Number.isSafeInteger(number) &&
      number > 0 &&
      code === formatLearningPointCode('TEXT', number)
      ? [number]
      : [];
  });
  // At most blocked.length positions in any such interval can be occupied.
  const lastOffset = count + blocked.length - 1;
  const nextFreeRange = (start: Prisma.Sql) => Prisma.sql`
    (SELECT (candidate + 1)::integer
       FROM generate_series(${start}, ${start} + ${lastOffset}::bigint) AS series(candidate)
      WHERE candidate <> ALL(${blocked}::bigint[])
      ORDER BY candidate
      OFFSET ${count - 1}::integer LIMIT 1)`;
  const [counter] = await tx.$queryRaw<Array<{ next: number }>>`
    INSERT INTO "CourseCodeCounter" ("key", "next")
    VALUES (${key}, ${nextFreeRange(Prisma.sql`1::bigint`)})
    ON CONFLICT ("key") DO UPDATE SET "next" =
      ${nextFreeRange(Prisma.sql`GREATEST("CourseCodeCounter"."next", 1)::bigint`)}
    RETURNING "next"`;

  // The upsert stops immediately after the last assigned code. Walk backwards
  // over the same occupied codes to recover precisely the reserved set.
  const codes: string[] = [];
  for (let number = counter.next - 1; number > 0 && codes.length < count; number -= 1) {
    const code = formatLearningPointCode('TEXT', number);
    if (!takenCodes.has(code)) codes.push(code);
  }
  if (codes.length !== count) throw new Error('Could not read the reserved text learning point codes.');
  return codes.reverse();
}

/**
 * 文本学习点就地保存（PRD 12.5.2：正文里的每个 H1 是一个学习点）。
 *
 * 在调用方已锁住课程的事务里做：
 * - 每个 H1 先按它身上的 `data-lp` 章认出已有的行，没有章再按标题顺序认（matchTextPoints），
 *   认出的行改标题、改位置，id 和编号不变；
 * - 认不出的 H1 是新的，编号由计数器分配（页面自己编的编号不算数，删掉的编号不会再发），
 *   标题重复、标题为空都照样保存（空标题由完整性规则报告）；
 * - 正文里已经没有的行删除；
 * - 返回盖章正文和镜像，由调用方一起存入课时语言记录。
 *
 * 清空正文时删掉所有文本学习点，正文和镜像均设为空。
 */
export async function syncTextPointsInTx(
  tx: CourseTx,
  lessonId: string,
  language: string,
  html: string | null,
) {
  const headings = parseTextStructure(html);
  const sameLanguage = await tx.learningPoint.findMany({
    where: { lessonId, language },
    orderBy: { sortOrder: 'asc' },
    select: {
      id: true,
      code: true,
      title: true,
      source: true,
      anchorHeading: true,
      sortOrder: true,
    },
  });
  const existing = sameLanguage.filter((lp) => lp.source === 'TEXT');
  const takenCodes = new Set(sameLanguage.map((lp) => lp.code));

  const matches = matchTextPoints(headings, existing);
  const kept = new Set<string>();
  for (const row of matches) if (row) kept.add(row.id);

  const stale = existing.filter((lp) => !kept.has(lp.id)).map((lp) => lp.id);
  if (stale.length > 0) {
    await tx.learningPoint.deleteMany({ where: { id: { in: stale } } });
  }

  const newCount = matches.filter((row) => row === null).length;
  const newCodes = newCount
    ? await allocateTextPointCodes(
        tx,
        learningPointCounterKey(lessonId, language, 'TEXT'),
        newCount,
        takenCodes,
      )
    : [];
  const inserts: Prisma.LearningPointCreateManyInput[] = [];
  const updates: Array<{ id: string; title: string; position: number }> = [];
  const codes = headings.map((heading, position) => {
    const found = matches[position];
    if (found) {
      if (
        found.title !== heading.title ||
        found.anchorHeading !== heading.title ||
        found.sortOrder !== position
      ) {
        updates.push({ id: found.id, title: heading.title, position });
      }
      return found.code;
    }
    const code = newCodes[inserts.length];
    inserts.push({
      lessonId,
      language,
      source: 'TEXT',
      code,
      title: heading.title,
      anchorHeading: heading.title,
      sortOrder: position,
    });
    return code;
  });

  if (inserts.length > 0) {
    await tx.learningPoint.createMany({ data: inserts });
  }
  if (updates.length > 0) {
    const changed = await tx.$executeRaw`
      UPDATE "LearningPoint" AS point
         SET title = changes.title, "anchorHeading" = changes.title, "sortOrder" = changes.position
        FROM unnest(${updates.map(({ id }) => id)}::text[],
                    ${updates.map(({ title }) => title)}::text[],
                    ${updates.map(({ position }) => position)}::integer[])
             AS changes(id, title, position)
       WHERE point.id = changes.id
         AND point."lessonId" = ${lessonId} AND point.language = ${language} AND point.source = 'TEXT'`;
    if (changed !== updates.length) {
      throw new Error('A text learning point disappeared during the course write.');
    }
  }

  const stamped = html === null ? null : stampLearningPoints(html, codes);
  const mirror = headings.map((heading, index) => ({
    code: codes[index],
    heading: heading.title,
    level: 1,
  }));
  return {
    textHtml: stamped,
    textLearningPoints: mirror.length > 0 ? mirror : Prisma.DbNull,
  };
}
