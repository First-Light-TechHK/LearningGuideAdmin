BEGIN;
LOCK TABLE "Page", "Release", "TutorTeachingCard" IN SHARE ROW EXCLUSIVE MODE;

ALTER TABLE "KnowledgeImageAsset" ADD COLUMN "objectKey" TEXT;
CREATE UNIQUE INDEX "KnowledgeImageAsset_objectKey_key" ON "KnowledgeImageAsset"("objectKey");

CREATE TABLE "KnowledgeImageReference" (
  "ownerType" TEXT NOT NULL,
  "ownerId" TEXT NOT NULL,
  "storageKey" TEXT NOT NULL,
  PRIMARY KEY ("ownerType", "ownerId", "storageKey"),
  CONSTRAINT "KnowledgeImageReference_storageKey_fkey"
    FOREIGN KEY ("storageKey") REFERENCES "KnowledgeImageAsset"("storageKey")
    ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "KnowledgeImageReference_storageKey_idx" ON "KnowledgeImageReference"("storageKey");

CREATE TABLE "KnowledgeImageReclaim" (
  "objectKey" TEXT PRIMARY KEY,
  "queuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "KnowledgeImageReclaim_queuedAt_objectKey_idx" ON "KnowledgeImageReclaim"("queuedAt", "objectKey");

-- Pages and review evidence use managed URLs. Teaching packages and tutor cards
-- also store the same-course image name as a structured reference.
CREATE FUNCTION knowledge_image_keys(course_id text, source jsonb)
RETURNS TABLE ("storageKey" text) LANGUAGE sql IMMUTABLE AS $$
  WITH objects AS (
    SELECT item FROM jsonb_path_query(source, 'strict $.** ? (@.type() == "object")') AS item
  )
  SELECT DISTINCT url FROM (
    SELECT 'knowledge-pages/' || match[2] || '/' || match[3] AS url
    FROM objects CROSS JOIN LATERAL (
      SELECT item->>'contentMd' AS text
      UNION ALL SELECT item->>'answerMd'
      UNION ALL SELECT value FROM jsonb_array_elements_text(
        CASE WHEN jsonb_typeof(item->'evidence')='array' THEN item->'evidence' ELSE '[]'::jsonb END)
    ) AS fields
    CROSS JOIN LATERAL regexp_matches(fields.text,
      '(^|[[:space:]("''<\[])/api/files/images/([^/[:space:]()<>"]+)/([0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(png|jpg|gif|webp))(?=$|[^0-9a-z._-])',
      'gi') AS match
    UNION ALL
    SELECT 'knowledge-pages/' || course_id || '/' || (item->>'value')
    FROM objects WHERE item->>'kind'='image'
      AND item->>'value' ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(png|jpg|gif|webp)$'
  ) AS urls;
$$;

-- Populate protection for existing managed objects before enabling every live writer.
INSERT INTO "KnowledgeImageReference" ("ownerType", "ownerId", "storageKey")
SELECT source.kind, source.id, ref."storageKey"
FROM (
  SELECT 'Page' AS kind, id::text, "courseId", jsonb_build_object('contentMd', "contentMd") AS content FROM "Page"
  UNION ALL SELECT 'Release', id::text, "courseId", "snapshotData" FROM "Release"
  UNION ALL SELECT 'TutorTeachingCard', id::text, "courseId", jsonb_build_array(draft, approved) FROM "TutorTeachingCard"
) AS source
CROSS JOIN LATERAL knowledge_image_keys(source."courseId", source.content) AS ref
JOIN "KnowledgeImageAsset" AS asset USING ("storageKey");

CREATE FUNCTION sync_knowledge_image_references()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  content jsonb;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    DELETE FROM "KnowledgeImageReference" WHERE "ownerType"=TG_TABLE_NAME AND "ownerId"=OLD.id::text;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN NULL; END IF;
  CASE TG_TABLE_NAME
    WHEN 'Page' THEN content := jsonb_build_object('contentMd', NEW."contentMd");
    WHEN 'Release' THEN content := NEW."snapshotData";
    WHEN 'TutorTeachingCard' THEN content := jsonb_build_array(NEW.draft, NEW.approved);
  END CASE;
  -- The FK takes a shared lock on each asset until the content commits. A
  -- concurrently reclaimed or absent asset makes the content write fail.
  INSERT INTO "KnowledgeImageReference" ("ownerType", "ownerId", "storageKey")
  SELECT TG_TABLE_NAME, NEW.id::text, ref."storageKey"
  FROM knowledge_image_keys(NEW."courseId", content) AS ref ORDER BY ref."storageKey";
  RETURN NULL;
END;
$$;

CREATE TRIGGER page_knowledge_image_references
AFTER INSERT OR UPDATE OF "contentMd", "courseId" OR DELETE ON "Page"
FOR EACH ROW EXECUTE FUNCTION sync_knowledge_image_references();
CREATE TRIGGER release_knowledge_image_references
AFTER INSERT OR UPDATE OF "snapshotData", "courseId" OR DELETE ON "Release"
FOR EACH ROW EXECUTE FUNCTION sync_knowledge_image_references();
CREATE TRIGGER teaching_card_knowledge_image_references
AFTER INSERT OR UPDATE OF draft, approved, "courseId" OR DELETE ON "TutorTeachingCard"
FOR EACH ROW EXECUTE FUNCTION sync_knowledge_image_references();

COMMIT;
