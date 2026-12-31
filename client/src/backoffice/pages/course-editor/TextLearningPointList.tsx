import { useMemo, useState, type RefObject } from 'react';
import { courseText } from '../../lib/i18n/courseText';
import { IssueText } from './shared';
import { buttonStyle, inputStyle } from './shared-utils';
import type { TextEditorHandle } from './TextEditor';
import './text-learning-points.css';
import { parseTextLearningPoints, textLearningPointLabel, type TextLearningPoint } from './textLearningPoints';

type TitleDraft = TextLearningPoint & { index: number; value: string };

export function TextLearningPointList({ value, lessonNumber, locale, editable, editor, issue, pointIssue }: {
  value: string;
  lessonNumber: number;
  locale: string;
  editable: boolean;
  editor: RefObject<TextEditorHandle | null>;
  issue: string | null;
  pointIssue: (key: string) => string | null;
}) {
  const points = useMemo(() => parseTextLearningPoints(value), [value]);
  const [draft, setDraft] = useState<TitleDraft | null>(null);

  return (
    <div style={{ marginBottom: 12, fontSize: 13 }}>
      <p style={{ fontSize: 12, color: '#5A6577', marginTop: 4 }}>
        {courseText(locale, 'course.content.onlyHeading1BecomesLearning')}
      </p>
      <IssueText>{issue}</IssueText>
      {points.map((point, index) => {
        const target = { ...point, index };
        const editing = editable && draft?.index === index && draft.code === point.code && draft.heading === point.heading;
        // Missing stamps use the same positional key as the completeness issue.
        const rowIssue = pointIssue(point.code ?? '#' + (index + 1));
        const position = lessonNumber + '.' + (index + 1);
        const { label, positionBadge } = textLearningPointLabel(position, point.heading || courseText(locale, 'course.content.headingText'));
        return (
          <div key={index} className="course-ui-textPointRow" data-testid="text-point" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: '6px 8px', border: rowIssue ? '1px solid #F5C7A8' : '1px solid #E8EDF5', borderRadius: 6, marginTop: 6 }}>
            {editing ? (
              <form style={{ display: 'flex', flex: 1, alignItems: 'center', gap: 6, flexWrap: 'wrap' }} onSubmit={(event) => {
                event.preventDefault();
                if (editor.current?.renamePoint(target, draft.value.trim())) setDraft(null);
              }}>
                <input
                  autoFocus
                  aria-label={courseText(locale, 'course.textEditor.learningPointTitle')}
                  data-testid="text-point-title-input"
                  style={inputStyle}
                  value={draft.value}
                  onChange={(event) => setDraft({ ...draft, value: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      event.preventDefault();
                      setDraft(null);
                    }
                  }}
                />
                <button type="submit" style={buttonStyle} data-testid="text-point-apply">{courseText(locale, 'course.textEditor.applyLearningPointTitle')}</button>
                <button type="button" style={buttonStyle} onClick={() => setDraft(null)}>{courseText(locale, 'common.cancel')}</button>
              </form>
            ) : (
              <>
                <button type="button" data-testid="text-point-jump" onClick={() => editor.current?.locatePoint(target)}
                  style={{ border: 0, background: 'none', color: '#2B58C8', cursor: 'pointer', padding: 0, textAlign: 'left' }}>
                  {positionBadge && <span data-testid="text-point-position" style={{ marginRight: 8, color: '#324E87', background: '#EDF3FC', borderRadius: 4, padding: '2px 5px' }}>{positionBadge}</span>}
                  <span data-testid="text-point-label">{label}</span>
                  <small style={{ color: '#5A6577' }}> · <span data-testid="text-point-code">{point.code ?? courseText(locale, 'course.ui.textPointNewShort')}</span></small>
                </button>
                {editable && <div style={{ display: 'flex', gap: 6 }}>
                  <button type="button" style={buttonStyle} data-testid="text-point-edit" onClick={() => setDraft({ ...target, value: point.heading })}>
                    {courseText(locale, 'course.textEditor.editLearningPointTitle')}
                  </button>
                  <button type="button" className="course-ui-textPointDemote" style={buttonStyle} data-testid="text-point-demote" onClick={() => editor.current?.demotePoint(target)}>
                    {courseText(locale, 'course.textEditor.notLearningPoint')}
                  </button>
                </div>}
              </>
            )}
            <span style={{ fontSize: 11, color: rowIssue ? '#b42318' : '#1E7A3C' }}>
              {rowIssue ?? courseText(locale, 'course.content.ok')}
            </span>
          </div>
        );
      })}
    </div>
  );
}
