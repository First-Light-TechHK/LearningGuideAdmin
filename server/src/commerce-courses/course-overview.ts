/** Per localization, in Unicode code points. Empty drafts are valid writes. */
const OVERVIEW_LIMIT = 1000;

export function overviewProblem(value: unknown, language: string) {
  if (value == null) return null;
  const field = `localizations.${language}.overview`;
  if (typeof value !== 'string') {
    return {
      code: 'COURSE_OVERVIEW_INVALID',
      message: `${language} course overview must be text.`,
      details: { field, language },
    };
  }
  if (value.length <= OVERVIEW_LIMIT) return null;
  // A surrogate pair accounts for one extra UTF-16 code unit. Iterate
  // without allocating a second copy of a potentially large imported field.
  let actual = value.length;
  for (const point of value) if (point.length === 2) actual--;
  if (actual <= OVERVIEW_LIMIT) return null;
  const excess = actual - OVERVIEW_LIMIT;
  return {
    code: 'COURSE_OVERVIEW_TOO_LONG',
    message: `${language} course overview has ${actual} characters. Maximum ${OVERVIEW_LIMIT}. Remove ${excess}.`,
    details: { field, language, limit: OVERVIEW_LIMIT, actual, excess },
  };
}
