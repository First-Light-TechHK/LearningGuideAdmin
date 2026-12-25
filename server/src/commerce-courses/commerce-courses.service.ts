import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CourseStorageService } from './storage.service';
import { pickSummaryLocalization, summaryTitle } from './course-summary';
import { HISTORY_ACTIONS, PublishingService } from './publishing.service';
import { writeLessonFields } from './study-write';
import type { LegacyLessonEdit, LegacyRevision } from './course-write';
import { lockCourse, runCourseWrite, type CourseTx } from './course-write';
import {
  assertCategoryBinding,
  changeCourseCode,
  COURSE_LANGUAGES,
  DEFAULT_LANGUAGE,
  DEFAULT_LEARNING_MODE,
  localizationData,
  nullableText,
  parseInformation,
  parseLanguage,
  parseLearningLanguages,
  parseLearningMode,
  parseLocalizationPatch,
  parseOptionalLanguage,
  parseTitles,
  type CourseLanguage,
  type LearningMode,
  type LocalizationPatch,
} from './course-info';
import { overviewProblem } from './course-overview';
import { lessonVideoDuration } from './lesson-video-segments';
import { categoryRef } from './localized-fields';
import {
  allocate,
  allocateCourseCode,
  allocateCourseCodeForPrefix,
  formatLessonCode,
  lessonCounterKey,
  peekCourseCode,
  peekCourseCodeForPrefix,
} from './code-allocator';
import {
  courseCodeDetailsForCategory,
  courseCodeFormatMessage,
  courseCodeMatchesCategory,
  courseCodePrefixForCategory,
  customLessonNumberingEnabled,
  effectiveLessonNumber,
  formatLessonId,
  parseLessonNumber,
  retiredLessonCode,
  temporaryLessonCode,
} from './lesson-numbering';
import { optionalString } from './input';
import { lessonListVersion } from './lesson-list-version';
import { withDefaultLanguageTests } from './lesson-tests';

/** 新建请求体：新写法带 `titles`；旧写法 `title` + `language` 照常接受。 */
export interface CourseCreateBody {
  /** 已忽略：Course ID 由服务器分配（PRD L255），响应里是真实的编号。 */
  code?: string;
  /** 已忽略：slug 由服务器按课程名生成。 */
  slug?: string;
  title?: string;
  language?: string;
  titles?: Record<string, string>;
  learningMode?: string;
  defaultContentLanguage?: string;
  learningLanguages?: string[];
  subtitle?: string | null;
  categoryId?: string | null;
}

export interface CourseUpdateBody {
  code?: string;
  slug?: string;
  learningMode?: string;
  defaultContentLanguage?: string;
  learningLanguages?: string[];
  subtitle?: string | null;
  level?: string | null;
  categoryId?: string | null;
}

/** 新建课时请求体：新写法带 `titles`；旧写法 `title` + `language` 照常接受。 */
export interface LessonCreateBody {
  /** 已忽略：Lesson ID 由服务器分配。 */
  code?: string;
  /** Sandbox：必填的手动 Lesson Number（1..9999）。 */
  lessonNumber?: unknown;
  language?: string;
  title?: string;
  titles?: Record<string, string>;
}

export interface LessonUpdateBody {
  /** 只能和现有的一致；不同就 400 LESSON_ID_IMMUTABLE。 */
  code?: string;
  /** Sandbox：改号时传新的 Lesson Number（1..9999）。 */
  lessonNumber?: unknown;
  /** 已忽略：改位置用 reorder。 */
  sortOrder?: number;
  language?: string;
  title?: string;
  description?: string | null;
  textHtml?: string | null;
}

/** 校验、整理过的更新字段。 */
interface CourseUpdatePatch {
  code?: string;
  slug?: string;
  learningMode?: LearningMode;
  defaultContentLanguage?: CourseLanguage;
  learningLanguages?: CourseLanguage[];
  subtitle?: string | null;
  level?: string | null;
  categoryId?: string | null;
}

