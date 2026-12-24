-- The current unique code alone cannot protect an older published/package ID
-- after an edit. Claim every code in the same transaction as its course row.
BEGIN;
LOCK TABLE "CommerceCourse" IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE "CourseCodeReservation" (
  code text PRIMARY KEY,
  "courseId" text REFERENCES "CommerceCourse"(id) ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "CourseCodeReservation_courseId_idx" ON "CourseCodeReservation" ("courseId");

-- Match trimmed ASCII identifiers, independent of the database locale.
CREATE FUNCTION course_code_key(raw_code text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT upper(btrim(raw_code, E' \t\n\r\f\013\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff') COLLATE "C")
$$;

-- Keep archived rows. Do not silently transfer an ambiguous legacy ID to
-- either course, or change any existing code, version or external reference.
WITH used AS (
  SELECT course_code_key(code) AS code, id AS owner FROM "CommerceCourse"
  UNION ALL
  SELECT course_code_key("snapshotData" #>> '{course,code}'), "courseId"
    FROM "CourseVersion"
    WHERE jsonb_typeof("snapshotData" #> '{course,code}') = 'string'
      -- Old JSON has no length constraint. A corrupt, unindexable text blob
      -- must not abort the upgrade. Current IDs come from the unique column above.
      AND octet_length(course_code_key("snapshotData" #>> '{course,code}')) <= 2048
)
INSERT INTO "CourseCodeReservation" (code, "courseId")
SELECT code, CASE WHEN min(owner) = max(owner) THEN min(owner) END
FROM used WHERE code <> '' GROUP BY code;

CREATE FUNCTION claim_course_code() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  normalized text := course_code_key(NEW.code);
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.code = NEW.code THEN RETURN NEW; END IF;
  -- A course may revert to one of its own codes. For any other owner the
  -- primary key rejects the write, even for two concurrent first claims.
  INSERT INTO "CourseCodeReservation" (code, "courseId")
    SELECT normalized, NEW.id
    WHERE NOT EXISTS (
      SELECT 1 FROM "CourseCodeReservation"
      WHERE code = normalized AND "courseId" = NEW.id
    );
  RETURN NEW;
END;
$$;

-- The existing BEFORE trigger advances the Cnnn counter. Both roll back on conflict.
CREATE TRIGGER claim_course_code AFTER INSERT OR UPDATE OF code ON "CommerceCourse"
  FOR EACH ROW EXECUTE FUNCTION claim_course_code();
COMMIT;
