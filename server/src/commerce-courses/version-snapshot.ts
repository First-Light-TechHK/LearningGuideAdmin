import { professorCredit, localizedProfessorName } from './course-credits';
import { applicationQuestions } from './application-questions';
import { lessonProjection } from './lesson-projection';
import { courseImage, imageSources } from './inline-images';
import { deliveryIssue, rewriteInlineImages } from './lesson-delivery';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { exhibitCards } from './text-structure';
import type { Prisma } from '@prisma/client';
import type { LessonVideoSegment } from './lesson-video-segments';
import { PrismaService } from '../prisma/prisma.service';
import {
  formatApplicationCode,
  formatKnowledgeCode,
  lessonNumber,
} from './code-allocator';
import { changeCourseCode, parseLearningLanguages } from './course-info';
import {
  effectiveLessonNumber,
  retiredLessonCode,
  temporaryLessonCode,
} from './lesson-numbering';
import { defaultLanguageRows, defaultLanguageTest } from './lesson-tests';
import { lockSnapshotCourseware } from './courseware-lifecycle';
import type {
  CompletenessInput,
  ContentLesson,
  ContentLocalization,
  ContentTrialRow,
} from './completeness';

/**
 * 版本快照（PRD §15.4）。
 *
 * 快照保存课程信息、全部 Lesson/LP/文本/展品/测试/Reading 和媒体引用；
 * **不含试看与价格**（PRD §14：试看/价格不属于版本快照，Restore 不改变它们）。
 * 媒体按资产 ID 引用，未更换的文件在各版本间共用。
 */
export interface VersionSnapshot {
  formatVersion: 2;
  capturedAt: string;
  /** Lesson IDs approved by the publish-time Study & Exploration check. */
  visibleStudyLessonIds?: string[];
  course: {
    code: string;
    slug: string;
    categoryId: string | null;
    coverAssetId: string | null;
    learningMode: string;
    defaultContentLanguage: string;
    learningLanguages: string[];
    localizations: Array<{
      language: string;
      title: string;
      licensor?: string | null;
      professorName?: string | null;
      shortDescription: string | null;
      overview: string | null;
      whatYouLearn: unknown;
      provides: unknown;
    }>;
    lessons: SnapshotLesson[];
  };
}

export function isVersionSnapshot(value: unknown): value is VersionSnapshot {
  if (!value || typeof value !== 'object') return false;
  const course = (value as { course?: unknown }).course;
  if (!course || typeof course !== 'object') return false;
  const candidate = course as { localizations?: unknown; lessons?: unknown };
  return (
    Array.isArray(candidate.localizations) && Array.isArray(candidate.lessons)
  );
}

export function snapshotCategoryId(
  snapshot: VersionSnapshot,
  fallback: string | null | undefined,
): string | null {
  const course = snapshot?.course as unknown as
    Record<string, unknown> | undefined;
  if (course && Object.prototype.hasOwnProperty.call(course, 'categoryId')) {
    return typeof course.categoryId === 'string' ? course.categoryId : null;
  }
  return fallback ?? null;
}

export interface SnapshotLesson {
  id: string;
  code: string;
  /** Retain the original learner content IDs when a display code changes. */
  contentIdPrefix?: string;
  sortOrder: number;
  courseware?: Prisma.JsonValue;
  localizations: Array<{
    language: string;
    title: string;
    description: string | null;
    videoAssetId: string | null;
    videoDurationSeconds: number | null;
    videoSegments?: LessonVideoSegment[];
    textHtml: string | null;
    textLearningPoints: unknown;
  }>;
  exhibits: Array<{
    /** Internal row identity for restore only. Packages and older versions omit it. */
    id?: string;
    code: string;
    /** 课时内的显示顺序；展品有顺序之前拍的旧快照没有这一项，按数组顺序当作顺序。 */
    sortOrder?: number;
    type: string;
    mediaAssetId: string | null;
    thumbnailAssetId: string | null;
    sourceText: string | null;
    localized: unknown;
  }>;
  learningPoints: Array<{
    language: string;
    code: string;
    title: string;
    source: string;
    timeSeconds: number | null;
    videoSegmentId?: string | null;
    anchorHeading: string | null;
    sortOrder: number;
  }>;
  /** 展品和时间点都可以还没填（没填完也可以保存），读者按 null 处理为"未选 / 未填"。 */
  triggers: Array<{
    endTimeSeconds?: number | null;
    exhibitCode: string | null;
    language: string;
    timeSeconds: number | null;
    videoSegmentId?: string | null;
  }>;
  readings: Array<{
    language: string;
    type: string;
    title: string;
    author: string | null;
    whyRecommended: string | null;
    sortOrder: number;
  }>;
  questions: Array<{
    code: string;
    question: string;
    referenceAnswer: string | null;
    sortOrder: number;
    enabled: boolean;
  }>;
  applicationTest: {
    questions?: Array<{
      id: string;
      question: string;
      referenceAnswer: string;
      assessmentCriteria?: string;
      gradingPolicy?: 'per-question-v1';
    }>;
    scenario: string;
    referenceAnswer: string | null;
    assessmentCriteria?: string | null;
    enabled: boolean;
  } | null;
  /** Additional content languages. Existing snapshots store only the default fields above. */
  understandingByLanguage?: Record<string, SnapshotUnderstanding>;
}

