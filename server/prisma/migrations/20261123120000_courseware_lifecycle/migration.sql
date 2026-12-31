BEGIN;

ALTER TABLE "CoursewareVersion"
    ADD COLUMN "archivedAt" TIMESTAMP(3),
    ADD COLUMN "withdrawnAt" TIMESTAMP(3),
    ADD COLUMN "deletedAt" TIMESTAMP(3);

UPDATE "CoursewareVersion"
SET "status" = 'PUBLISHED', "archivedAt" = CURRENT_TIMESTAMP
WHERE "status" = 'ARCHIVED';

COMMIT;
