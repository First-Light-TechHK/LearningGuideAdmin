import { applicationQuestions } from './application-questions';
import { computeCompleteness } from './completeness';
import {
  type VersionSnapshot,
  snapshotToCompletenessInput,
  isVersionSnapshot,
  snapshotUnderstandingCandidates,
} from './version-snapshot';

export function learnerSnapshot(snapshot: VersionSnapshot): VersionSnapshot {
  // Older imported snapshots can contain null localization entries.
  // Drop only malformed display entries without altering the stored snapshot.
  snapshot = { ...snapshot, course: { ...snapshot.course,
    localizations: snapshot.course.localizations.filter(loc => loc && typeof loc.language === 'string'),
    lessons: snapshot.course.lessons.filter(Boolean).map(lesson => ({ ...lesson,
      localizations: (lesson.localizations ?? []).filter(loc => loc && typeof loc.language === 'string'),
    })),
  } };
  let visible = snapshot.visibleStudyLessonIds;
  if (!Array.isArray(visible)) {
    // Legacy projections with a partial snapshot retain their existing shape.
    // A complete publishable snapshot carries enough information to reapply the Study gate.
    if (
      !snapshot.course.learningLanguages?.length ||
      !snapshot.course.learningMode
    )
      return snapshot;
    const completeness = computeCompleteness(
      snapshotToCompletenessInput(snapshot, {
        trialEnabled: false,
        trialRows: [],
      }),
    );
    // Reconstruct the Study gate in effect before snapshots stored their visible IDs.
    // New delivery limits block republishing but must not expose other unfinished lessons.
    if (!completeness.steps.courseInformation.complete) return snapshot;
    visible = completeness.steps.content.lessons
      .filter(
        (lesson) =>
          !lesson.issues.some(
            ({ part, code }) =>
              (part === 'LESSON_INFO' || part === 'STUDY') &&
              code !== 'LESSON_DELIVERY_LIMIT' &&
              code !== 'DELIVERY_TEXT_TOO_LONG' &&
              code !== 'DELIVERY_TEXT_INVALID',
          ),
      )
      .map((lesson) => lesson.lessonId);
    if (!visible.length) return snapshot;
  }
  const ids = new Set(visible);
  return {
    ...snapshot,
    course: {
      ...snapshot.course,
      lessons: snapshot.course.lessons.filter((lesson) => ids.has(lesson.id)),
    },
  };
}

// Old snapshots contain one unnamed test per lesson and language.
export function selectApplication<T extends { assessmentId?: string }>(
  tests: T[],
  assessmentId?: string,
) {
  const matches =
    assessmentId === undefined
      ? tests
      : tests.filter(
          (test) => (test.assessmentId ?? 'default') === assessmentId,
        );
  return matches.length === 1 ? matches[0] : null;
}

export function publishedApplications(snapshot: unknown) {
  if (!isVersionSnapshot(snapshot)) return [];
  const { lessons, defaultContentLanguage, learningLanguages } =
    learnerSnapshot(snapshot).course;
  const languages = [
    ...new Set([defaultContentLanguage, ...(learningLanguages ?? [])]),
  ];
  return lessons.flatMap((lesson) => {
    return languages.flatMap((language) => {
      // Requested -> default -> en-GB -> every other listed language. The
      // first enabled, well-formed application definition wins.
      const languagesToTry = [
        ...new Set([language, defaultContentLanguage, 'en-GB', ...languages]),
      ];
      for (const candidateLanguage of languagesToTry) {
        const definition = candidateLanguage === defaultContentLanguage
          ? lesson
          : lesson.understandingByLanguage?.[candidateLanguage];
        // An explicit applicationTests list supersedes the legacy single test
        // field, including when another language falls back to this one.
        if (definition && 'applicationTests' in definition) continue;
        const test = snapshotUnderstandingCandidates(
          lesson,
          candidateLanguage,
          defaultContentLanguage,
        )[0].understanding.applicationTest;
        if (!test?.enabled) continue;
        const rows = applicationQuestions(test);
        if (!rows.length || !rows.every(q => q.question.trim() && q.referenceAnswer.trim())) continue;
        return [{
          lessonId: lesson.id,
          code: lesson.code,
          language,
          // Fallback copies serve learner lookups only; published assessment
          // links stay with the language that authored the test.
          ...(candidateLanguage !== language ? { fallbackFrom: candidateLanguage } : {}),
          test: { ...test, referenceAnswer: test.referenceAnswer ?? '' },
        }];
      }
      return [];
    });
  });
}
