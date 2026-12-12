import { courseText } from '../../lib/i18n/courseText';
import { useState } from 'react';

import type { CourseDetail, TrialSettings, TrialRow } from '../../contracts/course';
import { boRequest } from '../../lib/api';
import { useReportFailure } from './feedback';
import { Chip, TimeInput } from './shared';
import { L, buttonStyle, card, languageLabel, primaryBtn, trialStatusLabel, useNarrowLayout } from './shared-utils';

const PLAN_TERM_OPTIONS = [1, 3, 6, 12];

function planTermLabel(locale: string, months: number): string {
  return months === 12
    ? L(locale, '每年（12个月）', 'Yearly (12 months)')
    : L(locale, `每${months}个月`, `Every ${months} months`);
}

export function CourseTrialSection({
  locale,
  courseId,
  trial,
  course,
  busy,
  setBusy,
  onReload,
  onNotice,
  contentLanguage,
  canManage = true,
}: {
  locale: string;
  courseId: string;
  trial: TrialSettings;
  course: CourseDetail;
  busy: boolean;
  setBusy: (value: boolean) => void;
  onReload: () => Promise<CourseDetail | null | void>;
  onNotice: (message: string) => void;
  contentLanguage: string;
  /** REQ-0236：试看与价格属商业配置，只给 Course=Full；其他角色只读。 */
  canManage?: boolean;
}) {
  const reportFailure = useReportFailure();
  const [enabled, setEnabled] = useState(trial.enabled);
  const [rows, setRows] = useState<TrialRow[]>(trial.rows);
  const [localPlans, setLocalPlans] = useState(course.plans ?? []);
  const languages = trial.learningLanguages?.length ? trial.learningLanguages : [contentLanguage];
  const defaultLanguage = trial.defaultContentLanguage || course.defaultContentLanguage || languages[0] || contentLanguage;
  const [cutoffLanguage, setCutoffLanguage] = useState(contentLanguage);
  const activeCutoffLanguage = languages.includes(cutoffLanguage) ? cutoffLanguage : defaultLanguage;

  const [previousTrial, setPreviousTrial] = useState<typeof trial | null>(null);
  if (previousTrial !== trial) {
    setPreviousTrial(trial);

    setEnabled(trial.enabled);
    setRows(trial.rows);

  }

  const [previousCourse, setPreviousCourse] = useState<typeof course | null>(null);
  if (previousCourse !== course) {
    setPreviousCourse(course);

    setLocalPlans(course.plans ?? []);

  }

  function toggleRow(lessonId: string) {
    setRows((current) => {
      const index = current.findIndex((row) => row.lessonId === lessonId);
      if (index < 0) return current;
      const next = current.map((row, rowIndex) => (rowIndex === index ? { ...row, inTrial: !row.inTrial } : row));
      const target = next[index];
      if (target.inTrial) {
        for (let i = 0; i < index; i++) next[i] = { ...next[i], inTrial: true };
      } else {
        for (let i = index; i < next.length; i++) next[i] = { ...next[i], inTrial: false };
      }
      return next;
    });
  }

  function videoCutoffFor(row: TrialRow, language: string): number | null {
    if (row.videoCutoffByLanguage && Object.prototype.hasOwnProperty.call(row.videoCutoffByLanguage, language)) {
      return row.videoCutoffByLanguage[language] ?? null;
    }
    if (language === defaultLanguage) return row.videoCutoffSeconds;
    return null;
  }

  function textCutoffFor(row: TrialRow, language: string): string | null {
    if (row.textCutoffByLanguage && Object.prototype.hasOwnProperty.call(row.textCutoffByLanguage, language)) {
      return row.textCutoffByLanguage[language] ?? null;
    }
    if (language === defaultLanguage) return row.textCutoffLearningPointId;
    return null;
  }

  function videoDurationFor(row: TrialRow, language: string): number | null {
    const fromRow = row.localizations?.find((loc) => loc.language === language)?.videoDurationSeconds;
    if (fromRow !== undefined) return fromRow;
    const fromCourse = course.lessons
      .find((lesson) => lesson.id === row.lessonId)
      ?.localizations.find((loc) => loc.language === language)?.videoDurationSeconds;
    if (fromCourse !== undefined) return fromCourse;
    return language === defaultLanguage ? row.videoDurationSeconds : null;
  }

  function lessonTitleFor(row: TrialRow, language: string): string {
    const fromRow = row.localizations?.find((loc) => loc.language === language)?.title?.trim();
    if (fromRow) return fromRow;
    const fromCourse = course.lessons
      .find((lesson) => lesson.id === row.lessonId)
      ?.localizations.find((loc) => loc.language === language)
      ?.title?.trim();
    return fromCourse || row.title;
  }

  function setVideoCutoff(lessonId: string, language: string, seconds: number | null) {
    setRows((current) => current.map((row) => row.lessonId === lessonId
      ? {
          ...row,
          videoCutoffByLanguage: { ...(row.videoCutoffByLanguage ?? {}), [language]: seconds },
          ...(language === defaultLanguage ? { videoCutoffSeconds: seconds } : {}),
        }
      : row));
  }

  function setTextCutoff(lessonId: string, language: string, learningPointId: string | null) {
    setRows((current) => current.map((row) => row.lessonId === lessonId
      ? {
          ...row,
          textCutoffByLanguage: { ...(row.textCutoffByLanguage ?? {}), [language]: learningPointId },
          ...(language === defaultLanguage ? { textCutoffLearningPointId: learningPointId } : {}),
        }
      : row));
  }

  function cutoffMissingForLanguage(row: TrialRow, language: string): boolean {
    const needsVideo = trial.learningMode !== 'TEXT_ONLY';
    const needsText = trial.learningMode !== 'VIDEO_ONLY';
    return (needsVideo && videoCutoffFor(row, language) === null) || (needsText && !textCutoffFor(row, language));
  }

  function cutoffMissing(row: TrialRow): boolean {
    return languages.some((language) => cutoffMissingForLanguage(row, language));
  }

  const trialRowsSelected = rows.filter((row) => row.inTrial);
  const hasMissingCutoff = enabled && trialRowsSelected.some((row) => cutoffMissing(row));

  async function saveTrial() {
    setBusy(true);
    const payload = rows
      .filter((row) => row.inTrial)
      .map((row) => {
        const videoCutoffByLanguage: Record<string, number | null> = {};
        const textCutoffByLanguage: Record<string, string | null> = {};
        for (const language of languages) {
          videoCutoffByLanguage[language] = videoCutoffFor(row, language);
          textCutoffByLanguage[language] = textCutoffFor(row, language);
        }
        return {
          lessonId: row.lessonId,
          videoCutoffSeconds: videoCutoffFor(row, defaultLanguage),
          textCutoffLearningPointId: textCutoffFor(row, defaultLanguage),
          videoCutoffByLanguage,
          textCutoffByLanguage,
        };
      });
    const saved = await boRequest(`/api/backoffice/courses/${courseId}/trial`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled, rows: payload }),
    });
    setBusy(false);
    if (saved.success) {
      onNotice(courseText(locale, 'course.trial.trialSettingsSavedEffectiveImmediately'));
      await onReload();
    } else {
      reportFailure(courseText(locale, 'course.trial.saveFailed'), saved);
    }
  }

  function addPlan() {
    setLocalPlans((current) => {
      const used = new Set(current.map((plan) => plan.termMonths));
      const termMonths =
        PLAN_TERM_OPTIONS.find((months) => !used.has(months)) ?? 1;
      return [
        ...current,
        {
          id: `new-${Date.now()}`,
          name: '',
          termMonths,
          amountMinor: 1000,
          currency: 'usd',
          stripeLookupKey: null,
          stripeProductId: null,
          stripePriceId: null,
          lastSyncedAt: null,
          syncError: null,
        },
      ];
    });
  }

  // Stripe 要求同一个 lookup key 只能对应一个有效 Price；同周期套餐必然撞 key。
  const lookupKeyFor = (plan: { termMonths: number }): string =>
    `${course.code}_${plan.termMonths}m`;
  const duplicateLookupKeys = new Set(
    localPlans
      .map((plan) => lookupKeyFor(plan))
      .filter((key, index, all) => all.indexOf(key) !== index),
  );

  async function savePlans() {
    if (duplicateLookupKeys.size > 0) {
      onNotice(L(locale, `以下 Lookup key 重复，请为套餐选择不同计费周期：${[...duplicateLookupKeys].join(', ')}`, `Duplicate lookup keys — pick a different billing period per plan: ${[...duplicateLookupKeys].join(', ')}`));
      return;
    }
    setBusy(true);
    const result = await boRequest<{ plans: typeof localPlans; sync: Array<{ status: string; error?: string }> }>(`/api/backoffice/courses/${courseId}/plans`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        plans: localPlans.map((plan) => ({
          id: plan.id.startsWith('new-') ? undefined : plan.id,
          name: plan.name,
          termMonths: Number(plan.termMonths),
          amountMinor: Number(plan.amountMinor),
          currency: plan.currency,
        })),
      }),
    });
    setBusy(false);
    if (result.success) {
      const failed = result.data.sync.filter((entry) => entry.status === 'FAILED' || entry.status === 'NOT_CONFIGURED');
      onNotice(
        failed.length
          ? `${L(locale, '套餐已保存。Stripe 同步：', 'Plans saved. Stripe sync: ')}${failed.map((entry) => entry.error ?? entry.status).join('; ')}`
          : L(locale, '套餐已保存，Stripe 价格已同步。', 'Plans saved and Stripe prices synced.'),
      );
      await onReload();
    } else {
      reportFailure(L(locale, '保存失败', 'Save failed'), result);
    }
  }

  async function retrySync(planId: string) {
    setBusy(true);
    const result = await boRequest<{ status: string; error?: string }>(`/api/backoffice/courses/${courseId}/plans/${planId}/sync-stripe`, { method: 'POST' });
    setBusy(false);
    if (result.success) {
      onNotice(`${L(locale, 'Stripe 同步：', 'Stripe sync: ')}${result.data.status}${result.data.error ? ` — ${result.data.error}` : ''}`);
      await onReload();
    } else {
      // 重新载入会清掉页面上的失败提示，所以先载入、再报告。
      await onReload();
      reportFailure(L(locale, '同步失败', 'Sync failed'), result);
    }
  }

  const narrow = useNarrowLayout();
  return (
    <div
      data-testid="trial-root"
      tabIndex={-1}
      style={{
        height: '100%',
        minHeight: 0,
        display: 'grid',
        gridTemplateColumns: narrow ? 'minmax(0, 1fr)' : 'minmax(0, 3fr) minmax(0, 2fr)',
        gridTemplateRows: narrow ? 'minmax(0, 1fr) minmax(0, 1fr)' : 'minmax(0, 1fr)',
        gap: 16,
      }}
    >
      <div data-testid="trial-list" data-panel="trial-list" style={{ overflow: 'auto', minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <div style={{ ...card, marginTop: 0, display: 'flex', flexDirection: 'column', ...(narrow ? { flex: '0 0 auto' } : { flex: '1 1 auto', minHeight: 0 }) }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
          <div>
            <h2 className="course-ui-blockTitle">{courseText(locale, 'course.trial.trial')}</h2>
            <p style={{ margin: '6px 0 0', fontSize: 12, opacity: 0.65 }}>{courseText(locale, 'course.trial.trialReferencesRealLearningContent')}</p>
          </div>
          <label style={{ fontSize: 14 }}>
            <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} /> {courseText(locale, 'course.trial.trialEnabled')}
          </label>
        </div>

        {enabled && (
          <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', minHeight: 0, flex: '1 1 auto' }}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
              <span style={{ fontSize: 12, opacity: 0.65 }}>{courseText(locale, 'course.trial.cutOffLanguage')}:</span>
              {languages.map((language) => {
                const langMissing = trialRowsSelected.some((row) => cutoffMissingForLanguage(row, language));
                return (
                  <button
                    key={language}
                    type="button"
                    data-testid={`trial-lang-${language}`}
                    aria-pressed={activeCutoffLanguage === language}
                    onClick={() => setCutoffLanguage(language)}
                    style={{
                      padding: '5px 10px',
                      borderRadius: 999,
                      border: '1px solid ' + (activeCutoffLanguage === language ? '#1D6BFF' : '#D5DCE8'),
                      background: activeCutoffLanguage === language ? '#EAF2FF' : '#fff',
                      color: activeCutoffLanguage === language ? '#1D6BFF' : '#475467',
                      fontSize: 12,
                      cursor: 'pointer',
                    }}
                  >
                    {languageLabel(locale, language)}
                    {language === defaultLanguage ? ` · ${courseText(locale, 'course.trial.default')}` : ''}
                    {trialRowsSelected.length > 0 ? (
                      <span aria-hidden="true" style={{ marginLeft: 4, color: langMissing ? '#b42318' : '#1E7A3C' }}>
                        {langMissing ? '!' : '✓'}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
            <div data-testid="trial-table" data-panel="trial-table" style={narrow ? undefined : { overflow: 'auto', minHeight: 0, flex: '1 1 auto' }}>
            <table className="table" style={{ width: '100%' }}>
              <thead>
                <tr>
                  <th>{courseText(locale, 'course.trial.inTrial')}</th>
                  <th>{courseText(locale, 'course.trial.lesson')}</th>
                  <th>{courseText(locale, 'course.trial.video')}</th>
                  <th>{courseText(locale, 'course.trial.videoCutOff')}</th>
                  <th>{courseText(locale, 'course.trial.textCutOffLp')}</th>
                  <th>{courseText(locale, 'course.trial.status')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const durationSeconds = videoDurationFor(row, activeCutoffLanguage);
                  return (
                  <tr key={row.lessonId} data-trial-lesson={row.lessonId}>
                    <td><input type="checkbox" data-issue-field="trial.lessons" checked={row.inTrial} onChange={() => toggleRow(row.lessonId)} /></td>
                    <td>{row.index}. {lessonTitleFor(row, activeCutoffLanguage)}</td>
                    <td>{durationSeconds ? `${Math.floor(durationSeconds / 60)}:${String(Math.round(durationSeconds % 60)).padStart(2, '0')}` : '—'}</td>
                    <td>
                      <TimeInput key={`${row.lessonId}-${activeCutoffLanguage}`} issueField="trial.cutoff.video" seconds={videoCutoffFor(row, activeCutoffLanguage)} disabled={!row.inTrial} placeholder="mm:ss" onChange={(seconds) => setVideoCutoff(row.lessonId, activeCutoffLanguage, seconds)} style={{ width: 90, padding: 6 }} />
                    </td>
                    <td>
                      <select data-issue-field="trial.cutoff.text" value={textCutoffFor(row, activeCutoffLanguage) ?? ''} disabled={!row.inTrial} onChange={(event) => setTextCutoff(row.lessonId, activeCutoffLanguage, event.target.value || null)} style={{ padding: 6, maxWidth: 220 }}>
                        <option value="">—</option>
                        {row.learningPoints.filter((point) => point.language === activeCutoffLanguage).map((point) => <option key={point.id} value={point.id}>{point.code} · {point.title}</option>)}
                      </select>
                    </td>
                    <td>
                      <Chip tone={row.status === 'READY' ? 'green' : row.status === 'RE_CONFIRM' ? 'amber' : 'grey'}>{trialStatusLabel(locale, row.inTrial ? row.status : 'LOCKED')}</Chip>
                      {row.inTrial && row.status === 'RE_CONFIRM' && (
                        <div style={{ fontSize: 11, color: '#9A6B00', marginTop: 4, maxWidth: 220 }}>
                          {courseText(locale, 'course.trial.videoChangedCheckReConfirm')}
                        </div>
                      )}
                      {row.inTrial && cutoffMissing(row) && (
                        <div style={{ fontSize: 11, color: '#b42318', marginTop: 4 }}>
                          {courseText(locale, 'course.trial.someLanguagesStillNeedCut')}
                        </div>
                      )}
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
            </div>
          </div>
        )}

        {canManage && <div style={{ display: 'flex', gap: 8, marginTop: 14, flexWrap: 'wrap', alignItems: 'center' }}>
          <button
            type="button"
            data-testid="trial-save"
            style={primaryBtn}
            disabled={busy || hasMissingCutoff}
            onClick={() => void saveTrial()}
          >
            {rows.some((row) => row.inTrial && row.status === 'RE_CONFIRM')
              ? courseText(locale, 'course.trial.confirmCutOffsSave')
              : courseText(locale, 'course.trial.saveTrial')}
          </button>
          {hasMissingCutoff && (
            <span style={{ fontSize: 12, color: '#b42318' }}>{courseText(locale, 'course.trial.setCutOffsEveryLearning')}</span>
          )}
        </div>}
      </div>
      </div>

      <div data-testid="trial-pricing" data-panel="trial-pricing" style={{ overflow: 'auto', minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <div style={{ ...card, marginTop: 0, display: 'flex', flexDirection: 'column', ...(narrow ? { flex: '0 0 auto' } : { flex: '1 1 auto', minHeight: 0 }) }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <h2 className="course-ui-blockTitle">{L(locale, '价格（订阅 · USD）', 'Pricing (subscription · USD)')}</h2>
          {canManage && <button type="button" style={buttonStyle} disabled={busy} onClick={addPlan}>{L(locale, '+ 添加套餐', '+ Add plan')}</button>}
        </div>
        <p style={{ margin: '10px 0 0', lineHeight: 1.5 }}>
          {L(locale, '没有有效单课价格时，课程上线后仍纳入所属分类套餐。通过该套餐学习需持有该分类的有效订阅。', 'A course without a valid course price is included in its category plan once published. Access through this plan requires an active subscription to that category.')}
        </p>
        <div data-testid="trial-plans" data-panel="trial-plans" style={narrow ? { marginTop: 12 } : { overflow: 'auto', minHeight: 0, flex: '1 1 auto', marginTop: 12 }}>
          <table className="table" style={{ width: '100%' }}>
            <thead>
              <tr>
                <th>{L(locale, '名称', 'Name')}</th>
                <th>{L(locale, '计费', 'Billing')}</th>
                <th>{L(locale, '金额（美元）', 'Price (USD)')}</th>
                <th>Lookup key</th>
                <th>Stripe</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {localPlans.map((plan) => (
                <tr key={plan.id}>
                  <td><input value={plan.name} onChange={(event) => setLocalPlans((current) => current.map((item) => item.id === plan.id ? { ...item, name: event.target.value } : item))} style={{ padding: 6, width: '100%' }} /></td>
                  <td>
                    <select
                      value={String(plan.termMonths)}
                      onChange={(event) => setLocalPlans((current) => current.map((item) => item.id === plan.id ? { ...item, termMonths: Number(event.target.value) } : item))}
                      style={{ padding: 6, width: 130 }}
                    >
                      {(PLAN_TERM_OPTIONS.includes(plan.termMonths) ? PLAN_TERM_OPTIONS : [...PLAN_TERM_OPTIONS, plan.termMonths].sort((a, b) => a - b)).map((months) => (
                        <option key={months} value={months}>{planTermLabel(locale, months)}</option>
                      ))}
                    </select>
                  </td>
                  <td><input type="number" min={0} step="0.01" value={(plan.amountMinor / 100).toFixed(2)} onChange={(event) => setLocalPlans((current) => current.map((item) => item.id === plan.id ? { ...item, amountMinor: Math.round(Number(event.target.value) * 100) } : item))} style={{ padding: 6, width: 120 }} /></td>
                  <td style={{ fontSize: 12, color: duplicateLookupKeys.has(lookupKeyFor(plan)) ? '#b42318' : undefined }}>
                    {lookupKeyFor(plan)}
                    {duplicateLookupKeys.has(lookupKeyFor(plan)) && (
                      <div>{L(locale, '与其它套餐重复，Stripe 要求每个周期唯一。', 'Same as another plan; Stripe needs a unique key per period.')}</div>
                    )}
                  </td>
                  <td style={{ fontSize: 12 }}>
                    {plan.syncError ? <span style={{ color: '#b42318' }}>{L(locale, '同步失败', 'Failed')}</span> : plan.lastSyncedAt ? <span style={{ color: '#1E7A3C' }}>{L(locale, '已创建', 'Created')}</span> : '—'}
                    {plan.syncError && <div style={{ opacity: 0.75 }}>{plan.syncError}</div>}
                  </td>
                  <td>
                    {canManage && !plan.id.startsWith('new-') && <button type="button" style={{ ...buttonStyle, padding: '4px 8px' }} disabled={busy} onClick={() => void retrySync(plan.id)}>{L(locale, '重试', 'Retry')}</button>}
                  </td>
                </tr>
              ))}
              {localPlans.length === 0 && <tr><td colSpan={6} style={{ textAlign: 'center', padding: 18, opacity: 0.7 }}>{L(locale, '尚未设置单课价格', 'No course price set')}</td></tr>}
            </tbody>
          </table>
        </div>
        {canManage && <div style={{ display: 'flex', gap: 8, marginTop: 14, flexWrap: 'wrap', alignItems: 'center' }}>
          <button type="button" style={primaryBtn} disabled={busy || duplicateLookupKeys.size > 0} onClick={() => void savePlans()}>{L(locale, '保存并同步 Stripe', 'Save & sync Stripe')}</button>
          {duplicateLookupKeys.size > 0 && (
            <span style={{ fontSize: 12, color: '#b42318' }}>{L(locale, '有套餐的计费周期相同，Lookup key 会重复，请先调整。', 'Some plans share a billing period, so their lookup keys clash — adjust them first.')}</span>
          )}
        </div>}
      </div>
      </div>
    </div>
  );
}
