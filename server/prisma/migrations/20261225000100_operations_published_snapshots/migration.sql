-- Operations 发布快照：working 数据与已发布快照分离。
-- 历史数据：已有 publishedAt 的行，其 working 字段即当时已发布内容，回填为快照。

ALTER TABLE "DiscoveryBanner"
    ADD COLUMN "publishedEnabled" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "publishedCourseId" TEXT,
    ADD COLUMN "publishedLocalized" JSONB;

UPDATE "DiscoveryBanner"
SET "publishedEnabled" = "enabled",
    "publishedCourseId" = "courseId",
    "publishedLocalized" = "localized"
WHERE "publishedAt" IS NOT NULL;

ALTER TABLE "PopularCoursesState"
    ADD COLUMN "publishedItems" JSONB;

UPDATE "PopularCoursesState" s
SET "publishedItems" = COALESCE(
    (
        SELECT jsonb_agg(
            jsonb_build_object('courseId', e."courseId", 'sortOrder', e."sortOrder")
            ORDER BY e."sortOrder" ASC, e."id" ASC
        )
        FROM "PopularCourseEntry" e
    ),
    '[]'::jsonb
)
WHERE s."publishedAt" IS NOT NULL;
