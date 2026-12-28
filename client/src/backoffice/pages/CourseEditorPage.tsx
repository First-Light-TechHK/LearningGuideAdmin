import { courseCount } from '../lib/courseCount';
import { courseText } from '../lib/i18n/courseText';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';

import type {
  CourseDetail,
  CourseIssue,
  CourseVersion,
  HistoryPage,
  PortalPreviewLink,
  TrialSettings,
} from '../contracts/course';
import { boRequest, type ApiFailure } from '../lib/api';
import { courseFailureNotice, failureNeedsReload, isStale } from '../lib/courseErrors';
import { formatCourseIssue } from '../lib/courseIssues';
import { t } from '../lib/i18n/messages';
import type { Locale } from '../lib/i18n/config';
import { cachedPreviewEntry } from '../lib/capabilities';
import { useCoursePermissions } from '../lib/coursePermissions';
import { useEmployee } from '../employeeSession';
import { categoryLabel } from '../lib/categoryLabel';
import { sweepEditorDrafts } from '../lib/editorDraftStore';
import { FailureProvider } from './course-editor/feedback';
import { versionName } from './course-editor/versionNumbering';
import { runEchoMotion } from './course-editor/versionMotion';

import { CourseInfoSection } from './course-editor/CourseInfoSection';
import { acceptCourseDetail, recordStudyReceipt, type EditorView, type RevisionRecheck } from './course-editor/drafts/studyReadback';
import type { StudyResult, StudySave } from './course-editor/drafts/studySave';
import { VideoUploadScope } from './course-editor/LessonVideoList';
import { CourseContentSection } from './course-editor/CourseContentSection';
import { CourseTrialSection } from './course-editor/CourseTrialSection';
import { CourseVersionsSection } from './course-editor/CourseVersionsSection';
import { buttonStyle, fmtDate, languageLabel, learningModeLabel, liveStatusLabel, primaryBtn } from './course-editor/shared-utils';

type Tab = 'info' | 'content' | 'trial' | 'versions';
type ContentWrite = { identity: string; requestId?: string };

