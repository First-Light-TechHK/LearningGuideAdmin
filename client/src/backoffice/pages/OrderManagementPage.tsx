import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'

import { CloseIcon, SearchIcon } from '../components/icons'
import { Pagination } from '../components/Pagination'
import { usePageSize } from '../components/paginationState'
import { useEmployee } from '../employeeSession'
import type { ApiResult } from '../lib/api'
import { menuEffectiveLevel } from '../lib/capabilities'
import { categoryLabel } from '../lib/categoryLabel'
import { t } from '../lib/i18n/messages'
import { useLocale } from '../lib/navigation'
import { formatOrderDate, formatOrderDateTime } from '../lib/orderDate'
import { ordersApi, orderStatuses, type OrderDetail, type OrderRow, type OrdersPage, type PaymentResolution, type RefundPreview } from '../lib/ordersApi'
import { actionAllowedAtLevel } from '../rbac/permissions'
import { MenuGuard } from './ModulePages'
import '../orders.css'

const EMPTY_FILTERS = { search: '', product: '', orderStatus: '' }
const EVERYTHING_FILTER = 'scope:everything'
const columns = ['id', 'student', 'product', 'createdAt', 'amount', 'orderStatus', 'validPeriod', 'actions']
const missing = '—'

type Locale = ReturnType<typeof useLocale>

function label(locale: Locale, group: string, value?: string | null) {
  if (!value) return missing
  const key = `orders.${group}.${value}`
  const text = t(locale, key)
  return text === key ? value : text
}

function statusBadge(locale: Locale, status?: string | null) {
  return status ? <span className={`orderBadge orderBadge-${status}`}>{label(locale, 'orderStatusValues', status)}</span> : missing
}

function orderCategory(locale: ReturnType<typeof useLocale>, order: OrderRow) {
  const scope = order.purchaseScope
  if (scope?.kind === 'everything') return t(locale, 'orders.everything')
  const name = scope?.kind === 'category' ? scope.name : scope === undefined ? order.productScope : null
  return name ? categoryLabel(locale, name) : t(locale, 'orders.uncategorized')
}

function displayPeriod(locale: Locale, order: OrderRow) {
  const start = formatOrderDate(locale, order.validFrom)
  const end = formatOrderDate(locale, order.validTo)
  return start === missing || end === missing ? missing : `${start} – ${end}`
}

function amount(locale: string, order: Pick<OrderRow, 'currency' | 'amountMinor'>) {
  if (!/^[a-z]{3}$/i.test(order.currency)) return missing
  const formatter = new Intl.NumberFormat(locale, { style: 'currency', currency: order.currency })
  return formatter.format(order.amountMinor / 10 ** (formatter.resolvedOptions().maximumFractionDigits ?? 2))
}

function orderError(locale: ReturnType<typeof useLocale>, code?: string) {
  switch (code) {
    case 'ORDER_SYNC_RATE_LIMITED': return t(locale, 'orders.rateLimited')
    case 'ORDER_SYNC_CONFLICT': return t(locale, 'orders.syncConflict')
    case 'ORDERS_NOT_CONNECTED': return t(locale, 'orders.notConnected')
    case 'ORDER_NOT_FOUND': return t(locale, 'orders.notFound')
    case 'ORDER_NOT_PAID': return t(locale, 'orders.notPaid')
    case 'ORDER_ACCESS_UNRESOLVED': return t(locale, 'orders.accessUnresolved')
    case 'ORDER_REFUND_UNVERIFIED':
    case 'ORDER_REFUND_CHANGED': return t(locale, 'orders.refundChanged')
    case 'ORDER_REFUND_REVIEW': return t(locale, 'orders.refundReview')
    case 'ORDER_REFUND_IN_PROGRESS': return t(locale, 'orders.refundProcessing')
    case 'ORDER_REFUND_INCOMPLETE': return t(locale, 'orders.refundIncomplete')
    case 'ORDER_REFUND_UNAVAILABLE': return t(locale, 'orders.refundUnavailable')
    default: return t(locale, 'orders.unavailable')
  }
}

export function OrderManagementPage() {
  return <MenuGuard menu="order"><OrderList /></MenuGuard>
}

