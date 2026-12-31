import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { HISTORY_ACTIONS } from './publishing.service';
import { lockCourse } from './course-write';
import { summaryTitle } from './course-summary';
import { BANNER_FIELDS, categoryRef } from './localized-fields';
import {
  missingLocalized,
  parseLocalized,
  type Localized,
} from '../common/i18n/localized';
import { employeeNames, operatorName } from './employee-names';

const POPULAR_LIMIT = 6;
const BANNER_LANGUAGES = ['en-GB', 'zh-CN'] as const;
type BannerField = (typeof BANNER_FIELDS)[number];

const PUBLISH_SECTIONS = ['popular', 'banner', 'both', 'home-banner'] as const;
export type OperationsSection = (typeof PUBLISH_SECTIONS)[number];

const HOMEPAGE_LANGUAGES = ['en-GB', 'zh-CN'] as const;
type HomepageLanguage = (typeof HOMEPAGE_LANGUAGES)[number];
const HOMEPAGE_SLIDE_COUNT = 3;
const HOMEPAGE_SLIDE_FIELDS = ['title', 'text', 'cta', 'href'] as const;
export type HomepageSlideField = (typeof HOMEPAGE_SLIDE_FIELDS)[number];
export type HomepageSlide = Record<HomepageSlideField, string>;
export type HomepageSlides = Record<HomepageLanguage, HomepageSlide[]>;

type PopularInput = Array<{ courseId: string; sortOrder?: number }>;
type BannerInput = {
  enabled: boolean;
  courseId?: string | null;
  localized?: Record<string, unknown> | null;
};
type PublishedPopularItem = { courseId: string; sortOrder: number };
type BannerSnapshot = {
  enabled: boolean;
  courseId: string | null;
  localized: Localized<BannerField> | null;
};
type HomepageSnapshot = { enabled: boolean; slides: HomepageSlides };

