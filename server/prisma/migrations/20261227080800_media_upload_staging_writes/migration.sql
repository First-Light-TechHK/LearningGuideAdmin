-- Keep terminal staging cleanup scheduled while a chunk writer may still land.
ALTER TABLE "MediaUploadSession"
    ADD COLUMN "stagingWrites" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "stagingWriteUntil" TIMESTAMP(3);
