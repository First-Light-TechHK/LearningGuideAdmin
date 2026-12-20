import { useCallback, useEffect, useState } from 'react'

import { CloseIcon, SearchIcon } from '../../components/icons'
import { Pagination } from '../../components/Pagination'
import { IN_APP_LOG_STATUSES } from '../../contracts/notifications'
import type {
  NotificationBroadcast,
  NotificationLogStatus,
  NotificationTemplate,
  SendLogDetailResponse,
  SendLogItem,
} from '../../contracts/notifications'
import { t } from '../../lib/i18n/messages'
import { useLocale } from '../../lib/navigation'
import { notificationsApi } from '../../lib/notificationsApi'
import {
  channelLabel,
  defaultSendLogRange,
  formatHktDateTime,
  notificationFailure,
  notificationMetadata,
  notificationErrorText,
  sendLogName,
} from '../../lib/notificationFormat'
import { SoftBreak } from './SoftBreak'

function errorText(
  locale: ReturnType<typeof useLocale>,
  result: { code?: string; message?: string; error?: string },
): string {
  return notificationErrorText((key) => t(locale, key), result)
}

function isInApp(item: { channel: string; status: string }) {
  return item.channel === 'in_app' && IN_APP_LOG_STATUSES.some((status) => status === item.status)
}

function isSubscriptionEntry(item: SendLogItem) {
  return isInApp(item) && !item.broadcastId &&
    (item.category === 'subscription' || (item.category == null && item.templateId?.startsWith('SUB_')))
}

function statusClass(status: NotificationLogStatus): string {
  if (status === 'failed') return 'notificationStatusBadge notificationStatusFailed'
  if (status === 'read') return 'notificationStatusBadge notificationStatusOk'
  if (status === 'delivered') return 'notificationStatusBadge notificationStatusDelivered'
  return 'notificationStatusBadge notificationStatusWithdrawn'
}

function statusText(locale: ReturnType<typeof useLocale>, status: NotificationLogStatus): string {
  const key =
    status === 'delivered'
      ? 'notification.sendLog.statusDelivered'
      : status === 'read'
        ? 'notification.sendLog.statusRead'
        : status === 'withdrawn'
          ? 'notification.sendLog.statusWithdrawn'
          : 'notification.sendLog.statusFailed'
  return t(locale, key)
}

