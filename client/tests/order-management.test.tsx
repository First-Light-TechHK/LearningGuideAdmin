import './support/dom'

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { EmployeeContext } from '../src/backoffice/employeeSession'
import { formatOrderDate, formatOrderDateTime } from '../src/backoffice/lib/orderDate'
import type { OrderDetail, OrderRow } from '../src/backoffice/lib/ordersApi'
import { OrderManagementPage } from '../src/backoffice/pages/OrderManagementPage'
import { employee, installFakeServer } from './support/helpdesk-fake'

const categories = ['Science', 'Chinese Humanities', 'European Humanities', 'Society']
  .map(name => ({ id: `category:${name}`, name }))

const order: OrderRow = {
  id: 'order-science', studentEmail: 'student@example.test', product: 'Science · PC · 6 months', productScope: 'Science',
  purchaseScope: { kind: 'category', name: 'Science' }, paymentDate: null, validFrom: null, validTo: null,
  amountMinor: 3900, currency: 'usd', status: 'paid',
}
const everything: OrderRow = { ...order, id: 'all', purchaseScope: { kind: 'everything' } }

function renderOrders(locale: 'zh-CN' | 'en-GB', role: 'ADMIN' | 'COURSE_CREATOR' = 'COURSE_CREATOR') {
  render(
    <MemoryRouter initialEntries={[`/${locale}/order`]}>
      <EmployeeContext.Provider value={employee(role)}>
        <Routes><Route path="/:locale/order" element={<OrderManagementPage />} /></Routes>
      </EmployeeContext.Provider>
    </MemoryRouter>,
  )
}

const pending: OrderRow = { ...order, status: null, paymentStatus: null, orderStatus: 'pending', orderType: 'upgrade',
  syncStatus: 'retry', createdAt: '2026-12-28T09:00:00Z', checkoutExpiresAt: '2026-12-29T09:00:00Z' }

function supportDialog() {
  const dialog = window.HTMLDialogElement.prototype
  if (typeof dialog.showModal === 'function') return () => {}
  dialog.showModal = function () { this.open = true }
  dialog.close = function () { this.open = false }
  return () => {
    Reflect.deleteProperty(dialog, 'showModal')
    Reflect.deleteProperty(dialog, 'close')
  }
}

test('order times and service dates follow Hong Kong midnight for both operator languages', () => {
  for (const [instant, en, zh, time] of [
    ['2027-04-13T00:00:00Z', '13 Apr 2027', '2027年4月13日', '08:00'],
    ['2027-04-13T15:59:59.999Z', '13 Apr 2027', '2027年4月13日', '23:59'],
    ['2027-04-13T16:00:00Z', '14 Apr 2027', '2027年4月14日', '00:00'],
    ['2027-04-13T18:00:00Z', '14 Apr 2027', '2027年4月14日', '02:00'],
    ['2027-04-13T23:59:59Z', '14 Apr 2027', '2027年4月14日', '07:59'],
    ['2027-08-31T16:00:00Z', '1 Sep 2027', '2027年9月1日', '00:00'],
    ['2026-12-31T18:00:00Z', '1 Jan 2027', '2027年1月1日', '02:00'],
    ['2028-02-28T16:00:00Z', '29 Feb 2028', '2028年2月29日', '00:00'],
    ['2028-02-29T16:00:00Z', '1 Mar 2028', '2028年3月1日', '00:00'],
    ['2027-04-14T02:00:00+08:00', '14 Apr 2027', '2027年4月14日', '02:00'],
  ]) {
    assert.equal(formatOrderDate('en-GB', instant), en)
    assert.equal(formatOrderDate('zh-CN', instant), zh)
    assert.equal(formatOrderDateTime('en-GB', instant), en + ', ' + time)
    assert.equal(formatOrderDateTime('zh-CN', instant), zh + ' ' + time)
  }
  assert.equal(formatOrderDateTime('en-GB', '2027-01-01'), '1 Jan 2027')
  assert.equal(formatOrderDateTime('zh-CN', '2027-01-01'), '2027年1月1日')
  for (const value of [null, undefined, '', 'invalid', '2027-02-29T18:00:00Z', '2027-01-01T02:00:00']) {
    assert.equal(formatOrderDate('en-GB', value), '—')
    assert.equal(formatOrderDateTime('zh-CN', value), '—')
  }
})

