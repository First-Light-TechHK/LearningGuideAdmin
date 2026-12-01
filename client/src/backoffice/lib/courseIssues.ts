import type { CourseDetail, CourseIssue } from '../contracts/course';
import type { Locale } from './i18n/config';
import { t } from './i18n/messages';

/**
 * 服务器按字段报告"哪里没填完"（completeness.issues）；页面只负责把它放在对应的位置、写成当前语言。
 * 这里不判断任何完整性，只按字段路径找出属于某个位置的那几条。
 */

const asLocale = (locale: string): Locale => (locale.startsWith('zh') ? 'zh-CN' : 'en-GB');
const L = (locale: string, zh: string, en: string) => (locale.startsWith('zh') ? zh : en);

function languageName(locale: string, code: string): string {
  const l = asLocale(locale);
  if (code === 'zh-CN') return t(l, 'course.ui.languageChinese');
  if (code === 'en-GB' || code === 'en') return t(l, 'course.ui.languageEnglish');
  return code;
}

function fmtClock(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/** 服务器的句子里括号中的细节（如 `Beyond video length (10:00)` 的 10:00）。 */
function detailOf(message: string): string {
  return message.match(/\(([^)]*)\)\s*$/)?.[1] ?? '';
}

export function issueText(locale: string, issue: Pick<CourseIssue, 'code' | 'message'>): string {
  const l = asLocale(locale);
  const key = `course.issues.${issue.code}`;
  if (t(l, key) === key) return t(l, 'course.issues.UNKNOWN');
  return t(l, key, { detail: detailOf(issue.message) });
}

export type IssueFormatCourse = Pick<CourseDetail, 'lessons'>;

