-- 首页轮播 Banner（singleton）：working 数据与已发布快照分离。
-- slides 固定为中英文各 3 个槽位：{ "en-GB": [{title,text,cta,href}], "zh-CN": [...] }。

CREATE TABLE "HomepageBanner" (
    "id" TEXT NOT NULL DEFAULT 'singleton',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "slides" JSONB,
    "publishedEnabled" BOOLEAN NOT NULL DEFAULT false,
    "publishedSlides" JSONB,
    "publishedAt" TIMESTAMP(3),
    "publishedBy" UUID,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "HomepageBanner_pkey" PRIMARY KEY ("id")
);
