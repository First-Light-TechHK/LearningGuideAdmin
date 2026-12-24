import { exhibitWindowIssues } from './exhibit-windows';
import { overviewProblem } from './course-overview';
import {
  validApplicationQuestionId,
  validQuestionCriteria,
} from './application-questions';
import { exhibitCodeKey, lessonNumber } from './code-allocator';
import { packageVideos, packageVideoLearningPoints, packageVideoTriggers } from './contracts/manifest';
import type {
  PackageCourse,
  PackageLesson,
  PackageValidationIssue,
  PackageValidationReport,
} from './contracts/manifest';

/**
 * 内容完整性校验（结合 §17.4 口径，但导入/导出仅产生报告、不阻断结构性问题）。
 * 媒体存在性与签名校验由 package service 在解包时完成。
 */
export interface ValidateScope {
  /** 允许只对特定动作分级：import / uat / approve / export。默认 import。 */
  forAction?: 'import' | 'uat' | 'approve' | 'export';
}

export function validateCourseContent(
  course: PackageCourse,
  scope: ValidateScope = {},
): PackageValidationReport {
  const errors: PackageValidationIssue[] = [];
  const warnings: PackageValidationIssue[] = [];
  const err = (code: string, message: string, path?: string) =>
    errors.push({ level: 'error', code, message, path });
  const warn = (code: string, message: string, path?: string) =>
    warnings.push({ level: 'warning', code, message, path });

  const languages = course.learningLanguages ?? [];
  const defaultLanguage = course.defaultContentLanguage ?? languages[0] ?? 'en-GB';
  const validationLanguages = [...new Set([defaultLanguage, ...languages])];
  const structureErrors: PackageValidationIssue[] = [];

  for (const [language, copy] of Object.entries(course.localized ?? {})) {
    const problem = overviewProblem(copy?.overview, language);
    if (problem)
      err(
        problem.code,
        problem.message,
        `course.localized.${language}.overview`,
      );
    if (copy?.licensor != null && typeof copy.licensor !== 'string') {
      err('COURSE_LICENSOR_INVALID', 'Licensor must be text.', `course.localized.${language}.licensor`);
    }
    if (copy?.professorName != null && typeof copy.professorName !== 'string') {
      err('COURSE_PROFESSOR_INVALID', 'Professor name must be text.', `course.localized.${language}.professorName`);
    }
  }
  // 课程级
  if (!course.cover)
    warn('COURSE_COVER_MISSING', 'course has no cover', 'course.cover');
  for (const lang of validationLanguages) {
    const loc = course.localized?.[lang];
    if (!loc) {
      if (lang === defaultLanguage) {
        err(
          'COURSE_LOCALIZATION_MISSING',
          `missing default localization for ${lang}`,
          `course.localized.${lang}`,
        );
      } else {
        warn(
          'COURSE_LOCALIZATION_MISSING',
          `missing localization for ${lang}`,
          `course.localized.${lang}`,
        );
      }
      continue;
    }
    if (!loc.title || !loc.title.trim()) {
      const message = `course title empty (${lang})`;
      const path = `course.localized.${lang}.title`;
      if (lang === defaultLanguage) err('COURSE_TITLE_MISSING', message, path);
      else warn('COURSE_TITLE_MISSING', message, path);
    }
    if (!loc.shortDescription?.trim())
      warn('COURSE_SHORT_DESC_MISSING', `short description missing (${lang})`);
    if (
      loc.overview == null ||
      (typeof loc.overview === 'string' && !loc.overview.trim())
    )
      warn('COURSE_OVERVIEW_MISSING', `overview missing (${lang})`);
    if (!loc.whatYouLearn || loc.whatYouLearn.length === 0)
      warn('COURSE_WHAT_YOU_LEARN_MISSING', `whatYouLearn missing (${lang})`);
  }
  if (!course.lessons || course.lessons.length === 0) {
    err('COURSE_NO_LESSONS', 'course has no lessons', 'course.lessons');
  }

  // 课时级
  const lessonOwners = new Map<number, string>();
  const exhibitOwners = new Map<string, string>();
  for (const lesson of course.lessons ?? []) {
    const number = lessonNumber(lesson.code, lesson.order);
    const owner = lessonOwners.get(number);
    if (owner !== undefined) {
      err('LESSON_NUMBER_DUPLICATE',
        `Lessons ${owner} and ${lesson.code} use the same lesson number ${number}.`,
        `lessons.${lesson.code}.code`);
    } else {
      lessonOwners.set(number, lesson.code);
    }
    for (const exhibit of lesson.exhibits ?? []) {
      const key = exhibitCodeKey(exhibit.code);
      const previous = exhibitOwners.get(key);
      if (previous !== undefined) {
        err('EXHIBIT_DUPLICATE',
          `Duplicate exhibit ${exhibit.code} in lessons ${previous} and ${lesson.code}.`,
          `lessons.${lesson.code}.exhibits.${exhibit.code}`);
      } else {
        exhibitOwners.set(key, lesson.code);
      }
    }
    validateLesson(lesson, validationLanguages, course.learningMode, defaultLanguage, {
      err,
      warn,
      structureErrors,
    });
  }
  if (course.trial?.enabled) {
    const knownLessons = new Set((course.lessons ?? []).map((l) => l.code));
    for (const row of course.trial.lessons ?? []) {
      if (!knownLessons.has(row.lessonRef)) {
        err(
          'TRIAL_LESSON_UNKNOWN',
          `trial references unknown lesson ${row.lessonRef}`,
          'course.trial',
        );
      }
    }
  }

  // 分级：结构性错误在任何动作都阻断；其余按 forAction 决定是否升级为 error
  const forAction = scope.forAction ?? 'import';
  const blocking: PackageValidationIssue[] = [];
  const soft: PackageValidationIssue[] = [];
  for (const issue of errors) {
    if (
      isStructural(issue.code) ||
      (forAction === 'import' && IMPORT_BLOCKING_CODES.has(issue.code))
    )
      blocking.push(issue);
    else if (forAction === 'approve')
      blocking.push({ ...issue, level: 'error' });
    else soft.push({ ...issue, level: 'warning' });
  }
  const allWarnings = [...warnings, ...soft];

  return {
    errors: blocking,
    warnings: allWarnings,
    incomplete: allWarnings.length > 0 || blocking.length > 0,
  };
}

