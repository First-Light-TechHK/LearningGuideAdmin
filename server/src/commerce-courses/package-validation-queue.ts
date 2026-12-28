import { randomUUID } from 'node:crypto';
import type { CoursePackageJob } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';

export type ValidationStage = 'RAW_QUEUED' | 'PACKAGE_QUEUED';
export type InputStage = 'RAW_INPUT' | 'PACKAGE_INPUT';
export type ValidationLease = Pick<CoursePackageJob,
  'id' | 'storageKey' | 'bytesTotal' | 'requestId' | 'packageHash' | 'lockedBy'> & { stage: ValidationStage; lockedBy: string };

type StagingOwner = { id: string; stage: string; lockedBy?: string };

export async function claimPackageValidation(prisma: PrismaService, staleMs: number, jobId?: string) {
  const owner = randomUUID();
  const rows = await prisma.$queryRaw<ValidationLease[]>`
    UPDATE "CoursePackageJob"
    SET "lockedBy" = ${owner}, "lockedAt" = statement_timestamp() AT TIME ZONE 'UTC',
        "heartbeatAt" = statement_timestamp() AT TIME ZONE 'UTC',
        "updatedAt" = statement_timestamp() AT TIME ZONE 'UTC', "attempts" = "attempts" + 1
    WHERE "id" = (
      SELECT id FROM "CoursePackageJob"
      WHERE "kind" = 'IMPORT' AND "status" = 'VALIDATING' AND NOT "cancelRequested"
        AND "stage" IN ('RAW_QUEUED', 'PACKAGE_QUEUED')
        AND (${jobId ?? null}::text IS NULL OR id = ${jobId ?? null})
        AND ("heartbeatAt" IS NULL OR "heartbeatAt" < (statement_timestamp() AT TIME ZONE 'UTC') -
          ${staleMs}::double precision * interval '1 millisecond')
      ORDER BY "createdAt", id FOR UPDATE SKIP LOCKED LIMIT 1
    )
    RETURNING id, "stage", "storageKey", "bytesTotal", "requestId", "packageHash", "lockedBy"
  `;
  return rows[0] ?? null;
}

export async function reservePackageStaging(prisma: PrismaService, owner: StagingOwner, key: string) {
  const receipt = randomUUID();
  // The row lock serializes admission with cancellation and publication. It
  // ends before any storage work, leaving a durable record of the external write.
  const count = await prisma.$executeRaw`
    INSERT INTO "CoursePackageStagingWrite" (id, "jobId", "key")
    SELECT ${receipt}, id, ${key} FROM "CoursePackageJob"
    WHERE id = ${owner.id} AND "kind" = 'IMPORT' AND "status" = 'VALIDATING'
      AND "stage" = ${owner.stage} AND NOT "cancelRequested"
      AND (${owner.lockedBy ?? null}::text IS NULL OR "lockedBy" = ${owner.lockedBy ?? null})
    FOR UPDATE
  `;
  return count === 1 ? receipt : null;
}

export async function settlePackageStaging(prisma: PrismaService, receipt: string) {
  await prisma.$executeRaw`DELETE FROM "CoursePackageStagingWrite" WHERE id = ${receipt}`;
}

export async function hasUnsettledPackageStaging(prisma: PrismaService, jobId: string) {
  const [row] = await prisma.$queryRaw<{ pending: boolean }[]>`
    SELECT EXISTS (SELECT FROM "CoursePackageStagingWrite" WHERE "jobId" = ${jobId}) AS pending
  `;
  return row.pending;
}