for (const [locale, createdLabel, paidLabel, created, paid, period] of [
  ['en-GB', 'Order Date (HKT)', 'Payment Date (HKT)', '1 Jan 2027, 01:55', '1 Jan 2027, 02:00', '1 Jan 2027 – 1 Jul 2027'],
  ['zh-CN', '下单时间（HKT）', '支付日期（HKT）', '2027年1月1日 01:55', '2027年1月1日 02:00', '2027年1月1日 – 2027年7月1日'],
] as const) {
  test(`order list and drawer agree on HKT across the year boundary in ${locale}`, async () => {
    const server = installFakeServer()
    const restore = supportDialog()
    const record: OrderRow = { ...order, orderStatus: 'paid', createdAt: '2026-12-31T17:55:00Z',
      paymentDate: '2026-12-31T18:00:00Z', validFrom: '2026-12-31T18:00:00Z', validTo: '2027-06-30T18:00:00Z' }
    try {
      server.on('GET', '/api/orders', { data: { items: [record], categories, total: 1, page: 1, pageSize: 10 } })
      server.on('GET', '/api/orders/' + record.id, { data: record })
      renderOrders(locale)
      const row = within(await screen.findByRole('row', { name: /order-science/ }))
      assert.ok(screen.getByRole('columnheader', { name: createdLabel }))
      assert.ok(row.getByRole('cell', { name: created }))
      assert.ok(row.getByRole('cell', { name: period }))
      fireEvent.click(row.getByRole('button'))
      const drawer = within(await screen.findByRole('dialog'))
      assert.equal((await drawer.findByText(paidLabel)).nextElementSibling?.textContent, paid)
      assert.equal(drawer.getByText(createdLabel).nextElementSibling?.textContent, created)
      assert.ok(drawer.getByText(period))
      assert.equal(drawer.queryByText(/UTC/), null)
    } finally {
      cleanup()
      server.restore()
      restore()
    }
  })
}

test('v2 keeps payment status, category and Stripe search without hidden filters', async () => {
  const server = installFakeServer()
  try {
    server.on('GET', '/api/orders', { data: { items: [pending], categories, total: 1, page: 1, pageSize: 10 } })
    renderOrders('en-GB')
    const pendingRow = within(await screen.findByRole('row', { name: /order-science/ }))
    const stateCell = pendingRow.getByText('Pending').closest('td')!
    assert.equal(stateCell.textContent, 'Pending')
    assert.equal(pendingRow.queryByText(/Payment Date/), null)
    assert.equal(screen.getByRole('columnheader', { name: 'Order Date (HKT)' }).textContent, 'Order Date (HKT)')
    assert.equal(screen.queryByRole('combobox', { name: 'Sync Status' }), null)
    assert.equal(screen.queryByRole('combobox', { name: 'Order Type' }), null)
    assert.equal(screen.queryByLabelText('Filter dates by'), null)
    assert.equal(screen.queryByRole('checkbox', { name: 'Orders with issues only' }), null)
    assert.equal(screen.queryByRole('button', { name: 'Reconciliation Issues' }), null)
    assert.equal(screen.queryByRole('columnheader', { name: 'Sync Status' }), null)
    assert.equal(screen.queryByText('Order Status'), null)
    assert.ok(screen.getByRole('columnheader', { name: 'Payment Status' }))
    assert.equal(screen.getAllByRole('columnheader').length, 8)
    assert.deepEqual(Array.from(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Payment Status' }).options, option => option.value),
      ['', 'pending', 'processing', 'paid_pending_activation', 'review', 'paid', 'failed', 'canceled', 'expired', 'refunded'])
    assert.equal(pendingRow.getAllByRole('cell').length, screen.getAllByRole('columnheader').length)
    assert.equal(pendingRow.queryByText('Retry Scheduled'), null)
    assert.equal(server.calls.at(-1)?.query.get('version'), '2')
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'cs_Test123' } })
    fireEvent.change(screen.getByRole('combobox', { name: 'Payment Status' }), { target: { value: 'pending' } })
    await screen.findByRole('row', { name: /order-science/ })
    const query = server.calls.at(-1)?.query
    assert.equal(query?.get('search'), 'cs_Test123')
    assert.equal(query?.get('orderStatus'), 'pending')
    for (const key of ['orderType', 'syncStatus', 'status', 'issuesOnly', 'dateBasis', 'from', 'to']) {
      assert.equal(query?.has(key), false, key)
    }
    assert.ok(server.calls.every(call => call.path === '/api/orders'))
  } finally {
    cleanup()
    server.restore()
  }
})

