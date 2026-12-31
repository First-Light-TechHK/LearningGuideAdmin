CREATE TABLE "TutorTranslationQueue" (
  "releaseId" TEXT PRIMARY KEY REFERENCES "Release"(id) ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "TutorCardTranslation" (
  "releaseId" TEXT NOT NULL REFERENCES "Release"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  "cardId" TEXT NOT NULL,
  "sourceHash" TEXT NOT NULL,
  "targetLocale" TEXT NOT NULL,
  policy INTEGER NOT NULL,
  "glossaryHash" TEXT NOT NULL,
  body TEXT,
  origin TEXT,
  revision INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  lease TEXT,
  "nextAttempt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  failure TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("releaseId", "cardId", "sourceHash", "targetLocale"),
  CONSTRAINT "TutorCardTranslation_targetLocale_check" CHECK ("targetLocale" IN ('en-GB', 'zh-CN')),
  CONSTRAINT "TutorCardTranslation_origin_check" CHECK (origin IN ('generated', 'reviewed')),
  CONSTRAINT "TutorCardTranslation_body_origin_check" CHECK ((body IS NULL) = (origin IS NULL))
);

CREATE INDEX "TutorCardTranslation_nextAttempt_idx" ON "TutorCardTranslation" ("nextAttempt");
CREATE INDEX "TutorCardTranslation_reuse_idx" ON "TutorCardTranslation" ("cardId", "sourceHash", "targetLocale", policy, "glossaryHash");

CREATE FUNCTION enqueue_tutor_translations() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "TutorTranslationQueue" ("releaseId") VALUES (NEW.id);
  RETURN NEW;
END;
$$;
CREATE TRIGGER enqueue_tutor_translations AFTER INSERT ON "Release"
FOR EACH ROW WHEN (NEW."snapshotData"->'teachingPackage'->'cards' IS NOT NULL)
EXECUTE FUNCTION enqueue_tutor_translations();

INSERT INTO "TutorTranslationQueue" ("releaseId")
SELECT id FROM "Release" WHERE "snapshotData"->'teachingPackage'->'cards' IS NOT NULL
ON CONFLICT DO NOTHING;