/** Tab 3：发送日志（B06）。筛选、列、详情侧栏、Test 标记、180 天说明。 */
export function SendLogTab({
  templates,
}: {
  templates: NotificationTemplate[]
  broadcasts: NotificationBroadcast[]
}) {
  const locale = useLocale()
  const initialRange = defaultSendLogRange()
  const [recipient, setRecipient] = useState('')
  const [notification, setNotification] = useState('')
  const [status, setStatus] = useState('')
  const [from, setFrom] = useState(initialRange.from)
  const [to, setTo] = useState(initialRange.to)
  const [page, setPage] = useState(1)
  const [items, setItems] = useState<SendLogItem[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [detail, setDetail] = useState<SendLogDetailResponse | null>(null)

  const load = useCallback(
    async (targetPage = page) => {
      setLoading(true)
      const [kind, id] = notification.split(':')
      const result = await notificationsApi.sendLog({
        recipient: recipient.trim() || undefined,
        template: kind === 'template' ? id : undefined,
        status: status || undefined,
        from: from || undefined,
        to: to || undefined,
        page: targetPage,
      })
      setLoading(false)
      if (result.success) {
        const items = result.data.items.filter(isSubscriptionEntry)
        setItems(items)
        setTotal(items.length === result.data.items.length ? result.data.total : items.length)
        setPage(result.data.page)
        setError(null)
      } else {
        setError(errorText(locale, result))
      }
    },
    [from, locale, notification, page, recipient, status, to],
  )

  useEffect(() => {
    void load(1)
    // First load + explicit Search; filters are applied by the button.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function openDetail(id: string) {
    const result = await notificationsApi.sendLogDetail(id)
    if (!result.success) setError(errorText(locale, result))
    else if (result.data.entry.id !== id || !isSubscriptionEntry(result.data.entry) ||
      (result.data.message?.category != null && result.data.message.category !== 'subscription'))
      setError(t(locale, 'notification.errors.NOT_FOUND'))
    else setDetail({ ...result.data, timeline: result.data.timeline.filter(isInApp) })
  }

  return (
    <div className="notificationTabBody">
      <div className="filters notificationFilters">
        <label className="searchField notificationSearch">
          <SearchIcon size={15} />
          <input
            value={recipient}
            placeholder={t(locale, 'notification.sendLog.searchPlaceholder')}
            onChange={(event) => setRecipient(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void load(1)
            }}
          />
        </label>
        <select
          className="filterSelect"
          value={notification}
          onChange={(event) => setNotification(event.target.value)}
          aria-label={t(locale, 'notification.sendLog.notification')}
        >
          <option value="">{t(locale, 'notification.sendLog.allNotifications')}</option>
          {templates.filter((template) => template.category === 'subscription' && template.channels.includes('in_app')).map((template) => (
            <option key={template.id} value={`template:${template.id}`}>
              {notificationMetadata(template, locale).name}
            </option>
          ))}
        </select>
        <select
          className="filterSelect notificationChannelFilter"
          value={status}
          onChange={(event) => setStatus(event.target.value)}
          aria-label={t(locale, 'notification.sendLog.status')}
        >
          <option value="">{t(locale, 'notification.sendLog.allStatuses')}</option>
          {IN_APP_LOG_STATUSES.map((value) => (
            <option key={value} value={value}>
              {statusText(locale, value)}
            </option>
          ))}
        </select>
        <span className="notificationDateRange">
          <input
            className="fieldInput notificationDateInput"
            type="date"
            value={from}
            aria-label={t(locale, 'notification.sendLog.from')}
            onChange={(event) => setFrom(event.target.value)}
          />
          <span aria-hidden="true">–</span>
          <input
            className="fieldInput notificationDateInput"
            type="date"
            value={to}
            aria-label={t(locale, 'notification.sendLog.to')}
            onChange={(event) => setTo(event.target.value)}
          />
        </span>
        <button type="button" className="button buttonCompact" onClick={() => void load(1)} disabled={loading}>
          {t(locale, 'notification.sendLog.search')}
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

      <div className="tableWrap">
        <table className="table notificationTable notificationLogTable" data-testid="send-log-table">
          <colgroup>
            <col style={{ width: '17%' }} />
            <col style={{ width: '24%' }} />
            <col style={{ width: '25%' }} />
            <col style={{ width: '9%' }} />
            <col style={{ width: '14%' }} />
            <col style={{ width: '11%' }} />
          </colgroup>
          <thead>
            <tr>
              <th>{t(locale, 'notification.sendLog.sentAt')}</th>
              <th>{t(locale, 'notification.sendLog.recipient')}</th>
              <th>{t(locale, 'notification.sendLog.notification')}</th>
              <th>{t(locale, 'notification.sendLog.channel')}</th>
              <th>{t(locale, 'notification.sendLog.status')}</th>
              <th aria-label={t(locale, 'notification.columns.actions')} />
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.id} data-testid={`send-log-row-${item.id}`}>
                <td className="notificationDateTime">{formatHktDateTime(item.occurredAt, false, locale)}</td>
                <td className="notificationRecipientCell">
                  <span>{item.recipientEmail ? <SoftBreak text={item.recipientEmail} /> : '—'}</span>
                  {item.recipientName ? <span className="notificationId">{item.recipientName}</span> : null}
                </td>
                <td className="notificationLogNotificationCell">
                  <div>
                    <span>{sendLogName(item, locale)}</span>
                    {item.isTest ? <span className="smPill smPillWarn notificationTestTag">{t(locale, 'notification.sendLog.test')}</span> : null}
                  </div>
                  {item.templateId ? <div className="notificationId"><SoftBreak text={item.templateId} /></div> : null}
                </td>
                <td>{channelLabel(item.channel, locale)}</td>
                <td>
                  <span className={statusClass(item.status)}>{statusText(locale, item.status)}</span>
                  {item.status === 'failed' && item.failureReason ? (
                    <span className="notificationFailure">{notificationFailure(item.failureReason, locale)}</span>
                  ) : null}
                </td>
                <td>
                  <button type="button" className="linkButton" onClick={() => void openDetail(item.id)}>
                    {t(locale, 'notification.sendLog.view')}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!loading && items.length === 0 ? (
          <p className="smMuted notificationEmpty">{t(locale, 'notification.sendLog.empty')}</p>
        ) : null}
      </div>

      <div className="notificationLogFooter">
        <span>{t(locale, 'notification.sendLog.footer')}</span>
        <Pagination locale={locale} page={page} pageSize={20} total={total} onPageChange={(next) => void load(next)} />
      </div>

      {detail ? <SendLogDrawer detail={detail} onClose={() => setDetail(null)} /> : null}
    </div>
  )
}