test('readers see the reason and payment evidence in the drawer but no technical panels or actions', async () => {
  const server = installFakeServer()
  const restore = supportDialog()
  try {
    const review = { ...pending, status: 'paid', orderStatus: 'review', paymentStatus: 'paid', actualCurrency: 'cny',
      actualAmountMinor: 1000, stripeCheckoutSessionId: 'cs_bound', syncStatus: 'review', errorCode: 'payment_mismatch',
      canConfirmRefund: true, stripeInvoiceId: 'in_bound', stripePaymentIntentId: 'pi_bound',
      canAcceptHistoricalPayment: true, canVerifyMismatchedRefund: true, reviewRevision: 'a'.repeat(64),
      activities: [{ action: 'created', createdAt: pending.createdAt }], entitlements: [{ id: 'grant' }] }
    server.on('GET', '/api/orders', { data: { items: [review], categories, total: 1, page: 1, pageSize: 10 } })
    server.on('GET', '/api/orders/' + pending.id, { data: review })
    renderOrders('en-GB')
    fireEvent.click(await screen.findByRole('button', { name: 'View order order-science' }))
    const dialog = await screen.findByRole('dialog', { name: 'Order Detail' })
    const drawer = within(dialog)
    assert.ok(await drawer.findByText('Payment amount or currency mismatch'))
    assert.equal(drawer.getAllByText('Review required').length, 1)
    assert.equal(dialog.querySelectorAll('section').length, 2)
    assert.equal(drawer.queryByText(/^(Payment Status|Stripe payment result|Order Status|Sync Status|cs_bound|—)$/), null)
    assert.ok(drawer.getByText(/10\.00/))
    assert.ok(drawer.getByText('in_bound'))
    assert.ok(drawer.getByText('pi_bound'))
    assert.equal(drawer.queryByRole('button', { name: 'Sync with Stripe' }), null)
    assert.equal(drawer.queryByRole('button', { name: 'Review historical payment' }), null)
    assert.equal(drawer.queryByRole('button', { name: 'Verify existing refund' }), null)
    assert.equal(drawer.queryByRole('button', { name: 'Confirm Refund & Revoke Access' }), null)
    assert.equal(server.calls.some(call => call.method === 'POST' || call.path.includes('/reconciliation/')), false)
  } finally {
    cleanup()
    server.restore()
    restore()
  }
})

