import { createHash, randomUUID } from 'node:crypto';
import JSZip from 'jszip';
import {
  validApplicationQuestionId,
  perQuestionRows,
  type ApplicationQuestionRow,
} from './application-questions';
import {
  applicationColumn,
  applicationHeaderError,
  applicationText,
  parseApplicationCriteria,
} from './application-sheet';
import * as XLSX from 'xlsx';
import { PACKAGE_FORMAT, PACKAGE_FORMAT_VERSION } from './contracts/manifest';
import { convertDocxToHtml, type DocxHtmlResult } from './docx-to-html';
import { sameTextHeading, sectionPrefix, stampLearningPoints, headingText } from './text-structure';
import { exhibitCodeKey, lessonNumber } from './code-allocator';
import { duplicateTargetColumn, lessonResolver } from './lesson-import-target';
import { normalizeHeader } from './sheet-table';
import { packageMediaPath } from './snapshot';
import { mp4DurationSeconds } from './media-duration';
import type {
  ExhibitType,
  LearningMode,
  PackageCourse,
  PackageExhibit,
  PackageKnowledgeQuestion,
  PackageLesson,
  PackageManifest,
  PackageReading,
  PackageTextLearningPoint,
  PackageVideoLearningPoint,
} from './contracts/manifest';

const LANG = 'en-GB';

/**
 * 原始素材里的学习点标题常常只是加粗的编号段落（`1.1 …`），这里把它们当作 H1；
 * 编辑器里的 .docx 导入不这样做（只认 Word 的「标题 1」样式）。
 */
const RAW_DOCX_OPTIONS = { promoteBoldNumbered: true } as const;

function sha(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function sheetRows(wb: XLSX.WorkBook, name: string): unknown[][] {
  const key = Object.keys(wb.Sheets).find(
    (k) => k.toLowerCase() === name.toLowerCase(),
  );
  if (!key) return [];
  return XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[key], {
    header: 1,
    defval: null,
  });
}

function hasSheet(wb: XLSX.WorkBook, name: string): boolean {
  return Object.keys(wb.Sheets).some(
    (k) => k.toLowerCase() === name.toLowerCase(),
  );
}

function cell(v: unknown): string {
  return typeof v === 'string' ||
    typeof v === 'number' ||
    typeof v === 'boolean'
    ? String(v).trim()
    : '';
}

/** 把 "mm:ss" / "hh:mm:ss" / Excel 时间小数（以天为单位）都换算成秒。 */
export function toSeconds(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number')
    return Number.isFinite(value) ? Math.round(value * 86400) : null;
  const text = cell(value);
  if (!text) return null;
  const parts = text.split(':').map((p) => Number(p));
  if (parts.length > 0 && parts.every((n) => Number.isFinite(n))) {
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 1) return Math.round(parts[0]);
  }
  return null;
}

/**
 * 模板里的时间列（LP 开始时间、展品触发时间）都是 mm:ss。Excel 会把手输的
 * `09:47` 自动识别成时间 09:47:00（9 小时 47 分），toSeconds 读出来是 35220 秒，
 * 远超视频时长。所以 Excel 时间值、以及秒位为 0 的 “hh:mm:ss” 文本都按模板
 * 平移一位读成 mm:ss（09:47:00 → 9 分 47 秒）；秒位不为 0 的 hh:mm:ss 文本
 * 和 mm:ss 文本按字面读。
 */
export function templateSeconds(value: unknown): number | null {
  const seconds = toSeconds(value);
  if (seconds === null) return null;
  const shifted =
    typeof value === 'number' ||
    (typeof value === 'string' && value.trim().split(':').length === 3);
  if (shifted && seconds % 60 === 0) return seconds / 60;
  return seconds;
}

export function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}

/** PRD 第 20 章第 11 条：LP / 展品触发点不能超出视频时长。 */
function warnTimesBeyondVideo(
  lessonNo: number,
  language: string,
  video: {
    durationSeconds?: number;
    learningPoints: { timeSeconds: number; title: string }[];
    exhibitTriggers?: { timeSeconds: number; endTimeSeconds?: number | null; exhibitRef: string }[];
  } | null,
  warnings: string[],
): void {
  const duration = video?.durationSeconds;
  if (!video || !duration) return;
  for (const lp of video.learningPoints)
    if (lp.timeSeconds > duration)
      warnings.push(
        `Lesson ${lessonNo} 视频学习点「${lp.title}」时间 ${formatClock(lp.timeSeconds)} 超出视频时长 ${formatClock(duration)}（${language}）`,
      );
  for (const trigger of video.exhibitTriggers ?? [])
    if (trigger.timeSeconds > duration || (trigger.endTimeSeconds != null && trigger.endTimeSeconds > duration))
      warnings.push(
        `Lesson ${lessonNo} 展品 ${trigger.exhibitRef} 触发时间 ${formatClock(trigger.timeSeconds)} 超出视频时长 ${formatClock(duration)}（${language}）`,
      );
}

export function numberedLines(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((s) => s.replace(/^\s*\d+\.\s*/, '').trim())
    .filter(Boolean);
}

interface RawLesson {
  no: number;
  title: string;
  description: string;
  textLps: string[];
  videoLps: { title: string; timeSeconds: number }[];
  exhibits: { title: string; description: string; timeSeconds: number }[];
}

function parseLessons(rows: unknown[][]): RawLesson[] {
  const out: RawLesson[] = [];
  let current: RawLesson | null = null;
  let inVideo = false;
  for (const row of rows) {
    if (!row) continue;
    const first = cell(row[0]);
    const head = /^Lesson\s+(\d+)/i.exec(first);
    if (head) {
      current = {
        no: Number(head[1]),
        title: '',
        description: '',
        textLps: [],
        videoLps: [],
        exhibits: [],
      };
      out.push(current);
      inVideo = false;
      continue;
    }
    if (!current) continue;
    if (row.some((v) => cell(v) === '视频开始节点')) {
      inVideo = true;
      continue;
    }
    if (first === '标题' && cell(row[1])) current.title = cell(row[1]);
    else if (first === '简述' && cell(row[1]))
      current.description = cell(row[1]);
    else if (first.startsWith('文本') && cell(row[1]))
      current.textLps.push(cell(row[1]));
    else if (first === '' && cell(row[1]) && row[2] === null && !inVideo)
      current.textLps.push(cell(row[1]));
    else if (inVideo) {
      const lp = cell(row[1]);
      const lpSeconds =
        typeof row[2] === 'number' ? templateSeconds(row[2]) : null;
      if (lp && lpSeconds !== null)
        current.videoLps.push({
          title: lp,
          timeSeconds: lpSeconds,
        });
      const ex = cell(row[4]);
      if (ex)
        current.exhibits.push({
          title: ex,
          description: cell(row[5]),
          timeSeconds:
            typeof row[3] === 'number' ? Math.round(row[3] * 86400) : 0,
        });
    }
  }
  return out;
}

function parseCourseInfo(rows: unknown[][]): Map<string, string> {
  const info = new Map<string, string>();
  for (const row of rows) {
    const k = cell(row?.[0]);
    if (k) info.set(k, cell(row?.[1]));
  }
  return info;
}

/** 在 Checklist/Course info 等 key→value 表里按标签取值（忽略大小写与首尾空白）。 */
function readChecklistValue(
  info: Map<string, string>,
  label: string,
): string | undefined {
  const target = label.trim().toLowerCase();
  for (const [key, value] of info.entries()) {
    if (key.trim().toLowerCase() === target && value && value.trim())
      return value.trim();
  }
  return undefined;
}

