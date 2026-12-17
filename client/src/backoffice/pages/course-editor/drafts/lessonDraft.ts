import type { Lesson, LessonLocalization } from '../../../contracts/course';
import type { PointDraft, ReadingDraft, TriggerDraft } from '../../../lib/courseRequests';
import { fmtTimeInput } from '../shared-utils';
import { keepIfDirty, mergeOrderedDraftRows } from './merge';

/** 课时编辑器的全部本地草稿，与页面上的输入一一对应。 */
export type LessonDraft = {
  titleEn: string;
  titleZh: string;
  descEn: string;
  descZh: string;
  videoLps: PointDraft[];
  triggerRows: TriggerDraft[];
  readingRows: ReadingDraft[];
  textHtml: string;
};

export const SHARED_LESSON_DRAFT_KEYS = ['titleEn', 'titleZh', 'descEn', 'descZh', 'readingRows'] as const;

let draftRowSequence = 0;

export function newLessonDraftRowId(): string {
  draftRowSequence += 1;
  return `draft-row-${Date.now()}-${draftRowSequence}`;
}

export function emptyLessonDraft(): LessonDraft {
  return { titleEn: '', titleZh: '', descEn: '', descZh: '', videoLps: [], triggerRows: [], readingRows: [], textHtml: '' };
}

export function exactLoc(lesson: Lesson | undefined, language: string): LessonLocalization | undefined {
  if (!lesson || !Array.isArray(lesson.localizations)) return undefined;
  return lesson.localizations.find((item) => item.language === language);
}

/** 服务器快照 → 当前内容语言下的完整草稿。 */
export function lessonDraftOf(lesson: Lesson | undefined, language: string): LessonDraft {
  if (!lesson) return emptyLessonDraft();
  const en = exactLoc(lesson, 'en-GB');
  const zh = exactLoc(lesson, 'zh-CN');
  const currentLoc = exactLoc(lesson, language);
  return {
    titleEn: en?.title ?? '',
    titleZh: zh?.title ?? '',
    descEn: en?.description ?? '',
    descZh: zh?.description ?? '',
    videoLps: lesson.learningPoints
      .filter((point) => point.language === language && point.source === 'VIDEO')
      .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
      .map((point) => ({ id: point.id, code: point.code, title: point.title, ...(point.videoSegmentId ? { videoSegmentId: point.videoSegmentId } : {}), timeText: fmtTimeInput(point.timeSeconds) })),
    triggerRows: (lesson.triggers ?? [])
      .filter((trigger) => trigger.language === language)
      .map((trigger) => ({ exhibitId: trigger.exhibitId ?? '', ...(trigger.videoSegmentId ? { videoSegmentId: trigger.videoSegmentId } : {}), timeText: fmtTimeInput(trigger.timeSeconds), endTimeText: fmtTimeInput(trigger.endTimeSeconds ?? null) })),
    readingRows: lesson.readings.map((reading) => ({
      id: reading.id,
      type: reading.type,
      title: reading.title ?? '',
      author: reading.author ?? '',
      whyRecommended: reading.whyRecommended ?? '',
    })),
    textHtml: currentLoc?.textHtml ?? '',
  };
}

/**
 * 重载后的草稿合并：用户改过（与上次服务器快照不同）的字段保留，没改过的跟随服务器。
 * GET 详情每次都是新对象；不合并就会把未保存的输入（正文、课时标题/简介等）静默重置成服务器值。
 */
export function mergeLessonDraft(current: LessonDraft, snapshot: LessonDraft, server: LessonDraft, onConflict?: () => void): LessonDraft {
  return {
    titleEn: keepIfDirty(current.titleEn, snapshot.titleEn, server.titleEn),
    titleZh: keepIfDirty(current.titleZh, snapshot.titleZh, server.titleZh),
    descEn: keepIfDirty(current.descEn, snapshot.descEn, server.descEn),
    descZh: keepIfDirty(current.descZh, snapshot.descZh, server.descZh),
    videoLps: keepIfDirty(current.videoLps, snapshot.videoLps, server.videoLps),
    triggerRows: keepIfDirty(current.triggerRows, snapshot.triggerRows, server.triggerRows),
    readingRows: mergeOrderedDraftRows(current.readingRows, snapshot.readingRows, server.readingRows, { fields: ['type', 'title', 'author', 'whyRecommended'], onConflict }),
    textHtml: keepIfDirty(current.textHtml, snapshot.textHtml, server.textHtml),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function optionalStrings(row: Record<string, unknown>, keys: string[]): boolean {
  return keys.every((key) => row[key] === undefined || isString(row[key]));
}

/** 存储里的课时草稿：外部输入在边界解析一次；任何字段形状不符 → 整条按损坏处理。 */
export function parseLessonDraft(raw: unknown): LessonDraft | null {
  if (!isRecord(raw)) return null;
  const strings = ['titleEn', 'titleZh', 'descEn', 'descZh', 'textHtml'] as const;
  if (!strings.every((key) => isString(raw[key]))) return null;
  if (!Array.isArray(raw.videoLps) || !Array.isArray(raw.triggerRows) || !Array.isArray(raw.readingRows)) return null;
  const videoLps: PointDraft[] = [];
  for (const [index, row] of raw.videoLps.entries()) {
    if (!isRecord(row) || !isString(row.title) || !isString(row.timeText) || !optionalStrings(row, ['id', 'code', 'clientId', 'videoSegmentId'])) return null;
    videoLps.push({
      id: row.id as string | undefined,
      code: row.code as string | undefined,
      clientId: (row.clientId as string | undefined) ?? (row.id ? undefined : `legacy-point-${index}`),
      ...(typeof row.videoSegmentId === 'string' ? { videoSegmentId: row.videoSegmentId } : {}),
      title: row.title,
      timeText: row.timeText,
    });
  }
  const triggerRows: TriggerDraft[] = [];
  for (const row of raw.triggerRows) {
    if (!isRecord(row) || !isString(row.exhibitId) || !isString(row.timeText)) return null;
    triggerRows.push({ exhibitId: row.exhibitId, timeText: row.timeText, ...(typeof row.endTimeText === 'string' ? { endTimeText: row.endTimeText } : {}), ...(typeof row.videoSegmentId === 'string' ? { videoSegmentId: row.videoSegmentId } : {}) });
  }
  const readingRows: ReadingDraft[] = [];
  for (const [index, row] of raw.readingRows.entries()) {
    if (
      !isRecord(row) ||
      !isString(row.type) ||
      !isString(row.title) ||
      !isString(row.author) ||
      !isString(row.whyRecommended) ||
      !optionalStrings(row, ['id', 'clientId'])
    ) {
      return null;
    }
    readingRows.push({
      id: row.id as string | undefined,
      clientId: (row.clientId as string | undefined) ?? (row.id ? undefined : `legacy-reading-${index}`),
      type: row.type,
      title: row.title,
      author: row.author,
      whyRecommended: row.whyRecommended,
    });
  }
  return {
    titleEn: raw.titleEn as string,
    titleZh: raw.titleZh as string,
    descEn: raw.descEn as string,
    descZh: raw.descZh as string,
    videoLps,
    triggerRows,
    readingRows,
    textHtml: raw.textHtml as string,
  };
}

/** 推荐阅读只有一份列表：保存时服务器会删掉请求里没有的行，列出全部行才不误删。 */
export function readingsOf(lesson: Lesson): Lesson['readings'] {
  return lesson.readings;
}