function OrderList() {
  const locale = useLocale()
  const employee = useEmployee()
  const canEdit = actionAllowedAtLevel(menuEffectiveLevel(employee.role, 'order'), 'EDIT_EXISTING')
  const [filters, setFilters] = useState(EMPTY_FILTERS)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = usePageSize('orders')
  const [revision, setRevision] = useState(0)
  const refresh = useCallback(() => setRevision(value => value + 1), [])
  const [loaded, setLoaded] = useState<{ key: string; result: ApiResult<OrdersPage> }>()
  const [orderId, setOrderId] = useState<string>()
  const title = useRef<HTMLHeadingElement>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const query = new URLSearchParams({ version: '2', ...filters, page: String(page), pageSize: String(pageSize) }).toString()
  const key = `${query}:${revision}`
  const current = loaded?.key === key ? loaded.result : undefined
  const data = current?.data
  const categories = loaded?.result.data?.categories

  useEffect(() => {
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void ordersApi.list(query, controller.signal).then(result => {
        if (!controller.signal.aborted) setLoaded({ key, result })
      })
    }, 150)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [key, query])

  function update(next: Partial<typeof EMPTY_FILTERS>) {
    setFilters(previous => ({ ...previous, ...next }))
    setPage(1)
  }

  function closeDetail() {
    setOrderId(undefined)
    window.requestAnimationFrame(() => {
      const button = opener.current
      if (button?.isConnected) button.focus()
      else title.current?.focus()
    })
  }

  return (
    <section className="card cardGrow orderPage" aria-labelledby="order-page-heading">
      <div className="pageHead"><div>
        <h1 id="order-page-heading" className="cardTitle" ref={title} tabIndex={-1}>{t(locale, 'orders.title')}</h1>
        <p className="cardSubtitle">{t(locale, 'orders.subtitle')}</p>
      </div></div>
      <div className="orderFilters">
        <label className="orderSearch">
          <SearchIcon />
          <input type="search" maxLength={254} aria-label={t(locale, 'orders.search')} placeholder={t(locale, 'orders.search')} value={filters.search} onChange={event => update({ search: event.target.value })} />
        </label>
        <select aria-label={t(locale, 'orders.orderStatus')} value={filters.orderStatus} onChange={event => update({ orderStatus: event.target.value })}>
          <option value="">{t(locale, 'orders.orderStatus')}</option>
          {orderStatuses.map(value => <option key={value} value={value}>{label(locale, 'orderStatusValues', value)}</option>)}
        </select>
        <select aria-label={t(locale, 'orders.categories')} value={filters.product} disabled={categories === undefined} onChange={event => update({ product: event.target.value })}>
          <option value="">{t(locale, 'orders.allCategories')}</option>
          {categories?.map(category => <option key={category.id} value={category.id}>{categoryLabel(locale, category.name)}</option>)}
          <option value={EVERYTHING_FILTER}>{t(locale, 'orders.everything')}</option>
          {filters.product && filters.product !== EVERYTHING_FILTER && !categories?.some(category => category.id === filters.product) && (
            <option value={filters.product} disabled>{categoryLabel(locale, filters.product.slice('category:'.length))}</option>
          )}
        </select>
        <button type="button" className="button buttonGhost" onClick={() => update(EMPTY_FILTERS)}>{t(locale, 'orders.clear')}</button>
      </div>
      {categories === null && <p role="status">{t(locale, 'orders.categoriesUnavailable')}{' '}
        <button type="button" className="button buttonGhost" onClick={() => setRevision(value => value + 1)}>{t(locale, 'common.retry')}</button>
      </p>}
      <div className="tableWrap orderTable" aria-busy={!current}>
        <table className="table" aria-label={t(locale, 'orders.title')}>
          <thead><tr>{columns.map(column => <th key={column} scope="col">{t(locale, `orders.${column}`)}</th>)}</tr></thead>
          <tbody>
            {data?.items.map(order => (
              <tr key={order.id}>
                <td title={order.id}>{order.id}</td><td title={order.studentEmail || undefined}>{order.studentEmail || missing}</td>
                <td>{orderCategory(locale, order)}{' '}<small>Learning Guide</small></td>
                <td>{formatOrderDateTime(locale, order.createdAt)}</td>
                <td>{amount(locale, order)}</td>
                <td>{statusBadge(locale, order.orderStatus ?? order.status)}</td>
                <td>{displayPeriod(locale, order)}</td>
                <td><button type="button" className="button orderView" aria-label={t(locale, 'orders.viewNamed', { id: order.id })} onClick={event => {
                  opener.current = event.currentTarget
                  setOrderId(order.id)
                }}>{t(locale, 'orders.view')}</button></td>
              </tr>
            ))}
            {!data?.items.length && <tr><td colSpan={columns.length} className="orderTableMessage">
              {!current ? <span role="status">{t(locale, 'common.loading')}</span> : current.success ? t(locale, 'orders.empty') : <>
                <span role="alert">{orderError(locale, current.code)}</span>{' '}
                <button className="button buttonGhost" type="button" onClick={() => setRevision(value => value + 1)}>{t(locale, 'common.retry')}</button>
              </>}
            </td></tr>}
          </tbody>
        </table>
      </div>
      {data && <Pagination locale={locale} page={data.page} total={data.total} pageSize={pageSize} onPageChange={setPage} onPageSizeChange={size => { setPageSize(size); setPage(1) }} />}
      {orderId && <OrderDrawer key={orderId} id={orderId} canEdit={canEdit} onClose={closeDetail} onChange={refresh} />}
    </section>
  )
}