export type SnapshotUnderstanding = Pick<SnapshotLesson, 'questions' | 'applicationTest'>;

export function snapshotUnderstanding(lesson: SnapshotLesson, language: string, defaultLanguage: string): SnapshotUnderstanding {
  const definition = language === defaultLanguage ? lesson : lesson.understandingByLanguage?.[language];
  return { questions: definition?.questions ?? [], applicationTest: definition?.applicationTest ?? null };
}

/** Definitions to try when a language omits a test or has no valid questions. */
export function snapshotUnderstandingCandidates(
  lesson: SnapshotLesson,
  language: string,
  defaultLanguage: string,
  fallback = 'en-GB',
): Array<{ language: string; understanding: SnapshotUnderstanding }> {
  return [...new Set([language, defaultLanguage, fallback])].map((candidate) => ({
    language: candidate,
    understanding: snapshotUnderstanding(lesson, candidate, defaultLanguage),
  }));
}

/** Raw first-authored fallback for callers that do not validate question content. */
export function snapshotUnderstandingWithFallback(
  lesson: SnapshotLesson,
  language: string,
  defaultLanguage: string,
  fallback = 'en-GB',
): SnapshotUnderstanding {
  let questions: SnapshotUnderstanding['questions'] = [];
  let applicationTest: SnapshotUnderstanding['applicationTest'] = null;
  for (const candidate of snapshotUnderstandingCandidates(lesson, language, defaultLanguage, fallback)) {
    if (!questions.length && candidate.understanding.questions.length) {
      questions = candidate.understanding.questions;
    }
    if (!applicationTest && candidate.understanding.applicationTest) {
      applicationTest = candidate.understanding.applicationTest;
    }
    if (questions.length && applicationTest) break;
  }
  return { questions, applicationTest };
}

/** A restored identity must identify exactly one lesson and one prefix. */
function restoredLessonPrefixes(snapshot: VersionSnapshot) {
  const byId = new Map<string, string>();
  const seen = new Set<string>();
  for (const lesson of snapshot.course.lessons) {
    const prefix = lesson?.contentIdPrefix || lesson?.code;
    if (
      !lesson?.id ||
      typeof prefix !== 'string' ||
      !prefix ||
      byId.has(lesson.id) ||
      seen.has(prefix)
    )
      return;
    byId.set(lesson.id, prefix);
    seen.add(prefix);
  }
  return byId;
}

/**
 * Pin existing content IDs to the same lesson row, not its position. Older
 * releases used the display code directly. Only the new snapshot is updated,
 * leaving the draft, content fingerprint and previous releases untouched.
 */
export function retainPublishedContentIds(
  next: VersionSnapshot,
  previous: VersionSnapshot,
  restored?: VersionSnapshot,
) {
  const prefixes = new Map<string, string>();
  for (const lesson of previous.course.lessons) {
    if (!lesson?.id || !lesson.code) continue;
    prefixes.set(lesson.id, lesson.contentIdPrefix || lesson.code);
  }
  const reserved = new Set(prefixes.values());
  // A lesson may have been archived for an entire release. Existing live
  // identities always have priority over any older restored display code.
  const historical = restored && restoredLessonPrefixes(restored);
  if (historical) {
    for (const { id } of next.course.lessons) {
      const prefix = historical.get(id);
      if (!prefix || prefixes.has(id) || reserved.has(prefix)) continue;
      prefixes.set(id, prefix);
      reserved.add(prefix);
    }
  }
  for (const lesson of next.course.lessons) {
    let prefix = prefixes.get(lesson.id);
    if (!prefix) {
      // Once there is a release, a number may have belonged to a lesson
      // removed several versions ago. Never give new rows that old identity.
      prefix = `lesson-${lesson.id}`;
      let suffix = 0;
      while (reserved.has(prefix)) prefix = `lesson-${lesson.id}-${++suffix}`;
    }
    reserved.add(prefix);
    if (prefix !== lesson.code) lesson.contentIdPrefix = prefix;
  }
}

