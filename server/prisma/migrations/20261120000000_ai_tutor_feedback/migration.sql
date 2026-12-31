CREATE TABLE "ai_tutor_feedback" (
  "id" UUID PRIMARY KEY,
  "dedupe_key" TEXT NOT NULL UNIQUE,
  "course_id" TEXT NOT NULL,
  "record" JSONB NOT NULL,
  "review" JSONB,
  "revision" INTEGER NOT NULL DEFAULT 0,
  "submitted_at" TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX "ai_tutor_feedback_course_time_idx" ON "ai_tutor_feedback" ("course_id", "submitted_at" DESC);
