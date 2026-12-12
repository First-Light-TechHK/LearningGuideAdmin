-- No course content is copied. Reconstruct accepted fields from the authenticated,
-- fingerprint-matched request and just the generated identifiers.
CREATE TABLE "LessonStudyReceipt" (
  "lessonId" TEXT NOT NULL REFERENCES "Lesson"("id") ON UPDATE CASCADE ON DELETE CASCADE,
  "actorId" UUID NOT NULL,
  "requestId" UUID NOT NULL,
  "fingerprint" CHAR(64) NOT NULL,
  "revision" INTEGER NOT NULL,
  "generated" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("lessonId", "actorId", "requestId")
);
