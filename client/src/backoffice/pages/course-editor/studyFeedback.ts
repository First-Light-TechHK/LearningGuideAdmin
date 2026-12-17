import type { CourseDetail } from '../../contracts/course';
import { courseText } from '../../lib/i18n/courseText';
import { languageLabel } from './shared-utils';

export function savedStudyText(locale: string, targetLanguage: string, lessonId: string,
  reloaded: CourseDetail | null | void, savedAt: Date) {
  const time = savedAt.toLocaleTimeString(locale.startsWith('zh') ? 'zh-CN' : 'en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
  const langName = languageLabel(locale, targetLanguage);
  const reloadedIssues = reloaded
    ? (reloaded.completeness.issues ?? []).filter((issue) => issue.step === 'COURSE_CONTENT' && issue.lessonId === lessonId)
    : [];
  if (!reloaded) return courseText(locale, 'course.content.savedWithoutCompleteness', { time, language: langName });
  if (reloadedIssues.length === 0) return courseText(locale, 'course.content.savedAt', { time, language: langName });
  const whereParts: string[] = [];
  if (reloadedIssues.some((issue) => issue.language === targetLanguage)) whereParts.push(langName);
  for (const other of reloadedIssues.map((issue) => issue.language).filter((language): language is string => Boolean(language && language !== targetLanguage))) {
    const label = languageLabel(locale, other);
    if (!whereParts.includes(label)) whereParts.push(label);
  }
  if (reloadedIssues.some((issue) => !issue.language)) whereParts.push(courseText(locale, 'course.content.shared'));
  const whereText = whereParts.join(locale.startsWith('zh') ? '、' : ', ');
  return courseText(locale, 'course.content.savedWithIssues', {
    time, language: langName, count: String(reloadedIssues.length), location: whereText,
  });
}
