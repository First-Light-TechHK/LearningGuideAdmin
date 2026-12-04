import type { Prisma } from '@prisma/client';
import { lockCourseRow } from '../src/prisma/course-lock';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  expandReferenceCard,
  migrateReferenceContent,
} from '../src/releases/reference-card-content';
import { cellKey } from '../src/releases/teaching-sheet-rows';

async function main(args: string[]) {
  if (args.includes('--help')) {
    console.log('migrate-reference-content.ts <course-id> [--apply]');
    return;
  }
  const [courseId, mode] = args;
  const apply = mode === '--apply';
  if (
    !courseId ||
    courseId.startsWith('-') ||
    args.length > 2 ||
    (mode && !apply)
  ) {
    throw new Error(
      'Provide a course ID. Add --apply to write the reviewed migration.',
    );
  }
  const prisma = new PrismaService();
  try {
    const result = await prisma.$transaction(
      async (tx) => {
        if (apply) await lockCourseRow(tx, courseId);
        await tx.course.findUniqueOrThrow({
          where: { id: courseId },
          select: { id: true },
        });
        const rows = await tx.tutorTeachingCard.findMany({
          where: {
            courseId,
            deletedAt: null,
            draft: { path: ['type'], equals: 'ref_obj' },
          },
          select: { id: true, draft: true, approved: true },
        });
        const blockers = new Set<string>();
        const owners = new Map<string, string>();
        const updates: {
          id: string;
          draft?: Prisma.InputJsonObject;
          approved?: Prisma.InputJsonObject;
        }[] = [];
        for (const row of rows) {
          try {
            const draft = migrateReferenceContent(row.draft, row.id);
            const approved = migrateReferenceContent(row.approved, row.id);
            for (const version of [
              draft ?? row.draft,
              approved ?? row.approved,
            ]) {
              const projected = expandReferenceCard(
                version,
                row.id,
              ) as Prisma.InputJsonObject | null;
              if (projected?.type !== 'ref_obj') continue;
              const payload =
                projected.approvedPayload as Prisma.InputJsonObject;
              const codes = [
                payload.code,
                ...((payload.aliases as string[] | undefined) ?? []),
              ];
              for (const code of codes) {
                if (typeof code !== 'string' || !code.trim())
                  throw new Error('Missing reference number');
                const key = cellKey(code);
                const owner = owners.get(key);
                if (owner && owner !== row.id) {
                  blockers.add(owner);
                  blockers.add(row.id);
                }
                owners.set(key, row.id);
              }
            }
            if (draft || approved)
              updates.push({ id: row.id, draft, approved });
          } catch {
            blockers.add(row.id);
          }
        }
        if (apply && !blockers.size) {
          for (const { id, ...data } of updates) {
            await tx.tutorTeachingCard.update({ where: { id }, data });
          }
        }
        return {
          checked: rows.length,
          candidates: updates.length,
          migrated: apply && !blockers.size ? updates.length : 0,
          blockers: [...blockers],
        };
      },
      { timeout: 60000 },
    );
    console.log(JSON.stringify(result, null, 2));
    if (result.blockers.length) process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

void main(process.argv.slice(2)).catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
