import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'

import { CloseIcon, SearchIcon } from '../components/icons'
import { Pagination } from '../components/Pagination'
import { usePageSize } from '../components/paginationState'
import { useEmployee } from '../employeeSession'
import type { ApiResult } from '../lib/api'
import { menuEffectiveLevel } from '../lib/capabilities'
import { categoryLabel } from '../lib/categoryLabel'
import { t } from '../lib/i18n/messages'
import { useLocale } from '../lib/navigation'
import { ordersApi, orderStatuses, type OrderDetail, type OrderRow, type OrdersPage, type OrderStatus, type RefundPreview } from '../lib/ordersApi'
import { actionAllowedAtLevel } from '../rbac/permissions'
import { MenuGuard } from './ModulePages'
import '../orders.css'

const EMPTY_FILTERS = { search: '', status: '', product: '', from: '', to: '', dateBasis: 'paid' }
const EVERYTHING_FILTER = 'scope:everything'
const columns = ['id', 'student', 'product', 'paymentDate', 'amount', 'paymentStatus', 'validPeriod', 'actions']
const missing = '—'

function statusBadge(locale: ReturnType<typeof useLocale>, status: OrderStatus) {
  return <span className={`orderBadge orderBadge-${status}`}>{t(locale, `orders.status.${status}`)}</span>
}

function orderCategory(locale: ReturnType<typeof useLocale>, order: OrderRow) {
  const scope = order.purchaseScope
  if (scope?.kind === 'everything') return t(locale, 'orders.everything')
  const name = scope?.kind === 'category' ? scope.name : scope === undefined ? order.productScope : null
  return name ? categoryLabel(locale, name) : t(locale, 'orders.uncategorized')
}

function formatDate(locale: string, value: string | null) {
  return value ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(value)) : missing
}

function formatAttemptTime(locale: string, value: string | null | undefined) {
  return value ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(new Date(value)) : missing
}

function displayPeriod(locale: string, order: OrderRow) {
  return order.validFrom && order.validTo ? `${formatDate(locale, order.validFrom)} – ${formatDate(locale, order.validTo)}` : missing
}

function amount(locale: string, order: OrderRow) {
  const formatter = new Intl.NumberFormat(locale, { style: 'currency', currency: order.currency })
  return formatter.format(order.amountMinor / 10 ** (formatter.resolvedOptions().maximumFractionDigits ?? 2))
}