export async function captureVersionSnapshot(
  prisma: PrismaService | Prisma.TransactionClient,
  courseId: string,
): Promise<VersionSnapshot> {
  const course = await prisma.commerceCourse.findUnique({
    where: { id: courseId },
    include: {
      localizations: true,
      lessons: {
        where: { archivedAt: null },
        orderBy: { sortOrder: 'asc' },
        include: {
          localizations: { include: { videoSegments: { orderBy: { sortOrder: 'asc' } } } },
          exhibits: { orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }] },
          learningPoints: { orderBy: { sortOrder: 'asc' } },
          triggers: {
            orderBy: [{ timeSeconds: 'asc' }, { sortOrder: 'asc' }],
          },
          readings: { orderBy: { sortOrder: 'asc' } },
          questions: { orderBy: { sortOrder: 'asc' } },
          applicationTests: true,
        },
      },
    },
  });
  if (!course)
    throw new NotFoundException({
      code: 'COURSE_NOT_FOUND',
      message: 'Course not found',
    });
  const testLanguage = course.defaultContentLanguage;
  const learningLanguages = parseLearningLanguages(course.learningLanguages) ?? [testLanguage];

  return {
    formatVersion: 2,
    capturedAt: new Date().toISOString(),
    course: {
      code: course.code,
      slug: course.slug,
      categoryId: course.categoryId,
      coverAssetId: course.coverAssetId,
      learningMode: course.learningMode,
      defaultContentLanguage: course.defaultContentLanguage,
      learningLanguages,
      localizations: course.localizations.map((loc) => ({
        language: loc.language,
        title: loc.title,
        ...(loc.licensor ? { licensor: loc.licensor } : {}),
        ...professorCredit(loc.professorName),
        shortDescription: loc.shortDescription,
        overview: loc.overview,
        whatYouLearn: loc.whatYouLearn,
        provides: loc.provides,
      })),
      lessons: course.lessons.map((lesson) => {
        const exhibitCodeById = new Map(
          lesson.exhibits.map((exhibit) => [exhibit.id, exhibit.code]),
        );
        return {
          id: lesson.id,
          code: lesson.code,
          ...(lesson.courseware && Object.keys(lesson.courseware).length
            ? { courseware: lesson.courseware }
            : {}),
          sortOrder: lesson.sortOrder,
          localizations: lesson.localizations.map((loc) => ({
            language: loc.language,
            title: loc.title,
            description: loc.description,
            videoAssetId: loc.videoAssetId,
            videoDurationSeconds: loc.videoDurationSeconds,
            ...(loc.videoSegments?.length ? {
              videoSegments: loc.videoSegments.map(({ id, assetId, durationSeconds }) => ({
                id, assetId, durationSeconds,
              })),
            } : {}),
            textHtml: loc.textHtml,
            textLearningPoints: loc.textLearningPoints,
          })),
          exhibits: lesson.exhibits.map((exhibit) => ({
            id: exhibit.id,
            code: exhibit.code,
            sortOrder: exhibit.sortOrder,
            type: exhibit.type,
            mediaAssetId: exhibit.mediaAssetId,
            thumbnailAssetId: exhibit.thumbnailAssetId,
            sourceText: exhibit.sourceText,
            localized: exhibit.localized,
          })),
          learningPoints: (lesson.learningPoints ?? []).map((lp) => ({
            language: lp.language,
            code: lp.code,
            title: lp.title,
            source: lp.source,
            timeSeconds: lp.timeSeconds,
            ...(lp.videoSegmentId ? { videoSegmentId: lp.videoSegmentId } : {}),
            anchorHeading: lp.anchorHeading,
            sortOrder: lp.sortOrder,
          })),
          triggers: lesson.triggers.map((trigger) => ({
            exhibitCode: trigger.exhibitId
              ? (exhibitCodeById.get(trigger.exhibitId) ?? null)
              : null,
            language: trigger.language,
            timeSeconds: trigger.timeSeconds,
            ...(trigger.endTimeSeconds != null ? { endTimeSeconds: trigger.endTimeSeconds } : {}),
            ...(trigger.videoSegmentId ? { videoSegmentId: trigger.videoSegmentId } : {}),
          })),
          readings: lesson.readings.map((reading) => ({
            language: reading.language,
            type: reading.type,
            title: reading.title,
            author: reading.author,
            whyRecommended: reading.whyRecommended,
            sortOrder: reading.sortOrder,
          })),
          ...capturedUnderstanding(lesson, testLanguage),
          ...capturedOtherLanguages(lesson, learningLanguages, testLanguage),
        };
      }),
    },
  };
}

function capturedUnderstanding(lesson: {
  questions: Array<SnapshotLesson['questions'][number] & { language: string }>;
  applicationTests: Array<Omit<NonNullable<SnapshotLesson['applicationTest']>, 'questions'> & { language: string; questions?: unknown }>;
}, language: string): SnapshotUnderstanding {
  return {
    questions: defaultLanguageRows(lesson.questions, language).map(({ code, question, referenceAnswer, sortOrder, enabled }) =>
      ({ code, question, referenceAnswer, sortOrder, enabled })),
    applicationTest: (() => {
      const test = defaultLanguageTest(lesson.applicationTests, language);
      if (!test) return null;
      const { questions, ...rest } = test;
      return capturedTest({ ...rest, ...(questions != null ? { questions: applicationQuestions(test) } : {}) });
    })(),
  };
}

function capturedOtherLanguages(lesson: Parameters<typeof capturedUnderstanding>[0], languages: string[], defaultLanguage: string) {
  const variants = Object.fromEntries(languages.filter(language => language !== defaultLanguage).flatMap(language => {
    const understanding = capturedUnderstanding(lesson, language);
    return understanding.questions.length || understanding.applicationTest ? [[language, understanding]] : [];
  }));
  return Object.keys(variants).length ? { understandingByLanguage: variants } : {};
}

function capturedTest(
  test: SnapshotLesson['applicationTest'],
): SnapshotLesson['applicationTest'] {
  return test
    ? {
        ...(test.questions != null ? { questions: test.questions } : {}),
        scenario: test.scenario,
        referenceAnswer: test.referenceAnswer,
        ...(test.assessmentCriteria
          ? { assessmentCriteria: test.assessmentCriteria }
          : {}),
        enabled: test.enabled,
      }
    : null;
}

