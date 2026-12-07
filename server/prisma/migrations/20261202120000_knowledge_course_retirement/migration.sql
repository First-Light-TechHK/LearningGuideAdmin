ALTER TABLE "Course" ADD COLUMN "retiredSource" JSONB;

CREATE FUNCTION retain_knowledge_course_source() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    UPDATE "Course"
    SET "retiredSource" = jsonb_build_object(
      'id', OLD.id,
      'code', OLD.code,
      'title', (
        SELECT btrim(l.title) FROM "CourseLocalization" l
        WHERE l."courseId" = OLD.id AND btrim(l.title) <> ''
        ORDER BY (l.language = OLD."defaultContentLanguage") DESC, l.language
        LIMIT 1
      ),
      'at', statement_timestamp(),
      'reason', 'source_deleted'
    ), "aiTutorOnline" = false
    WHERE "commerceCourseId" = OLD.id;
    RETURN OLD;
  END IF;

  IF NEW."archivedAt" IS DISTINCT FROM OLD."archivedAt" THEN
    UPDATE "Course" SET "aiTutorOnline" = false
    WHERE "commerceCourseId" = OLD.id AND "aiTutorOnline";
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER retain_knowledge_course_before_source_delete
BEFORE DELETE ON "CommerceCourse"
FOR EACH ROW EXECUTE FUNCTION retain_knowledge_course_source();

CREATE TRIGGER disable_knowledge_tutor_on_archive_transition
BEFORE UPDATE OF "archivedAt" ON "CommerceCourse"
FOR EACH ROW EXECUTE FUNCTION retain_knowledge_course_source();

-- The source row lock serializes writes with archive even for jobs started before the transition.
CREATE FUNCTION assert_knowledge_course_writable(p_course_id text, lock_knowledge boolean DEFAULT false) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  source_id text;
  retired jsonb;
  source_archive timestamp;
BEGIN
  IF lock_knowledge THEN
    PERFORM 1 FROM "Course" WHERE id = p_course_id FOR UPDATE;
  END IF;
  SELECT "commerceCourseId", "retiredSource" INTO source_id, retired
  FROM "Course" WHERE id = p_course_id;
  IF retired IS NOT NULL THEN
    RAISE EXCEPTION 'KNOWLEDGE_COURSE_INACTIVE' USING ERRCODE = '55000';
  END IF;
  IF source_id IS NOT NULL THEN
    SELECT "archivedAt" INTO source_archive FROM "CommerceCourse"
    WHERE id = source_id FOR SHARE;
    IF NOT FOUND OR source_archive IS NOT NULL THEN
      RAISE EXCEPTION 'KNOWLEDGE_COURSE_INACTIVE' USING ERRCODE = '55000';
    END IF;
  END IF;
END;
$$;

CREATE FUNCTION guard_knowledge_course_write() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  course_id text;
BEGIN
  IF TG_TABLE_NAME = 'Course' THEN
    IF TG_OP = 'UPDATE' AND pg_trigger_depth() > 1 THEN
      RETURN NEW;
    END IF;
    course_id := OLD.id;
  ELSIF TG_TABLE_NAME = 'KnowledgeChunk' THEN
    SELECT "courseId" INTO course_id FROM "Release"
    WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD."releaseId" ELSE NEW."releaseId" END;
  ELSE
    course_id := CASE WHEN TG_OP = 'DELETE' THEN OLD."courseId" ELSE NEW."courseId" END;
  END IF;

  IF course_id IS NOT NULL THEN
    PERFORM assert_knowledge_course_writable(course_id);
  END IF;

  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER guard_retired_knowledge_course
BEFORE UPDATE OR DELETE ON "Course"
FOR EACH ROW EXECUTE FUNCTION guard_knowledge_course_write();

CREATE TRIGGER guard_retired_knowledge_page
BEFORE INSERT OR UPDATE OR DELETE ON "Page"
FOR EACH ROW EXECUTE FUNCTION guard_knowledge_course_write();

CREATE TRIGGER guard_retired_knowledge_release
BEFORE INSERT OR UPDATE OR DELETE ON "Release"
FOR EACH ROW EXECUTE FUNCTION guard_knowledge_course_write();

CREATE TRIGGER guard_retired_knowledge_teaching_card
BEFORE INSERT OR UPDATE OR DELETE ON "TutorTeachingCard"
FOR EACH ROW EXECUTE FUNCTION guard_knowledge_course_write();

CREATE TRIGGER guard_retired_knowledge_ai_config
BEFORE INSERT OR UPDATE OR DELETE ON "CourseAiConfig"
FOR EACH ROW EXECUTE FUNCTION guard_knowledge_course_write();

CREATE TRIGGER guard_retired_knowledge_image
BEFORE INSERT OR UPDATE ON "KnowledgeImageAsset"
FOR EACH ROW EXECUTE FUNCTION guard_knowledge_course_write();

CREATE TRIGGER guard_retired_knowledge_index
BEFORE INSERT OR UPDATE OR DELETE ON "KnowledgeChunk"
FOR EACH ROW EXECUTE FUNCTION guard_knowledge_course_write();
