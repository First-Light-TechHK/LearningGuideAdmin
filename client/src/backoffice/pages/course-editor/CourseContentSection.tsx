import { courseCount } from '../../lib/courseCount';
import { ImportTemplateHelp } from './ImportTemplateHelp';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import type { CourseDetail, CourseIssue, Lesson, LessonCompleteness } from '../../contracts/course';
import { boRequest, type ApiFailure } from '../../lib/api';
import { courseErrorText, rowFailure } from '../../lib/courseErrors';
import { questionImportError } from '../../lib/courseImportFeedback';
import { formatCourseIssue, issueLine } from '../../lib/courseIssues';
import { exhibitOrderBody, lessonCreateBody, lessonInfoBody, lessonOrderBody, lessonTextBody, movedIds, readingsBody, timeToSend, triggersBody, understandingImportForm, videoPointsBody, type PointDraft, type ReadingDraft, type TriggerDraft } from '../../lib/courseRequests';
import { t } from '../../lib/i18n/messages';
import { useReportFailure } from './feedback';
import { formatBytes, uploadFileWithProgress } from '../../lib/upload';
import { useMediaLimits } from '../../lib/mediaLimits';
import { UploadProgress } from '../../components/UploadProgress';
import { UnderstandingPanel } from './UnderstandingPanel';
import { ExhibitDrawer } from './ExhibitDrawer';
import { LessonVideoList } from './LessonVideoList';
import type { LessonVideoSegment } from '../../lib/lessonVideoList';
import { TextEditor } from './TextEditor';
import { Chip, Field, IssueText, Modal, TypedTimeInput } from './shared';
import { L, buttonStyle, card, dangerBtn, exhibitTypeLabel, fmtDuration, fmtTimeInput, inputStyle, labelStyle, languageLabel, localizeMissing, primaryBtn, readingTypeLabel, useNarrowLayout } from './shared-utils';
import type { Locale } from '../../lib/i18n/config';
import { serverText } from '../../lib/i18n/serverText';
import { exactLoc, lessonDraftOf, mergeLessonDraft, newLessonDraftRowId, parseLessonDraft, SHARED_LESSON_DRAFT_KEYS, type LessonDraft } from './drafts/lessonDraft';
import { isDirty, sameValue } from './drafts/merge';
import { restoreDraft, useDraftAutosave } from './useDraftPersistence';
import { getDraftStoreVersion, readDraft, removeDraft, subscribeDraftStore, writeDraft, type DraftIdentity } from '../../lib/editorDraftStore';

type UploadResult = { id: string; kind?: string; originalName?: string };

type ExhibitUploadState = {
  index: number;
  total: number;
  fileName: string;
  pct: number;
} | null;

function displayLessonTitle(lesson: Lesson | undefined, language: string): string {
  if (!lesson) return '';
  const exact = exactLoc(lesson, language)?.title?.trim();
  if (exact) return exact;
  const fallback = lesson.localizations?.find((item) => item.title?.trim())?.title?.trim();
  return fallback || lesson.code;
}

function isVideoStudyIssue(issue: CourseIssue): boolean {
  return (
    issue.field === 'video' ||
    issue.field === 'video.duration' ||
    issue.field === 'videoLearningPoints' ||
    issue.field.startsWith('videoLearningPoints[') ||
    issue.field.startsWith('triggers[')
  );
}

function isTextStudyIssue(issue: CourseIssue): boolean {
  return (
    issue.field === 'text' ||
    issue.field === 'textLearningPoints' ||
    issue.field.startsWith('textLearningPoints[')
  );
}

function isStudyPartIssue(issue: CourseIssue): boolean {
  return (
    issue.part === 'STUDY' ||
    (!issue.part &&
      issue.field !== 'title' &&
      issue.field !== 'description' &&
      issue.field !== 'knowledge' &&
      issue.field !== 'application' &&
      !issue.field.startsWith('knowledge[') &&
      !issue.field.startsWith('application.'))
  );
}

function overlaySharedFields(
  target: LessonDraft,
  outgoing: LessonDraft,
  outgoingSnapshot: LessonDraft,
): LessonDraft {
  const next = { ...target };
  for (const key of SHARED_LESSON_DRAFT_KEYS) {
    if (!sameValue(outgoing[key], outgoingSnapshot[key])) {
      (next as Record<string, unknown>)[key] = outgoing[key];
    }
  }
  return next;
}

function hasLanguageSpecificDirty(draft: LessonDraft, server: LessonDraft): boolean {
  return (
    !sameValue(draft.videoLps, server.videoLps) ||
    !sameValue(draft.triggerRows, server.triggerRows) ||
    !sameValue(draft.textHtml, server.textHtml)
  );
}

function beyondVideoLengthHint(locale: string, timeText: string, duration: number | null | undefined): { text: string; neutral: boolean } {
  if (!duration || duration <= 0) return {
    text: L(locale, '视频时长不可用，暂时无法确认允许范围；请重新加载课程详情核对。', 'Video duration is unavailable, so the allowed range cannot be confirmed. Reload the course details to verify it.'),
    neutral: false,
  };
  const parsed = timeToSend(timeText);
  const enteredSeconds = typeof parsed === 'number' ? parsed : null;
  const maxLabel = fmtTimeInput(duration);
  if (enteredSeconds !== null && enteredSeconds > duration) return {
    text: L(locale, `填写了 ${fmtTimeInput(enteredSeconds)}，超出视频时长 ${maxLabel}。`, `Entered ${fmtTimeInput(enteredSeconds)} exceeds the video length of ${maxLabel}.`),
    neutral: false,
  };
  if (enteredSeconds !== null) return {
    text: L(locale, `已保存的值超出视频时长 ${maxLabel}；当前已改为 ${fmtTimeInput(enteredSeconds)}，请点击保存重新校验。`, `Saved value exceeds the video length of ${maxLabel}; changed locally to ${fmtTimeInput(enteredSeconds)}, click Save to re-validate.`),
    neutral: true,
  };
  if (!timeText.trim()) return {
    text: L(locale, `已保存的值超出视频时长 ${maxLabel}；请填写 0:00–${maxLabel} 之间的时间并点击保存。`, `Saved value exceeds the video length of ${maxLabel}; enter a time between 0:00 and ${maxLabel} and click Save.`),
    neutral: true,
  };
  return { text: L(locale, '时间请按 mm:ss 填写，例如 3:15。', 'Enter the time as mm:ss, for example 3:15.'), neutral: false };
}

/**
 * 推荐阅读只有一份列表。服务器保存时把没出现在请求里的行都删掉（别的语言的旧行本应并入这一份），
 * 所以这里要列出全部行，保存时才不会把其他语言的行误删。
 */
export function readingsOf(lesson: Lesson) {
  return lesson.readings;
}

function lessonVideoDuration(localization: ReturnType<typeof exactLoc>): number | null {
  if (!localization?.videoSegments?.length) return localization?.videoDurationSeconds ?? null;
  if (localization.videoSegments.some((segment) => segment.durationSeconds == null)) return null;
  return localization.videoSegments.reduce((sum, segment) => sum + (segment.durationSeconds ?? 0), 0);
}

/**
 * 正文里的一级标题（H1）和服务器盖在它身上的学习点编号（data-lp）。
 * 只用来在编辑器旁边列出标题；标题下有没有正文、标题是不是空的，由服务器的 completeness.issues 判断。
 */
export function parseTextLearningPoints(html: string): Array<{ heading: string; code: string | null }> {
  return [...html.matchAll(/<h1\b([^>]*)>([\s\S]*?)<\/h1>/gi)].map((match) => ({
    heading: match[2].replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ').trim(),
    code: match[1].match(/\bdata-lp\s*=\s*"([^"]*)"/i)?.[1] ?? null,
  }));
}