/**
 * 把快照写回课程工作区（草稿）。用于 Restore / Delete draft / 导入后的整包替换。
 *
 * - Lesson 按 code 复用现有行 ID（课程包只保证 Course ID / Lesson ID，Lesson code 即对外 ID）；
 * - 快照里不存在的 Lesson 设为 archivedAt，学员历史保留；
 * - 媒体资产只引用、不复制；试看与价格不在此处改动。
 */
export async function applyVersionSnapshot(
  prisma: PrismaService,
  courseId: string,
  snapshot: VersionSnapshot,
): Promise<void> {
  await prisma.$transaction(
    (tx) => applyVersionSnapshotInTx(tx, courseId, snapshot),
    { timeout: 60_000 },
  );
}

function invalidExhibitIdentity(): never {
  throw new ConflictException({
    code: 'EXHIBIT_NOT_IN_LESSON',
    message: 'The version contains conflicting exhibit references.',
  });
}

/**
 * Only a stored version belonging to this course can reclaim row identities.
 * Check all owners before deleting anything. The text itself participates in
 * existing version hashes, so keep it byte-for-byte intact, including the IDs.
 */
async function versionExhibitIds(
  tx: Prisma.TransactionClient,
  courseId: string,
  lessons: SnapshotLesson[],
  lessonIds: Map<string, string>,
) {
  const claimed = new Map<string, { lessonId: string; code: string }>();
  const result = new Map<string, Map<string, string>>();
  for (const lesson of lessons) {
    const resolvedLessonId = lessonIds.get(lesson.code);
    if (resolvedLessonId !== lesson.id) invalidExhibitIdentity();
    const ids = new Map<string, string>();
    result.set(resolvedLessonId, ids);
    const codes = new Set(lesson.exhibits.map((entry) => entry.code));
    const claim = (id: string, code: string) => {
      const previous = claimed.get(id);
      if (
        !codes.has(code) ||
        (ids.has(code) && ids.get(code) !== id) ||
        (previous && (previous.lessonId !== resolvedLessonId || previous.code !== code))
      ) invalidExhibitIdentity();
      claimed.set(id, { lessonId: resolvedLessonId, code });
      ids.set(code, id);
    };
    for (const exhibit of lesson.exhibits) {
      if (exhibit.id) claim(exhibit.id, exhibit.code);
    }
    // Older snapshots predate exhibit.id. A linked card retained both the
    // original UUID and the stable code even if the draft since deleted it.
    for (const loc of lesson.localizations) {
      for (const card of exhibitCards(loc.textHtml)) {
        if (card.id && card.code) claim(card.id, card.code);
      }
    }
  }
  if (!lessons.some((lesson) => lesson.exhibits.length)) return result;
  const existing = await tx.exhibit.findMany({
    where: { OR: [{ courseId }, { id: { in: [...claimed.keys()] } }] },
    select: { id: true, courseId: true, lessonId: true, code: true },
  });
  for (const row of existing) {
    const expected = claimed.get(row.id);
    if (expected && (row.courseId !== courseId || row.lessonId !== expected.lessonId || row.code !== expected.code))
      invalidExhibitIdentity();
    claimed.delete(row.id);
    const ids = result.get(row.lessonId);
    if (row.courseId === courseId && ids && !ids.has(row.code))
      ids.set(row.code, row.id);
  }
  for (const id of claimed.keys()) {
    if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id))
      invalidExhibitIdentity();
  }
  return result;
}

