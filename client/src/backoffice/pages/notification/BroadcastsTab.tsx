import { useCallback, useEffect, useMemo, useState } from 'react'

import { CloseIcon } from '../../components/icons'
import { Pagination } from '../../components/Pagination'
import type {
  AudienceResponse,
  BroadcastDetailResponse,
  BroadcastDraftInput,
  NotificationBroadcast,
  NotificationLanguage,
} from '../../contracts/notifications'
import { useEmployee } from '../../employeeSession'
import { t } from '../../lib/i18n/messages'
import { useLocale } from '../../lib/navigation'
import { newIdempotencyKey } from '../../lib/idempotencyKey'
import { notificationsApi } from '../../lib/notificationsApi'
import {
  BROADCAST_BODY_MAX_LENGTH,
  BROADCAST_TITLE_MAX_LENGTH,
  broadcastLanguageLabel,
  broadcastPresentation,
  countLabel,
  formatHktDateTime,
  notificationLanguage,
  notificationErrorText,
  readRateLabel,
  validateBroadcastDraft,
} from '../../lib/notificationFormat'
import { NotificationDialog } from './NotificationDialog'
import { NotificationPreview } from './NotificationPreview'
import { SoftBreak } from './SoftBreak'

function errorText(
  locale: ReturnType<typeof useLocale>,
  result: { code?: string; message?: string; error?: string },
): string {
  return notificationErrorText((key) => t(locale, key), result)
}

function statusPill(status: NotificationBroadcast['status']) {
  if (status === 'sent') return 'smPill smPillActive'
  if (status === 'withdrawn') return 'smPill smPillInactive'
  return 'smPill smPillMuted'
}

function statusLabel(locale: ReturnType<typeof useLocale>, status: NotificationBroadcast['status']) {
  return t(
    locale,
    status === 'sent'
      ? 'notification.broadcasts.statusSent'
      : status === 'withdrawn'
        ? 'notification.broadcasts.statusWithdrawn'
        : 'notification.broadcasts.statusDraft',
  )
}

