-- Ordered per-course delivery. Heads survive archive/delete and revisions are
-- allocated from a locked row, never from a sequence or wall clock.
BEGIN;
CREATE TABLE "CourseSyncSource" (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  source text NOT NULL CHECK (source ~ '^[a-zA-Z0-9._:-]{1,96}$'),
  bootstrap uuid NOT NULL UNIQUE,
  ready boolean NOT NULL DEFAULT false
);
CREATE TABLE "CourseSyncOperation" (
  id uuid PRIMARY KEY,
  source text NOT NULL,
  state text NOT NULL CHECK (state IN ('preparing','apply','cancel','notify','done','cancelled')),
  changes jsonb NOT NULL CHECK (jsonb_typeof(changes) = 'array' AND jsonb_array_length(changes) > 0),
  -- Preserve the exact bytes across worker hand-off and JSONB key reordering.
  body text,
  digest text,
  launch jsonb,
  due timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  CHECK (state <> 'apply' OR (body IS NOT NULL AND digest IS NOT NULL)),
  CHECK (state <> 'notify' OR launch IS NOT NULL)
);
CREATE INDEX course_sync_due ON "CourseSyncOperation"(due,id)
  WHERE state NOT IN ('done','cancelled');
CREATE TABLE "CourseSyncHead" (
  course text PRIMARY KEY,
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  pending uuid REFERENCES "CourseSyncOperation"(id)
);
CREATE INDEX course_sync_pending ON "CourseSyncHead"(pending) WHERE pending IS NOT NULL;
CREATE INDEX course_sync_seed ON "CourseSyncHead"(course) WHERE revision = 0;

-- Opt-in is persisted. A legacy writer on an old instance cannot commit a
-- live change after cutover. The active operation is transaction-local.
CREATE FUNCTION course_sync_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE
  ids text[];
  key text;
  op text := current_setting('lg.course_sync', true);
BEGIN
  IF NOT EXISTS (SELECT FROM "CourseSyncSource") THEN RETURN NULL; END IF;
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'Course sync requires coordinated replacement';
  ELSIF TG_TABLE_NAME = 'CommerceCourse' THEN
    IF TG_OP <> 'INSERT' AND OLD."liveVersionId" IS NOT NULL
       AND OLD."archivedAt" IS NULL AND OLD."liveStatus" IN ('ONLINE','HIDDEN')
      THEN ids := array_append(ids, OLD.id); END IF;
    IF TG_OP <> 'DELETE' AND NEW."liveVersionId" IS NOT NULL
       AND NEW."archivedAt" IS NULL AND NEW."liveStatus" IN ('ONLINE','HIDDEN')
      THEN ids := array_append(ids, NEW.id); END IF;
  ELSIF TG_TABLE_NAME = 'CourseCatalogueEntry' THEN
    SELECT array_agg(c.id) INTO ids FROM "CommerceCourse" c
    JOIN "CourseVersion" v ON v.id=c."liveVersionId" AND v."courseId"=c.id
    WHERE c."archivedAt" IS NULL AND c."liveStatus" IN ('ONLINE','HIDDEN')
      AND (CASE WHEN v."snapshotData" #> '{course,categoryId}' IS NULL THEN c."categoryId"
                ELSE v."snapshotData" #>> '{course,categoryId}' END) IN (OLD.id,NEW.id);
  ELSE
    IF TG_TABLE_NAME = 'LearningPoint' THEN
      SELECT array_agg(l."courseId") INTO ids FROM "Lesson" l
        WHERE l.id IN (OLD."lessonId", NEW."lessonId");
    ELSIF TG_TABLE_NAME = 'CourseMediaAsset' AND TG_OP = 'INSERT' THEN
      SELECT array_agg(c.id) INTO ids FROM "CommerceCourse" c
      JOIN "CourseVersion" v ON v.id=c."liveVersionId" AND v."courseId"=c.id
      WHERE c.id=NEW."courseId" AND (c."coverAssetId" = NEW.id OR
        v."snapshotData" #>> '{course,coverAssetId}' = NEW.id);
    ELSE
      ids := ARRAY[OLD."courseId", NEW."courseId"];
    END IF;
    SELECT array_agg(c.id) INTO ids FROM "CommerceCourse" c
    WHERE c.id = ANY(ids) AND c."liveVersionId" IS NOT NULL
      AND c."archivedAt" IS NULL AND c."liveStatus" IN ('ONLINE','HIDDEN')
      AND (TG_TABLE_NAME NOT IN ('Lesson','LearningPoint') OR c."trialEnabled")
      AND (TG_TABLE_NAME <> 'CourseVersion' OR c."liveVersionId" IN (OLD.id, NEW.id));
  END IF;
  FOREACH key IN ARRAY coalesce(ids, ARRAY[]::text[]) LOOP
    IF NOT EXISTS (
      SELECT FROM "CourseSyncHead" h JOIN "CourseSyncOperation" o ON o.id=h.pending
      WHERE h.course=key AND h.pending::text=op AND o.state='preparing'
    ) THEN RAISE EXCEPTION 'Live course change requires a confirmed Portal restriction'; END IF;
  END LOOP;
  RETURN NULL;
END;
$$;

CREATE TRIGGER sync_live AFTER INSERT OR DELETE OR UPDATE OF
  id,slug,code,"liveStatus","archivedAt","liveVersionId","categoryId","coverAssetId",
  subtitle,level,tags,"referencePrice",discount,"trialEnabled"
ON "CommerceCourse" FOR EACH ROW EXECUTE FUNCTION course_sync_guard();
CREATE TRIGGER sync_version AFTER INSERT OR UPDATE OF id,"courseId","snapshotData" OR DELETE
  ON "CourseVersion" FOR EACH ROW EXECUTE FUNCTION course_sync_guard();
CREATE TRIGGER sync_category AFTER INSERT OR DELETE OR UPDATE OF id,name,localized
  ON "CourseCatalogueEntry" FOR EACH ROW EXECUTE FUNCTION course_sync_guard();
CREATE TRIGGER sync_trial AFTER INSERT OR DELETE OR UPDATE
  ON "TrialSetting" FOR EACH ROW EXECUTE FUNCTION course_sync_guard();
CREATE TRIGGER sync_lesson AFTER DELETE OR UPDATE OF id,"courseId"
  ON "Lesson" FOR EACH ROW EXECUTE FUNCTION course_sync_guard();
CREATE TRIGGER sync_point AFTER INSERT OR DELETE OR UPDATE OF id,"lessonId",code,language,source
  ON "LearningPoint" FOR EACH ROW EXECUTE FUNCTION course_sync_guard();
CREATE TRIGGER sync_media AFTER INSERT OR DELETE OR UPDATE OF id,"courseId","storageKey"
  ON "CourseMediaAsset" FOR EACH ROW EXECUTE FUNCTION course_sync_guard();
DO $$
DECLARE tab text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['CommerceCourse','CourseVersion','CourseCatalogueEntry',
      'TrialSetting','Lesson','LearningPoint','CourseMediaAsset'] LOOP
    EXECUTE format('CREATE TRIGGER sync_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION course_sync_guard()',tab);
  END LOOP;
END;
$$;
COMMIT;