/** 在调用方已开启（并已锁住课程行）的事务里写入快照。 */
export async function applyVersionSnapshotInTx(
  tx: Prisma.TransactionClient,
  courseId: string,
  snapshot: VersionSnapshot,
  source: 'package' | 'version' = 'package',
): Promise<void> {
  await lockSnapshotCourseware(tx, snapshot.course.lessons);
  const course = await tx.commerceCourse.findUnique({
    where: { id: courseId },
    select: {
      id: true,
      learningLanguages: true,
      learningMode: true,
      code: true,
      slug: true,
      defaultContentLanguage: true,
      liveVersionId: true,
    },
  });
  if (!course) throw new Error(`Course ${courseId} not found`);

  // The Course ID participates in the content hash. Restoring the snapshot
  // must also restore that ID, while retaining the stable UUID and URL.
  const snapshotCode = snapshot.course.code;
  if (typeof snapshotCode === 'string' && snapshotCode.trim() && snapshotCode !== course.code) {
    await changeCourseCode(tx, courseId, snapshotCode);
  }

  const currentLanguages = (course.learningLanguages as string[]) ?? [];
  const snapshotLanguages = snapshot.course.learningLanguages ?? [];
  // 学习语言只能追加（PRD §22）
  const learningLanguages = [
    ...currentLanguages,
    ...snapshotLanguages.filter((lang) => !currentLanguages.includes(lang)),
  ];

  const existingLessons = await tx.lesson.findMany({
    where: { courseId },
    select: { id: true, code: true, sortOrder: true },
  });
  const existingById = new Map(
    existingLessons.map((lesson) => [lesson.id, lesson]),
  );
  // Learning-point IDs are regenerated below. Preserve only references that
  // can be resolved unambiguously within this course, lesson and language.
  const trialRows = await tx.trialSetting.findMany({ where: { courseId } });
  const points = await tx.learningPoint.findMany({
    where: { lessonId: { in: existingLessons.map(lesson => lesson.id) }, source: 'TEXT' },
    select: { id: true, lessonId: true, language: true, code: true },
  });
  for (const trial of trialRows) {
    const saved = (trial.cutoffs && typeof trial.cutoffs === 'object' && !Array.isArray(trial.cutoffs)
      ? { ...trial.cutoffs } : {}) as Record<string, { textLpCode?: string | null; videoSeconds?: number | null }>;
    const ids = (trial.textCutoffByLanguage && typeof trial.textCutoffByLanguage === 'object' && !Array.isArray(trial.textCutoffByLanguage)
      ? { ...trial.textCutoffByLanguage } : {}) as Record<string, unknown>;
    if (!Object.prototype.hasOwnProperty.call(ids, course.defaultContentLanguage))
      ids[course.defaultContentLanguage] = trial.textCutoffLearningPointId;
    let changed = false;
    for (const [language, id] of Object.entries(ids)) {
      if (saved[language] && Object.prototype.hasOwnProperty.call(saved[language], 'textLpCode')) continue;
      // The legacy confirmation is the last approved boundary. A draft ID
      // may now refer to a different point after authoring changes.
      if (language === course.defaultContentLanguage && typeof id === 'string' && trial.confirmedTextCutoffCode) {
        const draftPoint = points.find(point => point.id === id && point.lessonId === trial.lessonId && point.language === language);
        if (draftPoint?.code !== trial.confirmedTextCutoffCode) {
          const live = course.liveVersionId ? await tx.courseVersion.findUnique({
            where: { id: course.liveVersionId }, select: { courseId: true, snapshotData: true },
          }) : null;
          const liveSnapshot = live?.courseId === courseId && isVersionSnapshot(live.snapshotData) ? live.snapshotData : null;
          // Display codes can move to a different lesson before restore.
          // Only the same course's lesson UUID can carry a confirmed cutoff.
          const owners = existingById.has(trial.lessonId)
            ? liveSnapshot?.course.lessons.filter(lesson => lesson?.id === trial.lessonId)
            : undefined;
          const matches = owners?.length === 1 && Array.isArray(owners[0].learningPoints)
            ? owners[0].learningPoints.filter(point =>
                point?.source === 'TEXT' && point.language === language && point.code === trial.confirmedTextCutoffCode)
            : [];
          if (matches.length !== 1) {
            saved[language] = { ...saved[language], textLpCode: null };
            await tx.trialSetting.update({ where: { id: trial.id }, data: { status: 'RE_CONFIRM' } });
            changed = true;
            continue;
          }
        }
        saved[language] = { ...saved[language], textLpCode: trial.confirmedTextCutoffCode };
        changed = true;
        continue;
      }
      if (typeof id !== 'string') continue;
      const matches = points.filter(point => point.id === id && point.lessonId === trial.lessonId && point.language === language);
      if (matches.length !== 1) continue;
      saved[language] = { ...saved[language], textLpCode: matches[0].code };
      changed = true;
    }
    if (changed) await tx.trialSetting.update({
      where: { id: trial.id }, data: { cutoffs: saved },
    });
  }
  const idByCode = new Map(
    existingLessons.map((lesson) => [lesson.code, lesson.id]),
  );
  const lessonNumberById = new Map(
    existingLessons.map((lesson) => [lesson.id, effectiveLessonNumber(lesson)]),
  );
  // Resolve snapshot lessons to existing rows by stable UUID first, then by
  // the public code. Renumbering or changing the Course ID keeps the UUID but
  // changes the code, while packages can reuse a code with a new snapshot id.
  const resolvedLessons = snapshot.course.lessons.map((lesson) => ({
    lesson,
    lessonId: existingById.has(lesson.id)
      ? lesson.id
      : (idByCode.get(lesson.code) ?? lesson.id),
  }));
  const lessonIdsBySnapshotCode = new Map(
    resolvedLessons.map(({ lesson, lessonId }) => [lesson.code, lessonId]),
  );
  const retainedExhibits = source === 'version'
    ? await versionExhibitIds(
        tx,
        courseId,
        snapshot.course.lessons,
        lessonIdsBySnapshotCode,
      )
    : undefined;
  const snapshotCodes = new Set(
    snapshot.course.lessons.map((lesson) => lesson.code),
  );

  // Free every code that will be rewritten or that currently occupies another
  // snapshot lesson's target code before upserts run. Non-conflicting
  // restores skip this entirely (no writes when nothing moves).
  const targetOwner = new Map<string, string>();
  for (const { lesson, lessonId } of resolvedLessons) {
    if (!targetOwner.has(lesson.code)) targetOwner.set(lesson.code, lessonId);
  }
  const placeholderIds = new Set<string>();
  for (const { lesson, lessonId } of resolvedLessons) {
    const row = existingById.get(lessonId);
    if (row && row.code !== lesson.code) placeholderIds.add(row.id);
  }
  for (const row of existingLessons) {
    const owner = targetOwner.get(row.code);
    if (owner && owner !== row.id) placeholderIds.add(row.id);
  }
  if (placeholderIds.size > 0) {
    const used = new Set([
      ...existingLessons.map((lesson) => lesson.code),
      ...snapshotCodes,
    ]);
    for (const id of placeholderIds) {
      const placeholder = temporaryLessonCode(id, used);
      used.add(placeholder);
      await tx.lesson.update({
        where: { id },
        data: { code: placeholder },
      });
    }
  }

  await tx.lesson.updateMany({
    where: {
      courseId,
      code: { notIn: [...snapshotCodes] },
      archivedAt: null,
    },
    data: { archivedAt: new Date() },
  });

  await tx.commerceCourse.update({
    where: { id: courseId },
    data: {
      categoryId: snapshot.course.categoryId,
      coverAssetId: snapshot.course.coverAssetId,
      // 创建后锁定 Learning mode（PRD §22），保留当前值
      learningMode: course.learningMode as never,
      defaultContentLanguage: snapshot.course.defaultContentLanguage,
      learningLanguages: learningLanguages,
      hasDraft: true,
    },
  });

  // 课程本地化：快照中的语言覆盖；快照外的语言保留（只增不减）
  for (const loc of snapshot.course.localizations) {
    await tx.courseLocalization.upsert({
      where: { courseId_language: { courseId, language: loc.language } },
      create: {
        courseId,
        language: loc.language,
        title: loc.title,
        licensor: loc.licensor ?? null,
        professorName: localizedProfessorName(loc.professorName),
        shortDescription: loc.shortDescription,
        overview: loc.overview,
        whatYouLearn: (loc.whatYouLearn ?? null) as Prisma.InputJsonValue,
        provides: (loc.provides ?? null) as Prisma.InputJsonValue,
      },
      update: {
        title: loc.title,
        licensor: loc.licensor ?? null,
        professorName: localizedProfessorName(loc.professorName),
        shortDescription: loc.shortDescription,
        overview: loc.overview,
        whatYouLearn: (loc.whatYouLearn ?? null) as Prisma.InputJsonValue,
        provides: (loc.provides ?? null) as Prisma.InputJsonValue,
      },
    });
  }

  for (const { lesson, lessonId } of resolvedLessons) {
    await tx.lesson.upsert({
      where: { id: lessonId },
      create: {
        id: lessonId,
        courseId,
        code: lesson.code,
        sortOrder: lesson.sortOrder,
        courseware: lesson.courseware ?? {},
      },
      update: {
        code: lesson.code,
        sortOrder: lesson.sortOrder,
        archivedAt: null,
        courseware: lesson.courseware ?? {},
      },
    });

    await tx.lessonLocalization.deleteMany({ where: { lessonId } });
    await tx.exhibitTrigger.deleteMany({ where: { lessonId } });
    await tx.exhibit.deleteMany({ where: { lessonId } });
    await tx.learningPoint.deleteMany({ where: { lessonId } });
    await tx.recommendedReading.deleteMany({ where: { lessonId } });
    await tx.knowledgeQuestion.deleteMany({ where: { lessonId } });
    await tx.applicationTest.deleteMany({ where: { lessonId } });

    for (const loc of lesson.localizations) {
      await tx.lessonLocalization.create({
        data: {
          lessonId,
          language: loc.language,
          title: loc.title,
          description: loc.description,
          videoAssetId: loc.videoAssetId,
          videoDurationSeconds: loc.videoDurationSeconds,
          ...(loc.videoSegments?.length ? {
            videoSegments: { create: loc.videoSegments.map((segment, sortOrder) => ({ ...segment, sortOrder })) },
          } : {}),
          textHtml: loc.textHtml,
          textLearningPoints: (loc.textLearningPoints ??
            null) as Prisma.InputJsonValue,
        },
      });
    }

    const exhibitIdByCode = new Map<string, string>();
    // 带 sortOrder 的快照按它排；旧快照没有，数组顺序就是顺序。位置重新编成 1..N。
    const exhibitsInOrder = lesson.exhibits.every(
      (exhibit) => typeof exhibit.sortOrder === 'number',
    )
      ? [...lesson.exhibits].sort(
          (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0),
        )
      : lesson.exhibits;
    for (const [index, exhibit] of exhibitsInOrder.entries()) {
      const created = await tx.exhibit.create({
        data: {
          id: retainedExhibits?.get(lessonId)?.get(exhibit.code),
          lessonId,
          courseId,
          sortOrder: index + 1,
          code: exhibit.code,
          type: exhibit.type as never,
          mediaAssetId: exhibit.mediaAssetId,
          thumbnailAssetId: exhibit.thumbnailAssetId,
          sourceText: exhibit.sourceText,
          localized: exhibit.localized ?? {},
        },
      });
      exhibitIdByCode.set(exhibit.code, created.id);
    }

    for (const lp of lesson.learningPoints) {
      await tx.learningPoint.create({
        data: {
          lessonId,
          language: lp.language,
          code: lp.code,
          title: lp.title,
          source: lp.source as never,
          timeSeconds: lp.timeSeconds,
          videoSegmentId: lp.videoSegmentId,
          anchorHeading: lp.anchorHeading,
          sortOrder: lp.sortOrder,
        },
      });
    }
    for (const trigger of lesson.triggers) {
      await tx.exhibitTrigger.create({
        data: {
          lessonId,
          exhibitId: trigger.exhibitCode
            ? (exhibitIdByCode.get(trigger.exhibitCode) ?? null)
            : null,
          language: trigger.language,
          timeSeconds: trigger.timeSeconds,
          ...(trigger.endTimeSeconds != null ? { endTimeSeconds: trigger.endTimeSeconds } : {}),
          videoSegmentId: trigger.videoSegmentId,
        },
      });
    }
    for (const reading of lesson.readings) {
      await tx.recommendedReading.create({
        data: {
          lessonId,
          language: reading.language,
          type: reading.type as never,
          title: reading.title,
          author: reading.author,
          whyRecommended: reading.whyRecommended,
          sortOrder: reading.sortOrder,
        },
      });
    }
    // 题目编号在课程内唯一：旧快照里的编号（每个课时都从 K-0001 起）可能已被别的课时占用，
    // 占用了就按 K-{课时号}{序号} 顺延，没占用就保留快照里的编号。
    const lessonNo = lessonNumber(lesson.code, lesson.sortOrder);
    const takenKnowledge = new Set(
      (
        await tx.knowledgeQuestion.findMany({
          where: { courseId },
          select: { code: true },
        })
      ).map((row) => row.code),
    );
    let sequence = 0;
    const variants = {
      ...lesson.understandingByLanguage,
      [snapshot.course.defaultContentLanguage]: snapshotUnderstanding(lesson, snapshot.course.defaultContentLanguage, snapshot.course.defaultContentLanguage),
    };
    for (const [language, variant] of Object.entries(variants)) for (const question of variant.questions) {
      let code = question.code;
      while (!code || takenKnowledge.has(code)) {
        sequence += 1;
        code = formatKnowledgeCode(lessonNo, sequence);
      }
      takenKnowledge.add(code);
      await tx.knowledgeQuestion.create({
        data: {
          lessonId,
          courseId,
          language,
          code,
          question: question.question,
          referenceAnswer: question.referenceAnswer,
          sortOrder: question.sortOrder,
          enabled: question.enabled,
        },
      });
    }
    for (const [language, { applicationTest }] of Object.entries(variants)) {
      if (!applicationTest) continue;
      const takenApplication = new Set(
        (
          await tx.applicationTest.findMany({
            where: { courseId },
            select: { code: true },
          })
        ).map((row) => row.code),
      );
      let applicationSequence = 1;
      while (
        takenApplication.has(
          formatApplicationCode(lessonNo, applicationSequence),
        )
      ) {
        applicationSequence += 1;
      }
      await tx.applicationTest.create({
        data: {
          lessonId,
          courseId,
          language,
          code: formatApplicationCode(lessonNo, applicationSequence),
          ...(applicationTest.questions != null ? { questions: applicationTest.questions } : {}),
          scenario: applicationTest.scenario,
          referenceAnswer: applicationTest.referenceAnswer,
          assessmentCriteria: applicationTest.assessmentCriteria ?? null,
          enabled: applicationTest.enabled,
        },
      });
    }
  }

  // Lessons moved aside for a snapshot lesson that is not part of this
  // snapshot end up archived. Give them a stable retired code that keeps
  // their original Lesson Number instead of leaving ~tmp-<uuid> behind.
  const resolvedLessonIds = new Set(
    resolvedLessons.map(({ lessonId }) => lessonId),
  );
  const retiredIds = [...placeholderIds].filter(
    (id) => !resolvedLessonIds.has(id),
  );
  if (retiredIds.length > 0) {
    const used = new Set<string>([
      ...snapshotCodes,
      ...existingLessons
        .filter((lesson) => !placeholderIds.has(lesson.id))
        .map((lesson) => lesson.code),
    ]);
    for (const id of retiredIds) {
      const code = retiredLessonCode(id, lessonNumberById.get(id) ?? 0, used);
      used.add(code);
      await tx.lesson.update({ where: { id }, data: { code } });
    }
  }
}

