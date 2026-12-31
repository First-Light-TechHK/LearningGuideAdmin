import {
  applicationQuestions,
  validQuestionCriteria,
} from '../commerce-courses/application-questions';
import {
  learnerSnapshot,
  publishedApplications,
} from '../commerce-courses/published-applications';
import { isVersionSnapshot } from '../commerce-courses/version-snapshot';
import {
  applicationQuestionHash,
  isAssessmentId,
} from './contract/application-link';

type Published = ReturnType<typeof publishedApplications>[number] & {
  assessmentId?: string;
};

// This is a read adapter only. The existing single test has no independent ID.
export function knowledgeApplications(snapshot: unknown): Published[] {
  if (!isVersionSnapshot(snapshot)) return [];
  const current = publishedApplications(snapshot);
  const { lessons, learningLanguages, defaultContentLanguage } =
    snapshot.course;
  if (
    !lessons.some(
      (lesson) =>
        lesson &&
        ('applicationTests' in lesson ||
          Object.values(lesson.understandingByLanguage ?? {}).some(
            (variant) => variant && 'applicationTests' in variant,
          )),
    )
  )
    return current;

  const languages = new Set([
    defaultContentLanguage,
    ...(learningLanguages ?? []),
  ]);
  const replaced = new Set<string>();
  const result: Published[] = [];
  for (const lesson of learnerSnapshot(snapshot).course.lessons) {
    for (const language of languages) {
      const variant =
        language === defaultContentLanguage
          ? lesson
          : lesson.understandingByLanguage?.[language];
      if (!variant || !('applicationTests' in variant)) continue;
      // An explicit list supersedes the legacy field even when empty or invalid.
      replaced.add(JSON.stringify([lesson.id, language]));
      const tests: unknown = variant.applicationTests;
      if (!Array.isArray(tests)) continue;
      const ids = new Set<string>();
      const group: Published[] = [];
      for (const entry of tests as unknown[]) {
        if (!entry || typeof entry !== 'object') break;
        const row = entry as Record<string, unknown>;
        const {
          assessmentId,
          enabled,
          scenario,
          referenceAnswer,
          assessmentCriteria,
          code,
        } = row;
        if (!isAssessmentId(assessmentId) || ids.has(assessmentId)) break;
        ids.add(assessmentId);
        if (
          enabled !== true ||
          typeof scenario !== 'string' ||
          !scenario.trim() ||
          typeof referenceAnswer !== 'string' ||
          !referenceAnswer.trim() ||
          (assessmentCriteria != null &&
            !validQuestionCriteria(assessmentCriteria))
        )
          continue;
        group.push({
          lessonId: lesson.id,
          language,
          assessmentId,
          code: typeof code === 'string' && code.trim() ? code : lesson.code,
          test: {
            enabled,
            scenario,
            referenceAnswer,
            ...(typeof assessmentCriteria === 'string' && {
              assessmentCriteria,
            }),
          },
        });
      }
      if (ids.size === tests.length) result.push(...group);
    }
  }
  return result.concat(
    current.filter(
      (item) => !replaced.has(JSON.stringify([item.lessonId, item.language])),
    ),
  );
}

export function publishedAssessmentLinks(courseId: string, snapshot: unknown) {
  return knowledgeApplications(snapshot).flatMap(
    ({ lessonId, language, code, test, assessmentId, fallbackFrom }) =>
      fallbackFrom
        ? []
        : applicationQuestions(test).map(({ question }) => ({
            courseId,
            lessonId,
            language,
            code,
            ...(assessmentId && { assessmentId }),
            questionHash: applicationQuestionHash(question),
            title: question.trim().slice(0, 200),
          })),
  );
}
