import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { catalogueIdentity, commerceIdentitySelect } from './course-identity';
import type { CatalogueCourse } from './course-registry';

@Injectable()
export class CatalogueSourceService {
  constructor(private readonly prisma: PrismaService) {}

  async listCourses(
    db: Pick<Prisma.TransactionClient, 'commerceCourse'> = this.prisma,
    includeOffline = false,
  ): Promise<CatalogueCourse[]> {
    const rows = await db.commerceCourse.findMany({
      where: {
        archivedAt: null,
        liveStatus: includeOffline ? { in: ['ONLINE', 'OFFLINE'] } : 'ONLINE',
      },
      orderBy: { code: 'asc' },
      select: {
        ...commerceIdentitySelect,
        ksCourse: { select: { id: true, externalId: true } },
      },
    });
    return rows.map((row) => ({
      externalId: row.id,
      legacyExternalId: row.ksCourse?.externalId ?? undefined,
      title: catalogueIdentity(row).displayTitle ?? '',
      courseCode: row.code,
      courseStatus: row.liveStatus === 'OFFLINE' ? 'offline' : 'active',
      localCourseId: row.ksCourse?.id ?? null,
      lessons: [],
    }));
  }

  async getCourse(externalId: string): Promise<CatalogueCourse | null> {
    return (
      (await this.listCourses()).find((row) => row.externalId === externalId) ??
      null
    );
  }
}