export function CourseEditorPage() {
  const { courseId = '', locale = 'en-GB' } = useParams();
  const [query] = useSearchParams();
  const navigate = useNavigate();
  // 账号级课程动作（旧服务端回退角色矩阵）：
  // 编辑内容 = course.edit；试看与价格（商业配置）= course.create；
  // 发布/导入导出/上下线/恢复在 Versions 区各自判定，不再用一个 canPublish 全收。
  const permissions = useCoursePermissions();
  const { employeeId } = useEmployee();
  const canEdit = permissions.edit;
  const canManageCommerce = permissions.create;
  const [view, setView] = useState<EditorView>({ course: null, studyHead: null });
  const { course, studyHead } = view;
  // Compare overlapping load/receipt callbacks against the last accepted view,
  // including updates React has batched but not rendered yet.
  const latestView = useRef(view);
  const commitView = useCallback((next: EditorView) => {
    latestView.current = next;
    setView(next);
  }, []);
  const [trial, setTrial] = useState<TrialSettings | null>(null);
  const [versions, setVersions] = useState<CourseVersion[]>([]);
  const [history, setHistory] = useState<HistoryPage | null>(null);
  const [historyPage, setHistoryPage] = useState(1);
  const [tab, setTab] = useState<Tab>(() => {
    const initial = query.get('tab');
    return initial === 'content' || initial === 'versions' ? initial : 'info';
  });
  const [activeLessonId, setActiveLessonId] = useState(() => query.get('lessonId') ?? '');
  const [selectedContentLanguage, setContentLanguage] = useState<string | null>(null);
  const contentLanguage = selectedContentLanguage || course?.defaultContentLanguage || course?.learningLanguages[0] || 'en-GB';
  const [issueFocus, setIssueFocus] = useState<CourseIssue | null>(null);
  const clearIssueFocus = useCallback(() => setIssueFocus(null), []);
  const [loading, setLoading] = useState(true);
  const [loadFailure, setLoadFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  // 失败提示按服务器的错误码写成当前语言；stale = 别人在你打开后保存过（页面上已输入的内容保持不动，由用户决定是否重新载入）。
  const [failure, setFailure] = useState<{ text: string; stale: boolean } | null>(null);
  // 就近反馈：保存/操作结果显示在右下角 toast，不再只显示在页面顶部（长页面在底部操作时看不到）。
  const [toast, setToast] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [categories, setCategories] = useState<Array<{ id: string; name: string }>>([]);
  const languageInitFor = useRef('');

  const showNotice = useCallback((message: string) => {
    setFailure(null);
    setNotice(message);
    setToast(message ? { kind: 'success', text: message } : null);
  }, []);
  const reportFailure = useCallback(
    (action: string, result: ApiFailure, batchHasStale = false) => {
      setNotice('');
      const text = courseFailureNotice(locale, action, result, employeeId);
      setToast({ kind: 'error', text });
      setFailure({
        text,
        stale: batchHasStale || isStale(result) || failureNeedsReload(result),
      });
    },
    [locale, employeeId],
  );

  // 失败一直显示到手动关闭；成功 4 秒后自动消失。顶部条保留（stale 时需要“重新载入”按钮）。
  useEffect(() => {
    if (toast?.kind !== 'success') return;
    const timer = window.setTimeout(() => setToast(current => current === toast ? null : current), 4000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  // 预览入口（PREVIEW_ENTRY）：learner = 上游学员视角预览页；portal = 生产投影渲染草稿（一次点击生成链接并打开）。
  const previewEntry = cachedPreviewEntry();
  const [previewOpening, setPreviewOpening] = useState(false);

  const latestLoad = useRef(0);
  const activeCourse = useRef(courseId);
  // The content tab may remount while an older PUT is still in flight.
  const latestStudyRequest = useRef<ContentWrite | null>(null);
  const confirmedContentRevision = useRef(0);
  // Publication covers every lesson and language. Keep unresolved writes here
  // even when their panel unmounts, and only release the matching operation.
  const [contentWrites, setContentWrites] = useState(() => new Map<ContentWrite, 'saving' | 'review'>());
  const savingContent = [...contentWrites.values()].includes('saving');
  const [reloading, setReloading] = useState(false);
  const publicationBlocked = busy || reloading || contentWrites.size > 0;
  useEffect(() => {
    activeCourse.current = courseId;
    latestStudyRequest.current = null;
    confirmedContentRevision.current = 0;
  }, [courseId]);
  const beginContentWrite = (identity: string, requestId?: string) => {
    // A remount can submit a second edit for the same lesson and language.
    // Each outstanding call owns its lock, even when retrying the same ID.
    const write = { identity, requestId };
    if (requestId) latestStudyRequest.current = write;
    setContentWrites(previous => new Map(previous).set(write, 'saving'));
    const isCurrent = () => activeCourse.current === courseId && (!requestId || latestStudyRequest.current === write);
    let expected: number | undefined;
    // A superseded save cannot replace the user's newer text. Its validated
    // receipt still proves that any read below this revision is out of date.
    const acknowledge = (revision: number) => {
      if (activeCourse.current === courseId) {
        expected = revision;
        confirmedContentRevision.current = Math.max(confirmedContentRevision.current, revision);
      }
    };
    const finish = (refreshed: boolean) => {
      const detail = latestView.current.course;
      const verified = isCurrent() && refreshed && detail?.id === courseId &&
        (expected === undefined || detail.revision === expected);
      setContentWrites(previous => {
        if (!previous.has(write)) return previous;
        const next = new Map(previous);
        next.delete(write);
        for (const [other, state] of previous) {
          if (state === 'review' && other.identity === identity) next.delete(other);
        }
        if (!verified) next.set(write, 'review');
        return next;
      });
    };
    return { isCurrent, acknowledge, finish };
  };
  const confirmStudy = (command: StudySave, result: StudyResult) => {
    const current = latestView.current;
    if (current.course?.id !== command.courseId) return;
    commitView({ ...current, studyHead: recordStudyReceipt(current.studyHead, command, result) });
  };
  const fetchLoad = useCallback((recheck?: RevisionRecheck): Promise<CourseDetail | null | undefined> => {
    if (courseId !== activeCourse.current) return Promise.resolve(null);
    const loadId = ++latestLoad.current;
    setReloading(true);
    // A detail response can arrive long before the rest of the view. Do
    // not lend its validator to a form that still displays the old fields.
    let acceptRevision: (() => void) | undefined;
    return Promise.all([
      boRequest<CourseDetail>(`/api/backoffice/courses/${courseId}`, undefined, commit => { acceptRevision = commit; }),
      boRequest<TrialSettings>(`/api/backoffice/courses/${courseId}/trial`),
      boRequest<CourseVersion[]>(`/api/backoffice/courses/${courseId}/versions`),
      boRequest<HistoryPage>(
        `/api/backoffice/courses/${courseId}/history?page=${historyPage}&pageSize=20`,
      ),
      boRequest<Array<{ id: string; name: string }>>(`/api/backoffice/courses/categories`),
    ]).then(([detail, trialResult, versionsResult, historyResult, categoriesResult]) => {
      if (loadId !== latestLoad.current || courseId !== activeCourse.current) return null;
      if (recheck && recheck.requestId !== latestStudyRequest.current?.requestId) return null;
      setLoading(false);
      if (!detail.success) {
        const action = courseText(locale, 'course.editor.couldNotLoadCourse');
        if (languageInitFor.current === courseId) reportFailure(action, detail);
        else setLoadFailure(courseFailureNotice(locale, action, detail));
        return null;
      }
      if (detail.data.id !== courseId) return null;
      if ((detail.data.revision ?? 0) < confirmedContentRevision.current) return undefined;
      const next = acceptCourseDetail(latestView.current, detail.data, recheck);
      // An outdated but successful read has no detail to apply. Reserve null
      // for a failure or cancelled load whose notice must not be replaced.
      if (next === latestView.current) return undefined;
      acceptRevision?.();
      commitView(next);
      setLoadFailure(null);
      setFailure(null);
      // 保存后会重新载入：正在编辑的内容语言保持不变，只有它已不在学习语言里才回到默认语言。
      const firstLoad = languageInitFor.current !== detail.data.id;
      languageInitFor.current = detail.data.id;
      setContentLanguage((current) =>
        !firstLoad && current && detail.data.learningLanguages.includes(current) ? current : null,
      );
      setActiveLessonId((current) =>
        detail.data.lessons.some((lesson) => lesson.id === current)
          ? current
          : detail.data.lessons[0]?.id || '',
      );
      if (trialResult.success) setTrial(trialResult.data);
      if (versionsResult.success) setVersions(versionsResult.data);
      if (historyResult.success) setHistory(historyResult.data);
      if (categoriesResult.success) setCategories(categoriesResult.data);
      return detail.data;
    }).finally(() => {
      if (loadId === latestLoad.current && courseId === activeCourse.current) setReloading(false);
    });
  }, [courseId, historyPage, locale, reportFailure, commitView]);

  const [loadSource, setLoadSource] = useState(() => ({ courseId, historyPage, locale }));
  if (
    loadSource.courseId !== courseId ||
    loadSource.historyPage !== historyPage ||
    loadSource.locale !== locale
  ) {
    if (loadSource.courseId !== courseId) setContentWrites(new Map());
    setLoadSource({ courseId, historyPage, locale });
    setLoading(true);
  }
  // 已经打开的课程重新载入时留在原页面（不闪"加载中"）：否则每次保存后，正在看的部分、视频/文字标签都会被重置。
  const load = useCallback((recheck?: RevisionRecheck): Promise<CourseDetail | null | undefined> => {
    if (course?.id !== courseId) {
      setLoadFailure(null);
      setLoading(true);
    }
    return fetchLoad(recheck);
  }, [course, courseId, fetchLoad]);
  const loadVoid = useCallback(async () => {
    await load();
  }, [load]);
  const reloadForReview = async () => {
    const detail = await load();
    if (!detail || savingContent || !contentWrites.size || !Number.isSafeInteger(detail.revision)) return;
    // A background read, or a reload begun before another save, cannot
    // acknowledge an uncertain write on behalf of the editor.
    setContentWrites(current => current === contentWrites ? new Map() : current);
  };

  useEffect(() => {
    void fetchLoad();
  }, [fetchLoad]);

  // 编辑器打开时懒清理过期 / 损坏的本地草稿（TTL 7 天、最多 50 条），避免 sessionStorage 残留。
  useEffect(() => {
    sweepEditorDrafts();
  }, []);

  async function openPreview() {
    if (previewEntry !== 'portal') {
      const query = selectedContentLanguage ? `?contentLanguage=${encodeURIComponent(selectedContentLanguage)}` : '';
      navigate(`/${locale}/course/${courseId}/preview${query}`);
      return;
    }
    if (!course) return;
    // portal 模式：一次点击生成短时效预览链接并在新标签打开（草稿不带 versionId）。
    // popup 必须在 await 前同步打开，避免被浏览器当作弹窗拦截。
    setPreviewOpening(true);
    const popup = window.open('about:blank', '_blank');
    const query = new URLSearchParams({ locale });
    if (selectedContentLanguage) query.set('contentLanguage', selectedContentLanguage);
    const result = await boRequest<PortalPreviewLink>(
      `/api/backoffice/courses/${course.id}/portal-preview?${query.toString()}`,
    );
    setPreviewOpening(false);
    if (!result.success) {
      popup?.close();
      reportFailure(courseText(locale, 'course.editor.couldNotCreatePortalPreview'), result);
      return;
    }
    if (popup) {
      popup.opener = null;
      popup.location.href = result.data.url;
      return;
    }
    window.open(result.data.url, '_blank', 'noopener,noreferrer');
  }

  const liveVersion = useMemo(() => versions.find((version) => version.isLive), [versions]);
  const localizedCategories = useMemo(
    () => categories.map((category) => ({ ...category, name: categoryLabel(locale, category.name) })),
    [categories, locale],
  );
  const [copied, setCopied] = useState(false);
  const copyCode = () => {
    if (!course) return;
    // Only say "Copied" when the browser really accepted the text.
    if (!navigator.clipboard?.writeText) return;
    void navigator.clipboard.writeText(course.code).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      },
      () => undefined,
    );
  };
  const jumpToBlock = (block: 'current' | 'versions' | 'history') => {
    const el = document.getElementById(`versions-block-${block}`);
    el?.scrollIntoView?.({ block: 'start' });
    el?.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true });
  };
  const stepLabel = (complete: boolean) => (complete ? courseText(locale, 'course.editor.stepComplete') : courseText(locale, 'course.editor.stepIncomplete'));
  const navigateToIssue = (issue: CourseIssue) => {
    setIssueFocus(issue);
    setTab(issue.step === 'COURSE_INFORMATION' ? 'info' : issue.step === 'TRIAL' ? 'trial' : 'content');
    if (issue.lessonId) setActiveLessonId(issue.lessonId);
    const targetLanguage = issue.language ?? (issue.step === 'TRIAL' ? course?.defaultContentLanguage : undefined);
    if (targetLanguage && course?.learningLanguages.includes(targetLanguage)) setContentLanguage(targetLanguage);
  };
  useEffect(() => {
    if (!issueFocus || issueFocus.step !== 'TRIAL' || tab !== 'trial' || !trial) return;
    const frame = window.requestAnimationFrame(() => {
      let target: HTMLElement | null = null;
      if (issueFocus.lessonId) {
        const row = Array.from(document.querySelectorAll<HTMLElement>('[data-trial-lesson]')).find(
          (element) => element.dataset.trialLesson === issueFocus.lessonId,
        );
        if (row) {
          const byField = issueFocus.field
            ? row.querySelector<HTMLElement>(`[data-issue-field="${issueFocus.field}"]:not([disabled])`)
            : null;
          target =
            byField ??
            row.querySelector<HTMLElement>('input:not([disabled]), select:not([disabled]), button:not([disabled])') ??
            row;
        }
      }
      target ??= document.querySelector<HTMLElement>('[data-testid="trial-root"]');
      target?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      target?.focus({ preventScroll: true });
      clearIssueFocus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [issueFocus, tab, trial, clearIssueFocus]);

  if (loading) {
    return <section className="card cardGrow"><p role="status" style={{ margin: 0, opacity: 0.7 }}>{t(locale as Locale, 'common.loading')}</p></section>;
  }
  if (course?.id !== courseId) {
    return (
      <section className="card cardGrow">
        {loadFailure && <p role="alert" style={{ color: '#b42318' }}>{loadFailure}</p>}
        <button type="button" style={buttonStyle} onClick={() => void load()}>{t(locale as Locale, 'common.retry')}</button>
      </section>
    );
  }

  // 页签只表达名称与完成标记；状态（草稿 / 线上）只在头部摘要出现一次。
  // 未完成时把服务器给的缺项挂到页签 title 上：保存成功 ≠ 内容完整，用户需要知道缺什么。
  const stepIssues = (step: CourseIssue['step']): string[] => {
    const lines = (course.completeness.issues ?? [])
      .filter((issue) => issue.step === step)
      .map((issue) => formatCourseIssue(locale, issue, { course }));
    return [...new Set(lines)];
  };
  const steps = [
    { id: 'info' as Tab, index: 1, label: courseText(locale, 'course.editor.courseInformation'), complete: course.completeness.steps.courseInformation.complete, missing: stepIssues('COURSE_INFORMATION') },
    { id: 'content' as Tab, index: 2, label: courseText(locale, 'course.editor.courseContent'), complete: course.completeness.steps.content.complete, missing: stepIssues('COURSE_CONTENT') },
    { id: 'trial' as Tab, index: 3, label: courseText(locale, 'course.editor.trial'), complete: course.completeness.steps.trial.complete, missing: stepIssues('TRIAL') },
    // No mark on Versions: it is a place, not a step, so a tick there would only suggest that publishing is done.
    { id: 'versions' as Tab, index: null, label: courseText(locale, 'course.editor.versionsPublishing'), complete: false, missing: [] as string[] },
  ];
  const courseTitle = course.localizations.find((item) => item.language === 'en-GB')?.title?.trim() || course.localizations.find((item) => item.title.trim())?.title || course.code;
  const liveDotClass = course.liveStatus === 'ONLINE' ? 'isOnline' : course.liveStatus === 'HIDDEN' ? 'isHidden' : course.liveStatus === 'OFFLINE' ? 'isOffline' : '';

  return (
    <FailureProvider value={reportFailure}>
    <section className="card cardGrow course-ui-page" data-testid="course-editor-page" data-preserve-on-update="true">
      <header className="course-ui-head">
        <div className="course-ui-headMain">
          <nav className="course-ui-crumb" aria-label={t(locale as Locale, 'course.ui.header.breadcrumb')}>
            <button type="button" className="course-ui-crumbLink" onClick={() => navigate(`/${locale}/course`)}>‹ {courseText(locale, 'course.editor.courseOverview')}</button>
            <span aria-hidden="true">/</span>
            <span aria-current="page" className="course-ui-crumbHere">{courseTitle}</span>
          </nav>
          <div className="course-ui-titleRow">
            <h1 className="course-ui-title">{courseTitle}</h1>
            <span className="course-ui-meta">
              <span className="course-ui-idChip">
                {course.code}
                <button type="button" className="course-ui-copy" aria-label={t(locale as Locale, 'course.ui.header.copyId')} title={t(locale as Locale, 'course.ui.header.copyId')} onClick={copyCode}>
                  {copied
                    ? <span className="course-ui-copied" aria-hidden="true">{t(locale as Locale, 'course.ui.header.copied')}</span>
                    : <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5" /><path d="M10.5 3.5v-1a1 1 0 0 0-1-1h-7a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h1" /></svg>}
                </button>
              </span>
              <span role="status" className="visuallyHidden">{copied ? t(locale as Locale, 'course.ui.header.copied') : ''}</span>
              {' · '}
              {course.category ? categoryLabel(locale, course.category.name) : courseText(locale, 'course.editor.uncategorized')}
              {' · '}
              {learningModeLabel(locale, course.learningMode)}
              {' · '}
              {course.learningLanguages.map((language) => languageLabel(locale, language)).join(locale.startsWith('zh') ? '、' : ', ')}
              {' · '}
              {courseCount(locale, 'lessons', course.lessons.length)}
            </span>
          </div>
        </div>
        <div className="course-ui-headActions">
          <button type="button" style={buttonStyle} onClick={() => void reloadForReview()}>{courseText(locale, 'course.editor.reload')}</button>
          <button type="button" style={buttonStyle} disabled={previewOpening} onClick={() => void openPreview()}>
            {previewOpening
              ? courseText(locale, 'course.editor.creatingPreviewLink')
              : previewEntry === 'portal'
                ? courseText(locale, 'course.editor.previewInPortal')
                : courseText(locale, 'course.editor.previewAsLearner')}
          </button>
        </div>
      </header>

      <div className="course-ui-summary" data-testid="course-status-summary">
        <span className="course-ui-summaryGroup course-ui-summaryDraft" data-testid="course-summary-draft">
          <span className="course-ui-summaryLabel">{courseText(locale, 'course.editor.draft')}</span>
          <span className="course-ui-summaryStrong">{course.hasDraft ? courseText(locale, 'course.editor.notPublished') : courseText(locale, 'course.editor.noDraft')}</span>
          {course.hasDraft && (
            <>
              {course.draftSourceType === 'IMPORT' && (
                <>
                  <span className="course-ui-summarySep">·</span>
                  <span data-testid="course-summary-imported">{courseText(locale, 'course.editor.imported')}</span>
                </>
              )}
              <span className="course-ui-summarySep">·</span>
              <span>{courseText(locale, 'course.editor.stepProgress', { completedSteps: String(course.completeness.completedSteps) })}</span>
            </>
          )}
          {tab !== 'versions' && <button type="button" className="course-ui-summaryLink" disabled={publicationBlocked} onClick={() => { setTab('versions'); window.setTimeout(runEchoMotion, 60); }}>{courseText(locale, 'course.editor.goVersions')}</button>}
        </span>
        <span className="course-ui-summaryGroup course-ui-summaryLive" data-testid="course-summary-live">
          <span className="course-ui-summaryLabel">{courseText(locale, 'course.editor.live')}</span>
          {liveVersion ? (
            <>
              <span className={`course-ui-statusDot ${liveDotClass}`} aria-hidden="true" />
              <span className="course-ui-summaryStrong">{liveStatusLabel(locale, course.liveStatus)}</span>
              <span>{versionName(locale, liveVersion.versionLabel)}</span>
              <span className="course-ui-summarySep">·</span>
              <span>{fmtDate(liveVersion.wentLiveAt ?? liveVersion.createdAt, locale)}</span>
            </>
          ) : (
            <span>{courseText(locale, 'course.editor.neverPublished')}</span>
          )}
        </span>
      </div>

      <div className="course-ui-tabs" data-testid="course-tabs">
        {steps.map((item) => (
          <button
            key={item.id}
            type="button"
            className="course-ui-tab"
            disabled={item.id === 'versions' && publicationBlocked}
            aria-pressed={tab === item.id}
            data-testid={`course-tab-${item.id}`}
            data-complete={item.complete ? 'true' : 'false'}
            data-missing-count={item.missing.length}
            title={item.missing.length ? item.missing.join(locale.startsWith('zh') ? '；' : '; ') : undefined}
            onClick={() => setTab(item.id)}
          >
            {item.index !== null && <span className="course-ui-tabIndex">{item.index}</span>}
            <span>{item.label}</span>
            {item.missing.length > 0 && (
              <span className="course-ui-tabMissing" data-testid={`course-tab-missing-${item.id}`} aria-label={courseText(locale, 'course.editor.missingItemCount', { count: String(item.missing.length) })}>
                {item.missing.length}
              </span>
            )}
            {item.index !== null && (
              <span
                className={item.complete ? 'course-ui-tabMark isComplete' : 'course-ui-tabMark'}
                role="img"
                aria-label={stepLabel(item.complete)}
                title={stepLabel(item.complete)}
              >
                {item.complete ? '✓' : null}
              </span>
            )}
          </button>
        ))}
        <span className="course-ui-tabSpacer" aria-hidden="true" />
        {tab === 'versions' && (
          <div className="course-ui-onTab">
            <button type="button" data-testid="versions-segment-history" onClick={() => jumpToBlock('history')}>
              {t(locale as Locale, 'course.ui.versions.toHistory')}
            </button>
          </div>
        )}
        {tab !== 'versions' && course.learningLanguages.length > 1 && (
          <div className="course-ui-lang">
            <label htmlFor="course-content-language">{courseText(locale, 'course.editor.contentLanguage')}</label>
            <select id="course-content-language" value={contentLanguage} onChange={(event) => setContentLanguage(event.target.value)}>
              {course.learningLanguages.map((language) => <option key={language} value={language}>{languageLabel(locale, language)}</option>)}
            </select>
          </div>
        )}
      </div>

      {contentWrites.size > 0 && (
        <p role="status" className="course-ui-alert" data-testid="course-publication-guard">
          {courseText(locale, savingContent ? 'course.editor.savingBeforePublish' : 'course.editor.reviewBeforePublish')}
        </p>
      )}
      {failure && (
        <div role="alert" data-testid="course-failure" data-stale={failure.stale ? 'true' : 'false'} className={`course-ui-alert ${failure.stale ? 'isStale' : 'isFailure'}`}>
          <span style={{ flex: 1, minWidth: 240 }}>{failure.text}</span>
          {failure.stale && (
            <>
              <button type="button" data-testid="course-failure-reload" style={primaryBtn} onClick={() => void reloadForReview()}>{t(locale as Locale, 'course.ui.staleReload')}</button>
              <button type="button" style={buttonStyle} onClick={() => setFailure(null)}>{t(locale as Locale, 'course.ui.staleKeep')}</button>
            </>
          )}
        </div>
      )}
      {notice && <p role="status" className="course-ui-alert" style={{ background: '#F3F7FF', marginTop: 10 }}>{notice}</p>}

      {(tab !== 'versions' && (tab === 'trial' ? !canManageCommerce : !canEdit)) && (
        <p role="status" className="course-ui-alert" data-testid="course-readonly" style={{ background: '#F3F7FF', marginTop: 10 }}>
          {courseText(locale, 'course.editor.readOnlyAccountNotAllowed')}
        </p>
      )}
      <div className="course-ui-panel" data-course-tab-panel data-testid={`course-tab-panel-${tab}`}>
        <div style={{ display: 'contents' }} inert={tab === 'trial' ? !canManageCommerce : tab === 'versions' ? false : !canEdit}>
          {tab === 'info' && <CourseInfoSection locale={locale} course={course} categories={localizedCategories} busy={publicationBlocked} setBusy={setBusy} onReload={load} onNotice={showNotice} onNext={() => setTab('content')} canEdit={canEdit} issueFocus={issueFocus} onIssueFocused={clearIssueFocus} />}
          <VideoUploadScope key={JSON.stringify([employeeId, courseId])}>
            {tab === 'content' && <CourseContentSection beginContentWrite={beginContentWrite} studyHead={studyHead} onStudySaved={confirmStudy} locale={locale} course={course} activeLessonId={activeLessonId} setActiveLessonId={setActiveLessonId} contentLanguage={contentLanguage} issueFocus={issueFocus} onIssueFocused={clearIssueFocus} busy={busy} setBusy={setBusy} onReload={load} onNotice={showNotice} canEdit={canEdit} />}
          </VideoUploadScope>
          {tab === 'trial' && trial && <CourseTrialSection canManage={canManageCommerce} locale={locale} courseId={course.id} trial={trial} course={course} busy={publicationBlocked} setBusy={setBusy} onReload={load} onNotice={showNotice} contentLanguage={contentLanguage} />}
          {tab === 'versions' && <CourseVersionsSection locale={locale} course={course} selectedContentLanguage={selectedContentLanguage} versions={versions} history={history} historyPage={historyPage} setHistoryPage={setHistoryPage} busy={publicationBlocked} setBusy={setBusy} onReload={loadVoid} onNotice={showNotice} onNavigateToIssue={navigateToIssue} />}
        </div>
      </div>
      {toast && (
        <div
          className={`course-ui-toast ${toast.kind === 'error' ? 'isError' : 'isSuccess'}`}
          role={toast.kind === 'error' ? 'alert' : 'status'}
          data-testid="course-toast"
        >
          <span>{toast.text}</span>
          <button type="button" aria-label={courseText(locale, 'course.editor.dismiss')} onClick={() => setToast(null)}>×</button>
        </div>
      )}
    </section>
    </FailureProvider>
  );
}
