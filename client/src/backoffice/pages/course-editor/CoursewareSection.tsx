import { useEffect, useRef, useState } from 'react';
import { Button, Card, Checkbox, Input, InputNumber, Space } from 'antd';
import { boRequest } from '../../lib/api';
import type { CoursewarePlacement, CoursewareVersion } from '../../../api/courseware';
import { useEmployee } from '../../employeeSession';
import { isActionAllowed } from '../../rbac/permissions';
import { courseText } from '../../lib/i18n/courseText';

type Draft = {
  portalLessonId?: string;
  items?: CoursewarePlacement[];
  versions?: { id: string; label: string; title: string; status: 'PUBLISHED' | 'ARCHIVED' | 'WITHDRAWN' | 'DELETED' }[];
};

export function CoursewareSection({ locale, courseId, lessonId, lessonCode, onReload }: {
  locale: string; courseId: string; lessonId: string; lessonCode: string; onReload: () => unknown;
}) {
  const canEdit = isActionAllowed(useEmployee().role, 'course', 'EDIT_EXISTING');
  const [draft, setDraft] = useState<Draft>();
  const [options, setOptions] = useState<CoursewareVersion[]>([]);
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const url = `/api/backoffice/courses/${courseId}/lessons/${lessonId}/courseware`;

  useEffect(() => {
    if (window.location.hash === '#lesson-courseware') anchor.current?.scrollIntoView?.({ block: 'start' });
  }, []);

  useEffect(() => {
    let active = true;
    void Promise.all([
      boRequest<Draft>(url),
      boRequest<CoursewareVersion[]>('/api/backoffice/courses/courseware-options'),
    ]).then(([current, versions]) => {
      if (!active) return;
      if (current.success && versions.success) {
        setDraft(current.data);
        setOptions(versions.data);
      } else {
        setError((current.success ? undefined : current.message) || (versions.success ? undefined : versions.message) || courseText(locale, 'course.courseware.loadFailed'));
      }
    });
    return () => { active = false; };
  }, [locale, url]);

  function setItems(items: CoursewarePlacement[]) {
    setDraft({ ...draft, items });
    setSaved(false);
  }

  async function save() {
    setBusy(true);
    setError('');
    setSaved(false);
    try {
      const result = await boRequest<Draft>(url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ portalLessonId: draft?.portalLessonId || '', items: draft?.items || [] }),
      });
      if (result.success) {
        setDraft({ ...result.data, versions: draft?.versions });
        setSaved(true);
        await onReload();
      } else setError(result.message || courseText(locale, 'course.courseware.saveFailed'));
    } finally { setBusy(false); }
  }

  const items = draft?.items ?? [];
  const title = courseText(locale, 'course.courseware.title');
  return <div id="lesson-courseware" ref={anchor}><Card size="small" title={title} style={{ marginTop: 14 }}>
    {error && <p role="alert">{error}</p>}
    {saved && <p role="status">{courseText(locale, 'course.courseware.saved')}</p>}
    {draft && <fieldset disabled={busy || !canEdit} style={{ border: 0, padding: 0, display: 'grid', gap: 10 }}>
      <label>{courseText(locale, 'course.courseware.portalLessonId')}
        <Input placeholder={lessonCode} value={draft.portalLessonId || ''} onChange={(event) => {
          setDraft({ ...draft, portalLessonId: event.target.value });
          setSaved(false);
        }} />
      </label>
      {items.map((item, index) => {
        const version = options.find((candidate) => candidate.id === item.versionId);
        const savedVersion = draft.versions?.find((candidate) => candidate.id === item.versionId);
        const versionTitle = version ? `${version.manifest.title} · ${version.label}`
          : savedVersion ? `${savedVersion.title} · ${savedVersion.label}` : item.versionId;
        const revise = (change: Partial<CoursewarePlacement>) => setItems(items.map((row, position) => position === index ? { ...row, ...change } : row));
        return <Card key={item.id ?? `${item.versionId}-${index}`} size="small" title={versionTitle}>
          <Space direction="vertical" style={{ width: '100%' }}>
            {!version && savedVersion?.status !== 'ARCHIVED' && <p role="status">{courseText(locale, 'course.courseware.unavailable')}</p>}
            {canEdit && <label>{courseText(locale, 'course.courseware.replace')} <select value={item.versionId} onChange={(event) => {
              if (event.target.value !== item.versionId) revise({ versionId: event.target.value, inputs: {} });
            }}>
              {!version && <option value={item.versionId}>{versionTitle}</option>}
              {options.map((option) => <option key={option.id} value={option.id}>{option.manifest.title} · {option.label}</option>)}
            </select></label>}
            <Checkbox disabled={busy || !canEdit} checked={item.recommend} onChange={(event) => revise({ recommend: event.target.checked })}>{courseText(locale, 'course.courseware.recommend')}</Checkbox>
            <Checkbox disabled={busy || !canEdit} checked={item.scope === 'course'} onChange={(event) => revise({ scope: event.target.checked ? 'course' : 'lesson' })}>{courseText(locale, 'course.courseware.courseScope')}</Checkbox>
            <label>{courseText(locale, 'course.courseware.placement')} <select value={item.position ?? 'after'} onChange={(event) => revise({ position: event.target.value === 'before' ? 'before' : 'after' })}>
              <option value="before">{courseText(locale, 'course.courseware.before')}</option>
              <option value="after">{courseText(locale, 'course.courseware.after')}</option>
            </select></label>
            <Input.TextArea disabled={busy || !canEdit} aria-label={courseText(locale, 'course.courseware.guidance')} placeholder={courseText(locale, 'course.courseware.guidance')} value={item.guide} maxLength={1000} onChange={(event) => revise({ guide: event.target.value })} />
            {Object.entries(version?.manifest.inputs ?? {}).map(([key, field]) => {
              const value = item.inputs[key] ?? field.default;
              const setValue = (next: string | number | boolean) => revise({ inputs: { ...item.inputs, [key]: next } });
              return <label key={key} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {field.label}
                {field.type === 'number' ? <InputNumber disabled={busy || !canEdit} min={field.min} max={field.max} precision={field.integer ? 0 : undefined} value={typeof value === 'number' ? value : null} onChange={(next) => { if (next !== null) setValue(next); }} />
                  : field.type === 'boolean' ? <input type="checkbox" checked={value === true} onChange={(event) => setValue(event.target.checked)} />
                    : <Input disabled={busy || !canEdit} maxLength={240} value={String(value ?? '')} onChange={(event) => setValue(event.target.value)} />}
              </label>;
            })}
            {canEdit && <Button danger disabled={busy} onClick={() => setItems(items.filter((_, position) => position !== index))}>{courseText(locale, 'course.courseware.remove')}</Button>}
          </Space>
        </Card>;
      })}
      {canEdit && <Space wrap>
        <select aria-label={title} value={selected} onChange={(event) => setSelected(event.target.value)}>
          <option value="">{courseText(locale, 'course.courseware.select')}</option>
          {options.map((version) => <option key={version.id} value={version.id}>{version.manifest.title} · {version.label}</option>)}
        </select>
        <Button disabled={!selected || busy || items.length >= 12} onClick={() => {
          setItems([...items, { versionId: selected, scope: 'lesson', recommend: false, guide: '', inputs: {} }]);
          setSelected('');
        }}>{courseText(locale, 'course.courseware.add')}</Button>
        <Button type="primary" loading={busy} onClick={() => void save()}>{courseText(locale, 'course.courseware.save')}</Button>
      </Space>}
    </fieldset>}
  </Card></div>;
}
