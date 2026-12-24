import { courseText } from '../../lib/i18n/courseText';
import { courseCount } from '../../lib/courseCount';
import { ImportTemplateHelp } from './ImportTemplateHelp';
import { useEffect, useRef, useState } from 'react';

import type { CourseIssue, Lesson } from '../../contracts/course';
import { boRequest } from '../../lib/api';
import { courseErrorText } from '../../lib/courseErrors';
import { issueLine } from '../../lib/courseIssues';
import { understandingImportForm } from '../../lib/courseRequests';
import { useReportFailure } from './feedback';
import { Field, IssueText, Modal } from './shared';
import { buttonStyle, card, inputStyle, languageLabel, primaryBtn } from './shared-utils';
import type { Locale } from '../../lib/i18n/config';
import { t } from '../../lib/i18n/messages';
import { questionImportError } from '../../lib/courseImportFeedback';
import { mergeUnderstandingDraft, parseUnderstandingDraft, understandingDraftOf, type UnderstandingDraft, type UnderstandingQuestionDraft } from './drafts/understandingDraft';
import { isDirty } from './drafts/merge';
import { restoreDraft, useDraftAutosave } from './useDraftPersistence';
import { removeDraft, type DraftIdentity } from '../../lib/editorDraftStore';

type Question = UnderstandingQuestionDraft;