function parseReadings(rows: unknown[][]): Map<number, PackageReading[]> {
  const map = new Map<number, PackageReading[]>();
  let current = 0;
  for (const row of rows) {
    const first = cell(row?.[0]);
    const heading = /Lesson\s+(\d+)\s+Reading list/i.exec(first);
    if (heading) {
      current = Number(heading[1]);
      map.set(current, map.get(current) ?? []);
      continue;
    }
    if (!current || !first || /^Exhibit\s/i.test(first)) continue;
    const list = map.get(current) ?? [];
    list.push({ type: 'BOOK', title: first });
    map.set(current, list);
  }
  return map;
}

function parseKnowledge(
  rows: unknown[][],
): Map<number, PackageKnowledgeQuestion[]> {
  const map = new Map<number, PackageKnowledgeQuestion[]>();
  for (const row of rows.slice(1)) {
    const m = /Lesson\s+(\d+)/i.exec(cell(row?.[0]));
    if (!m) continue;
    const n = Number(m[1]);
    const list = map.get(n) ?? [];
    list.push({
      code: `K-${n}-${list.length + 1}`,
      question: cell(row[2]),
      referenceAnswer: cell(row[3]) || undefined,
    });
    map.set(n, list);
  }
  return map;
}

type ApplicationImportRow = {
  rowNumber: number;
  question: string;
  referenceAnswer: string;
  assessmentCriteria?: string;
  id: string;
  order: string;
  override: string;
  mode: string;
};

const applicationHeader =
  /^(questionid|questionorder|questioncriteria|markingcriteria|assessmentcriteria|usedefault)(engb|en|english|英文|zhcn|zh|chinese|中文)?$/;

function applicationFields(
  headers: string[],
  fail: RowFailure,
  bilingual = false,
) {
  const columns = new Map<string, number>();
  const names = headers.map((header, index) => {
    const key = applicationColumn(header);
    const match = applicationHeader.exec(key);
    if (!match) return key;
    const language = !match[2]
      ? ''
      : /^(zhcn|zh|chinese|中文)$/.test(match[2])
        ? 'zh'
        : 'en';
    const name = match[1] + language;
    if (columns.has(name)) throw fail('重复列 ' + header);
    columns.set(name, index);
    return name;
  });
  const error = applicationHeaderError(names, bilingual);
  if (error) throw fail(error);
  const marking = names.some((key) => /^markingcriteria(en|zh)?$/.test(key));
  return (row: string[], locale: 'en' | 'zh', bilingualRow?: number) => {
    const field = (name: string) =>
      row[columns.get(name + locale) ?? -1] ||
      row[columns.get(name) ?? -1] ||
      '';
    if (bilingualRow && row[columns.get('markingcriteria') ?? -1])
      throw new Error(
        'Application test row ' +
          bilingualRow +
          ': use separate Marking criteria (EN) and (ZH) columns.',
      );
    return {
      id: field('questionid').trim(),
      order: field('questionorder').trim(),
      override: field(marking ? 'markingcriteria' : 'questioncriteria'),
      mode: field('usedefault').trim().toLowerCase(),
    };
  };
}

function readApplicationRows(rows: ApplicationImportRow[]) {
  const questions: ApplicationQuestionRow[] = [];
  const orders = new Map<string, number>();
  let assessmentCriteria: string | undefined;
  for (const row of rows) {
    const { question, referenceAnswer, override, mode, order } = row;
    if (!question) continue;
    const at = 'Application test row ' + row.rowNumber;
    const parsed = parseApplicationCriteria(
      row.assessmentCriteria ?? '',
      assessmentCriteria,
      override,
      mode,
    );
    if (parsed.error) throw new Error(at + ': ' + parsed.error);
    assessmentCriteria = parsed.shared;
    const id = row.id || randomUUID();
    if (!validApplicationQuestionId(id) || questions.some((q) => q.id === id))
      throw new Error(at + ': invalid or duplicate Question ID');
    if (order) {
      const index = Number(order);
      if (
        !Number.isSafeInteger(index) ||
        index < 1 ||
        [...orders.values()].includes(index)
      )
        throw new Error(at + ': invalid or duplicate Question order');
      orders.set(id, index);
    }
    questions.push({
      id,
      question,
      referenceAnswer,
      ...(override && { assessmentCriteria: override }),
    });
  }
  if (!questions.length) return;
  if (orders.size) {
    if (orders.size !== questions.length)
      throw new Error('Application test: missing Question order');
    questions.sort((a, b) => orders.get(a.id)! - orders.get(b.id)!);
  }
  return {
    enabled: true,
    scenario: questions[0].question,
    referenceAnswer: questions[0].referenceAnswer,
    questions: perQuestionRows({ questions, assessmentCriteria }),
  };
}

function parseApplications(rows: unknown[][]) {
  const headers = (rows[0] ?? []).map(cell);
  const fields = applicationFields(
    headers,
    (reason) => new Error('Application test row 1: ' + reason),
  );
  const names = headers.map(applicationColumn);
  const shared = names.indexOf('assessmentcriteria');
  const legacy =
    shared < 0 && !headers[3] && !names.includes('markingcriteria');
  const groups = new Map<number, ApplicationImportRow[]>();
  for (const [index, raw] of rows.slice(1).entries()) {
    const row = raw.map(applicationText);
    const match = /Lesson\s+(\d+)/i.exec(row[0]);
    if (!match || !row[1]) continue;
    const lesson = Number(match[1]);
    const group = groups.get(lesson) ?? [];
    group.push({
      rowNumber: index + 2,
      question: row[1],
      referenceAnswer: row[2] || '',
      assessmentCriteria: row[legacy ? 3 : shared] || undefined,
      ...fields(row, 'en'),
    });
    groups.set(lesson, group);
  }
  return new Map(
    [...groups].map(([lesson, group]) => [lesson, readApplicationRows(group)]),
  );
}

function findMedia(
  map: Map<string, Buffer>,
  predicate: (name: string) => boolean,
): { name: string; bytes: Buffer } | null {
  for (const [name, bytes] of map) if (predicate(name)) return { name, bytes };
  return null;
}

const isImageName = (n: string) => /\.(png|jpg|jpeg|gif|webp)$/.test(n);
const isVideoName = (n: string) => /\.(mp4|mov|webm)$/.test(n);
const isModelName = (n: string) => /\.(glb|gltf|obj)$/.test(n);
const isDocxName = (n: string) => /\.docx$/.test(n);
const isZhName = (n: string) => /中文|zh|cn|chinese|中国/.test(n);

function lessonNameMatch(
  name: string,
  lessonId: string,
  lessonNo: number,
): boolean {
  const numbered = /(?:^|[^a-z0-9])lesson[\s_-]*(\d+)/i.exec(name);
  if (numbered) return Number(numbered[1]) === lessonNo;
  const escaped = lessonId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp('(?:^|[^a-z0-9])' + escaped + '(?![a-z0-9])', 'i').test(name);
}

function parseStudyMode(value: string): LearningMode {
  const v = value.toLowerCase();
  if (
    v.includes('both') ||
    v.includes('video & text') ||
    v.includes('video and text') ||
    (v.includes('video') && v.includes('text'))
  )
    return 'VIDEO_AND_TEXT';
  if (v.includes('video')) return 'VIDEO_ONLY';
  if (v.includes('text')) return 'TEXT_ONLY';
  return 'VIDEO_AND_TEXT';
}

function parseLanguages(value: string): string[] {
  const v = value.toLowerCase();
  const both =
    (v.includes('english') && (v.includes('chinese') || v.includes('中文'))) ||
    v.includes('both') ||
    v.includes('&');
  if (both) return ['en-GB', 'zh-CN'];
  if (v.includes('chinese') || v.includes('中文') || v === 'zh')
    return ['zh-CN'];
  return ['en-GB'];
}

export interface ExcelPackageResult {
  bytes: Buffer;
  courseCode: string;
  slug: string;
  title: string;
  lessonCount: number;
  mediaCount: number;
  warnings: string[];
}