interface CompletenessTrial {
  trialEnabled: boolean;
  trialRows: ContentTrialRow[];
}

/** TrialService.get 的结果 → 完成度要看的试看设置（试看不在快照里，随课程当前设置读取）。 */
export function completenessTrial(trial: {
  enabled: boolean;
  rows: Array<ContentTrialRow & { inTrial: boolean }>;
}): CompletenessTrial {
  return {
    trialEnabled: trial.enabled,
    trialRows: trial.rows
      .filter((row) => row.inTrial)
      .map((row) => ({
        lessonId: row.lessonId,
        status: row.status,
        videoCutoffSeconds: row.videoCutoffSeconds,
        textCutoffLearningPointId: row.textCutoffLearningPointId,
        videoCutoffByLanguage: row.videoCutoffByLanguage,
        textCutoffByLanguage: row.textCutoffByLanguage,
        learningPoints: row.learningPoints,
      })),
  };
}

/**
 * 快照 → 完成度输入。草稿、线上版本、导出检查和预览都先拍快照再走这里，
 * 所以同一份内容在哪里算出的 issues 都一样。
 */
function projectedDeliveryIssue(
  snapshot: VersionSnapshot,
  lesson: VersionSnapshot['course']['lessons'][number],
  language: string,
) {
  // A snapshot is portable and has no course UUID. Reuse the media owner for
  // measurement only. Real projection always uses the authorized course ID.
  const source =
    lesson.localizations.find((loc) => loc.language === language)?.textHtml ??
    '';
  const courseId =
    imageSources(source)
      .map(({ src }) => courseImage(src))
      .find(Boolean)?.owner ?? '00000000-0000-4000-8000-000000000000';
  const rows = lessonProjection.rebuildContents(
    lesson,
    snapshot,
    courseId,
    language,
  );
  const problem = deliveryIssue(rows);
  if (problem) return problem;

  // Measure the largest possible trial (full excerpt), including proxy URLs.
  const proxy = (asset: string) =>
    '/api/admin-course-media/' +
    courseId +
    '/assets/' +
    asset +
    '?language=' +
    language;
  const projected = rows.map((raw) => {
    const row = raw as {
      type: string;
      html?: string;
      url?: string;
      nodes: { id: string; url?: string; thumbnail?: string }[];
    };
    const learnerUrl = (url?: string) =>
      url?.startsWith('/api/portal/v1/media/')
        ? proxy(url.split('/').pop()!)
        : url;
    const nodes = row.nodes.map((node) => ({
      ...node,
      url: learnerUrl(node.url),
      thumbnail: learnerUrl(node.thumbnail),
    }));
    if (row.type !== 'text')
      return {
        ...row,
        nodes,
        url: learnerUrl(row.url),
        exhibitMode: 'authored',
      };
    const images = new Map(
      nodes
        .filter((n) => n.id.startsWith('inline-'))
        .map((n) => [n.id.slice(7), n.url]),
    );
    const html = rewriteInlineImages(row.html ?? '', courseId, images);
    return { ...row, nodes, html, previewHtml: html, exhibitMode: 'authored' };
  });
  return deliveryIssue(projected);
}