test('an editor checks a historical payment before accepting it and cannot silently replay the action', async () => {
  const server = installFakeServer()
  const restore = supportDialog()
  const path = '/api/orders/' + order.id
  const revision = 'a'.repeat(64)
  const review = { ...order, orderStatus: 'review', errorCode: 'payment_mismatch', syncStatus: 'review', reviewRevision: revision,
    actualCurrency: 'cny', actualAmountMinor: 26000, canAcceptHistoricalPayment: true }
  const paid = { ...review, orderStatus: 'paid', canAcceptHistoricalPayment: false, syncStatus: 'synced',
    historicalPaymentAcceptedAt: '2026-12-29T08:15:00Z' }
  try {
    let accepted = false
    server.on('GET', '/api/orders', () => ({ data: { items: [accepted ? paid : review], categories, total: 1, page: 1, pageSize: 10 } }))
    server.on('GET', path, () => ({ data: accepted ? paid : review }))
    server.on('POST', path + '/resolve-payment', () => {
      accepted = true
      return { data: { order: paid } }
    })
    renderOrders('zh-CN', 'ADMIN')
    fireEvent.click(await screen.findByRole('button', { name: '查看订单 ' + order.id }))
    const drawer = within(await screen.findByRole('dialog'))
    const open = await drawer.findByRole('button', { name: '核实历史收款' })
    fireEvent.click(open)
    const confirm = within(await screen.findByRole('dialog', { name: '核实历史收款' }))
    assert.ok(confirm.getByText(/260\.00/))
    assert.ok(confirm.getByText(/39\.00/))
    fireEvent.click(confirm.getByRole('button', { name: '取消' }))
    assert.equal(server.calls.some(call => call.method === 'POST'), false)
    fireEvent.click(open)
    const action = await screen.findByRole('button', { name: '确认接受收款' })
    fireEvent.click(action)
    fireEvent.click(action)
    assert.ok(await drawer.findByText('已确认接受该笔历史收款。'))
    assert.equal(drawer.getByText('历史收款确认时间（HKT）').nextElementSibling?.textContent, '2026年12月29日 16:15')
    assert.equal(drawer.queryByRole('button', { name: '核实历史收款' }), null)
    assert.deepEqual(server.callsTo('POST', path + '/resolve-payment').map(call => call.body), [{ action: 'accept_historical', revision }])
    assert.ok(await screen.findByRole('cell', { name: '已支付' }))
  } finally {
    cleanup()
    server.restore()
    restore()
  }
})

test('review shows related orders and renewal risk once and never treats a stale refund check as success', async () => {
  const server = installFakeServer()
  const restore = supportDialog()
  const path = '/api/orders/' + order.id
  const revision = 'c'.repeat(64)
  const review = { ...order, orderStatus: 'review', errorCode: 'payment_mismatch', issueReason: 'renewal_risk', actualCurrency: 'cny', actualAmountMinor: 26000,
    replacementOrderId: 'order-next', relatedOrderIds: ['order-next', order.id, 'order-prev', 'order-prev'],
    renewalRisk: true, renewalAt: '2026-12-31T21:30:00Z', renewalCurrency: 'cny', renewalAmountMinor: 26000,
    nextRetryAt: '2026-12-31T16:00:00Z',
    reviewRevision: revision, canVerifyMismatchedRefund: true, canConfirmRefund: true }
  try {
    server.on('GET', '/api/orders', { data: { items: [review], categories, total: 1, page: 1, pageSize: 10 } })
    server.on('GET', path, { data: review })
    server.on('POST', path + '/resolve-payment', { status: 409, error: 'ORDER_SYNC_CONFLICT' })
    renderOrders('en-GB', 'ADMIN')
    fireEvent.click(await screen.findByRole('button', { name: 'View order ' + order.id }))
    const drawer = within(await screen.findByRole('dialog'))
    const open = await drawer.findByRole('button', { name: 'Verify existing refund' })
    assert.ok(drawer.getByText('order-prev'))
    assert.ok(drawer.getByText('order-next'))
    assert.ok(drawer.getByText(/may renew again.*Payment amount or currency mismatch/))
    assert.equal(drawer.getByText('Next renewal (HKT)').nextElementSibling?.textContent, '1 Jan 2027, 05:30')
    assert.equal(drawer.getByText('Next retry (HKT)').nextElementSibling?.textContent, '1 Jan 2027, 00:00')
    assert.ok(drawer.getByText('Expected renewal amount'))
    assert.equal(drawer.queryByRole('button', { name: 'Confirm Refund & Revoke Access' }), null)
    fireEvent.click(open)
    fireEvent.click(await screen.findByRole('button', { name: 'Verify and record refund' }))
    assert.ok(await drawer.findByText(/payment could not be verified/i))
    assert.deepEqual(server.callsTo('POST', path + '/resolve-payment').map(call => call.body), [{ action: 'verify_refund', revision }])
    assert.equal(server.callsTo('POST', path + '/confirm-refund').length, 0)
  } finally {
    cleanup()
    server.restore()
    restore()
  }
})

