import { courseText } from '../../lib/i18n/courseText';
import { useCallback, useEffect, useState } from 'react';
import { issueFieldLabel } from '../../lib/courseIssues';
import { formatDateTime } from '../../lib/i18n/format';

export const L = (locale: string, zh: string, en: string) => (locale.startsWith('zh') ? zh : en);

/** 学习语言代码 → 展示名。 */
export function languageLabel(locale: string, code: string): string {
  if (code === 'zh-CN') return courseText(locale, 'course.labels.chinese');
  if (code === 'en-GB' || code === 'en') return courseText(locale, 'course.labels.english');
  return code;
}

/** 学习模式枚举 → 展示名。 */
export function learningModeLabel(locale: string, mode: string): string {
  switch (mode) {
    case 'VIDEO_ONLY':
      return courseText(locale, 'course.labels.videoOnly');
    case 'TEXT_ONLY':
      return courseText(locale, 'course.labels.textOnly');
    case 'VIDEO_AND_TEXT':
      return courseText(locale, 'course.labels.videoText');
    default:
      return mode;
  }
}

/** 线上状态枚举 → 展示名。 */
export function liveStatusLabel(locale: string, status: string): string {
  switch (status) {
    case 'ONLINE':
      return courseText(locale, 'course.labels.online');
    case 'HIDDEN':
      return courseText(locale, 'course.labels.hidden');
    case 'OFFLINE':
      return courseText(locale, 'course.labels.offline');
    default:
      return status;
  }
}

/** 试看行状态枚举 → 展示名。 */
export function trialStatusLabel(locale: string, status: string): string {
  switch (status) {
    case 'READY':
      return courseText(locale, 'course.labels.ready');
    case 'RE_CONFIRM':
      return courseText(locale, 'course.labels.reConfirm');
    case 'LOCKED':
      return courseText(locale, 'course.labels.locked');
    default:
      return status;
  }
}

/** 展品类型枚举 → 展示名。 */
export function exhibitTypeLabel(locale: string, type: string): string {
  switch (type) {
    case 'IMAGE':
      return courseText(locale, 'course.labels.image');
    case 'VIDEO':
      return courseText(locale, 'course.labels.video');
    case 'MODEL3D':
      return courseText(locale, 'course.labels.value3d');
    default:
      return type;
  }
}

/** 阅读类型枚举 → 展示名。 */
export function readingTypeLabel(locale: string, type: string): string {
  switch (type) {
    case 'BOOK':
      return courseText(locale, 'course.labels.book');
    case 'ARTICLE':
      return courseText(locale, 'course.labels.article');
    case 'PAPER':
      return courseText(locale, 'course.labels.paper');
    case 'OTHER':
      return courseText(locale, 'course.labels.other');
    default:
      return type;
  }
}

export const inputStyle: React.CSSProperties = {
  width: '100%',
  padding: 10,
  border: '1px solid #d9e0ea',
  borderRadius: 8,
  boxSizing: 'border-box',
  fontSize: 14,
};

export const labelStyle: React.CSSProperties = {
  display: 'block',
  fontWeight: 600,
  margin: '14px 0 6px',
  color: '#25314C',
  fontSize: 13,
};

export const buttonStyle: React.CSSProperties = {
  padding: '8px 14px',
  border: '1px solid #d9e0ea',
  borderRadius: 8,
  background: '#fff',
  cursor: 'pointer',
  fontSize: 14,
};

export const primaryBtn: React.CSSProperties = {
  ...buttonStyle,
  background: '#2B58C8',
  color: '#fff',
  border: '1px solid #2B58C8',
};

export const dangerBtn: React.CSSProperties = {
  ...buttonStyle,
  color: '#b42318',
  borderColor: '#f0c2be',
};

export const card: React.CSSProperties = {
  border: '1px solid #E8EDF5',
  borderRadius: 14,
  padding: 20,
  background: '#fff',
  marginTop: 18,
};