export type OperationsPublishPayload = {
  popular?: unknown;
  banner?: unknown;
  homeBanner?: unknown;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function badPayload(message: string): never {
  throw new BadRequestException({
    code: 'OPERATIONS_INVALID_PAYLOAD',
    message,
  });
}

function parsePopularPayload(raw: unknown): PopularInput {
  if (!isPlainObject(raw)) badPayload('popular must be an object.');
  if (!Array.isArray(raw.items)) badPayload('popular.items must be an array.');
  return raw.items.map((item, index) => {
    if (!isPlainObject(item)) {
      badPayload(`popular.items[${index}] must be an object.`);
    }
    if (typeof item.courseId !== 'string') {
      badPayload(`popular.items[${index}].courseId must be a string.`);
    }
    if (
      item.sortOrder !== undefined &&
      (typeof item.sortOrder !== 'number' || !Number.isFinite(item.sortOrder))
    ) {
      badPayload(`popular.items[${index}].sortOrder must be a number.`);
    }
    return {
      courseId: item.courseId,
      ...(item.sortOrder !== undefined
        ? { sortOrder: item.sortOrder as number }
        : {}),
    };
  });
}

function parseBannerPayload(raw: unknown): BannerInput {
  if (!isPlainObject(raw)) badPayload('banner must be an object.');
  if (typeof raw.enabled !== 'boolean') {
    badPayload('banner.enabled must be a boolean.');
  }
  let courseId: string | null = null;
  if (raw.courseId !== undefined && raw.courseId !== null) {
    if (typeof raw.courseId !== 'string') {
      badPayload('banner.courseId must be a string or null.');
    }
    courseId = raw.courseId;
  }
  let localized: Record<string, unknown> | null = null;
  if (raw.localized !== undefined && raw.localized !== null) {
    if (!isPlainObject(raw.localized)) {
      badPayload('banner.localized must be an object.');
    }
    localized = raw.localized;
  }
  return { enabled: raw.enabled, courseId, localized };
}

/** 校验 slides 结构：非对象 / 非数组 / 非对象元素 / 非字符串字段 -> 400。 */
function parseHomepageSlidesInput(raw: unknown): Record<string, unknown> {
  if (raw === undefined || raw === null) return {};
  if (!isPlainObject(raw)) badPayload('homeBanner.slides must be an object.');
  for (const language of HOMEPAGE_LANGUAGES) {
    const list = raw[language];
    if (list === undefined || list === null) continue;
    if (!Array.isArray(list)) {
      badPayload(`homeBanner.slides.${language} must be an array.`);
    }
    list.forEach((slide, index) => {
      if (!isPlainObject(slide)) {
        badPayload(
          `homeBanner.slides.${language}[${index}] must be an object.`,
        );
      }
      for (const field of HOMEPAGE_SLIDE_FIELDS) {
        const value = slide[field];
        if (
          value !== undefined &&
          value !== null &&
          typeof value !== 'string'
        ) {
          badPayload(
            `homeBanner.slides.${language}[${index}].${field} must be a string.`,
          );
        }
      }
    });
  }
  return raw;
}

/** 规范化 slides：两种语言恒为 3 个槽位，缺少补空，多余截断，字符串 trim。 */
export function normalizeHomepageSlides(raw: unknown): HomepageSlides {
  const record = isPlainObject(raw) ? raw : {};
  const normalizeSlide = (value: unknown): HomepageSlide => {
    const slide = isPlainObject(value) ? value : {};
    const text = (field: HomepageSlideField) =>
      typeof slide[field] === 'string' ? (slide[field] as string).trim() : '';
    return {
      title: text('title'),
      text: text('text'),
      cta: text('cta'),
      href: text('href'),
    };
  };
  return Object.fromEntries(
    HOMEPAGE_LANGUAGES.map((language) => {
      const list = Array.isArray(record[language])
        ? (record[language] as unknown[])
        : [];
      return [
        language,
        Array.from({ length: HOMEPAGE_SLIDE_COUNT }, (_, index) =>
          normalizeSlide(list[index]),
        ),
      ];
    }),
  ) as HomepageSlides;
}

function homepageSlidesValid(slides: HomepageSlides): boolean {
  return HOMEPAGE_LANGUAGES.every((language) =>
    slides[language].every(
      (slide) =>
        HOMEPAGE_SLIDE_FIELDS.every((field) => slide[field].length > 0) &&
        (slide.href.startsWith('/') || slide.href.startsWith('https://')),
    ),
  );
}

function parseHomeBannerPayload(raw: unknown): {
  enabled: boolean;
  rawSlides: Record<string, unknown>;
} {
  if (!isPlainObject(raw)) badPayload('homeBanner must be an object.');
  if (typeof raw.enabled !== 'boolean') {
    badPayload('homeBanner.enabled must be a boolean.');
  }
  return {
    enabled: raw.enabled,
    rawSlides: parseHomepageSlidesInput(raw.slides),
  };
}

/** 已发布快照里的 Popular Courses（JSON 数组）；缺失或非法数据按空数组处理。 */
function parsePublishedItems(value: unknown): PublishedPopularItem[] {
  if (!Array.isArray(value)) return [];
  const indexed: Array<{ courseId: string; sortOrder: number; index: number }> =
    [];
  value.forEach((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return;
    const record = entry as Record<string, unknown>;
    const courseId =
      typeof record.courseId === 'string' ? record.courseId.trim() : '';
    if (!courseId) return;
    const rawOrder = record.sortOrder;
    const sortOrder =
      typeof rawOrder === 'number' && Number.isFinite(rawOrder)
        ? rawOrder
        : index;
    indexed.push({ courseId, sortOrder, index });
  });
  indexed.sort((a, b) => a.sortOrder - b.sortOrder || a.index - b.index);
  const seen = new Set<string>();
  const items: PublishedPopularItem[] = [];
  for (const item of indexed) {
    if (seen.has(item.courseId)) continue;
    seen.add(item.courseId);
    items.push({ courseId: item.courseId, sortOrder: items.length });
  }
  return items;
}

/**
 * Operations（PRD §19）：Popular Courses + Discovery Banner + Homepage Banner。
 * 修改后 Publish 立即在本环境网站生效；不设草稿、不生成课程版本、不入课程包。
 *
 * 发布快照语义：Save（PUT）只改 working 数据，绝不改动 publishedAt/publishedBy
 * 或 published* 快照；Publish（POST）才把本次内容写入快照并立即生效。
 */
@Injectable()
export class OperationsService {
  constructor(private readonly prisma: PrismaService) {}

  private async resolvedPublishedBy(
    publishedAt: Date | null | undefined,
    publishedBy: string | null | undefined,
  ): Promise<string | null> {
    if (!publishedAt) return null;
    const names = await employeeNames(this.prisma, [publishedBy]);
    return operatorName(names, publishedBy);
  }

  async getPopular() {
    const [entries, state] = await Promise.all([
      this.prisma.popularCourseEntry.findMany({
        orderBy: { sortOrder: 'asc' },
      }),
      this.prisma.popularCoursesState.findUnique({
        where: { id: 'singleton' },
      }),
    ]);
    const courses = entries.length
      ? await this.prisma.commerceCourse.findMany({
          where: {
            id: { in: entries.map((entry) => entry.courseId) },
            archivedAt: null,
          },
          include: { category: true, localizations: true, cover: true },
        })
      : [];
    const courseById = new Map(courses.map((course) => [course.id, course]));
    const publishedAt = state?.publishedAt ?? null;
    return {
      items: entries.map((entry) => {
        const course = courseById.get(entry.courseId);
        return {
          courseId: entry.courseId,
          sortOrder: entry.sortOrder,
          code: course?.code ?? '—',
          title: course
            ? summaryTitle(
                course.localizations,
                course.defaultContentLanguage,
                {
                  slug: course.slug,
                  code: course.code,
                },
              )
            : '—',
          category: categoryRef(course?.category),
          liveStatus: course?.liveStatus ?? 'OFFLINE',
          trialEnabled: course?.trialEnabled ?? false,
          coverUrl: course?.cover
            ? `/api/backoffice/courses/${course.id}/cover`
            : null,
          invalid: !course || course.liveStatus !== 'ONLINE',
        };
      }),
      publishedAt,
      publishedBy: await this.resolvedPublishedBy(publishedAt, state?.publishedBy),
    };
  }

  /**
   * Portal v1 只读投影（`GET /api/portal/v1/popular-courses`）：
   * 仅当 Popular Courses 已 Publish 才返回生效配置；读取已发布快照 publishedItems，
   * 按 sortOrder 升序；已归档 / 非 ONLINE（含 HIDDEN）的课程跳过不展示（§18.1）。
   * 不读取 working entries，避免未发布改动泄漏到学员端。
   */
  async getPublishedPopular(): Promise<{
    published: boolean;
    courses: Array<{ id: string }>;
  }> {
    const state = await this.prisma.popularCoursesState.findUnique({
      where: { id: 'singleton' },
    });
    if (!state?.publishedAt) return { published: false, courses: [] };
    const items = parsePublishedItems(state.publishedItems);
    if (items.length === 0) return { published: true, courses: [] };
    const ids = items.map((item) => item.courseId);
    const courses = await this.prisma.commerceCourse.findMany({
      where: { id: { in: ids }, archivedAt: null, liveStatus: 'ONLINE' },
      select: { id: true, liveStatus: true },
    });
    const online = new Set(
      courses
        .filter(
          (course) =>
            course.liveStatus === undefined ||
            course.liveStatus === 'ONLINE',
        )
        .map((course) => course.id),
    );
    return {
      published: true,
      courses: items
        .filter((item) => online.has(item.courseId))
        .map((item) => ({ id: item.courseId })),
    };
  }

  private async lockPopular(tx: Prisma.TransactionClient) {
    await tx.$queryRaw`SELECT 1 AS locked
      FROM pg_advisory_xact_lock(hashtext('learningguide.admin.operations.popular-courses'))`;
  }

  private async popularCoursesForWrite(
    tx: Prisma.TransactionClient,
    ids: string[],
  ) {
    // Status updates and archive take an exclusive lock on these course rows.
    return tx.$queryRaw<Array<{ id: string; liveStatus: string }>>`
      SELECT id, "liveStatus"::text AS "liveStatus" FROM "CommerceCourse"
      WHERE id IN (${Prisma.join(ids)}) AND "archivedAt" IS NULL
      ORDER BY id FOR SHARE
    `;
  }

  private async writePopularEntries(
    tx: Prisma.TransactionClient,
    entries: PublishedPopularItem[],
  ) {
    const desired = JSON.stringify(
      entries.map((entry) => ({ ...entry, id: randomUUID() })),
    );
    await tx.$executeRaw`
      WITH desired AS (
        SELECT * FROM jsonb_to_recordset(${desired}::jsonb)
          AS item(id text, "courseId" text, "sortOrder" integer)
      ), removed AS (
        DELETE FROM "PopularCourseEntry" AS existing
        WHERE NOT EXISTS (
          SELECT 1 FROM desired WHERE desired."courseId" = existing."courseId"
        )
      )
      INSERT INTO "PopularCourseEntry" ("id", "courseId", "sortOrder")
      SELECT id, "courseId", "sortOrder" FROM desired
      ON CONFLICT ("courseId") DO UPDATE SET "sortOrder" = EXCLUDED."sortOrder"
      WHERE "PopularCourseEntry"."sortOrder" IS DISTINCT FROM EXCLUDED."sortOrder"
    `;
  }

  private async validatePopularForSave(
    tx: Prisma.TransactionClient,
    items: PopularInput,
  ): Promise<void> {
    if (items.length > POPULAR_LIMIT) {
      throw new ConflictException({
        code: 'POPULAR_LIMIT',
        message: 'Popular Courses allows 1–6 courses.',
      });
    }
    const ids = items.map((item) => item.courseId);
    if (new Set(ids).size !== ids.length) {
      throw new ConflictException({
        code: 'POPULAR_DUPLICATE',
        message: 'The same course cannot be added twice.',
      });
    }
    if (ids.length > 0) {
      const courses = await this.popularCoursesForWrite(tx, ids);
      if (courses.length !== ids.length) {
        throw new NotFoundException({
          code: 'COURSE_NOT_FOUND',
          message: 'Course not found.',
        });
      }
      if (courses.some((course) => course.liveStatus !== 'ONLINE')) {
        throw new ConflictException({
          code: 'POPULAR_ONLINE_ONLY',
          message: 'Only Online courses can be added to Popular Courses.',
        });
      }
    }
  }

  /**
   * Publish 先校验数量与重复项。Online 和归档状态只在事务内锁定后检查。
   * 返回按当前顺序归一化后的条目（sortOrder = 0..n-1）。
   */
  private orderedPopularForPublish(items: PopularInput): PublishedPopularItem[] {
    if (items.length < 1 || items.length > POPULAR_LIMIT) {
      throw new ConflictException({
        code: 'OPERATIONS_INVALID',
        message: 'Popular Courses must contain 1–6 courses before publishing.',
      });
    }
    const ids = items.map((item) => item.courseId);
    if (new Set(ids).size !== ids.length) {
      throw new ConflictException({
        code: 'OPERATIONS_INVALID',
        message: 'The same course cannot be added twice.',
      });
    }
    return items
      .map((item, index) => ({
        courseId: item.courseId,
        sortOrder: item.sortOrder ?? index,
        index,
      }))
      .sort((a, b) => a.sortOrder - b.sortOrder || a.index - b.index)
      .map((item, index) => ({ courseId: item.courseId, sortOrder: index }));
  }

  private async checkPopularEligibility(
    tx: Prisma.TransactionClient,
    ordered: PublishedPopularItem[],
  ) {
    const ids = ordered.map((item) => item.courseId);
    const courses = await this.popularCoursesForWrite(tx, ids);
    const online = new Set(
      courses
        .filter((course) => course.liveStatus === 'ONLINE')
        .map((course) => course.id),
    );
    if (ordered.some((item) => !online.has(item.courseId))) {
      throw new ConflictException({
        code: 'OPERATIONS_INVALID',
        message:
          'Replace or remove courses that are no longer Online before publishing.',
      });
    }
  }

  async savePopular(items: PopularInput) {
    await this.prisma.$transaction(async (tx) => {
      await this.lockPopular(tx);
      await this.validatePopularForSave(tx, items);
      await this.writePopularEntries(
        tx,
        items.map((item, index) => ({
          courseId: item.courseId,
          sortOrder: item.sortOrder ?? index,
        })),
      );
    });
    return this.getPopular();
  }

  async getBanner() {
    const banner = await this.prisma.discoveryBanner.findUnique({
      where: { id: 'singleton' },
    });
    const rawCourse = banner?.courseId
      ? await this.prisma.commerceCourse.findUnique({
          where: { id: banner.courseId },
          include: { localizations: true, cover: true },
        })
      : null;
    const course = rawCourse && !rawCourse.archivedAt ? rawCourse : null;
    const invalid =
      Boolean(banner?.enabled) &&
      (!course || course.liveStatus !== 'ONLINE' || !course.trialEnabled);
    const publishedAt = banner?.publishedAt ?? null;
    return {
      enabled: banner?.enabled ?? false,
      // A recovered course may be eligible again while the published slot is still off.
      publishedEnabled: publishedAt ? Boolean(banner?.publishedEnabled) : null,
      courseId: banner?.courseId ?? null,
      localized: banner?.localized
        ? parseLocalized(banner.localized, BANNER_FIELDS)
        : null,
      publishedAt,
      publishedBy: await this.resolvedPublishedBy(
        publishedAt,
        banner?.publishedBy,
      ),
      invalid,
      course: course
        ? {
            id: course.id,
            code: course.code,
            title: summaryTitle(
              course.localizations,
              course.defaultContentLanguage,
              { slug: course.slug, code: course.code },
            ),
            liveStatus: course.liveStatus,
            trialEnabled: course.trialEnabled,
            coverUrl: course.cover
              ? `/api/backoffice/courses/${course.id}/cover`
              : null,
          }
        : null,
    };
  }

  /**
   * Portal v1 只读投影（`GET /api/portal/v1/discovery-banner`）：
   * 只读已发布快照；未发布、关闭显示、课程失效或缺少任一必填文案时返回 banner:null。
   */
  async getPublishedBanner(): Promise<{
    published: boolean;
    banner: {
      courseId: string;
      localized: Record<
        'en-GB' | 'zh-CN',
        { headline: string; subheading: string; buttonLabel: string }
      >;
    } | null;
  }> {
    const banner = await this.prisma.discoveryBanner.findUnique({
      where: { id: 'singleton' },
    });
    if (!banner?.publishedAt) return { published: false, banner: null };
    if (!banner.publishedEnabled) return { published: true, banner: null };
    const courseId =
      typeof banner.publishedCourseId === 'string' &&
      banner.publishedCourseId.trim()
        ? banner.publishedCourseId
        : null;
    const localized = parseLocalized(banner.publishedLocalized, BANNER_FIELDS);
    if (
      !courseId ||
      missingLocalized(localized, BANNER_FIELDS, BANNER_LANGUAGES).length > 0
    ) {
      return { published: true, banner: null };
    }
    const course = await this.prisma.commerceCourse.findUnique({
      where: { id: courseId },
      select: {
        id: true,
        liveStatus: true,
        trialEnabled: true,
        archivedAt: true,
      },
    });
    if (
      !course ||
      course.archivedAt ||
      course.liveStatus !== 'ONLINE' ||
      !course.trialEnabled
    ) {
      return { published: true, banner: null };
    }
    const text = (language: 'en-GB' | 'zh-CN', field: BannerField) =>
      localized[language]?.[field] ?? '';
    const entry = (language: 'en-GB' | 'zh-CN') => ({
      headline: text(language, 'headline'),
      subheading: text(language, 'subheading'),
      buttonLabel: text(language, 'buttonLabel'),
    });
    return {
      published: true,
      banner: {
        courseId,
        localized: { 'en-GB': entry('en-GB'), 'zh-CN': entry('zh-CN') },
      },
    };
  }

  async saveBanner(body: BannerInput) {
    const courseId = body.courseId ?? null;
    const bannerText = body.localized
      ? parseLocalized(body.localized, BANNER_FIELDS)
      : Prisma.DbNull;
    if (courseId) {
      const course = await this.prisma.commerceCourse.findUnique({
        where: { id: courseId },
        select: {
          id: true,
          liveStatus: true,
          trialEnabled: true,
          archivedAt: true,
        },
      });
      if (!course || course.archivedAt)
        throw new NotFoundException({
          code: 'COURSE_NOT_FOUND',
          message: 'Course not found.',
        });
      if (
        body.enabled &&
        (course.liveStatus !== 'ONLINE' || !course.trialEnabled)
      ) {
        throw new ConflictException({
          code: 'OPERATIONS_INVALID',
          message: 'The featured course must be Online with Trial enabled.',
        });
      }
    }
    await this.prisma.discoveryBanner.upsert({
      where: { id: 'singleton' },
      create: {
        id: 'singleton',
        enabled: Boolean(body.enabled),
        courseId,
        localized: bannerText,
      },
      update: {
        enabled: Boolean(body.enabled),
        courseId,
        localized: bannerText,
      },
    });
    return this.getBanner();
  }

  // ===== Homepage Banner（首页轮播，固定 3 个槽位） =====

  async getHomepageBanners() {
    const row = await this.prisma.homepageBanner.findUnique({
      where: { id: 'singleton' },
    });
    const publishedAt = row?.publishedAt ?? null;
    return {
      enabled: row?.enabled ?? false,
      slides: normalizeHomepageSlides(row?.slides),
      publishedAt,
      publishedBy: await this.resolvedPublishedBy(
        publishedAt,
        row?.publishedBy,
      ),
    };
  }

  /** Save 只写 working enabled/slides；绝不触碰 published* 快照或 publishedAt/By。 */
  async saveHomepageBanners(body: {
    enabled?: unknown;
    slides?: unknown;
  }) {
    if (!isPlainObject(body)) {
      badPayload('Homepage Banner body must be an object.');
    }
    if (typeof body.enabled !== 'boolean') {
      badPayload('enabled must be a boolean.');
    }
    const rawSlides = parseHomepageSlidesInput(body.slides);
    const slides = normalizeHomepageSlides(rawSlides);
    const value = slides as unknown as Prisma.InputJsonValue;
    await this.prisma.homepageBanner.upsert({
      where: { id: 'singleton' },
      create: { id: 'singleton', enabled: body.enabled, slides: value },
      update: { enabled: body.enabled, slides: value },
    });
    return this.getHomepageBanners();
  }

  /**
   * Portal v1 只读投影（`GET /api/portal/v1/home-banners`）：
   * 只读已发布快照；未发布返回 {published:false, slides:null}；
   * 隐藏或规范化后仍有缺失 / 非法链接时返回 {published:true, slides:null}。
   */
  async getPublishedHomepageBanners(): Promise<{
    published: boolean;
    slides: HomepageSlides | null;
  }> {
    const row = await this.prisma.homepageBanner.findUnique({
      where: { id: 'singleton' },
    });
    if (!row?.publishedAt) return { published: false, slides: null };
    if (!row.publishedEnabled) return { published: true, slides: null };
    const slides = normalizeHomepageSlides(row.publishedSlides);
    if (!homepageSlidesValid(slides)) {
      return { published: true, slides: null };
    }
    const clean = (language: HomepageLanguage): HomepageSlide[] =>
      slides[language].map(({ title, text, cta, href }) => ({
        title,
        text,
        cta,
        href,
      }));
    return {
      published: true,
      slides: { 'en-GB': clean('en-GB'), 'zh-CN': clean('zh-CN') },
    };
  }

  private homepageSnapshotForPublish(
    enabled: boolean,
    rawSlides: unknown,
  ): HomepageSnapshot {
    const source = isPlainObject(rawSlides) ? rawSlides : {};
    if (enabled) {
      for (const language of HOMEPAGE_LANGUAGES) {
        const list = source[language];
        if (!Array.isArray(list) || list.length !== HOMEPAGE_SLIDE_COUNT) {
          throw new ConflictException({
            code: 'OPERATIONS_INVALID',
            message: `Homepage Banner must contain exactly ${HOMEPAGE_SLIDE_COUNT} slides in both English and Chinese.`,
          });
        }
      }
    }
    const slides = normalizeHomepageSlides(rawSlides);
    if (enabled && !homepageSlidesValid(slides)) {
      throw new ConflictException({
        code: 'OPERATIONS_INVALID',
        message:
          'Homepage Banner slides must fill title, text, button label and a valid link in both languages.',
      });
    }
    return { enabled, slides };
  }

  private async resolveBannerForPublish(
    input: BannerSnapshot,
    db: Prisma.TransactionClient = this.prisma,
  ): Promise<BannerSnapshot> {
    const enabled = Boolean(input.enabled);
    const courseId = input.courseId ?? null;
    if (enabled) {
      if (!courseId) {
        throw new ConflictException({
          code: 'OPERATIONS_INVALID',
          message: 'The featured course must be Online with Trial enabled.',
        });
      }
      const course = await db.commerceCourse.findUnique({
        where: { id: courseId },
        select: {
          id: true,
          liveStatus: true,
          trialEnabled: true,
          archivedAt: true,
        },
      });
      if (
        !course ||
        course.archivedAt ||
        course.liveStatus !== 'ONLINE' ||
        !course.trialEnabled
      ) {
        throw new ConflictException({
          code: 'OPERATIONS_INVALID',
          message: 'The featured course must be Online with Trial enabled.',
        });
      }
      const [missing] = missingLocalized(
        input.localized,
        BANNER_FIELDS,
        BANNER_LANGUAGES,
      );
      if (missing) {
        throw new ConflictException({
          code: 'OPERATIONS_INVALID',
          message: `Discovery Banner ${missing.field} is required (${missing.language}).`,
        });
      }
    } else if (courseId) {
      const course = await db.commerceCourse.findUnique({
        where: { id: courseId },
        select: {
          id: true,
          liveStatus: true,
          trialEnabled: true,
          archivedAt: true,
        },
      });
      if (!course || course.archivedAt) {
        throw new NotFoundException({
          code: 'COURSE_NOT_FOUND',
          message: 'Course not found.',
        });
      }
    }
    return { enabled, courseId, localized: input.localized };
  }

  /**
   * 运营位 Publish：立即生效，写 History，不生成课程版本。
   * payload 可选携带当前表单（popular / banner / homeBanner）；提供时先完整校验，
   * 再在同一事务里写入 working 数据、发布快照、发布时间/操作人与 History。
   * 任一校验失败整批不落库。不提供 payload 时沿用已保存的 working 数据（兼容旧调用）。
   */
  async publish(
    section: string,
    actorEmployeeId: string | null,
    reason?: string,
    payload?: OperationsPublishPayload,
  ) {
    if (
      typeof section !== 'string' ||
      !PUBLISH_SECTIONS.includes(section as OperationsSection)
    ) {
      throw new BadRequestException({
        code: 'OPERATIONS_INVALID_SECTION',
        message: 'Invalid operations section.',
      });
    }
    if (payload !== undefined && !isPlainObject(payload)) {
      badPayload('Publish payload must be an object.');
    }
    const normalizedSection = section as OperationsSection;
    const sections: Array<'popular' | 'banner' | 'home-banner'> =
      normalizedSection === 'both'
        ? ['popular', 'banner']
        : [normalizedSection];

    const popularInput =
      sections.includes('popular') && payload?.popular !== undefined
        ? this.orderedPopularForPublish(parsePopularPayload(payload.popular))
        : null;
    let bannerSnapshot: BannerSnapshot | null = null;
    let bannerPayloadProvided = false;
    let homepageSnapshot: HomepageSnapshot | null = null;
    let homepagePayloadProvided = false;

    if (sections.includes('banner')) {
      if (payload?.banner !== undefined) {
        bannerPayloadProvided = true;
        const body = parseBannerPayload(payload.banner);
        const localized = body.localized
          ? parseLocalized(body.localized, BANNER_FIELDS)
          : null;
        bannerSnapshot = await this.resolveBannerForPublish({
          enabled: body.enabled,
          courseId: body.courseId ?? null,
          localized,
        });
      } else {
        const row = await this.prisma.discoveryBanner.findUnique({
          where: { id: 'singleton' },
        });
        bannerSnapshot = await this.resolveBannerForPublish({
          enabled: Boolean(row?.enabled),
          courseId: row?.courseId ?? null,
          localized: row?.localized
            ? parseLocalized(row.localized, BANNER_FIELDS)
            : null,
        });
      }
    }

    if (sections.includes('home-banner')) {
      if (payload?.homeBanner !== undefined) {
        homepagePayloadProvided = true;
        const body = parseHomeBannerPayload(payload.homeBanner);
        homepageSnapshot = this.homepageSnapshotForPublish(
          body.enabled,
          body.rawSlides,
        );
      } else {
        const row = await this.prisma.homepageBanner.findUnique({
          where: { id: 'singleton' },
        });
        homepageSnapshot = this.homepageSnapshotForPublish(
          Boolean(row?.enabled),
          row?.slides,
        );
      }
    }

    const publishedAt = await this.prisma.$transaction(async (tx) => {
      let popularSnapshot: PublishedPopularItem[] | null = null;
      if (sections.includes('popular')) {
        await this.lockPopular(tx);
        popularSnapshot =
          popularInput ??
          this.orderedPopularForPublish(
            await tx.popularCourseEntry.findMany({
              orderBy: { sortOrder: 'asc' },
            }),
          );
        await this.checkPopularEligibility(tx, popularSnapshot);
      }
      // Status and Trial changes take this same lock. Recheck before any snapshot writes.
      if (bannerSnapshot?.enabled && bannerSnapshot.courseId) {
        await lockCourse(tx, bannerSnapshot.courseId);
        await this.resolveBannerForPublish(bannerSnapshot, tx);
      }
      const now = new Date();
      if (popularSnapshot) {
        if (popularInput) await this.writePopularEntries(tx, popularSnapshot);
        const publishedItems =
          popularSnapshot as unknown as Prisma.InputJsonValue;
        await tx.popularCoursesState.upsert({
          where: { id: 'singleton' },
          create: {
            id: 'singleton',
            publishedItems,
            publishedAt: now,
            publishedBy: actorEmployeeId,
          },
          update: {
            publishedItems,
            publishedAt: now,
            publishedBy: actorEmployeeId,
          },
        });
      }
      if (sections.includes('banner') && bannerSnapshot) {
        const localizedValue =
          bannerSnapshot.localized ?? Prisma.DbNull;
        const workingUpdate = bannerPayloadProvided
          ? {
              enabled: bannerSnapshot.enabled,
              courseId: bannerSnapshot.courseId,
              localized: localizedValue,
            }
          : {};
        await tx.discoveryBanner.upsert({
          where: { id: 'singleton' },
          create: {
            id: 'singleton',
            enabled: bannerSnapshot.enabled,
            courseId: bannerSnapshot.courseId,
            localized: localizedValue,
            publishedEnabled: bannerSnapshot.enabled,
            publishedCourseId: bannerSnapshot.courseId,
            publishedLocalized: localizedValue,
            publishedAt: now,
            publishedBy: actorEmployeeId,
          },
          update: {
            ...workingUpdate,
            publishedEnabled: bannerSnapshot.enabled,
            publishedCourseId: bannerSnapshot.courseId,
            publishedLocalized: localizedValue,
            publishedAt: now,
            publishedBy: actorEmployeeId,
          },
        });
      }
      if (sections.includes('home-banner') && homepageSnapshot) {
        const slidesValue =
          homepageSnapshot.slides as unknown as Prisma.InputJsonValue;
        const workingUpdate = homepagePayloadProvided
          ? {
              enabled: homepageSnapshot.enabled,
              slides: slidesValue,
            }
          : {};
        await tx.homepageBanner.upsert({
          where: { id: 'singleton' },
          create: {
            id: 'singleton',
            enabled: homepageSnapshot.enabled,
            slides: slidesValue,
            publishedEnabled: homepageSnapshot.enabled,
            publishedSlides: slidesValue,
            publishedAt: now,
            publishedBy: actorEmployeeId,
          },
          update: {
            ...workingUpdate,
            publishedEnabled: homepageSnapshot.enabled,
            publishedSlides: slidesValue,
            publishedAt: now,
            publishedBy: actorEmployeeId,
          },
        });
      }
      await tx.courseAuthoringActivity.create({
        data: {
          courseId: null,
          actorEmployeeId,
          action: HISTORY_ACTIONS.OPERATIONS_PUBLISH,
          detail: { section: normalizedSection, reason: reason ?? null },
        },
      });
      return now;
    });
    return { publishedAt, section: normalizedSection };
  }
}