export function issueFieldLabel(locale: string, issue: Pick<CourseIssue, 'step' | 'part' | 'field' | 'rowKey'>): string {
  const { field, step } = issue;
  switch (field) {
    case 'category': return L(locale, '分类', 'Category');
    case 'cover': return L(locale, '课程封面', 'Course cover');
    case 'learningLanguages': return L(locale, '学习语言', 'Learning languages');
    case 'title':
      return step === 'COURSE_INFORMATION'
        ? L(locale, '课程名称', 'Course title')
        : L(locale, '课时标题', 'Lesson title');
    case 'shortDescription': return L(locale, '简述', 'Short description');
    case 'overview': return L(locale, '课程概览', 'Overview');
    case 'learn': return L(locale, '你将学到什么', "What you'll learn");
    case 'provides': return L(locale, '本课程提供', 'This course provides');
    case 'lessons': return L(locale, '课时', 'Lessons');
    case 'description': return L(locale, '课时简介', 'Lesson description');
    case 'video': return L(locale, '视频', 'Video');
    case 'video.duration':
    case 'videoDurationSeconds': return L(locale, '视频时长', 'Video duration');
    case 'videoLearningPoints': return L(locale, '视频学习点', 'Video learning points');
    case 'text': return L(locale, '文字内容', 'Text content');
    case 'textLearningPoints': return L(locale, '文字学习点', 'Text learning points');
    case 'readings': return L(locale, '推荐阅读', 'Recommended reading');
    case 'knowledge': return L(locale, '知识测试', 'Knowledge test');
    case 'application': return L(locale, '应用测试', 'Application test');
    case 'application.scenario': return L(locale, '应用测试 · 题目', 'Application test · Question');
    case 'application.referenceAnswer': return L(locale, '应用测试 · 参考答案', 'Application test · Reference answer');
    case 'trial.lessons': return L(locale, '试看课时', 'Trial lessons');
    case 'trial.cutoff.video': return L(locale, '视频试看截止点', 'Video trial cut-off');
    case 'trial.cutoff.text': return L(locale, '文本试看截止点', 'Text trial cut-off');
  }

  const learnMatch = field.match(/^learn\[(\d+)\]$/);
  if (learnMatch) {
    const n = Number(learnMatch[1]) + 1;
    return L(locale, `你将学到什么 · 第 ${n} 项`, `What you'll learn · Item ${n}`);
  }
  const providesMatch = field.match(/^provides\[(\d+)\]$/);
  if (providesMatch) {
    const n = Number(providesMatch[1]) + 1;
    return L(locale, `本课程提供 · 第 ${n} 项`, `This course provides · Item ${n}`);
  }
  const videoLpMatch = field.match(/^videoLearningPoints\[([^\]]+)\]\.(title|timeSeconds)$/);
  if (videoLpMatch) {
    const code = videoLpMatch[1];
    return videoLpMatch[2] === 'title'
      ? L(locale, `视频学习点 ${code} · 标题`, `Video learning point ${code} · Title`)
      : L(locale, `视频学习点 ${code} · 时间`, `Video learning point ${code} · Time`);
  }
  const triggerMatch = field.match(/^triggers\[(\d+)\]\.(exhibitId|timeSeconds)$/);
  if (triggerMatch) {
    const n = Number(triggerMatch[1]) + 1;
    return triggerMatch[2] === 'exhibitId'
      ? L(locale, `展品触发点 · 第 ${n} 行 · 展品`, `Exhibit trigger · Row ${n} · Exhibit`)
      : L(locale, `展品触发点 · 第 ${n} 行 · 时间`, `Exhibit trigger · Row ${n} · Time`);
  }
  const textLpMatch = field.match(/^textLearningPoints\[([^\]]+)\]\.(title|body)$/);
  if (textLpMatch) {
    const code = textLpMatch[1];
    return textLpMatch[2] === 'title'
      ? L(locale, `文字学习点 ${code} · 标题`, `Text learning point ${code} · Title`)
      : L(locale, `文字学习点 ${code} · 正文`, `Text learning point ${code} · Body`);
  }
  const exhibitMatch = field.match(/^exhibits\[([^\]]+)\]\.(type|media|thumbnail|title|description)$/);
  if (exhibitMatch) {
    const code = exhibitMatch[1];
    switch (exhibitMatch[2]) {
      case 'type': return L(locale, `展品 ${code} · 媒体类型`, `Exhibit ${code} · Media type`);
      case 'media': return L(locale, `展品 ${code} · 文件`, `Exhibit ${code} · File`);
      case 'thumbnail': return L(locale, `展品 ${code} · 缩略图`, `Exhibit ${code} · Thumbnail`);
      case 'title': return L(locale, `展品 ${code} · 标题`, `Exhibit ${code} · Title`);
      case 'description': return L(locale, `展品 ${code} · 描述`, `Exhibit ${code} · Description`);
    }
  }
  const readingMatch = field.match(/^readings\[(\d+)\]\.(type|title|author|whyRecommended)$/);
  if (readingMatch) {
    const n = Number(readingMatch[1]) + 1;
    switch (readingMatch[2]) {
      case 'type': return L(locale, `推荐阅读 · 第 ${n} 行 · 类型`, `Recommended reading · Row ${n} · Type`);
      case 'title': return L(locale, `推荐阅读 · 第 ${n} 行 · 标题`, `Recommended reading · Row ${n} · Title`);
      case 'author': return L(locale, `推荐阅读 · 第 ${n} 行 · 作者`, `Recommended reading · Row ${n} · Author`);
      case 'whyRecommended': return L(locale, `推荐阅读 · 第 ${n} 行 · 推荐理由`, `Recommended reading · Row ${n} · Why recommended`);
    }
  }
  const knowledgeMatch = field.match(/^knowledge\[([^\]]+)\]\.(question|referenceAnswer)$/);
  if (knowledgeMatch) {
    const code = knowledgeMatch[1];
    return knowledgeMatch[2] === 'question'
      ? L(locale, `知识测试 ${code} · 题目`, `Knowledge test ${code} · Question`)
      : L(locale, `知识测试 ${code} · 参考答案`, `Knowledge test ${code} · Reference answer`);
  }
  return field;
}