test('manual sync is limited to stopped reviews and never offered during recovery or refund', async () => {
  const server = installFakeServer()
  const restore = supportDialog()
  const cases: [Partial<OrderDetail>, boolean][] = [
    [{ orderStatus: 'pending', syncStatus: 'unverified', studentEmail: null }, false],
    [{ orderStatus: 'processing', syncStatus: 'synced' }, false],
    [{ orderStatus: 'paid_pending_activation', syncStatus: 'unverified' }, false],
    [{ orderStatus: 'paid_pending_activation', syncStatus: 'review' }, true],
    [{ orderStatus: 'review', syncStatus: 'review' }, true],
    [{ orderStatus: 'review', syncStatus: 'review', nextRetryAt: pending.checkoutExpiresAt }, false],
    [{ orderStatus: 'review', syncStatus: 'syncing' }, false],
    [{ orderStatus: 'review', syncStatus: 'retry' }, false],
    [{ orderStatus: 'review', syncStatus: 'review', refundFollowUp: 'retry' }, false],
    [{ orderStatus: 'review', syncStatus: 'review', refundFollowUp: 'check' }, false],
    [{ orderStatus: 'paid', status: 'paid', syncStatus: 'synced' }, false],
    [{ orderStatus: 'failed', syncStatus: 'synced' }, false],
    [{ orderStatus: 'expired', syncStatus: 'synced', closedAt: '2026-12-29T18:00:00Z' }, false],
    [{ orderStatus: 'canceled', syncStatus: 'synced' }, false],
    [{ orderStatus: 'refunded', status: 'refunded', syncStatus: 'review' }, false],
  ]
  try {
    const items = cases.map(([fields], i) => ({ ...pending, ...fields, id: 'test-' + i }))
    server.on('GET', '/api/orders', { data: { items, categories, total: items.length, page: 1, pageSize: 20 } })
    renderOrders('zh-CN', 'ADMIN')
    for (const [i, item] of items.entries()) {
      server.on('GET', '/api/orders/' + item.id, { data: item })
      fireEvent.click(await screen.findByRole('button', { name: '查看订单 ' + item.id }))
      const drawer = within(await screen.findByRole('dialog'))
      await drawer.findByText('订单摘要')
      assert.equal(!!drawer.queryByRole('button', { name: '从 Stripe 重新同步' }), cases[i][1], item.id)
      assert.equal(drawer.queryByText('支付截止时间（HKT）')?.nextElementSibling?.textContent,
        item.orderStatus === 'pending' ? '2026年12月29日 17:00' : undefined)
      assert.equal(drawer.queryByText('关闭时间（HKT）')?.nextElementSibling?.textContent,
        item.orderStatus === 'expired' ? '2026年12月30日 02:00' : undefined)
      assert.equal(drawer.queryByText('支付信息'), null)
      assert.equal(drawer.queryByText('—'), null)
      fireEvent.click(drawer.getAllByRole('button', { name: '关闭' })[0])
    }
    assert.equal(server.calls.some(call => call.method === 'POST'), false)
  } finally {
    cleanup()
    server.restore()
    restore()
  }
})

