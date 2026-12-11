-- Package import and restore insert explicit codes, bypassing the interactive allocator.
-- Keep the original course_identity scopes and parsing rules, including L1 = L001.
-- The allocator and imports serialize on the same counter row in the same transaction.
BEGIN;

CREATE FUNCTION reserve_course_content_code() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  counter_key text;
  used_number integer;
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'CommerceCourse' THEN
      counter_key := 'course';
      used_number := substring(NEW.code FROM '^C([0-9]{1,9})$')::integer;
    WHEN 'Lesson' THEN
      counter_key := 'lesson:' || NEW."courseId";
      used_number := substring(NEW.code FROM '([0-9]{1,9})$')::integer;
    WHEN 'Exhibit' THEN
      counter_key := 'exhibit:' || NEW."courseId";
      used_number := substring(NEW.code FROM '^E([0-9]{1,9})$')::integer;
  END CASE;

  IF used_number IS NOT NULL THEN
    INSERT INTO "CourseCodeCounter" ("key", "next") VALUES (counter_key, used_number + 1)
    ON CONFLICT ("key") DO UPDATE SET "next" = EXCLUDED."next"
    WHERE "CourseCodeCounter"."next" < EXCLUDED."next";
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER reserve_course_code BEFORE INSERT OR UPDATE OF code ON "CommerceCourse"
  FOR EACH ROW EXECUTE FUNCTION reserve_course_content_code();
CREATE TRIGGER reserve_lesson_code BEFORE INSERT OR UPDATE OF code, "courseId" ON "Lesson"
  FOR EACH ROW EXECUTE FUNCTION reserve_course_content_code();
CREATE TRIGGER reserve_exhibit_code BEFORE INSERT OR UPDATE OF code, "courseId" ON "Exhibit"
  FOR EACH ROW EXECUTE FUNCTION reserve_course_content_code();

-- Include archived lessons. Never renumber content or reduce a counter after deletion.
INSERT INTO "CourseCodeCounter" ("key", "next")
SELECT "key", max(n) + 1
FROM (
  SELECT 'course' AS "key", substring(code FROM '^C([0-9]{1,9})$')::integer AS n
    FROM "CommerceCourse"
  UNION ALL
  SELECT 'lesson:' || "courseId", substring(code FROM '([0-9]{1,9})$')::integer
    FROM "Lesson"
  UNION ALL
  SELECT 'exhibit:' || "courseId", substring(code FROM '^E([0-9]{1,9})$')::integer
    FROM "Exhibit"
) AS existing
WHERE n IS NOT NULL
GROUP BY "key"
ON CONFLICT ("key") DO UPDATE SET "next" = EXCLUDED."next"
WHERE "CourseCodeCounter"."next" < EXCLUDED."next";

COMMIT;