interface RawMedia {
  media: Map<string, Buffer>;
  add: (name: string, bytes: Buffer) => void;
  checksums: string[];
  out: JSZip;
}

// 已经压缩过的媒体（视频/图片/模型/Office/PDF）再 DEFLATE 一次几乎不缩小，
// 却会在 1 vCPU 的实例上耗掉大量 CPU 与内存，使 ~150MB 素材包的转换/校验
// 超时（表现为 App Runner/CloudFront 5xx，前端显示 INTERNAL_ERROR）。
// 这些文件用 STORE 直接存储，只有 manifest/checksums 等文本仍走 DEFLATE。
const ALREADY_COMPRESSED =
  /\.(mp4|mov|webm|m4v|png|jpe?g|gif|webp|mp3|m4a|aac|glb|gltf|obj|pdf|zip|docx|xlsx|pptx)$/i;
function fileCompression(name: string): 'STORE' | 'DEFLATE' {
  return ALREADY_COMPRESSED.test(name) ? 'STORE' : 'DEFLATE';
}

function createPackager(): RawMedia {
  const out = new JSZip();
  const checksums: string[] = [];
  const add = (name: string, bytes: Buffer) => {
    out.file(name, bytes, { compression: fileCompression(name) });
    checksums.push(`${sha(bytes)}  ${name}`);
  };
  return { media: new Map(), add, checksums, out };
}

export async function buildPackageFromRawZip(
  source: Buffer,
  options: { courseCode?: string; slug?: string } = {},
): Promise<ExcelPackageResult> {
  const raw = await JSZip.loadAsync(source);

  // 1) 收集媒体（除 xlsx 外的全部文件）与所有 xlsx 候选。
  // 直接把媒体读进 Map，不再先重打包成 mediaZip 再读回：省掉一次
  // ~150MB 的 zip 生成/解析（约 1 份全量内存与大半转换耗时），降低
  // 小内存实例上大素材包导入 OOM/超时的概率。
  const media = new Map<string, Buffer>();
  const xlsxFiles: { base: string; entry: JSZip.JSZipObject }[] = [];
  for (const [name, file] of Object.entries(raw.files)) {
    if (
      file.dir ||
      name.startsWith('__MACOSX/') ||
      name.includes('/__MACOSX/') ||
      name.endsWith('.DS_Store')
    )
      continue;
    const base = name.split('/').pop() ?? name;
    if (!base || base.startsWith('.')) continue;
    if (base.startsWith('~$')) continue; // Excel 临时锁文件（如 ~$xxx.xlsx），跳过
    if (/\.xlsx$/i.test(base)) {
      xlsxFiles.push({ base, entry: file });
      continue;
    }
    const key = base.toLowerCase();
    const bytes = await file.async('nodebuffer');
    const previous = media.get(key);
    if (previous && !previous.equals(bytes) &&
        (isImageName(key) || isVideoName(key) || isModelName(key) || isDocxName(key))) {
      throw new Error(`素材文件重名且内容不同：${base}，请在文件名中注明课时和展品编号`);
    }
    media.set(key, bytes);
  }
  if (!xlsxFiles.length)
    throw new Error('原始素材 ZIP 中找不到 Excel（.xlsx）模板文件');

  // 2) 识别模板格式：含 Checklist/Exhibits 为新双语模板，否则回退旧模板
  let chosen: { wb: XLSX.WorkBook; isNew: boolean; base: string } | null = null;
  for (const f of xlsxFiles) {
    const bytes = await f.entry.async('nodebuffer');
    const wb = XLSX.read(bytes, { type: 'buffer' });
    if (hasSheet(wb, 'Checklist') || hasSheet(wb, 'Exhibits')) {
      chosen = { wb, isNew: true, base: f.base };
      break;
    }
    if (!chosen && hasSheet(wb, 'course info') && hasSheet(wb, 'Lessons'))
      chosen = { wb, isNew: false, base: f.base };
  }
  if (!chosen)
    throw new Error(
      'Excel 模板结构无法识别：缺少 Course info / Lessons 工作表',
    );

  if (chosen.isNew) return buildNewTemplatePackage(chosen.wb, media, options);
  return buildLegacyPackage(chosen.wb, media, options);
}

// ===== 新双语模板（Course_Content_Template_*.xlsx） =====

interface NewLessonRow {
  code: string;
  textEn: string;
  textZh: string;
  videoEn: string;
  videoZh: string;
  startEn: number | null;
  startZh: number | null;
}

interface NewLesson {
  no: number;
  id: string;
  titleEn: string;
  titleZh: string;
  descEn: string;
  descZh: string;
  textColumns: Set<string>;
  points: NewLessonRow[];
}

function parseNewLessons(rows: unknown[][]): NewLesson[] {
  const out: NewLesson[] = [];
  let cur: NewLesson | null = null;
  for (const row of rows) {
    if (!row) continue;
    const first = cell(row[0]);
    if (first === 'Lesson' && cell(row[1])) {
      const m = /(\d+)/.exec(cell(row[1]));
      cur = {
        no: m ? Number(m[1]) : out.length + 1,
        id: '',
        titleEn: '',
        titleZh: '',
        descEn: '',
        descZh: '',
        textColumns: new Set(),
        points: [],
      };
      out.push(cur);
      continue;
    }
    if (!cur) continue;
    if (first === 'Lesson ID') {
      cur.id = cell(row[1]).toUpperCase();
      continue;
    }
    if (/^Lesson title \(EN\)/i.test(first)) {
      cur.titleEn = cell(row[1]);
      continue;
    }
    if (first.includes('Lesson title') && first.includes('中文')) {
      cur.titleZh = cell(row[1]);
      continue;
    }
    if (/^Lesson description \(EN\)/i.test(first)) {
      cur.descEn = cell(row[1]);
      continue;
    }
    if (first.includes('Lesson description') && first.includes('中文')) {
      cur.descZh = cell(row[1]);
      continue;
    }
    // 学习点表头：["#","Text mode title – EN", ...]
    if (first === '#' && cell(row[1]).toLowerCase().includes('text mode')) {
      // Only explicit text columns describe Word headings. Rows may also
      // contain video-only markers, independent of the document structure.
      if (/^text mode title\s*[-–—]\s*(en|english)$/i.test(cell(row[1])))
        cur.textColumns.add('en-GB');
      if (/^text mode title\s*[-–—]\s*(中文|zh|zh-cn|chinese)$/i.test(cell(row[2])))
        cur.textColumns.add('zh-CN');
      continue;
    }
    if (/^\d+(\.\d+)?$/.test(first)) {
      cur.points.push({
        code: first,
        textEn: cell(row[1]),
        textZh: cell(row[2]),
        videoEn: cell(row[3]),
        videoZh: cell(row[4]),
        startEn: templateSeconds(row[5]),
        startZh: templateSeconds(row[6]),
      });
    }
  }
  if (!cur) return out;
  return out.filter((l) => l.titleEn || l.titleZh || l.points.length > 0);
}

function parseTriggerTimes(value: unknown, address: string): Array<{ timeSeconds: number; endTimeSeconds: number | null }> {
  if (value === null || value === undefined || value === '') return [];
  const parts = typeof value === 'number' ? [value] : cell(value).split(/[,，]/);
  return parts.flatMap((part) => {
    const range = typeof part === 'string' ? part.trim().split(/\s*[-–—]\s*/) : [part];
    // A dash is a common placeholder in old templates. A nonempty range,
    // however, must never silently disappear when either endpoint is malformed.
    if (typeof part === 'string' && /^(?:[-–—]|n\/a)?$/i.test(part.trim())) return [];
    const start = templateSeconds(range[0]);
    const end = range.length === 2 ? templateSeconds(range[1]) : null;
    if (range.length > 2 || start === null || (range.length === 2 && end === null)) {
      throw new Error(`Exhibits ${address} 展品触发时间无效，请填写 mm:ss 或 mm:ss–mm:ss`);
    }
    // This is a new authoring operation, even when the default duration
    // is selected. Only a historical package can omit the field entirely.
    return [{ timeSeconds: start, endTimeSeconds: end }];
  });
}

