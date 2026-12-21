import { courseText, courseUiLocale } from './i18n/courseText';
import type { CourseDetail, CourseIssue } from '../contracts/course';
import { t } from './i18n/messages';

/**
 * 服务器按字段报告"哪里没填完"（completeness.issues）；页面只负责把它放在对应的位置、写成当前语言。
 * 这里不判断任何完整性，只按字段路径找出属于某个位置的那几条。
 */



function languageName(locale: string, code: string): string {
  const l = courseUiLocale(locale);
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
  const l = courseUiLocale(locale);
  const key = `course.issues.${issue.code}`;
  if (t(l, key) === key) return t(l, 'course.issues.UNKNOWN');
  return t(l, key, { detail: detailOf(issue.message) });
}

export type IssueFormatCourse = Pick<CourseDetail, 'lessons'>;

export function issueFieldLabel(locale: string, issue: Pick<CourseIssue, 'step' | 'part' | 'field' | 'rowKey' | 'exhibitPosition'>): string {
  const { field, step } = issue;
  switch (field) {
    case 'category': return courseText(locale, 'course.issueLabels.category');
    case 'cover': return courseText(locale, 'course.issueLabels.courseCover');
    case 'learningLanguages': return courseText(locale, 'course.issueLabels.learningLanguages');
    case 'title':
      return step === 'COURSE_INFORMATION'
        ? courseText(locale, 'course.issueLabels.courseTitle')
        : courseText(locale, 'course.issueLabels.lessonTitle');
    case 'shortDescription': return courseText(locale, 'course.issueLabels.shortDescription');
    case 'overview': return courseText(locale, 'course.issueLabels.overview');
    case 'learn': return courseText(locale, 'course.issueLabels.whatYoullLearn');
    case 'provides': return courseText(locale, 'course.issueLabels.courseProvides');
    case 'lessons': return courseText(locale, 'course.issueLabels.lessons');
    case 'description': return courseText(locale, 'course.issueLabels.lessonDescription');
    case 'video': return courseText(locale, 'course.issueLabels.video');
    case 'video.duration':
    case 'videoDurationSeconds': return courseText(locale, 'course.issueLabels.videoDuration');
    case 'videoLearningPoints': return courseText(locale, 'course.issueLabels.videoLearningPoints');
    case 'text': return courseText(locale, 'course.issueLabels.textContent');
    case 'textLearningPoints': return courseText(locale, 'course.issueLabels.textLearningPoints');
    case 'readings': return courseText(locale, 'course.issueLabels.recommendedReading');
    case 'knowledge': return courseText(locale, 'course.issueLabels.knowledgeTest');
    case 'application': return courseText(locale, 'course.issueLabels.applicationTest');
    case 'application.scenario': return courseText(locale, 'course.issueLabels.applicationTestQuestion');
    case 'application.referenceAnswer': return courseText(locale, 'course.issueLabels.applicationTestReferenceAnswer');
    case 'trial.lessons': return courseText(locale, 'course.issueLabels.trialLessons');
    case 'trial.cutoff.video': return courseText(locale, 'course.issueLabels.videoTrialCutOff');
    case 'trial.cutoff.text': return courseText(locale, 'course.issueLabels.textTrialCutOff');
  }

  const learnMatch = field.match(/^learn\[(\d+)\]$/);
  if (learnMatch) {
    const n = Number(learnMatch[1]) + 1;
    return courseText(locale, 'course.issueLabels.whatYoullLearnItemItemnumber', { itemNumber: String(n) });
  }
  const providesMatch = field.match(/^provides\[(\d+)\]$/);
  if (providesMatch) {
    const n = Number(providesMatch[1]) + 1;
    return courseText(locale, 'course.issueLabels.courseProvidesItemItemnumber', { itemNumber: String(n) });
  }
  const videoLpMatch = field.match(/^videoLearningPoints\[([^\]]+)\]\.(title|timeSeconds)$/);
  if (videoLpMatch) {
    const code = videoLpMatch[1];
    return videoLpMatch[2] === 'title'
      ? courseText(locale, 'course.issueLabels.videoLearningPointItemcodeTitle', { itemCode: String(code) })
      : courseText(locale, 'course.issueLabels.videoLearningPointItemcodeTime', { itemCode: String(code) });
  }
  const triggerMatch = field.match(/^triggers\[(\d+)\]\.(exhibitId|timeSeconds)$/);
  if (triggerMatch) {
    const n = Number(triggerMatch[1]) + 1;
    return triggerMatch[2] === 'exhibitId'
      ? courseText(locale, 'course.issueLabels.exhibitTriggerRowItemnumberExhibit', { itemNumber: String(n) })
      : courseText(locale, 'course.issueLabels.exhibitTriggerRowItemnumberTime', { itemNumber: String(n) });
  }
  const textLpMatch = field.match(/^textLearningPoints\[([^\]]+)\]\.(title|body)$/);
  if (textLpMatch) {
    const code = textLpMatch[1];
    return textLpMatch[2] === 'title'
      ? courseText(locale, 'course.issueLabels.textLearningPointItemcodeTitle', { itemCode: String(code) })
      : courseText(locale, 'course.issueLabels.textLearningPointItemcodeBody', { itemCode: String(code) });
  }
  const exhibitMatch = field.match(/^exhibits\[([^\]]+)\]\.(type|media|thumbnail|title|description|sourceText)$/);
  if (exhibitMatch) {
    const code = issue.exhibitPosition ?? exhibitMatch[1];
    switch (exhibitMatch[2]) {
      case 'type': return courseText(locale, 'course.issueLabels.exhibitItemcodeMediaType', { itemCode: String(code) });
      case 'media': return courseText(locale, 'course.issueLabels.exhibitItemcodeFile', { itemCode: String(code) });
      case 'thumbnail': return courseText(locale, 'course.issueLabels.exhibitItemcodeThumbnail', { itemCode: String(code) });
      case 'title': return courseText(locale, 'course.issueLabels.exhibitItemcodeTitle', { itemCode: String(code) });
      case 'description': return courseText(locale, 'course.issueLabels.exhibitItemcodeDescription', { itemCode: String(code) });
      case 'sourceText': return courseText(locale, 'course.issueLabels.exhibitItemcodeSource', { itemCode: String(code) });
    }
  }
  const readingMatch = field.match(/^readings\[(\d+)\]\.(type|title|author|whyRecommended)$/);
  if (readingMatch) {
    const n = Number(readingMatch[1]) + 1;
    switch (readingMatch[2]) {
      case 'type': return courseText(locale, 'course.issueLabels.recommendedReadingRowItemnumberType', { itemNumber: String(n) });
      case 'title': return courseText(locale, 'course.issueLabels.recommendedReadingRowItemnumberTitle', { itemNumber: String(n) });
      case 'author': return courseText(locale, 'course.issueLabels.recommendedReadingRowItemnumberAuthor', { itemNumber: String(n) });
      case 'whyRecommended': return courseText(locale, 'course.issueLabels.recommendedReadingRowItemnumberWhy', { itemNumber: String(n) });
    }
  }
  const knowledgeMatch = field.match(/^knowledge\[([^\]]+)\]\.(question|referenceAnswer)$/);
  if (knowledgeMatch) {
    const code = knowledgeMatch[1];
    return knowledgeMatch[2] === 'question'
      ? courseText(locale, 'course.issueLabels.knowledgeTestItemcodeQuestion', { itemCode: String(code) })
      : courseText(locale, 'course.issueLabels.knowledgeTestItemcodeReferenceAnswer', { itemCode: String(code) });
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
      return courseText(locale, 'course.issueLabels.enteredEnteredtimeVideoVideoduration', { enteredTime: String(entered), videoDuration: String(max) });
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
      ? courseText(locale, 'course.issueLabels.courseInformation')
      : issue.step === 'TRIAL'
        ? courseText(locale, 'course.issueLabels.trial')
        : courseText(locale, 'course.issueLabels.courseContent');
  const lessonOrStep = options?.omitLesson
    ? null
    : issue.lessonCode
      ? issue.lessonPosition
        ? `${issue.lessonCode} · ${courseText(locale, 'course.issueLabels.lessonLessonnumber', { lessonNumber: String(issue.lessonPosition) })}`
        : issue.lessonCode
      : stepLabel;
  const language = issue.language ? languageName(locale, issue.language) : null;
  // Location keys must continue to match the stored exhibit ID, including legacy imports.
  // A live editor uses the current lesson order. Preview may have only a completeness issue.
  let exhibitPosition = issue.exhibitPosition;
  if (options?.course && issue.field.startsWith('exhibits[')) {
    const key = issue.rowKey ?? issue.field.match(/^exhibits\[([^\]]+)\]/)?.[1];
    const lesson = options.course.lessons.find(item =>
      issue.lessonId ? item.id === issue.lessonId : item.code === issue.lessonCode);
    const index = lesson?.exhibits.findIndex(item => item.code === key) ?? -1;
    if (index >= 0) exhibitPosition = index + 1;
  }
  const field = issueFieldLabel(locale, { ...issue, exhibitPosition });
  const reason = issueReasonText(locale, issue, options?.course);
  const prefix = [lessonOrStep, language, field].filter(Boolean).join(' · ');
  return prefix ? `${prefix}${courseText(locale, 'course.issueLabels.fieldReasonSeparator')}${reason}` : reason;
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
