import { useRef, useState, type CSSProperties } from 'react';
import { ArrowDownOutlined, ArrowUpOutlined, DownOutlined, DownloadOutlined, RightOutlined } from '@ant-design/icons';
import { fetchFileDownload, saveFileDownload } from '../../../api/fileDownload';
import type { ApplicationQuestion, CourseIssue } from '../../contracts/course';
import { courseCount } from '../../lib/courseCount';
import { courseText } from '../../lib/i18n/courseText';
import { IssueText } from './shared';
import { buttonStyle, card, inputStyle, primaryBtn } from './shared-utils';

type Props = {
  locale: string;
  enabled: boolean;
  rows: ApplicationQuestion[];
  canEdit: boolean;
  busy: boolean;
  exportUrl?: string;
  dirty: boolean;
  issue: string | null;
  scenarioIssue: string | null;
  answerIssue: string | null;
  issueFocus?: CourseIssue | null;
  onEnabled: (enabled: boolean) => void;
  onChange: (rows: ApplicationQuestion[]) => void;
  onSave: () => Promise<void>;
};

const line: CSSProperties = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 };
const small: CSSProperties = { fontSize: 12, color: '#526681' };
const action: CSSProperties = { ...buttonStyle, background: 'transparent', border: 0, padding: '6px 8px', color: '#2B58C8' };
const rowBox: CSSProperties = { marginTop: 12, border: '1px solid #DCE4EF', borderRadius: 10, overflow: 'hidden' };
const newRow = (): ApplicationQuestion => ({ id: crypto.randomUUID(), question: '', referenceAnswer: '' });

function invalidCriteria(value: string) {
  const lines = value.split(/\r\n?|\n/).filter(item => item.trim());
  return lines.length > 100 || lines.some(item => /^(?:[-*+•—–.。…]+|[(（]?\d+[.)、）]?)$/.test(item.trim()));
}

