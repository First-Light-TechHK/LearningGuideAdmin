-- A cancelled attempt never replaces the last acknowledged publication.
-- Retain the operation reference, not another copy of its body or digest.
BEGIN;
ALTER TABLE "CourseSyncHead"
  ADD COLUMN confirmed uuid REFERENCES "CourseSyncOperation"(id);
-- Existing development snapshots may be upgraded only when a unique,
-- acknowledged operation accounts for the head. No guessing from timestamps.
WITH receipts AS (
  SELECT o.id, c."courseId", c.revision
  FROM "CourseSyncOperation" o JOIN "CourseSyncSource" s ON s.source=o.source
  CROSS JOIN LATERAL jsonb_to_recordset(o.changes) c("courseId" text, revision integer)
  WHERE o.state IN ('done','notify') AND o.digest ~ '^[0-9a-f]{64}$'
)
UPDATE "CourseSyncHead" h SET confirmed=(
  SELECT r.id FROM receipts r WHERE r."courseId"=h.course AND r.revision=h.revision
) WHERE h.revision>0;
ALTER TABLE "CourseSyncHead"
  ADD CONSTRAINT course_sync_receipt_required CHECK ((revision=0) = (confirmed IS NULL));
COMMIT;
