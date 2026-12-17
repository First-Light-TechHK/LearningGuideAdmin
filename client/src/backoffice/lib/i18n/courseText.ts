import { DEFAULT_LOCALE, LOCALES, type Locale } from './config';
import { t, type Messages } from './messages';

type MessagePath<T> = {
  [K in keyof T & string]: T[K] extends string
    ? K
    : T[K] extends readonly unknown[]
      ? never
      : T[K] extends object
        ? `${K}.${MessagePath<T[K]>}`
        : never;
}[keyof T & string];

type CourseTextKey = MessagePath<Pick<Messages, 'common' | 'course' | 'operations'>>;

/** Retain the locale selection of the course screens that accept a route string. */
export function courseUiLocale(locale: string): Locale {
  return LOCALES.find(candidate => candidate === locale)
    ?? (locale.startsWith('zh') ? 'zh-CN' : DEFAULT_LOCALE);
}

export function courseText(locale: string, key: CourseTextKey, vars?: Record<string, string | number>): string {
  return t(courseUiLocale(locale), key, vars);
}
