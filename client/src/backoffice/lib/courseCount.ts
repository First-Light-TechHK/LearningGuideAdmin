import { DEFAULT_LOCALE, isLocale } from './i18n/config';
import { t } from './i18n/messages';

type CourseQuantity = 'lessons' | 'questions' | 'savedQuestions' | 'importedQuestions' | 'items' | 'exhibits' | 'rows' | 'readings' | 'textPoints' | 'videoPoints';

export function courseCount(rawLocale: string, quantity: CourseQuantity, count: number | null): string {
  const locale = isLocale(rawLocale) ? rawLocale : DEFAULT_LOCALE;
  const form = count !== null && new Intl.PluralRules(locale).select(count) === 'one' ? 'one' : 'other';
  return t(locale, `course.ui.quantities.${quantity}.${form}`, { count: count ?? '-' });
}