test('admin sync distinguishes a lost response from 202 and refreshes the list and drawer on verified recovery', async () => {
  const server = installFakeServer()
  const restore = supportDialog()
  const path = '/api/orders/' + pending.id
  try {
    let recovered = false
    const review = { ...pending, orderStatus: 'review', syncStatus: 'review', errorCode: 'access_unresolved' }
    const paid = { ...pending, status: 'paid', paymentStatus: 'paid', orderStatus: 'paid', canConfirmRefund: true, syncStatus: 'synced',
      checkedAt: '2026-12-28T09:04:00Z', paymentDate: '2026-12-28T09:03:00Z', paymentAttemptAt: '2026-12-28T09:03:00Z', receiptAvailable: true }
    server.on('GET', '/api/orders', () => ({ data: { items: [recovered ? paid : review], categories, total: 1, page: 1, pageSize: 10 } }))
    server.on('GET', path, () => ({ data: recovered ? paid : review }))
    server.on('POST', path + '/sync', { status: 503, error: 'ORDERS_UNAVAILABLE' })
    renderOrders('en-GB', 'ADMIN')
    fireEvent.click(await screen.findByRole('button', { name: 'View order order-science' }))
    const drawer = within(await screen.findByRole('dialog', { name: 'Order Detail' }))
    const sync = await drawer.findByRole('button', { name: 'Sync with Stripe' })
    fireEvent.click(sync)
    assert.ok(await drawer.findByText(/result is unconfirmed/))
    assert.equal(drawer.queryByText(/retry has been scheduled/), null)
    server.on('POST', path + '/sync', { status: 202, data: { state: 'queued' } })
    fireEvent.click(sync)
    assert.ok(await drawer.findByText(/Synchronisation queued/))
    assert.equal(drawer.queryByRole('button', { name: 'Sync with Stripe' }), null)
    assert.equal(drawer.queryByRole('button', { name: 'Confirm Refund & Revoke Access' }), null)
    recovered = true
    assert.ok(await drawer.findByText(/updated with the latest payment result/, {}, { timeout: 3000 }))
    assert.ok(drawer.getByRole('button', { name: 'Confirm Refund & Revoke Access' }))
    assert.equal(drawer.queryByText('Sync Status'), null)
    assert.equal(drawer.queryByRole('button', { name: 'Sync with Stripe' }), null)
    assert.equal(drawer.queryByText('Latest payment attempt (HKT)'), null)
    assert.equal(drawer.getByText('Payment Date (HKT)').nextElementSibling?.textContent, '28 Dec 2026, 17:03')
    assert.ok(drawer.getByRole('link', { name: 'View receipt' }))
    assert.ok(await screen.findByRole('cell', { name: 'Paid' }))
    const table = within(screen.getByRole('table'))
    assert.ok(table.getByRole('cell', { name: '28 Dec 2026, 17:00' }))
    assert.equal(table.queryByText(/Payment Date|17:03/), null)
    assert.equal(server.callsTo('POST', path + '/sync').length, 2)
    assert.ok(server.callsTo('GET', path).every(call => call.query.get('version') === '2'))
  } finally {
    cleanup()
    server.restore()
    restore()
  }
})

test('orders show the catalogue categories, combine filters and reset pagination in the Chinese UI', async () => {
  const server = installFakeServer()
  try {
    server.on('GET', '/api/orders', ({ query }) => {
      const product = query.get('product')
      const items = product === 'category:Society' ? [] : product === 'scope:everything' ? [everything] : [order]
      return { data: { items, categories, total: product ? items.length : 25,
        page: Number(query.get('page')), pageSize: 10 } }
    })
    renderOrders('zh-CN')
    const cell = await screen.findByRole('cell', { name: '科学 Learning Guide' })
    assert.equal(cell.querySelector('small')?.textContent, 'Learning Guide')
    assert.equal(screen.queryByText(order.product), null)
    const dropdown = screen.getByRole<HTMLSelectElement>('combobox', { name: '分类' })
    assert.deepEqual(Array.from(dropdown.options, option => option.textContent), ['全部分类', '科学', '中国人文', '欧洲人文', '社会', '全部课程'])
    fireEvent.change(screen.getByRole('combobox', { name: '支付状态' }), { target: { value: 'paid' } })
    assert.equal(screen.queryByText('订单状态'), null)
    await screen.findByRole('cell', { name: '科学 Learning Guide' })
    fireEvent.click(screen.getByRole('button', { name: '下一页' }))
    await screen.findByRole('cell', { name: '科学 Learning Guide' })
    assert.equal(server.calls.at(-1)?.query.get('page'), '2')
    fireEvent.change(dropdown, { target: { value: 'category:Society' } })
    await screen.findByText('没有符合筛选条件的订单。')
    const filtered = server.calls.at(-1)?.query
    assert.equal(filtered?.get('product'), 'category:Society')
    assert.equal(filtered?.get('orderStatus'), 'paid')
    assert.equal(filtered?.has('status'), false)
    assert.equal(filtered?.get('page'), '1')
    fireEvent.click(screen.getByRole('button', { name: '清除' }))
    await screen.findByRole('cell', { name: '科学 Learning Guide' })
    assert.equal(dropdown.value, '')
    fireEvent.change(dropdown, { target: { value: 'scope:everything' } })
    await screen.findByRole('cell', { name: '全部课程 Learning Guide' })
    assert.equal(server.calls.at(-1)?.query.get('product'), 'scope:everything')
    assert.equal(screen.queryByRole('cell', { name: '科学 Learning Guide' }), null)
  } finally {
    cleanup()
    server.restore()
  }
})

