-- Shared across interchangeable Admin instances. Expiry uses database time.
CREATE TABLE "ReferencePreview" (
  token text PRIMARY KEY,
  "courseId" text NOT NULL REFERENCES "Course"(id) ON DELETE CASCADE,
  "employeeId" text NOT NULL,
  assets text[] NOT NULL,
  equations jsonb NOT NULL CHECK (jsonb_typeof(equations) = 'object'),
  "expiresAt" timestamptz NOT NULL DEFAULT (now() + interval '24 hours')
);
CREATE INDEX "ReferencePreview_expiry" ON "ReferencePreview" ("expiresAt");
CREATE INDEX "ReferencePreview_course" ON "ReferencePreview" ("courseId");

CREATE TABLE ai_evaluation_sessions (
  id text PRIMARY KEY,
  owner text NOT NULL,
  config jsonb NOT NULL,
  snapshot jsonb NOT NULL CHECK (NOT (snapshot->'runtime' ? 'apiKey')),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '30 minutes'),
  lease text,
  lease_until timestamptz,
  CHECK ((lease IS NULL) = (lease_until IS NULL))
);
CREATE INDEX ai_evaluation_sessions_expiry ON ai_evaluation_sessions (expires_at);