function orderError(locale: ReturnType<typeof useLocale>, code?: string) {
  switch (code) {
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
  const [loaded, setLoaded] = useState<{ key: string; result: ApiResult<OrdersPage> }>()
  const [orderId, setOrderId] = useState<string>()
  const [invalidRange, setInvalidRange] = useState(false)
  const dateFilter = useRef<HTMLDetailsElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const query = new URLSearchParams({ ...filters, page: String(page), pageSize: String(pageSize) }).toString()
  const key = `${query}:${revision}`
  const current = loaded?.key === key ? loaded.result : undefined
  const data = current?.data
  const categories = loaded?.result.data?.categories
  const byAttempt = filters.dateBasis === 'attempt'
  const dateLabel = t(locale, byAttempt ? 'orders.paymentAttemptAt' : 'orders.dateRange')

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

  function applyDates(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const values = new window.FormData(event.currentTarget)
    const from = String(values.get('from') || '')
    const to = String(values.get('to') || '')
    const dateBasis = values.get('dateBasis') === 'attempt' ? 'attempt' : 'paid'
    if (from && to && from > to) {
      setInvalidRange(true)
      return
    }
    setInvalidRange(false)
    if (dateFilter.current) dateFilter.current.open = false
    update({ from, to, dateBasis })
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
        <select aria-label={t(locale, 'orders.paymentStatus')} value={filters.status} onChange={event => update({ status: event.target.value })}>
          <option value="">{t(locale, 'orders.paymentStatus')}</option>
          {orderStatuses.map(status => <option key={status} value={status}>{t(locale, `orders.status.${status}`)}</option>)}
        </select>
        <select aria-label={t(locale, 'orders.categories')} value={filters.product} disabled={categories === undefined} onChange={event => update({ product: event.target.value })}>
          <option value="">{t(locale, 'orders.allCategories')}</option>
          {categories?.map(category => <option key={category.id} value={category.id}>{categoryLabel(locale, category.name)}</option>)}
          <option value={EVERYTHING_FILTER}>{t(locale, 'orders.everything')}</option>
          {filters.product && filters.product !== EVERYTHING_FILTER && !categories?.some(category => category.id === filters.product) && (
            <option value={filters.product} disabled>{categoryLabel(locale, filters.product.slice('category:'.length))}</option>
          )}
        </select>
        <details ref={dateFilter} className="orderDateFilter">
          <summary>{filters.from || filters.to ? `${dateLabel} ${filters.from || missing} – ${filters.to || missing}` : dateLabel}</summary>
          <form key={`${filters.dateBasis}:${filters.from}:${filters.to}`} onSubmit={applyDates} onChange={() => setInvalidRange(false)}>
            <label>{t(locale, 'orders.dateBasis')}
              <select name="dateBasis" defaultValue={filters.dateBasis}>
                <option value="paid">{t(locale, 'orders.paymentDate')}</option>
                <option value="attempt">{t(locale, 'orders.paymentAttemptAt')}</option>
              </select>
            </label>
            <label>{t(locale, 'orders.from')}<input type="date" name="from" defaultValue={filters.from} /></label>
            <label>{t(locale, 'orders.to')}<input type="date" name="to" defaultValue={filters.to} /></label>
            {invalidRange && <p role="alert">{t(locale, 'orders.invalidRange')}</p>}
            <button className="button" type="submit">{t(locale, 'orders.apply')}</button>
          </form>
        </details>
        <button type="button" className="button buttonGhost" onClick={() => {
          if (dateFilter.current) dateFilter.current.open = false
          setInvalidRange(false)
          update(EMPTY_FILTERS)
        }}>{t(locale, 'orders.clear')}</button>
      </div>
      {categories === null && <p role="status">{t(locale, 'orders.categoriesUnavailable')}{' '}
        <button type="button" className="button buttonGhost" onClick={() => setRevision(value => value + 1)}>{t(locale, 'common.retry')}</button>
      </p>}
      <div className="tableWrap orderTable" aria-busy={!current}>
        <table className="table" aria-label={t(locale, 'orders.title')}>
          <thead><tr>{columns.map(column => <th key={column} scope="col">{t(locale, `orders.${column === 'paymentDate' && byAttempt ? 'paymentAttemptAt' : column}`)}</th>)}</tr></thead>
          <tbody>
            {data?.items.map(order => (
              <tr key={order.id}>
                <td title={order.id}>{order.id}</td><td title={order.studentEmail || undefined}>{order.studentEmail || missing}</td>
                <td>{orderCategory(locale, order)}{' '}<small>Learning Guide</small></td>
                <td>{byAttempt ? formatAttemptTime(locale, order.paymentAttemptAt) : formatDate(locale, order.paymentDate)}</td><td>{amount(locale, order)}</td>
                <td>{statusBadge(locale, order.status)}</td><td>{displayPeriod(locale, order)}</td>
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
      {orderId && <OrderDrawer key={orderId} id={orderId} canEdit={canEdit} onClose={closeDetail} onRefund={() => setRevision(value => value + 1)} />}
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

function OrderDrawer({ id, canEdit, onClose, onRefund }: {
  id: string
  canEdit: boolean
  onClose: () => void
  onRefund: () => void
}) {
  const locale = useLocale()
  const [detail, setDetail] = useState<ApiResult<OrderDetail>>()
  const [retry, setRetry] = useState(0)
  const [confirmation, setConfirmation] = useState(false)
  const [busy, setBusy] = useState(false)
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

  function cancelConfirmation() {
    if (!busy) setConfirmation(false)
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
    onRefund()
    window.requestAnimationFrame(() => footerClose.current?.focus())
  }

  const order = detail?.data
  const attempt = order?.paymentAttempt
  const unpaid = order?.status === 'processing' || order?.status === 'failed'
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
        {order && statusBadge(locale, order.status)}
      </header>
      <div className="orderDrawerBody">
        {!detail ? <p role="status">{t(locale, 'common.loading')}</p> : !detail.success ? <>
          <p role="alert">{orderError(locale, detail.code)}</p>
          <button className="button buttonGhost" type="button" onClick={() => { setDetail(undefined); setRetry(value => value + 1) }}>{t(locale, 'common.retry')}</button>
        </> : order && <>
          {confirmationMessage && <p className="orderSuccess" role="status">{confirmationMessage}</p>}
          {canEdit && order.refundFollowUp === 'retry' && <p className="orderError" role="alert">{t(locale, 'orders.refundIncomplete')}</p>}
          <section><h3>{t(locale, 'orders.summary')}</h3>
            <Details fields={[...identity, [t(locale, 'orders.paymentDate'), formatDate(locale, order.paymentDate)], [t(locale, unpaid ? 'orders.amountDue' : 'orders.amount'), amount(locale, order)], [t(locale, 'orders.validPeriod'), displayPeriod(locale, order)]]} />
          </section>
          <section><h3>{t(locale, 'orders.paymentInformation')}</h3>
            <Details fields={[[t(locale, 'orders.invoiceId'), order.stripeInvoiceId || missing], [t(locale, 'orders.paymentIntentId'), order.stripePaymentIntentId || missing]]} />
            {attempt && <Details fields={[
              [t(locale, 'orders.paymentAttemptAt'), formatAttemptTime(locale, order.paymentAttemptAt)],
              ...(attempt.processingStage ? [[t(locale, 'orders.processingStage'), t(locale, `orders.processingStages.${attempt.processingStage}`)] as [string, string]] : []),
              ...(attempt.reason ? [[t(locale, 'orders.failureReason'), t(locale, `orders.failureReasons.${attempt.reason}`)] as [string, string]] : []),
              ...(order.status === 'failed' && attempt.canRetry !== null ? [[t(locale, 'orders.retryCheckout'), t(locale, attempt.canRetry ? 'orders.retryAvailable' : 'orders.retryUnavailable')] as [string, string]] : []),
            ]} />}
            {order.receiptAvailable && <a href={ordersApi.receipt(id)} target="_blank" rel="noopener noreferrer">{t(locale, 'orders.viewReceipt')}</a>}
          </section>
        </>}
      </div>
      <footer>
        <button type="button" className="button buttonGhost" ref={footerClose} onClick={onClose}>{t(locale, 'common.close')}</button>
        {canEdit && order && (order.status === 'paid' || order.refundFollowUp) && <button type="button" className="button" onClick={() => void checkRefund()}>
          {t(locale, order.refundFollowUp === 'retry' ? 'orders.refundResume' : order.refundFollowUp ? 'orders.refundCheck' : 'orders.confirmTitle')}
        </button>}
      </footer>
    </OrderDialog>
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
