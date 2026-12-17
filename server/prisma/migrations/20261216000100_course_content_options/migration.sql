-- Keep legacy courses readable without rewriting existing drafts or snapshots.
ALTER TABLE "ExhibitTrigger" ADD COLUMN "endTimeSeconds" INTEGER;
ALTER TABLE "CourseLocalization" ADD COLUMN "licensor" TEXT;
ALTER TABLE "ApplicationTest" ADD COLUMN "questions" JSONB;