test('the English list and Everything filter remain available when the catalogue is unavailable', async () => {
  const server = installFakeServer()
  try {
    const unknown = { ...order, id: 'uncategorized', purchaseScope: null }
    server.on('GET', '/api/orders', { data: { items: [everything, unknown], categories: null, total: 2, page: 1, pageSize: 10 } })
    renderOrders('en-GB')
    await screen.findByRole('cell', { name: 'Everything Learning Guide' })
    assert.ok(screen.getByRole('cell', { name: 'Uncategorized Learning Guide' }))
    assert.ok(screen.getByText('Course category filtering is temporarily unavailable.'))
    const dropdown = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Category' })
    assert.equal(dropdown.disabled, false)
    assert.deepEqual(Array.from(dropdown.options, option => option.textContent), ['All categories', 'Everything'])
    server.on('GET', '/api/orders', { data: { items: [], categories, total: 0, page: 1, pageSize: 10 } })
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await within(dropdown).findByRole('option', { name: 'Chinese Humanities' })
    assert.deepEqual(Array.from(dropdown.options, option => option.textContent), ['All categories', ...categories.map(category => category.name), 'Everything'])
  } finally {
    cleanup()
    server.restore()
  }
})

test('refund verification is on demand, displays actual refunds and requires a fresh preview after failure', async () => {
  const server = installFakeServer()
  const path = '/api/orders/' + order.id
  const dialog = window.HTMLDialogElement.prototype
  const needsShim = typeof dialog.showModal !== 'function'
  if (needsShim) {
    dialog.showModal = function () { this.open = true }
    dialog.close = function () { this.open = false }
  }
  try {
    server.on('GET', '/api/orders', { data: { items: [order], categories, total: 1, page: 1, pageSize: 10 } })
    server.on('GET', path, { data: order })
    server.on('POST', path + '/refund-preview', { data: { amountMinor: 3900, refundedMinor: 1200, result: 'partial' } })
    renderOrders('en-GB', 'ADMIN')
    fireEvent.click(await screen.findByRole('button', { name: 'View order order-science' }))
    const start = await screen.findByRole('button', { name: 'Confirm Refund & Revoke Access' })
    assert.equal(server.callsTo('POST', path + '/refund-preview').length, 0)
    fireEvent.click(start)
    const modal = within(await screen.findByRole('dialog', { name: 'Confirm Refund & Revoke Access' }))
    assert.ok(await modal.findByText(/12\.00/))
    assert.equal(modal.queryByRole('button', { name: 'Confirm & Revoke Access' }), null)
    const revision = 'a'.repeat(64)
    server.on('POST', path + '/refund-preview', { data: { amountMinor: 3900, refundedMinor: 3900, result: 'full', impact: 'historical', revision } })
    server.on('POST', path + '/confirm-refund', { error: 'ORDER_REFUND_CHANGED', status: 409 })
    fireEvent.click(modal.getByText('Check again'))
    fireEvent.click(await modal.findByText('Confirm refund'))
    assert.ok(await modal.findByRole('alert'))
    assert.deepEqual(server.callsTo('POST', path + '/confirm-refund')[0].body, { revision })
    assert.equal(modal.queryByText('Confirm refund'), null)
    server.on('POST', path + '/confirm-refund', { data: { order: { ...order, status: 'refunded' }, impact: 'historical', duplicate: false } })
    fireEvent.click(modal.getByText('Check again'))
    fireEvent.click(await modal.findByText('Confirm refund'))
    assert.ok(await screen.findByText('Refund verified and recorded.'))
  } finally {
    cleanup()
    server.restore()
    if (needsShim) {
      Reflect.deleteProperty(dialog, 'showModal')
      Reflect.deleteProperty(dialog, 'close')
    }
  }
})