function mapExhibitType(value: string, fileName?: string): ExhibitType {
  const v = value.toLowerCase();
  if (v.includes('3d') || v.includes('model')) return 'MODEL3D';
  if (v.includes('video')) return 'VIDEO';
  if (v.includes('image') || v.includes('photo') || v.includes('picture'))
    return 'IMAGE';
  if (fileName) {
    if (isVideoName(fileName)) return 'VIDEO';
    if (isModelName(fileName)) return 'MODEL3D';
  }
  return 'IMAGE';
}

function mapReadingType(value: string): PackageReading['type'] {
  const v = value.toLowerCase();
  if (v.includes('book')) return 'BOOK';
  if (v.includes('paper')) return 'PAPER';
  if (v.includes('other')) return 'OTHER';
  return 'ARTICLE';
}

interface ExhibitRow {
  rowNumber: number;
  refId: string;
  lessonLabel: string;
  code: string;
  type: string;
  titleEn: string;
  titleZh: string;
  descEn: string;
  descZh: string;
  sourceEn: string;
  triggersEn: Array<{ timeSeconds: number; endTimeSeconds: number | null }>;
  triggersZh: Array<{ timeSeconds: number; endTimeSeconds: number | null }>;
}

function parseExhibitRows(rows: unknown[][]): ExhibitRow[] {
  const out: ExhibitRow[] = [];
  for (const [index, row] of rows.entries()) {
    if (!row) continue;
    const refId = cell(row[0]).toUpperCase();
    const codeRaw = cell(row[2]).toUpperCase();
    // 跳过表头 / 说明行（如 "Exhibit ID / Exhibit ID"）
    if (/^EXHIBIT\s*ID$/.test(refId) || /^EXHIBIT\s*ID$/.test(codeRaw))
      continue;
    // The distributed workbook starts with a section title and single-cell instructions.
    if (!codeRaw && !row.slice(1).some(value => cell(value)) && !/-E\d+$/i.test(refId)) continue;
    // 展品编号优先取第 3 列；没有则从第一列全 ID 末尾推导（SCI001-L01-E01 -> E01）
    let code = codeRaw;
    if (!code) {
      const m = /-([A-Za-z]*\d+)$/.exec(refId);
      code = m ? m[1] : '';
    }
    if (!code) throw new Error(`Exhibits 第 ${index + 1} 行缺少展品编号`);
    out.push({
      rowNumber: index + 1,
      refId,
      lessonLabel: cell(row[1]),
      code,
      type: cell(row[3]),
      titleEn: cell(row[4]),
      titleZh: cell(row[5]),
      descEn: cell(row[6]),
      descZh: cell(row[7]),
      sourceEn: cell(row[8]),
      triggersEn: parseTriggerTimes(row[10], `K${index + 1}`),
      triggersZh: parseTriggerTimes(row[11], `L${index + 1}`),
    });
  }
  return out;
}

function groupExhibits(rows: ExhibitRow[], lessons: NewLesson[], courseCode: string) {
  const groups = new Map<string, ExhibitRow[]>();
  const lessonNumbers = new Set<number>();
  const owners = new Map<number, string>();
  const exhibits = new Map<string, { lessonId: string; row: number }>();
  for (const lesson of lessons) {
    if (groups.has(lesson.id) || lessonNumbers.has(lesson.no)) {
      throw new Error('Lessons 课时编号或序号重复：' + lesson.id + ' / Lesson ' + lesson.no);
    }
    const number = lessonNumber(lesson.id, lesson.no);
    const owner = owners.get(number);
    if (owner) throw new Error(`Lessons 课时编号重复：${owner} / ${lesson.id}`);
    owners.set(number, lesson.id);
    groups.set(lesson.id, []);
    lessonNumbers.add(lesson.no);
  }
  for (const row of rows) {
    const label = /lesson\s*(\d+)/i.exec(row.lessonLabel);
    const matches = lessons.filter(({ id, no }) => {
      if (label && Number(label[1]) !== no) return false;
      if (!row.refId) return Boolean(label);
      return row.refId === id || row.refId === id + '-' + row.code ||
        row.refId === courseCode + '-' + id + '-' + row.code;
    });
    if (matches.length !== 1) {
      throw new Error(`Exhibits 第 ${row.rowNumber} 行，课时编号与序号无法唯一匹配：${row.refId} / ${row.lessonLabel}`);
    }
    const lessonId = matches[0].id;
    const group = groups.get(lessonId)!;
    const key = exhibitCodeKey(row.code);
    const existing = exhibits.get(key);
    if (existing) {
      const lessonNames = existing.lessonId === lessonId ? lessonId : existing.lessonId + ' / ' + lessonId;
      throw new Error(`Exhibits 第 ${existing.row}、${row.rowNumber} 行，课时 ${lessonNames} 的展品编号 ${row.code} 重复，请修改编号并核对媒体文件`);
    }
    exhibits.set(key, { lessonId, row: row.rowNumber });
    group.push(row);
  }
  return groups;
}

type RowFailure = (reason: string) => Error;

function readingColumns(headers: string[]) {
  const keys = headers.map(normalizeHeader);
  const type = keys.indexOf('type');
  const title = keys.indexOf('title');
  const author = keys.indexOf('author');
  const why = keys.findIndex((key) => ['whywerecommendit', 'whywerecommend', 'why'].includes(key));
  return (row: string[], fail: RowFailure): PackageReading => {
    if (!row[title]) throw fail('Title 不能为空');
    return {
      type: mapReadingType(row[type] ?? ''),
      title: row[title],
      author: row[author] || undefined,
      why: row[why] || undefined,
    };
  };
}

/** Bind each field to its physical column once. An optional order column must
 * never shift a question into an answer, even if the order heading is blank.
 * Keep language suffixes here because normalizeHeader strips Chinese text. */
function assessmentColumns(
  headers: string[],
  fail: RowFailure,
  defaultLanguage: string,
  application = false,
) {
  const columns = {
    en: { question: -1, referenceAnswer: -1, assessmentCriteria: -1 },
    zh: { question: -1, referenceAnswer: -1, assessmentCriteria: -1 },
  };
  headers.forEach((header, index) => {
    const key = application
      ? applicationColumn(header)
      : header.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
    const match =
      /^(question|referenceanswer|answer|assessmentcriteria)(engb|en|english|英文|zhcn|zh|chinese|中文)?$/.exec(
        key,
      );
    if (!match) {
      if (application && applicationHeader.test(key)) return;
      if (
        !['questionorder', 'questionid'].includes(key) &&
        /^(question|referenceanswer|answer|assessmentcriteria)/.test(key)
      ) {
        throw fail(`无法确定第 ${index + 1} 列的语言或用途：${header}`);
      }
      return;
    }
    const suffix = match[2] ?? defaultLanguage;
    const language = /^(zhcn|zh|chinese|中文|zh-CN)$/.test(suffix)
      ? 'zh'
      : 'en';
    const field =
      match[1] === 'question'
        ? 'question'
        : match[1] === 'assessmentcriteria'
          ? 'assessmentCriteria'
          : 'referenceAnswer';
    const previous = columns[language][field];
    if (previous !== -1) {
      throw fail(
        `重复列 ${headers[previous]} / ${header}（第 ${previous + 1}、${index + 1} 列）`,
      );
    }
    columns[language][field] = index;
  });

  return (row: string[], failRow: RowFailure) => {
    const read = (language: keyof typeof columns) => {
      const indexes = columns[language];
      return {
        question: row[indexes.question] || '',
        referenceAnswer: row[indexes.referenceAnswer] || '',
        assessmentCriteria: row[indexes.assessmentCriteria] || undefined,
      };
    };
    const en = read('en');
    const zh = read('zh');
    if (
      (!en.question && en.referenceAnswer) ||
      (!zh.question && zh.referenceAnswer)
    ) {
      throw failRow('Reference answer 缺少同语言的 Question');
    }
    if (!en.question && !zh.question) throw failRow('Question 不能为空');
    return { en, zh };
  };
}

