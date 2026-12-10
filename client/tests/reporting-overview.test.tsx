import './support/dom'
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { ReportingPage } from '../src/backoffice/pages/reporting/ReportingPage'
import { deferred, installFakeServer, type Reply } from './support/helpdesk-fake'
afterEach(cleanup)

test('period is shared, courses expand and orders remain disconnected', async () => {
  const server = installFakeServer()
  const delayed = deferred<Reply>()
  const period = { startDate: '2026-11-23', endDate: '2026-11-29', timeZone: 'Asia/Hong_Kong', coverageStartDate: null }
  const dates = ['2026-11-23','2026-11-24']
  server.on('GET','/api/reporting/students', call => call.query.get('period') === '7' ?
    { data: { ...period, uniqueVisitors: null, newRegistrations: 17, newPayingStudents: null, totalRegisteredStudents: 42,
      daily: dates.map(date=>({ date,visitors:null,registrations:1,paying:null })) } } : delayed.promise)
  server.on('GET','/api/reporting/course-views', { data:{ ...period,totalViews:6,uniqueViewers:1,coursesViewed:6,
    daily:dates.map(date=>({ date,views:3 })),courses:Array.from({length:6},(_,i)=>({ courseId:'c'+i, courseName:'Course '+i,totalViews:1,uniqueViewers:1 })) } })
  server.on('GET','/api/reporting/orders',{ status:503,error:'SOURCE_UNAVAILABLE' })
  try {
    render(<MemoryRouter initialEntries={['/en-GB/reporting']}><Routes><Route path="/:locale/reporting" element={<ReportingPage/>}/></Routes></MemoryRouter>)
    await screen.findByText('17')
    assert.ok(screen.getByText(/Only visitors who allowed optional analytics are included/))
    assert.equal(screen.queryByText(/Visitor data available from/), null)
    assert.ok(screen.getByText('Data source unavailable'))
    fireEvent.click(screen.getByRole('button', { name: 'Registrations' }))
    const firstPoint = screen.getByRole('button', { name: '2026-11-23 · Registrations 1' })
    fireEvent.focus(firstPoint)
    fireEvent.keyDown(firstPoint, { key: 'ArrowRight' })
    assert.equal(document.activeElement?.getAttribute('aria-label'), '2026-11-24 · Registrations 1')
    fireEvent.change(screen.getByLabelText('Period'),{target:{value:'30'}})
    fireEvent.click(screen.getByRole('button',{name:'Course Views'}))
    await screen.findByText('Course 0')
    assert.ok(screen.getByText(/Only visitors who allowed optional analytics are included/))
    assert.equal(screen.queryByText('Course 5'),null)
    fireEvent.click(screen.getByRole('button',{name:'View all (6)'}))
    await screen.findByText('Course 5')
    delayed.resolve({data:null})
    assert.equal(server.callsTo('GET','/api/reporting/course-views')[0].query.get('period'),'30')
    assert.ok(screen.getAllByText('Average views per viewer').length > 0)
    assert.ok(screen.getAllByText('1.0 views / viewer').length > 0)
    fireEvent.click(screen.getByRole('button',{name:'Orders'}))
    assert.ok(screen.getByText('Order data is not connected yet.'))
    assert.equal(server.callsTo('GET','/api/reporting/orders').length, 0)
  } finally {server.restore()}
})

test('course metrics distinguish missing viewers from zero and do not invent a ratio', async () => {
  const server = installFakeServer()
  const period = { startDate: '2026-11-23', endDate: '2026-11-29', timeZone: 'Asia/Hong_Kong' }
  server.on('GET','/api/reporting/students', { data: { ...period, uniqueVisitors: 0, newRegistrations: 0, newPayingStudents: 0, totalRegisteredStudents: 0, daily: [{ date:'2026-11-23', visitors:0, registrations:0, paying:0 }] } })
  server.on('GET','/api/reporting/course-views', { data: { ...period, totalViews: 3, uniqueViewers: null, coursesViewed: 2, daily: [{ date:'2026-11-23', views:3 }], courses: [{ courseId:'a', courseName:'Missing viewers', totalViews:2, uniqueViewers:null }, { courseId:'b', courseName:'Zero viewers', totalViews:1, uniqueViewers:0 }] } })
  try {
    render(<MemoryRouter initialEntries={['/en-GB/reporting']}><Routes><Route path="/:locale/reporting" element={<ReportingPage/>}/></Routes></MemoryRouter>)
    await screen.findByText('No activity in this period')
    assert.equal(screen.queryByText(/Peak/), null)
    fireEvent.click(screen.getByRole('button', { name:'Course Views' }))
    await screen.findByText('Missing viewers')
    assert.ok(screen.getByTitle('Data unavailable'))
    assert.ok(screen.getByText('Data unavailable'))
    assert.ok(screen.getAllByText('—').length >= 2)
    assert.ok(screen.getByText(/66.7%/))
  } finally { server.restore() }
})

test('orders show the recorded payment amount in USD and handle a legacy response without an amount', async () => {
  const server = installFakeServer()
  const dates = { startDate: '2026-12-02', endDate: '2026-12-08', timeZone: 'Asia/Hong_Kong' }
  server.on('GET', '/api/reporting/students', { data: { ...dates, ordersAvailable: true,
    uniqueVisitors: 0, newRegistrations: 0, totalRegisteredStudents: 0, newPayingStudents: null, daily: [] } })
  server.on('GET', '/api/reporting/orders', call => {
    const period = call.query.get('period')
    return { data: { ...dates, scope: 'order_records', currency: 'USD', recordedOrders: period === '1' ? 0 : 2,
      ...(period === '7' ? { recordedAmountMinor: 13800 } : period === '1' ? { recordedAmountMinor: 0 } : {}),
      undatedOrders: 0, daily: [] } }
  })
  try {
    render(<MemoryRouter initialEntries={['/zh-CN/reporting']}><Routes><Route path="/:locale/reporting" element={<ReportingPage/>}/></Routes></MemoryRouter>)
    await screen.findByText('截至期末注册学员总数 · 0')
    fireEvent.click(screen.getByRole('button', { name: '订单' }))
    const amount = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'USD' })
    await screen.findByText(amount.format(138))
    const amountLabel = screen.getByText('已付款订单总额 · USD')
    assert.equal(amountLabel.nextElementSibling?.textContent, amount.format(138))
    fireEvent.change(screen.getByLabelText('统计周期'), { target: { value: '1' } })
    await screen.findByText(amount.format(0))
    fireEvent.change(screen.getByLabelText('统计周期'), { target: { value: '30' } })
    await waitFor(() => assert.equal(screen.getByText('已付款订单总额 · USD').nextElementSibling?.textContent, '—'))
  } finally { server.restore() }
})