export function snapshotToCompletenessInput(
  snapshot: VersionSnapshot,
  trial: CompletenessTrial,
  options: { brokenAssetIds?: ReadonlySet<string> } = {},
): CompletenessInput {
  const localizations: ContentLocalization[] = snapshot.course.localizations;
  const lessons: ContentLesson[] = snapshot.course.lessons.map((lesson) => ({
    id: lesson.id,
    code: lesson.code,
    sortOrder: lesson.sortOrder,
    localizations: lesson.localizations.map((loc) => ({
      language: loc.language,
      title: loc.title,
      description: loc.description,
      videoAssetId: loc.videoAssetId,
      videoDurationSeconds: loc.videoDurationSeconds,
      videoSegments: loc.videoSegments,
      textHtml: loc.textHtml,
      deliveryProblem: projectedDeliveryIssue(snapshot, lesson, loc.language),
    })),
    learningPoints: lesson.learningPoints.map((lp) => ({
      language: lp.language,
      source: lp.source,
      code: lp.code,
      title: lp.title,
      timeSeconds: lp.timeSeconds,
      videoSegmentId: lp.videoSegmentId,
    })),
    triggers: (lesson.triggers ?? []).map((trigger) => ({
      language: trigger.language,
      exhibitCode: trigger.exhibitCode,
      timeSeconds: trigger.timeSeconds,
      ...(trigger.endTimeSeconds != null ? { endTimeSeconds: trigger.endTimeSeconds } : {}),
      videoSegmentId: trigger.videoSegmentId,
    })),
    exhibits: (lesson.exhibits ?? []).map((exhibit) => ({
      code: exhibit.code,
      type: exhibit.type,
      mediaAssetId: exhibit.mediaAssetId,
      thumbnailAssetId: exhibit.thumbnailAssetId,
      sourceText: exhibit.sourceText,
      localized: exhibit.localized,
    })),
    readings: lesson.readings ?? [],
    questions: lesson.questions,
    applicationTest: lesson.applicationTest,
  }));
  return {
    categoryId: snapshot.course.categoryId,
    coverAssetId: snapshot.course.coverAssetId,
    learningMode: snapshot.course.learningMode,
    learningLanguages: snapshot.course.learningLanguages,
    defaultContentLanguage: snapshot.course.defaultContentLanguage,
    localizations,
    lessons,
    trialEnabled: trial.trialEnabled,
    trialRows: trial.trialRows,
    brokenAssetIds: options.brokenAssetIds,
  };
}

/**
 * 这门课里文件已损坏或丢失的资产（CourseMediaAsset.brokenAt 非空）。
 * 完成度据此把封面、视频、展品文件标成 "This file is missing or damaged"。
 */
export async function loadBrokenAssetIds(
  prisma: PrismaService | Prisma.TransactionClient,
  courseId: string,
): Promise<ReadonlySet<string>> {
  const rows = await prisma.courseMediaAsset.findMany({
    where: { courseId, brokenAt: { not: null } },
    select: { id: true },
  });
  return new Set(rows.map((row) => row.id));
}