/** Resolve references before building the manifest. A missing lesson row in a
 * replacement package would otherwise silently delete content from the draft. */
function groupLessonRows<T>(
  name: 'Reading list' | 'Knowledge test' | 'Application test',
  rows: unknown[][],
  resolve: ReturnType<typeof lessonResolver>,
  columns: (
    headers: string[],
    fail: RowFailure,
  ) => (row: string[], fail: RowFailure, rowNumber: number) => T,
) {
  const groups = new Map<string, T[]>();
  if (!rows.some((row) => row.some((value) => cell(value)))) return groups;
  const headerIndex = rows.findIndex((row) =>
    row.some((value) =>
      ['lessonid', 'lesson'].includes(normalizeHeader(cell(value))),
    ),
  );
  if (headerIndex < 0) throw new Error(name + ' 缺少 Lesson ID 或 Lesson 列');
  const headers = rows[headerIndex].map(cell);
  const failAt = (index: number) => (reason: string) =>
    new Error(name + ' 第 ' + (index + 1) + ' 行，' + reason);
  const duplicate = duplicateTargetColumn(headers);
  if (duplicate) throw failAt(headerIndex)('重复列 ' + duplicate);
  const keys = headers.map(normalizeHeader);
  const course = keys.indexOf('courseid');
  const id = keys.indexOf('lessonid');
  const label = keys.indexOf('lesson');
  const metadata = new Set([course, id, label, keys.indexOf('lessontitle')]);
  // In older knowledge grids even an untitled first column may contain
  // prefilled question numbers. Those rows do not contain actual questions.
  const firstField = headers.findIndex((_, column) => !metadata.has(column));
  if (name === 'Knowledge test' && !headers[firstField])
    metadata.add(firstField);
  headers.forEach((header, index) => {
    if (header === '#' || ['order', 'questionorder'].includes(keys[index]))
      metadata.add(index);
  });
  const parse = columns(headers, failAt(headerIndex));
  for (let index = headerIndex + 1; index < rows.length; index++) {
    const row = rows[index].map(
      name === 'Application test' ? applicationText : cell,
    );
    if (!row.some((value, column) => value && !metadata.has(column))) continue;
    const fail = failAt(index);
    const target = resolve(cell(row[course]), cell(row[id]), cell(row[label]));
    if ('error' in target) throw fail(target.error);
    const group = groups.get(target.code) ?? [];
    group.push(parse(row, fail, index + 1));
    groups.set(target.code, group);
  }
  return groups;
}

/** In Lesson N a relative section k can also be written as N.k. Never
 * shorten two fully qualified numbers to their last component. */
function sameWorkbookHeading(word: string, excel: string, lessonNo: number) {
  if (sameTextHeading(word, excel)) return true;
  const qualify = (title: string) => {
    const number = sectionPrefix(title)?.number;
    return number && !number.includes('.') ? `${lessonNo}.${title}` : title;
  };
  return sameTextHeading(qualify(word), qualify(headingText(excel)));
}

// One complete title column must agree with one interpretation of its DOCX.
// A per-row fallback could hide a reordered or edited outline.
function checkWorkbookHeadings(
  doc: DocxHtmlResult,
  expected: string[],
  lessonNo: number,
  lang: string,
) {
  if (!expected.length) return;
  const headings = doc.sourceHeadingTitles ?? [];
  const mismatch = (title: string, i: number) =>
    !title || !expected[i] || !sameWorkbookHeading(title, expected[i], lessonNo);
  const index = headings.findIndex(mismatch);
  if (index < 0 && headings.length === expected.length) return;
  const legacy = doc.legacySourceHeadingTitles;
  if (legacy?.length === expected.length && !legacy.some(mismatch)) return;
  const i = index < 0 ? headings.length : index;
  throw new Error(
    `Lesson ${lessonNo} ${lang} 第 ${i + 1} 个文本学习点不一致：Excel「${expected[i] ?? '缺失'}」，DOCX「${headings[i] ?? '缺失'}」`,
  );
}

// Only these raw converters generate the HTML and LP rows from the same
// ordered H1s. Bind that identity before packaging if title matching is
// ambiguous. Never infer IDs from spreadsheet fallback rows or external HTML.
function rawLessonText(doc: DocxHtmlResult | null, prefix: string, fallback: string[] = []) {
  const rows = doc?.headings.length
    ? doc.headings
    : fallback.map(title => ({ code: '', title }));
  const source = doc?.sourceHeadingTitles;
  const legacy = doc?.legacySourceHeadingTitles;
  const authored = doc?.headings.length && source && source.length === rows.length;
  let numbers = rows.map((row, i) => row.code || String(i + 1));
  // Keep an old ID only when a native H1 retained its full source text.
  // A comparable prefix need not have produced a code. Promoted paragraphs
  // already consumed their printed number and keep their ordinal identity.
  if (authored && legacy?.every(Boolean)) {
    const prior = legacy.map((title, i) => {
      if (rows[i].code || rows[i].title !== source[i]) return numbers[i];
      return sectionPrefix(title)?.docxCode ?? numbers[i];
    });
    if (new Set(prior).size === rows.length) numbers = prior;
  }
  const learningPoints: PackageTextLearningPoint[] = rows.map((row, i) => ({
    code: prefix + numbers[i],
    heading: row.title,
    level: 1,
  }));
  const html = doc?.html ?? '';
  const bind = authored && (legacy || new Set(rows.map(r => r.title)).size < rows.length);
  return {
    html: bind ? stampLearningPoints(html, learningPoints.map(p => p.code)) : html,
    learningPoints,
  };
}

