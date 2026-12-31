import { courseText, courseUiLocale } from '../../lib/i18n/courseText';
import { courseCount } from '../../lib/courseCount';
import { ImportTemplateHelp } from './ImportTemplateHelp';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { CourseDetail, CourseIssue, Lesson, LessonCompleteness } from '../../contracts/course';
import { boRequest, type ApiResult } from '../../lib/api';
import { cachedCustomLessonNumberingEnabled, cachedLessonCodeEditingEnabled } from '../../lib/capabilities';
import { courseErrorText, courseFailureNotice, rowFailure } from '../../lib/courseErrors';
import { questionImportError } from '../../lib/courseImportFeedback';
import { formatCourseIssue, issueLine } from '../../lib/courseIssues';
import { lessonNumberOf, parseLessonNumberInput, sortLessonsByNumber } from '../../lib/courseNumbering';
import { exhibitOrderBody, lessonCreateBody, lessonNumberBody, lessonOrderBody, movedIds, reorderedIds, timeToSend, understandingImportForm, type PointDraft, type ReadingDraft, type TriggerDraft } from '../../lib/courseRequests';
import { t } from '../../lib/i18n/messages';
import { useReportFailure } from './feedback';
import { formatBytes } from '../../lib/upload';
import { useMediaLimits } from '../../lib/mediaLimits';
import { UploadProgress } from '../../components/UploadProgress';
import { UnderstandingPanel } from './UnderstandingPanel';
import { ExhibitDrawer } from './ExhibitDrawer';
import { LessonVideoList } from './LessonVideoList';
import type { LessonVideoSegment } from '../../lib/lessonVideoList';
import { CoursewareSection } from './CoursewareSection';
import { TextEditor, type TextEditorHandle } from './TextEditor';
import { TextLearningPointList } from './TextLearningPointList';
import { Chip, Field, IssueText, Modal, TypedTimeInput } from './shared';
import { buttonStyle, card, dangerBtn, exhibitTypeLabel, fmtDuration, fmtTimeInput, inputStyle, labelStyle, languageLabel, localizeMissing, primaryBtn, readingTypeLabel, useNarrowLayout } from './shared-utils';
import type { Locale } from '../../lib/i18n/config';
import { serverText } from '../../lib/i18n/serverText';
import { exactLoc, newLessonDraftRowId, parseLessonDraft, SHARED_LESSON_DRAFT_KEYS, type LessonDraft } from './drafts/lessonDraft';
import { acceptedDraft, acknowledgeStudy, refreshStudy, resolveStudy, startStudySave, type StudySave, type StudyField, type StudyResult } from './drafts/studySave';
import { mayAdvanceStudy, needsRowIds, readStudy, type RevisionRecheck, type StudyHead } from './drafts/studyReadback';
import { submitStudy, syncStudyDrafts, syncSharedChoice } from './studyRequest';
import { isDirty, sameValue } from './drafts/merge';
import { useDraftAutosave } from './useDraftPersistence';
import { readDraft, removeDraft, type DraftIdentity } from '../../lib/editorDraftStore';

import { isStudyPartIssue, isVideoStudyIssue, isTextStudyIssue, useContentIssueFocus } from './useContentIssueFocus';
import { useOtherDirtyLanguages } from './useOtherDirtyLanguages';
import { nextStudyCommand, studyOutcome } from './drafts/studyOutcome';
import { savedStudyText } from './studyFeedback';
import { uploadExhibits, type ExhibitUploadState } from './exhibitBatch';