function OrderDialog({ className, title, onClose, children }: {
  className: string
  title: string
  onClose: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    dialog?.querySelector<HTMLElement>('[data-order-focus]')?.focus()
    return () => dialog?.close()
  }, [])

  return <dialog className={className} aria-labelledby={titleId} ref={ref} onCancel={event => { event.preventDefault(); onClose() }}>
    <h2 className="visuallyHidden" id={titleId}>{title}</h2>
    {children}
  </dialog>
}

function Details({ fields }: { fields: [string, string][] }) {
  return <dl className="orderDetails">
    {fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
  </dl>
}

function needsManualSync(order: OrderDetail) {
  if (order.historicalPaymentAcceptedAt || order.issueReason === 'duplicate_payment') return false
  if (order.refundFollowUp || order.status === 'refunded' || order.nextRetryAt ||
    order.syncStatus === 'syncing' || order.syncStatus === 'retry') return false
  // A delayed activation alone does not mean automatic recovery has stopped.
  return order.orderStatus === 'review' ||
    (order.orderStatus === 'paid_pending_activation' && order.syncStatus === 'review')
}

function canResolve(order: OrderDetail, action: PaymentResolution) {
  if (!order.reviewRevision || !/^[a-f0-9]{64}$/.test(order.reviewRevision) ||
    !order.actualCurrency || !Number.isSafeInteger(order.actualAmountMinor) ||
    order.status === 'refunded' || order.refundFollowUp || order.syncStatus === 'syncing') return false
  return action === 'accept_historical' ? order.canAcceptHistoricalPayment === true : order.canVerifyMismatchedRefund === true
}

function OrderInformation({ order, identity }: { order: OrderDetail; identity: [string, string][] }) {
  const locale = useLocale()
  const attempt = order.paymentAttempt
  const unpaid = !order.status || order.status === 'processing' || order.status === 'failed'
  const amountKey = order.orderStatus ? 'orders.expectedAmount' : unpaid ? 'orders.amountDue' : 'orders.amount'
  const summary: [string, string][] = [...identity, [t(locale, amountKey), amount(locale, order)]]
  if (order.createdAt) summary.push([t(locale, 'orders.createdAt'), formatOrderDateTime(locale, order.createdAt)])
  if (order.orderStatus === 'pending' && order.checkoutExpiresAt) {
    summary.push([t(locale, 'orders.deadline'), formatOrderDateTime(locale, order.checkoutExpiresAt)])
  }
  if (order.validFrom && order.validTo) summary.push([t(locale, 'orders.validPeriod'), displayPeriod(locale, order)])
  if (order.closedAt) summary.push([t(locale, 'orders.closedAt'), formatOrderDateTime(locale, order.closedAt)])
  if (order.closureReason) summary.push([t(locale, 'orders.closure'), label(locale, 'closureValues', order.closureReason)])
  if (order.replacementOrderId && order.replacementOrderId !== order.id) {
    summary.push([t(locale, 'orders.replacement'), order.replacementOrderId])
  }
  const related = [...new Set(order.relatedOrderIds)].filter(id => id && id !== order.id && id !== order.replacementOrderId)
  if (related.length) summary.push([t(locale, 'orders.relatedOrders'), related.join(', ')])

  const payment: [string, string][] = []
  if (order.actualAmountMinor != null && order.actualCurrency &&
    (order.actualAmountMinor !== order.amountMinor || order.actualCurrency.toLowerCase() !== order.currency.toLowerCase())) {
    payment.push([t(locale, 'orders.actualAmount'), amount(locale, { currency: order.actualCurrency, amountMinor: order.actualAmountMinor })])
  }
  if (order.paymentDate) payment.push([t(locale, 'orders.paymentDate'), formatOrderDateTime(locale, order.paymentDate)])
  else if (order.paymentAttemptAt) payment.push([t(locale, 'orders.paymentAttemptAt'), formatOrderDateTime(locale, order.paymentAttemptAt)])
  if (order.stripeInvoiceId) payment.push([t(locale, 'orders.invoiceId'), order.stripeInvoiceId])
  if (order.stripePaymentIntentId) payment.push([t(locale, 'orders.paymentIntentId'), order.stripePaymentIntentId])
  if (attempt?.processingStage) payment.push([t(locale, 'orders.processingStage'), label(locale, 'processingStages', attempt.processingStage)])
  if (attempt?.reason) payment.push([t(locale, 'orders.failureReason'), label(locale, 'failureReasons', attempt.reason)])
  if (order.status === 'failed' && attempt?.canRetry != null) {
    payment.push([t(locale, 'orders.retryCheckout'), t(locale, attempt.canRetry ? 'orders.retryAvailable' : 'orders.retryUnavailable')])
  }
  const issue = order.issueReason || order.errorCode
  const reasons = new Set<string>()
  if (issue && (order.orderStatus === 'review' || order.orderStatus === 'paid_pending_activation' || order.syncStatus === 'retry')) {
    reasons.add(issue)
    if (order.errorCode === 'payment_mismatch') reasons.add('payment_mismatch')
  }
  if (order.upgradeCancellationPending && (order.renewalRisk || order.orderStatus === 'review')) reasons.add('upgrade_cancellation_pending')
  if (order.renewalRisk && !order.upgradeCancellationPending) reasons.add('renewal_risk')
  if (reasons.size) {
    payment.push([t(locale, 'orders.issueReason'), [...reasons].map(reason => label(locale, 'errors', reason)).join(' · ')])
    if (order.nextRetryAt) payment.push([t(locale, 'orders.nextRetry'), formatOrderDateTime(locale, order.nextRetryAt)])
  }
  if (order.renewalRisk || order.upgradeCancellationPending) {
    if (order.renewalAt) payment.push([t(locale, 'orders.renewalAt'), formatOrderDateTime(locale, order.renewalAt)])
    if (order.renewalAmountMinor != null && order.renewalCurrency) {
      payment.push([t(locale, 'orders.renewalAmount'), amount(locale, { amountMinor: order.renewalAmountMinor, currency: order.renewalCurrency })])
    }
  }
  if (order.historicalPaymentAcceptedAt) {
    payment.push([t(locale, 'orders.acceptedAt'), formatOrderDateTime(locale, order.historicalPaymentAcceptedAt)])
  }

  const present = ([, value]: [string, string]) => !!value && value !== missing
  const paymentFields = payment.filter(present)
  return <>
    <section><h3>{t(locale, 'orders.summary')}</h3>
      <Details fields={summary.filter(present)} />
    </section>
    {(paymentFields.length > 0 || order.receiptAvailable) && <section><h3>{t(locale, 'orders.paymentInformation')}</h3>
      {paymentFields.length > 0 && <Details fields={paymentFields} />}
      {order.receiptAvailable && <a href={ordersApi.receipt(order.id)} target="_blank" rel="noopener noreferrer">{t(locale, 'orders.viewReceipt')}</a>}
    </section>}
  </>
}

function syncFeedback(before: OrderDetail, after: OrderDetail) {
  if (after.syncStatus === 'review') return 'syncConflict'
  if (after.syncStatus === 'retry') return after.nextRetryAt ? 'scheduled' : 'unconfirmed'
  if (after.syncStatus !== 'synced') return 'unconfirmed'
  if (after.status === 'processing') return 'processingPayment'
  if (before.orderStatus !== after.orderStatus || before.status !== after.status) return 'restored'
  if (after.entitlements?.some(grant => grant.state === 'active' &&
    !before.entitlements?.some(old => old.id === grant.id && old.state === 'active'))) return 'accessRestored'
  return 'checked'
}

function OrderDrawer({ id, canEdit, onClose, onChange }: {
  id: string
  canEdit: boolean
  onClose: () => void
  onChange: () => void
}) {
  const locale = useLocale()
  const [detail, setDetail] = useState<ApiResult<OrderDetail>>()
  const [retry, setRetry] = useState(0)
  const [confirmation, setConfirmation] = useState(false)
  const [resolution, setResolution] = useState<{ action: PaymentResolution; revision: string }>()
  const [busy, setBusy] = useState(false)
  const [watch, setWatch] = useState<OrderDetail>()
  const [syncMessage, setSyncMessage] = useState<string>()
  const [error, setError] = useState<string>()
  const [preview, setPreview] = useState<RefundPreview>()
  const [confirmationMessage, setConfirmationMessage] = useState<string>()
  const footerClose = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const controller = new AbortController()
    void ordersApi.detail(id, controller.signal).then(result => {
      if (!controller.signal.aborted) setDetail(result)
    })
    return () => controller.abort()
  }, [id, retry])

  // A 202 confirms registration only. Poll local snapshots, never repeat the POST.
  useEffect(() => {
    if (!watch) return
    const controller = new AbortController()
    let timer: number
    let checks = 0
    const deadline = window.setTimeout(() => {
      controller.abort()
      window.clearTimeout(timer)
      setSyncMessage(t(locale, 'orders.unconfirmed'))
      setWatch(undefined)
      onChange()
    }, 90000)
    async function poll(before: OrderDetail) {
      const result = await ordersApi.detail(before.id, controller.signal)
      if (controller.signal.aborted) return
      if (result.success) setDetail(result)
      const next = result.data
      if (next?.checkedAt && next.checkedAt !== before.checkedAt && next.syncStatus !== 'syncing') {
        setSyncMessage(t(locale, `orders.${syncFeedback(before, next)}`))
      } else if (result.success || !result.status || result.status === 429 || result.status >= 500) {
        timer = window.setTimeout(() => void poll(before), Math.min(++checks * 1500, 5000))
        return
      } else {
        setSyncMessage(t(locale, 'orders.unconfirmed'))
      }
      setWatch(undefined)
      onChange()
    }
    timer = window.setTimeout(() => void poll(watch), 400)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
      window.clearTimeout(deadline)
    }
  }, [watch, locale, onChange])

  async function sync(order: OrderDetail) {
    if (busy || watch) return
    setBusy(true)
    setSyncMessage(undefined)
    const result = await ordersApi.sync(order.id)
    setBusy(false)
    if (result.success && (result.data?.state === 'queued' || result.data?.state === 'running')) {
      setSyncMessage(t(locale, `orders.${result.data.state}`))
      setWatch(order)
    } else {
      setSyncMessage(!result.success && result.code?.startsWith('ORDER_') ? orderError(locale, result.code) : t(locale, 'orders.unconfirmed'))
      setRetry(value => value + 1)
    }
    onChange()
  }

  function cancelConfirmation() {
    if (!busy) setConfirmation(false)
  }

  async function resolvePayment(order: OrderDetail) {
    if (!canEdit || busy || watch || !resolution || resolution.revision !== order.reviewRevision ||
      order.id !== id || !canResolve(order, resolution.action)) return
    setBusy(true)
    setSyncMessage(undefined)
    setConfirmationMessage(undefined)
    const result = await ordersApi.resolvePayment(id, resolution.action, resolution.revision)
    setBusy(false)
    setResolution(undefined)
    if (result.success && result.data?.order?.id === id) {
      setDetail({ success: true, data: result.data.order, error: null })
      setConfirmationMessage(t(locale, resolution.action === 'accept_historical' ? 'orders.accepted' : 'orders.refundRecorded'))
    } else {
      setDetail(undefined)
      setSyncMessage(t(locale, !result.success && result.code === 'ORDER_SYNC_CONFLICT' ? 'orders.reviewChanged' : 'orders.resolutionUnknown'))
      setRetry(value => value + 1)
    }
    onChange()
    window.requestAnimationFrame(() => footerClose.current?.focus())
  }

  async function checkRefund() {
    if (busy) return
    setConfirmation(true)
    setPreview(undefined)
    setError(undefined)
    setBusy(true)
    const result = await ordersApi.previewRefund(id)
    setBusy(false)
    if (result.success) setPreview(result.data)
    else {
      setError(orderError(locale, result.code))
      setRetry(value => value + 1)
    }
  }

  async function confirmRefund() {
    if (busy || !preview?.revision || preview.result !== 'full') return
    setBusy(true)
    setError(undefined)
    const result = await ordersApi.confirmRefund(id, preview.revision)
    setBusy(false)
    if (!result.success) {
      setPreview(undefined)
      setError(result.code?.startsWith('ORDER_') ? orderError(locale, result.code) : t(locale, 'orders.refundUnknown'))
      setRetry(value => value + 1)
      return
    }
    setDetail({ success: true, data: result.data.order, error: null })
    setConfirmationMessage(t(locale, result.data.duplicate || result.data.impact === 'historical' || result.data.impact === 'record' ? 'orders.refundRecorded' : 'orders.confirmed'))
    setConfirmation(false)
    if (detail?.data?.orderStatus) setRetry(value => value + 1)
    onChange()
    window.requestAnimationFrame(() => footerClose.current?.focus())
  }

  const order = detail?.data
  const identity: [string, string][] = order ? [
    [t(locale, 'orders.id'), order.id],
    [t(locale, 'orders.student'), order.studentEmail || missing],
    [t(locale, 'orders.product'), order.product],
  ] : []
  return <>
    <OrderDialog className="orderDrawer" title={t(locale, 'orders.detail')} onClose={onClose}>
      <header>
        <div className="orderDrawerTitle">
          <span aria-hidden="true">{t(locale, 'orders.detail')}</span>
          <button type="button" className="iconButton" data-order-focus aria-label={t(locale, 'common.close')} onClick={onClose}><CloseIcon /></button>
        </div>
        {order && statusBadge(locale, order.orderStatus ?? order.status)}
        {syncMessage && <p role="status">{syncMessage}</p>}
      </header>
      <div className="orderDrawerBody">
        {!detail ? <p role="status">{t(locale, 'common.loading')}</p> : !detail.success ? <>
          <p role="alert">{orderError(locale, detail.code)}</p>
          <button className="button buttonGhost" type="button" onClick={() => { setDetail(undefined); setRetry(value => value + 1) }}>{t(locale, 'common.retry')}</button>
        </> : order && <>
          {confirmationMessage && <p className="orderSuccess" role="status">{confirmationMessage}</p>}
          {canEdit && order.refundFollowUp === 'retry' && <p className="orderError" role="alert">{t(locale, 'orders.refundIncomplete')}</p>}
          <OrderInformation order={order} identity={identity} />
        </>}
      </div>
      <footer>
        <button type="button" className="button buttonGhost" ref={footerClose} onClick={onClose}>{t(locale, 'common.close')}</button>
        {canEdit && order && needsManualSync(order) && !watch &&
          <button type="button" className="button" disabled={busy} onClick={() => void sync(order)}>
          {t(locale, 'orders.sync')}
        </button>}
        {canEdit && order && !watch && canResolve(order, 'accept_historical') &&
          <button type="button" className="button" disabled={busy} onClick={() => setResolution({ action: 'accept_historical', revision: order.reviewRevision! })}>
            {t(locale, 'orders.acceptHistorical')}
          </button>}
        {canEdit && order && !watch && canResolve(order, 'verify_refund') &&
          <button type="button" className="button" disabled={busy} onClick={() => setResolution({ action: 'verify_refund', revision: order.reviewRevision! })}>
            {t(locale, 'orders.verifyRefund')}
          </button>}
        {canEdit && order && !order.canVerifyMismatchedRefund && ((order.canConfirmRefund ?? ((order.orderStatus ?? order.status) === 'paid')) || order.refundFollowUp) &&
          <button type="button" className="button" disabled={busy || !!watch} onClick={() => void checkRefund()}>
          {t(locale, order.refundFollowUp === 'retry' ? 'orders.refundResume' : order.refundFollowUp ? 'orders.refundCheck' : 'orders.confirmTitle')}
        </button>}
      </footer>
    </OrderDialog>
    {resolution && canEdit && order && canResolve(order, resolution.action) && resolution.revision === order.reviewRevision &&
      <OrderDialog className="orderConfirmation" title={t(locale, resolution.action === 'accept_historical' ? 'orders.acceptHistorical' : 'orders.verifyRefund')}
        onClose={() => { if (!busy) setResolution(undefined) }}>
        <div className="orderConfirmationTitle" aria-hidden="true">{t(locale, resolution.action === 'accept_historical' ? 'orders.acceptHistorical' : 'orders.verifyRefund')}</div>
        <p>{t(locale, resolution.action === 'accept_historical' ? 'orders.acceptNotice' : 'orders.verifyNotice')}</p>
        <Details fields={[...identity, [t(locale, 'orders.expectedAmount'), amount(locale, order)],
          [t(locale, 'orders.actualAmount'), amount(locale, { currency: order.actualCurrency!, amountMinor: order.actualAmountMinor! })]]} />
        <footer>
          <button type="button" className="button buttonGhost" data-order-focus disabled={busy} onClick={() => setResolution(undefined)}>{t(locale, 'common.cancel')}</button>
          <button type="button" className="button" disabled={busy} onClick={() => void resolvePayment(order)}>
            {t(locale, busy ? 'orders.confirming' : resolution.action === 'accept_historical' ? 'orders.acceptAction' : 'orders.verifyAction')}
          </button>
        </footer>
      </OrderDialog>}
    {confirmation && order && <OrderDialog className="orderConfirmation" title={t(locale, 'orders.confirmTitle')} onClose={cancelConfirmation}>
      <div className="orderConfirmationTitle" aria-hidden="true">{t(locale, 'orders.confirmTitle')}</div>
      <p>{t(locale, 'orders.stripeNotice')}</p>
      {busy && !preview && <p role="status">{t(locale, 'orders.refundChecking')}</p>}
      {preview && <>
        <Details fields={[...identity, [t(locale, 'orders.amount'), amount(locale, { ...order, amountMinor: preview.amountMinor })],
          [t(locale, 'orders.refundAmount'), amount(locale, { ...order, amountMinor: preview.refundedMinor })]]} />
        <div className="orderNotice" role="status">
          <strong>{t(locale, `orders.verification.${preview.result}`)}</strong>
          {preview.impact && <p>{t(locale, `orders.impact.${preview.impact}`)}</p>}
        </div>
      </>}
      {error && <p className="orderError" role="alert">{error}</p>}
      <footer>
        <button type="button" className="button buttonGhost" data-order-focus disabled={busy} onClick={cancelConfirmation}>{t(locale, 'common.cancel')}</button>
        {preview?.result === 'full' && preview.revision && preview.impact
          ? <button type="button" className="button orderDanger" disabled={busy} onClick={() => void confirmRefund()}>
            {t(locale, busy ? 'orders.confirming' : preview.impact === 'historical' || preview.impact === 'record' ? 'orders.recordAction' : preview.impact === 'repair' ? 'orders.repairAction' : 'orders.confirmAction')}
          </button>
          : <button type="button" className="button" disabled={busy} onClick={() => void checkRefund()}>{t(locale, 'orders.refundCheck')}</button>}
      </footer>
    </OrderDialog>}
  </>
}
