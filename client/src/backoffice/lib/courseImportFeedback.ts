import type { Locale } from './i18n/config';
import { t } from './i18n/messages';
import { serverText } from './i18n/serverText';

export function questionImportSummary(locale: Locale, count: number): string {
  const form = new Intl.PluralRules(locale).select(count);
  return t(locale, form === 'one' ? 'course.ui.questionsImportedOne' : 'course.ui.questionsImportedOther', { count });
}

export function questionImportError(locale: Locale, { row, message }: { row: number; message: string }): string {
  // Import results keep the legacy row message format. The same diagnostic is
  // also returned by the reading importer.
  const missingLesson = message.match(/^Lesson ID (.+) doesn't exist$/s);
  if (row && missingLesson && missingLesson[1] !== '(empty)') {
    return t(locale, 'course.ui.readingRowLesson', { row, code: missingLesson[1] });
  }
  const duplicateApplication = message.match(/^(.+) already has an Application Test$/);
  const text = missingLesson?.[1] === '(empty)'
    ? t(locale, 'course.ui.questionRowLessonRequired')
    : duplicateApplication
      ? t(locale, 'course.ui.questionRowApplicationExists', { code: duplicateApplication[1] })
      : serverText(message, locale);
  return row ? t(locale, 'course.ui.readingRowOther', { row, message: text }) : text;
}