function SendLogDrawer({
  detail,
  onClose,
}: {
  detail: SendLogDetailResponse
  onClose: () => void
}) {
  const locale = useLocale()
  return (
    <div className="smDrawerBackdrop" role="dialog" aria-modal="true" aria-label={t(locale, 'notification.sendLog.detailLabel')}>
      <div className="smDrawer">
        <div className="smDrawerHead">
          <div>
            <h2 className="smDrawerTitle">{t(locale, 'notification.sendLog.detailTitle')}</h2>
            <div className="smDrawerMeta">
              <span>{sendLogName(detail.entry, locale)}</span>
              <span>{formatHktDateTime(detail.entry.occurredAt, false, locale)}</span>
              {detail.isTest ? <span className="smPill smPillWarn">{t(locale, 'notification.sendLog.test')}</span> : null}
            </div>
          </div>
          <button type="button" className="modalClose" aria-label={t(locale, 'common.close')} onClick={onClose}>
            <CloseIcon size={16} />
          </button>
        </div>
        <div className="smDrawerBody">
          <section className="smSection">
            <h3 className="smSectionTitle">
              {t(locale, 'notification.sendLog.messageAsSent')}
            </h3>
            {detail.message ? (
              <>
                <p className="notificationDetailTitle">{detail.message.title}</p>
                <p className="notificationDetailBody">{detail.message.body}</p>
                {detail.message.buttonText ? (
                  <p className="notificationDetailLink">{detail.message.buttonText}</p>
                ) : null}
                <div className="smDrawerMeta">
                  {[
                    `${t(locale, 'notification.sendLog.language')}: ${t(locale, detail.message.language === 'zh' ? 'notification.sendLog.languages.zh' : 'notification.sendLog.languages.en')}`,
                    detail.message.category ? t(locale, `notification.categories.${detail.message.category}`) : null,
                    detail.message.readAt
                      ? t(locale, 'notification.sendLog.readAt', { date: formatHktDateTime(detail.message.readAt, false, locale) })
                      : null,
                    detail.message.withdrawnAt
                      ? t(locale, 'notification.sendLog.withdrawnAt', { date: formatHktDateTime(detail.message.withdrawnAt, false, locale) })
                      : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              </>
            ) : (
              <p className="smMuted">{t(locale, 'notification.sendLog.noMessage')}</p>
            )}
          </section>
          <section className="smSection">
            <h3 className="smSectionTitle">{t(locale, 'notification.sendLog.timeline')}</h3>
            <ul className="notificationTimeline">
              {detail.timeline.map((event, index) => (
                <li key={`${event.status}-${index}`}>
                  <span className={statusClass(event.status)}>{statusText(locale, event.status)}</span>
                  <span>{formatHktDateTime(event.occurredAt, false, locale)}</span>
                  {event.failureReason ? <span className="notificationFailure">{notificationFailure(event.failureReason, locale)}</span> : null}
                </li>
              ))}
            </ul>
          </section>
          <section className="smSection">
            <h3 className="smSectionTitle">{t(locale, 'notification.sendLog.details')}</h3>
            <dl className="smGrid">
              <dt>{t(locale, 'notification.sendLog.recipient')}</dt>
              <dd>
                {detail.entry.recipientEmail}
                {detail.entry.recipientName ? ` · ${detail.entry.recipientName}` : ''}
              </dd>
              <dt>{t(locale, 'notification.sendLog.channel')}</dt>
              <dd>{channelLabel(detail.entry.channel, locale)}</dd>
              <dt>{t(locale, 'notification.sendLog.status')}</dt>
              <dd>{statusText(locale, detail.entry.status)}</dd>
              {detail.entry.failureReason ? (
                <>
                  <dt>{t(locale, 'notification.sendLog.failureReason')}</dt>
                  <dd>{notificationFailure(detail.entry.failureReason, locale)}</dd>
                </>
              ) : null}
              <dt>{t(locale, 'notification.sendLog.related')}</dt>
              <dd>{detail.entry.related || '—'}</dd>
            </dl>
          </section>
        </div>
      </div>
    </div>
  )
}
