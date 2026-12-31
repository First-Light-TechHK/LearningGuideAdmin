-- Durable, small manifest per upload. No file bytes or credentials in this table.
CREATE TABLE "MediaUploadSession" (
    "id" TEXT NOT NULL,
    "courseId" TEXT NOT NULL,
    "owner" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "bytesTotal" INTEGER NOT NULL,
    "mimeType" TEXT NOT NULL,
    "maxBytes" INTEGER NOT NULL,
    "chunkKeys" TEXT[] NOT NULL,
    "pendingKeys" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "leaseUntil" TIMESTAMP(3),
    "assetId" TEXT,
    "phase" TEXT NOT NULL DEFAULT 'UPLOADING',
    "revision" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MediaUploadSession_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MediaUploadSession_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "CommerceCourse"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "MediaUploadSession_expiresAt_idx" ON "MediaUploadSession"("expiresAt");
CREATE INDEX "MediaUploadSession_courseId_idx" ON "MediaUploadSession"("courseId");