test('Chinese refund recovery is editor-only and closing a verified preview makes no change', async () => {
  const server = installFakeServer()
  const path = '/api/orders/' + order.id
  const dialog = window.HTMLDialogElement.prototype
  const needsShim = typeof dialog.showModal !== 'function'
  if (needsShim) {
    dialog.showModal = function () { this.open = true }
    dialog.close = function () { this.open = false }
  }
  try {
    server.on('GET', '/api/orders', { data: { items: [order], categories, total: 1, page: 1, pageSize: 10 } })
    server.on('GET', path, { data: { ...order, refundFollowUp: 'retry' } })
    server.on('POST', path + '/refund-preview', { data: {
      amountMinor: 3900, refundedMinor: 3900, result: 'full', impact: 'cancel', revision: 'a'.repeat(64),
    } })
    for (const role of ['COURSE_CREATOR', 'ADMIN'] as const) {
      renderOrders('zh-CN', role)
      fireEvent.click(await screen.findByRole('button', { name: '查看订单 order-science' }))
      await screen.findByText('订单摘要')
      if (role === 'COURSE_CREATOR') {
        assert.equal(screen.queryByText('重新核验并继续处理'), null)
        assert.equal(screen.queryByText('确认退款并撤销访问权限'), null)
        assert.equal(server.callsTo('POST', path + '/refund-preview').length, 0)
      } else {
        fireEvent.click(await screen.findByText('重新核验并继续处理'))
        const modal = within(await screen.findByRole('dialog', { name: '确认退款并撤销访问权限' }))
        await modal.findByText('已核实 Stripe 全额退款成功。')
        assert.ok(modal.getByText(/关闭自动续费/))
        assert.equal(modal.getAllByText(/39\.00/).length, 2)
        fireEvent.click(modal.getByRole('button', { name: '取消' }))
        assert.equal(screen.queryByText('确认并撤销访问权限'), null)
        assert.equal(server.callsTo('POST', path + '/confirm-refund').length, 0)
      }
      cleanup()
    }
  } finally {
    cleanup()
    server.restore()
    if (needsShim) {
      Reflect.deleteProperty(dialog, 'showModal')
      Reflect.deleteProperty(dialog, 'close')
    }
  }
})

test('a retryable decline shows its attempt and reason without a second status or date filter', async () => {
  const server = installFakeServer()
  const failed: OrderRow = { ...order, id: 'declined-order', status: 'failed', paymentStatus: 'failed', orderStatus: 'pending', paymentAttemptAt: '2026-12-11T10:08:00Z' }
  const dialog = window.HTMLDialogElement.prototype
  const needsDialogShim = typeof dialog.showModal !== 'function'
  if (needsDialogShim) {
    dialog.showModal = function () { this.open = true }
    dialog.close = function () { this.open = false }
  }
  try {
    server.on('GET', '/api/orders', { data: { items: [failed], categories, total: 1, page: 1, pageSize: 10 } })
    server.on('GET', '/api/orders/declined-order', { data: { ...failed, receiptAvailable: false,
      paymentAttempt: { reason: 'insufficient_funds', canRetry: true, processingStage: null } } })
    renderOrders('en-GB')
    await screen.findByRole('cell', { name: 'Pending' })
    assert.equal(screen.queryByRole('cell', { name: 'Failed' }), null)
    assert.equal(screen.queryByLabelText('Filter dates by'), null)
    fireEvent.click(await screen.findByRole('button', { name: 'View order declined-order' }))
    const drawer = within(await screen.findByRole('dialog', { name: 'Order Detail' }))
    assert.ok(await drawer.findByText('Insufficient funds'))
    assert.equal(drawer.getByText('Latest payment attempt (HKT)').nextElementSibling?.textContent, '11 Dec 2026, 18:08')
    assert.equal(drawer.queryByText('Payment Date (HKT)'), null)
    assert.equal(drawer.queryByText('Failed'), null)
    assert.ok(drawer.getByText('Pending'))
    assert.ok(drawer.getByText('Student can retry with a different payment method'))
    assert.ok(!drawer.queryByRole('link', { name: 'View receipt' }))
    assert.ok(server.callsTo('GET', '/api/orders').every(call => !call.query.has('from') && !call.query.has('dateBasis')))
  } finally {
    cleanup()
    server.restore()
    if (needsDialogShim) {
      Reflect.deleteProperty(dialog, 'showModal')
      Reflect.deleteProperty(dialog, 'close')
    }
  }
})
