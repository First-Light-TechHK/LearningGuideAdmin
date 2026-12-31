ALTER TABLE "Lesson" ADD COLUMN "courseware" JSONB NOT NULL DEFAULT '{}';

CREATE TABLE "Courseware" (
    "id" TEXT NOT NULL PRIMARY KEY
);

CREATE TABLE "CoursewareVersion" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "coursewareId" TEXT NOT NULL REFERENCES "Courseware"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "label" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT' CHECK ("status" IN ('DRAFT', 'PUBLISHED', 'ARCHIVED')),
    "manifest" JSONB NOT NULL,
    "files" JSONB NOT NULL,
    "sha256" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX "CoursewareVersion_coursewareId_label_key" ON "CoursewareVersion"("coursewareId", "label");
