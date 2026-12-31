-- Only immutable blobs live in the private staging store. The generation fences
-- parse, preview and commit, including a worker returning after its lease expired.
BEGIN;
CREATE TABLE "TeachingWorkbookUpload" (
  id text PRIMARY KEY,
  "courseId" text REFERENCES "Course"(id) ON DELETE SET NULL,
  "employeeId" text NOT NULL,
  bytes integer NOT NULL CHECK (bytes BETWEEN 1 AND 104857600),
  kinds text[] NOT NULL CHECK (cardinality(kinds)>0),
  state text NOT NULL DEFAULT 'uploading' CHECK (state IN
      ('uploading','waiting','reading','ready','saving','saved','failed','cancelled')),
  "readAttempts" integer NOT NULL DEFAULT 0 CHECK ("readAttempts" >= 0),
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  "createdAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
  "expiresAt" timestamptz NOT NULL DEFAULT (clock_timestamp() + interval '1 hour'),
  "leaseUntil" timestamptz,
  document text,
  digest text CHECK (digest ~ '^[a-f0-9]{64}$'),
  issues jsonb,
  unconfirmed boolean NOT NULL DEFAULT false,
  signature text CHECK (signature ~ '^[a-f0-9]{64}$'),
  saved integer CHECK (saved >= 0),
  CHECK ((state IN ('reading','saving')) = ("leaseUntil" IS NOT NULL)),
  CHECK ((document IS NULL) = (digest IS NULL)),
  CHECK (state NOT IN ('ready','saving') OR document IS NOT NULL),
  CHECK ((state = 'saved') = (saved IS NOT NULL)),
  CHECK ((state = 'saved') = (signature IS NOT NULL))
);
CREATE INDEX teaching_workbook_expiry ON "TeachingWorkbookUpload" ("expiresAt");
CREATE INDEX teaching_workbook_queue ON "TeachingWorkbookUpload" (state,"createdAt");
CREATE INDEX teaching_workbook_course ON "TeachingWorkbookUpload" ("courseId");
CREATE TABLE "TeachingWorkbookChunk" (
  upload text NOT NULL REFERENCES "TeachingWorkbookUpload"(id) ON DELETE CASCADE,
  part integer NOT NULL CHECK (part BETWEEN 0 AND 19),
  bytes integer NOT NULL CHECK (bytes BETWEEN 1 AND 5242880),
  digest text NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
  object text NOT NULL UNIQUE,
  "writeUntil" timestamptz,
  PRIMARY KEY (upload,part)
);
COMMIT;
