/**
 * Sandbox 课程/课时编号的前端辅助（纯函数）：
 * 分类前缀 Course ID、Lesson Number 解析/排序、手动输入校验。
 * 服务端仍是唯一判断方；能力关闭（非 Sandbox）时页面保持旧行为，不调用这些新规则。
 */

import { categoryLabel } from './categoryLabel';

export type NumberedCategoryPrefix = 'S' | 'E' | 'W';

const CATEGORY_PREFIXES: ReadonlyArray<{ name: string; prefix: NumberedCategoryPrefix }> = [
  { name: 'Science', prefix: 'S' },
  { name: 'Chinese Humanities', prefix: 'E' },
  { name: 'European Humanities', prefix: 'W' },
];

/** 分类名 → Course ID 前缀；Society / 其它 / 未分类 → null。 */
export function courseCodePrefixForCategory(
  name: string | null | undefined,
): NumberedCategoryPrefix | null {
  if (typeof name !== 'string') return null;
  const trimmed = name.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  for (const entry of CATEGORY_PREFIXES) {
    if (lower === entry.name.toLowerCase()) return entry.prefix;
    // 中文界面传入的分类显示名复用共享的分类译文表。
    if (trimmed === categoryLabel('zh-CN', entry.name)) return entry.prefix;
  }
  return null;
}

/** 有前缀的分类要求 <PREFIX> 加三位数字；无前缀分类不在这里限制（沿用旧的通用规则）。 */
export function courseCodeMatchesCategory(
  code: string,
  categoryName: string | null | undefined,
): boolean {
  const prefix = courseCodePrefixForCategory(categoryName);
  if (!prefix) return true;
  return new RegExp(`^${prefix}\\d{3}$`).test(code.trim().toUpperCase());
}

export type NumberedLesson = {
  lessonNumber?: number;
  code?: string;
  sortOrder?: number;
};

/** 有效 Lesson Number：优先服务端派生字段，其次 Lesson ID 尾部数字，最后 sortOrder。 */
export function lessonNumberOf(lesson: NumberedLesson | null | undefined): number {
  if (!lesson) return 0;
  const explicit = lesson.lessonNumber;
  if (typeof explicit === 'number' && Number.isSafeInteger(explicit) && explicit >= 1) {
    return explicit;
  }
  const match = typeof lesson.code === 'string' ? /(\d{1,9})$/.exec(lesson.code.trim()) : null;
  if (match) return Number(match[1]);
  return typeof lesson.sortOrder === 'number' ? lesson.sortOrder : 0;
}

/** 按 Lesson Number 升序排列（稳定，不改输入数组）。 */
export function sortLessonsByNumber<T extends NumberedLesson>(lessons: readonly T[]): T[] {
  return lessons
    .map((lesson, index) => ({ lesson, index, number: lessonNumberOf(lesson) }))
    .sort((a, b) => a.number - b.number || a.index - b.index)
    .map((entry) => entry.lesson);
}

/** 解析手动输入的 Lesson Number（1..9999 的整数）；无效返回 null。 */
export function parseLessonNumberInput(raw: unknown): number | null {
  let value: unknown = raw;
  if (typeof value === 'string') value = value.trim();
  if (typeof value === 'string') {
    if (!/^\d+$/.test(value)) return null;
    value = Number(value);
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 9999) {
    return null;
  }
  return value;
}