async function buildNewTemplatePackage(
  wb: XLSX.WorkBook,
  media: Map<string, Buffer>,
  options: { courseCode?: string; slug?: string },
): Promise<ExcelPackageResult> {
  const warnings: string[] = [];
  const pkg = createPackager();

  // Checklist：语言 / 学习模式 / 课程 ID
  const checklist = parseCourseInfo(sheetRows(wb, 'Checklist'));
  const studyModeText = checklist.get('Study mode') || '';
  const learningMode = parseStudyMode(studyModeText);
  const languages = parseLanguages(
    checklist.get('Learning language') || 'English',
  );
  const defaultContentLanguage = languages[0] ?? LANG;
  if (learningMode === 'VIDEO_AND_TEXT' || learningMode === 'VIDEO_ONLY') {
    for (const lang of languages) {
      if (
        ![...media.keys()].some(
          (n) => isVideoName(n) && isZhName(n) === (lang === 'zh-CN'),
        )
      ) {
        warnings.push(`学习模式含视频，但未找到 ${lang} 视频文件`);
      }
    }
  }

  // Course info
  const courseRows = sheetRows(wb, 'Course info');
  const info: Record<string, { en: string; zh: string }> = {};
  const whatEn: string[] = [];
  const whatZh: string[] = [];
  const provideRows: { preset: string; en: string; zh: string }[] = [];
  let section: '' | 'learn' | 'provide' = '';
  for (const row of courseRows) {
    if (!row) continue;
    const first = cell(row[0]);
    const lower = first.toLowerCase();
    if (
      lower === 'category' ||
      lower === 'course title' ||
      lower === 'short description' ||
      lower === 'overview'
    ) {
      info[lower] = { en: cell(row[1]), zh: cell(row[2]) };
      section = '';
      continue;
    }
    if (lower === "what you'll learn" || lower === 'what you’ll learn') {
      section = 'learn';
      continue;
    }
    if (lower === 'this course provides') {
      section = 'provide';
      continue;
    }
    if (first === '#') continue;
    if (section === 'learn' && typeof row[0] === 'number') {
      if (cell(row[1])) whatEn.push(cell(row[1]));
      if (cell(row[2])) whatZh.push(cell(row[2]));
      continue;
    }
    if (section === 'provide' && typeof row[0] === 'number') {
      provideRows.push({
        preset: cell(row[1]),
        en: cell(row[2]),
        zh: cell(row[3]),
      });
      continue;
    }
  }

  const titleEn =
    info['course title']?.en ||
    checklist.get('Course title') ||
    'Imported Course';
  const titleZh = info['course title']?.zh;
  const category = info['category']?.en || 'Uncategorised';
  // Course ID 必须优先取 Excel Checklist 里的值（SCI001 等）；options.courseCode 只是
  // 「模板里没有 Course ID」时的兜底编号（TEMP001…），绝不能反过来覆盖 Excel 里的真实编号。
  const checklistCourseId = readChecklistValue(checklist, 'Course ID');
  const courseCode = (checklistCourseId || options.courseCode || 'C001')
    .trim()
    .toUpperCase();
  const slug = (options.slug || slugify(titleEn)).trim().toLowerCase();

  // 封面
  const cover = findMedia(
    media,
    (n) => isImageName(n) && /课程封面|cover/.test(n),
  );
  const coverPath = cover ? 'media/cover' + extOf(cover.name) : undefined;
  if (cover) pkg.add(coverPath!, cover.bytes);
  else warnings.push('未找到课程封面图片');

  const buildProvides = (lang: string) =>
    provideRows.map((p) => {
      const en = p.en || p.preset;
      const zh = p.zh;
      if (p.en || p.zh)
        return {
          type: 'custom' as const,
          title: lang === 'zh-CN' ? zh || en : en,
          titleZh: zh || undefined,
        };
      return {
        type: 'preset' as const,
        title: p.preset,
        titleZh: p.zh || undefined,
      };
    });

  const courseLocalized: PackageCourse['localized'] = {};
  for (const lang of languages) {
    const isZh = lang === 'zh-CN';
    const pick = (field: string) =>
      (isZh ? info[field]?.zh || info[field]?.en : info[field]?.en) ||
      undefined;
    courseLocalized[lang] = {
      title: (isZh ? titleZh || titleEn : titleEn).trim(),
      shortDescription: pick('short description'),
      overview: pick('overview'),
      whatYouLearn: isZh ? (whatZh.length ? whatZh : whatEn) : whatEn,
      provides: buildProvides(lang),
    };
    if (isZh && !titleZh) warnings.push('课程中文标题为空，已回退英文标题');
  }

  // 课时
  const lessonDefs = parseNewLessons(sheetRows(wb, 'Lessons')).sort(
    (a, b) => a.no - b.no,
  );
  if (!lessonDefs.length) throw new Error('Lessons 工作表没有可导入的课时');
  for (const def of lessonDefs) def.id ||= `L${String(def.no).padStart(3, '0')}`;
  const exhibitRows = groupExhibits(parseExhibitRows(sheetRows(wb, 'Exhibits')), lessonDefs, courseCode);
  const resolve = lessonResolver(courseCode, lessonDefs.map(({ id, no }) => ({ code: id, sortOrder: no })));
  const readingRows = groupLessonRows('Reading list', sheetRows(wb, 'Reading list'), resolve, readingColumns);
  const assessment = (headers: string[], fail: RowFailure) => assessmentColumns(headers, fail, defaultContentLanguage);
  const knowledgeRows = groupLessonRows('Knowledge test', sheetRows(wb, 'Knowledge test'), resolve, assessment);
  const applicationRows = groupLessonRows(
    'Application test',
    sheetRows(wb, 'Application test'),
    resolve,
    (headers, fail) => {
      const parse = assessmentColumns(
        headers,
        fail,
        defaultContentLanguage,
        true,
      );
      const fields = applicationFields(headers, fail, true);
      // Only the original bilingual layout reserves untitled G/H for shared criteria.
      const legacyLayout = !headers.some((header) =>
        /^(markingcriteria|assessmentcriteria)/.test(applicationColumn(header)),
      );
      return (row, failRow, rowNumber) => {
        const { en, zh } = parse(row, failRow);
        const localized = (locale: 'en' | 'zh', copy: typeof en) => {
          const metadata = fields(
            row,
            locale,
            en.question && zh.question ? rowNumber : undefined,
          );
          const legacy = locale === 'en' ? 6 : 7;
          return {
            ...copy,
            ...metadata,
            rowNumber,
            assessmentCriteria:
              legacyLayout && !headers[legacy]
                ? row[legacy]
                : copy.assessmentCriteria,
          };
        };
        return { en: localized('en', en), zh: localized('zh', zh) };
      };
    },
  );

  const pkgLessons: PackageLesson[] = [];
  for (const def of lessonDefs) {
    const lessonId = def.id;
    const localized: Record<string, PackageLesson['localized'][string]> = {};

    for (const lang of languages) {
      const isZh = lang === 'zh-CN';
      const docx = findMedia(
        media,
        (name) => isDocxName(name) && lessonNameMatch(name, lessonId, def.no) &&
          isZhName(name) === isZh,
      );
      const converted = docx
        ? await convertDocxToHtml(docx.bytes, RAW_DOCX_OPTIONS)
        : null;
      if (!docx && lang === defaultContentLanguage && learningMode !== 'VIDEO_ONLY')
        warnings.push(`Lesson ${def.no} 缺少文本课件 DOCX (${lang})`);
      for (const message of converted?.warnings ?? [])
        warnings.push(`Lesson ${def.no} ${lang} 文本课件：${message}`);

      if (converted && learningMode !== 'VIDEO_ONLY' && def.textColumns.has(lang)) {
        const expected = def.points.map((p) => isZh ? p.textZh : p.textEn).filter(Boolean);
        checkWorkbookHeadings(converted, expected, def.no, lang);
      }

      const title =
        (isZh ? def.titleZh || def.titleEn : def.titleEn) || `Lesson ${def.no}`;
      if (isZh && !def.titleZh)
        warnings.push(`Lesson ${def.no} 中文标题为空，已回退英文标题`);

      const videoFile = findMedia(
        media,
        (n) =>
          isVideoName(n) && !/exhibit/i.test(n) &&
          lessonNameMatch(n, lessonId, def.no) &&
          isZhName(n) === isZh,
      );
      let video: PackageLesson['localized'][string]['video'] = null;
      if (videoFile) {
        const videoPath = `media/video/${lessonId}/${lang}${extOf(videoFile.name)}`;
        pkg.add(videoPath, videoFile.bytes);
        const duration = mp4DurationSeconds(videoFile.bytes);
        const videoLps: PackageVideoLearningPoint[] = defsVideoPoints(
          def.points,
          isZh,
        ).map((p, i) => ({
          code: `V-${p.code || i + 1}`,
          timeSeconds: p.start ?? 0,
          title: p.title,
        }));
        video = {
          file: videoPath,
          durationSeconds: duration ? Math.round(duration) : undefined,
          learningPoints: videoLps,
          exhibitTriggers: [],
        };
      } else if (learningMode !== 'TEXT_ONLY') {
        warnings.push(`Lesson ${def.no} 缺少 ${lang} 视频文件`);
      }

      // A missing translation must remain missing: the Portal uses the
      // effective material language to decide where progress is recorded.
      const text = converted?.html ? rawLessonText(converted, 'T-') : null;

      localized[lang] = {
        title,
        description:
          (isZh ? def.descZh || def.descEn : def.descEn) || undefined,
        video,
        text,
      };
    }

    // 展品
    const exhibits: PackageExhibit[] = [];
    for (const ex of exhibitRows.get(lessonId)!) {
      const code = ex.code;
      // 媒体匹配：按“课时号 + 展品号”匹配（lesson1-exhibit-1.png / lesson1-exhibit1缩略图.png 等）
      const exNum = Number((/\d+/.exec(ex.code) || [])[0] || 0);
      const exhibitRe = exNum
        ? new RegExp(`exhibit[\\s_-]?0*${exNum}(?!\\d)`, 'i')
        : null;
      const matchExhibitMedia = (n: string) => {
        const base = (n.split('/').pop() ?? n).toLowerCase();
        if (!lessonNameMatch(base, lessonId, def.no)) return false;
        return exhibitRe ? exhibitRe.test(base) : /exhibit/i.test(base);
      };
      const image = findMedia(
        media,
        (n) =>
          (isImageName(n) || isVideoName(n) || isModelName(n)) &&
          !/缩略图|thumb/.test(n) &&
          matchExhibitMedia(n),
      );
      if (!image) {
        warnings.push(
          `Lesson ${def.no} 展品「${ex.titleEn || ex.code}」缺少媒体文件，已跳过`,
        );
        continue;
      }
      const file = packageMediaPath.exhibit(lessonId, code, extOf(image.name).slice(1));
      pkg.add(file, image.bytes);
      const thumb = findMedia(
        media,
        (n) => isImageName(n) && /缩略图|thumb/.test(n) && matchExhibitMedia(n),
      );
      let thumbnail: string | undefined;
      if (thumb) {
        thumbnail = packageMediaPath.exhibitThumb(lessonId, code, extOf(thumb.name).slice(1));
        pkg.add(thumbnail, thumb.bytes);
      }
      const localizedEx: PackageExhibit['localized'] = {};
      for (const lang of languages) {
        const isZh = lang === 'zh-CN';
        localizedEx[lang] = {
          title: (isZh ? ex.titleZh || ex.titleEn : ex.titleEn) || code,
          description: (isZh ? ex.descZh || ex.descEn : ex.descEn) || undefined,
        };
      }
      exhibits.push({
        code,
        type: mapExhibitType(ex.type, image?.name),
        file,
        thumbnail,
        source: ex.sourceEn || undefined,
        localized: localizedEx,
      });
      // 触发器按语言挂到对应 video 上
      for (const lang of languages) {
        const isZh = lang === 'zh-CN';
        const times = isZh ? ex.triggersZh : ex.triggersEn;
        const loc = localized[lang];
        if (loc?.video && times.length) {
          loc.video.exhibitTriggers = loc.video.exhibitTriggers ?? [];
          for (const t of times)
            loc.video.exhibitTriggers.push({
              ...t,
              exhibitRef: code,
            });
        }
      }
    }

    for (const lang of languages)
      warnTimesBeyondVideo(
        def.no,
        lang,
        localized[lang]?.video ?? null,
        warnings,
      );

    const readings = readingRows.get(lessonId) ?? [];
    // Keep the existing single set of knowledge questions. Select a complete
    // language pair per row rather than filling its answer from another locale.
    const questions = (knowledgeRows.get(lessonId) ?? []).map(({ en, zh }, index) => {
      const primary = defaultContentLanguage === 'zh-CN' ? zh : en;
      const copy = primary.question ? primary : en.question ? en : zh;
      return {
        code: `K-${def.no}-${index + 1}`,
        question: copy.question,
        referenceAnswer: copy.referenceAnswer || undefined,
      };
    });
    const appRows = applicationRows.get(lessonId) ?? [];
    const applicationFor = (language: string) => {
      const locale = language === 'zh-CN' ? 'zh' : 'en';
      return readApplicationRows(appRows.map((row) => row[locale]));
    };
    const otherApplications = Object.fromEntries(
      languages.flatMap((language) => {
        const applicationTest = applicationFor(language);
        return language !== defaultContentLanguage && applicationTest
          ? [[language, { applicationTest }]]
          : [];
      }),
    );

    pkgLessons.push({
      code: lessonId,
      order: def.no,
      localized,
      exhibits,
      recommendedReading: readings.length ? { 'en-GB': readings } : {},
      knowledgeTest: { enabled: questions.length > 0, questions },
      applicationTest: applicationFor(defaultContentLanguage),
      ...(Object.keys(otherApplications).length
        ? { understandingByLanguage: otherApplications }
        : {}),
    });
  }

  const course: PackageCourse = {
    code: courseCode,
    slug,
    category,
    learningMode,
    learningLanguages: languages,
    defaultContentLanguage,
    cover: coverPath,
    localized: courseLocalized,
    lessons: pkgLessons,
    trial: { enabled: false, lessons: [] },
  };
  const manifest: PackageManifest = {
    format: PACKAGE_FORMAT,
    formatVersion: PACKAGE_FORMAT_VERSION,
    packageId: `raw-template-${randomUUID()}`,
    exportedAt: new Date().toISOString(),
    source: { environment: 'EXCEL_TEMPLATE', courseCode },
    incomplete: warnings.length > 0,
    course,
  };
  pkg.out.file('manifest.json', JSON.stringify(manifest, null, 2));
  pkg.out.file('checksums.sha256', pkg.checksums.join('\n'));
  const bytes = await pkg.out.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
  });
  return {
    bytes,
    courseCode,
    slug,
    title: titleEn,
    lessonCount: pkgLessons.length,
    mediaCount: pkg.checksums.length,
    warnings,
  };
}

