import { validMarkingCriteria } from './application-questions';

// Keep the application workbook aliases scoped here. The shared sheet reader
// strips non-ASCII characters and cannot distinguish the Chinese column names.
const aliases = new Map([
  ['课程编号', 'courseid'],
  ['课时编号', 'lessonid'],
  ['类型', 'type'],
  ['题目', 'question'],
  ['参考答案', 'referenceanswer'],
  ['题目编号', 'questionid'],
  ['题目顺序', 'questionorder'],
  ['内容语言', 'contentlanguage'],
  ['评分标准', 'markingcriteria'],
  ['评分标准选填', 'markingcriteria'],
  ['评估准则', 'assessmentcriteria'],
  ['评估规则', 'assessmentcriteria'],
  ['本题评分标准', 'questioncriteria'],
  ['使用默认标准', 'usedefault'],
  ['使用本测试默认标准', 'usedefault'],
]);
const knownColumns = new Set(aliases.values());

/** Preserve literal maths, indentation and line breaks. Blank cells clear a field. */
export function applicationText(value: unknown): string {
  if (typeof value === 'string') return value.trim() ? value : '';
  return typeof value === 'number' || typeof value === 'boolean'
    ? String(value)
    : '';
}

export function applicationColumn(label: string): string {
  const key = label.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const suffix = /(english|中文|英文|en|zh)$/.exec(key)?.[0] ?? '';
  const base = key.slice(0, key.length - suffix.length);
  const name = aliases.get(base) ?? base;
  if (
    !suffix ||
    !/^(markingcriteria|assessmentcriteria|questioncriteria|usedefault)$/.test(
      name,
    )
  )
    return aliases.get(key) ?? key;
  return name + (suffix === 'zh' || suffix === '中文' ? 'zh' : 'en');
}

export function applicationHeaderError(columns: string[], bilingual = false) {
  const seen = new Set<string>();
  let modern = false;
  let legacy = false;
  for (const name of columns) {
    const field =
      /^(markingcriteria|assessmentcriteria|questioncriteria|usedefault)(en|zh)?$/.exec(
        name,
      );
    if (!field && !knownColumns.has(name)) continue;
    if (seen.has(name)) return 'Duplicate application column: ' + name;
    seen.add(name);
    if (!field) continue;
    if (field[2] && !bilingual)
      return 'Language-specific criteria require the bilingual template.';
    if (field[1] === 'markingcriteria') modern = true;
    else legacy = true;
  }
  if (modern && legacy)
    return 'Do not combine Marking criteria with legacy assessment columns.';
  if (
    seen.has('markingcriteria') &&
    (seen.has('markingcriteriaen') || seen.has('markingcriteriazh'))
  )
    return 'Duplicate Marking criteria. Use either one column or language-specific columns.';
}

export function parseApplicationCriteria(
  shared: string,
  previousShared: string | undefined,
  override: string,
  mode: string,
) {
  if (shared && previousShared && shared !== previousShared)
    return { error: 'Conflicting Assessment criteria in the same test.' };
  const inherit = mode === 'yes' || mode === '是';
  if (
    (mode && !inherit && mode !== 'no' && mode !== '否') ||
    (inherit && override) ||
    (mode && !inherit && !override)
  )
    return { error: 'Invalid Question criteria or Use default selection.' };
  if (
    !validMarkingCriteria(override || undefined) ||
    !validMarkingCriteria(shared || undefined)
  )
    return {
      error:
        'Invalid marking criteria. Supply up to 100 non-empty criteria with text.',
    };
  return { shared: shared || previousShared, inherit };
}
