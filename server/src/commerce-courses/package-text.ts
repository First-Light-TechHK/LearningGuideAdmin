import type {
  PackageLesson,
  PackageValidationIssue,
} from './contracts/manifest';
import { importedHeadingCodes, parseTextStructure, sameTextHeading } from './text-structure';
export { sameTextHeading } from './text-structure';

/**
 * Check exactly the localizations that both import writers persist, even if
 * their language or study mode is currently hidden. Never rewrite the input.
 */
export function packageTextIssues(
  lesson: PackageLesson,
): PackageValidationIssue[] {
  const issues: PackageValidationIssue[] = [];
  for (const [language, loc] of Object.entries(lesson.localized ?? {})) {
    const text = loc?.text;
    if (text == null) continue;
    const path = `lessons.${lesson.code}.localized.${language}.text`;
    const error = (code: string, message: string, field = '') => {
      issues.push({
        level: 'error',
        code,
        message: `${lesson.code} (${language}): ${message}`,
        path: path + field,
      });
    };
    const points = text.learningPoints ?? [];
    if (typeof text.html !== 'string' || !Array.isArray(points)) {
      error(
        'TEXT_LP_HEADING_MISMATCH',
        'Expected HTML and a list of text learning points.',
      );
      continue;
    }
    const headings = parseTextStructure(text.html);
    const legacy = headings.length === 0 && points.length <= 1;
    if (legacy) {
      if (!text.html.trim() && !points.length) continue;
      // Older packages may carry a single placeholder for the whole article.
      issues.push({
        level: 'warning',
        code: 'LESSON_TEXT_NO_LP',
        path,
        message: `${lesson.code} (${language}): no H1 boundaries, keeping the article as one section.`,
      });
    } else if (headings.length !== points.length) {
      error(
        'TEXT_LP_HEADING_MISMATCH',
        `Found ${headings.length} H1 headings and ${points.length} text learning points.`,
        '.learningPoints',
      );
    }
    // Older exports include the old text-run spacing. Validate one
    // interpretation throughout; never combine partial matches by row.
    const legacyTitles = headings.length > 0 && headings.every((h, i) =>
      typeof points[i]?.heading === 'string' &&
      sameTextHeading(h.legacyTitle ?? h.title, points[i].heading),
    );
    const codes = legacyTitles ? [] : importedHeadingCodes(headings, points);
    const seen = new Set<string>();
    for (const [index, point] of points.entries()) {
      const field = `.learningPoints[${index}]`;
      const code =
        typeof point?.code === 'string' ? point.code.trim().toLowerCase() : '';
      if (!code) {
        error(
          'LEARNING_POINT_CODE_INVALID',
          'Missing text learning point code.',
          field + '.code',
        );
      } else if (seen.has(code)) {
        error(
          'LEARNING_POINT_DUPLICATE',
          `Duplicate text learning point code ${point.code}.`,
          field + '.code',
        );
      }
      seen.add(code);
      const heading = headings[index];
      if (
        typeof point?.heading !== 'string' ||
        (heading &&
          ((!legacyTitles &&
            (!sameTextHeading(heading.title, point.heading) ||
              (heading.legacyTitle !== undefined && codes[index] !== point.code))) ||
            (heading.code !== null && heading.code !== point.code)))
      ) {
        error(
          'TEXT_LP_HEADING_MISMATCH',
          `Text learning point ${index + 1} does not match its H1 title or code.`,
          field,
        );
      }
    }
  }
  return issues;
}
