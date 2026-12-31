import { courseErrorText, courseFailureReference, type CourseFailure } from '../../lib/courseErrors';
import { courseText } from '../../lib/i18n/courseText';

const reasons = {
  UPLOAD_MAINTENANCE: 'course.lessonVideo.uploadMaintenance',
  UPLOAD_SESSION_NOT_FOUND: 'course.lessonVideo.sessionMissing',
  UPLOAD_INCOMPLETE: 'course.lessonVideo.incomplete',
  MEDIA_TOO_LARGE: 'course.lessonVideo.limitExceeded',
  MEDIA_INVALID: 'course.lessonVideo.invalidMedia',
  VIDEO_REQUIRED: 'course.lessonVideo.invalidMedia',
  VIDEO_DURATION_UNREADABLE: 'course.lessonVideo.durationUnreadable',
  LESSON_VIDEO_STALE: 'course.lessonVideo.listChanged',
  VIDEO_SEGMENT_NOT_IN_LESSON: 'course.lessonVideo.listChanged',
  VIDEO_SEGMENT_IN_USE: 'course.lessonVideo.inUse',
  VIDEO_SEGMENT_TIME_OUT_OF_RANGE: 'course.lessonVideo.timeOutOfRange',
} as const;

const stages = {
  start: 'course.lessonVideo.preparingFailed',
  chunk: 'course.lessonVideo.transferFailed',
  complete: 'course.lessonVideo.processingFailed',
  bind: 'course.lessonVideo.saveFailed',
  load: 'course.lessonVideo.loadFailed',
} as const;

export function lessonVideoFailure(
  locale: string,
  stage: keyof typeof stages,
  target: { lesson: string; language: string },
  failure: CourseFailure,
) {
  const key = failure.code && Object.hasOwn(reasons, failure.code) ? reasons[failure.code as keyof typeof reasons] : null;
  const reason = key ? courseText(locale, key) : courseErrorText(locale, { ...failure, message: undefined });
  const ref = courseFailureReference(failure);
  return [courseText(locale, stages[stage], target), reason, ref].filter(Boolean).join(' · ');
}
