import './support/dom'

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { EmployeeContext } from '../src/backoffice/employeeSession'
import type { OrderRow } from '../src/backoffice/lib/ordersApi'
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
    await screen.findByRole('cell', { name: '科学 Learning Guide' })
    fireEvent.click(screen.getByRole('button', { name: '下一页' }))
    await screen.findByRole('cell', { name: '科学 Learning Guide' })
    assert.equal(server.calls.at(-1)?.query.get('page'), '2')
    fireEvent.change(dropdown, { target: { value: 'category:Society' } })
    await screen.findByText('没有符合筛选条件的订单。')
    const filtered = server.calls.at(-1)?.query
    assert.equal(filtered?.get('product'), 'category:Society')
    assert.equal(filtered?.get('status'), 'paid')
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

test('the attempt-date filter and failed Checkout details are usable from the order list', async () => {
  const server = installFakeServer()
  const failed: OrderRow = { ...order, id: 'declined-order', status: 'failed', paymentAttemptAt: '2026-12-11T10:08:00Z' }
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
    await screen.findByRole('cell', { name: 'Failed' })
    const mode = screen.getByLabelText('Filter dates by')
    fireEvent.change(mode, { target: { value: 'attempt' } })
    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-12-11' } })
    fireEvent.submit(mode.closest('form')!)
    await screen.findByRole('columnheader', { name: 'Latest payment attempt (UTC)' })
    fireEvent.click(await screen.findByRole('button', { name: 'View order declined-order' }))
    const drawer = within(await screen.findByRole('dialog', { name: 'Order Detail' }))
    assert.ok(await drawer.findByText('Insufficient funds'))
    assert.ok(drawer.getByText('Student can retry with a different payment method'))
    assert.ok(!drawer.queryByRole('link', { name: 'View receipt' }))
    assert.ok(server.callsTo('GET', '/api/orders').some(call => call.query.get('dateBasis') === 'attempt' && call.query.get('from') === '2026-12-11'))
  } finally {
    cleanup()
    server.restore()
    if (needsDialogShim) {
      Reflect.deleteProperty(dialog, 'showModal')
      Reflect.deleteProperty(dialog, 'close')
    }
  }
})
