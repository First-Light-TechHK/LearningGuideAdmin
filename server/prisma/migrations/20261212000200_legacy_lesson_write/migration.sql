-- Optional one-row provenance for the last legacy lesson patch. No backfill:
-- pre-migration rows cannot prove disjoint edits, so they keep strict CAS.
CREATE TABLE "LessonLegacyWrite" (
  "lessonId" TEXT PRIMARY KEY REFERENCES "Lesson"("id") ON UPDATE CASCADE ON DELETE CASCADE,
  "revision" INTEGER NOT NULL,
  "language" TEXT NOT NULL,
  "fields" TEXT[] NOT NULL,
  CHECK (cardinality("fields") > 0 AND "fields" <@ ARRAY['title', 'description', 'textHtml']::text[])
);