export function UnderstandingPanel({
  locale,
  courseId,
  lesson,
  language,
  busy,
  setBusy,
  onSaved,
  onNotice,
  canEdit,
  issues,
  issueFocus,
  onIssueFocused,
}: {
  locale: string;
  courseId: string;
  lesson: Lesson;
  language: string;
  busy: boolean;
  setBusy: (value: boolean) => void;
  onSaved: () => Promise<void>;
  onNotice: (message: string) => void;
  canEdit: boolean;
  issues?: CourseIssue[];
  issueFocus?: CourseIssue | null;
  onIssueFocused?: () => void;
}) {
  const [knowledgeEnabled, setKnowledgeEnabled] = useState(true);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [applicationEnabled, setApplicationEnabled] = useState(Boolean(lesson.applicationTest));
  const [applicationQuestions, setApplicationQuestions] = useState<NonNullable<UnderstandingDraft['applicationQuestions']>>([]);
  const [applicationScenario, setApplicationScenario] = useState(lesson.applicationTest?.scenario ?? '');
  const [applicationAnswer, setApplicationAnswer] = useState(lesson.applicationTest?.referenceAnswer ?? '');
  const [applicationCriteria, setApplicationCriteria] = useState(lesson.applicationTest?.assessmentCriteria ?? '');
  const [singleImportOpen, setSingleImportOpen] = useState(false);
  const [singleFile, setSingleFile] = useState<File | null>(null);
  const [singleResult, setSingleResult] = useState<{ added: number; errors: Array<{ row: number; message: string }> } | null>(null);
  const [singleBusy, setSingleBusy] = useState(false);
  const reportFailure = useReportFailure();
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const issue = issueFocus;
    if (!issue || issue.step !== 'COURSE_CONTENT') return;
    if (issue.lessonId && issue.lessonId !== lesson.id) return;
    const isUnderstanding =
      issue.part === 'UNDERSTANDING' ||
      issue.field === 'knowledge' ||
      issue.field.startsWith('knowledge[') ||
      issue.field === 'application' ||
      issue.field.startsWith('application.');
    if (!isUnderstanding) return;
    const frame = window.requestAnimationFrame(() => {
      const root = rootRef.current;
      if (!root) return;
      let target: HTMLElement | null = null;
      if (issue.field === 'knowledge') {
        target =
          root.querySelector<HTMLElement>('[data-testid="add-question"]') ??
          root.querySelector<HTMLElement>('[data-testid="knowledge-enabled"]');
      } else if (issue.field.startsWith('knowledge[')) {
        const match = issue.field.match(/^knowledge\[([^\]]+)\]\.(question|referenceAnswer)$/);
        const rowKey = issue.rowKey ?? match?.[1];
        const fieldPart = match?.[2];
        if (rowKey) {
          const row = Array.from(root.querySelectorAll<HTMLElement>('[data-issue-row]')).find(
            (element) => element.dataset.issueRow === rowKey,
          );
          if (row && fieldPart) {
            target = row.querySelector<HTMLElement>(`[data-issue-field="${fieldPart}"]`);
          }
          target ??= row ?? null;
        }
        target ??=
          root.querySelector<HTMLElement>('[data-testid="add-question"]') ??
          root.querySelector<HTMLElement>('[data-testid="knowledge-enabled"]');
      } else if (issue.field === 'application') {
        target = root.querySelector<HTMLElement>('[data-testid="application-enabled"]');
      } else if (issue.field === 'application.scenario') {
        target =
          root.querySelector<HTMLElement>('[data-testid="application-scenario"]') ??
          root.querySelector<HTMLElement>('[data-testid="application-enabled"]');
      } else if (issue.field === 'application.referenceAnswer') {
        target =
          root.querySelector<HTMLElement>('[data-testid="application-answer"]') ??
          root.querySelector<HTMLElement>('[data-testid="application-enabled"]');
      }
      const focusTarget = target ?? root;
      focusTarget.scrollIntoView({ block: 'center', behavior: 'smooth' });
      focusTarget.focus({ preventScroll: true });
      onIssueFocused?.();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [issueFocus, lesson.id, onIssueFocused]);

  const applyDraft = (draft: UnderstandingDraft) => {
    setKnowledgeEnabled(draft.knowledgeEnabled);
    setQuestions(draft.questions);
    setApplicationEnabled(draft.applicationEnabled);
    setApplicationQuestions(draft.applicationQuestions ?? []);
    setApplicationScenario(draft.applicationScenario);
    setApplicationAnswer(draft.applicationAnswer);
    setApplicationCriteria(draft.applicationCriteria);
  };

  const serverDraft = understandingDraftOf(lesson);
  const currentDraft: UnderstandingDraft = { knowledgeEnabled, questions, applicationEnabled, applicationQuestions, applicationScenario, applicationAnswer, applicationCriteria };
  // 身份与 Study 一致：课程 + 课时 + 内容语言。
  const draftIdentity: DraftIdentity = { courseId, step: 'understanding', lessonId: lesson.id, language };
  const draftStorageIdentity = canEdit ? draftIdentity : null;
  const [draftSource, setDraftSource] = useState<{ lessonId: string; language: string; lesson: Lesson; snapshot: UnderstandingDraft } | null>(null);
  const [draftRestored, setDraftRestored] = useState(false);
  const [draftServerChanged, setDraftServerChanged] = useState(false);
  if (!draftSource || draftSource.lessonId !== lesson.id || draftSource.language !== language) {
    // 挂载 / 换课时 / 换语言：本地有该身份的未保存草稿就先三路合并恢复。
    const restored = restoreDraft(draftStorageIdentity, serverDraft, {
      parse: parseUnderstandingDraft,
      merge: mergeUnderstandingDraft,
      dirty: isDirty,
    });
    setDraftSource({ lessonId: lesson.id, language, lesson, snapshot: serverDraft });
    applyDraft(restored.value);
    setDraftRestored(restored.restored);
    setDraftServerChanged(restored.restored && restored.serverChanged);
  } else if (draftSource.lesson !== lesson) {
    // 同身份重载（保存、导入等）：用户改过的字段保留，没改过的跟随服务器（P96）。
    setDraftSource({ ...draftSource, lesson, snapshot: serverDraft });
    applyDraft(mergeUnderstandingDraft(currentDraft, draftSource.snapshot, serverDraft));
  }

  const draftBase = draftSource?.snapshot ?? serverDraft;
  useDraftAutosave(draftStorageIdentity, currentDraft, draftBase, isDirty);
  // 草稿回到与服务器一致（保存后重载合并 / 用户改回原值）时视为无草稿，恢复提示随之消失。
  const draftDirty = isDirty(currentDraft, draftBase);
  if (draftRestored && !draftDirty) {
    setDraftRestored(false);
    setDraftServerChanged(false);
  }

  async function saveKnowledge() {
    // 保存的是点击这一刻的知识测试草稿；应用测试的未保存修改不受影响。
    const sentEnabled = knowledgeEnabled;
    const sentQuestions = knowledgeEnabled
      ? questions.map((question, index) => ({
          code: question.code || `K-${String(index + 1).padStart(4, '0')}`,
          question: question.question,
          referenceAnswer: question.referenceAnswer,
        }))
      : [];
    setBusy(true);
    const result = await boRequest(`/api/backoffice/courses/${courseId}/lessons/${lesson.id}/knowledge-test`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ language, enabled: sentEnabled, questions: sentQuestions, expectedVersion: lesson.knowledgeListVersion }),
    });
    setBusy(false);
    if (result.success) {
      // 服务器已接受知识测试：更新基线，这部分变 clean（应用测试的脏字段仍保留）。
      setDraftSource((current) => (current ? { ...current, snapshot: { ...current.snapshot, knowledgeEnabled: sentEnabled, questions: sentQuestions } } : current));
      onNotice(courseText(locale, 'course.assessment.knowledgeSaved'));
      await onSaved();
    } else {
      reportFailure(courseText(locale, 'course.assessment.saveFailed'), result);
    }
  }

  async function saveApplication() {
    const sentEnabled = applicationEnabled;
    const sentQuestions = applicationQuestions;
    const sentScenario = sentQuestions[0]?.question ?? '';
    const sentAnswer = sentQuestions[0]?.referenceAnswer ?? '';
    const sentCriteria = applicationCriteria;
    if (sentQuestions.some(row => row.assessmentCriteria != null && !row.assessmentCriteria.trim())) {
      onNotice(courseText(locale, 'course.assessment.emptyOverride'));
      return;
    }
    const legacy = sentQuestions.length === 1 && sentQuestions[0].id === 'legacy' &&
      sentQuestions[0].assessmentCriteria == null && lesson.applicationTest?.questions == null;
    setBusy(true);
    const result = await boRequest(`/api/backoffice/courses/${courseId}/lessons/${lesson.id}/application-test`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ language, enabled: sentEnabled, scenario: sentScenario, referenceAnswer: sentAnswer, assessmentCriteria: sentCriteria,
        ...(!legacy && { questions: sentQuestions.map(row => ({ ...row, assessmentCriteria: row.assessmentCriteria ?? null })) }),
      }),
    });
    setBusy(false);
    if (result.success) {
      // 服务器已接受应用测试：更新基线，这部分变 clean（知识测试的脏字段仍保留）。
      setDraftSource((current) =>
        current ? { ...current, snapshot: { ...current.snapshot, applicationEnabled: sentEnabled, applicationQuestions: sentQuestions, applicationScenario: sentScenario, applicationAnswer: sentAnswer, applicationCriteria: sentCriteria } } : current,
      );
      onNotice(courseText(locale, 'course.assessment.applicationSaved'));
      await onSaved();
    } else {
      reportFailure(courseText(locale, 'course.assessment.saveFailed'), result);
    }
  }

  function addQuestion() {
    setQuestions((current) => [
      ...current,
      {
        code: `K-${String(current.length + 1).padStart(4, '0')}`,
        question: '',
        referenceAnswer: '',
      },
    ]);
    setTimeout(() => {
      const input = document.querySelector<HTMLInputElement>('input[data-new-question="true"]');
      input?.focus();
    }, 0);
  }

  async function runSingleImport() {
    if (!singleFile) return;
    setSingleBusy(true);
    const result = await boRequest<{ added: number; byLesson: Record<string, number>; errors: Array<{ row: number; message: string }> }>(
      `/api/backoffice/courses/${courseId}/understanding/import`,
      { method: 'POST', body: understandingImportForm(singleFile, language, lesson.id) },
    );
    setSingleBusy(false);
    if (result.success) {
      setSingleResult({ added: result.data.added, errors: result.data.errors ?? [] });
      if (result.data.added > 0) await onSaved();
    } else {
      setSingleResult({ added: 0, errors: [{ row: 0, message: courseErrorText(locale, result) }] });
    }
  }

  function downloadTemplate() {
    window.open(`/api/backoffice/courses/${courseId}/understanding/template`, '_blank');
  }

  /** 丢弃本地草稿：删掉存储记录，把面板重置到最新服务器快照（不发任何服务器请求）。 */
  function discardDraft() {
    removeDraft(draftIdentity);
    applyDraft(serverDraft);
    setDraftSource((current) => (current ? { ...current, snapshot: serverDraft } : current));
    setDraftRestored(false);
    setDraftServerChanged(false);
  }

  const panelIssues = (issues ?? []).filter(
    (issue) => issue.step === 'COURSE_CONTENT' && (!issue.lessonId || issue.lessonId === lesson.id),
  );
  const line = (field: string) => issueLine(locale, panelIssues, { field });
  const knowledgeIssue = line('knowledge');
  const applicationIssue = line('application');
  const applicationScenarioIssue = line('application.scenario');
  const applicationAnswerIssue = line('application.referenceAnswer');
  const criteriaLabel = courseText(locale, 'course.assessment.criteria');
  const lessonTitle =
    lesson.localizations.find((item) => item.language === language)?.title?.trim() ||
    lesson.localizations.find((item) => item.title?.trim())?.title ||
    lesson.code;

  return (
    <div ref={rootRef} data-issue-focus="understanding" tabIndex={-1}>
      {draftRestored && (
        <div
          data-testid="draft-restored"
          role="status"
          aria-live="polite"
          style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', background: '#F3F7FF', border: '1px solid #D6E2F8', borderRadius: 8, padding: '8px 12px', fontSize: 13, marginBottom: 10 }}
        >
          <span>{t(locale as Locale, 'course.ui.draftRestored')}</span>
          {draftServerChanged && <span data-testid="draft-server-changed" style={{ color: '#5A6577' }}>{t(locale as Locale, 'course.ui.draftServerChanged')}</span>}
          <button type="button" data-testid="draft-discard" style={{ ...buttonStyle, padding: '4px 10px' }} onClick={discardDraft}>
            {t(locale as Locale, 'course.ui.draftDiscard')}
          </button>
        </div>
      )}
      <div style={card}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 18 }}>{courseText(locale, 'course.assessment.knowledge')}</h2>
            <p style={{ margin: '6px 0 0', fontSize: 12, opacity: 0.65 }}>{courseText(locale, 'course.assessment.orderHint')}</p>
          </div>
          <label style={{ fontSize: 14 }}>
            <input type="checkbox" data-testid="knowledge-enabled" checked={knowledgeEnabled} onChange={(event) => setKnowledgeEnabled(event.target.checked)} /> {courseText(locale, 'course.assessment.enabled')}
          </label>
        </div>

        {knowledgeEnabled && (
          <>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
              <button type="button" data-testid="add-question" style={primaryBtn} onClick={addQuestion}>+ {courseText(locale, 'course.assessment.add')}</button>
              <button type="button" style={buttonStyle} onClick={() => setSingleImportOpen(true)}>{courseText(locale, 'course.assessment.importSheet')}</button>
              <button type="button" style={buttonStyle} onClick={downloadTemplate}>{courseText(locale, 'course.assessment.template')}</button>
              <ImportTemplateHelp locale={locale} kind="questions" />
            </div>
            {serverDraft.questions.length > questions.length && (
              <details style={{ marginTop: 12 }}>
                <summary style={{ cursor: 'pointer' }}>
                  {t(locale as Locale, 'course.ui.understandingDraftQuestionCounts', {
                    draft: courseCount(locale, 'questions', questions.length),
                    saved: courseCount(locale, 'savedQuestions', serverDraft.questions.length),
                  })}
                </summary>
                <ol>{serverDraft.questions.map((row) => <li key={row.code}>{row.question} · {row.referenceAnswer}</li>)}</ol>
              </details>
            )}
            <IssueText>{knowledgeIssue}</IssueText>

            <div style={{ marginTop: 12 }}>
              {questions.map((question, index) => {
                const fallbackKey = !lesson.questions[index]?.code ? String(index + 1) : null;
                const questionIssue =
                  line(`knowledge[${question.code}].question`) ??
                  (fallbackKey ? line(`knowledge[${fallbackKey}].question`) : null);
                const answerIssue =
                  line(`knowledge[${question.code}].referenceAnswer`) ??
                  (fallbackKey ? line(`knowledge[${fallbackKey}].referenceAnswer`) : null);
                return (
                <div key={`${question.code}-${index}`} data-issue-row={question.code} style={{ border: '1px solid #E8EDF5', borderRadius: 10, padding: 12, marginTop: 10 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginBottom: 8 }}>
                    <span style={{ fontSize: 12, color: '#5A6577', fontWeight: 600 }}>Q{index + 1} · {question.code}</span>
                    <button type="button" style={{ ...buttonStyle, padding: '4px 8px', color: '#b42318' }} onClick={() => setQuestions((current) => current.filter((_, i) => i !== index))}>
                      {courseText(locale, 'course.assessment.remove')}
                    </button>
                  </div>
                  <Field label={courseText(locale, 'course.assessment.question')} hint={`${question.question.length} / 200`}>
                    <input
                      data-new-question={index === questions.length - 1 ? 'true' : 'false'}
                      data-issue-field="question"
                      aria-invalid={questionIssue ? true : undefined}
                      value={question.question}
                      onChange={(event) => setQuestions((current) => current.map((item, i) => i === index ? { ...item, question: event.target.value } : item))}
                      style={{ ...inputStyle, ...(questionIssue ? { borderColor: '#b42318' } : {}) }}
                    />
                    <IssueText>{questionIssue}</IssueText>
                  </Field>
                  <Field label={courseText(locale, 'course.assessment.reference')} hint={`${question.referenceAnswer.length} / 600`}>
                    <textarea
                      rows={4}
                      data-issue-field="referenceAnswer"
                      aria-invalid={answerIssue ? true : undefined}
                      value={question.referenceAnswer}
                      onChange={(event) => setQuestions((current) => current.map((item, i) => i === index ? { ...item, referenceAnswer: event.target.value } : item))}
                      style={{ ...inputStyle, ...(answerIssue ? { borderColor: '#b42318' } : {}) }}
                    />
                    <IssueText>{answerIssue}</IssueText>
                  </Field>
                </div>
                );
              })}
              {questions.length === 0 && <p style={{ opacity: 0.7, marginTop: 10 }}>{courseText(locale, 'course.assessment.empty')}</p>}
            </div>
            <button type="button" style={{ ...primaryBtn, marginTop: 12 }} disabled={busy} onClick={() => void saveKnowledge()}>{courseText(locale, 'course.assessment.saveKnowledge')}</button>
          </>
        )}
      </div>

      <div style={card}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center' }}>
          <h2 style={{ margin: 0, fontSize: 18 }}>{courseText(locale, 'course.assessment.application')}</h2>
          <label style={{ fontSize: 14 }}>
            <input type="checkbox" data-testid="application-enabled" checked={applicationEnabled} onChange={(event) => setApplicationEnabled(event.target.checked)} /> {courseText(locale, 'course.assessment.enabled')}
          </label>
        </div>
        <IssueText>{applicationIssue}</IssueText>
        {canEdit && serverDraft.applicationEnabled && <button type="button" style={buttonStyle} disabled={busy}
          onClick={() => window.open(`/api/backoffice/courses/${courseId}/understanding/template?${new URLSearchParams({ lessonId: lesson.id, language })}`, '_blank')}>
          {courseText(locale, 'course.assessment.exportQuestions')}
        </button>}
        {applicationEnabled && (
          <>
            {applicationQuestions.map((row, index) => (
              <div key={row.id} style={{ ...card, marginTop: 10 }}>
                <Field label={`${courseText(locale, 'course.assessment.question')} ${index + 1}`}>
                  <textarea rows={4} data-testid="application-scenario" data-issue-field="scenario" aria-invalid={Boolean(applicationScenarioIssue && !row.question.trim())} value={row.question} style={{ ...inputStyle, ...(!row.question.trim() && applicationScenarioIssue ? { borderColor: '#b42318' } : {}) }}
                    onChange={event => setApplicationQuestions(current => current.map(q => q.id === row.id ? { ...q, question: event.target.value } : q))}/>
                  {!row.question.trim() && <IssueText>{applicationScenarioIssue}</IssueText>}
                </Field>
                <Field label={courseText(locale, 'course.assessment.reference')}>
                  <textarea rows={4} data-testid="application-answer" data-issue-field="referenceAnswer" aria-invalid={Boolean(applicationAnswerIssue && !row.referenceAnswer.trim())} value={row.referenceAnswer} style={{ ...inputStyle, ...(!row.referenceAnswer.trim() && applicationAnswerIssue ? { borderColor: '#b42318' } : {}) }}
                    onChange={event => setApplicationQuestions(current => current.map(q => q.id === row.id ? { ...q, referenceAnswer: event.target.value } : q))}/>
                  {!row.referenceAnswer.trim() && <IssueText>{applicationAnswerIssue}</IssueText>}
                </Field>
                <label>
                  <input type="checkbox" checked={row.assessmentCriteria == null}
                    onChange={() => setApplicationQuestions(current => current.map(q => q.id !== row.id ? q : {
                      ...q, assessmentCriteria: q.assessmentCriteria == null ? applicationCriteria : undefined,
                    }))} />
                  {courseText(locale, 'course.assessment.useDefault')}
                </label>
                {row.assessmentCriteria == null
                  ? <p style={{ whiteSpace: 'pre-wrap' }}>{applicationCriteria.trim() || courseText(locale, 'course.assessment.generalCriteria')}</p>
                  : <Field label={courseText(locale, 'course.assessment.questionCriteria')}>
                    <textarea rows={3} style={inputStyle} data-testid="application-question-criteria"
                      aria-label={`${courseText(locale, 'course.assessment.questionCriteria')} ${index + 1}`}
                      value={row.assessmentCriteria} aria-invalid={!row.assessmentCriteria.trim()}
                      onChange={event => setApplicationQuestions(current => current.map(q => q.id === row.id ? { ...q, assessmentCriteria: event.target.value } : q))} />
                    {!row.assessmentCriteria.trim() && <IssueText>{courseText(locale, 'course.assessment.emptyOverride')}</IssueText>}
                  </Field>}
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="button" style={buttonStyle} disabled={index === 0} onClick={() => setApplicationQuestions(current => { const next = [...current]; [next[index - 1], next[index]] = [next[index], next[index - 1]]; return next; })}>{t(locale as Locale, 'course.ui.moveUp')}</button>
                  <button type="button" style={buttonStyle} disabled={index === applicationQuestions.length - 1} onClick={() => setApplicationQuestions(current => { const next = [...current]; [next[index], next[index + 1]] = [next[index + 1], next[index]]; return next; })}>{t(locale as Locale, 'course.ui.moveDown')}</button>
                  <button type="button" style={buttonStyle} onClick={() => setApplicationQuestions(current => current.filter(q => q.id !== row.id))}>{courseText(locale, 'course.assessment.remove')}</button>
                </div>
              </div>
            ))}
            <button type="button" style={primaryBtn} onClick={() => setApplicationQuestions(current => [...current, { id: crypto.randomUUID(), question: '', referenceAnswer: '' }])}>+ {courseText(locale, 'course.assessment.add')}</button>
            <Field label={criteriaLabel} hint={courseText(locale, 'course.assessment.criteriaHint')}>
              <textarea
                rows={5}
                data-testid="application-criteria"
                aria-label={criteriaLabel}
                value={applicationCriteria}
                onChange={(event) => setApplicationCriteria(event.target.value)}
                style={inputStyle}
              />
            </Field>
          </>
        )}
            <button type="button" style={{ ...primaryBtn, marginTop: 12 }} disabled={busy} onClick={() => void saveApplication()}>{courseText(locale, 'course.assessment.saveApplication')}</button>
      </div>

      {singleImportOpen && (
        <Modal title={courseText(locale, 'course.assessment.importQuestions')} onClose={() => { setSingleImportOpen(false); setSingleFile(null); setSingleResult(null); }}>
          <p style={{ fontSize: 13, color: '#5A6577' }}>{courseText(locale, 'course.assessment.lesson')} {lesson.sortOrder} · {lessonTitle} · {languageLabel(locale, language)}</p>
          <Field label={courseText(locale, 'course.assessment.upload')}>
            <input type="file" accept=".xlsx,.csv" onChange={(event) => { setSingleFile(event.target.files?.[0] ?? null); setSingleResult(null); }} />
          </Field>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
            <button type="button" style={primaryBtn} disabled={!singleFile || singleBusy} onClick={() => void runSingleImport()}>{singleBusy ? courseText(locale, 'course.assessment.importing') : courseText(locale, 'course.assessment.import')}</button>
            <button type="button" style={buttonStyle} onClick={() => window.open(`/api/backoffice/courses/${courseId}/understanding/template`, '_blank')}>{courseText(locale, 'course.assessment.template')}</button>
            <ImportTemplateHelp locale={locale} kind="questions" />
          </div>
          {singleResult && (
            <div style={{ marginTop: 12, fontSize: 13 }}>
              <p style={{ fontWeight: 600 }}>{courseCount(locale, 'importedQuestions', singleResult.added)}</p>
              {singleResult.errors.map((error, index) => (
                <p key={index} style={{ color: '#b42318' }}>{questionImportError(locale as Locale, error)}</p>
              ))}
            </div>
          )}
        </Modal>
      )}
    </div>
  );
}