/** Design §17.4：这些错误在 Import 阶段就阻断（而不是等到发布）。 */
const IMPORT_BLOCKING_CODES = new Set([
  'LEARNING_POINT_TIME_BEYOND_VIDEO',
  'COURSE_OVERVIEW_TOO_LONG',
  'COURSE_OVERVIEW_INVALID',
]);

function isStructural(code: string): boolean {
  return (
    code === 'COURSE_PROFESSOR_INVALID' ||
    code === 'UNDERSTANDING_INVALID' ||
    code === 'VIDEO_SEGMENT_NOT_IN_LESSON' ||
    code.includes('UNKNOWN') ||
    code.includes('DUPLICATE') ||
    code.includes('REF_MISSING') ||
    code.includes('INVALID_TYPE') ||
    code.includes('TRIGGER')
  );
}

function validateLesson(
  lesson: PackageLesson,
  languages: string[],
  mode: string,
  defaultLanguage: string,
  out: {
    err: (code: string, message: string, path?: string) => void;
    warn: (code: string, message: string, path?: string) => void;
    structureErrors: PackageValidationIssue[];
  },
) {
  const seenLp = new Map<string, Set<string>>();
  const exhibits = lesson.exhibits ?? [];
  const exhibitCodes = new Set(exhibits.map((e) => e.code));
  for (const ex of exhibits) {
    if (!ex.localized || Object.keys(ex.localized).length === 0) {
      out.err(
        'EXHIBIT_NO_LOCALIZED',
        `exhibit ${ex.code} has no localized content`,
        `lessons.${lesson.code}.exhibits.${ex.code}`,
      );
    }
    if ((ex.type === 'VIDEO' || ex.type === 'MODEL3D') && !ex.thumbnail) {
      out.warn(
        'THUMBNAIL_MISSING',
        `exhibit ${ex.code} (${ex.type}) requires a thumbnail`,
        `lessons.${lesson.code}.exhibits.${ex.code}`,
      );
    }
  }

  const needsVideo = mode === 'VIDEO_ONLY' || mode === 'VIDEO_AND_TEXT';
  const needsText = mode === 'TEXT_ONLY' || mode === 'VIDEO_AND_TEXT';

  for (const lang of languages) {
    const isDefault = lang === defaultLanguage;
    const loc = lesson.localized?.[lang];
    if (!loc) {
      if (isDefault) {
        out.err(
          'LESSON_LOCALIZATION_MISSING',
          `lesson ${lesson.code} missing localization ${lang}`,
          `lessons.${lesson.code}.localized.${lang}`,
        );
      } else {
        out.warn(
          'LESSON_LOCALIZATION_MISSING',
          `lesson ${lesson.code} missing localization ${lang}`,
          `lessons.${lesson.code}.localized.${lang}`,
        );
      }
      continue;
    }
    if (!loc.title?.trim()) {
      const message = `lesson ${lesson.code} title empty (${lang})`;
      const path = `lessons.${lesson.code}.localized.${lang}.title`;
      if (isDefault) out.err('LESSON_TITLE_MISSING', message, path);
      else out.warn('LESSON_TITLE_MISSING', message, path);
    }

    if (needsVideo) {
      if (!packageVideos(loc).length) {
        const message = `lesson ${lesson.code} requires a video (${lang})`;
        const path = `lessons.${lesson.code}.localized.${lang}.video`;
        if (isDefault) out.err('LESSON_VIDEO_MISSING', message, path);
        else out.warn('LESSON_VIDEO_MISSING', message, path);
      } else {
        const segments = new Map(loc.videoSegments?.map((segment) => [segment.id, segment]));
        const durationFor = (segmentId?: string) => segmentId
          ? segments.get(segmentId)?.durationSeconds : loc.video?.durationSeconds;
        const validateSegment = (segmentId?: string) => {
          if (loc.videoSegments && (!segmentId || !segments.has(segmentId))) {
            out.err('VIDEO_SEGMENT_NOT_IN_LESSON', 'The video segment does not belong to this lesson and language.',
              `lessons.${lesson.code}.localized.${lang}.videoSegments`);
          }
        };
        const seen = new Set<string>();
        const points = packageVideoLearningPoints(loc);
        for (const lp of points) {
          validateSegment(lp.segmentId);
          const duration = durationFor(lp.segmentId);
          if (seen.has(lp.code))
            out.err(
              'LEARNING_POINT_DUPLICATE',
              `duplicate learning point ${lp.code} (${lesson.code}/${lang})`,
              `lessons.${lesson.code}.localized.${lang}.video`,
            );
          seen.add(lp.code);
          if (typeof lp.timeSeconds !== 'number' || lp.timeSeconds < 0) {
            out.err(
              'LEARNING_POINT_INVALID_TIME',
              `learning point ${lp.code} invalid time`,
              `lessons.${lesson.code}.localized.${lang}.video`,
            );
          } else if (
            typeof duration === 'number' &&
            duration >= 0 &&
            lp.timeSeconds > duration
          ) {
            // Design §17.4 #14：学习点时间超过视频时长在 Import 阶段就是 ERROR。
            out.err(
              'LEARNING_POINT_TIME_BEYOND_VIDEO',
              `learning point ${lp.code} (${lp.timeSeconds}s) is beyond video length (${duration}s)`,
              `lessons.${lesson.code}.localized.${lang}.video`,
            );
          }
        }
        if (!points.length) {
          out.warn(
            'LESSON_VIDEO_NO_LP',
            `lesson ${lesson.code} video has no learning points (${lang})`,
            `lessons.${lesson.code}.localized.${lang}.video`,
          );
        }
        const triggers = packageVideoTriggers(loc);
        const windows = triggers.map(trg => ({
          segment: trg.segmentId, duration: durationFor(trg.segmentId),
          exhibit: trg.exhibitRef, start: trg.timeSeconds ?? NaN, end: trg.endTimeSeconds,
          legacy: trg.endTimeSeconds === undefined,
        }));
        for (const issue of exhibitWindowIssues(windows)) {
          out.err(issue.code, issue.message, `lessons.${lesson.code}.localized.${lang}.videoExhibitTriggers[${issue.index}]`);
        }
        for (const trg of triggers) {
          validateSegment(trg.segmentId);
          const duration = durationFor(trg.segmentId);
          if (loc.videoSegments && (trg.timeSeconds < 0 || (duration !== undefined && trg.timeSeconds > duration))) {
            out.err('TRIGGER_TIME_BEYOND_VIDEO', 'The exhibit trigger time is outside the video segment.',
              `lessons.${lesson.code}.localized.${lang}.videoExhibitTriggers`);
          }
          if (!exhibitCodes.has(trg.exhibitRef)) {
            out.err(
              'TRIGGER_EXHIBIT_UNKNOWN',
              `trigger references unknown exhibit ${trg.exhibitRef} (${lesson.code}/${lang})`,
              `lessons.${lesson.code}.localized.${lang}.video.exhibitTriggers`,
            );
          }
        }
      }
    }

    if (needsText) {
      if (!loc.text?.html?.trim()) {
        const message = `lesson ${lesson.code} requires text (${lang})`;
        const path = `lessons.${lesson.code}.localized.${lang}.text`;
        if (isDefault) out.err('LESSON_TEXT_MISSING', message, path);
        else out.warn('LESSON_TEXT_MISSING', message, path);
      } else if (
        !loc.text.learningPoints ||
        loc.text.learningPoints.length === 0
      ) {
        out.warn(
          'LESSON_TEXT_NO_LP',
          `lesson ${lesson.code} text has no learning points (${lang})`,
          `lessons.${lesson.code}.localized.${lang}.text`,
        );
      }
    }

    seenLp.set(lang, new Set());
  }

  if (
    lesson.applicationTest?.assessmentCriteria != null &&
    typeof lesson.applicationTest.assessmentCriteria !== 'string'
  ) {
    out.err(
      'UNDERSTANDING_INVALID',
      'Invalid assessment criteria.',
      'lessons.' + lesson.code + '.applicationTest',
    );
  }
  for (const test of [lesson.applicationTest, ...Object.values(lesson.understandingByLanguage ?? {}).map(v => v?.applicationTest)]) {
    if (test?.questions !== undefined && (!Array.isArray(test.questions) ||
        test.questions.some(
          (q) =>
            !q ||
            !validApplicationQuestionId(q.id) ||
            typeof q.question !== 'string' ||
            typeof q.referenceAnswer !== 'string' ||
            !validQuestionCriteria(q.assessmentCriteria),
        ) ||
      new Set(test.questions.map(q => q.id)).size !== test.questions.length)) {
      out.err('UNDERSTANDING_INVALID', 'Invalid application questions.', 'lessons.' + lesson.code + '.applicationTest');
    }
  }
  for (const [language, variant] of Object.entries(
    lesson.understandingByLanguage ?? {},
  )) {
    const path = `lessons.${lesson.code}.understandingByLanguage.${language}`;
    if (
      !languages.includes(language) ||
      !variant ||
      typeof variant !== 'object' ||
      (variant.knowledgeTest !== undefined &&
        (!Array.isArray(variant.knowledgeTest?.questions) ||
          variant.knowledgeTest.questions.some(
            (question) =>
              typeof question?.question !== 'string' ||
              !question.question.trim(),
          ))) ||
      (variant.applicationTest !== undefined &&
        (typeof variant.applicationTest?.scenario !== 'string' ||
          (variant.applicationTest.assessmentCriteria != null &&
            typeof variant.applicationTest.assessmentCriteria !== 'string')))
    ) {
      out.err(
        'UNDERSTANDING_INVALID',
        'Invalid localized test or learning language.',
        path,
      );
    }
  }

  // 推荐阅读
  for (const [lang, rows] of Object.entries(lesson.recommendedReading ?? {})) {
    for (const r of rows ?? []) {
      if (!r.title?.trim() || !r.type) {
        out.err(
          'READING_INVALID',
          `recommended reading invalid (${lesson.code}/${lang})`,
          `lessons.${lesson.code}.recommendedReading.${lang}`,
        );
      }
    }
  }
}