export function issueReasonText(locale: string, issue: CourseIssue, course?: IssueFormatCourse): string {
  if (issue.code === 'BEYOND_VIDEO_LENGTH' && course) {
    const lesson =
      course.lessons.find((item) => item.id === issue.lessonId) ??
      (issue.lessonCode ? course.lessons.find((item) => item.code === issue.lessonCode) : undefined);
    const loc = issue.language ? lesson?.localizations.find((item) => item.language === issue.language) : undefined;
    const maxSeconds = loc?.videoDurationSeconds;
    let enteredSeconds: number | null | undefined;
    if (lesson) {
      if (issue.field.startsWith('videoLearningPoints[')) {
        const key = issue.rowKey ?? issue.field.match(/^videoLearningPoints\[([^\]]+)\]\.timeSeconds$/)?.[1];
        const videoPoints = lesson.learningPoints.filter(
          (point) => point.source === 'VIDEO' && (!issue.language || point.language === issue.language),
        );
        let point = key ? videoPoints.find((item) => item.code === key) : undefined;
        if (!point && key && /^#(\d+)$/.test(key)) {
          point = videoPoints[Number(key.slice(1)) - 1];
        }
        enteredSeconds = point?.timeSeconds;
      } else if (issue.field.startsWith('triggers[')) {
        const indexText = issue.field.match(/^triggers\[(\d+)\]\.timeSeconds$/)?.[1] ?? issue.rowKey;
        const index = indexText !== undefined ? Number(indexText) : NaN;
        if (Number.isInteger(index) && index >= 0) {
          const triggers = (lesson.triggers ?? []).filter(
            (trigger) => !issue.language || trigger.language === issue.language,
          );
          enteredSeconds = triggers[index]?.timeSeconds;
        }
      }
    }
    if (
      typeof enteredSeconds === 'number' &&
      Number.isFinite(enteredSeconds) &&
      typeof maxSeconds === 'number' &&
      Number.isFinite(maxSeconds)
    ) {
      const entered = fmtClock(enteredSeconds);
      const max = fmtClock(maxSeconds);
      return L(locale, `时间填了 ${entered}，视频只有 ${max}`, `Entered ${entered}, video is ${max}`);
    }
  }
  return issueText(locale, issue);
}

export function formatCourseIssue(
  locale: string,
  issue: CourseIssue,
  options?: { course?: IssueFormatCourse; omitLesson?: boolean },
): string {
  const stepLabel =
    issue.step === 'COURSE_INFORMATION'
      ? L(locale, '课程信息', 'Course Information')
      : issue.step === 'TRIAL'
        ? L(locale, '试看设置', 'Trial')
        : L(locale, '课程内容', 'Course Content');
  const lessonOrStep = options?.omitLesson
    ? null
    : issue.lessonCode
      ? issue.lessonPosition
        ? `${issue.lessonCode} · ${L(locale, `第 ${issue.lessonPosition} 课`, `Lesson ${issue.lessonPosition}`)}`
        : issue.lessonCode
      : stepLabel;
  const language = issue.language ? languageName(locale, issue.language) : null;
  const field = issueFieldLabel(locale, issue);
  const reason = issueReasonText(locale, issue, options?.course);
  const prefix = [lessonOrStep, language, field].filter(Boolean).join(' · ');
  return prefix ? `${prefix}${L(locale, '：', ': ')}${reason}` : reason;
}

export type IssueSpot = {
  /** 步骤：Course Information 和课时里都有叫 `title` 的字段，要按步骤分开。 */
  step?: CourseIssue['step'];
  lessonId?: string | null;
  /** 不传：不限语言；传 null：只要没有语言的（如分类、封面）。 */
  language?: string | null;
  field: string;
};

/** 属于某个位置的服务器提示：字段路径完全一致，课时和语言按需过滤。 */
export function issuesAt(issues: readonly CourseIssue[] | undefined, spot: IssueSpot): CourseIssue[] {
  return (issues ?? []).filter((issue) => {
    if (issue.field !== spot.field) return false;
    if (spot.step !== undefined && issue.step !== spot.step) return false;
    if (spot.lessonId !== undefined && (issue.lessonId ?? null) !== spot.lessonId) return false;
    if (spot.language !== undefined && (issue.language ?? null) !== spot.language) return false;
    return true;
  });
}

/** 同上，但写成一句话（几条用分号连起来）；没有就是 null。 */
export function issueLine(locale: string, issues: readonly CourseIssue[] | undefined, spot: IssueSpot): string | null {
  const found = issuesAt(issues, spot);
  if (found.length === 0) return null;
  return [...new Set(found.map((issue) => issueText(locale, issue)))].join(locale.startsWith('zh') ? '；' : '; ');
}

export function hasIssue(issues: readonly CourseIssue[] | undefined, spot: IssueSpot): boolean {
  return issuesAt(issues, spot).length > 0;
}
