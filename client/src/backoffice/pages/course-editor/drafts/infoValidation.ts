import type { CourseIssue } from '../../../contracts/course';
import type { ApiFailure } from '../../../lib/api';
import { issueFieldLabel } from '../../../lib/courseIssues';
import { courseText } from '../../../lib/i18n/courseText';
import type { InfoDraft } from './infoDraft';
import { sameValue } from './merge';

const OVERVIEW_LIMIT = 1000;

/** Count Unicode code points exactly as the write and publication checks do. */
export function overviewStatus(locale: string, value: string, saved: string) {
  const actual = Array.from(value).length;
  const hint = `${actual} / ${OVERVIEW_LIMIT}`;
  const excess = actual - OVERVIEW_LIMIT;
  if (excess <= 0) return { hint, error: null, blocksSave: false };
  const message = courseText(locale, excess === 1 ? 'course.info.overviewOneOver' : 'course.info.overviewOver', {
    limit: OVERVIEW_LIMIT, excess,
  });
  const blocksSave = value !== saved;
  const error = blocksSave ? message : `${message} ${courseText(locale, 'course.info.overviewLegacy')}`;
  return { hint, error, blocksSave };
}

/**
 * Field messages describe the visible draft, including restored local edits.
 * Keep the saved step verdict and all other server checks intact.
 */
export function infoDraftIssues(server: readonly CourseIssue[] | undefined, saved: InfoDraft, draft: InfoDraft) {
  let issues = (server ?? []).filter(issue => issue.step === 'COURSE_INFORMATION');
  const add = (code: string, field: string, language?: string) =>
    issues.push({ step: 'COURSE_INFORMATION', field, code, language, message: '' });
  function required(field: string, value: string, original: string, language?: string) {
    if (value === original && !value.trim()) return;
    issues = issues.filter(issue => issue.field !== field || issue.language !== language ||
      (issue.code !== 'REQUIRED' && !(field === 'overview' && issue.code === 'COURSE_OVERVIEW_TOO_LONG')));
    if (!value.trim()) add('REQUIRED', field, language);
  }
  required('category', draft.categoryId, saved.categoryId);
  for (const [language, suffix] of [['en-GB', 'En'], ['zh-CN', 'Zh']] as const) {
    required('title', draft[`title${suffix}`], saved[`title${suffix}`], language);
    required('shortDescription', draft[`desc${suffix}`], saved[`desc${suffix}`], language);
    required('overview', draft[`overview${suffix}`], saved[`overview${suffix}`], language);
  }
  for (const field of ['learn', 'provides'] as const) {
    const rows = draft[`${field}Rows`];
    if (sameValue(rows, saved[`${field}Rows`])) continue;
    // Edits and reordering invalidate positional errors in this list only.
    issues = issues.filter(issue => !(
      (issue.field === field && ['MIN_ITEMS', 'MAX_ITEMS'].includes(issue.code)) ||
      (issue.field.startsWith(`${field}[`) && issue.code === 'REQUIRED')
    ));
    for (const [language, side] of [['en-GB', 'en'], ['zh-CN', 'zh']] as const) {
      if (rows.length < 4) add('MIN_ITEMS', field, language);
      if (field === 'provides' && rows.length > 6) add('MAX_ITEMS', field, language);
      rows.forEach((row, index) => {
        if (!row[side].trim()) add('REQUIRED', `${field}[${index}]`, language);
      });
    }
  }
  return issues;
}

/** Translate only field paths that the information endpoint actually accepts. */
export function infoSaveAction(locale: string, code: string, result: ApiFailure) {
  const parts = [courseText(locale, 'course.info.saveFailed'), code];
  const path = result.details?.field;
  if (typeof path === 'string' && result.code !== 'COURSE_OVERVIEW_TOO_LONG') {
    const match = /^localizations\.(en-GB|zh-CN)\.(title|licensor|professorName|shortDescription|overview|(?:whatYouLearn|provides)(?:\[\d+\])?)$/.exec(path);
    if (match) {
      parts.push(courseText(locale, match[1] === 'en-GB' ? 'course.info.english' : 'course.info.chinese'));
      const field = match[2].replace(/^whatYouLearn/, 'learn');
      parts.push(field === 'licensor' ? courseText(locale, 'course.info.licensor')
        : field === 'professorName' ? courseText(locale, 'course.info.professor')
        : issueFieldLabel(locale, { step: 'COURSE_INFORMATION', field }));
    } else if (path === 'categoryId') {
      parts.push(courseText(locale, 'course.issueLabels.category'));
    }
  }
  return parts.join(' · ');
}