export function CourseContentSection({
  locale,
  course,
  activeLessonId,
  setActiveLessonId,
  contentLanguage,
  onContentLanguageChange,
  issueFocus,
  onIssueFocused,
  busy,
  setBusy,
  onReload,
  onNotice,
  canEdit,
}: {
  locale: string;
  course: CourseDetail;
  activeLessonId: string;
  setActiveLessonId: (value: string) => void;
  contentLanguage: string;
  onContentLanguageChange?: (language: string) => void;
  issueFocus?: CourseIssue | null;
  onIssueFocused?: () => void;
  busy: boolean;
  setBusy: (value: boolean) => void;
  onReload: () => Promise<CourseDetail | null | void>;
  onNotice: (message: string) => void;
  canEdit: boolean;
}) {
  const [part, setPart] = useState<'study' | 'understanding'>('study');
  const [studyTab, setStudyTab] = useState<'video' | 'text'>('video');
  const reportFailure = useReportFailure();
  const [lessonTitleEn, setLessonTitleEn] = useState('');
  const [lessonTitleZh, setLessonTitleZh] = useState('');
  const [lessonDescEn, setLessonDescEn] = useState('');
  const [lessonDescZh, setLessonDescZh] = useState('');
  // 视频学习点、触发点、阅读：已有的行带服务器给的 id / 编号（保存后行的身份不变），时间保留用户输入的原文。
  const [videoLps, setVideoLps] = useState<PointDraft[]>([]);
  const [triggerRows, setTriggerRows] = useState<TriggerDraft[]>([]);
  const [readingRows, setReadingRows] = useState<ReadingDraft[]>([]);
  // 服务器退回的行级错误（details.row 从 1 起），挂在对应的那一行上。
  const [rowErrors, setRowErrors] = useState<{
    points: Record<number, string>;
    triggers: Record<number, { text: string; field?: 'exhibitId' | 'timeSeconds' }>;
    readings: Record<number, string>;
  }>({ points: {}, triggers: {}, readings: {} });
  const [rowErrorIdentity, setRowErrorIdentity] = useState('');
  // 保存结果就近显示在“保存”按钮旁（长页面顶部提示在底部看不到）。
  const [saveStatus, setSaveStatus] = useState<{ kind: 'saving' | 'saved' | 'error'; text: string; identity: string } | null>(null);
  const [textHtml, setTextHtml] = useState('');
  const [exhibitDrawer, setExhibitDrawer] = useState<'new' | string | null>(null);
  const [importMenuOpen, setImportMenuOpen] = useState(false);
  const [allUnderstandingOpen, setAllUnderstandingOpen] = useState(false);
  const [allReadingsOpen, setAllReadingsOpen] = useState(false);
  const [allImportFile, setAllImportFile] = useState<File | null>(null);
  const [allImportLanguage, setAllImportLanguage] = useState(contentLanguage);
  const [allImportResult, setAllImportResult] = useState<{ added: number; errors: Array<{ row: number; message: string }>; byLesson?: Record<string, number> } | null>(null);
  const [readingImportFile, setReadingImportFile] = useState<File | null>(null);
  const [readingImportResult, setReadingImportResult] = useState<{
    rowsRead: number | null;
    added: number;
    byLesson: Array<{ lessonCode: string; added: number }>;
    errors: Array<{ row: number; message: string }>;
    failure?: string;
  } | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [exhibitUpload, setExhibitUpload] = useState<ExhibitUploadState>(null);
  const [videoList, setVideoList] = useState<{ key: string; segments: LessonVideoSegment[] } | null>(null);
  const [exhibitRefreshNotice, setExhibitRefreshNotice] = useState<{ lessonId: string; course: CourseDetail; text: string } | null>(null);
  const [preserveRowErrorsOnReload, setPreserveRowErrorsOnReload] = useState(false);

  useEffect(() => {
    setExhibitRefreshNotice(null);
  }, [course]);

  const sortedLessons = useMemo(() => [...course.lessons].sort((a, b) => a.sortOrder - b.sortOrder), [course.lessons]);
  const activeLesson = sortedLessons.find((lesson) => lesson.id === activeLessonId) ?? sortedLessons[0];
  const currentDraftIdentity = `${course.id}:${activeLesson?.id ?? ''}:${contentLanguage}`;
  const visibleRowErrors = rowErrorIdentity === currentDraftIdentity
    ? rowErrors
    : { points: {}, triggers: {}, readings: {} };
  const hasVideo = course.learningMode !== 'TEXT_ONLY';
  const hasText = course.learningMode !== 'VIDEO_ONLY';
  const lessonCompleteness = (course.completeness.steps.content.lessons ?? []).find((item) => item.lessonId === activeLesson?.id);

  const focusIssue = issueFocus?.step === 'COURSE_CONTENT' ? issueFocus : null;
  const focusIsLessons = focusIssue?.field === 'lessons';
  const focusIsInfo = Boolean(
    focusIssue &&
      !focusIsLessons &&
      (focusIssue.part === 'LESSON_INFO' || focusIssue.field === 'title' || focusIssue.field === 'description'),
  );
  const focusIsUnderstanding = Boolean(
    focusIssue &&
      !focusIsLessons &&
      !focusIsInfo &&
      (focusIssue.part === 'UNDERSTANDING' || /^(knowledge|application)(\[|\.|$)/.test(focusIssue.field)),
  );
  const focusTargetPart: 'study' | 'understanding' | null =
    !focusIssue || focusIsLessons || focusIsInfo
      ? null
      : focusIsUnderstanding
        ? 'understanding'
        : 'study';
  const focusWantsText = Boolean(
    focusIssue &&
      (focusIssue.field === 'text' ||
        focusIssue.field === 'textLearningPoints' ||
        focusIssue.field.startsWith('textLearningPoints[')),
  );
  const focusWantsVideo = Boolean(
    focusIssue &&
      (focusIssue.field === 'video' ||
        focusIssue.field === 'video.duration' ||
        focusIssue.field === 'videoLearningPoints' ||
        focusIssue.field.startsWith('videoLearningPoints[') ||
        focusIssue.field.startsWith('triggers[')),
  );
  const focusTargetStudyTab: 'video' | 'text' | null =
    focusTargetPart === 'study'
      ? focusWantsText && hasText
        ? 'text'
        : focusWantsVideo && hasVideo
          ? 'video'
          : null
      : null;
  const focusReady = Boolean(
    focusIssue &&
      (focusIsLessons ||
        ((!focusIssue.lessonId || activeLesson?.id === focusIssue.lessonId) &&
          (!focusIssue.language ||
            !course.learningLanguages.includes(focusIssue.language) ||
            contentLanguage === focusIssue.language))),
  );

  const [alignedFocusIssue, setAlignedFocusIssue] = useState<CourseIssue | null>(null);

  // Phase 2: once part, studyTab, lessonId, and contentLanguage have settled, focus the DOM target.
  useEffect(() => {
    if (!focusIssue || !focusReady || alignedFocusIssue !== focusIssue) return;
    if (focusTargetPart && part !== focusTargetPart) return;
    if (focusTargetStudyTab && studyTab !== focusTargetStudyTab) return;
    if (focusTargetPart === 'understanding') return;

    const frame = window.requestAnimationFrame(() => {
      let target: HTMLElement | null = null;
      let textPointTarget: HTMLElement | null = null;
      let textEditorTarget: HTMLElement | null = null;
      if (focusIsLessons) {
        target = document.querySelector<HTMLElement>('[data-testid="add-lesson"]');
      } else {
        const root = document.querySelector<HTMLElement>('[data-testid="content-detail"]');
        if (root) {
          if (focusIsInfo) {
            const isZh = focusIssue.language === 'zh-CN';
            if (focusIssue.field === 'title') {
              target = root.querySelector<HTMLElement>(isZh ? '[data-testid="lesson-title-zh"]' : '[data-testid="lesson-title-en"]');
            } else if (focusIssue.field === 'description') {
              target = root.querySelector<HTMLElement>(isZh ? '[data-testid="lesson-desc-zh"]' : '[data-testid="lesson-desc-en"]');
            }
          } else if (focusIssue.field === 'video' || focusIssue.field === 'video.duration') {
            target =
              root.querySelector<HTMLElement>('[data-testid="video-upload-trigger"]') ??
              root.querySelector<HTMLElement>('[data-testid="video-study-panel"]');
          } else if (focusIssue.field === 'videoLearningPoints') {
            target = root.querySelector<HTMLElement>('[data-testid="add-point"]');
          } else if (focusIssue.field === 'readings') {
            target = root.querySelector<HTMLElement>('[data-testid="add-reading"]');
          } else if (focusIssue.field.startsWith('exhibits[')) {
            const code = focusIssue.rowKey ?? focusIssue.field.match(/^exhibits\[([^\]]+)\]/)?.[1];
            if (code) {
              const row = Array.from(root.querySelectorAll<HTMLElement>('[data-exhibit-code]')).find(
                (element) => element.dataset.exhibitCode === code,
              );
              target = row?.querySelector<HTMLElement>('[data-testid="exhibit-action"]') ?? row ?? null;
            }
          } else if (focusWantsText) {
            const textEditor = root.querySelector<HTMLElement>('[data-testid="text-editor"]');
            const pointCode = focusIssue.rowKey ?? focusIssue.field.match(/\[([^\]]+)\]/)?.[1];
            if (textEditor && pointCode) {
              textPointTarget = Array.from(textEditor.querySelectorAll<HTMLElement>('[data-lp]')).find(
                (heading) => heading.dataset.lp === pointCode,
              ) ?? null;
              textEditorTarget = textEditor;
            }
            target ??=
              textEditor ??
              root.querySelector<HTMLElement>('[data-testid="text-study-panel"]');
          } else {
            const rowKey = focusIssue.rowKey ?? focusIssue.field.match(/\[([^\]]+)\]/)?.[1];
            const specificField = focusIssue.field.match(/\.([^.]+)$/)?.[1];
            if (rowKey !== undefined) {
              const rowSelector = focusIssue.field.startsWith('videoLearningPoints[')
                ? '[data-testid="point-row"][data-issue-row]'
                : focusIssue.field.startsWith('triggers[')
                  ? '[data-testid="trigger-row"][data-issue-row]'
                  : focusIssue.field.startsWith('readings[')
                    ? '[data-testid="reading-row"][data-issue-row]'
                    : '[data-issue-row]';
              const row = Array.from(root.querySelectorAll<HTMLElement>(rowSelector)).find(
                (element) => element.dataset.issueRow === rowKey,
              );
              if (row && specificField) {
                target = row.querySelector<HTMLElement>(`[data-issue-field="${specificField}"]`);
              }
              target ??= row ?? null;
            }
          }
          target ??= root;
        }
      }
      if (textPointTarget && textEditorTarget) {
        textPointTarget.scrollIntoView({ block: 'center', behavior: 'smooth' });
        textEditorTarget.focus({ preventScroll: true });
        const range = document.createRange();
        range.selectNodeContents(textPointTarget);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      } else {
        target?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        target?.focus({ preventScroll: true });
      }
      onIssueFocused?.();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [focusIssue, focusReady, alignedFocusIssue, focusIsLessons, focusIsInfo, focusWantsText, focusTargetPart, focusTargetStudyTab, part, studyTab, onIssueFocused]);

  const [draftSource, setDraftSource] = useState<{
    courseId: string;
    lessonId: string | undefined;
    language: string;
    course: CourseDetail;
    lesson: Lesson | undefined;
    snapshot: LessonDraft;
  } | null>(null);
  const applyDraft = (draft: LessonDraft, options?: { clearRowErrors?: boolean }) => {
    setLessonTitleEn(draft.titleEn);
    setLessonTitleZh(draft.titleZh);
    setLessonDescEn(draft.descEn);
    setLessonDescZh(draft.descZh);
    setVideoLps(draft.videoLps);
    setTriggerRows(draft.triggerRows);
    setReadingRows(draft.readingRows);
    setTextHtml(draft.textHtml);
    if (options?.clearRowErrors !== false) {
      setRowErrors({ points: {}, triggers: {}, readings: {} });
    }
  };
  const serverDraft = lessonDraftOf(activeLesson, contentLanguage);
  // 草稿身份与 6a833b2 一致：课程 + 课时 + 内容语言；只读账号不读不写不提示。
  const draftIdentity: DraftIdentity | null = activeLesson
    ? { courseId: course.id, step: 'study', lessonId: activeLesson.id, language: contentLanguage }
    : null;
  const draftStorageIdentity = canEdit ? draftIdentity : null;
  const [draftRestored, setDraftRestored] = useState(false);
  const [readingConflict, setReadingConflict] = useState(false);
  const [draftServerChanged, setDraftServerChanged] = useState(false);
  const outgoingDraft: LessonDraft = {
    titleEn: lessonTitleEn,
    titleZh: lessonTitleZh,
    descEn: lessonDescEn,
    descZh: lessonDescZh,
    videoLps,
    triggerRows,
    readingRows,
    textHtml,
  };
  const liveDraftRef = useRef<{ identity: string; draft: LessonDraft } | null>(null);
  liveDraftRef.current = {
    identity: `${course.id}:${activeLesson?.id ?? ''}:${contentLanguage}`,
    draft: outgoingDraft,
  };
  if (
    !draftSource ||
    draftSource.courseId !== course.id ||
    draftSource.lessonId !== activeLesson?.id ||
    draftSource.language !== contentLanguage
  ) {
    // 换课程 / 换课时 / 换内容语言：整份从服务器重新取；本地有该身份的未保存草稿就先合并恢复（三路合并）。
    // 同课程同课时切内容语言时，把上一个语言里改过但未保存的共享字段（标题/简介/阅读）一并带过来。
    const sameLessonLanguageSwitch = Boolean(
      draftSource &&
        draftSource.courseId === course.id &&
        draftSource.lessonId === activeLesson?.id &&
        draftSource.language !== contentLanguage,
    );
    let conflict = false;
    const restored = restoreDraft(draftStorageIdentity, serverDraft, {
      parse: parseLessonDraft,
      merge: (current, base, fresh) => mergeLessonDraft(current, base, fresh, () => { conflict = true; }),
      dirty: isDirty,
    });
    const nextValue = sameLessonLanguageSwitch && draftSource
      ? overlaySharedFields(restored.value, outgoingDraft, draftSource.snapshot)
      : restored.value;
    setDraftSource({ courseId: course.id, lessonId: activeLesson?.id, language: contentLanguage, course, lesson: activeLesson, snapshot: serverDraft });
    applyDraft(nextValue);
    setReadingConflict(conflict);
    setDraftRestored(restored.restored);
    setDraftServerChanged(restored.restored && restored.serverChanged);
    if (preserveRowErrorsOnReload) setPreserveRowErrorsOnReload(false);
  } else if (draftSource.course !== course || draftSource.lesson !== activeLesson) {
    // 同一课时被重新载入（保存成功、上传展品、部分保存失败后重载等）：保留用户改过但还没保存的字段，其余跟随服务器。
    const clearRowErrors = !preserveRowErrorsOnReload;
    if (preserveRowErrorsOnReload) setPreserveRowErrorsOnReload(false);
    setDraftSource({ ...draftSource, course, lesson: activeLesson, snapshot: serverDraft });
    applyDraft(mergeLessonDraft(outgoingDraft, draftSource.snapshot, serverDraft, () => setReadingConflict(true)), { clearRowErrors });
  }

  const currentDraft: LessonDraft = {
    titleEn: lessonTitleEn,
    titleZh: lessonTitleZh,
    descEn: lessonDescEn,
    descZh: lessonDescZh,
    videoLps,
    triggerRows,
    readingRows,
    textHtml,
  };
  const draftBase = draftSource?.snapshot ?? serverDraft;
  useDraftAutosave(draftStorageIdentity, currentDraft, draftBase, isDirty);
  // 草稿回到与服务器一致（保存后重载合并 / 用户改回原值）时视为无草稿，恢复提示随之消失。
  const draftDirty = isDirty(currentDraft, draftBase);
  if (draftRestored && !draftDirty) {
    setDraftRestored(false);
    setDraftServerChanged(false);
  }

  const draftStoreVersion = useSyncExternalStore(subscribeDraftStore, getDraftStoreVersion, getDraftStoreVersion);
  const otherDirtyLanguages = useMemo(() => {
    if (draftStoreVersion < 0 || !canEdit || !activeLesson) return [];
    const next: string[] = [];
    for (const language of course.learningLanguages) {
      if (language === contentLanguage) continue;
      const identity: DraftIdentity = {
        courseId: course.id,
        step: 'study',
        lessonId: activeLesson.id,
        language,
      };
      const stored = readDraft(identity, parseLessonDraft);
      if (!stored) continue;
      const otherServer = lessonDraftOf(activeLesson, language);
      const merged = mergeLessonDraft(stored.draft, stored.base, otherServer);
      if (hasLanguageSpecificDirty(merged, otherServer)) next.push(language);
    }
    return next;
  }, [course, activeLesson, contentLanguage, canEdit, draftStoreVersion]);

  const [studyMode, setStudyMode] = useState<boolean | null>(null);
  if (studyMode !== hasVideo) {
    setStudyMode(hasVideo);
    setStudyTab(hasVideo ? 'video' : 'text');
  }

  // Phase 1: align part & studyTab with target focusIssue before Phase 2 runs in useEffect.
  if (!focusIssue && alignedFocusIssue !== null) {
    setAlignedFocusIssue(null);
  } else if (focusIssue && focusReady && alignedFocusIssue !== focusIssue) {
    setAlignedFocusIssue(focusIssue);
    if (focusTargetPart && part !== focusTargetPart) setPart(focusTargetPart);
    if (focusTargetStudyTab && studyTab !== focusTargetStudyTab) setStudyTab(focusTargetStudyTab);
  }

  const [importLanguage, setImportLanguage] = useState(contentLanguage);
  if (importLanguage !== contentLanguage) {
    setImportLanguage(contentLanguage);
    setAllImportLanguage(contentLanguage);
  }

  const selectedLessonId = activeLesson?.id;
  const [uploadLessonId, setUploadLessonId] = useState(selectedLessonId);
  if (uploadLessonId !== selectedLessonId) {
    setUploadLessonId(selectedLessonId);
    setExhibitUpload(null);
  }

  const asLocale = (value: string): Locale => (value.startsWith('zh') ? 'zh-CN' : 'en-GB');
  /** 服务器的导入行错误是 "Row 3 · ..." 的英文句子：行号只写一次，已知句子写成当前语言。 */
  function readingImportErrorText(error: { row: number; message: string }): string {
    const l = asLocale(locale);
    const body = error.message.replace(/^Row\s+\d+\s*·\s*/i, '');
    const row = String(error.row);
    const lesson = body.match(/^Lesson ID (.*) doesn't exist$/);
    if (lesson) return t(l, 'course.ui.readingRowLesson', { row, code: lesson[1] });
    if (/^Type must be/.test(body)) return t(l, 'course.ui.readingRowType', { row });
    return t(l, 'course.ui.readingRowOther', { row, message: serverText(body, l) });
  }

  const textLps = useMemo(() => parseTextLearningPoints(textHtml), [textHtml]);
  const exhibits = activeLesson?.exhibits ?? [];
  // 哪里没填完、缺什么，全部来自服务器（detail.completeness.issues，保存后重新载入）；页面不自己判断。
  const lessonIssues = (course.completeness.issues ?? []).filter((issue) => issue.step === 'COURSE_CONTENT' && issue.lessonId === activeLesson?.id);
  const lessonLine = (field: string, language?: string | null) => issueLine(locale, lessonIssues, { language, field });
  const onReloadVoid = async () => {
    await onReload();
  };

  async function importDocx(file: File): Promise<string | null> {
    setBusy(true);
    const form = new FormData();
    form.append('file', file);
    const result = await boRequest<{ html: string }>(`/api/backoffice/courses/${course.id}/docx`, { method: 'POST', body: form });
    setBusy(false);
    if (!result.success) {
      reportFailure(L(locale, '导入 Word 失败', 'Word import failed'), result);
      return null;
    }
    return result.data.html;
  }

  /** 保存时服务器退回的行错误（details.row 从 1 起）挂到对应的那一行。 */
  function placeRowError(kind: 'points' | 'triggers' | 'readings', failure: Parameters<typeof rowFailure>[1]) {
    const found = rowFailure(locale, failure);
    if (!found) return;
    if (kind === 'triggers') {
      const field = found.code === 'EXHIBIT_NOT_IN_LESSON' ? 'exhibitId' : 'timeSeconds';
      setRowErrors((current) => ({ ...current, triggers: { ...current.triggers, [found.row - 1]: { text: found.text, field } } }));
      return;
    }
    setRowErrors((current) => ({ ...current, [kind]: { ...current[kind], [found.row - 1]: found.text } }));
  }

  /**
   * 保存"学习与探索"：按顺序一项一项存（同一语言的课时信息与正文不能并发写，会互相覆盖），
   * 全部成功后才重新载入一次。中途失败：停下，已输入的行全部保留，错误放在对应的行上，页面顶部写明哪一步失败。
   * 保存后行的 id / 编号（学习点、阅读）记在行上，再次保存时行的身份不变；正文换成服务器盖过章（data-lp）的那份。
   */
  async function saveStudy() {
    if (!activeLesson) return;
    const lessonId = activeLesson.id;
    const targetLanguage = contentLanguage;
    const targetIdentity = `${course.id}:${lessonId}:${targetLanguage}`;
    const base = `/api/backoffice/courses/${course.id}/lessons/${lessonId}`;
    const json = (method: string, body: unknown) => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const sentTitleEn = lessonTitleEn;
    const sentTitleZh = lessonTitleZh;
    const sentDescEn = lessonDescEn;
    const sentDescZh = lessonDescZh;
    const sentTextHtml = textHtml;
    const sentVideoLps = videoLps.map((row) => visibleSegments.length > 1 && !row.videoSegmentId ? { ...row, videoSegmentId: visibleSegments[0].id } : row);
    const sentTriggerRows = triggerRows.map((row) => visibleSegments.length > 1 && !row.videoSegmentId ? { ...row, videoSegmentId: visibleSegments[0].id } : row);
    const sentReadingRows = readingRows;
    const sentDraft: LessonDraft = {
      titleEn: sentTitleEn,
      titleZh: sentTitleZh,
      descEn: sentDescEn,
      descZh: sentDescZh,
      videoLps: sentVideoLps,
      triggerRows: sentTriggerRows,
      readingRows: sentReadingRows,
      textHtml: sentTextHtml,
    };

    setBusy(true);
    setRowErrorIdentity(targetIdentity);
    setSaveStatus({ kind: 'saving', text: L(locale, '保存中…', 'Saving…'), identity: targetIdentity });
    setRowErrors({ points: {}, triggers: {}, readings: {} });

    const savedLabels: string[] = [];
    const savedSnapshotPatch: Partial<LessonDraft> = {};
    const savedSharedPatch: Partial<LessonDraft> = {};
    const targetDraftIdentity: DraftIdentity = { courseId: course.id, step: 'study', lessonId, language: targetLanguage };

    const acknowledgeStoredDraft = (patch: Partial<LessonDraft>) => {
      const stored = readDraft(targetDraftIdentity, parseLessonDraft);
      if (!stored) return;
      let acknowledgedBase = stored.base;
      let acknowledgedDraft = stored.draft;
      const liveTargetDraft = liveDraftRef.current?.identity === targetIdentity ? liveDraftRef.current.draft : null;
      for (const key of Object.keys(patch) as Array<keyof LessonDraft>) {
        const savedValue = patch[key];
        if (savedValue === undefined) continue;
        acknowledgedBase = { ...acknowledgedBase, [key]: savedValue };
        const currentValue = liveTargetDraft?.[key] ?? stored.draft[key];
        acknowledgedDraft = {
          ...acknowledgedDraft,
          [key]: sameValue(currentValue, sentDraft[key]) ? savedValue : currentValue,
        };
      }
      if (!isDirty(acknowledgedDraft, acknowledgedBase)) removeDraft(targetDraftIdentity);
      else writeDraft(targetDraftIdentity, { base: acknowledgedBase, draft: acknowledgedDraft });
    };

    const syncOtherDrafts = (patch: Partial<LessonDraft>) => {
      if (!canEdit || Object.keys(patch).length === 0) return;
      for (const language of course.learningLanguages) {
        if (language === targetLanguage) continue;
        const identity: DraftIdentity = { courseId: course.id, step: 'study', lessonId, language };
        const stored = readDraft(identity, parseLessonDraft);
        if (!stored) continue;
        let nextBase = stored.base;
        let nextDraft = stored.draft;
        for (const key of SHARED_LESSON_DRAFT_KEYS) {
          const nextValue = patch[key];
          if (nextValue === undefined) continue;
          if (key === 'readingRows') {
            const savedRows = nextValue as ReadingDraft[];
            const clean = (row: ReadingDraft): ReadingDraft => {
              const { clientId: _clientId, ...saved } = row;
              return saved;
            };
            const sameContent = (left: ReadingDraft, right: ReadingDraft) =>
              left.type === right.type && left.title === right.title && left.author === right.author && left.whyRecommended === right.whyRecommended;
            const matches = (left: ReadingDraft, right: ReadingDraft) =>
              Boolean((left.id && right.id === left.id) || (left.clientId && right.clientId === left.clientId));
            const priorRows = stored.draft.readingRows;
            const baseRows = stored.base.readingRows;
            const rowsChangedLocally = JSON.stringify(priorRows.map((row) => ({ type: row.type, title: row.title, author: row.author, whyRecommended: row.whyRecommended }))) !==
              JSON.stringify(baseRows.map((row) => ({ type: row.type, title: row.title, author: row.author, whyRecommended: row.whyRecommended })));
            const cleanSavedRows = savedRows.map(clean);
            nextBase = { ...nextBase, readingRows: cleanSavedRows };
            if (!rowsChangedLocally) {
              nextDraft = { ...nextDraft, readingRows: cleanSavedRows };
            } else {
              const rebasedRows = priorRows.flatMap((local) => {
                const saved = savedRows.find((row) => matches(local, row));
                if (!saved) {
                  const base = baseRows.find((row) => matches(local, row));
                  return base && sameContent(local, base) ? [] : [local];
                }
                const base = baseRows.find((row) => matches(local, row));
                const changedLocally = base ? !sameContent(local, base) : !sameContent(local, saved);
                return [changedLocally ? { ...local, id: saved.id, clientId: undefined } : clean(saved)];
              });
              for (const saved of savedRows) {
                if (priorRows.some((local) => matches(local, saved))) continue;
                if (baseRows.some((row) => matches(row, saved))) continue;
                rebasedRows.push(clean(saved));
              }
              nextDraft = { ...nextDraft, readingRows: rebasedRows };
            }
            continue;
          }
          const changedLocally = JSON.stringify(stored.draft[key]) !== JSON.stringify(stored.base[key]);
          nextBase = { ...nextBase, [key]: nextValue };
          if (!changedLocally) nextDraft = { ...nextDraft, [key]: nextValue };
        }
        if (!isDirty(nextDraft, nextBase)) removeDraft(identity);
        else writeDraft(identity, { base: nextBase, draft: nextDraft });
      }
    };

    const fail = async (action: string, failure: Parameters<typeof reportFailure>[1]) => {
      const reason = courseErrorText(locale, failure);
      const message = savedLabels.length > 0
        ? L(
            locale,
            `部分已保存（已保存：${savedLabels.join('、')}）；${action}：${reason}`,
            `Partially saved (${savedLabels.join(', ')}); ${action}: ${reason}`,
          )
        : `${action}: ${reason}`;
      setSaveStatus({ kind: 'error', text: message, identity: targetIdentity });
      if (Object.keys(savedSnapshotPatch).length > 0) {
        acknowledgeStoredDraft(savedSnapshotPatch);
        setDraftSource((current) =>
          current && current.lessonId === lessonId && current.language === targetLanguage
            ? { ...current, snapshot: { ...current.snapshot, ...savedSnapshotPatch } }
            : current,
        );
        syncOtherDrafts(savedSharedPatch);
        setPreserveRowErrorsOnReload(true);
        await onReload();
      }
      if (liveDraftRef.current?.identity === targetIdentity) reportFailure(action, failure);
      setBusy(false);
    };

    const infoAction = L(locale, '课时信息保存失败', 'Lesson info could not be saved');
    const enInfo = await boRequest<CourseDetail>(base, json('PUT', lessonInfoBody('en-GB', sentTitleEn, sentDescEn)));
    if (!enInfo.success) return fail(infoAction, enInfo);
    savedSnapshotPatch.titleEn = sentTitleEn;
    savedSnapshotPatch.descEn = sentDescEn;
    savedSharedPatch.titleEn = sentTitleEn;
    savedSharedPatch.descEn = sentDescEn;

    const zhInfo = await boRequest<CourseDetail>(base, json('PUT', lessonInfoBody('zh-CN', sentTitleZh, sentDescZh)));
    if (!zhInfo.success) {
      savedLabels.push(L(locale, '英文课时信息', 'English lesson info'));
      return fail(infoAction, zhInfo);
    }
    savedSnapshotPatch.titleZh = sentTitleZh;
    savedSnapshotPatch.descZh = sentDescZh;
    savedSharedPatch.titleZh = sentTitleZh;
    savedSharedPatch.descZh = sentDescZh;
    savedLabels.push(L(locale, '课时信息', 'Lesson info'));
    syncOtherDrafts(savedSharedPatch);

    if (hasText) {
      const result = await boRequest<CourseDetail>(base, json('PUT', lessonTextBody(targetLanguage, sentTextHtml)));
      if (!result.success) return fail(L(locale, '正文保存失败', 'Text could not be saved'), result);
      // 服务器给每个 H1 盖了学习点编号；编辑器此后持有的是这份（再保存时标题改了名字、挪了位置，编号也跟着走）。
      const stamped = exactLoc(result.data.lessons.find((lesson) => lesson.id === lessonId), targetLanguage)?.textHtml;
      if (
        typeof stamped === 'string' &&
        liveDraftRef.current?.identity === targetIdentity &&
        liveDraftRef.current.draft.textHtml === sentTextHtml
      ) setTextHtml(stamped);
      savedSnapshotPatch.textHtml = typeof stamped === 'string' ? stamped : sentTextHtml;
      savedLabels.push(L(locale, '正文', 'Text'));
    }
    if (hasVideo) {
      const points = await boRequest<{ points: Array<{ id: string; code: string }> }>(`${base}/learning-points`, json('PUT', videoPointsBody(targetLanguage, sentVideoLps)));
      if (!points.success) {
        placeRowError('points', points);
        return fail(L(locale, '学习点保存失败', 'Learning points could not be saved'), points);
      }
      // 返回的行与发出的行一一对应：记下 id 和编号。
      const savedPointsWithClientId = sentVideoLps.map((row, index) => ({
        ...row,
        id: points.data.points[index]?.id ?? row.id,
        code: points.data.points[index]?.code ?? row.code,
      }));
      const savedPoints = savedPointsWithClientId.map((row) => {
        const { clientId: _clientId, ...saved } = row;
        return saved;
      });
      if (liveDraftRef.current?.identity === targetIdentity) {
        const currentRows = liveDraftRef.current.draft.videoLps;
        setVideoLps(currentRows.map((row, index) => {
          const sentIndex = row.id
            ? sentVideoLps.findIndex((sent) => sent.id === row.id)
            : row.clientId
              ? sentVideoLps.findIndex((sent) => sent.clientId === row.clientId)
              : currentRows.length === sentVideoLps.length ? index : -1;
          const saved = sentIndex >= 0 ? savedPointsWithClientId[sentIndex] : undefined;
          if (!saved) return row;
          const { clientId: _clientId, ...cleanRow } = row;
          return { ...cleanRow, id: row.id ?? saved.id, code: row.code ?? saved.code };
        }));
      }
      savedSnapshotPatch.videoLps = savedPoints;
      savedLabels.push(L(locale, '视频学习点', 'Video learning points'));

      const triggers = await boRequest(`${base}/triggers`, json('PUT', triggersBody(targetLanguage, sentTriggerRows)));
      if (!triggers.success) {
        placeRowError('triggers', triggers);
        return fail(L(locale, '触发点保存失败', 'Triggers could not be saved'), triggers);
      }
      savedSnapshotPatch.triggerRows = sentTriggerRows;
      savedLabels.push(L(locale, '展品触发点', 'Exhibit triggers'));
    }
    const readings = await boRequest<{ readings: Array<{ id: string }> }>(`${base}/readings`, json('PUT', { ...readingsBody(sentReadingRows), expectedVersion: activeLesson.readingListVersion }));
    if (!readings.success) {
      placeRowError('readings', readings);
      return fail(L(locale, '阅读保存失败', 'Readings could not be saved'), readings);
    }
    // 返回的行与发出的行一一对应：记下 id，再次保存时行身份不变（重载不再整份覆盖草稿后靠这里保持）。
    const savedReadingRowsWithClientId = sentReadingRows.map((row, index) => ({ ...row, id: readings.data.readings[index]?.id ?? row.id }));
    const savedReadingRows = savedReadingRowsWithClientId.map((row) => {
      const { clientId: _clientId, ...saved } = row;
      return saved;
    });
    if (liveDraftRef.current?.identity === targetIdentity) {
      const currentRows = liveDraftRef.current.draft.readingRows;
      setReadingRows(currentRows.map((row, index) => {
        const sentIndex = row.id
          ? sentReadingRows.findIndex((sent) => sent.id === row.id)
          : row.clientId
            ? sentReadingRows.findIndex((sent) => sent.clientId === row.clientId)
            : currentRows.length === sentReadingRows.length ? index : -1;
        const saved = sentIndex >= 0 ? savedReadingRowsWithClientId[sentIndex] : undefined;
        if (!saved) return row;
        const { clientId: _clientId, ...cleanRow } = row;
        return { ...cleanRow, id: row.id ?? saved.id };
      }));
    }
    savedSnapshotPatch.readingRows = savedReadingRows;
    savedSharedPatch.readingRows = savedReadingRowsWithClientId;
    syncOtherDrafts(savedSharedPatch);
    acknowledgeStoredDraft(savedSnapshotPatch);
    setDraftSource((current) =>
      current && current.lessonId === lessonId && current.language === targetLanguage
        ? { ...current, snapshot: { ...current.snapshot, ...savedSnapshotPatch } }
        : current,
    );

    const reloaded = await onReload();
    setBusy(false);
    const time = new Date().toLocaleTimeString(locale.startsWith('zh') ? 'zh-CN' : 'en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
    const langName = languageLabel(locale, targetLanguage);
    const reloadedIssues = reloaded
      ? (reloaded.completeness.issues ?? []).filter((issue) => issue.step === 'COURSE_CONTENT' && issue.lessonId === lessonId)
      : [];
    if (!reloaded) {
      setSaveStatus({
        kind: 'saved',
        text: L(locale, `已保存 ${time}（${langName}）；无法刷新完整性状态`, `Saved ${time} (${langName}); completeness could not be refreshed`),
        identity: targetIdentity,
      });
    } else if (reloadedIssues.length === 0) {
      setSaveStatus({ kind: 'saved', text: L(locale, `已保存 ${time}（${langName}）`, `Saved ${time} (${langName})`), identity: targetIdentity });
    } else {
      const whereParts: string[] = [];
      if (reloadedIssues.some((issue) => issue.language === targetLanguage)) whereParts.push(langName);
      for (const other of reloadedIssues.map((issue) => issue.language).filter((language): language is string => Boolean(language && language !== targetLanguage))) {
        const label = languageLabel(locale, other);
        if (!whereParts.includes(label)) whereParts.push(label);
      }
      if (reloadedIssues.some((issue) => !issue.language)) whereParts.push(L(locale, '通用项', 'shared'));
      const whereText = whereParts.join(locale.startsWith('zh') ? '、' : ', ');
      setSaveStatus({
        kind: 'saved',
        identity: targetIdentity,
        text: L(
          locale,
          `已保存 ${time}（${langName}）· 仍有 ${reloadedIssues.length} 项待处理（${whereText}）`,
          `Saved ${time} (${langName}) · ${reloadedIssues.length} item(s) still need attention (${whereText})`,
        ),
      });
    }
    if (reloaded) onNotice(L(locale, '学习与探索已保存。', 'Study & Exploration saved.'));
  }

  async function batchUploadExhibits(files: FileList | File[] | null) {
    if (!files || !activeLesson) return;
    const list = Array.from(files);
    if (list.length === 0) return;
    setBusy(true);
    const failures: string[] = [];
    let lastApiFailure: ApiFailure | null = null;
    let uploadedCount = 0;
    let refreshFailed = false;
    try {
      for (let index = 0; index < list.length; index++) {
        const file = list[index];
        setExhibitUpload({ index: index + 1, total: list.length, fileName: file.name, pct: 0 });
        const uploaded = await uploadFileWithProgress<UploadResult>(
          `/api/backoffice/courses/${course.id}/media`,
          file,
          (pct) => setExhibitUpload({ index: index + 1, total: list.length, fileName: file.name, pct }),
        );
        if (!uploaded.success) {
          failures.push(`${file.name}（${uploaded.errorMessage ?? uploaded.error}）`);
          continue;
        }
        const type =
          uploaded.data.kind === 'VIDEO' ? 'VIDEO' : uploaded.data.kind === 'MODEL3D' ? 'MODEL3D' : 'IMAGE';
        const created = await boRequest(`/api/backoffice/courses/${course.id}/lessons/${activeLesson.id}/exhibits`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            type,
            mediaAssetId: uploaded.data.id,
            ...(type === 'IMAGE' ? { thumbnailAssetId: uploaded.data.id } : {}),
            localized: {},
          }),
        });
        if (!created.success) {
          lastApiFailure = created;
          failures.push(`${file.name}（${courseErrorText(locale, created)}）`);
          continue;
        }
        uploadedCount += 1;
      }
    } finally {
      setExhibitUpload(null);
      setBusy(false);
    }
    if (uploadedCount > 0) {
      const refreshedCourse = await onReload();
      if (refreshedCourse) {
        setExhibitRefreshNotice(null);
      } else {
        refreshFailed = true;
        setExhibitRefreshNotice({
          lessonId: activeLesson.id,
          course,
          text: L(
            locale,
            `展品已写入（${uploadedCount} 个）。列表尚未刷新；请点击页面上的“重新加载”，不要重复上传。`,
            `${uploadedCount} exhibit${uploadedCount === 1 ? '' : 's'} saved. The list did not refresh; use Reload before making changes. Do not upload these files again.`,
          ),
        });
      }
    }
    if (failures.length > 0) {
      const failureSummary =
        uploadedCount > 0
          ? L(
              locale,
              `已上传 ${uploadedCount}/${list.length} 个展品，失败：${failures.join('；')}`,
              `Uploaded ${uploadedCount}/${list.length} exhibits. Failed: ${failures.join('; ')}`,
            )
          : failures.join(locale.startsWith('zh') ? '；' : '; ');
      reportFailure(
        L(locale, '上传展品失败', 'Exhibit upload failed'),
        lastApiFailure && uploadedCount === 0 && list.length === 1
          ? lastApiFailure
          : {
              success: false,
              data: null,
              error: 'INTERNAL_ERROR',
              message: failureSummary,
            },
      );
    } else if (uploadedCount > 0 && !refreshFailed) {
      onNotice(L(locale, '展品已上传，点击「补全」填写信息。', 'Exhibits uploaded; click Complete to finish details.'));
    }
  }

  async function addLesson() {
    const title = window.prompt(L(locale, '课时标题', 'Lesson title'))?.trim();
    if (!title) return;
    setBusy(true);
    // Lesson ID 由服务器分配，这里只发课时名。
    const result = await boRequest<CourseDetail>(`/api/backoffice/courses/${course.id}/lessons`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(lessonCreateBody(contentLanguage, title)),
    });
    setBusy(false);
    if (result.success) {
      const newest = [...result.data.lessons].sort((a, b) => b.sortOrder - a.sortOrder)[0];
      if (newest) setActiveLessonId(newest.id);
      await onReload();
    } else {
      reportFailure(L(locale, '添加课时失败', 'Could not add lesson'), result);
    }
  }

  async function deleteLesson() {
    if (!activeLesson) return;
    if (!window.confirm(L(locale, '确认移除该课时？下次发布后才会从网站消失。', 'Remove this lesson? It disappears from the website after the next Publish.'))) return;
    setBusy(true);
    const result = await boRequest<CourseDetail>(`/api/backoffice/courses/${course.id}/lessons/${activeLesson.id}`, { method: 'DELETE' });
    setBusy(false);
    if (result.success) {
      setActiveLessonId(result.data.lessons[0]?.id ?? '');
      await onReload();
    } else {
      reportFailure(L(locale, '删除失败', 'Delete failed'), result);
    }
  }

  async function moveLesson(direction: -1 | 1) {
    if (!activeLesson) return;
    // 顺序接口要的是全部课时的新顺序（缺一个就整批拒绝），所以发完整列表。
    const ordered = movedIds(sortedLessons.map((lesson) => lesson.id), activeLesson.id, direction);
    if (!ordered) return;
    setBusy(true);
    const result = await boRequest<CourseDetail>(`/api/backoffice/courses/${course.id}/lessons/reorder`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(lessonOrderBody(ordered)),
    });
    setBusy(false);
    if (result.success) await onReload();
    else reportFailure(L(locale, '排序失败', 'Reorder failed'), result);
  }

  /** 展品排序：把这个展品和相邻的换位置，发本课时全部展品的新顺序。 */
  async function moveExhibit(exhibitId: string, direction: -1 | 1) {
    if (!activeLesson) return;
    const ordered = movedIds(exhibits.map((exhibit) => exhibit.id), exhibitId, direction);
    if (!ordered) return;
    setBusy(true);
    const result = await boRequest(`/api/backoffice/courses/${course.id}/lessons/${activeLesson.id}/exhibits/order`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(exhibitOrderBody(ordered)),
    });
    setBusy(false);
    if (result.success) await onReload();
    else reportFailure(L(locale, '展品排序失败', 'Exhibit reorder failed'), result);
  }

  async function runAllUnderstandingImport() {
    if (!allImportFile) return;
    setImportBusy(true);
    const result = await boRequest<{ added: number; byLesson: Record<string, number>; errors: Array<{ row: number; message: string }> }>(
      `/api/backoffice/courses/${course.id}/understanding/import`,
      { method: 'POST', body: understandingImportForm(allImportFile, allImportLanguage) },
    );
    setImportBusy(false);
    if (result.success) {
      setAllImportResult({ added: result.data.added, byLesson: result.data.byLesson, errors: result.data.errors ?? [] });
      if (result.data.added > 0) await onReload();
    } else {
      setAllImportResult({ added: 0, errors: [{ row: 0, message: courseErrorText(locale, result) }] });
    }
  }

  async function runReadingImport() {
    if (!readingImportFile) return;
    setImportBusy(true);
    const form = new FormData();
    form.append('file', readingImportFile);
    const result = await boRequest<{ rowsRead?: number; added: number; byLesson?: Array<{ lessonCode: string; added: number }>; errors?: Array<{ row: number; message: string }> }>(`/api/backoffice/courses/${course.id}/readings/import`, { method: 'POST', body: form });
    setImportBusy(false);
    if (result.success) {
      setReadingImportResult({ rowsRead: result.data.rowsRead ?? null, added: result.data.added, byLesson: result.data.byLesson ?? [], errors: result.data.errors ?? [] });
      if (result.data.added > 0) await onReload();
    } else {
      // 文件列不对（READING_COLUMNS_INVALID，details.missing 列出缺的列）等：按错误码写，不用服务器的英文句子。
      setReadingImportResult({ rowsRead: null, added: 0, byLesson: [], errors: [], failure: courseErrorText(locale, result) });
    }
  }

  const currentVideoLoc = activeLesson ? exactLoc(activeLesson, contentLanguage) : undefined;
  const mediaLimits = useMediaLimits();
  const videoListKey = `${course.id}:${activeLesson?.id ?? ''}:${contentLanguage}`;
  const visibleSegments = videoList?.key === videoListKey ? videoList.segments : [];
  const currentVideoDuration = visibleSegments.length
    ? visibleSegments.some((segment) => segment.durationSeconds == null)
      ? null
      : visibleSegments.reduce((sum, segment) => sum + (segment.durationSeconds ?? 0), 0)
    : lessonVideoDuration(currentVideoLoc);
  // PRD 12.5.1：Lesson 时长 = 视频时长；Course 时长 = 全部 Lesson 时长之和。

  const lessonTooltip = (
    completeness: LessonCompleteness | undefined,
    filter?: (issue: CourseIssue) => boolean,
  ): string | undefined => {
    if (!completeness) return undefined;
    const issues = (completeness.issues ?? []).filter((issue) => (filter ? filter(issue) : true));
    if (issues.length > 0) {
      return [...new Set(issues.map((issue) => formatCourseIssue(locale, issue, { course, omitLesson: true })))].join(
        locale.startsWith('zh') ? '；' : '; ',
      );
    }
    if (completeness.missing.length > 0 && !filter) {
      return completeness.missing.map((item) => localizeMissing(locale, item)).join(locale.startsWith('zh') ? '；' : '; ');
    }
    return undefined;
  };

  const narrow = useNarrowLayout();
  /** 丢弃本地草稿：删掉存储记录，把当前 section 重置到最新服务器快照（不发任何服务器请求）。 */
  function discardDraft() {
    if (draftIdentity) removeDraft(draftIdentity);
    applyDraft(serverDraft);
    setDraftSource((current) => (current ? { ...current, snapshot: serverDraft } : current));
    setDraftRestored(false);
    setDraftServerChanged(false);
    setReadingConflict(false);
    setSaveStatus(null);
  }

  const titleEnIssue = lessonLine('title', 'en-GB');
  const descEnIssue = lessonLine('description', 'en-GB');
  const titleZhIssue = lessonLine('title', 'zh-CN');
  const descZhIssue = lessonLine('description', 'zh-CN');

  const activeVideoLpCount = activeLesson
    ? activeLesson.learningPoints.filter((point) => point.language === contentLanguage && point.source === 'VIDEO').length
    : 0;
  const activeTextLpCount = activeLesson
    ? activeLesson.learningPoints.filter((point) => point.language === contentLanguage && point.source === 'TEXT').length
    : 0;

  const videoHasIssue = lessonIssues.some((issue) => issue.language === contentLanguage && isVideoStudyIssue(issue));
  const textHasIssue = lessonIssues.some((issue) => issue.language === contentLanguage && isTextStudyIssue(issue));
  const langLabel = languageLabel(locale, contentLanguage);
  const currentSaveStatus = saveStatus?.identity === currentDraftIdentity ? saveStatus : null;
  const shownSaveStatus =
    currentSaveStatus?.kind === 'saving' || currentSaveStatus?.kind === 'error'
      ? currentSaveStatus
      : draftDirty
        ? {
            kind: 'dirty' as const,
            text: L(locale, `当前语言（${langLabel}）有未保存修改`, `Unsaved changes (${langLabel})`),
          }
        : currentSaveStatus;

  return (
    <>
    <div
      data-testid="content-root"
      style={{
        height: '100%',
        minHeight: 0,
        display: 'grid',
        gridTemplateColumns: narrow ? 'minmax(0, 1fr)' : '280px minmax(0, 1fr)',
        gridTemplateRows: narrow ? 'minmax(0, 220px) minmax(0, 1fr)' : 'minmax(0, 1fr)',
        gap: 16,
      }}
    >
      <aside data-testid="content-lessons" data-panel="content-lessons" style={{ ...card, marginTop: 0, padding: 14, overflow: 'auto', minWidth: 0, minHeight: 0 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, gap: 8 }}>
          <h3 className="course-ui-blockTitle">{L(locale, '课时', 'Lessons')}</h3>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" style={{ ...buttonStyle, padding: '4px 8px' }} aria-haspopup="menu" aria-expanded={importMenuOpen} onClick={() => setImportMenuOpen((value) => !value)}>{L(locale, '导入', 'Import')} ▾</button>
            <button type="button" data-testid="add-lesson" style={{ ...buttonStyle, padding: '4px 8px' }} onClick={() => void addLesson()}>+ {L(locale, '添加', 'Add')}</button>
          </div>
        </div>
        {importMenuOpen && (
          <div style={{ marginBottom: 10, border: '1px solid #E8EDF5', borderRadius: 8, overflow: 'hidden' }}>
            <button type="button" style={{ width: '100%', border: 0, background: '#fff', padding: '8px 10px', textAlign: 'left', cursor: 'pointer' }} onClick={() => { setAllUnderstandingOpen(true); setImportMenuOpen(false); }}>{L(locale, '理解测试（全部课时）', 'Understanding (all lessons)')}</button>
            <button type="button" style={{ width: '100%', border: 0, borderTop: '1px solid #EEF1F6', background: '#fff', padding: '8px 10px', textAlign: 'left', cursor: 'pointer' }} onClick={() => { setAllReadingsOpen(true); setImportMenuOpen(false); }}>{L(locale, '推荐阅读（全部课时）', 'Recommended reading (all lessons)')}</button>
          </div>
        )}
        {sortedLessons.map((lesson) => {
          const completeness = (course.completeness.steps.content.lessons ?? []).find((item) => item.lessonId === lesson.id);
          const title = displayLessonTitle(lesson, contentLanguage);
          const lessonLoc = exactLoc(lesson, contentLanguage);
          const videoCount = lesson.learningPoints.filter((point) => point.language === contentLanguage && point.source === 'VIDEO').length;
          const textCount = lesson.learningPoints.filter((point) => point.language === contentLanguage && point.source === 'TEXT').length;
          const lpMeta = course.learningMode === 'TEXT_ONLY'
            ? courseCount(locale, 'textPoints', textCount)
            : course.learningMode === 'VIDEO_ONLY'
              ? courseCount(locale, 'videoPoints', videoCount)
              : `${L(locale, '视频点', 'Video LPs')} ${videoCount} · ${L(locale, '文字点', 'Text LPs')} ${textCount}`;
          const durationMeta = hasVideo ? fmtDuration(lessonVideoDuration(lessonLoc)) : null;
          const meta = part === 'study'
            ? [durationMeta, lpMeta, courseCount(locale, 'exhibits', lesson.exhibits.length)].filter(Boolean).join(' · ')
            : `${courseCount(locale, 'questions', lesson.questions.length)} · ${lesson.applicationTest ? L(locale, '有应用测试', 'App test') : L(locale, '无应用测试', 'no App test')}`;
          return (
            <button key={lesson.id} type="button" title={lessonTooltip(completeness)} onClick={() => setActiveLessonId(lesson.id)} style={{ ...buttonStyle, display: 'block', width: '100%', textAlign: 'left', marginBottom: 6, borderColor: activeLessonId === lesson.id ? '#2B58C8' : '#E8EDF5', background: activeLessonId === lesson.id ? '#F5F8FF' : '#fff' }}>
              <span style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <span style={{ fontWeight: 600 }}>{lesson.sortOrder}. {title}</span>
                <span>{completeness?.studyComplete ? '✓' : '!'}{completeness?.understandingComplete ? '✓' : '!'}</span>
              </span>
              <span style={{ display: 'block', fontSize: 11, color: '#5A6577', marginTop: 2 }}>{meta}</span>
            </button>
          );
        })}
        {sortedLessons.length === 0 && <p style={{ opacity: 0.7, fontSize: 13 }}>{L(locale, '暂无课时。', 'No lessons yet.')}</p>}
      </aside>

      {activeLesson ? (
        <div data-testid="content-detail" data-panel="content-detail" tabIndex={-1} style={{ overflow: 'auto', minWidth: 0, minHeight: 0 }}>
          {readingConflict && (
            <div role="alert" style={{ ...card, padding: 10 }}>
              {L(locale, '同一条阅读在别处也有修改或删除。请核对列表后再保存。', 'A reading was also edited or deleted elsewhere. Review the list before saving.')}
              <button type="button" style={buttonStyle} onClick={() => setReadingConflict(false)}>{L(locale, '使用当前列表', 'Use current list')}</button>
              <button type="button" style={buttonStyle} onClick={() => { setReadingRows(serverDraft.readingRows); setReadingConflict(false); }}>{L(locale, '采用服务器阅读列表', 'Use server readings')}</button>
            </div>
          )}
          {draftRestored && (
            <div
              data-testid="draft-restored"
              role="status"
              aria-live="polite"
              style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', background: '#F3F7FF', border: '1px solid #D6E2F8', borderRadius: 8, padding: '8px 12px', fontSize: 13, marginBottom: 10 }}
            >
              <span>{t(asLocale(locale), 'course.ui.draftRestored')}</span>
              {draftServerChanged && <span data-testid="draft-server-changed" style={{ color: '#5A6577' }}>{t(asLocale(locale), 'course.ui.draftServerChanged')}</span>}
              <button type="button" data-testid="draft-discard" style={{ ...buttonStyle, padding: '4px 10px' }} onClick={discardDraft}>
                {t(asLocale(locale), 'course.ui.draftDiscard')}
              </button>
            </div>
          )}
          <div style={{ ...card, marginTop: 0, padding: 16 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
              <div>
                <h2 className="course-ui-blockTitle">{L(locale, '课时', 'Lesson')} {activeLesson.sortOrder} · {displayLessonTitle(activeLesson, contentLanguage)}</h2>
                <div style={{ fontSize: 12, color: '#5A6577', marginTop: 4 }}>{activeLesson.code} · {activeLesson.id}</div>
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button type="button" title={lessonTooltip(lessonCompleteness, (issue) => issue.part !== 'UNDERSTANDING')} style={{ ...buttonStyle, borderColor: part === 'study' ? '#2B58C8' : '#d9e0ea', color: part === 'study' ? '#2B58C8' : '#25314C', fontWeight: 600 }} onClick={() => setPart('study')}>{L(locale, '学习与探索', 'Study & Exploration')} {lessonCompleteness?.studyComplete ? '✓' : '!'}</button>
                <button type="button" title={lessonTooltip(lessonCompleteness, (issue) => issue.part === 'UNDERSTANDING')} style={{ ...buttonStyle, borderColor: part === 'understanding' ? '#2B58C8' : '#d9e0ea', color: part === 'understanding' ? '#2B58C8' : '#25314C', fontWeight: 600 }} onClick={() => setPart('understanding')}>{L(locale, '理解', 'Understanding')} {lessonCompleteness?.understandingComplete ? '✓' : '!'}</button>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'center', marginTop: 12 }}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                {hasVideo && <Chip tone={currentVideoLoc?.video || currentVideoLoc?.videoSegments?.length ? 'green' : 'grey'}>{L(locale, '视频', 'Video')} {currentVideoLoc?.video || currentVideoLoc?.videoSegments?.length ? '✓' : '—'}</Chip>}
                {hasVideo && <Chip>{fmtDuration(currentVideoDuration)}</Chip>}
                {hasVideo && <Chip>{L(locale, '视频学习点', 'Video LPs')} {activeVideoLpCount}</Chip>}
                {hasText && <Chip>{L(locale, '文字学习点', 'Text LPs')} {activeTextLpCount}</Chip>}
                <Chip>{L(locale, '展品', 'Exhibits')} {activeLesson.exhibits.length}</Chip>
                <Chip>{L(locale, '知识测试', 'Knowledge')} {activeLesson.questions.length}</Chip>
                <Chip>{L(locale, '阅读', 'Reading')} {activeLesson.readings.length}</Chip>
                <Chip tone={activeLesson.applicationTest ? 'green' : 'grey'}>{L(locale, '应用测试', 'Application')} {activeLesson.applicationTest ? '✓' : '—'}</Chip>
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button type="button" style={{ ...buttonStyle, padding: '4px 8px' }} disabled={busy} onClick={() => void moveLesson(-1)}>↑</button>
                <button type="button" style={{ ...buttonStyle, padding: '4px 8px' }} disabled={busy} onClick={() => void moveLesson(1)}>↓</button>
                <button type="button" style={{ ...dangerBtn, padding: '4px 8px' }} disabled={busy} onClick={() => void deleteLesson()}>{L(locale, '移除', 'Remove')}</button>
              </div>
            </div>
          </div>

          <div style={{ ...card, marginTop: 14, padding: 16 }}>
            <h3 style={{ margin: 0, fontSize: 16 }}>{L(locale, '课时信息', 'Lesson info')}</h3>
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 16, marginTop: 10 }}>
              <div>
                <label style={labelStyle}>{L(locale, '英文', 'English')}</label>
                <Field label={L(locale, '课时 ID', 'Lesson ID')} hint={t(locale as Locale, 'course.ui.lessonIdFixed')}><input data-testid="lesson-id" readOnly aria-readonly="true" value={activeLesson.code} style={{ ...inputStyle, background: '#F5F7FA' }} /></Field>
                <Field label={L(locale, '课时标题 *', 'Lesson title *')}><input data-testid="lesson-title-en" value={lessonTitleEn} onChange={(event) => setLessonTitleEn(event.target.value)} aria-invalid={titleEnIssue ? true : undefined} style={{ ...inputStyle, ...(titleEnIssue ? { border: '1px solid #b42318' } : {}) }} /><IssueText>{titleEnIssue}</IssueText></Field>
                <Field label={L(locale, '课时简介 *', 'Lesson description *')}><textarea data-testid="lesson-desc-en" rows={2} value={lessonDescEn} onChange={(event) => setLessonDescEn(event.target.value)} aria-invalid={descEnIssue ? true : undefined} style={{ ...inputStyle, ...(descEnIssue ? { border: '1px solid #b42318' } : {}) }} /><IssueText>{descEnIssue}</IssueText></Field>
              </div>
              <div>
                <label style={labelStyle}>{L(locale, '中文', 'Chinese')}</label>
                <Field label={L(locale, '课时标题 *', 'Lesson title *')}><input data-testid="lesson-title-zh" value={lessonTitleZh} onChange={(event) => setLessonTitleZh(event.target.value)} aria-invalid={titleZhIssue ? true : undefined} style={{ ...inputStyle, ...(titleZhIssue ? { border: '1px solid #b42318' } : {}) }} /><IssueText>{titleZhIssue}</IssueText></Field>
                <Field label={L(locale, '课时简介 *', 'Lesson description *')}><textarea data-testid="lesson-desc-zh" rows={2} value={lessonDescZh} onChange={(event) => setLessonDescZh(event.target.value)} aria-invalid={descZhIssue ? true : undefined} style={{ ...inputStyle, ...(descZhIssue ? { border: '1px solid #b42318' } : {}) }} /><IssueText>{descZhIssue}</IssueText></Field>
              </div>
            </div>
          </div>

          {part === 'study' && (
            <>
              <div style={{ ...card, marginTop: 14, padding: 16 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
                  <div>
                    <h3 style={{ margin: 0, fontSize: 16 }}>{L(locale, '展品', 'Exhibits')}</h3>
                    <p style={{ margin: '6px 0 0', fontSize: 12, opacity: 0.65 }}>{L(locale, '列表顺序就是学生端探索页中该课时的展品顺序。', "The list order is the exhibit order in the learner's Exploration.")}</p>
                    {mediaLimits && (
                      <p style={{ margin: '2px 0 0', fontSize: 12, opacity: 0.65 }}>
                        {L(
                          locale,
                          `单文件上限：图片 ${formatBytes(mediaLimits.imageBytes)} · 视频 ${formatBytes(mediaLimits.videoBytes)} · 3D ${formatBytes(mediaLimits.modelBytes)}`,
                          `Per-file limits: image ${formatBytes(mediaLimits.imageBytes)} · video ${formatBytes(mediaLimits.videoBytes)} · 3D ${formatBytes(mediaLimits.modelBytes)}`,
                        )}
                      </p>
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <span style={{ fontSize: 12, color: '#5A6577' }}>{exhibits.length} {L(locale, '个展品', 'in Exploration')}</span>
                    <label style={{ ...buttonStyle, cursor: busy ? 'not-allowed' : 'pointer' }}>
                      + {L(locale, '批量上传', 'Upload exhibits')}
                      <input
                        type="file"
                        multiple
                        disabled={busy}
                        style={{ display: 'none' }}
                        onChange={(event) => {
                          const selected = Array.from(event.target.files ?? []);
                          event.currentTarget.value = '';
                          if (selected.length > 0) void batchUploadExhibits(selected);
                        }}
                      />
                    </label>
                  </div>
                </div>
                {exhibitUpload && (
                  <UploadProgress
                    tone="active"
                    title={L(
                      locale,
                      `正在上传展品 ${exhibitUpload.index}/${exhibitUpload.total}：${exhibitUpload.fileName}`,
                      `Uploading exhibit ${exhibitUpload.index}/${exhibitUpload.total}: ${exhibitUpload.fileName}`,
                    )}
                    pct={exhibitUpload.pct}
                  />
                )}
                {exhibitRefreshNotice?.course === course && exhibitRefreshNotice.lessonId === activeLesson.id && (
                  <p role="status" data-testid="exhibit-upload-saved" style={{ margin: '8px 0 0', color: '#5A6577', fontSize: 13 }}>
                    {exhibitRefreshNotice.text}
                  </p>
                )}
                <div style={{ marginTop: 10 }}>
                  {exhibits.map((exhibit, exhibitIndex) => {
                    const title = exhibit.localized?.[contentLanguage]?.title || exhibit.localized?.['en-GB']?.title || exhibit.code;
                    // 展品齐不齐由服务器判断（completeness.issues 里 exhibits[E001].* 的各项）。
                    const exhibitIssues = lessonIssues.filter((issue) => issue.field.startsWith(`exhibits[${exhibit.code}].`));
                    const complete = exhibitIssues.length === 0;
                    const missingSummary = exhibitIssues.length > 0
                      ? [...new Set(exhibitIssues.map((issue) => formatCourseIssue(locale, issue, { course, omitLesson: true })))].join(locale.startsWith('zh') ? '；' : '; ')
                      : null;
                    const previewAsset = exhibit.thumbnail ?? (exhibit.type === 'IMAGE' ? exhibit.media : null);
                    return (
                      <div key={exhibit.id} data-testid="exhibit-row" data-exhibit-code={exhibit.code} data-issue-row={exhibit.code} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center', border: `1px solid ${complete ? '#E8EDF5' : '#F5C7A8'}`, borderRadius: 10, padding: 10, marginTop: 8, background: complete ? '#fff' : '#FFF8F2' }}>
                        <div style={{ display: 'flex', gap: 10, alignItems: 'center', minWidth: 0 }}>
                          {previewAsset ? <img src={`/api/backoffice/courses/${course.id}/media/${previewAsset.id}`} alt="" style={{ width: 44, height: 44, objectFit: 'cover', borderRadius: 6 }} /> : <div style={{ width: 44, height: 44, borderRadius: 6, background: '#EEF1F6' }} />}
                          <div style={{ minWidth: 0 }}>
                            <strong>{title}</strong>
                            <div style={{ fontSize: 11, color: '#5A6577' }}>{exhibit.code} · {exhibitTypeLabel(locale, exhibit.type)}</div>
                            <IssueText>{missingSummary}</IssueText>
                          </div>
                        </div>
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                          <button type="button" data-testid="exhibit-up" aria-label={t(locale as Locale, 'course.ui.moveUp')} title={t(locale as Locale, 'course.ui.moveUp')} style={{ ...buttonStyle, padding: '4px 8px' }} disabled={busy || exhibitIndex === 0} onClick={() => void moveExhibit(exhibit.id, -1)}>↑</button>
                          <button type="button" data-testid="exhibit-down" aria-label={t(locale as Locale, 'course.ui.moveDown')} title={t(locale as Locale, 'course.ui.moveDown')} style={{ ...buttonStyle, padding: '4px 8px' }} disabled={busy || exhibitIndex === exhibits.length - 1} onClick={() => void moveExhibit(exhibit.id, 1)}>↓</button>
                          <button type="button" data-testid="exhibit-action" style={buttonStyle} onClick={() => setExhibitDrawer(exhibit.id)}>{complete ? L(locale, '编辑', 'Edit') : L(locale, '补全', 'Complete')}</button>
                        </div>
                      </div>
                    );
                  })}
                  {exhibits.length === 0 && <p style={{ opacity: 0.7, fontSize: 13, marginTop: 10 }}>{L(locale, '暂无展品。', 'No exhibits yet.')}</p>}
                </div>
              </div>

              <div style={{ ...card, marginTop: 14, padding: 16 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', gap: 6 }}>
                    {hasVideo && (
                      <button
                        type="button"
                        data-testid="study-tab-video"
                        aria-pressed={studyTab === 'video'}
                        title={videoHasIssue ? L(locale, '有未完成项', 'Needs attention') : L(locale, '已完成', 'Complete')}
                        style={{ ...buttonStyle, borderColor: studyTab === 'video' ? '#2B58C8' : '#d9e0ea', color: studyTab === 'video' ? '#2B58C8' : '#25314C', fontWeight: 600 }}
                        onClick={() => setStudyTab('video')}
                      >
                        {L(locale, '视频', 'Video')}{' '}
                        <span aria-hidden="true" style={{ color: videoHasIssue ? '#b42318' : '#1E7A3C' }}>
                          {videoHasIssue ? '!' : '✓'}
                        </span>
                      </button>
                    )}
                    {hasText && (
                      <button
                        type="button"
                        data-testid="study-tab-text"
                        aria-pressed={studyTab === 'text'}
                        title={textHasIssue ? L(locale, '有未完成项', 'Needs attention') : L(locale, '已完成', 'Complete')}
                        style={{ ...buttonStyle, borderColor: studyTab === 'text' ? '#2B58C8' : '#d9e0ea', color: studyTab === 'text' ? '#2B58C8' : '#25314C', fontWeight: 600 }}
                        onClick={() => setStudyTab('text')}
                      >
                        {L(locale, '文字', 'Text')}{' '}
                        <span aria-hidden="true" style={{ color: textHasIssue ? '#b42318' : '#1E7A3C' }}>
                          {textHasIssue ? '!' : '✓'}
                        </span>
                      </button>
                    )}
                  </div>
                  {course.learningLanguages.length > 1 ? (
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 12, color: '#5A6577' }}>{L(locale, '内容语言', 'Content language')}</span>
                      {course.learningLanguages.map((lang) => {
                        const active = lang === contentLanguage;
                        const langHasIssue = lessonIssues.some((issue) => issue.language === lang && isStudyPartIssue(issue));
                        const otherDirty = !active && otherDirtyLanguages.includes(lang);
                        return (
                          <button
                            key={lang}
                            type="button"
                            data-testid={`study-lang-${lang}`}
                            aria-pressed={active}
                            data-dirty={otherDirty ? 'true' : undefined}
                            onClick={() => onContentLanguageChange?.(lang)}
                            style={{
                              ...buttonStyle,
                              padding: '4px 10px',
                              fontSize: 12,
                              borderRadius: 999,
                              borderColor: active ? '#2B58C8' : '#d9e0ea',
                              background: active ? '#EEF3FF' : '#fff',
                              color: active ? '#2B58C8' : '#25314C',
                              fontWeight: active ? 600 : 400,
                            }}
                          >
                            {languageLabel(locale, lang)}{' '}
                            <span style={{ color: langHasIssue ? '#b42318' : '#1E7A3C' }}>
                              {langHasIssue ? '!' : '✓'}
                            </span>
                            {otherDirty && (
                              <span
                                data-testid={`study-lang-dirty-${lang}`}
                                title={L(locale, '有未保存草稿', 'Unsaved draft')}
                                aria-label={L(locale, '有未保存草稿', 'Unsaved draft')}
                                style={{ marginLeft: 4, color: '#9A6B00' }}
                              >
                                •
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div style={{ fontSize: 12, color: '#5A6577' }}>{L(locale, '内容语言', 'Content language')} {languageLabel(locale, contentLanguage)}</div>
                  )}
                </div>

                {studyTab === 'video' && hasVideo && (
                  <div data-testid="video-study-panel" data-issue-focus="video" tabIndex={-1} style={{ marginTop: 14 }}>
                    <IssueText>{lessonLine('video', contentLanguage) ?? lessonLine('video.duration', contentLanguage)}</IssueText>
                    <LessonVideoList key={videoListKey} courseId={course.id} lessonId={activeLesson.id}
                      language={contentLanguage} locale={locale} disabled={busy || !canEdit}
                      maxBytes={mediaLimits?.videoBytes} onReload={async () => { await onReload(); }}
                      onChange={(segments) => setVideoList({ key: videoListKey, segments })} />
                    {currentVideoLoc?.video && visibleSegments.length === 0 && <p data-testid="video-legacy-fallback" style={{ fontSize: 12, color: '#5A6577' }}>{currentVideoLoc.video.originalName ?? currentVideoLoc.video.id}</p>}
                    {!currentVideoLoc?.video && !currentVideoLoc?.videoSegments?.length && visibleSegments.length === 0 && <p>{L(locale, '尚未上传视频。', 'No video yet.')}</p>}
                    <div style={{ marginTop: 14 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <strong data-testid="video-learning-points-title" style={{ fontSize: 14 }}>{L(locale, '视频学习点', 'Video learning points')} · {languageLabel(locale, contentLanguage)}</strong>
                        <button type="button" data-testid="add-point" style={buttonStyle} onClick={() => setVideoLps((rows) => [...rows, { clientId: newLessonDraftRowId(), title: '', timeText: '' }])}>+ {L(locale, '添加学习点', 'Add learning point')}</button>
                      </div>
                      <div style={{ fontSize: 12, color: '#5A6577', marginTop: 4 }}>{L(locale, `时间格式 mm:ss；范围 0:00–${currentVideoDuration ? fmtTimeInput(currentVideoDuration) : '时长不可用'}`, `Time format mm:ss; allowed range 0:00–${currentVideoDuration ? fmtTimeInput(currentVideoDuration) : 'video duration unavailable'}`)}</div>
                      <IssueText>{lessonLine('videoLearningPoints', contentLanguage)}</IssueText>
                      {videoLps.map((point, index) => {
                        const rowKey = point.code || `#${index + 1}`;
                        const titleIssue = lessonLine(`videoLearningPoints[${rowKey}].title`, contentLanguage);
                        const timeIssue = lessonLine(`videoLearningPoints[${rowKey}].timeSeconds`, contentLanguage);
                        const rowError = visibleRowErrors.points[index] ?? null;
                        const timeIssueRecord = lessonIssues.find((item) => item.field === `videoLearningPoints[${rowKey}].timeSeconds` && item.language === contentLanguage);
                        const pointDuration = visibleSegments.find((segment) => segment.id === (point.videoSegmentId ?? visibleSegments[0]?.id))?.durationSeconds ?? currentVideoDuration;
                        const beyondHint = timeIssueRecord?.code === 'BEYOND_VIDEO_LENGTH' ? beyondVideoLengthHint(locale, point.timeText, pointDuration) : null;
                        const pointIssueBase = `video-point-${rowKey}-${contentLanguage}`.replace(/[^a-zA-Z0-9_-]/g, '-');
                        const timeErrorText = rowError ?? beyondHint?.text ?? timeIssue;
                        const timeTone = !rowError && beyondHint?.neutral ? 'neutral' : 'error';
                        const timeInvalid = Boolean(rowError || (timeIssue && !beyondHint?.neutral));
                        return (
                          <div key={point.id ?? point.clientId ?? `new-${index}`} data-testid="point-row" data-issue-row={rowKey} style={{ display: 'grid', gridTemplateColumns: '70px minmax(0, 1fr) 110px 40px', gap: 8, marginTop: 8, alignItems: 'center' }}>
                            <span style={{ fontSize: 12, color: '#5A6577' }}>{point.code ?? `${activeLesson.sortOrder}.${index + 1}`}</span>
                            {visibleSegments.length > 1 && <select aria-label={L(locale, '学习点所属视频', 'Learning point video')} value={point.videoSegmentId ?? visibleSegments[0].id} onChange={(event) => setVideoLps((rows) => rows.map((item, i) => i === index ? { ...item, videoSegmentId: event.target.value } : item))} style={{ ...inputStyle, gridColumn: '1 / -1' }}>
                              {visibleSegments.map((segment, index) => <option key={segment.id} value={segment.id}>{index + 1}. {segment.originalName ?? L(locale, '视频', 'Video')}</option>)}
                            </select>}
                            <input data-testid="point-title" data-issue-field="title" value={point.title} onChange={(event) => setVideoLps((rows) => rows.map((item, i) => i === index ? { ...item, title: event.target.value } : item))} placeholder={L(locale, '学习点标题', 'Learning point title')} aria-invalid={titleIssue ? true : undefined} aria-describedby={titleIssue ? `${pointIssueBase}-title-error` : undefined} style={{ ...inputStyle, ...(titleIssue ? { border: '1px solid #b42318' } : {}) }} />
                            <TypedTimeInput testId="point-time" issueField="timeSeconds" text={point.timeText} onText={(text) => setVideoLps((rows) => rows.map((item, i) => i === index ? { ...item, timeText: text } : item))} invalid={timeInvalid} describedBy={timeErrorText ? `${pointIssueBase}-time-error` : undefined} style={inputStyle} />
                            <button type="button" style={{ ...dangerBtn, padding: '6px 8px' }} onClick={() => setVideoLps((rows) => rows.filter((_, i) => i !== index))}>×</button>
                            <div style={{ gridColumn: '1 / -1' }}>
                              <IssueText id={titleIssue ? `${pointIssueBase}-title-error` : undefined}>{titleIssue}</IssueText>
                              <IssueText id={timeErrorText ? `${pointIssueBase}-time-error` : undefined} tone={timeTone}>{timeErrorText}</IssueText>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    <div style={{ marginTop: 16 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <strong style={{ fontSize: 14 }}>{L(locale, '展品触发点', 'Exhibit triggers')}</strong>
                        <button type="button" style={buttonStyle} onClick={() => setTriggerRows((rows) => [...rows, { exhibitId: '', timeText: '' }])}>+ {L(locale, '添加触发点', 'Add trigger')}</button>
                      </div>
                      {triggerRows.map((trigger, index) => {
                        const triggerRowErr = visibleRowErrors.triggers[index] ?? null;
                        const exhibitIssue = lessonLine(`triggers[${index}].exhibitId`, contentLanguage);
                        const timeIssue = lessonLine(`triggers[${index}].timeSeconds`, contentLanguage);
                        const timeIssueRecord = lessonIssues.find((item) => item.field === `triggers[${index}].timeSeconds` && item.language === contentLanguage);
                        const beyondHint = timeIssueRecord?.code === 'BEYOND_VIDEO_LENGTH' ? beyondVideoLengthHint(locale, trigger.timeText, currentVideoDuration) : null;
                        const exhibitErrorText = triggerRowErr?.field === 'exhibitId' ? triggerRowErr.text : exhibitIssue;
                        const timeRowErr = triggerRowErr && triggerRowErr.field !== 'exhibitId' ? triggerRowErr.text : null;
                        const timeErrorText = timeRowErr ?? beyondHint?.text ?? timeIssue;
                        const timeTone = !timeRowErr && beyondHint?.neutral ? 'neutral' : 'error';
                        const timeInvalid = Boolean(timeRowErr || (timeIssue && !beyondHint?.neutral));
                        const triggerIssueBase = `video-trigger-${index}-${contentLanguage}`.replace(/[^a-zA-Z0-9_-]/g, '-');
                        return (
                        <div key={index} data-testid="trigger-row" data-issue-row={String(index)} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 110px 40px', gap: 8, marginTop: 8, alignItems: 'center' }}>
                          {visibleSegments.length > 1 && <select aria-label={L(locale, '触发点所属视频', 'Trigger video')} value={trigger.videoSegmentId ?? visibleSegments[0].id} onChange={(event) => setTriggerRows((rows) => rows.map((item, i) => i === index ? { ...item, videoSegmentId: event.target.value } : item))} style={{ ...inputStyle, gridColumn: '1 / -1' }}>
                              {visibleSegments.map((segment, index) => <option key={segment.id} value={segment.id}>{index + 1}. {segment.originalName ?? L(locale, '视频', 'Video')}</option>)}
                            </select>}
                            <select data-issue-field="exhibitId" aria-invalid={exhibitErrorText ? true : undefined} aria-describedby={exhibitErrorText ? `${triggerIssueBase}-exhibit-error` : undefined} value={trigger.exhibitId} onChange={(event) => setTriggerRows((rows) => rows.map((item, i) => i === index ? { ...item, exhibitId: event.target.value } : item))} style={{ ...inputStyle, ...(exhibitErrorText ? { border: '1px solid #b42318' } : {}) }}>
                            <option value="">{L(locale, '选择展品', 'Choose an exhibit')}</option>
                            {exhibits.map((exhibit) => <option key={exhibit.id} value={exhibit.id}>{exhibit.localized?.[contentLanguage]?.title ?? exhibit.code}</option>)}
                          </select>
                          <TypedTimeInput testId="trigger-time" issueField="timeSeconds" text={trigger.timeText} onText={(text) => setTriggerRows((rows) => rows.map((item, i) => i === index ? { ...item, timeText: text } : item))} invalid={timeInvalid} describedBy={timeErrorText ? `${triggerIssueBase}-time-error` : undefined} style={inputStyle} />
                          <button type="button" style={{ ...dangerBtn, padding: '6px 8px' }} onClick={() => setTriggerRows((rows) => rows.filter((_, i) => i !== index))}>×</button>
                          <div style={{ gridColumn: '1 / -1' }}><IssueText id={exhibitErrorText ? `${triggerIssueBase}-exhibit-error` : undefined}>{exhibitErrorText}</IssueText><IssueText id={timeErrorText ? `${triggerIssueBase}-time-error` : undefined} tone={timeTone}>{timeErrorText}</IssueText></div>
                        </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {studyTab === 'text' && hasText && (
                  <div data-testid="text-study-panel" data-issue-focus="text" tabIndex={-1} style={{ marginTop: 14 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
                      <strong data-testid="text-learning-points-title">{L(locale, '文字学习点', 'Text learning points')} · {languageLabel(locale, contentLanguage)}</strong>
                    </div>
                    <TextEditor
                      locale={locale}
                      value={textHtml}
                      onChange={setTextHtml}
                      exhibits={exhibits}
                      language={contentLanguage}
                      onImportDocx={importDocx}
                      onNotice={onNotice}
                    />
                    <div style={{ marginTop: 12, fontSize: 13 }}>
                      <strong>{L(locale, '学习点识别区', 'Learning points')}</strong>
                      <p style={{ fontSize: 12, color: '#5A6577', marginTop: 4 }}>{L(locale, '仅一级标题识别为学习点；一级标题文本即学习点标题。', 'Only Heading 1 becomes a learning point; its text is the title.')}</p>
                      <IssueText>{lessonLine('text', contentLanguage) ?? lessonLine('textLearningPoints', contentLanguage)}</IssueText>
                      {textLps.map((point, index) => {
                        // 服务器按编号（已保存的）或"#第几个标题"（还没盖章的）报问题。
                        const key = point.code ?? `#${index + 1}`;
                        const issue = lessonLine(`textLearningPoints[${key}].title`, contentLanguage) ?? lessonLine(`textLearningPoints[${key}].body`, contentLanguage);
                        return (
                          <div key={index} data-testid="text-point" style={{ display: 'flex', justifyContent: 'space-between', gap: 8, padding: '6px 8px', border: `1px solid ${issue ? '#F5C7A8' : '#E8EDF5'}`, borderRadius: 6, marginTop: 6 }}>
                            <span style={{ fontSize: 12 }}>
                              <span data-testid="text-point-code">{point.code ?? t(asLocale(locale), 'course.ui.textPointNewShort')}</span> {point.heading || L(locale, '标题文本', 'Heading text')}
                            </span>
                            <span style={{ fontSize: 11, color: issue ? '#b42318' : '#1E7A3C' }}>{issue ?? L(locale, '正常', 'OK')}</span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              <div style={{ ...card, marginTop: 14, padding: 16 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                  <div>
                    <h3 style={{ margin: 0, fontSize: 16 }}>{L(locale, '推荐阅读', 'Recommended reading')}</h3>
                    <p style={{ margin: '6px 0 0', fontSize: 12, opacity: 0.65 }}>{L(locale, '只有英文一份列表；所有学员看到同一份。', 'One English list only; all learners see the same list.')}</p>
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <a data-testid="readings-template" href={`/api/backoffice/courses/${course.id}/readings/template`} style={{ ...buttonStyle, textDecoration: 'none', display: 'inline-block' }}>{t(asLocale(locale), 'course.ui.readingsTemplate')}</a>
                    <ImportTemplateHelp locale={locale} kind="readings" />
                    <button type="button" data-testid="readings-import-open" style={buttonStyle} onClick={() => setAllReadingsOpen(true)}>{L(locale, '导入', 'Import')}</button>
                    <button type="button" data-testid="add-reading" style={buttonStyle} onClick={() => setReadingRows((rows) => [...rows, { clientId: newLessonDraftRowId(), type: 'BOOK', title: '', author: '', whyRecommended: '' }])}>+ {L(locale, '添加阅读', 'Add reading')}</button>
                  </div>
                </div>
                <IssueText>{lessonLine('readings')}</IssueText>
                {readingRows.map((reading, index) => {
                  const cellIssue = (name: string) => lessonLine(`readings[${index}].${name}`);
                  const rowIssue = visibleRowErrors.readings[index] ?? cellIssue('title') ?? cellIssue('type') ?? cellIssue('author') ?? cellIssue('whyRecommended');
                  const invalidField = (name: string) => Boolean(cellIssue(name) || visibleRowErrors.readings[index]);
                  const red = (name: string) => (invalidField(name) ? { border: '1px solid #b42318' } : {});
                  return (
                  <div key={reading.id ?? `new-${index}`} data-testid="reading-row" data-issue-row={String(index)} style={{ display: 'grid', gridTemplateColumns: '110px minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1.4fr) 40px', gap: 8, marginTop: 8, alignItems: 'center' }}>
                    <select data-issue-field="type" aria-invalid={invalidField('type') || undefined} value={reading.type} onChange={(event) => setReadingRows((rows) => rows.map((item, i) => i === index ? { ...item, type: event.target.value } : item))} style={{ ...inputStyle, ...red('type') }}>
                      <option value="BOOK">{readingTypeLabel(locale, 'BOOK')}</option>
                      <option value="ARTICLE">{readingTypeLabel(locale, 'ARTICLE')}</option>
                      <option value="PAPER">{readingTypeLabel(locale, 'PAPER')}</option>
                      <option value="OTHER">{readingTypeLabel(locale, 'OTHER')}</option>
                    </select>
                    <input data-testid="reading-title" data-issue-field="title" aria-invalid={invalidField('title') || undefined} value={reading.title} onChange={(event) => setReadingRows((rows) => rows.map((item, i) => i === index ? { ...item, title: event.target.value } : item))} placeholder={L(locale, '标题', 'Title')} style={{ ...inputStyle, ...red('title') }} />
                    <input data-issue-field="author" aria-invalid={invalidField('author') || undefined} value={reading.author} onChange={(event) => setReadingRows((rows) => rows.map((item, i) => i === index ? { ...item, author: event.target.value } : item))} placeholder={L(locale, '作者', 'Author')} style={{ ...inputStyle, ...red('author') }} />
                    <input data-issue-field="whyRecommended" aria-invalid={invalidField('whyRecommended') || undefined} value={reading.whyRecommended} onChange={(event) => setReadingRows((rows) => rows.map((item, i) => i === index ? { ...item, whyRecommended: event.target.value } : item))} placeholder={L(locale, '推荐理由', 'Why we recommend it')} style={{ ...inputStyle, ...red('whyRecommended') }} />
                    <button type="button" style={{ ...dangerBtn, padding: '6px 8px' }} onClick={() => setReadingRows((rows) => rows.filter((_, i) => i !== index))}>×</button>
                    <div style={{ gridColumn: '1 / -1' }}><IssueText>{rowIssue}</IssueText></div>
                  </div>
                  );
                })}
              </div>

              <div style={{ display: 'flex', gap: 8, marginTop: 18, alignItems: 'center', flexWrap: 'wrap' }}>
                <button type="button" style={primaryBtn} disabled={busy || readingConflict} onClick={() => void saveStudy()}>{L(locale, '保存', 'Save')}</button>
                {shownSaveStatus && (
                  <span
                    role={shownSaveStatus.kind === 'error' ? 'alert' : 'status'}
                    data-testid="content-save-status"
                    data-state={shownSaveStatus.kind}
                    style={{
                      fontSize: 12,
                      color: shownSaveStatus.kind === 'error'
                        ? '#b42318'
                        : shownSaveStatus.kind === 'saved'
                          ? '#0f7b48'
                          : shownSaveStatus.kind === 'dirty'
                            ? '#9A6B00'
                            : '#5A6577',
                    }}
                  >
                    {shownSaveStatus.text}
                  </span>
                )}
                {otherDirtyLanguages.length > 0 && (
                  <span data-testid="content-other-draft-note" style={{ fontSize: 12, color: '#9A6B00' }}>
                    {L(
                      locale,
                      `另：${otherDirtyLanguages.map((language) => languageLabel(locale, language)).join('、')}有未保存草稿，切换后点击保存才会写入服务器`,
                      `Also: ${otherDirtyLanguages.map((language) => languageLabel(locale, language)).join(', ')} has an unsaved draft — switch to it and click Save to persist.`,
                    )}
                  </span>
                )}
              </div>
            </>
          )}

          {part === 'understanding' && (
            <UnderstandingPanel
              locale={locale}
              courseId={course.id}
              key={`${activeLesson.id}:${contentLanguage}`}
              lesson={{ ...activeLesson, ...activeLesson.understandingByLanguage?.[contentLanguage] }}
              language={contentLanguage}
              issues={lessonIssues}
              issueFocus={focusReady ? issueFocus : null}
              onIssueFocused={onIssueFocused}
              busy={busy}
              setBusy={setBusy}
              onSaved={onReloadVoid}
              onNotice={onNotice}
              canEdit={canEdit}
            />
          )}
        </div>
      ) : (
        <div style={{ ...card, marginTop: 0, overflow: 'auto', minWidth: 0, minHeight: 0 }}><p style={{ margin: 0, opacity: 0.7 }}>{L(locale, '添加一个课时开始编辑。', 'Add a lesson to start editing.')}</p></div>
      )}
    </div>

      {exhibitDrawer && activeLesson && (
        <ExhibitDrawer
          locale={locale}
          courseId={course.id}
          lesson={activeLesson}
          exhibit={exhibitDrawer === 'new' ? undefined : exhibits.find((exhibit) => exhibit.id === exhibitDrawer)}
          learningLanguages={course.learningLanguages}
          busy={busy}
          setBusy={setBusy}
          onSaved={onReloadVoid}
          onNotice={onNotice}
          onClose={() => setExhibitDrawer(null)}
        />
      )}

      {allUnderstandingOpen && (
        <Modal title={L(locale, '导入理解题', 'Import Understanding')} onClose={() => { setAllUnderstandingOpen(false); setAllImportFile(null); setAllImportResult(null); }}>
          <p style={{ fontSize: 13, color: '#5A6577' }}>{L(locale, '全部课时 ·', 'All lessons ·')} {languageLabel(locale, allImportLanguage)}</p>
          <Field label={L(locale, '语言', 'Language')}>
            <select value={allImportLanguage} onChange={(event) => setAllImportLanguage(event.target.value)} style={inputStyle}>
              {course.learningLanguages.map((language) => <option key={language} value={language}>{languageLabel(locale, language)}</option>)}
            </select>
          </Field>
          <Field label={L(locale, '上传 .xlsx 或 .csv', 'Upload .xlsx or .csv')}>
            <input type="file" accept=".xlsx,.csv" onChange={(event) => { setAllImportFile(event.target.files?.[0] ?? null); setAllImportResult(null); }} />
          </Field>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
            <button type="button" style={primaryBtn} disabled={!allImportFile || importBusy} onClick={() => void runAllUnderstandingImport()}>{importBusy ? L(locale, '导入中…', 'Importing…') : L(locale, '导入', 'Import')}</button>
            <button type="button" style={buttonStyle} onClick={() => window.open(`/api/backoffice/courses/${course.id}/understanding/template`, '_blank')}>{L(locale, '下载模板', 'Download template')}</button>
            <ImportTemplateHelp locale={locale} kind="questions" />
          </div>
          {allImportResult && (
            <div style={{ marginTop: 12, fontSize: 13 }}>
              <p style={{ fontWeight: 600 }}>{courseCount(locale, 'importedQuestions', allImportResult.added)}</p>
              {allImportResult.byLesson && Object.entries(allImportResult.byLesson).map(([lessonCode, count]) => (
                <p key={lessonCode}>{lessonCode} · {L(locale, '知识测试', 'Knowledge Test')} +{count}</p>
              ))}
              {allImportResult.errors.map((error, index) => (
                <p key={index} style={{ color: '#b42318' }}>{questionImportError(asLocale(locale), error)}</p>
              ))}
              <button type="button" style={primaryBtn} onClick={() => { setAllUnderstandingOpen(false); setAllImportFile(null); setAllImportResult(null); }}>
                {L(locale, '完成', 'Done')}
              </button>
            </div>
          )}
        </Modal>
      )}

      {allReadingsOpen && (
        <Modal title={L(locale, '导入推荐阅读', 'Import recommended reading')} onClose={() => { setAllReadingsOpen(false); setReadingImportFile(null); setReadingImportResult(null); }}>
          <p style={{ fontSize: 13, color: '#5A6577', marginTop: 0 }}>
            {L(locale, '全部课时 · 按表格中的课时 ID 列自动匹配对应课时。', 'All lessons · rows are matched to lessons by the Lesson ID column.')}
          </p>
          <Field label={L(locale, '上传 .xlsx 或 .csv', 'Upload .xlsx or .csv')}>
            <input type="file" accept=".xlsx,.csv" onChange={(event) => { setReadingImportFile(event.target.files?.[0] ?? null); setReadingImportResult(null); }} />
          </Field>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
            <button type="button" style={primaryBtn} disabled={!readingImportFile || importBusy} onClick={() => void runReadingImport()}>{importBusy ? L(locale, '导入中…', 'Importing…') : L(locale, '导入', 'Import')}</button>
            <a data-testid="readings-modal-template" href={`/api/backoffice/courses/${course.id}/readings/template`} style={{ ...buttonStyle, textDecoration: 'none', display: 'inline-block' }}>{t(asLocale(locale), 'course.ui.readingsTemplate')}</a>
            <ImportTemplateHelp locale={locale} kind="readings" />
          </div>
          {readingImportResult && (
            <div style={{ marginTop: 12, fontSize: 13 }}>
              {readingImportResult.failure ? (
                <p data-testid="reading-import-failure" style={{ color: '#b42318' }}>{readingImportResult.failure}</p>
              ) : (
                <>
                  <p data-testid="reading-import-summary" style={{ fontWeight: 600 }}>
                    {t(asLocale(locale), 'course.ui.readingsImportSummary', {
                      rows: courseCount(locale, 'rows', readingImportResult.rowsRead ?? null),
                      readings: courseCount(locale, 'readings', readingImportResult.added),
                    })}
                  </p>
                  {readingImportResult.byLesson.map((item) => (
                    <p key={item.lessonCode}>{t(asLocale(locale), 'course.ui.readingsImportLesson', { code: item.lessonCode, added: String(item.added) })}</p>
                  ))}
                  {readingImportResult.errors.map((error, index) => (
                    <p key={index} data-testid="reading-import-error" style={{ color: '#b42318' }}>{readingImportErrorText(error)}</p>
                  ))}
                </>
              )}
            </div>
          )}
        </Modal>
      )}
    </>
  );
}
