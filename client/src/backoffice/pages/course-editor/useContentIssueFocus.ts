import { useEffect, useState } from 'react';
import type { CourseIssue } from '../../contracts/course';

export function isVideoStudyIssue(issue: CourseIssue): boolean {
  return (
    issue.field === 'video' ||
    issue.field === 'video.duration' ||
    issue.field === 'videoLearningPoints' ||
    issue.field.startsWith('videoLearningPoints[') ||
    issue.field.startsWith('triggers[')
  );
}

export function isTextStudyIssue(issue: CourseIssue): boolean {
  return (
    issue.field === 'text' ||
    issue.field === 'textLearningPoints' ||
    issue.field.startsWith('textLearningPoints[')
  );
}

export function isStudyPartIssue(issue: CourseIssue): boolean {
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

type Part = 'study' | 'understanding';
type Tab = 'video' | 'text';

export function useContentIssueFocus({
  issueFocus, activeLessonId, languages, contentLanguage, hasText, hasVideo,
  part, setPart, studyTab, setStudyTab, onIssueFocused,
}: {
  issueFocus?: CourseIssue | null;
  activeLessonId?: string;
  languages: readonly string[];
  contentLanguage: string;
  hasText: boolean;
  hasVideo: boolean;
  part: Part;
  setPart: (part: Part) => void;
  studyTab: Tab;
  setStudyTab: (tab: Tab) => void;
  onIssueFocused?: () => void;
}) {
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
  const focusWantsText = Boolean(focusIssue && isTextStudyIssue(focusIssue));
  const focusWantsVideo = Boolean(focusIssue && isVideoStudyIssue(focusIssue));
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
        ((!focusIssue.lessonId || activeLessonId === focusIssue.lessonId) &&
          (!focusIssue.language ||
            !languages.includes(focusIssue.language) ||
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

  // Phase 1: align part & studyTab with target focusIssue before Phase 2 runs in useEffect.
  if (!focusIssue && alignedFocusIssue !== null) {
    setAlignedFocusIssue(null);
  } else if (focusIssue && focusReady && alignedFocusIssue !== focusIssue) {
    setAlignedFocusIssue(focusIssue);
    if (focusTargetPart && part !== focusTargetPart) setPart(focusTargetPart);
    if (focusTargetStudyTab && studyTab !== focusTargetStudyTab) setStudyTab(focusTargetStudyTab);
  }
  return focusReady;
}