function defsVideoPoints(
  points: NewLessonRow[],
  isZh: boolean,
): { code: string; title: string; start: number | null }[] {
  const out: { code: string; title: string; start: number | null }[] = [];
  for (const p of points) {
    const title = isZh ? p.videoZh || p.videoEn : p.videoEn;
    if (!title) continue;
    out.push({ code: p.code, title, start: isZh ? p.startZh : p.startEn });
  }
  return out;
}

function extOf(name: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(name);
  return m ? '.' + m[1].toLowerCase() : '.bin';
}

function slugify(text: string): string {
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return slug || `course-${Date.now().toString(36)}`;
}

/**
 * 旧模板（course info 表）里可选读取课程编号：兼容 "Course ID" / "课程 ID" /
 * "Course ID/课程 ID" / "课程ID" / "课程编号" / "Course Code" 等写法。
 * 用“包含”匹配（忽略大小写、空格、分隔符），因此也能识别一个单元格里
 * 同时写了中英文的标签（如 "Course ID/课程 ID"）。找不到或为空返回 undefined。
 */
function readLegacyCourseId(info: Map<string, string>): string | undefined {
  const norm = (s: string) => s.toLowerCase().replace(/[\s_\-:：/()（）]/g, '');
  const tokens = ['courseid', 'coursecode', '课程id', '课程编号', '课程代码'];
  for (const [k, v] of info.entries()) {
    const key = norm(k);
    if (!tokens.some((t) => key.includes(t))) continue;
    const val = String(v ?? '').trim();
    if (val) return val;
  }
  return undefined;
}

// ===== 旧模板（modeling life课程信息.xlsx，单语） =====