export function fmtDuration(seconds: number | null | undefined): string {
  if (!seconds) return '—';
  const total = Math.max(0, Math.round(seconds));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function fmtDate(value: string | null | undefined, locale: string): string {
  return formatDateTime(locale, value);
}

/**
 * 完成度缺失项来自服务端的英文句式（与 Publish 门禁共用）。界面面向运营，
 * 这里把常见句式翻成中文，认不出的保留原文，避免漏信息。
 */
export function localizeMissing(locale: string, message: string): string {
  const newFormat = message.match(/^(?:Lesson\s+[^·:]+\s*·\s*)?([^:]+):\s*(.+)$/);
  const hasLesson = /^Lesson\s+[^·:]+\s*·/.test(message);
  if (newFormat && (hasLesson || newFormat[1].includes(' · '))) {
    const [, rawPrefix, rawMsg] = newFormat;
    const localizedSegments = rawPrefix.split(' · ').map((part) => {
      if (part === 'zh-CN' || part === 'en-GB' || part === 'en') return languageLabel(locale, part);
      const step = hasLesson ? 'COURSE_CONTENT' : part.startsWith('trial.') ? 'TRIAL' : 'COURSE_INFORMATION';
      return issueFieldLabel(locale, { step, field: part });
    });
    const translateMsg = (msg: string): string => {
      if (!locale.startsWith('zh')) return msg;
      const beyond = msg.match(/^Beyond video length \(([^)]*)\)$/);
      if (beyond) return `超出视频时长（${beyond[1]}）`;
      const exact: Record<string, string> = {
        Required: '必填',
        'At least 4 items': '至少 4 条',
        'At most 6 items': '最多 6 条',
        'This file is missing or damaged. Upload it again.': '文件缺失或已损坏，请重新上传。',
        'Video is required': '请上传视频',
        'The video length could not be read. Upload the video again.': '读不到视频时长，请重新上传视频。',
        'At least 1 learning point': '至少需要 1 个学习点',
        'Choose an exhibit': '请选择展品',
        'Text is required': '请填写正文',
        'No learning points found. Set each learning point title as Heading 1 (H1).': '没有找到学习点。请把每个学习点标题设为一级标题（H1）。',
        "Title can't be empty": '标题不能为空',
        'No text under this heading': '该标题下没有正文',
        'Reference answer missing': '缺少参考答案',
        'Add at least 1 lesson.': '至少需要添加 1 个课时。',
        'Add lessons before configuring trial.': '请先添加课时，再设置试看。',
        'Select at least the first lesson for trial.': '请至少选择第 1 课作为试看课时。',
        'Trial lessons must start from Lesson 1 and be consecutive.': '试看课时必须从第 1 课开始且连续。',
        'Trial contains a locked lesson.': '试看中包含未选入的课时。',
        'Trial cut-off needs re-confirmation.': '试看截止点需要重新确认。',
        'Video trial cut-off is required.': '请填写视频试看截止点。',
        'Text trial cut-off is required.': '请选择文本试看截止点。',
      };
      return exact[msg] ?? msg;
    };
    return `${localizedSegments.join(' · ')}${locale.startsWith('zh') ? '：' : ': '}${translateMsg(rawMsg)}`;
  }

  const body = message.replace(/^Lesson [^:]+:\s*/, '');
  if (!locale.startsWith('zh')) return body;
  const patterns: Array<[RegExp, (match: RegExpMatchArray) => string]> = [
    [/^title is required \((.+)\)$/, (m) => `标题缺失（${m[1]}）`],
    [/^description is required \((.+)\)$/, (m) => `课时简介缺失（${m[1]}）`],
    [/^video is required \((.+)\)$/, (m) => `视频缺失（${m[1]}）`],
    [/^video duration is missing \((.+)\)$/, (m) => `视频时长缺失（${m[1]}，上传视频后自动读取）`],
    [/^add at least 1 video learning point \((.+)\)$/, (m) => `至少 1 个视频学习点（${m[1]}）`],
    [/^text content is required \((.+)\)$/, (m) => `文字内容缺失（${m[1]}）`],
    [/^add at least 1 text learning point \((.+)\)$/, (m) => `至少 1 个文字学习点（${m[1]}）`],
    [/^missing (.+) content$/, (m) => `缺少 ${m[1]} 语言内容`],
    [/^knowledge question (\d+) needs a question$/, (m) => `知识测试第 ${m[1]} 题缺少题目`],
    [
      /^knowledge question (\d+) needs a reference answer$/,
      (m) => `知识测试第 ${m[1]} 题缺少参考答案`,
    ],
    [/^application test needs a question$/, () => '应用测试缺少题目'],
    [/^application test needs a reference answer$/, () => '应用测试缺少参考答案'],
    [/^Study & Exploration is incomplete\.$/, () => '学习与探索未完成。'],
    [/^Understanding is incomplete\.$/, () => '理解测试未完成。'],
  ];
  for (const [pattern, format] of patterns) {
    const match = body.match(pattern);
    if (match) return format(match);
  }
  return body;
}

export function parseTime(value: string): number {
  const [m, s] = value.split(':').map((part) => Number(part));
  if (Number.isNaN(m)) return 0;
  return Math.max(0, Math.round((m || 0) * 60 + (s || 0)));
}

export function fmtTimeInput(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return '';
  const total = Math.max(0, Math.round(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/**
 * 解析时间输入：`m:ss` / `mm:ss` 按“分:秒”理解；`h:mm:ss` 按“时:分:秒”理解。
 * 不带冒号的纯数字按总秒数理解（如 180 → 3:00），方便按秒快速输入。
 */
export function parseTimeInput(value: string): number | null {
  const trimmed = value.trim().replace(/：/g, ':');
  if (!trimmed) return null;
  const parts = trimmed.split(':').map((part) => Number(part.trim()));
  if (parts.some((part) => !Number.isFinite(part))) return null;
  const seconds =
    parts.length === 1
      ? parts[0]
      : parts.length === 2
        ? parts[0] * 60 + parts[1]
        : parts[0] * 3600 + parts[1] * 60 + parts[2];
  return Math.max(0, Math.round(seconds));
}

export function useForceRerender() {
  const [, set] = useState(0);
  return useCallback(() => set((value) => value + 1), []);
}

/**
 * 壳层断点（backoffice.css @media max-width:1100px）在组件内的等价物：
 * 父容器给固定高度时，窄屏把编辑页的分栏折叠成单列。课程页没有 courseUi* 类可用，
 * 又不允许改 backoffice.css，所以用 matchMedia 跟随同一个视口断点，样式仍全部走内联。
 */
export function useNarrowLayout(maxWidth = 1100): boolean {
  const query = `(max-width: ${maxWidth}px)`;
  const [narrow, setNarrow] = useState(
    () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(query);
    const update = () => setNarrow(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [query]);
  return narrow;
}