function displayLessonTitle(lesson: Lesson | undefined, language: string): string {
  if (!lesson) return '';
  const exact = exactLoc(lesson, language)?.title?.trim();
  if (exact) return exact;
  const fallback = lesson.localizations?.find((item) => item.title?.trim())?.title?.trim();
  return fallback || lesson.code;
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

function beyondVideoLengthHint(locale: string, timeText: string, duration: number | null | undefined): { text: string; neutral: boolean } {
  if (!duration || duration <= 0) return {
    text: courseText(locale, 'course.content.videoDurationUnavailableSoAllowed'),
    neutral: false,
  };
  const parsed = timeToSend(timeText);
  const enteredSeconds = typeof parsed === 'number' ? parsed : null;
  const maxLabel = fmtTimeInput(duration);
  if (enteredSeconds !== null && enteredSeconds > duration) return {
    text: courseText(locale, 'course.content.enteredTimeExceedsVideo', { enteredTime: String(fmtTimeInput(enteredSeconds)), videoDuration: String(maxLabel) }),
    neutral: false,
  };
  if (enteredSeconds !== null) return {
    text: courseText(locale, 'course.content.savedTimeAdjusted', { videoDuration: String(maxLabel), enteredTime: String(fmtTimeInput(enteredSeconds)) }),
    neutral: true,
  };
  if (!timeText.trim()) return {
    text: courseText(locale, 'course.content.savedTimeOutOfRange', { videoDuration: String(maxLabel) }),
    neutral: true,
  };
  return { text: courseText(locale, 'course.content.enterTimeAsMmSs'), neutral: false };
}

function lessonVideoDuration(localization: ReturnType<typeof exactLoc>): number | null {
  if (!localization?.videoSegments?.length) return localization?.videoDurationSeconds ?? null;
  if (localization.videoSegments.some((segment) => segment.durationSeconds == null)) return null;
  return localization.videoSegments.reduce((sum, segment) => sum + (segment.durationSeconds ?? 0), 0);
}

function LessonCodeEditor({ locale, code, busy, save }: {
  locale: string;
  code: string;
  busy: boolean;
  save: (value: string) => Promise<string | null>;
}) {
  const [input, setInput] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const label = courseText(locale, 'course.content.lessonId');

  async function submit() {
    if (busy || input === null) return;
    const digits = /^L?([0-9]{1,4})$/i.exec(input.trim())?.[1];
    const number = parseLessonNumberInput(digits);
    if (number === null) {
      setError(courseText(locale, 'course.errors.LESSON_NUMBER_INVALID'));
      return;
    }
    const next = 'L' + String(number).padStart(3, '0');
    const problem = next === code ? null : await save(next);
    setError(problem);
    if (!problem) setInput(null);
  }

  return (
    <Field label={label} hint={courseText(locale, 'course.content.lessonNumberPrompt')}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <input data-testid="lesson-id" aria-label={label} value={input ?? code} disabled={busy}
          onChange={event => { setInput(event.target.value); setError(null); }}
          aria-invalid={error ? true : undefined} style={{ ...inputStyle, minWidth: 0 }} />
        <button type="button" data-testid="save-lesson-code" style={{ ...buttonStyle, flexShrink: 0 }}
          disabled={busy || input === null || input === code} onClick={() => void submit()}>
          {courseText(locale, 'course.content.saveLessonNumber')}
        </button>
      </div>
      {error && <div role="alert" style={{ color: '#b42318' }}>{error}</div>}
    </Field>
  );
}

export function CourseContentSection({
  locale,
  course,
  activeLessonId,
  setActiveLessonId,
  contentLanguage,
  issueFocus,
  onIssueFocused,
  studyHead,
  beginContentWrite,
  onStudySaved,
  busy: pageBusy,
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
  issueFocus?: CourseIssue | null;
  onIssueFocused?: () => void;
  studyHead: StudyHead | null;
  beginContentWrite: (identity: string, requestId?: string) => {
    isCurrent: () => boolean;
    acknowledge: (revision: number) => void;
    finish: (refreshed: boolean) => void;
  };
  onStudySaved: (command: StudySave, result: StudyResult) => void;
  busy: boolean;
  setBusy: (value: boolean) => void;
  onReload: (recheck?: RevisionRecheck) => Promise<CourseDetail | null | void>;
  onNotice: (message: string) => void;
  canEdit: boolean;
}) {
  const [part, setPart] = useState<'study' | 'understanding'>('study');
  const [studyTab, setStudyTab] = useState<'video' | 'text'>('video');
  const customNumbering = cachedCustomLessonNumberingEnabled();
  const canChangeCode = canEdit && !customNumbering && cachedLessonCodeEditingEnabled() && course.revision != null;
  const reportFailure = useReportFailure();
  const pendingTitle = useRef<{ courseId: string; language: string; title: string } | null>(null);
  const [lessonNumberInput, setLessonNumberInput] = useState('');
  const [lessonNumberError, setLessonNumberError] = useState<string | null>(null);
  const [lessonNumberFor, setLessonNumberFor] = useState('');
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
    triggers: Record<number, { text: string; field?: 'exhibitId' | 'timeSeconds' | 'endTimeSeconds' }>;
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
  // 课时列表拖拽排序：被拖起的课时 id（ref 供 drop 立即读取）与高亮的目标行。
  const dragLessonRef = useRef<string | null>(null);
  const [dragLessonId, setDragLessonId] = useState<string | null>(null);
  const [dropLessonId, setDropLessonId] = useState<string | null>(null);

  if (exhibitRefreshNotice && exhibitRefreshNotice.course !== course) setExhibitRefreshNotice(null);

  const sortedLessons = useMemo(
    () => (customNumbering ? sortLessonsByNumber(course.lessons) : [...course.lessons].sort((a, b) => a.sortOrder - b.sortOrder)),
    [course.lessons, customNumbering],
  );
  const activeLesson = sortedLessons.find((lesson) => lesson.id === activeLessonId) ?? sortedLessons[0];
  const activeLessonNumber = activeLesson
    ? (customNumbering ? lessonNumberOf(activeLesson) : activeLesson.sortOrder)
    : 0;
  const lessonNumberKey = `${course.id}:${activeLesson?.id ?? ''}:${activeLessonNumber}`;
  if (lessonNumberFor !== lessonNumberKey) {
    setLessonNumberFor(lessonNumberKey);
    setLessonNumberInput(activeLesson ? String(activeLessonNumber) : '');
    setLessonNumberError(null);
  }
  const currentDraftIdentity = `${course.id}:${activeLesson?.id ?? ''}:${contentLanguage}`;
  const visibleRowErrors = rowErrorIdentity === currentDraftIdentity
    ? rowErrors
    : { points: {}, triggers: {}, readings: {} };
  const hasVideo = course.learningMode !== 'TEXT_ONLY';
  const hasText = course.learningMode !== 'VIDEO_ONLY';
  const lessonCompleteness = (course.completeness.steps.content.lessons ?? []).find((item) => item.lessonId === activeLesson?.id);

  const [draftSource, setDraftSource] = useState<{
    courseId: string;
    lessonId: string | undefined;
    language: string;
    course: CourseDetail;
    lesson: Lesson | undefined;
    snapshot: LessonDraft;
    revision: number;
    readingVersion?: string;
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
  // A readback identifies neither generated row IDs nor edits made since
  // submission. In those cases merge it after applying the receipt first.
  const [awaitingReceipt, setAwaitingReceipt] = useState<{
    course: CourseDetail;
    identity: string;
    command: StudySave;
  } | null>(null);
  const pending = awaitingReceipt?.course.id === course.id ? awaitingReceipt : null;
  const pendingRows = pending && needsRowIds(pending.command) ? pending : null;
  const deferRead = pending && (draftSource?.revision ?? 0) <= pending.command.revision &&
    !mayAdvanceStudy(pending.command, outgoingDraft, course, activeLesson, contentLanguage);
  const studyCourse = deferRead && pending ? pending.course : course;
  const retryRows = pendingRows?.identity === currentDraftIdentity ? pendingRows.command : null;
  const studyLesson = studyCourse.lessons.find(lesson => lesson.id === activeLesson?.id);
  const { draft: serverDraft, revision, readingVersion } = readStudy(studyCourse, studyLesson, contentLanguage, studyHead);
  // 草稿身份与 6a833b2 一致：课程 + 课时 + 内容语言；只读账号不读不写不提示。
  const draftIdentity: DraftIdentity | null = activeLesson
    ? { courseId: course.id, step: 'study', lessonId: activeLesson.id, language: contentLanguage }
    : null;
  const draftStorageIdentity = canEdit ? draftIdentity : null;
  const [draftRestored, setDraftRestored] = useState(false);
  const [conflicts, setConflicts] = useState<StudyField[]>([]);
  const [refreshRequired, setRefreshRequired] = useState<number | null>(null);
  const retry = useRef(new Map<string, StudySave>());
  const [savingRevision, setSavingRevision] = useState<number | null>(null);
  // A readback may confirm r8 while its response is still travelling.
  // Keep the same base single-flight, but allow a new edit based on r8.
  const busy = pageBusy || savingRevision === revision || Boolean(pendingRows && !retryRows);
  if (refreshRequired !== null && revision >= refreshRequired) setRefreshRequired(null);
  const [draftServerChanged, setDraftServerChanged] = useState(false);
  const liveDraftRef = useRef({ identity: currentDraftIdentity, draft: outgoingDraft, base: serverDraft, revision });

  // Only a committed render can advance the draft a late save will acknowledge.
  useLayoutEffect(() => {
    liveDraftRef.current = {
      identity: currentDraftIdentity, draft: outgoingDraft, base: draftSource?.snapshot ?? serverDraft, revision,
    };
  });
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
    const stored = draftStorageIdentity ? readDraft(draftStorageIdentity, parseLessonDraft) : null;
    const restored = stored ? refreshStudy(stored, serverDraft) : { draft: serverDraft, conflicts: [] };
    const nextValue = sameLessonLanguageSwitch && draftSource
      ? overlaySharedFields(restored.draft, outgoingDraft, draftSource.snapshot)
      : restored.draft;
    const nextConflicts = new Set(restored.conflicts);
    if (sameLessonLanguageSwitch) {
      for (const field of SHARED_LESSON_DRAFT_KEYS) {
        if (conflicts.includes(field)) nextConflicts.add(field);
        else if (sameValue(nextValue[field],serverDraft[field])) nextConflicts.delete(field);
      }
    }
    setDraftSource({ courseId: course.id, lessonId: activeLesson?.id, language: contentLanguage, course: studyCourse, lesson: studyLesson,
      snapshot: serverDraft, revision, readingVersion });
    applyDraft(nextValue);
    setConflicts([...nextConflicts]);
    setDraftRestored(Boolean(stored && isDirty(nextValue, serverDraft)));
    setDraftServerChanged(Boolean(stored && !sameValue(stored.base, serverDraft)));
  } else if (draftSource.course !== studyCourse || draftSource.lesson !== studyLesson || revision > draftSource.revision) {
    // The page admits a lower revision only after a matching 412 and fresh GET.
    const refreshed = refreshStudy({draft:outgoingDraft,base:draftSource.snapshot,conflicts},serverDraft);
    setDraftSource({ ...draftSource, course: studyCourse, lesson: studyLesson, snapshot: serverDraft, revision, readingVersion });
    applyDraft(refreshed.draft);
    setConflicts(refreshed.conflicts);
  }

  const currentDraft = outgoingDraft;
  const draftBase = draftSource?.snapshot ?? serverDraft;
  useDraftAutosave(draftStorageIdentity, currentDraft, draftBase, isDirty, 500, conflicts);
  // 草稿回到与服务器一致（保存后重载合并 / 用户改回原值）时视为无草稿，恢复提示随之消失。
  const draftDirty = isDirty(currentDraft, draftBase);
  if (draftRestored && !draftDirty) {
    setDraftRestored(false);
    setDraftServerChanged(false);
  }

  const otherDirtyLanguages = useOtherDirtyLanguages(
    course, canEdit ? activeLesson?.id : undefined, contentLanguage, studyCourse, studyLesson, studyHead,
  );

  const [studyMode, setStudyMode] = useState<boolean | null>(null);
  if (studyMode !== hasVideo) {
    setStudyMode(hasVideo);
    setStudyTab(hasVideo ? 'video' : 'text');
  }

  const focusReady = useContentIssueFocus({
    issueFocus, activeLessonId: activeLesson?.id, languages: course.learningLanguages,
    contentLanguage, hasVideo, hasText, part, setPart, studyTab, setStudyTab, onIssueFocused,
  });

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

  const textEditor = useRef<TextEditorHandle>(null);
  const exhibits = activeLesson?.exhibits ?? [];
  // 哪里没填完、缺什么，全部来自服务器（detail.completeness.issues，保存后重新载入）；页面不自己判断。
  const lessonIssues = (course.completeness.issues ?? []).filter((issue) => issue.step === 'COURSE_CONTENT' && issue.lessonId === activeLesson?.id);
  const lessonLine = (field: string, language?: string | null) => issueLine(locale, lessonIssues, { language, field });
  const onReloadVoid = async () => {
    await onReload();
  };

  async function importDocx(file: File) {
    setBusy(true);
    try {
      const form = new FormData();
      form.append('file', file);
      const result = await boRequest<{ html: string; messages?: { type: string }[] }>(
        `/api/backoffice/courses/${course.id}/docx`, { method: 'POST', body: form },
      );
      if (!result.success) {
        reportFailure(courseText(locale, 'course.content.wordImportFailed'), result);
        return null;
      }
      return { html: result.data.html, hasWarnings: Boolean(result.data.messages?.length) };
    } finally {
      setBusy(false);
    }
  }

  /** 保存时服务器退回的行错误（details.row 从 1 起）挂到对应的那一行。 */
  function placeRowError(kind: 'points' | 'triggers' | 'readings', failure: Parameters<typeof rowFailure>[1]) {
    const found = rowFailure(locale, failure);
    if (!found) return;
    if (kind === 'triggers') {
      const field = found.code === 'EXHIBIT_NOT_IN_LESSON' ? 'exhibitId' : String(failure.details?.field ?? '').endsWith('endTimeSeconds') ? 'endTimeSeconds' : 'timeSeconds';
      setRowErrors((current) => ({ ...current, triggers: { ...current.triggers, [found.row - 1]: { text: found.text, field } } }));
      return;
    }
    setRowErrors((current) => ({ ...current, [kind]: { ...current[kind], [found.row - 1]: found.text } }));
  }

  function chooseValue(field: StudyField, choice: 'local' | 'remote', expected: number) {
    const next = resolveStudy({draft:currentDraft,base:draftBase,conflicts},liveDraftRef.current.revision,expected,field,choice);
    if (!next || refreshRequired !== null) return;
    if (draftStorageIdentity && SHARED_LESSON_DRAFT_KEYS.some(key => key === field)) {
      syncSharedChoice(draftStorageIdentity, course.learningLanguages, field, next.draft, draftBase);
    }
    applyDraft(next.draft);
    setConflicts(next.conflicts);
    setSaveStatus(null);
  }

  async function saveStudy() {
    if (busy || !activeLesson || !canEdit || (!draftDirty && !retryRows) || conflicts.length || refreshRequired !== null) return;
    const lessonId = activeLesson.id;
    const targetLanguage = contentLanguage;
    const targetIdentity = currentDraftIdentity;
    const candidate = startStudySave({
      courseId: course.id, lessonId, language: targetLanguage, revision,
      readingVersion: draftSource?.readingVersion, hasText, hasVideo,
      defaultSegment: visibleSegments.length > 1 ? visibleSegments[0].id : undefined,
    }, {draft:currentDraft,base:draftBase}, crypto.randomUUID());
    const command = nextStudyCommand(candidate, retry.current.get(targetIdentity), retryRows);
    if (!command) return;
    const requestId = command.body.requestId;
    const { isCurrent, acknowledge, finish } = beginContentWrite(targetIdentity, requestId);
    retry.current.set(targetIdentity,command);
    setAwaitingReceipt({ course: studyCourse, identity: targetIdentity, command });
    setSavingRevision(revision);
    setRowErrorIdentity(targetIdentity);
    setSaveStatus({ kind: 'saving', text: courseText(locale, 'course.content.saving'), identity: targetIdentity });
    setRowErrors({ points: {}, triggers: {}, readings: {} });
    let confirmed: number | undefined;
    try {
      const result = await submitStudy(command);
      if (result.success) acknowledge(result.data.revision);
      const live = liveDraftRef.current;
      const active = live.identity === targetIdentity;
      const local = asLocale(locale);
      if (!isCurrent()) {
        if (retry.current.get(targetIdentity)?.body.requestId === requestId) retry.current.delete(targetIdentity);
        return;
      }
      const outcome = studyOutcome(command, live.revision, result);
      if (outcome.kind !== 'unconfirmed' || !outcome.awaitRows) setAwaitingReceipt(null);
      if (outcome.kind !== 'unconfirmed') retry.current.delete(targetIdentity);
      switch (outcome.kind) {
        case 'ignore':
          setSaveStatus(null);
          return;
        case 'unconfirmed': {
          const action = t(local, 'course.ui.studyUnconfirmed');
          const text = result.success ? action : courseFailureNotice(locale, action, result);
          setSaveStatus({ kind: 'error', text, identity: targetIdentity });
          return;
        }
        case 'refresh':
        case 'recheck': {
          const { latest } = outcome;
          if (outcome.kind === 'refresh') setRefreshRequired(previous => Math.max(previous ?? 0, latest));
          setSaveStatus({ kind: 'error', text: t(local, 'course.ui.studyStale', { revision: latest }), identity: targetIdentity });
          await onReload(outcome.kind === 'recheck'
            ? { requestId, courseId: command.courseId, attempted: command.revision, reported: latest }
            : undefined);
          return;
        }
        case 'rejected': {
          const { failure } = outcome;
          const field = failure.details?.studyField;
          if (active && (field === 'points' || field === 'triggers' || field === 'readings')) placeRowError(field, failure);
          const action = t(local, 'course.ui.studyFailed');
          const text = failure.code === 'REQUEST_ID_REUSED' ? t(local, 'course.ui.studyReused')
            : courseFailureNotice(locale, action, failure);
          setSaveStatus({ kind: 'error', text, identity: targetIdentity });
          if (active) reportFailure(action, failure);
          return;
        }
        case 'confirm':
          onStudySaved(command, outcome.receipt);
          confirmed = outcome.receipt.revision;
          setSaveStatus(null);
          return;
      }
      const { receipt } = outcome;
      onStudySaved(command, receipt);
      const accepted = acceptedDraft(receipt);
      syncStudyDrafts(command, course.learningLanguages, accepted);
      const sameLesson = live.identity.startsWith(`${course.id}:${lessonId}:`);
      if (sameLesson) {
        const next = acknowledgeStudy(live,command.sent,accepted,!active);
        applyDraft(next.draft);
        setDraftSource(current => current && current.courseId === course.id && current.lessonId === lessonId
          ? {...current,snapshot:next.base,revision:receipt.revision,readingVersion:receipt.readingVersion ?? current.readingVersion}
          : current);
      }
      const reloaded = await onReload();
      if (!isCurrent()) return;
      if (reloaded?.id === command.courseId && reloaded.revision === receipt.revision) confirmed = receipt.revision;
      setSaveStatus({
        kind: 'saved', identity: targetIdentity,
        text: savedStudyText(locale, targetLanguage, lessonId, reloaded, new Date()),
      });
      if (reloaded !== null) onNotice(courseText(locale, 'course.content.studyExplorationSaved'));
    } finally {
      finish(confirmed !== undefined);
      if (isCurrent()) setSavingRevision(null);
    }
  }

  async function batchUploadExhibits(files: FileList | File[] | null) {
    if (!files || !activeLesson) return;
    const list = Array.from(files);
    if (list.length === 0) return;
    setBusy(true);
    let summary: Awaited<ReturnType<typeof uploadExhibits>>;
    try {
      summary = await uploadExhibits(course.id, activeLesson.id, list, locale, setExhibitUpload);
    } finally {
      setExhibitUpload(null);
      setBusy(false);
    }
    const { failures, singleFailure, hasStale, uploadedCount } = summary;
    let refreshFailed = false;
    if (uploadedCount > 0) {
      const refreshedCourse = await onReload();
      if (refreshedCourse) {
        setExhibitRefreshNotice(null);
      } else {
        refreshFailed = true;
        setExhibitRefreshNotice({
          lessonId: activeLesson.id,
          course,
          text: courseText(locale, 'course.content.exhibitsSavedListStale', { count: String(uploadedCount), plural: courseUiLocale(locale) === 'zh-CN' || uploadedCount === 1 ? '' : 's' }),
        });
      }
    }
    if (failures.length > 0) {
      const failureSummary =
        uploadedCount > 0
          ? courseText(locale, 'course.content.exhibitsPartiallyUploaded', { count: String(uploadedCount), total: String(list.length), failures: failures.join(courseUiLocale(locale) === 'zh-CN' ? '；' : '; ') })
          : failures.join(locale.startsWith('zh') ? '；' : '; ');
      reportFailure(
        courseText(locale, 'course.content.exhibitUploadFailed'),
        singleFailure ?? { success: false, data: null, error: 'INTERNAL_ERROR', message: failureSummary },
        hasStale,
      );
    } else if (uploadedCount > 0 && !refreshFailed) {
      onNotice(courseText(locale, 'course.content.exhibitsUploadedClickCompleteFinish'));
    }
  }

  async function addLesson() {
    if (busy || !canEdit) return;
    let lessonNumber: number | undefined;
    if (customNumbering) {
      const raw = window.prompt(courseText(locale, 'course.content.lessonNumberPrompt'), '');
      if (raw === null) return;
      const parsed = parseLessonNumberInput(raw);
      if (parsed === null) {
        reportFailure(courseText(locale, 'course.content.couldNotAddLesson'), {
          success: false,
          data: null,
          error: 'INTERNAL_ERROR',
          code: 'LESSON_NUMBER_INVALID',
        });
        return;
      }
      lessonNumber = parsed;
    }
    const previous = pendingTitle.current;
    const initial = previous?.courseId === course.id && previous.language === contentLanguage ? previous.title : '';
    const title = window.prompt(courseText(locale, 'course.content.lessonTitle'), initial)?.trim();
    if (!title) return;
    pendingTitle.current = { courseId: course.id, language: contentLanguage, title };
    setBusy(true);
    try {
      const result = await boRequest<CourseDetail>(`/api/backoffice/courses/${course.id}/lessons`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(lessonCreateBody(contentLanguage, title, lessonNumber)),
      });
      if (!result.success) {
        reportFailure(courseText(locale, 'course.content.couldNotAddLesson'), result);
        return;
      }
      pendingTitle.current = null;
      const newest = customNumbering
        ? result.data.lessons.find((lesson) => lessonNumberOf(lesson) === lessonNumber)
        : [...result.data.lessons].sort((a, b) => b.sortOrder - a.sortOrder)[0];
      if (newest) setActiveLessonId(newest.id);
      await onReload();
    } finally {
      setBusy(false);
    }
  }

  // Dialogs and tabs can close before the request finishes. Keep the
  // revision check with the editor until the new draft is visible.
  async function changeContent<T>(
    action: string,
    request: () => Promise<ApiResult<T>>,
    changed: (data: T) => boolean = () => true,
  ) {
    const write = beginContentWrite(action);
    setBusy(true);
    let verified = false;
    try {
      const result = await request();
      if (result.success) {
        if (changed(result.data)) {
          // A successful mutation (including a nonempty import) advances
          // the draft once. Some endpoints only return row counts.
          if (course.revision != null) write.acknowledge(course.revision + 1);
          verified = Boolean(await onReload());
        } else {
          verified = true;
        }
      } else {
        // A validation error did not commit. An interrupted request may have.
        verified = !!result.status && result.status >= 400 && result.status < 500 &&
          result.status !== 408 && result.status !== 409;
      }
      return result;
    } finally {
      write.finish(verified);
      setBusy(false);
    }
  }

  async function deleteLesson() {
    if (!activeLesson) return;
    if (!window.confirm(courseText(locale, 'course.content.removeLessonDisappearsFromWebsite'))) return;
    const result = await changeContent('delete:' + activeLesson.id, () =>
      boRequest<CourseDetail>(`/api/backoffice/courses/${course.id}/lessons/${activeLesson.id}`, { method: 'DELETE' }));
    if (result.success) {
      setActiveLessonId(result.data.lessons[0]?.id ?? '');
    } else {
      reportFailure(courseText(locale, 'course.content.deleteFailed'), result);
    }
  }

  async function submitLessonOrder(ordered: string[]) {
    // 顺序接口要的是全部课时的新顺序（缺一个就整批拒绝），所以发完整列表。
    // 同顺序且编号已对齐时服务端不升 revision：只有 revision 前进才确认写入并重载，
    // 否则会把编辑器卡在待复核状态。
    const result = await changeContent('lesson-order', () => boRequest<CourseDetail>(`/api/backoffice/courses/${course.id}/lessons/reorder`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(lessonOrderBody(ordered)),
    }), (data) => course.revision == null || (data.revision ?? 0) !== course.revision);
    if (!result.success) reportFailure(courseText(locale, 'course.content.reorderFailed'), result);
    return result;
  }

  async function moveLesson(direction: -1 | 1) {
    if (!activeLesson) return;
    const ordered = movedIds(sortedLessons.map((lesson) => lesson.id), activeLesson.id, direction);
    if (!ordered) return;
    await submitLessonOrder(ordered);
  }

  /** 拖拽排序：把拖起的课时放到目标课时的位置，发完整新顺序；服务器重载后列表与序号按新顺序刷新。 */
  async function dropLessonOn(targetLessonId: string) {
    const draggedId = dragLessonRef.current;
    dragLessonRef.current = null;
    setDragLessonId(null);
    setDropLessonId(null);
    if (!lessonDragEnabled || !draggedId || draggedId === targetLessonId) return;
    const ordered = reorderedIds(sortedLessons.map((lesson) => lesson.id), draggedId, targetLessonId);
    if (!ordered) return;
    await submitLessonOrder(ordered);
  }

  function clearLessonDrag() {
    dragLessonRef.current = null;
    setDragLessonId(null);
    setDropLessonId(null);
  }

  async function saveLessonCode(code: string) {
    const action = courseText(locale, 'course.content.lessonNumberUpdateFailed');
    if (!canChangeCode || !activeLesson || busy) return action;
    const result = await changeContent('lesson-code:' + activeLesson.id, () =>
      boRequest<CourseDetail>(`/api/backoffice/courses/${course.id}/lessons/${activeLesson.id}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'If-Match': `"r${course.revision}"` },
        body: JSON.stringify({ code }),
      }));
    if (result.success) return null;
    reportFailure(action, result);
    return courseErrorText(locale, result);
  }

  /** Sandbox：改 Lesson Number；服务端同步更新 Lesson ID 与顺序，成功后重载显示新编号。 */
  async function saveLessonNumber() {
    if (busy || !canEdit || !activeLesson || !customNumbering) return;
    const parsed = parseLessonNumberInput(lessonNumberInput);
    if (parsed === null) {
      const failure = {
        success: false as const,
        data: null,
        error: 'INTERNAL_ERROR' as const,
        code: 'LESSON_NUMBER_INVALID',
      };
      setLessonNumberError(courseErrorText(locale, failure));
      reportFailure(courseText(locale, 'course.content.lessonNumberUpdateFailed'), failure);
      return;
    }
    if (parsed === activeLessonNumber) return;
    setLessonNumberError(null);
    setBusy(true);
    try {
      const result = await boRequest<CourseDetail>(`/api/backoffice/courses/${course.id}/lessons/${activeLesson.id}`, {
        method: 'PUT',
        headers: {
          'content-type': 'application/json',
          ...(course.revision == null ? {} : { 'If-Match': `"r${course.revision}"` }),
        },
        body: JSON.stringify(lessonNumberBody(parsed)),
      });
      if (!result.success) {
        setLessonNumberError(courseErrorText(locale, result));
        reportFailure(courseText(locale, 'course.content.lessonNumberUpdateFailed'), result);
        return;
      }
      await onReload();
    } finally {
      setBusy(false);
    }
  }

  /** 展品排序：把这个展品和相邻的换位置，发本课时全部展品的新顺序。 */
  async function moveExhibit(exhibitId: string, direction: -1 | 1) {
    if (!activeLesson) return;
    const ordered = movedIds(exhibits.map((exhibit) => exhibit.id), exhibitId, direction);
    if (!ordered) return;
    const result = await changeContent('exhibit-order:' + activeLesson.id, () => boRequest(`/api/backoffice/courses/${course.id}/lessons/${activeLesson.id}/exhibits/order`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(exhibitOrderBody(ordered)),
    }));
    if (!result.success) reportFailure(courseText(locale, 'course.content.exhibitReorderFailed'), result);
  }

  async function runAllUnderstandingImport() {
    if (!allImportFile) return;
    setImportBusy(true);
    const result = await changeContent('import-questions:' + allImportLanguage, () => boRequest<{ added: number; byLesson: Record<string, number>; errors: Array<{ row: number; message: string }> }>(
      `/api/backoffice/courses/${course.id}/understanding/import`,
      { method: 'POST', body: understandingImportForm(allImportFile, allImportLanguage) },
    ), data => data.added > 0);
    setImportBusy(false);
    if (result.success) {
      setAllImportResult({ added: result.data.added, byLesson: result.data.byLesson, errors: result.data.errors ?? [] });
    } else {
      setAllImportResult({ added: 0, errors: [{ row: 0, message: courseErrorText(locale, result) }] });
    }
  }

  async function runReadingImport() {
    if (!readingImportFile) return;
    setImportBusy(true);
    const form = new FormData();
    form.append('file', readingImportFile);
    const result = await changeContent('import-readings', () => boRequest<{ rowsRead?: number; added: number; byLesson?: Array<{ lessonCode: string; added: number }>; errors?: Array<{ row: number; message: string }> }>(`/api/backoffice/courses/${course.id}/readings/import`, { method: 'POST', body: form }), data => data.added > 0);
    setImportBusy(false);
    if (result.success) {
      setReadingImportResult({ rowsRead: result.data.rowsRead ?? null, added: result.data.added, byLesson: result.data.byLesson ?? [], errors: result.data.errors ?? [] });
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
  const lessonDragEnabled = !busy && canEdit && sortedLessons.length > 1;
  /** 丢弃本地草稿：删掉存储记录，把当前 section 重置到最新服务器快照（不发任何服务器请求）。 */
  function discardDraft() {
    if (draftIdentity) removeDraft(draftIdentity);
    applyDraft(draftBase);
    setDraftRestored(false);
    setDraftServerChanged(false);
    setConflicts([]);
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
  const currentSaveStatus = saveStatus?.identity === currentDraftIdentity &&
    (saveStatus.kind !== 'saving' || savingRevision === revision) ? saveStatus : null;
  const shownSaveStatus =
    currentSaveStatus?.kind === 'saving' || currentSaveStatus?.kind === 'error'
      ? currentSaveStatus
      : draftDirty
        ? {
            kind: 'dirty' as const,
            text: courseText(locale, 'course.content.unsavedChangesLanguage', { language: String(langLabel) }),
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
          <h3 className="course-ui-blockTitle">{courseText(locale, 'course.content.lessons')}</h3>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" style={{ ...buttonStyle, padding: '4px 8px' }} aria-haspopup="menu" aria-expanded={importMenuOpen} onClick={() => setImportMenuOpen((value) => !value)}>{courseText(locale, 'course.content.import')} ▾</button>
            <button type="button" data-testid="add-lesson" disabled={busy || !canEdit} style={{ ...buttonStyle, padding: '4px 8px' }} onClick={() => void addLesson()}>+ {courseText(locale, 'course.content.add')}</button>
          </div>
        </div>
        {importMenuOpen && (
          <div style={{ marginBottom: 10, border: '1px solid #E8EDF5', borderRadius: 8, overflow: 'hidden' }}>
            <button type="button" style={{ width: '100%', border: 0, background: '#fff', padding: '8px 10px', textAlign: 'left', cursor: 'pointer' }} onClick={() => { setAllUnderstandingOpen(true); setImportMenuOpen(false); }}>{courseText(locale, 'course.content.understandingAllLessons')}</button>
            <button type="button" style={{ width: '100%', border: 0, borderTop: '1px solid #EEF1F6', background: '#fff', padding: '8px 10px', textAlign: 'left', cursor: 'pointer' }} onClick={() => { setAllReadingsOpen(true); setImportMenuOpen(false); }}>{courseText(locale, 'course.content.recommendedReadingAllLessons')}</button>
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
              : `${courseText(locale, 'course.content.videoLPs')} ${videoCount} · ${courseText(locale, 'course.content.textLPs')} ${textCount}`;
          const durationMeta = hasVideo ? fmtDuration(lessonVideoDuration(lessonLoc)) : null;
          const meta = part === 'study'
            ? [durationMeta, lpMeta, courseCount(locale, 'exhibits', lesson.exhibits.length)].filter(Boolean).join(' · ')
            : `${courseCount(locale, 'questions', lesson.questions.length)} · ${lesson.applicationTest ? courseText(locale, 'course.content.appTest') : courseText(locale, 'course.content.noAppTest')}`;
          const dragging = dragLessonId === lesson.id;
          const dropTarget = dropLessonId === lesson.id && !dragging;
          return (
            <div
              key={lesson.id}
              style={{ display: 'flex', alignItems: 'stretch', gap: 4, marginBottom: 6 }}
              onDragStart={(event) => {
                if (!lessonDragEnabled) {
                  event.preventDefault();
                  return;
                }
                dragLessonRef.current = lesson.id;
                if (event.dataTransfer) {
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('application/x-course-lesson', lesson.id);
                }
                setDragLessonId(lesson.id);
                setDropLessonId(null);
              }}
              onDragEnd={clearLessonDrag}
              onDragOver={(event) => {
                if (!lessonDragEnabled || !dragLessonRef.current) return;
                event.preventDefault();
                if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
                if (dragLessonRef.current !== lesson.id && dropLessonId !== lesson.id) setDropLessonId(lesson.id);
              }}
              onDragLeave={(event) => {
                if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
                if (dropLessonId === lesson.id) setDropLessonId(null);
              }}
              onDrop={(event) => {
                if (!lessonDragEnabled || !dragLessonRef.current) return;
                event.preventDefault();
                void dropLessonOn(lesson.id);
              }}
            >
              <span
                data-testid="lesson-drag-handle"
                draggable={lessonDragEnabled}
                aria-hidden="true"
                title={lessonDragEnabled ? courseText(locale, 'course.content.dragToReorder') : undefined}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flex: '0 0 auto',
                  width: 16,
                  color: '#94A3B8',
                  fontSize: 12,
                  letterSpacing: -2,
                  cursor: lessonDragEnabled ? 'grab' : 'default',
                  userSelect: 'none',
                }}
              >
                ⋮⋮
              </span>
              <div
                data-testid="lesson-row"
                data-lesson-id={lesson.id}
                data-lesson-code={lesson.code}
                style={{
                  flex: 1,
                  minWidth: 0,
                  display: 'flex',
                  borderRadius: 8,
                  outline: dropTarget ? '2px solid #2B58C8' : 'none',
                  outlineOffset: 1,
                  opacity: dragging ? 0.5 : 1,
                }}
              >
                <button type="button" draggable={lessonDragEnabled} title={lessonTooltip(completeness)} onClick={() => setActiveLessonId(lesson.id)} style={{ ...buttonStyle, display: 'block', flex: 1, minWidth: 0, textAlign: 'left', marginBottom: 0, borderColor: activeLessonId === lesson.id ? '#2B58C8' : '#E8EDF5', background: activeLessonId === lesson.id ? '#F5F8FF' : '#fff' }}>
                  <span style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <span style={{ fontWeight: 600, minWidth: 0, overflowWrap: 'anywhere' }}>{customNumbering ? lessonNumberOf(lesson) : lesson.sortOrder}. {title}</span>
                    <span style={{ flexShrink: 0 }}>{completeness?.studyComplete ? '✓' : '!'}{completeness?.understandingComplete ? '✓' : '!'}</span>
                  </span>
                  <span style={{ display: 'block', fontSize: 11, color: '#5A6577', marginTop: 2 }}>{meta}</span>
                </button>
              </div>
            </div>
          );
        })}
        {sortedLessons.length === 0 && <p style={{ opacity: 0.7, fontSize: 13 }}>{courseText(locale, 'course.content.noLessonsYet')}</p>}
      </aside>

      {activeLesson ? (
        <div data-testid="content-detail" data-panel="content-detail" tabIndex={-1} style={{ overflow: 'auto', minWidth: 0, minHeight: 0 }}>
          {refreshRequired !== null && (
            <button type="button" style={buttonStyle} disabled={busy} onClick={() => void onReload()}>
              {t(asLocale(locale),'course.ui.studyReload')}
            </button>
          )}
          {conflicts.map(field => (
            <div key={field} role="alert" data-testid={`study-conflict-${field}`} style={{ ...card, padding: 12, overflowWrap: 'anywhere' }}>
              <strong>{t(asLocale(locale),'course.ui.studyConflict',{revision})} · {t(asLocale(locale),`course.ui.studyField${field[0].toUpperCase()}${field.slice(1)}`)}</strong>
              <div style={{maxHeight:120,overflow:'auto'}}>{t(asLocale(locale),'course.ui.studyLocal')} · {typeof currentDraft[field] === 'string' ? String(currentDraft[field]) : JSON.stringify(currentDraft[field])}</div>
              <div style={{maxHeight:120,overflow:'auto'}}>{t(asLocale(locale),'course.ui.studyRemote')} · {typeof draftBase[field] === 'string' ? String(draftBase[field]) : JSON.stringify(draftBase[field])}</div>
              <button type="button" data-testid={`keep-local-${field}`} style={buttonStyle} onClick={() => chooseValue(field,'local',revision)}>{t(asLocale(locale),'course.ui.keepStudyLocal')}</button>
              <button type="button" data-testid={`use-remote-${field}`} style={buttonStyle} onClick={() => chooseValue(field,'remote',revision)}>{field === 'readingRows'
                ? t(asLocale(locale),'course.ui.useServerReadingList')
                : t(asLocale(locale),'course.ui.useStudyRemote')}</button>
            </div>
          ))}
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
                <h2 className="course-ui-blockTitle">{courseText(locale, 'course.content.lesson')} {activeLessonNumber} · {displayLessonTitle(activeLesson, contentLanguage)}</h2>
                <div style={{ fontSize: 12, color: '#5A6577', marginTop: 4 }}>{activeLesson.code} · {activeLesson.id}</div>
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button type="button" title={lessonTooltip(lessonCompleteness, (issue) => issue.part !== 'UNDERSTANDING')} style={{ ...buttonStyle, borderColor: part === 'study' ? '#2B58C8' : '#d9e0ea', color: part === 'study' ? '#2B58C8' : '#25314C', fontWeight: 600 }} onClick={() => setPart('study')}>{courseText(locale, 'course.content.studyExploration')} {lessonCompleteness?.studyComplete ? '✓' : '!'}</button>
                <button type="button" title={lessonTooltip(lessonCompleteness, (issue) => issue.part === 'UNDERSTANDING')} style={{ ...buttonStyle, borderColor: part === 'understanding' ? '#2B58C8' : '#d9e0ea', color: part === 'understanding' ? '#2B58C8' : '#25314C', fontWeight: 600 }} onClick={() => setPart('understanding')}>{courseText(locale, 'course.content.understanding')} {lessonCompleteness?.understandingComplete ? '✓' : '!'}</button>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'center', marginTop: 12 }}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                {hasVideo && <Chip tone={currentVideoLoc?.video || currentVideoLoc?.videoSegments?.length ? 'green' : 'grey'}>{courseText(locale, 'course.content.video')} {currentVideoLoc?.video || currentVideoLoc?.videoSegments?.length ? '✓' : '—'}</Chip>}
                {hasVideo && <Chip>{fmtDuration(currentVideoDuration)}</Chip>}
                {hasVideo && <Chip>{courseText(locale, 'course.content.videoPointsTab')} {activeVideoLpCount}</Chip>}
                {hasText && <Chip>{courseText(locale, 'course.content.textPointsTab')} {activeTextLpCount}</Chip>}
                <Chip>{courseText(locale, 'course.content.exhibits')} {activeLesson.exhibits.length}</Chip>
                <Chip>{courseText(locale, 'course.content.knowledge')} {activeLesson.questions.length}</Chip>
                <Chip>{courseText(locale, 'course.content.reading')} {activeLesson.readings.length}</Chip>
                <Chip tone={activeLesson.applicationTest ? 'green' : 'grey'}>{courseText(locale, 'course.content.application')} {activeLesson.applicationTest ? '✓' : '—'}</Chip>
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button type="button" data-testid="lesson-move-up" style={{ ...buttonStyle, padding: '4px 8px' }} disabled={busy} onClick={() => void moveLesson(-1)}>↑</button>
                <button type="button" data-testid="lesson-move-down" style={{ ...buttonStyle, padding: '4px 8px' }} disabled={busy} onClick={() => void moveLesson(1)}>↓</button>
                <button type="button" style={{ ...dangerBtn, padding: '4px 8px' }} disabled={busy} onClick={() => void deleteLesson()}>{courseText(locale, 'course.content.remove')}</button>
              </div>
            </div>
          </div>

          <div style={{ ...card, marginTop: 14, padding: 16 }}>
            <h3 style={{ margin: 0, fontSize: 16 }}>{courseText(locale, 'course.content.lessonInfo')}</h3>
            {customNumbering && (
              <div data-testid="lesson-number-editor" style={{ marginTop: 10, maxWidth: 360 }}>
                <Field label={courseText(locale, 'course.content.lessonNumber')} hint={courseText(locale, 'course.content.lessonNumberHint')}>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <input
                      data-testid="lesson-number-input"
                      type="number"
                      min={1}
                      max={9999}
                      step={1}
                      value={lessonNumberInput}
                      disabled={busy || !canEdit}
                      onChange={(event) => { setLessonNumberInput(event.target.value); setLessonNumberError(null); }}
                      aria-invalid={lessonNumberError ? true : undefined}
                      style={{ ...inputStyle, minWidth: 0, ...(lessonNumberError ? { border: '1px solid #b42318' } : {}) }}
                    />
                    <button
                      type="button"
                      data-testid="save-lesson-number"
                      style={{ ...buttonStyle, whiteSpace: 'nowrap', flexShrink: 0 }}
                      disabled={busy || !canEdit || lessonNumberInput.trim() === String(activeLessonNumber)}
                      onClick={() => void saveLessonNumber()}
                    >
                      {courseText(locale, 'course.content.saveLessonNumber')}
                    </button>
                  </div>
                  {lessonNumberError && <div role="alert" data-testid="lesson-number-error" style={{ color: '#b42318' }}>{lessonNumberError}</div>}
                </Field>
              </div>
            )}
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 16, marginTop: 10 }}>
              <div>
                <label style={labelStyle}>{courseText(locale, 'course.content.english')}</label>
                {canChangeCode ? (
                  <LessonCodeEditor key={activeLesson.id} locale={locale} code={activeLesson.code} busy={busy} save={saveLessonCode} />
                ) : (
                  <Field label={courseText(locale, 'course.content.lessonId')} hint={customNumbering ? t(locale as Locale, 'course.ui.lessonIdAuto') : t(locale as Locale, 'course.ui.lessonIdFixed')}><input data-testid="lesson-id" readOnly aria-readonly="true" value={activeLesson.code} style={{ ...inputStyle, background: '#F5F7FA' }} /></Field>
                )}
                <Field label={courseText(locale, 'course.content.lessonTitleRequired')}><input data-testid="lesson-title-en" value={lessonTitleEn} onChange={(event) => setLessonTitleEn(event.target.value)} aria-invalid={titleEnIssue ? true : undefined} style={{ ...inputStyle, ...(titleEnIssue ? { border: '1px solid #b42318' } : {}) }} /><IssueText>{titleEnIssue}</IssueText></Field>
                <Field label={courseText(locale, 'course.content.lessonDescription')}><textarea data-testid="lesson-desc-en" rows={2} value={lessonDescEn} onChange={(event) => setLessonDescEn(event.target.value)} aria-invalid={descEnIssue ? true : undefined} style={{ ...inputStyle, ...(descEnIssue ? { border: '1px solid #b42318' } : {}) }} /><IssueText>{descEnIssue}</IssueText></Field>
              </div>
              <div>
                <label style={labelStyle}>{courseText(locale, 'course.content.chinese')}</label>
                <Field label={courseText(locale, 'course.content.lessonTitleRequired')}><input data-testid="lesson-title-zh" value={lessonTitleZh} onChange={(event) => setLessonTitleZh(event.target.value)} aria-invalid={titleZhIssue ? true : undefined} style={{ ...inputStyle, ...(titleZhIssue ? { border: '1px solid #b42318' } : {}) }} /><IssueText>{titleZhIssue}</IssueText></Field>
                <Field label={courseText(locale, 'course.content.lessonDescription')}><textarea data-testid="lesson-desc-zh" rows={2} value={lessonDescZh} onChange={(event) => setLessonDescZh(event.target.value)} aria-invalid={descZhIssue ? true : undefined} style={{ ...inputStyle, ...(descZhIssue ? { border: '1px solid #b42318' } : {}) }} /><IssueText>{descZhIssue}</IssueText></Field>
              </div>
            </div>
          </div>

          {part === 'study' && (
            <>
              <CoursewareSection key={activeLesson.id} locale={locale} courseId={course.id} lessonId={activeLesson.id} lessonCode={activeLesson.code} onReload={onReload} />
              <div style={{ ...card, marginTop: 14, padding: 16 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
                  <div>
                    <h3 style={{ margin: 0, fontSize: 16 }}>{courseText(locale, 'course.content.exhibits')}</h3>
                    <p style={{ margin: '6px 0 0', fontSize: 12, opacity: 0.65 }}>{courseText(locale, 'course.content.listOrderExhibitOrderIn')}</p>
                    {mediaLimits && (
                      <p style={{ margin: '2px 0 0', fontSize: 12, opacity: 0.65 }}>
                        {courseText(locale, 'course.content.exhibitFileLimits', { imageLimit: String(formatBytes(mediaLimits.imageBytes)), videoLimit: String(formatBytes(mediaLimits.videoBytes)), modelLimit: String(formatBytes(mediaLimits.modelBytes)) })}
                      </p>
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <span style={{ fontSize: 12, color: '#5A6577' }}>{exhibits.length} {courseText(locale, 'course.content.inExploration')}</span>
                    <label style={{ ...buttonStyle, cursor: busy ? 'not-allowed' : 'pointer' }}>
                      + {courseText(locale, 'course.content.uploadExhibits')}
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
                    title={courseText(locale, 'course.content.exhibitUploadProgress', { index: String(exhibitUpload.index), total: String(exhibitUpload.total), fileName: String(exhibitUpload.fileName) })}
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
                    const title = exhibit.localized?.[contentLanguage]?.title || exhibit.localized?.['en-GB']?.title;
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
                            <strong data-testid="exhibit-position">{exhibitIndex + 1}</strong>
                            {title && <span> · {title}</span>}
                            <div style={{ fontSize: 11, color: '#5A6577' }}>{exhibitTypeLabel(locale, exhibit.type)}</div>
                            <IssueText>{missingSummary}</IssueText>
                          </div>
                        </div>
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                          <button type="button" data-testid="exhibit-up" aria-label={t(locale as Locale, 'course.ui.moveUp')} title={t(locale as Locale, 'course.ui.moveUp')} style={{ ...buttonStyle, padding: '4px 8px' }} disabled={busy || exhibitIndex === 0} onClick={() => void moveExhibit(exhibit.id, -1)}>↑</button>
                          <button type="button" data-testid="exhibit-down" aria-label={t(locale as Locale, 'course.ui.moveDown')} title={t(locale as Locale, 'course.ui.moveDown')} style={{ ...buttonStyle, padding: '4px 8px' }} disabled={busy || exhibitIndex === exhibits.length - 1} onClick={() => void moveExhibit(exhibit.id, 1)}>↓</button>
                          <button type="button" data-testid="exhibit-action" style={buttonStyle} onClick={() => setExhibitDrawer(exhibit.id)}>{complete ? courseText(locale, 'course.content.edit') : courseText(locale, 'course.content.complete')}</button>
                        </div>
                      </div>
                    );
                  })}
                  {exhibits.length === 0 && <p style={{ opacity: 0.7, fontSize: 13, marginTop: 10 }}>{courseText(locale, 'course.content.noExhibitsYet')}</p>}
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
                        title={videoHasIssue ? courseText(locale, 'course.content.completed') : courseText(locale, 'course.content.completed2')}
                        style={{ ...buttonStyle, borderColor: studyTab === 'video' ? '#2B58C8' : '#d9e0ea', color: studyTab === 'video' ? '#2B58C8' : '#25314C', fontWeight: 600 }}
                        onClick={() => setStudyTab('video')}
                      >
                        {courseText(locale, 'course.content.video')}{' '}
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
                        title={textHasIssue ? courseText(locale, 'course.content.completed') : courseText(locale, 'course.content.completed2')}
                        style={{ ...buttonStyle, borderColor: studyTab === 'text' ? '#2B58C8' : '#d9e0ea', color: studyTab === 'text' ? '#2B58C8' : '#25314C', fontWeight: 600 }}
                        onClick={() => setStudyTab('text')}
                      >
                        {courseText(locale, 'course.content.text')}{' '}
                        <span aria-hidden="true" style={{ color: textHasIssue ? '#b42318' : '#1E7A3C' }}>
                          {textHasIssue ? '!' : '✓'}
                        </span>
                      </button>
                    )}
                  </div>
                  {course.learningLanguages.length > 1 ? (
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 12, color: '#5A6577' }}>{courseText(locale, 'course.content.contentLanguage')}</span>
                      {course.learningLanguages.map((lang) => {
                        const active = lang === contentLanguage;
                        const langHasIssue = lessonIssues.some((issue) => issue.language === lang && isStudyPartIssue(issue));
                        const otherDirty = !active && otherDirtyLanguages.includes(lang);
                        return (
                          <span
                            key={lang}
                            data-testid={`study-lang-${lang}`}
                            aria-current={active ? 'true' : undefined}
                            data-dirty={otherDirty ? 'true' : undefined}
                            style={{
                              border: '1px solid',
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
                            <span role="img" aria-label={langHasIssue ? courseText(locale, 'course.content.completed') : courseText(locale, 'course.content.completed2')} style={{ color: langHasIssue ? '#b42318' : '#1E7A3C' }}>
                              {langHasIssue ? '!' : '✓'}
                            </span>
                            {otherDirty && (
                              <span
                                data-testid={`study-lang-dirty-${lang}`}
                                title={courseText(locale, 'course.content.unsavedDraft')}
                                aria-label={courseText(locale, 'course.content.unsavedDraft')}
                                style={{ marginLeft: 4, color: '#9A6B00' }}
                              >
                                •
                              </span>
                            )}
                          </span>
                        );
                      })}
                    </div>
                  ) : (
                    <div style={{ fontSize: 12, color: '#5A6577' }}>{courseText(locale, 'course.content.contentLanguage')} {languageLabel(locale, contentLanguage)}</div>
                  )}
                </div>

                {studyTab === 'video' && hasVideo && (
                  <div data-testid="video-study-panel" data-issue-focus="video" tabIndex={-1} style={{ marginTop: 14 }}>
                    <IssueText>{lessonLine('video', contentLanguage) ?? lessonLine('video.duration', contentLanguage)}</IssueText>
                    <LessonVideoList key={videoListKey} courseId={course.id} lessonId={activeLesson.id} lessonCode={activeLesson.code}
                      language={contentLanguage} locale={locale} disabled={busy || !canEdit}
                      beginWrite={() => beginContentWrite('video:' + videoListKey)} courseRevision={course.revision}
                      maxBytes={mediaLimits?.videoBytes} onReload={async () => Boolean(await onReload())}
                      onChange={(segments) => setVideoList({ key: videoListKey, segments })} />
                    {currentVideoLoc?.video && visibleSegments.length === 0 && <p data-testid="video-legacy-fallback" style={{ fontSize: 12, color: '#5A6577' }}>{currentVideoLoc.video.originalName ?? currentVideoLoc.video.id}</p>}
                    {!currentVideoLoc?.video && !currentVideoLoc?.videoSegments?.length && visibleSegments.length === 0 && <p>{courseText(locale, 'course.content.noVideoYet')}</p>}
                    <div style={{ marginTop: 14 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <strong data-testid="video-learning-points-title" style={{ fontSize: 14 }}>{courseText(locale, 'course.content.videoLearningPoints')} · {languageLabel(locale, contentLanguage)}</strong>
                        <button type="button" data-testid="add-point" style={buttonStyle} onClick={() => setVideoLps((rows) => [...rows, { clientId: newLessonDraftRowId(), title: '', timeText: '' }])}>+ {courseText(locale, 'course.content.addLearningPoint')}</button>
                      </div>
                      <div style={{ fontSize: 12, color: '#5A6577', marginTop: 4 }}>{courseText(locale, 'course.content.allowedVideoTime', { videoDuration: currentVideoDuration ? fmtTimeInput(currentVideoDuration) : courseText(locale, 'course.content.videoDurationUnavailable') })}</div>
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
                            <span style={{ fontSize: 12, color: '#5A6577' }}>{point.code ?? `${activeLessonNumber}.${index + 1}`}</span>
                            {visibleSegments.length > 1 && <select aria-label={courseText(locale, 'course.content.learningPointVideo')} value={point.videoSegmentId ?? visibleSegments[0].id} onChange={(event) => setVideoLps((rows) => rows.map((item, i) => i === index ? { ...item, videoSegmentId: event.target.value } : item))} style={{ ...inputStyle, gridColumn: '1 / -1' }}>
                              {visibleSegments.map((segment, index) => <option key={segment.id} value={segment.id}>{index + 1}. {segment.originalName ?? courseText(locale, 'course.content.video')}</option>)}
                            </select>}
                            <input data-testid="point-title" data-issue-field="title" value={point.title} onChange={(event) => setVideoLps((rows) => rows.map((item, i) => i === index ? { ...item, title: event.target.value } : item))} placeholder={courseText(locale, 'course.content.learningPointTitle')} aria-invalid={titleIssue ? true : undefined} aria-describedby={titleIssue ? `${pointIssueBase}-title-error` : undefined} style={{ ...inputStyle, ...(titleIssue ? { border: '1px solid #b42318' } : {}) }} />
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
                        <strong style={{ fontSize: 14 }}>{courseText(locale, 'course.content.exhibitTriggers')}</strong>
                        <button type="button" style={buttonStyle} onClick={() => setTriggerRows((rows) => [...rows, { exhibitId: '', timeText: '', endTimeText: '' }])}>+ {courseText(locale, 'course.content.addTrigger')}</button>
                      </div>
                      {triggerRows.map((trigger, index) => {
                        const triggerRowErr = visibleRowErrors.triggers[index] ?? null;
                        const exhibitIssue = lessonLine(`triggers[${index}].exhibitId`, contentLanguage);
                        const timeIssue = lessonLine(`triggers[${index}].timeSeconds`, contentLanguage);
                        const timeIssueRecord = lessonIssues.find((item) => item.field === `triggers[${index}].timeSeconds` && item.language === contentLanguage);
                        const beyondHint = timeIssueRecord?.code === 'BEYOND_VIDEO_LENGTH' ? beyondVideoLengthHint(locale, trigger.timeText, currentVideoDuration) : null;
                        const exhibitErrorText = triggerRowErr?.field === 'exhibitId' ? triggerRowErr.text : exhibitIssue;
                        const timeRowErr = triggerRowErr?.field === 'timeSeconds' ? triggerRowErr.text : null;
                        const endIssue = lessonLine(`triggers[${index}].endTimeSeconds`, contentLanguage);
                        const endErrorText = triggerRowErr?.field === 'endTimeSeconds' ? triggerRowErr.text : endIssue;
                        const timeErrorText = timeRowErr ?? beyondHint?.text ?? timeIssue;
                        const timeTone = !timeRowErr && beyondHint?.neutral ? 'neutral' : 'error';
                        const timeInvalid = Boolean(timeRowErr || (timeIssue && !beyondHint?.neutral));
                        const triggerIssueBase = `video-trigger-${index}-${contentLanguage}`.replace(/[^a-zA-Z0-9_-]/g, '-');
                        return (
                        <div key={index} data-testid="trigger-row" data-issue-row={String(index)} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 110px 110px 40px', gap: 8, marginTop: 8, alignItems: 'center' }}>
                          {visibleSegments.length > 1 && <select aria-label={courseText(locale, 'course.content.triggerVideo')} value={trigger.videoSegmentId ?? visibleSegments[0].id} onChange={(event) => setTriggerRows((rows) => rows.map((item, i) => i === index ? { ...item, videoSegmentId: event.target.value } : item))} style={{ ...inputStyle, gridColumn: '1 / -1' }}>
                              {visibleSegments.map((segment, index) => <option key={segment.id} value={segment.id}>{index + 1}. {segment.originalName ?? courseText(locale, 'course.content.video')}</option>)}
                            </select>}
                            <select data-issue-field="exhibitId" aria-invalid={exhibitErrorText ? true : undefined} aria-describedby={exhibitErrorText ? `${triggerIssueBase}-exhibit-error` : undefined} value={trigger.exhibitId} onChange={(event) => setTriggerRows((rows) => rows.map((item, i) => i === index ? { ...item, exhibitId: event.target.value } : item))} style={{ ...inputStyle, ...(exhibitErrorText ? { border: '1px solid #b42318' } : {}) }}>
                            <option value="">{courseText(locale, 'course.content.chooseExhibit')}</option>
                            {exhibits.map((exhibit, index) => (
                              <option key={exhibit.id} value={exhibit.id}>
                                {[index + 1, exhibit.localized?.[contentLanguage]?.title || exhibit.localized?.['en-GB']?.title].filter(Boolean).join(' · ')}
                              </option>
                            ))}
                          </select>
                          <div style={{ minWidth: 0 }}><small>{courseText(locale, 'course.content.triggerStartTime')}</small><TypedTimeInput testId="trigger-time" ariaLabel={courseText(locale, 'course.content.triggerStartTime')} issueField="timeSeconds" text={trigger.timeText} onText={(text) => setTriggerRows((rows) => rows.map((item, i) => i === index ? { ...item, timeText: text } : item))} invalid={timeInvalid} describedBy={timeErrorText ? `${triggerIssueBase}-time-error` : undefined} style={inputStyle} /></div>
                          <div style={{ minWidth: 0 }}><small>{courseText(locale, 'course.content.triggerEndTime')}</small><TypedTimeInput testId="trigger-end-time" ariaLabel={courseText(locale, 'course.content.triggerEndTime')} issueField="endTimeSeconds" text={trigger.endTimeText ?? ''} invalid={Boolean(endErrorText)} describedBy={endErrorText ? `${triggerIssueBase}-end-error` : undefined} onText={(text) => setTriggerRows((rows) => rows.map((item, i) => i === index ? { ...item, endTimeText: text } : item))} style={inputStyle} /></div>
                          <button type="button" style={{ ...dangerBtn, padding: '6px 8px' }} onClick={() => setTriggerRows((rows) => rows.filter((_, i) => i !== index))}>×</button>
                          <div style={{ gridColumn: '1 / -1' }}><IssueText id={exhibitErrorText ? `${triggerIssueBase}-exhibit-error` : undefined}>{exhibitErrorText}</IssueText><IssueText id={timeErrorText ? `${triggerIssueBase}-time-error` : undefined} tone={timeTone}>{timeErrorText}</IssueText><IssueText id={endErrorText ? `${triggerIssueBase}-end-error` : undefined}>{endErrorText}</IssueText></div>
                        </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {studyTab === 'text' && hasText && (
                  <div data-testid="text-study-panel" data-issue-focus="text" tabIndex={-1} style={{ marginTop: 14 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
                      <strong data-testid="text-learning-points-title">{courseText(locale, 'course.content.textLearningPoints')} · {languageLabel(locale, contentLanguage)}</strong>
                    </div>
                    <TextLearningPointList
                      key={currentDraftIdentity + ':recognition'}
                      value={textHtml}
                      lessonNumber={activeLessonNumber}
                      locale={locale}
                      editable={canEdit}
                      editor={textEditor}
                      issue={lessonLine('text', contentLanguage) ?? lessonLine('textLearningPoints', contentLanguage)}
                      pointIssue={(key) => lessonLine(`textLearningPoints[${key}].title`, contentLanguage)
                        ?? lessonLine(`textLearningPoints[${key}].body`, contentLanguage)}
                    />
                    <TextEditor
                      ref={textEditor}
                      courseId={course.id}
                      key={currentDraftIdentity}
                      locale={locale}
                      value={textHtml}
                      onChange={setTextHtml}
                      exhibits={exhibits}
                      language={contentLanguage}
                      onImportDocx={importDocx}
                      onNotice={onNotice}
                    />
                  </div>
                )}
              </div>

              <div style={{ ...card, marginTop: 14, padding: 16 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                  <div>
                    <h3 style={{ margin: 0, fontSize: 16 }}>{courseText(locale, 'course.content.recommendedReading')}</h3>
                    <p style={{ margin: '6px 0 0', fontSize: 12, opacity: 0.65 }}>{courseText(locale, 'course.content.oneEnglishListOnlyAll')}</p>
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <a data-testid="readings-template" href={`/api/backoffice/courses/${course.id}/readings/template`} style={{ ...buttonStyle, textDecoration: 'none', display: 'inline-block' }}>{t(asLocale(locale), 'course.ui.readingsTemplate')}</a>
                    <ImportTemplateHelp locale={locale} kind="readings" />
                    <button type="button" data-testid="readings-import-open" style={buttonStyle} onClick={() => setAllReadingsOpen(true)}>{courseText(locale, 'course.content.import')}</button>
                    <button type="button" data-testid="add-reading" style={buttonStyle} onClick={() => setReadingRows((rows) => [...rows, { clientId: newLessonDraftRowId(), type: 'BOOK', title: '', author: '', whyRecommended: '' }])}>+ {courseText(locale, 'course.content.addReading')}</button>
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
                    <input data-testid="reading-title" data-issue-field="title" aria-invalid={invalidField('title') || undefined} value={reading.title} onChange={(event) => setReadingRows((rows) => rows.map((item, i) => i === index ? { ...item, title: event.target.value } : item))} placeholder={courseText(locale, 'course.content.title')} style={{ ...inputStyle, ...red('title') }} />
                    <input data-issue-field="author" aria-invalid={invalidField('author') || undefined} value={reading.author} onChange={(event) => setReadingRows((rows) => rows.map((item, i) => i === index ? { ...item, author: event.target.value } : item))} placeholder={courseText(locale, 'course.content.author')} style={{ ...inputStyle, ...red('author') }} />
                    <input data-issue-field="whyRecommended" aria-invalid={invalidField('whyRecommended') || undefined} value={reading.whyRecommended} onChange={(event) => setReadingRows((rows) => rows.map((item, i) => i === index ? { ...item, whyRecommended: event.target.value } : item))} placeholder={courseText(locale, 'course.content.whyWeRecommend')} style={{ ...inputStyle, ...red('whyRecommended') }} />
                    <button type="button" style={{ ...dangerBtn, padding: '6px 8px' }} onClick={() => setReadingRows((rows) => rows.filter((_, i) => i !== index))}>×</button>
                    <div style={{ gridColumn: '1 / -1' }}><IssueText>{rowIssue}</IssueText></div>
                  </div>
                  );
                })}
              </div>

              <div style={{ display: 'flex', gap: 8, marginTop: 18, alignItems: 'center', flexWrap: 'wrap' }}>
                <button type="button" style={primaryBtn} data-testid="save-study" disabled={busy || (!draftDirty && !retryRows) || conflicts.length > 0 || refreshRequired !== null} onClick={() => void saveStudy()}>
                  {retryRows && !busy ? t(locale as Locale, 'common.retry') : courseText(locale, 'course.content.save')}
                </button>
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
                    {courseText(locale, 'course.content.otherUnsavedLanguages', { languages: otherDirtyLanguages.map((language) => languageLabel(locale, language)).join(courseUiLocale(locale) === 'zh-CN' ? '、' : ', ') })}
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
        <div style={{ ...card, marginTop: 0, overflow: 'auto', minWidth: 0, minHeight: 0 }}><p style={{ margin: 0, opacity: 0.7 }}>{courseText(locale, 'course.content.addLessonStartEditing')}</p></div>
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
        <Modal title={courseText(locale, 'course.content.importUnderstanding')} onClose={() => { setAllUnderstandingOpen(false); setAllImportFile(null); setAllImportResult(null); }}>
          <p style={{ fontSize: 13, color: '#5A6577' }}>{courseText(locale, 'course.content.allLessons')} {languageLabel(locale, allImportLanguage)}</p>
          <Field label={courseText(locale, 'course.content.language')}>
            <select value={allImportLanguage} onChange={(event) => setAllImportLanguage(event.target.value)} style={inputStyle}>
              {course.learningLanguages.map((language) => <option key={language} value={language}>{languageLabel(locale, language)}</option>)}
            </select>
          </Field>
          <Field label={courseText(locale, 'course.content.uploadXlsxCsv')}>
            <input type="file" accept=".xlsx,.csv" onChange={(event) => { setAllImportFile(event.target.files?.[0] ?? null); setAllImportResult(null); }} />
          </Field>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
            <button type="button" style={primaryBtn} disabled={!allImportFile || importBusy || busy} onClick={() => void runAllUnderstandingImport()}>{importBusy ? courseText(locale, 'course.content.importing') : courseText(locale, 'course.content.import')}</button>
            <button type="button" style={buttonStyle} onClick={() => window.open(`/api/backoffice/courses/${course.id}/understanding/template`, '_blank')}>{courseText(locale, 'course.content.downloadTemplate')}</button>
            <ImportTemplateHelp locale={locale} kind="questions" />
          </div>
          {allImportResult && (
            <div style={{ marginTop: 12, fontSize: 13 }}>
              <p style={{ fontWeight: 600 }}>{courseCount(locale, 'importedQuestions', allImportResult.added)}</p>
              {allImportResult.byLesson && Object.entries(allImportResult.byLesson).map(([lessonCode, count]) => (
                <p key={lessonCode}>{lessonCode} · {courseText(locale, 'course.content.knowledgeTest')} +{count}</p>
              ))}
              {allImportResult.errors.map((error, index) => (
                <p key={index} style={{ color: '#b42318' }}>{questionImportError(asLocale(locale), error)}</p>
              ))}
              <button type="button" style={primaryBtn} onClick={() => { setAllUnderstandingOpen(false); setAllImportFile(null); setAllImportResult(null); }}>
                {courseText(locale, 'course.content.done')}
              </button>
            </div>
          )}
        </Modal>
      )}

      {allReadingsOpen && (
        <Modal title={courseText(locale, 'course.content.importRecommendedReading')} onClose={() => { setAllReadingsOpen(false); setReadingImportFile(null); setReadingImportResult(null); }}>
          <p style={{ fontSize: 13, color: '#5A6577', marginTop: 0 }}>
            {courseText(locale, 'course.content.allLessonsRowsMatchedLessons')}
          </p>
          <Field label={courseText(locale, 'course.content.uploadXlsxCsv')}>
            <input type="file" accept=".xlsx,.csv" onChange={(event) => { setReadingImportFile(event.target.files?.[0] ?? null); setReadingImportResult(null); }} />
          </Field>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
            <button type="button" style={primaryBtn} disabled={!readingImportFile || importBusy || busy} onClick={() => void runReadingImport()}>{importBusy ? courseText(locale, 'course.content.importing') : courseText(locale, 'course.content.import')}</button>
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
