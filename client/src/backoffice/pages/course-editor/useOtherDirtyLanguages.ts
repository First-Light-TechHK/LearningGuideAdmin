import { useMemo, useSyncExternalStore } from 'react';

import type { CourseDetail, Lesson } from '../../contracts/course';
import { getDraftStoreVersion, readDraft, subscribeDraftStore } from '../../lib/editorDraftStore';
import { mergeLessonDraft, parseLessonDraft, SHARED_LESSON_DRAFT_KEYS, type LessonDraft } from './drafts/lessonDraft';
import { sameValue } from './drafts/merge';
import { readStudy, type StudyHead } from './drafts/studyReadback';

const shared = new Set<keyof LessonDraft>(SHARED_LESSON_DRAFT_KEYS);

// New fields are language-specific unless the shared-field contract says otherwise.
export function hasLanguageSpecificDirty(draft: LessonDraft, server: LessonDraft): boolean {
  return (Object.keys(draft) as (keyof LessonDraft)[]).some(key => !shared.has(key) && !sameValue(draft[key], server[key]));
}

export function useOtherDirtyLanguages(
  course: CourseDetail,
  editableLessonId: string | undefined,
  contentLanguage: string,
  studyCourse: CourseDetail,
  studyLesson: Lesson | undefined,
  studyHead: StudyHead | null,
) {
  // The server has no access to this browser's draft storage.
  const version = useSyncExternalStore<number | null>(subscribeDraftStore, getDraftStoreVersion, () => null);
  return useMemo(() => {
    if (version === null || !editableLessonId) return [];
    return course.learningLanguages.filter(language => {
      if (language === contentLanguage) return false;
      const stored = readDraft({
        courseId: course.id, step: 'study', lessonId: editableLessonId, language,
      }, parseLessonDraft);
      if (!stored) return false;
      const server = readStudy(studyCourse, studyLesson, language, studyHead).draft;
      return hasLanguageSpecificDirty(mergeLessonDraft(stored.draft, stored.base, server), server);
    });
  }, [version, course, editableLessonId, contentLanguage, studyCourse, studyLesson, studyHead]);
}
