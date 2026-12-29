-- Keep the published catalogue and its validator in one commit. A separate
-- trigger per source covers older writers without changing their transactions.
BEGIN;

CREATE TABLE "PortalCatalogueRevision" (
    "slot" BIGSERIAL PRIMARY KEY,
    "revision" UUID NOT NULL DEFAULT gen_random_uuid()
);

INSERT INTO "PortalCatalogueRevision" ("revision")
SELECT gen_random_uuid() FROM generate_series(1, 16);

-- Prefer the same slot throughout a transaction. Never wait for another
-- publisher's slot while holding business row locks. Overflow grows only
-- when all visible slots are busy. Sequence gaps do not enter the validator.
CREATE FUNCTION bump_portal_catalogue_revision() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
  UPDATE "PortalCatalogueRevision" SET "revision" = gen_random_uuid()
   WHERE "slot" = (
     SELECT "slot" FROM "PortalCatalogueRevision"
     ORDER BY ("slot" = 1 + txid_current() % 16) DESC, "slot"
     LIMIT 1 FOR UPDATE SKIP LOCKED
   );
  IF NOT FOUND THEN
    INSERT INTO "PortalCatalogueRevision" DEFAULT VALUES;
  END IF;
  RETURN NULL;
END;
$$;

-- This list tracks the inputs of listCourseSnapshot. A draft-only revision,
-- upload part, or bookkeeping change does not update the catalogue vector.
CREATE TRIGGER portal_catalogue_revision
AFTER INSERT OR DELETE OR TRUNCATE OR UPDATE OF
  id, slug, code, "liveStatus", "archivedAt", "liveVersionId", "categoryId", "coverAssetId",
  subtitle, level, tags, "referencePrice", discount
ON "CommerceCourse" FOR EACH STATEMENT EXECUTE FUNCTION bump_portal_catalogue_revision();

CREATE TRIGGER portal_catalogue_revision
AFTER INSERT OR DELETE OR TRUNCATE OR UPDATE OF id, "courseId", "snapshotData"
ON "CourseVersion" FOR EACH STATEMENT EXECUTE FUNCTION bump_portal_catalogue_revision();

CREATE TRIGGER portal_catalogue_revision
AFTER INSERT OR DELETE OR TRUNCATE OR UPDATE OF id, name, localized
ON "CourseCatalogueEntry" FOR EACH STATEMENT EXECUTE FUNCTION bump_portal_catalogue_revision();

CREATE TRIGGER portal_catalogue_revision
AFTER INSERT OR DELETE OR TRUNCATE OR UPDATE OF id, "courseId", "storageKey"
ON "CourseMediaAsset" FOR EACH STATEMENT EXECUTE FUNCTION bump_portal_catalogue_revision();

COMMIT;