/** 课程列表/详情/工作流（v2）�?*/
@Injectable()
export class CommerceCoursesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: CourseStorageService,
    private readonly publishing: PublishingService,
  ) {}

  /** 读取课程封面的存储位置（Admin 预览用）。 */
  async getCoverBytes(id: string): Promise<{
    storageKey: string;
    extension: string;
    size: number | null;
  } | null> {
    const course = await this.prisma.commerceCourse.findUnique({
      where: { id },
      select: {
        cover: { select: { storageKey: true, extension: true, size: true } },
      },
    });
    if (!course?.cover) return null;
    return {
      storageKey: course.cover.storageKey,
      extension: course.cover.extension,
      size: course.cover.size,
    };
  }

  /** 读取课程某媒体资产的存储位置（Admin 预览用，仅限该课程内资产）。 */
  async getMediaBytes(
    id: string,
    assetId: string,
  ): Promise<{
    storageKey: string;
    extension: string;
    size: number | null;
  } | null> {
    const asset = await this.prisma.courseMediaAsset.findUnique({
      where: { id: assetId },
      select: { courseId: true, storageKey: true, extension: true, size: true },
    });
    if (!asset || asset.courseId !== id) return null;
    return {
      storageKey: asset.storageKey,
      extension: asset.extension,
      size: asset.size,
    };
  }

  async list(query: {
    search?: string;
    lifecycleStatus?: string;
    liveStatus?: string;
    categoryId?: string;
    page?: number;
    pageSize?: number;
  }) {
    const page = Math.max(1, query.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, query.pageSize ?? 10));
    const where: Prisma.CommerceCourseWhereInput = { archivedAt: null };
    if (query.lifecycleStatus)
      where.lifecycleStatus = query.lifecycleStatus as never;
    if (query.liveStatus) where.liveStatus = query.liveStatus as never;
    if (query.categoryId) where.categoryId = query.categoryId;
    if (query.search?.trim()) {
      const q = query.search.trim();
      where.OR = [
        { code: { contains: q, mode: 'insensitive' } },
        { slug: { contains: q, mode: 'insensitive' } },
        {
          localizations: {
            some: { title: { contains: q, mode: 'insensitive' } },
          },
        },
      ];
    }
    const [rows, total, counts] = await Promise.all([
      this.prisma.commerceCourse.findMany({
        where,
        orderBy: { updatedAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          category: true,
          localizations: true,
          cover: true,
          _count: { select: { lessons: { where: { archivedAt: null } } } },
        },
      }),
      this.prisma.commerceCourse.count({ where }),
      this.countsByStatus(),
    ]);
    const liveVersionIds = rows
      .map((row) => row.liveVersionId)
      .filter((id): id is string => Boolean(id));
    const liveVersions = liveVersionIds.length
      ? await this.prisma.courseVersion.findMany({
          where: { id: { in: liveVersionIds } },
          select: {
            id: true,
            versionLabel: true,
            wentLiveAt: true,
            createdAt: true,
          },
        })
      : [];
    const liveVersionById = new Map(
      liveVersions.map((version) => [version.id, version]),
    );
    return {
      courses: rows.map((row) => {
        const liveVersion = row.liveVersionId
          ? liveVersionById.get(row.liveVersionId)
          : undefined;
        return {
          ...this.toSummary(row),
          liveVersionLabel: liveVersion?.versionLabel ?? null,
          liveVersionWentLiveAt:
            liveVersion?.wentLiveAt?.toISOString() ??
            liveVersion?.createdAt.toISOString() ??
            null,
        };
      }),
      total,
      page,
      pages: Math.max(1, Math.ceil(total / pageSize)),
      counts,
    };
  }

  private async countsByStatus() {
    const [grouped, draft, published, online, hidden, offline] =
      await Promise.all([
        this.prisma.commerceCourse.groupBy({
          by: ['lifecycleStatus'],
          where: { archivedAt: null },
          _count: { _all: true },
        }),
        this.prisma.commerceCourse.count({
          where: { archivedAt: null, hasDraft: true },
        }),
        this.prisma.commerceCourse.count({
          where: { archivedAt: null, liveVersionId: { not: null } },
        }),
        this.prisma.commerceCourse.count({
          where: { archivedAt: null, liveStatus: 'ONLINE' },
        }),
        this.prisma.commerceCourse.count({
          where: { archivedAt: null, liveStatus: 'HIDDEN' },
        }),
        this.prisma.commerceCourse.count({
          where: { archivedAt: null, liveStatus: 'OFFLINE' },
        }),
      ]);
    const counts = {
      total: 0,
      draft,
      published,
      online,
      hidden,
      offline,
      notPublished: 0,
    };
    for (const g of grouped) counts.total += g._count._all;
    counts.notPublished = counts.total - counts.published;
    return counts;
  }

  async detail(id: string) {
    // Prisma includes, the lesson-list hashes and completeness must describe
    // one committed revision, even if a writer commits between SELECTs.
    return this.prisma.$transaction(
      tx => this.readDetail(tx, id),
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 60_000 },
    );
  }

  private async readDetail(tx: CourseTx, id: string) {
    const course = await tx.commerceCourse.findUnique({
      where: { id },
      include: {
        category: true,
        cover: true,
        localizations: true,
        trialRows: true,
        plans: { where: { active: true }, orderBy: { sortOrder: 'asc' } },
        lessons: {
          where: { archivedAt: null },
          orderBy: { sortOrder: 'asc' },
          include: {
            localizations: { include: { video: true, videoSegments: { select: { id: true, assetId: true, durationSeconds: true } } } },
            exhibits: {
              include: { media: true, thumbnail: true },
              orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
            },
            readings: { orderBy: { sortOrder: 'asc' } },
            questions: { orderBy: { sortOrder: 'asc' } },
            applicationTests: true,
            learningPoints: { orderBy: { sortOrder: 'asc' } },
            // 先按时间再按保存顺序；没填时间的排在最后。
            triggers: {
              orderBy: [{ timeSeconds: 'asc' }, { sortOrder: 'asc' }],
            },
          },
        },
      },
    });
    if (!course || course.archivedAt)
      throw new NotFoundException({
        code: 'COURSE_NOT_FOUND',
        message: 'Course not found',
      });
    // Retain the default-language fields for older BackOffice clients.
    const shaped = withDefaultLanguageTests(course);
    const sandbox = customLessonNumberingEnabled();
    // 完成度和 Publish 门禁用同一条路径（先拍快照再算），详情里看到的就是发布时会判的。
    const completeness = await this.publishing.completenessForDraft(course.id, tx);
    return {
      ...shaped,
      lessons: shaped.lessons.map((lesson, index) => ({
        ...lesson,
        // Sandbox 的显示序号来自 Lesson Number；其它环境就是列表位置 sortOrder，
        // 导入的自定义 Lesson ID（如 L009 / INTRO）不能把显示的课时序号带偏。
        lessonNumber: sandbox ? effectiveLessonNumber(lesson) : lesson.sortOrder,
        // Keep legacy sparse drafts readable without mutating them on GET.
        exhibits: lesson.exhibits.map((exhibit, position) => ({
          ...exhibit,
          sortOrder: position + 1,
        })),
        localizations: lesson.localizations.map(({ videoSegments, ...loc }) => ({
          ...loc,
          lessonVideoDurationSeconds: lessonVideoDuration(lesson.id, loc.language, { ...loc, videoSegments }),
        })),
        readingListVersion: lessonListVersion(lesson.id, lesson.readings),
        knowledgeListVersion: lessonListVersion(course.defaultContentLanguage, lesson.questions),
        understandingByLanguage: Object.fromEntries((parseLearningLanguages(course.learningLanguages) ?? [course.defaultContentLanguage]).map(language => {
          const questions = course.lessons[index].questions.filter(question => question.language === language);
          const applicationTest = lesson.applicationTests.find(test => test.language === language) ?? null;
          return [language, { questions, applicationTest, knowledgeListVersion: lessonListVersion(language, questions) }];
        })),
      })),
      category: categoryRef(course.category),
      completeness,
    };
  }

  async assertExists(id: string) {
    const found = await this.prisma.commerceCourse.findUnique({
      where: { id },
      select: { id: true, archivedAt: true },
    });
    if (!found || found.archivedAt)
      throw new NotFoundException({
        code: 'COURSE_NOT_FOUND',
        message: 'Course not found',
      });
  }

  /**
   * 软删除课程（PRD §22 / §8）：置 liveStatus=OFFLINE + archivedAt，清理运营位并写审计历史；
   * 不物理删除且不复用 Course ID，已存在的 Portal 历史记录仍可解析。
   */
  async archiveCourse(
    id: string,
    actorEmployeeId: string | null,
    reason?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      // Knowledge writers lock their course before acquiring the source course lock.
      await tx.$queryRaw`SELECT id FROM "Course" WHERE "commerceCourseId" = ${id} FOR UPDATE`;
      await lockCourse(tx, id);
      const course = await tx.commerceCourse.findUnique({
        where: { id },
        select: {
          id: true,
          code: true,
          liveStatus: true,
          liveVersionId: true,
          archivedAt: true,
        },
      });
      if (!course || course.archivedAt) {
        throw new NotFoundException({
          code: 'COURSE_NOT_FOUND',
          message: 'Course not found',
        });
      }
      const archivedAt = new Date();
      await tx.commerceCourse.update({
        where: { id },
        data: {
          archivedAt,
          liveStatus: 'OFFLINE',
        },
      });
      await tx.popularCourseEntry.deleteMany({
        where: { courseId: id },
      });
      // working 指向课程时清空；已发布快照若指向该课程也同步下架，
      // 避免归档后再 unarchive + 上线时旧的 Popular / Banner 快照复活。
      const popularState = await tx.popularCoursesState.findUnique({
        where: { id: 'singleton' },
      });
      if (popularState && Array.isArray(popularState.publishedItems)) {
        const remaining = popularState.publishedItems.filter((entry) => {
          if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            return true;
          }
          return (entry as Record<string, unknown>).courseId !== id;
        });
        await tx.popularCoursesState.update({
          where: { id: 'singleton' },
          data: {
            publishedItems: remaining as Prisma.InputJsonValue,
          },
        });
      }
      await tx.discoveryBanner.updateMany({
        where: { courseId: id },
        data: { courseId: null, enabled: false },
      });
      await tx.discoveryBanner.updateMany({
        where: { publishedCourseId: id },
        data: {
          publishedEnabled: false,
          publishedCourseId: null,
          publishedLocalized: Prisma.DbNull,
        },
      });
      await tx.courseAuthoringActivity.create({
        data: {
          courseId: id,
          actorEmployeeId,
          action: reason
            ? HISTORY_ACTIONS.ARCHIVE
            : HISTORY_ACTIONS.DELETE_COURSE,
          ...(reason ? { reason } : {}),
          detail: {
            courseCode: course.code,
            fromLiveStatus: course.liveStatus,
            published: Boolean(course.liveVersionId),
          },
        },
      });
      return {
        deleted: true,
        id: course.id,
        code: course.code,
        archivedAt: archivedAt.toISOString(),
      };
    });
  }

  async unarchiveCourse(
    id: string,
    actorEmployeeId: string | null,
    reason: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      // The source-state trigger can update knowledge courses in this transaction.
      await tx.$queryRaw`SELECT id FROM "Course" WHERE "commerceCourseId" = ${id} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "CommerceCourse" WHERE id = ${id} FOR UPDATE`;
      const course = await tx.commerceCourse.findUnique({
        where: { id },
        select: { archivedAt: true, liveStatus: true },
      });
      if (!course) {
        throw new NotFoundException({
          code: 'COURSE_NOT_FOUND',
          message: 'Course not found',
        });
      }
      if (!course.archivedAt) return course;
      const result = await tx.commerceCourse.update({
        where: { id },
        data: { archivedAt: null, liveStatus: 'OFFLINE' },
        select: { archivedAt: true, liveStatus: true },
      });
      await tx.courseAuthoringActivity.create({
        data: {
          courseId: id,
          actorEmployeeId,
          action: HISTORY_ACTIONS.UNARCHIVE,
          reason,
          detail: { from: course.liveStatus, to: result.liveStatus },
        },
      });
      return result;
    });
  }

  // ===== 编辑工作区（草稿�?=====
  /** 标题的拉丁字母部分；没有拉丁字母时为空，由调用方改用 Course ID。 */
  private slugify(input: string): string {
    return input
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  }

  /** 在事务里挑一个没被占用的 slug：标题的 slug，没有拉丁字母就用 Course ID，重名加 -2、-3。 */
  private async freeSlug(
    tx: Prisma.TransactionClient,
    wanted: string,
    code: string,
  ): Promise<string> {
    const base = wanted || code.toLowerCase();
    for (let n = 1; ; n += 1) {
      const slug = n === 1 ? base : `${base}-${n}`;
      const taken = await tx.commerceCourse.findUnique({
        where: { slug },
        select: { id: true },
      });
      if (!taken) return slug;
    }
  }

  /**
   * 新建课程：一次请求、一个事务——分配 Course ID、建课程、建中英两份基本信息、写 History，
   * 任何一步失败都整个回滚，不留半个课程，也不烧掉编号。
   *
   * 新请求体带 `titles`（每种语言的课程名）；旧请求体的 `title` + `language` 照旧能用，
   * 按默认内容语言归入 `titles`。`code` 和 `slug` 不再由调用方指定。
   */
  async createCourse(body: CourseCreateBody, actorEmployeeId: string | null) {
    const learningMode =
      parseLearningMode(body.learningMode) ?? DEFAULT_LEARNING_MODE;
    const language = parseLanguage(
      body.defaultContentLanguage || body.language || DEFAULT_LANGUAGE,
      'defaultContentLanguage',
    );
    const requested = parseLearningLanguages(body.learningLanguages);
    const learningLanguages = requested?.length ? requested : [language];
    if (!learningLanguages.includes(language)) {
      throw new BadRequestException({
        code: 'DEFAULT_LANGUAGE_NOT_LEARNING',
        message: 'The default content language must be a learning language.',
        details: { field: 'defaultContentLanguage' },
      });
    }
    const titles = parseTitles(body.titles);
    const legacyTitle = optionalString(body.title, 'title');
    if (titles[language] === undefined && legacyTitle !== undefined) {
      titles[language] = legacyTitle;
    }
    const subtitle = nullableText(body.subtitle, 'subtitle') ?? null;
    const requestedCategory = nullableText(body.categoryId, 'categoryId');
    const slugBase =
      [titles[language], titles['en-GB'], titles['zh-CN']]
        .map((title) => this.slugify(title ?? ''))
        .find(Boolean) ?? '';
    // 两个同时创建、标题又相同的请求可能挑中同一个 slug：唯一键拒绝后整个事务（含编号）回滚，重试一次。
    for (let attempt = 1; ; attempt += 1) {
      try {
        const course = await this.prisma.$transaction(async (tx) => {
          const categoryId = await assertCategoryBinding(tx, requestedCategory);
          let code: string;
          if (customLessonNumberingEnabled()) {
            const prefix = courseCodePrefixForCategory(
              await this.categoryName(tx, categoryId),
            );
            code = prefix
              ? await allocateCourseCodeForPrefix(tx, prefix)
              : await allocateCourseCode(tx);
          } else {
            code = await allocateCourseCode(tx);
          }
          const slug = await this.freeSlug(tx, slugBase, code);
          const created = await tx.commerceCourse.create({
            data: {
              code,
              slug,
              learningMode,
              defaultContentLanguage: language,
              learningLanguages,
              categoryId,
              subtitle,
              hasDraft: true,
              lifecycleStatus: 'WORKING',
              // 基本信息两种语言各一行；没填的课程名留空，完整性规则报 Required。
              localizations: {
                create: COURSE_LANGUAGES.map((courseLanguage) => ({
                  language: courseLanguage,
                  title: titles[courseLanguage] ?? '',
                  shortDescription:
                    courseLanguage === language ? subtitle : null,
                })),
              },
              authors: actorEmployeeId
                ? { create: { employeeId: actorEmployeeId } }
                : undefined,
            },
            select: { id: true },
          });
          await this.publishing.recordHistory(
            created.id,
            HISTORY_ACTIONS.CREATE_COURSE,
            { courseCode: code, learningMode, learningLanguages },
            actorEmployeeId,
            undefined,
            tx,
          );
          return { id: created.id };
        });
        return this.detail(course.id);
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002'
        ) {
          if (attempt < 5) continue;
          throw new ConflictException({
            code: 'COURSE_CODE_DUPLICATE',
            message: 'A course with this code or slug already exists.',
          });
        }
        throw error;
      }
    }
  }

  /** 创建对话框显示的下一个 Course ID（只看不占；真正的编号在创建时取）。 */
  async nextCode(categoryId?: string): Promise<{ code: string }> {
    if (customLessonNumberingEnabled() && categoryId?.trim()) {
      const category = await this.prisma.courseCatalogueEntry.findUnique({
        where: { id: categoryId.trim() },
        select: { name: true },
      });
      const prefix = courseCodePrefixForCategory(category?.name);
      if (prefix) return { code: await peekCourseCodeForPrefix(this.prisma, prefix) };
    }
    return { code: await peekCourseCode(this.prisma) };
  }

  private async categoryName(
    tx: CourseTx,
    categoryId: string | null | undefined,
  ): Promise<string | null> {
    if (!categoryId) return null;
    const category = await tx.courseCatalogueEntry.findUnique({
      where: { id: categoryId },
      select: { name: true },
    });
    return category?.name ?? null;
  }

  async updateCourse(
    id: string,
    body: CourseUpdateBody,
    actorEmployeeId: string | null = null,
    revision?: LegacyRevision,
  ) {
    const patch = this.parseCourseUpdate(body);
    try {
      await runCourseWrite(
        this.prisma,
        id,
        (tx) => this.applyCourseUpdate(tx, id, patch, actorEmployeeId),
        revision,
      );
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException({
          code: 'COURSE_CODE_DUPLICATE',
          message: 'A course with this code or slug already exists.',
        });
      }
      throw error;
    }
    return this.detail(id);
  }

  /** 把请求体整理成已校验的字段；形状不对的在这里 400，不进事务。 */
  private parseCourseUpdate(body: CourseUpdateBody): CourseUpdatePatch {
    const code = optionalString(body.code, 'code');
    const slug = optionalString(body.slug, 'slug');
    if (slug !== undefined && !slug.trim()) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'slug cannot be empty.',
        details: { field: 'slug' },
      });
    }
    return {
      code,
      slug: slug?.trim(),
      learningMode: parseLearningMode(body.learningMode),
      defaultContentLanguage:
        body.defaultContentLanguage === undefined ||
        body.defaultContentLanguage === null
          ? undefined
          : parseLanguage(
              body.defaultContentLanguage,
              'defaultContentLanguage',
            ),
      learningLanguages: parseLearningLanguages(body.learningLanguages),
      subtitle: nullableText(body.subtitle, 'subtitle'),
      level: nullableText(body.level, 'level'),
      categoryId: nullableText(body.categoryId, 'categoryId'),
    };
  }

  private async applyCourseUpdate(
    tx: CourseTx,
    id: string,
    body: CourseUpdatePatch,
    actorEmployeeId: string | null,
  ) {
    const current = await tx.commerceCourse.findUnique({
      where: { id },
      select: {
        code: true,
        learningMode: true,
        learningLanguages: true,
        categoryId: true,
      },
    });
    if (!current)
      throw new NotFoundException({
        code: 'COURSE_NOT_FOUND',
        message: 'Course not found',
      });
    // The legacy PUT does not rename courses. Only an explicit Information edit can.
    if (
      body.code !== undefined &&
      body.code.trim() &&
      body.code.trim().toUpperCase() !== current.code
    ) {
      throw new ConflictException({
        code: 'COURSE_ID_IMMUTABLE',
        message: 'Course ID cannot be changed.',
      });
    }
    if (
      body.learningMode !== undefined &&
      body.learningMode !== current.learningMode
    ) {
      throw new ConflictException({
        code: 'LEARNING_MODE_LOCKED',
        message: 'Learning mode cannot be changed after the course is created.',
      });
    }
    // 学习语言只能追加（PRD §22�?
    const existingLanguages = (current.learningLanguages as string[]) ?? [];
    const requestedLanguages: string[] | undefined = body.learningLanguages;
    if (
      requestedLanguages &&
      existingLanguages.some(
        (language) => !requestedLanguages.includes(language),
      )
    ) {
      throw new ConflictException({
        code: 'LEARNING_LANGUAGE_REMOVE_FORBIDDEN',
        message: 'Learning languages can only be added, not removed.',
      });
    }
    if (
      requestedLanguages &&
      requestedLanguages.length < existingLanguages.length
    ) {
      throw new ConflictException({
        code: 'LEARNING_LANGUAGE_REMOVE_FORBIDDEN',
        message: 'Learning languages can only be added, not removed.',
      });
    }
    const finalLanguages = requestedLanguages ?? existingLanguages;
    if (
      body.defaultContentLanguage !== undefined &&
      !finalLanguages.includes(body.defaultContentLanguage)
    ) {
      throw new BadRequestException({
        code: 'DEFAULT_LANGUAGE_NOT_LEARNING',
        message: 'The default content language must be a learning language.',
        details: { field: 'defaultContentLanguage' },
      });
    }
    const categoryId =
      body.categoryId === undefined
        ? undefined
        : await assertCategoryBinding(tx, body.categoryId);
    await tx.commerceCourse.update({
      where: { id },
      data: {
        ...(body.slug !== undefined ? { slug: body.slug } : {}),
        ...(body.defaultContentLanguage !== undefined
          ? { defaultContentLanguage: body.defaultContentLanguage }
          : {}),
        ...(body.subtitle !== undefined ? { subtitle: body.subtitle } : {}),
        ...(body.level !== undefined ? { level: body.level } : {}),
        ...(categoryId !== undefined ? { categoryId } : {}),
      },
    });
    if (requestedLanguages !== undefined) {
      await this.setLearningLanguages(
        tx,
        { id, code: current.code, learningLanguages: existingLanguages },
        requestedLanguages,
        actorEmployeeId,
      );
    }
  }

  /** 学习语言只增不减；多了语言就在同一个事务里写 ADD_LEARNING_LANGUAGE（PRD 历史记录）。 */
  private async setLearningLanguages(
    tx: CourseTx,
    course: { id: string; code: string; learningLanguages: string[] },
    requested: string[],
    actorEmployeeId: string | null,
  ) {
    const added = requested.filter(
      (language) => !course.learningLanguages.includes(language),
    );
    if (added.length === 0) return;
    await tx.commerceCourse.update({
      where: { id: course.id },
      data: { learningLanguages: requested },
    });
    await this.publishing.recordHistory(
      course.id,
      HISTORY_ACTIONS.ADD_LEARNING_LANGUAGE,
      {
        courseCode: course.code,
        from: course.learningLanguages,
        to: requested,
      },
      actorEmployeeId,
      undefined,
      tx,
    );
  }

  /** 只改这次发来的键；没发的键（课程名、概述、条目列表）保持原样。 */
  private async saveLocalization(
    tx: CourseTx,
    courseId: string,
    language: CourseLanguage,
    patch: LocalizationPatch,
  ) {
    const where = { courseId_language: { courseId, language } };
    const problem = overviewProblem(patch.overview, language);
    if (problem) {
      // Legacy drafts are editable. Compare under the course lock and allow
      // only the exact saved value, never a new or changed oversized one.
      const saved = await tx.courseLocalization.findUnique({
        where,
        select: { overview: true },
      });
      if (saved?.overview !== patch.overview)
        throw new BadRequestException(problem);
    }
    const data = localizationData(patch);
    await tx.courseLocalization.upsert({
      where,
      create: { courseId, language, title: '', ...data },
      update: data,
    });
  }

  async updateLocalization(id: string, language: string, body: unknown, revision?: LegacyRevision) {
    const courseLanguage = parseLanguage(language, 'language');
    const patch = parseLocalizationPatch(body);
    await runCourseWrite(
      this.prisma,
      id,
      (tx) => this.saveLocalization(tx, id, courseLanguage, patch),
      revision,
    );
    return this.detail(id);
  }

  /**
   * 第一步（Course Information）一次保存：分类、两种语言的基本信息、追加学习语言，
   * 一个事务，哪一部分被拒就都不写。返回课程详情，里面带着还缺什么（completeness.issues）。
   */
  async updateInformation(
    id: string,
    body: unknown,
    actorEmployeeId: string | null,
    revision?: LegacyRevision,
  ) {
    const input = parseInformation(body);
    await runCourseWrite(this.prisma, id, async (tx) => {
      const current = await tx.commerceCourse.findUniqueOrThrow({
        where: { id },
        select: { code: true, learningLanguages: true, categoryId: true },
      });
      const sandbox = customLessonNumberingEnabled();
      if (sandbox && input.code !== undefined) {
        const effectiveCategoryId =
          input.categoryId !== undefined ? input.categoryId : current.categoryId;
        const categoryName = await this.categoryName(tx, effectiveCategoryId);
        if (!courseCodeMatchesCategory(input.code, categoryName)) {
          const details = courseCodeDetailsForCategory(categoryName);
          throw new BadRequestException({
            code: 'COURSE_CODE_INVALID',
            message:
              courseCodeFormatMessage(categoryName) ??
              'Course ID is not valid for this category.',
            details: { field: 'code', ...(details ?? {}) },
          });
        }
      }
      const existing = (current.learningLanguages as string[]) ?? [];
      let code = current.code;
      if (input.code !== undefined && input.code !== current.code.trim().toUpperCase()) {
        code = input.code;
        await changeCourseCode(tx, id, code);
        await this.publishing.recordHistory(
          id,
          HISTORY_ACTIONS.CHANGE_COURSE_CODE,
          { from: current.code, to: code },
          actorEmployeeId,
          undefined,
          tx,
        );
        if (sandbox) await this.cascadeLessonCodes(tx, id, code);
      }
      const requested = [
        ...existing,
        ...input.addLearningLanguages.filter(
          (language) => !existing.includes(language),
        ),
      ];
      await this.setLearningLanguages(
        tx,
        { id, code, learningLanguages: existing },
        requested,
        actorEmployeeId,
      );
      if (input.categoryId !== undefined) {
        const categoryId = await assertCategoryBinding(tx, input.categoryId);
        await tx.commerceCourse.update({
          where: { id },
          data: { categoryId },
        });
      }
      for (const [language, patch] of input.localizations) {
        await this.saveLocalization(tx, id, language, patch);
      }
    }, revision);
    return this.detail(id);
  }

  /** 在已锁住课程的事务里取下一个 Lesson ID（L001、L002……）；跳过本课程里已经有的编号。 */
  private async allocateLessonCode(tx: CourseTx, courseId: string) {
    for (;;) {
      const code = formatLessonCode(
        await allocate(tx, lessonCounterKey(courseId)),
      );
      const taken = await tx.lesson.findUnique({
        where: { courseId_code: { courseId, code } },
        select: { id: true },
      });
      if (!taken) return code;
    }
  }

  private lessonsOfCourse(tx: CourseTx, courseId: string) {
    return tx.lesson.findMany({
      where: { courseId },
      select: { id: true, code: true, sortOrder: true, archivedAt: true },
    });
  }

  private lessonConflict(n: number): ConflictException {
    return new ConflictException({
      code: 'LESSON_NUMBER_DUPLICATE',
      message: `Lesson Number ${n} is already used in this course (including deleted lessons).`,
      details: { field: 'lessonNumber', lessonNumber: n },
    });
  }

  /** Sandbox：同一课程内所有 Lesson（含已删除/archived）的编号不可重复。 */
  private async assertLessonNumberAvailable(
    tx: CourseTx,
    courseId: string,
    courseCode: string,
    n: number,
    excludeLessonId?: string,
  ) {
    const lessons = await this.lessonsOfCourse(tx, courseId);
    const targetCode = formatLessonId(courseCode, n);
    const conflict = lessons.find(
      (lesson) =>
        lesson.id !== excludeLessonId &&
        (effectiveLessonNumber(lesson) === n || lesson.code === targetCode),
    );
    if (conflict) throw this.lessonConflict(n);
  }

  /** Sandbox：把旧格式的 active Lesson ID / sortOrder 归一化为当前课程 ID 的编号格式（幂等）。 */
  private async normalizeSandboxLessonCodes(
    tx: CourseTx,
    courseId: string,
    courseCode: string,
  ) {
    const lessons = await this.lessonsOfCourse(tx, courseId);
    const occupied = new Map(lessons.map((lesson) => [lesson.code, lesson.id]));
    for (const lesson of lessons) {
      if (lesson.archivedAt) continue;
      const n = effectiveLessonNumber(lesson);
      const desiredCode = formatLessonId(courseCode, n);
      if (lesson.code === desiredCode && lesson.sortOrder === n) continue;
      const owner = occupied.get(desiredCode);
      if (desiredCode !== lesson.code && owner && owner !== lesson.id) continue;
      await tx.lesson.update({
        where: { id: lesson.id },
        data: { code: desiredCode, sortOrder: n },
      });
      occupied.delete(lesson.code);
      occupied.set(desiredCode, lesson.id);
    }
  }

  /** Sandbox：课程 ID 变化后，把本课程全部 Lesson 的 code 与 sortOrder 一起改写。 */
  private async cascadeLessonCodes(
    tx: CourseTx,
    courseId: string,
    courseCode: string,
  ) {
    const lessons = await this.lessonsOfCourse(tx, courseId);
    if (lessons.length === 0) return;
    // Active lessons claim the standard Lesson ID first. An archived lesson
    // that shares the same effective Lesson Number (possible after a version
    // restore) gets a deterministic retired code instead of colliding on
    // @@unique([courseId, code]).
    const ordered = [...lessons].sort((a, b) => {
      const archived =
        Number(Boolean(a.archivedAt)) - Number(Boolean(b.archivedAt));
      return archived || a.sortOrder - b.sortOrder || a.id.localeCompare(b.id);
    });
    const claimed = new Set<string>();
    const targets = ordered.map((lesson) => {
      const n = effectiveLessonNumber(lesson);
      const desired = formatLessonId(courseCode, n);
      let code = desired;
      if (claimed.has(desired)) {
        const used = new Set<string>(claimed);
        for (const other of lessons) {
          if (other.id !== lesson.id) used.add(other.code);
        }
        code = retiredLessonCode(lesson.id, n, used);
      }
      claimed.add(code);
      return {
        id: lesson.id,
        previousCode: lesson.code,
        previousSortOrder: lesson.sortOrder,
        code,
        sortOrder: n,
      };
    });
    const placeholderIds = new Set<string>();
    for (const target of targets) {
      if (target.code !== target.previousCode) placeholderIds.add(target.id);
    }
    try {
      if (placeholderIds.size > 0) {
        const used = new Set([
          ...lessons.map((lesson) => lesson.code),
          ...targets.map((target) => target.code),
        ]);
        for (const id of placeholderIds) {
          const placeholder = temporaryLessonCode(id, used);
          used.add(placeholder);
          await tx.lesson.update({ where: { id }, data: { code: placeholder } });
        }
      }
      for (const target of targets) {
        if (
          target.code !== target.previousCode ||
          target.sortOrder !== target.previousSortOrder
        ) {
          await tx.lesson.update({
            where: { id: target.id },
            data: { code: target.code, sortOrder: target.sortOrder },
          });
        }
      }
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException({
          code: 'LESSON_CODE_DUPLICATE',
          message:
            'Lesson IDs conflict with existing lessons. Choose a different Course ID.',
          details: { field: 'code' },
        });
      }
      throw error;
    }
  }

  /**
   * 新建课时：Lesson ID 由服务器分配（删除后不复用），位置排在启用课时的最后，
   * 两种语言的课时信息各一行。课时名没填就留空，完整性规则报 Required，不替用户编一个。
   * 旧请求体的 `title` + `language` 照常接受；`code` 不再由调用方指定。
   */
  async createLesson(id: string, body: LessonCreateBody, revision?: LegacyRevision) {
    const titles = parseTitles(body.titles);
    const legacyTitle = optionalString(body.title, 'title');
    const requestedLanguage = parseOptionalLanguage(body.language, 'language');
    const sandbox = customLessonNumberingEnabled();
    const requestedLessonNumber = sandbox
      ? parseLessonNumber(body.lessonNumber)
      : null;
    try {
      // 课程行在事务里已锁住，取序号和建课时之间不会有第二个请求插进来
      await runCourseWrite(this.prisma, id, async (tx) => {
        const course = await tx.commerceCourse.findUniqueOrThrow({
          where: { id },
          select: { defaultContentLanguage: true, code: true },
        });
        const courseDefault = (COURSE_LANGUAGES as readonly string[]).includes(
          course.defaultContentLanguage,
        )
          ? (course.defaultContentLanguage as CourseLanguage)
          : DEFAULT_LANGUAGE;
        const language = requestedLanguage ?? courseDefault;
        if (titles[language] === undefined && legacyTitle !== undefined) {
          titles[language] = legacyTitle;
        }
        if (sandbox) {
          const n = requestedLessonNumber as number;
          await this.assertLessonNumberAvailable(tx, id, course.code, n);
          await tx.lesson.create({
            data: {
              courseId: id,
              code: formatLessonId(course.code, n),
              sortOrder: n,
              localizations: {
                create: COURSE_LANGUAGES.map((courseLanguage) => ({
                  language: courseLanguage,
                  title: titles[courseLanguage] ?? '',
                })),
              },
            },
          });
          await this.normalizeSandboxLessonCodes(tx, id, course.code);
          return;
        }
        const last = await tx.lesson.findFirst({
          where: { courseId: id, archivedAt: null },
          orderBy: { sortOrder: 'desc' },
          select: { sortOrder: true },
        });
        await tx.lesson.create({
          data: {
            courseId: id,
            code: await this.allocateLessonCode(tx, id),
            sortOrder: (last?.sortOrder ?? 0) + 1,
            localizations: {
              create: COURSE_LANGUAGES.map((courseLanguage) => ({
                language: courseLanguage,
                title: titles[courseLanguage] ?? '',
              })),
            },
          },
        });
      }, revision);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        if (sandbox) throw this.lessonConflict(requestedLessonNumber as number);
        throw new ConflictException({
          code: 'LESSON_CODE_DUPLICATE',
          message: 'A lesson with this code already exists in the course.',
        });
      }
      throw error;
    }
    return this.detail(id);
  }

  /**
   * 改课时：Lesson ID 和位置不能通过编辑改（改位置用 reorder），发来的 `sortOrder` 忽略；
   * 发来的 `code` 与现有的不同就整个请求 400，什么都不写。课时名清空就保持为空。
   */
  async updateLesson(id: string, lessonId: string, body: LessonUpdateBody, revision?: LegacyRevision) {
    const code = optionalString(body.code, 'code');
    const title = optionalString(body.title, 'title');
    const description = nullableText(body.description, 'description');
    const textHtml = nullableText(body.textHtml, 'textHtml');
    const requestedLanguage = parseOptionalLanguage(body.language, 'language');
    const sandbox = customLessonNumberingEnabled();
    const requestedLessonNumber =
      sandbox && body.lessonNumber !== undefined
        ? parseLessonNumber(body.lessonNumber)
        : undefined;
    const fields: LegacyLessonEdit['fields'] = [];
    if (title !== undefined) fields.push('title');
    if (description !== undefined) fields.push('description');
    if (textHtml !== undefined) fields.push('textHtml');
    try {
      await runCourseWrite(this.prisma, id, async (tx) => {
        const lesson = await tx.lesson.findUnique({
          where: { id: lessonId },
          select: { id: true, code: true, sortOrder: true, courseId: true, archivedAt: true },
        });
        if (!lesson || lesson.courseId !== id || lesson.archivedAt) {
          throw new NotFoundException({
            code: 'LESSON_NOT_FOUND',
            message: 'Lesson not found',
          });
        }
        if (
          code !== undefined &&
          code.trim() &&
          code.trim().toUpperCase() !== lesson.code.toUpperCase()
        ) {
          throw new BadRequestException({
            code: 'LESSON_ID_IMMUTABLE',
            message: 'Lesson ID cannot be changed.',
            details: { field: 'code' },
          });
        }
        const course = await tx.commerceCourse.findUniqueOrThrow({
          where: { id },
          select: { defaultContentLanguage: true, revision: true, code: true },
        });
        if (sandbox && requestedLessonNumber !== undefined) {
          const currentNumber = effectiveLessonNumber(lesson);
          if (requestedLessonNumber !== currentNumber) {
            await this.assertLessonNumberAvailable(
              tx,
              id,
              course.code,
              requestedLessonNumber,
              lessonId,
            );
            await tx.lesson.update({
              where: { id: lessonId },
              data: {
                code: formatLessonId(course.code, requestedLessonNumber),
                sortOrder: requestedLessonNumber,
              },
            });
          }
        }
        const language = requestedLanguage ?? course.defaultContentLanguage;
        await writeLessonFields(tx, lessonId, language, { title, description, textHtml });
        if (fields.length) {
          const stamp = { revision: course.revision, language, fields };
          await tx.lessonLegacyWrite.upsert({
            where: { lessonId },
            create: { lessonId, ...stamp },
            update: stamp,
          });
        }
        if (sandbox) {
          await this.normalizeSandboxLessonCodes(tx, id, course.code);
        }
      }, revision, { lessonId, fields, language: requestedLanguage });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        if (sandbox && requestedLessonNumber !== undefined) {
          throw this.lessonConflict(requestedLessonNumber);
        }
        throw new ConflictException({
          code: 'LESSON_CODE_DUPLICATE',
          message: 'A lesson with this code already exists in the course.',
        });
      }
      throw error;
    }
    return this.detail(id);
  }

  async deleteLesson(id: string, lessonId: string, revision?: LegacyRevision) {
    await runCourseWrite(
      this.prisma,
      id,
      (tx) => this.removeLesson(tx, id, lessonId),
      revision,
    );
    return this.detail(id);
  }

  private async removeLesson(tx: CourseTx, id: string, lessonId: string) {
    const lesson = await tx.lesson.findUnique({
      where: { id: lessonId },
      select: { id: true, courseId: true, archivedAt: true },
    });
    if (!lesson || lesson.courseId !== id || lesson.archivedAt) {
      throw new NotFoundException({
        code: 'LESSON_NOT_FOUND',
        message: 'Lesson not found',
      });
    }
    // 条件软删除：ID 不复用，Publish 后才从线上消失，学员历史保留（PRD §22）；
    // 重复点击时第二次删不到就�?404 返回
    const removed = await tx.lesson.updateMany({
      where: { id: lessonId, courseId: id, archivedAt: null },
      data: { archivedAt: new Date() },
    });
    if (removed.count === 0) {
      throw new NotFoundException({
        code: 'LESSON_NOT_FOUND',
        message: 'Lesson not found',
      });
    }
    // 试看行不删：线上版本里这节课还在，试看设置要到 Publish 才一起变；
    // 删除时 Sandbox 的 Lesson 编号不重排，archived 行保留原编号；其它环境剩下启用课时
    // 位置重排为 1..N，不留空档（拖拽重排另见 reorderLessons）。
    if (customLessonNumberingEnabled()) {
      const course = await tx.commerceCourse.findUniqueOrThrow({
        where: { id },
        select: { code: true },
      });
      await this.normalizeSandboxLessonCodes(tx, id, course.code);
      return;
    }
    const remaining = await tx.lesson.findMany({
      where: { courseId: id, archivedAt: null },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      select: { id: true, sortOrder: true },
    });
    for (const [index, row] of remaining.entries()) {
      if (row.sortOrder !== index + 1) {
        await tx.lesson.update({
          where: { id: row.id },
          data: { sortOrder: index + 1 },
        });
      }
    }
  }

  async reorderLessons(id: string, lessonIds: string[], revision?: LegacyRevision) {
    if (
      !Array.isArray(lessonIds) ||
      lessonIds.some((lessonId) => typeof lessonId !== 'string') ||
      new Set(lessonIds).size !== lessonIds.length
    ) {
      throw new BadRequestException({
        code: 'LESSON_ORDER_INVALID',
        message: 'lessonIds must be a list of distinct lesson ids',
      });
    }
    const sandbox = customLessonNumberingEnabled();
    // 只动本课程的课时：别的课程的课时 id、不存在或已归档的 id 整批拒绝（404），
    // 不留半截排序；同顺序且编号已对齐时不写库。
    await runCourseWrite(
      this.prisma,
      id,
      async (tx) => {
        const lessons = await tx.lesson.findMany({
          where: { courseId: id },
          select: {
            id: true,
            code: true,
            sortOrder: true,
            archivedAt: true,
            createdAt: true,
          },
        });
        const active = lessons
          .filter((lesson) => !lesson.archivedAt)
          .sort((a, b) => {
            if (sandbox) {
              const byNumber =
                effectiveLessonNumber(a) - effectiveLessonNumber(b);
              if (byNumber !== 0) return byNumber;
              return a.sortOrder - b.sortOrder || a.id.localeCompare(b.id);
            }
            return (
              a.sortOrder - b.sortOrder ||
              (a.createdAt?.getTime() ?? 0) - (b.createdAt?.getTime() ?? 0) ||
              a.id.localeCompare(b.id)
            );
          });
        const activeById = new Map(
          active.map((lesson) => [lesson.id, lesson]),
        );
        if (lessonIds.some((lessonId) => !activeById.has(lessonId))) {
          throw new NotFoundException({
            code: 'LESSON_NOT_FOUND',
            message: 'Lesson not found',
          });
        }
        // 要给出全部启用课时的新顺序：缺一个就 400，不留半截排序。
        if (lessonIds.length !== active.length) {
          throw new BadRequestException({
            code: 'LESSON_ORDER_INCOMPLETE',
            message: 'List every lesson of the course exactly once.',
            details: { expected: active.length, received: lessonIds.length },
          });
        }
        let courseCode: string | undefined;
        if (sandbox) {
          const course = await tx.commerceCourse.findUniqueOrThrow({
            where: { id },
            select: { code: true },
          });
          courseCode = course.code;
        }
        // 槽位只取启用课时：非 Sandbox 是当前的 Lesson ID（含导入的自定义 code），
        // Sandbox 是当前的 Lesson Number（缺号/归档号不参与，不生成也不抢）。
        const slotCodes = sandbox
          ? undefined
          : active.map((lesson) => lesson.code);
        const slotNumbers = sandbox
          ? active.map((lesson) => effectiveLessonNumber(lesson))
          : undefined;
        const targets = lessonIds.map((lessonId, index) => {
          const current = activeById.get(lessonId)!;
          const number = slotNumbers?.[index];
          return {
            id: lessonId,
            previousCode: current.code,
            previousSortOrder: current.sortOrder,
            code: sandbox
              ? formatLessonId(courseCode!, number!)
              : slotCodes![index],
            sortOrder: sandbox ? number! : index + 1,
          };
        });
        const changed = targets.filter(
          (target) =>
            target.code !== target.previousCode ||
            target.sortOrder !== target.previousSortOrder,
        );
        if (changed.length === 0) return false;
        try {
          // 两阶段写入：先给需要换号的课时写临时占位码，避开 UNIQUE(courseId, code)
          // 在互换编号时的瞬时冲突，再统一写最终 code / sortOrder。
          const codeChanges = changed.filter(
            (target) => target.code !== target.previousCode,
          );
          if (codeChanges.length > 0) {
            const used = new Set(lessons.map((lesson) => lesson.code));
            for (const target of targets) used.add(target.code);
            for (const target of codeChanges) {
              const placeholder = temporaryLessonCode(target.id, used);
              used.add(placeholder);
              await tx.lesson.update({
                where: { id: target.id },
                data: { code: placeholder },
              });
            }
          }
          for (const target of changed) {
            await tx.lesson.update({
              where: { id: target.id },
              data:
                target.code === target.previousCode
                  ? { sortOrder: target.sortOrder }
                  : { code: target.code, sortOrder: target.sortOrder },
            });
          }
        } catch (error) {
          if (
            error instanceof Prisma.PrismaClientKnownRequestError &&
            error.code === 'P2002'
          ) {
            throw new ConflictException({
              code: 'LESSON_CODE_DUPLICATE',
              message: 'Lesson IDs conflict with existing lessons.',
              details: { field: 'code' },
            });
          }
          throw error;
        }
        return true;
      },
      revision,
      { hasChanges: (changed: boolean) => changed },
    );
    return this.detail(id);
  }

  private toSummary(row: {
    id: string;
    code: string;
    slug: string;
    defaultContentLanguage: string;
    learningMode: string;
    learningLanguages: unknown;
    lifecycleStatus: string;
    liveStatus: string;
    liveVersionId: string | null;
    hasDraft: boolean;
    trialEnabled: boolean;
    updatedAt: Date;
    category: { id: string; name: string; localized: unknown } | null;
    localizations: {
      language: string;
      title: string;
      shortDescription: string | null;
    }[];
    _count: { lessons: number };
  }) {
    // localizations 的返回顺序不稳定（没有 orderBy，Postgres 堆顺序可能因更新而改变），
    // 若直接取 [0]，可能拿到「添加学习语言」时以空标题占位的本地化记录，导致列表里
    // 课程名为空。选择规则见 pickSummaryLocalization。
    const localized = pickSummaryLocalization(
      row.localizations,
      row.defaultContentLanguage,
    );
    const title = summaryTitle(row.localizations, row.defaultContentLanguage, {
      slug: row.slug,
      code: row.code,
    });
    return {
      id: row.id,
      code: row.code,
      slug: row.slug,
      title,
      subtitle: localized?.shortDescription ?? null,
      category: categoryRef(row.category),
      learningMode: row.learningMode,
      learningLanguages: row.learningLanguages,
      lessonCount: row._count.lessons,
      lifecycleStatus: row.lifecycleStatus,
      liveStatus: row.liveStatus,
      liveVersionId: row.liveVersionId,
      hasDraft: row.hasDraft,
      trialEnabled: row.trialEnabled,
      published: Boolean(row.liveVersionId),
      updatedAt: row.updatedAt,
    };
  }
}
