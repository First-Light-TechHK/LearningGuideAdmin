CREATE TABLE "CoursePackageStagingWrite" (
  "id" TEXT NOT NULL,
  "jobId" TEXT NOT NULL,
  "key" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CoursePackageStagingWrite_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CoursePackageStagingWrite_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "CoursePackageJob"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "CoursePackageStagingWrite_jobId_idx" ON "CoursePackageStagingWrite"("jobId");