async function buildLegacyPackage(
  wb: XLSX.WorkBook,
  media: Map<string, Buffer>,
  options: { courseCode?: string; slug?: string },
): Promise<ExcelPackageResult> {
  const warnings: string[] = [];
  const requiredSheets = [
    'course info',
    'Lessons',
    'exploration-reading list',
    'knowledge test',
    'application test',
  ];
  const missing = requiredSheets.filter((name) => !hasSheet(wb, name));
  if (missing.length)
    throw new Error(`Excel 缺少 Sheet：${missing.join(', ')}`);

  const pkg = createPackager();
  const info = parseCourseInfo(sheetRows(wb, 'course info'));
  const title = info.get('课程标题') || 'Imported Course';
  const category = info.get('课程分类') || 'Uncategorised';
  const shortDescription = info.get('课程简述') || '';
  const overview = info.get('overview') || '';
  const whatYouLearn = numberedLines(info.get("what you'll learn") || '');
  const provides = numberedLines(info.get('This course provides') || '').map(
    (s) => ({ type: 'custom', title: s }),
  );
  const lessons = parseLessons(sheetRows(wb, 'Lessons'));
  if (!lessons.length) throw new Error('Lessons Sheet 中没有可导入的课时');
  const readings = parseReadings(sheetRows(wb, 'exploration-reading list'));
  const knowledge = parseKnowledge(sheetRows(wb, 'knowledge test'));
  const applications = parseApplications(sheetRows(wb, 'application test'));
  const excelCode = readLegacyCourseId(info);
  const courseCode = (excelCode || options.courseCode || 'C001')
    .trim()
    .toUpperCase();
  const slug = (options.slug || slugify(courseCode)).trim().toLowerCase();

  const cover = findMedia(
    media,
    (n) => n.includes('课程封面') && n.endsWith('.png'),
  );
  const coverPath = cover ? 'media/cover.png' : undefined;
  if (cover) pkg.add(coverPath!, cover.bytes);
  else warnings.push('未找到课程封面 PNG');

  const pkgLessons: PackageLesson[] = [];
  for (const lesson of lessons) {
    const code = `L${String(lesson.no).padStart(3, '0')}`;
    const docx =
      findMedia(
        media,
        (n) =>
          lessonNameMatch(n, code, lesson.no) &&
          n.includes('文本课件') &&
          n.endsWith('.docx'),
      ) ||
      findMedia(
        media,
        (n) =>
          lessonNameMatch(n, code, lesson.no) &&
          n.includes('文本') &&
          n.endsWith('.docx'),
      );
    const converted = docx
      ? await convertDocxToHtml(docx.bytes, RAW_DOCX_OPTIONS)
      : null;
    if (!docx) warnings.push(`Lesson ${lesson.no} 缺少文本课件 DOCX`);
    if (converted)
      for (const message of converted.warnings)
        warnings.push(`Lesson ${lesson.no} 文本课件：${message}`);
    const video = findMedia(
      media,
      (n) =>
        lessonNameMatch(n, code, lesson.no) &&
        n.includes('视频课件') &&
        n.endsWith('.mp4'),
    );
    let videoPath: string | undefined;
    let videoDuration: number | null = null;
    if (video) {
      videoPath = `media/video/${code}/en-GB.mp4`;
      pkg.add(videoPath, video.bytes);
      const d = mp4DurationSeconds(video.bytes);
      videoDuration = d ? Math.round(d) : null;
    } else warnings.push(`Lesson ${lesson.no} 缺少视频课件 MP4`);

    const exhibits: PackageExhibit[] = [];
    for (let i = 0; i < lesson.exhibits.length; i++) {
      const meta = lesson.exhibits[i];
      const no = i + 1;
      const matchLegacy = (name: string, thumbnail: boolean) => {
        if (!name.endsWith('.png') || /缩略图|thumb/.test(name) !== thumbnail) return false;
        const exhibit = /exhibit[\s_-]*(\d+)/i.exec(name);
        if (!exhibit || Number(exhibit[1]) !== no) return false;
        if (/(?:^|[^a-z0-9])(?:lesson[\s_-]*|l)\d+/i.test(name)) {
          return lessonNameMatch(name, code, lesson.no);
        }
        if (lessons.some(other => other !== lesson && other.exhibits.length >= no)) {
          throw new Error(`素材 ${name} 对应多个课时，请在文件名中注明 Lesson 序号`);
        }
        return true;
      };
      const image = findMedia(media, name => matchLegacy(name, false));
      const thumb = findMedia(media, name => matchLegacy(name, true));
      if (!image) {
        warnings.push(
          `Lesson ${lesson.no} 展品「${meta.title}」缺少图片，已跳过`,
        );
        continue;
      }
      const exCode = `E${String(lesson.no).padStart(2, '0')}${String(no).padStart(2, '0')}`;
      const imagePath = packageMediaPath.exhibit(code, exCode, 'png');
      pkg.add(imagePath, image.bytes);
      let thumbnailPath: string | undefined;
      if (thumb) {
        thumbnailPath = packageMediaPath.exhibitThumb(code, exCode, 'png');
        pkg.add(thumbnailPath, thumb.bytes);
      }
      exhibits.push({
        code: exCode,
        type: 'IMAGE',
        file: imagePath,
        thumbnail: thumbnailPath,
        localized: {
          [LANG]: {
            title: meta.title,
            description: meta.description || undefined,
          },
        },
      });
    }

    const videoLearningPoints: PackageVideoLearningPoint[] = video
      ? lesson.videoLps.map((lp, i) => ({
          code: `V-${lesson.no}.${i + 1}`,
          timeSeconds: lp.timeSeconds,
          title: lp.title,
        }))
      : [];
    const loc = {
      title: lesson.title || `Lesson ${lesson.no}`,
      description: lesson.description || undefined,
      video: videoPath
        ? {
            file: videoPath,
            durationSeconds: videoDuration ?? undefined,
            learningPoints: videoLearningPoints,
            exhibitTriggers: [],
          }
        : null,
      text: rawLessonText(converted, `T-${lesson.no}.`, lesson.textLps),
    };
    warnTimesBeyondVideo(lesson.no, LANG, loc.video, warnings);
    const qs: PackageKnowledgeQuestion[] = knowledge.get(lesson.no) || [];
    const appTest = applications.get(lesson.no);
    pkgLessons.push({
      code,
      order: lesson.no,
      localized: { [LANG]: loc },
      exhibits,
      recommendedReading: readings.has(lesson.no)
        ? { [LANG]: readings.get(lesson.no)! }
        : {},
      knowledgeTest: { enabled: qs.length > 0, questions: qs },
      applicationTest: appTest
        ? {
            enabled: true,
            questions: appTest.questions,
            scenario: appTest.scenario,
            referenceAnswer: appTest.referenceAnswer,
          }
        : undefined,
    });
  }

  const course: PackageCourse = {
    code: courseCode,
    slug,
    category,
    learningMode: 'VIDEO_AND_TEXT',
    learningLanguages: [LANG],
    defaultContentLanguage: LANG,
    cover: coverPath,
    localized: {
      [LANG]: { title, shortDescription, overview, whatYouLearn, provides },
    },
    lessons: pkgLessons,
    trial: { enabled: false, lessons: [] },
  };
  const manifest: PackageManifest = {
    format: PACKAGE_FORMAT,
    formatVersion: PACKAGE_FORMAT_VERSION,
    packageId: `raw-excel-${randomUUID()}`,
    exportedAt: new Date().toISOString(),
    source: { environment: 'EXCEL_IMPORT', courseCode },
    incomplete: warnings.length > 0,
    course,
  };
  pkg.out.file('manifest.json', JSON.stringify(manifest, null, 2));
  pkg.out.file('checksums.sha256', pkg.checksums.join('\n'));
  const bytes = await pkg.out.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
  });
  return {
    bytes,
    courseCode,
    slug,
    title,
    lessonCount: pkgLessons.length,
    mediaCount: pkg.checksums.length,
    warnings,
  };
}
