import type { PrismaService } from '../prisma/prisma.service';
import { categoryRef } from './localized-fields';

export async function listCourseCategories(prisma: PrismaService) {
  const rows = await prisma.courseCatalogueEntry.findMany({
    where: { parentId: null, status: 'ACTIVE' },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    select: { id: true, name: true, localized: true },
  });
  return rows.map((row) => categoryRef(row));
}
