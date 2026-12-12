import type { CourseDetail, Lesson } from '../../../contracts/course';
import { lessonDraftOf, SHARED_LESSON_DRAFT_KEYS, type LessonDraft } from './lessonDraft';
import { sameValue } from './merge';
import { acceptedDraft, type StudyResult, type StudySave } from './studySave';

// A PUT covers only the edited fields. Keep the confirmed values separately
// from the last full GET, including across content tab and lesson changes.
type SavedLesson = {
  shared: Partial<LessonDraft>;
  languages: Map<string, Partial<LessonDraft>>;
  readingVersion?: string;
};
export type StudyHead = { courseId: string; revision: number; lessons: Map<string, SavedLesson> };

export function recordStudyReceipt(
  head: StudyHead | null,
  command: StudySave,
  result: StudyResult,
): StudyHead | null {
  const { courseId, lessonId, revision, body } = command;
  if (head?.courseId === courseId && head.revision > revision) return head;
  const lessons = new Map(head?.courseId === courseId && head.revision === revision ? head.lessons : []);
  const previous = lessons.get(lessonId);
  const shared = { ...previous?.shared };
  const languages = new Map(previous?.languages);
  const accepted = acceptedDraft(result);
  for (const key of SHARED_LESSON_DRAFT_KEYS) {
    if (!Object.hasOwn(accepted, key)) continue;
    Object.assign(shared, { [key]: accepted[key] });
    delete accepted[key];
  }
  languages.set(body.language, { ...languages.get(body.language), ...accepted });
  lessons.set(lessonId, {
    shared,
    languages,
    readingVersion: result.readingVersion ?? previous?.readingVersion,
  });
  return { courseId, revision: result.revision, lessons };
}

export function readStudy(
  course: CourseDetail,
  lesson: Lesson | undefined,
  language: string,
  head: StudyHead | null,
) {
  const pending = head?.courseId === course.id && head.revision > (course.revision ?? 0) ? head : null;
  const saved = lesson && pending?.lessons.get(lesson.id);
  return {
    draft: { ...lessonDraftOf(lesson, language), ...saved?.shared, ...saved?.languages.get(language) },
    revision: pending?.revision ?? course.revision ?? 0,
    readingVersion: saved?.readingVersion ?? lesson?.readingListVersion,
  };
}

export function needsRowIds(command: StudySave) {
  const { readings, points } = command.body.patch;
  return Boolean(readings?.some((row) => !row.id) || points?.some((row) => !row.id));
}

// An exact echo lets the user start the next revision before the PUT returns.
// A generated ID, stamped heading, edit or different target needs the receipt
// first, so the subsequent merge compares against the accepted server values.
export function mayAdvanceStudy(
  command: StudySave,
  local: LessonDraft,
  detail: CourseDetail,
  lesson: Lesson | undefined,
  language: string,
) {
  return (
    detail.id === command.courseId &&
    lesson?.id === command.lessonId &&
    language === command.body.language &&
    detail.revision === command.revision + 1 &&
    !needsRowIds(command) &&
    sameValue(local, command.sent) &&
    sameValue(lessonDraftOf(lesson, language), command.sent)
  );
}

export type RevisionRecheck = { requestId: string; courseId: string; attempted: number; reported: number };
export type EditorView = { course: CourseDetail | null; studyHead: StudyHead | null };

// Only a GET initiated by the rejected command may undo a legacy provisional
// revision. Neither a regular reload nor a 412 alone can lower the baseline.
export function acceptCourseDetail(
  view: EditorView,
  detail: CourseDetail,
  recheck?: RevisionRecheck,
): EditorView {
  const { course, studyHead } = view;
  const floor = studyHead?.courseId === detail.id ? studyHead.revision : 0;
  if (course?.id === detail.id) {
    const revision = course.revision ?? 0;
    const incoming = detail.revision ?? 0;
    const confirmedRelease =
      recheck?.courseId === detail.id &&
      recheck.attempted === revision &&
      recheck.reported === detail.revision;
    if (incoming < floor || (incoming < revision && !confirmedRelease)) return view;
  }
  return { ...view, course: detail };
}