/** Tab 2：广播列表（B04）。草稿/已发/已撤回、收件人数与阅读率、撤回/删除确认。 */
export function BroadcastsTab({
  refreshKey,
  onNew,
  onEdit,
}: {
  refreshKey: number
  onNew: () => void
  onEdit: (broadcast: NotificationBroadcast) => void
}) {
  const locale = useLocale()
  const [rows, setRows] = useState<NotificationBroadcast[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [pending, setPending] = useState<{ kind: 'withdraw' | 'delete'; broadcast: NotificationBroadcast } | null>(null)
  const [busy, setBusy] = useState(false)
  const [detail, setDetail] = useState<BroadcastDetailResponse | null>(null)

  const load = useCallback(async (targetPage = page) => {
    setLoading(true)
    const result = await notificationsApi.broadcasts(targetPage)
    setLoading(false)
    if (result.success) {
      setRows(result.data.broadcasts)
      setTotal(result.data.total)
      setPage(result.data.page)
      setError(null)
    } else {
      setError(errorText(locale, result))
    }
  }, [locale, page])

  useEffect(() => {
    void load(page)
    // reload when a draft/send/withdraw finished in the editor
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, refreshKey])

  async function act(kind: 'withdraw' | 'delete', broadcast: NotificationBroadcast) {
    setBusy(true)
    const result = await notificationsApi.patchBroadcast(broadcast.id, { action: kind })
    setBusy(false)
    setPending(null)
    if (result.success) {
      setNotice(
        t(
          locale,
          kind === 'withdraw' ? 'notification.broadcasts.withdrawn' : 'notification.broadcasts.deleted',
        ),
      )
      setDetail(null)
      await load(page)
    } else {
      setError(errorText(locale, result))
    }
  }

  async function view(id: string) {
    const result = await notificationsApi.broadcast(id)
    if (result.success) setDetail(result.data)
    else setError(errorText(locale, result))
  }

  return (
    <div className="notificationTabBody">
      <div className="notificationListHead">
        <span className="notificationListCount">
          {t(locale, 'notification.broadcasts.count', { count: total })}
        </span>
        <button type="button" className="button buttonCompact" onClick={onNew} data-testid="broadcast-new">
          {t(locale, 'notification.broadcasts.new')}
        </button>
      </div>

      {error ? (
        <div className="alert alertError" role="alert">
          {error}{' '}
          <button type="button" className="linkButton" onClick={() => void load(page)}>
            {t(locale, 'common.retry')}
          </button>
        </div>
      ) : null}
      {notice ? <div className="alert alertOk" role="status">{notice}</div> : null}

      <div className="tableWrap">
        <table className="table notificationTable notificationBroadcastTable" data-testid="broadcast-table">
          <colgroup>
            <col style={{ width: '19%' }} />
            <col style={{ width: '12%' }} />
            <col style={{ width: '10%' }} />
            <col style={{ width: '17%' }} />
            <col style={{ width: '11%' }} />
            <col style={{ width: '15%' }} />
            <col style={{ width: '16%' }} />
          </colgroup>
          <thead>
            <tr>
              <th>{t(locale, 'notification.broadcasts.column')}</th>
              <th>{t(locale, 'notification.broadcasts.audience')}</th>
              <th>{t(locale, 'notification.columns.status')}</th>
              <th>{t(locale, 'notification.broadcasts.sentAt')}</th>
              <th>{t(locale, 'notification.broadcasts.recipientsRead')}</th>
              <th className="notificationNoWrap">{t(locale, 'notification.broadcasts.createdBy')}</th>
              <th aria-label={t(locale, 'notification.columns.actions')} />
            </tr>
          </thead>
          <tbody>
            {rows.map((broadcast) => (
              <tr key={broadcast.id} data-testid={`broadcast-row-${broadcast.id}`}>
                <td className="notificationNameCell">
                  <span className="notificationName">{broadcastPresentation(broadcast, locale).copy.title}</span>
                  {broadcast.status === 'withdrawn' ? (
                    <span className="notificationId">
                      {t(locale, 'notification.broadcasts.withdrawnBy', {
                        date: broadcast.withdrawnAt ? formatHktDateTime(broadcast.withdrawnAt, true, locale) : '—',
                        name: broadcast.withdrawnBy || '—',
                      })}
                    </span>
                  ) : (
                    <span className="notificationId">{broadcastLanguageLabel(broadcast, locale)}</span>
                  )}
                </td>
                <td>
                  {broadcast.audience === 'paid'
                    ? t(locale, 'notification.broadcasts.audiencePaid')
                    : t(locale, 'notification.broadcasts.audienceAll')}
                </td>
                <td>
                  <span className={statusPill(broadcast.status)}>
                    {statusLabel(locale, broadcast.status)}
                  </span>
                </td>
                <td className={broadcast.status === 'withdrawn' ? 'notificationDateTime notificationMutedCell' : 'notificationDateTime'}>
                  {broadcast.sentAt ? formatHktDateTime(broadcast.sentAt, false, locale) : '—'}
                </td>
                <td>
                  {broadcast.status === 'draft' || broadcast.status === 'withdrawn' ? (
                    '—'
                  ) : (
                    <span className="notificationReadCell">
                      <span>{countLabel(broadcast.recipients)}</span>
                      <span className="notificationReadRate">
                        {readRateLabel(broadcast.recipients, broadcast.rate, locale)}
                      </span>
                    </span>
                  )}
                </td>
                <td>{broadcast.createdBy ? <SoftBreak text={broadcast.createdBy} /> : '—'}</td>
                <td>
                  <div className="notificationRowActions">
                    {broadcast.status === 'draft' ? (
                      <>
                        <button type="button" className="linkButton" onClick={() => onEdit(broadcast)}>
                          {t(locale, 'notification.broadcasts.edit')}
                        </button>
                        <button
                          type="button"
                          className="linkButton notificationDangerLink"
                          onClick={() => setPending({ kind: 'delete', broadcast })}
                        >
                          {t(locale, 'notification.broadcasts.delete')}
                        </button>
                      </>
                    ) : (
                      <>
                        <button type="button" className="linkButton" onClick={() => void view(broadcast.id)}>
                          {t(locale, 'notification.broadcasts.view')}
                        </button>
                        {broadcast.status === 'sent' ? (
                          <button
                            type="button"
                            className="linkButton notificationDangerLink"
                            onClick={() => setPending({ kind: 'withdraw', broadcast })}
                          >
                            {t(locale, 'notification.broadcasts.withdraw')}
                          </button>
                        ) : null}
                      </>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!loading && rows.length === 0 ? (
          <p className="smMuted notificationEmpty">{t(locale, 'notification.broadcasts.empty')}</p>
        ) : null}
      </div>

      <Pagination locale={locale} page={page} pageSize={20} total={total} onPageChange={setPage} />
      <div className="notificationInlineNote" role="note">
        <span aria-hidden="true">ⓘ</span>
        <span>{t(locale, 'notification.broadcasts.footer')}</span>
      </div>

      {pending ? (
        <NotificationDialog
          locale={locale}
          title={t(
            locale,
            pending.kind === 'withdraw'
              ? 'notification.broadcasts.withdrawConfirmTitle'
              : 'notification.broadcasts.deleteConfirmTitle',
          )}
          confirmLabel={t(
            locale,
            pending.kind === 'withdraw'
              ? 'notification.broadcasts.withdraw'
              : 'notification.broadcasts.delete',
          )}
          danger
          busy={busy}
          onCancel={() => setPending(null)}
          onConfirm={() => void act(pending.kind, pending.broadcast)}
        >
          {t(
            locale,
            pending.kind === 'withdraw'
              ? 'notification.broadcasts.withdrawConfirmBody'
              : 'notification.broadcasts.deleteConfirmBody',
          )}
        </NotificationDialog>
      ) : null}

      {detail ? (
        <BroadcastDetailDrawer detail={detail} onClose={() => setDetail(null)} />
      ) : null}
    </div>
  )
}

/** View：广播详情（只读）；Sent/Withdrawn 都可看。 */
function BroadcastDetailDrawer({
  detail,
  onClose,
}: {
  detail: BroadcastDetailResponse
  onClose: () => void
}) {
  const locale = useLocale()
  const broadcast = detail.broadcast
  const { messageLocale, copy, alternate } = broadcastPresentation(broadcast, locale)
  return (
    <div
      className="smDrawerBackdrop"
      role="dialog"
      aria-modal="true"
      aria-label={t(locale, 'notification.broadcasts.detailLabel')}
    >
      <div className="smDrawer">
        <div className="smDrawerHead">
          <div>
            <h2 className="smDrawerTitle" lang={messageLocale}>{copy.title}</h2>
            <div className="smDrawerMeta">
              <span className={statusPill(broadcast.status)}>{statusLabel(locale, broadcast.status)}</span>
              <span>{broadcastLanguageLabel(broadcast, locale)}</span>
            </div>
          </div>
          <button type="button" className="modalClose" aria-label={t(locale, 'common.close')} onClick={onClose}>
            <CloseIcon size={16} />
          </button>
        </div>
        <div className="smDrawerBody">
          <section className="smSection">
            <h3 className="smSectionTitle">{t(locale, 'notification.broadcasts.sectionMessage')}</h3>
            <p className="notificationDetailBody" lang={messageLocale}>{copy.message}</p>
            {alternate.title || alternate.message ? (
              <details>
                <summary>{t(locale, messageLocale === 'zh-CN' ? 'notification.english' : 'notification.chinese')}</summary>
                <p className="notificationDetailBody" lang={messageLocale === 'zh-CN' ? 'en-GB' : 'zh-CN'}>
                  {alternate.title}
                  {alternate.message ? ` — ${alternate.message}` : ''}
                </p>
              </details>
            ) : null}
            {broadcast.buttonText ? (
              <p className="notificationDetailLink">
                {broadcast.buttonText} → {broadcast.buttonLink}
              </p>
            ) : null}
          </section>
          <section className="smSection">
            <h3 className="smSectionTitle">{t(locale, 'notification.broadcasts.sectionDelivery')}</h3>
            <dl className="smGrid">
              <dt>{t(locale, 'notification.broadcasts.audience')}</dt>
              <dd>
                {broadcast.audience === 'paid'
                  ? t(locale, 'notification.broadcasts.audiencePaid')
                  : t(locale, 'notification.broadcasts.audienceAll')}
              </dd>
              <dt>{t(locale, 'notification.broadcasts.recipientsRead')}</dt>
              <dd>
                {countLabel(detail.readRate.recipients)} ·{' '}
                {readRateLabel(detail.readRate.recipients, detail.readRate.rate, locale)}
              </dd>
              <dt>{t(locale, 'notification.broadcasts.createdBy')}</dt>
              <dd>{broadcast.createdBy || '—'}</dd>
              <dt>{t(locale, 'notification.broadcasts.sentAt')}</dt>
              <dd>{broadcast.sentAt ? formatHktDateTime(broadcast.sentAt, false, locale) : '—'}</dd>
              <dt>{t(locale, 'notification.broadcasts.withdrawnField')}</dt>
              <dd>
                {broadcast.withdrawnAt
                  ? `${formatHktDateTime(broadcast.withdrawnAt, true, locale)} · ${broadcast.withdrawnBy || '—'}`
                  : '—'}
              </dd>
            </dl>
          </section>
          <NotificationPreview
            copy={copy}
            channel="in_app"
            messageLocale={messageLocale}
            label={t(messageLocale, 'notification.broadcasts.announcement')}
            locale={locale}
            sample={false}
          />
        </div>
      </div>
    </div>
  )
}

/** New / Edit broadcast（B05）：audience + 文案 + 预览 + 保存草稿/立即发送。 */
export function BroadcastEditor({
  broadcast,
  onBack,
  onSaved,
}: {
  broadcast?: NotificationBroadcast
  onBack: () => void
  onSaved: (notice: string) => void
}) {
  const locale = useLocale()
  const editing = Boolean(broadcast)
  const [audiences, setAudiences] = useState<AudienceResponse | null>()
  const [audience, setAudience] = useState<'all' | 'paid'>(broadcast?.audience ?? 'all')
  const [selectedLanguage, setLanguage] = useState<NotificationLanguage>()
  const { language, messageLocale: selectedLocale } = notificationLanguage(locale, selectedLanguage)
  const [titleEn, setTitleEn] = useState(broadcast?.titleEn ?? '')
  const [bodyEn, setBodyEn] = useState(broadcast?.bodyEn ?? '')
  const [titleZh, setTitleZh] = useState(broadcast?.titleZh ?? '')
  const [bodyZh, setBodyZh] = useState(broadcast?.bodyZh ?? '')
  const [buttonText, setButtonText] = useState(broadcast?.buttonText ?? '')
  const [buttonLink, setButtonLink] = useState(broadcast?.buttonLink ?? '')
  const [issues, setIssues] = useState<Array<{ field: string; message: string }>>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [creationId] = useState(() => broadcast ? undefined : newIdempotencyKey())
  const [confirmSend, setConfirmSend] = useState(false)
  const [stopReason, setStopReason] = useState<'sendConflict' | 'sendUnavailable' | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const employee = useEmployee()

  const audienceCount = estimate(audiences?.[audience])
  const loadingCounts = audiences === undefined
  useEffect(() => {
    if (!loadingCounts) return
    let active = true
    void notificationsApi.audiences().then((result) => {
      if (active) setAudiences(result.success && (result.data?.ok ?? true) ? result.data ?? null : null)
    })
    return () => { active = false }
  }, [loadingCounts])

  const draft = useMemo<Required<BroadcastDraftInput>>(
    () => ({
      titleEn: titleEn.trim(),
      bodyEn: bodyEn.trim(),
      titleZh: titleZh.trim() || null,
      bodyZh: bodyZh.trim() || null,
      buttonText: buttonText.trim() || null,
      buttonLink: buttonLink.trim() || null,
      audience,
    }),
    [titleEn, bodyEn, titleZh, bodyZh, buttonText, buttonLink, audience],
  )

  const dirty = useMemo(() => {
    if (!broadcast) {
      return Boolean(
        titleEn || bodyEn || titleZh || bodyZh || buttonText || buttonLink || audience !== 'all',
      )
    }
    return (
      titleEn !== broadcast.titleEn ||
      bodyEn !== broadcast.bodyEn ||
      (titleZh || '') !== (broadcast.titleZh ?? '') ||
      (bodyZh || '') !== (broadcast.bodyZh ?? '') ||
      (buttonText || '') !== (broadcast.buttonText ?? '') ||
      (buttonLink || '') !== (broadcast.buttonLink ?? '') ||
      audience !== broadcast.audience
    )
  }, [audience, bodyEn, bodyZh, broadcast, buttonLink, buttonText, titleEn, titleZh])

  const { copy, messageLocale } = broadcastPresentation(draft, selectedLocale)
  // Only a confirmed send can be retried. Never save over the same ID again after a lost reply.
  const [pending, setPending] = useState<{ id: string; draft: typeof draft } | null>(null)
  const changed = pending && !matchesCopy(pending.draft, draft)
  const locked = busy || confirmSend
  const sendBlocked = locked || !!stopReason || !!changed
  const recovery = stopReason ? t(locale, `notification.broadcasts.${stopReason}`)
    : pending && !busy ? t(locale, changed ? 'notification.broadcasts.sendChanged' : 'notification.broadcasts.sendRetry')
      : null

  function handleFailure(result: { code?: string; status?: number; message?: string; error?: string }) {
    if (result.status === 409 && result.code === 'BROADCAST_CONFLICT') setStopReason('sendConflict')
    else if ((result.status === 409 && result.code === 'BROADCAST_NOT_DRAFT') ||
             (result.status === 404 && result.code === 'NOT_FOUND')) setStopReason('sendUnavailable')
    else setError(errorText(locale, result))
  }

  useEffect(() => {
    if (!dirty) return
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    const onClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null
      if (!target?.closest('a')) return
      if (!window.confirm(t(locale, 'notification.editor.leaveConfirm'))) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    window.addEventListener('beforeunload', beforeUnload)
    document.addEventListener('click', onClick, true)
    return () => {
      window.removeEventListener('beforeunload', beforeUnload)
      document.removeEventListener('click', onClick, true)
    }
  }, [dirty, locale])

  function leave() {
    if (dirty && !window.confirm(t(locale, 'notification.editor.leaveConfirm'))) return
    onBack()
  }

  function validate(): boolean {
    const next = validateBroadcastDraft(draft, locale)
    setIssues(next)
    if (next.length > 0) {
      setError(t(locale, 'notification.errors.INVALID_INPUT'))
      return false
    }
    setError(null)
    return true
  }

  async function saveDraft(): Promise<string | null> {
    const result = broadcast
      ? await notificationsApi.patchBroadcast(broadcast.id, { action: 'update', ...draft })
      : await notificationsApi.createBroadcast({ ...draft, creationId })
    if (!result.success) {
      handleFailure(result)
      return null
    }
    const saved = result.data?.broadcast
    const id = broadcast?.id ?? (result.data?.ok === true && matchesCopy(saved, draft) &&
      saved.status === 'draft' && typeof saved.id === 'string' ? saved.id : null)
    if (!id) setError(t(locale, 'notification.errors.REQUEST_FAILED'))
    return id
  }

  async function onSaveDraft() {
    if (pending || stopReason || locked || !validate()) return
    setBusy(true)
    const id = await saveDraft()
    setBusy(false)
    if (id) onSaved(t(locale, 'notification.broadcasts.saved'))
  }

  async function sendTest() {
    if (!validate()) return
    setBusy(true)
    setNotice(null)
    const result = await notificationsApi.testBroadcast({ ...draft, language })
    setBusy(false)
    if (result.success) setNotice(t(locale, 'notification.broadcasts.testSent', { email: employee.loginEmail }))
    else setError(errorText(locale, result))
  }

  function sendNow() {
    if (sendBlocked || !validate()) return
    setNotice(null)
    setConfirmSend(true)
  }

  async function confirmSendNow() {
    if (busy || !confirmSend || audienceCount === null || stopReason || changed) return
    setBusy(true)
    try {
      const id = pending?.id ?? await saveDraft()
      if (!id) return
      const snapshot = pending?.draft ?? draft
      const result = await notificationsApi.patchBroadcast(id, { action: 'send_confirmed', ...snapshot })
      const count = result.success ? confirmedRecipients(result.data, id, snapshot) : null
      if (count !== null) {
        setPending(null)
        onSaved(t(locale, 'notification.broadcasts.sent', { count }))
      } else {
        setPending({ id, draft: snapshot })
        if (!result.success) handleFailure(result)
      }
    } finally {
      setBusy(false)
      setConfirmSend(false)
    }
  }

  const fieldsByField = new Map(issues.map((issue) => [issue.field, issue.message]))
  const visibleTitle = language === 'en' ? titleEn : titleZh
  const visibleBody = language === 'en' ? bodyEn : bodyZh
  const setVisibleTitle = language === 'en' ? setTitleEn : setTitleZh
  const setVisibleBody = language === 'en' ? setBodyEn : setBodyZh

  const countStatus = t(locale, loadingCounts ? 'notification.broadcasts.estimateLoading' : 'notification.broadcasts.estimateUnavailable')
  const retryCounts = loadingCounts ? null : (
    <button type="button" className="button buttonGhost buttonCompact" onClick={() => setAudiences(undefined)}>
      {t(locale, 'common.retry')}
    </button>
  )

  function audienceHint(value?: number) {
    const count = estimate(value)
    return count === null ? countStatus
      : t(locale, 'notification.broadcasts.audienceAbout', { count: countLabel(count) })
  }

  return (
    <div className="notificationEditor" data-testid="broadcast-editor">
      <div className="notificationBreadcrumb">
        <button type="button" className="notificationCrumbLink" onClick={leave} disabled={locked}>
          {t(locale, 'notification.broadcasts.backToList')}
        </button>
        <span aria-hidden="true">/</span>
        <span>
          {editing
            ? t(locale, 'notification.broadcasts.edit')
            : t(locale, 'notification.broadcasts.newTitle')}
        </span>
      </div>
      <div className="notificationEditorHead">
        <h1 className="notificationEditorTitle">
          {editing
            ? t(locale, 'notification.broadcasts.edit')
            : t(locale, 'notification.broadcasts.newTitle')}
        </h1>
        <div className="notificationEditorActions">
          <button type="button" className="button buttonGhost buttonCompact" onClick={leave} disabled={locked}>
            {t(locale, 'notification.broadcasts.cancel')}
          </button>
          <button type="button" className="button buttonGhost buttonCompact" onClick={() => void onSaveDraft()} disabled={locked || !!pending || !!stopReason}>
            {t(locale, 'notification.broadcasts.saveDraft')}
          </button>
          <button
            type="button"
            className="button buttonGhost buttonCompact"
            onClick={() => void sendTest()}
            disabled={locked}
            data-testid="broadcast-send-test"
          >
            {t(locale, 'notification.sendTestToMe')}
          </button>
          <button type="button" className="button buttonCompact" onClick={sendNow} disabled={sendBlocked} data-testid="broadcast-send-now">
            {t(locale, 'notification.broadcasts.sendNow')}
          </button>
        </div>
      </div>

      {notice ? <div className="alert alertOk" role="status">{notice}</div> : null}
      {error || recovery ? (
        <div className="alert alertError" role="alert">{[error, recovery].filter(Boolean).join(' ')}</div>
      ) : null}

      <div className="notificationEditorGrid notificationBroadcastEditor">
        <div className="notificationEditorForm">
          <div className="notificationField">
            <span className="fieldLabel">{t(locale, 'notification.broadcasts.sendTo')}</span>
            <div className="notificationAudienceCards">
              <button
                type="button"
                className={
                  audience === 'all'
                    ? 'notificationAudienceCard notificationAudienceCardActive'
                    : 'notificationAudienceCard'
                }
                disabled={locked}
                onClick={() => setAudience('all')}
              >
                <span className="notificationRadio" data-checked={audience === 'all'} />
                <span>
                  <strong>{t(locale, 'notification.broadcasts.audienceAll')}</strong>
                  <span className="notificationAudienceHint">
                    {audienceHint(audiences?.all)}
                  </span>
                </span>
              </button>
              <button
                type="button"
                className={
                  audience === 'paid'
                    ? 'notificationAudienceCard notificationAudienceCardActive'
                    : 'notificationAudienceCard'
                }
                disabled={locked}
                onClick={() => setAudience('paid')}
              >
                <span className="notificationRadio" data-checked={audience === 'paid'} />
                <span>
                  <strong>{t(locale, 'notification.broadcasts.audiencePaid')}</strong>
                  <span className="notificationAudienceHint">
                    {audienceHint(audiences?.paid)}
                  </span>
                </span>
              </button>
            </div>
            {!locked && (estimate(audiences?.all) === null || estimate(audiences?.paid) === null) ? retryCounts : null}
          </div>

          <div className="notificationLanguageBar">
            <span className="notificationLanguageSwitch" role="group" aria-label={t(locale, 'common.language')}>
              <button
                type="button"
                className={
                  language === 'en'
                    ? 'notificationLangButton notificationLangButtonActive'
                    : 'notificationLangButton'
                }
                aria-pressed={language === 'en'}
                onClick={() => setLanguage('en')}
              >
                {t(locale, 'notification.english')}
              </button>
              <button
                type="button"
                className={
                  language === 'zh'
                    ? 'notificationLangButton notificationLangButtonActive'
                    : 'notificationLangButton'
                }
                aria-pressed={language === 'zh'}
                onClick={() => setLanguage('zh')}
              >
                {t(locale, 'notification.chinese')}
                {!titleZh && !bodyZh ? (
                  <span className="notificationLangNotSet">{t(locale, 'notification.editor.notSet')}</span>
                ) : null}
              </button>
            </span>
            <span className="notificationLanguageHint">
              {t(locale, 'notification.editor.languageHint')}
            </span>
          </div>

          <label className="field notificationField">
            <span className="notificationFieldHead">
              <span className="fieldLabel">{t(locale, 'notification.broadcasts.title')}</span>
              <span className={visibleTitle.length > BROADCAST_TITLE_MAX_LENGTH ? 'notificationCounter notificationCounterOver' : 'notificationCounter'}>
                {visibleTitle.length} / {BROADCAST_TITLE_MAX_LENGTH}
              </span>
            </span>
            <input
              className={fieldsByField.has(language === 'en' ? 'titleEn' : 'titleZh') ? 'fieldInput notificationFieldInvalid' : 'fieldInput'}
              disabled={locked}
              value={visibleTitle}
              maxLength={BROADCAST_TITLE_MAX_LENGTH}
              onChange={(event) => setVisibleTitle(event.target.value)}
            />
            {fieldsByField.has(language === 'en' ? 'titleEn' : 'titleZh') ? (
              <span className="notificationFieldError">{fieldsByField.get(language === 'en' ? 'titleEn' : 'titleZh')}</span>
            ) : null}
          </label>

          <label className="field notificationField">
            <span className="notificationFieldHead">
              <span className="fieldLabel">{t(locale, 'notification.broadcasts.message')}</span>
              <span className={visibleBody.length > BROADCAST_BODY_MAX_LENGTH ? 'notificationCounter notificationCounterOver' : 'notificationCounter'}>
                {visibleBody.length} / {BROADCAST_BODY_MAX_LENGTH}
              </span>
            </span>
            <textarea
              className={fieldsByField.has(language === 'en' ? 'bodyEn' : 'bodyZh') ? 'fieldInput notificationTextarea notificationFieldInvalid' : 'fieldInput notificationTextarea'}
              disabled={locked}
              value={visibleBody}
              maxLength={BROADCAST_BODY_MAX_LENGTH}
              onChange={(event) => setVisibleBody(event.target.value)}
            />
            {fieldsByField.has(language === 'en' ? 'bodyEn' : 'bodyZh') ? (
              <span className="notificationFieldError">{fieldsByField.get(language === 'en' ? 'bodyEn' : 'bodyZh')}</span>
            ) : null}
          </label>

          <div className="notificationTwoColumn">
            <label className="field notificationField">
              <span className="fieldLabel">{t(locale, 'notification.broadcasts.buttonText')}</span>
              <input
                className="fieldInput"
                disabled={locked}
                value={buttonText}
                maxLength={80}
                placeholder={t(locale, 'notification.broadcasts.buttonPlaceholder')}
                onChange={(event) => setButtonText(event.target.value)}
              />
            </label>
            <label className="field notificationField">
              <span className="fieldLabel">{t(locale, 'notification.broadcasts.buttonLink')}</span>
              <input
                className={fieldsByField.has('button') || fieldsByField.has('buttonLink') ? 'fieldInput notificationFieldInvalid' : 'fieldInput'}
                disabled={locked}
                value={buttonLink}
                maxLength={500}
                placeholder={t(locale, 'notification.broadcasts.linkPlaceholder')}
                onChange={(event) => setButtonLink(event.target.value)}
              />
            </label>
          </div>
          {fieldsByField.has('button') || fieldsByField.has('buttonLink') ? (
            <span className="notificationFieldError">
              {fieldsByField.get('button') ?? fieldsByField.get('buttonLink')}
            </span>
          ) : null}

          <div className="notificationInlineNote" role="note">
            <span aria-hidden="true">ⓘ</span>
            <span>{t(locale, 'notification.broadcasts.sendNowNote')}</span>
          </div>
        </div>

        <NotificationPreview
          copy={copy}
          channel="in_app"
          messageLocale={messageLocale}
          label={t(messageLocale, 'notification.broadcasts.announcement')}
          locale={locale}
          sample={false}
        />
      </div>

      {confirmSend ? (
        <NotificationDialog
          locale={locale}
          title={t(locale, 'notification.broadcasts.sendConfirmTitle')}
          confirmLabel={t(locale, 'notification.broadcasts.sendNow')}
          confirmDisabled={audienceCount === null}
          busy={busy}
          onCancel={() => { if (!busy) setConfirmSend(false) }}
          onConfirm={() => void confirmSendNow()}
        >
          <p className="cardBody" role="status">
            {audienceCount === null ? countStatus
              : t(locale, 'notification.broadcasts.sendConfirmBody', { count: countLabel(audienceCount) })}
          </p>
          {audienceCount === null ? retryCounts : null}
        </NotificationDialog>
      ) : null}
    </div>
  )
}

function estimate(value?: number) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

function matchesCopy(actual: unknown, draft: Required<BroadcastDraftInput>): actual is Record<string, unknown> {
  return !!actual && typeof actual === 'object' &&
    Object.entries(draft).every(([key, value]) => (actual as Record<string, unknown>)[key] === value)
}

function confirmedRecipients(
  data: { ok: true; broadcast?: unknown; recipients?: number },
  id: string,
  draft: Required<BroadcastDraftInput>,
): number | null {
  const count = estimate(data?.recipients)
  const record = data?.broadcast
  if (data?.ok !== true || count === null || !matchesCopy(record, draft)) return null
  return record.id === id && record.status === 'sent' && record.recipients === count ? count : null
}
