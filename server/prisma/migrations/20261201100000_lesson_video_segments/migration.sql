CREATE TABLE "LessonVideoSegment" (
    "localizationId" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "durationSeconds" INTEGER,
    "sortOrder" INTEGER NOT NULL,
    CONSTRAINT "LessonVideoSegment_pkey" PRIMARY KEY ("localizationId", "id")
);
CREATE UNIQUE INDEX "LessonVideoSegment_localizationId_sortOrder_key"
    ON "LessonVideoSegment"("localizationId", "sortOrder");
CREATE INDEX "LessonVideoSegment_assetId_idx" ON "LessonVideoSegment"("assetId");
ALTER TABLE "LessonVideoSegment" ADD CONSTRAINT "LessonVideoSegment_localizationId_fkey"
    FOREIGN KEY ("localizationId") REFERENCES "LessonLocalization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LessonVideoSegment" ADD CONSTRAINT "LessonVideoSegment_assetId_fkey"
    FOREIGN KEY ("assetId") REFERENCES "CourseMediaAsset"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "LearningPoint" ADD COLUMN "videoSegmentId" TEXT;
ALTER TABLE "ExhibitTrigger" ADD COLUMN "videoSegmentId" TEXT;
DROP INDEX "ExhibitTrigger_lessonId_language_exhibitId_timeSeconds_key";
CREATE UNIQUE INDEX "ExhibitTrigger_unique_video_segment_time"
    ON "ExhibitTrigger"("lessonId", "language", "exhibitId", "timeSeconds", "videoSegmentId");
CREATE UNIQUE INDEX "ExhibitTrigger_unique_legacy_video_time"
    ON "ExhibitTrigger"("lessonId", "language", "exhibitId", "timeSeconds")
    WHERE "videoSegmentId" IS NULL;