export function ApplicationTestEditor(props: Props) {
  const { locale, enabled, rows, canEdit, busy, dirty, exportUrl, onChange, onEnabled, onSave } = props;
  const [open, setOpen] = useState<string | null>(rows[0]?.id ?? null);
  const [pending, setPending] = useState<string>();
  const [tried, setTried] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState(false);
  const [saving, setSaving] = useState(false);
  const root = useRef<HTMLElement>(null);
  const [focus, setFocus] = useState<CourseIssue | null>();
  const multi = rows.length > 1;
  const disabled = !canEdit || busy || saving;
  const active = open && !rows.some(r => r.id === open) ? rows[0]?.id : open;
  if (focus !== props.issueFocus) {
    setFocus(props.issueFocus);
    const key = props.issueFocus?.field;
    if (key === 'application.scenario' || key === 'application.referenceAnswer') {
      setOpen((rows.find(r => !(key === 'application.scenario' ? r.question : r.referenceAnswer).trim()) ?? rows[0])?.id ?? null);
    }
  }

  function add() {
    const row = newRow();
    setPending(undefined);
    setOpen(row.id);
    onChange([...rows, row]);
    window.requestAnimationFrame(() => root.current?.querySelector<HTMLTextAreaElement>('[data-testid="application-scenario"]')?.focus());
  }

  function move(index: number, step: number) {
    const next = [...rows];
    [next[index], next[index + step]] = [next[index + step], next[index]];
    setPending(undefined);
    onChange(next);
  }

  async function save() {
    if (disabled) return;
    setTried(true);
    setPending(undefined);
    if (enabled && !rows.length) return add();
    for (const row of rows) {
      const key = enabled && !row.question.trim() ? 'scenario' :
        enabled && !row.referenceAnswer.trim() ? 'answer' :
          invalidCriteria(row.assessmentCriteria ?? '') ? 'question-criteria' : null;
      if (key) {
        if (!enabled) return;
        setOpen(row.id);
        window.requestAnimationFrame(() => root.current?.querySelector<HTMLTextAreaElement>(`[data-testid="application-${key}"]`)?.focus());
        return;
      }
    }
    setSaving(true);
    try { await onSave(); } finally { setSaving(false); }
  }

  async function download() {
    if (!exportUrl || exporting || disabled) return;
    setExporting(true);
    setExportError(false);
    try {
      const result = await fetchFileDownload(exportUrl, 'Application.xlsx', { cache: 'no-store', signal: AbortSignal.timeout(180000) });
      if (!result.blob.size || result.blob.type.includes('json') || result.blob.type.includes('text/html')) {
        setExportError(true);
        return;
      }
      saveFileDownload(result);
    } catch {
      setExportError(true);
    } finally {
      setExporting(false);
    }
  }

  return (
    <section ref={root} style={card} aria-label={courseText(locale, 'course.assessment.application')}>
      <div style={{ ...line, justifyContent: 'space-between', paddingBottom: 12, borderBottom: '1px solid #E8EDF5' }}>
        <div style={line}>
          <h2 style={{ margin: 0, fontSize: 18 }}>{courseText(locale, 'course.assessment.application')}</h2>
          <span style={small}>{courseCount(locale, 'questions', rows.length)}</span>
        </div>
        <div style={line}>
          {canEdit && exportUrl && (
            <button type="button" style={{ ...action, ...line }} disabled={disabled || exporting} onClick={() => void download()}
              title={courseText(locale, 'course.assessment.exportHint')} aria-busy={exporting}>
              <DownloadOutlined aria-hidden />{courseText(locale, exporting ? 'course.assessment.exportBusy' : 'course.assessment.exportQuestions')}
            </button>
          )}
          <label style={{ ...line, fontSize: 14 }}>
            <input type="checkbox" data-testid="application-enabled" disabled={disabled} checked={enabled}
              style={{ appearance: 'none', width: 34, height: 20, borderRadius: 12, margin: 0,
                cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.6 : 1,
                background: `radial-gradient(circle at ${enabled ? 24 : 10}px 10px, #fff 6.5px, transparent 7.5px) ${enabled ? '#2B58C8' : '#65748B'}` }}
              aria-label={courseText(locale, 'course.assessment.enabled')}
              onChange={e => {
                onEnabled(e.target.checked);
                setPending(undefined);
                if (e.target.checked && !rows.length) add();
              }} />
            {courseText(locale, enabled ? 'course.assessment.enabled' : 'course.assessment.off')}
          </label>
        </div>
      </div>
      {exportUrl && canEdit && dirty && <div style={{ ...small, textAlign: 'right', marginTop: 6 }}>{courseText(locale, 'course.assessment.exportDirty')}</div>}
      {exportError && <IssueText>{courseText(locale, 'course.assessment.exportFailed')}</IssueText>}
      <IssueText>{props.issue}</IssueText>
      {!enabled && <p style={small}>{courseText(locale, 'course.assessment.disabledHint')}</p>}
      {!enabled && tried && rows.some(row => invalidCriteria(row.assessmentCriteria ?? '')) && (
        <IssueText>{courseText(locale, 'course.assessment.invalidCriteria')}</IssueText>
      )}
      {enabled && rows.map((row, index) => {
        const expanded = !multi || active === row.id;
        const criteria = row.assessmentCriteria ?? '';
        const questionError = !row.question.trim() && (props.scenarioIssue || (tried && courseText(locale, 'course.assessment.missingQuestion')));
        const answerError = !row.referenceAnswer.trim() && (props.answerIssue || (tried && courseText(locale, 'course.assessment.missingAnswer')));
        const criteriaError = invalidCriteria(criteria) && courseText(locale, 'course.assessment.invalidCriteria');
        const fields = [
          ['question', 'scenario', courseText(locale, 'course.assessment.question'), questionError],
          ['referenceAnswer', 'answer', courseText(locale, 'course.assessment.reference'), answerError],
          ['assessmentCriteria', 'question-criteria', courseText(locale, 'course.assessment.criteria'), criteriaError],
        ] as const;
        const number = index + 1;
        return (
          <div key={row.id} style={multi ? rowBox : undefined}>
            {multi && (
              <div style={{ ...line, background: expanded ? '#F6F9FE' : '#FFF', padding: 6, gap: 3 }}>
                <button type="button" aria-expanded={expanded} style={{ ...action, ...line, minWidth: 0, flex: '1 1 150px', flexWrap: 'nowrap', color: '#25314C' }}
                  onClick={() => { setOpen(expanded ? null : row.id); setPending(undefined); }}>
                  {expanded ? <DownOutlined aria-hidden /> : <RightOutlined aria-hidden />}
                  <strong style={{ whiteSpace: 'nowrap' }}>{courseText(locale, 'course.assessment.number', { number })}</strong>
                  {!expanded && <span style={{ ...small, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{row.question}</span>}
                </button>
                {!expanded && <span style={{ ...small, color: criteria.trim() ? '#08755E' : small.color }}>
                  {courseText(locale, criteria.trim() ? 'course.assessment.hasCriteria' : 'course.assessment.aiOnly')}
                </span>}
                {canEdit && <div style={{ ...line, gap: 2 }}>
                  {index > 0 && <button type="button" style={action} disabled={disabled} aria-label={courseText(locale, 'course.ui.moveUp')} onClick={() => move(index, -1)}><ArrowUpOutlined aria-hidden /></button>}
                  {index < rows.length - 1 && <button type="button" style={action} disabled={disabled} aria-label={courseText(locale, 'course.ui.moveDown')} onClick={() => move(index, 1)}><ArrowDownOutlined aria-hidden /></button>}
                  <button type="button" style={{ ...action, color: '#B42318' }} disabled={disabled} onClick={() => setPending(row.id)}>{courseText(locale, 'course.assessment.remove')}</button>
                </div>}
              </div>
            )}
            {multi && pending === row.id && canEdit && (
              <div role="alert" style={{ ...line, padding: 12 }}>
                <span style={{ flex: '1 1 200px' }}>{courseText(locale, 'course.assessment.deletePrompt', { number })}</span>
                <button type="button" style={buttonStyle} onClick={() => setPending(undefined)}>{courseText(locale, 'common.cancel')}</button>
                <button type="button" style={{ ...buttonStyle, color: '#B42318' }} disabled={disabled} onClick={() => {
                  const next = rows.filter(q => q.id !== row.id);
                  if (expanded) setOpen(next[Math.min(index, next.length - 1)].id);
                  setPending(undefined);
                  onChange(next);
                }}>{courseText(locale, 'course.assessment.confirmDelete')}</button>
              </div>
            )}
            {expanded && <div style={{ padding: multi ? '0 14px 12px' : 0 }}>
              {fields.map(([name, testId, label, error]) => (
                <div key={name} className="field" style={{ ...line, flexDirection: 'column', alignItems: 'stretch', gap: 6, margin: '14px 0 6px' }}>
                  <label className="fieldLabel" htmlFor={`application-${name}`}>{label}</label>
                  <textarea id={`application-${name}`} data-testid={`application-${testId}`} data-issue-field={name === 'question' ? 'scenario' : name}
                    rows={3} aria-invalid={Boolean(error)} aria-required={name !== 'assessmentCriteria'} readOnly={!canEdit} disabled={busy || saving}
                    placeholder={name === 'assessmentCriteria' ? courseText(locale, 'course.assessment.criteriaPlaceholder') : undefined}
                    value={row[name] ?? ''} style={{ ...inputStyle, fontFamily: 'inherit', lineHeight: 1.55, resize: 'vertical', ...(error && { border: '1px solid #b42318' }) }}
                    onChange={event => onChange(rows.map(q => q.id === row.id ? { ...q, [name]: event.target.value } : q))} />
                  <IssueText>{error || null}</IssueText>
                </div>
              ))}
              <div style={small} aria-live="polite">{courseText(locale, criteria.trim() ? 'course.assessment.criteriaProvided' : 'course.assessment.criteriaHint')}</div>
            </div>}
          </div>
        );
      })}
      {canEdit && <div style={{ ...line, marginTop: 16, borderTop: '1px solid #E8EDF5', paddingTop: 14 }}>
        {enabled && <button type="button" style={{ ...buttonStyle, color: '#2B58C8' }} disabled={disabled} onClick={add}>+ {courseText(locale, 'course.assessment.add')}</button>}
        <button type="button" style={{ ...primaryBtn, marginLeft: 'auto' }} disabled={disabled} onClick={() => void save()}>{courseText(locale, 'course.assessment.saveApplication')}</button>
      </div>}
    </section>
  );
}
