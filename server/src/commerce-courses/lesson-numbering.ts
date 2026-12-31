import { BadRequestException } from '@nestjs/common';

import { appEnvName } from '../backoffice/lib/env';
import { lessonNumber } from './code-allocator';

export { formatCourseCodeForPrefix } from './code-allocator';

export type NumberedCategoryPrefix = 'S' | 'E' | 'W';

/**
 * Sandbox 允许课程专家按自己的顺序编号；其它环境新建时自动分配 Lesson ID，之后可单独编辑编号。
 * 单测通过 APP_ENV 控制，见 backoffice/lib/env.ts。
 * 拖拽重排后两种环境都把 Lesson ID 跟着新顺序重排：非 Sandbox 用当前启用课时的
 * Lesson ID 槽位，Sandbox 用当前启用课时的 Lesson Number 槽位。
 */
export function customLessonNumberingEnabled(): boolean {
  return appEnvName() === 'SANDBOX';
}

/** 有效 Lesson Number：优先取 Lesson ID（code）尾部的数字，旧数据没有数字时回退到 sortOrder。 */
export function effectiveLessonNumber(lesson: {
  code: string;
  sortOrder: number;
}): number {
  const retired = /^~retired-.*-L(\d+)$/.exec(lesson.code);
  if (retired) return Number(retired[1]);
  // Temporary placeholders embed a UUID, whose trailing digits are not a Lesson Number.
  if (lesson.code.startsWith('~tmp-')) return lesson.sortOrder;
  return lessonNumber(lesson.code, lesson.sortOrder);
}

/** Sandbox 的 Lesson ID：<Course ID>-L<NN>，不足两位补零。 */
export function formatLessonId(courseCode: string, n: number): string {
  return `${courseCode}-L${String(n).padStart(2, '0')}`;
}

function lessonNumberSuffix(n: number): string {
  return String(Math.max(0, Math.trunc(n))).padStart(2, '0');
}

/** 事务内临时占位码：不以数字结尾，避免被 Lesson Number 解析误读。 */
export function temporaryLessonCode(id: string, used: ReadonlySet<string>): string {
  for (let attempt = 0; ; attempt += 1) {
    const code = attempt === 0 ? `~tmp-${id}-x` : `~tmp-${id}-${attempt}x`;
    if (!used.has(code)) return code;
  }
}

/** 退役码：保留被挪开/冲突课时原本的 Lesson Number，但不占用标准 Lesson ID。 */
export function retiredLessonCode(id: string, n: number, used: ReadonlySet<string>): string {
  for (let attempt = 1; ; attempt += 1) {
    const suffix = attempt > 1 ? `-${attempt}` : '';
    const code = `~retired-${id}${suffix}-L${lessonNumberSuffix(n)}`;
    if (!used.has(code)) return code;
  }
}

/** 解析并校验手动填写的 Lesson Number（1..9999 的整数，接受纯数字字符串）。 */
export function parseLessonNumber(input: unknown): number {
  let value: unknown = input;
  if (typeof value === 'string') value = value.trim();
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > 9999
  ) {
    throw new BadRequestException({
      code: 'LESSON_NUMBER_INVALID',
      message: 'Lesson Number must be a whole number between 1 and 9999.',
      details: { field: 'lessonNumber' },
    });
  }
  return value;
}

const CATEGORY_PREFIXES: Record<
  string,
  { prefix: NumberedCategoryPrefix; label: string }
> = {
  science: { prefix: 'S', label: 'Science' },
  'chinese humanities': { prefix: 'E', label: 'Chinese Humanities' },
  'european humanities': { prefix: 'W', label: 'European Humanities' },
};

function categoryPrefixEntry(name: string | null | undefined) {
  if (typeof name !== 'string') return null;
  return CATEGORY_PREFIXES[name.trim().toLowerCase()] ?? null;
}

/** 分类名称（trim、忽略大小写）→ Course ID 前缀；Society / 其它 / 未分类 → null。 */
export function courseCodePrefixForCategory(
  name: string | null | undefined,
): NumberedCategoryPrefix | null {
  return categoryPrefixEntry(name)?.prefix ?? null;
}

/** 有前缀的分类要求 <PREFIX> + 三位数字；无前缀分类返回 null（沿用通用规则）。 */
export function courseCodeFormatMessage(
  categoryName: string | null | undefined,
): string | null {
  const entry = categoryPrefixEntry(categoryName);
  if (!entry) return null;
  return `Course ID must be ${entry.prefix} followed by 3 digits for ${entry.label}.`;
}

export function courseCodeMatchesCategory(
  code: string,
  categoryName: string | null | undefined,
): boolean {
  const entry = categoryPrefixEntry(categoryName);
  if (!entry) return true;
  return new RegExp(`^${entry.prefix}\\d{3}$`).test(code.trim().toUpperCase());
}

export function courseCodeDetailsForCategory(
  categoryName: string | null | undefined,
): { prefix: NumberedCategoryPrefix; category: string } | null {
  const entry = categoryPrefixEntry(categoryName);
  return entry ? { prefix: entry.prefix, category: entry.label } : null;
}
