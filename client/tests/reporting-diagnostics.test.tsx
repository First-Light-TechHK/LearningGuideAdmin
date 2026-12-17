import './support/dom'
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { ReportingPage } from '../src/backoffice/pages/reporting/ReportingPage'
import { deferred, installFakeServer, type Reply } from './support/helpdesk-fake'

afterEach(cleanup)

const students = '/api/reporting/students'
const courses = '/api/reporting/course-views'
const date = '2026-12-16'
const period = { startDate: '2026-12-10', endDate: date, timeZone: 'Asia/Hong_Kong' }
const registrations = { ...period, uniqueVisitors: null, todayRegistrations: 2, todayDate: '2026-12-17',
  newRegistrations: 8, totalRegisteredStudents: 11, newPayingStudents: null,
  daily: [{ date, visitors: null, registrations: 8, paying: null }] }
const unknown = { ...period, coverageStatus: 'unavailable', totalViews: null, uniqueViewers: null,
  coursesViewed: null, courses: [], daily: [{ date, views: null }] }
const kpis = () => Array.from(document.querySelectorAll('.reportKpis dd'), item => item.textContent)
const codes = () => Array.from(document.querySelectorAll('.reportNotice code'), item => item.textContent)
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
function openReport(locale = 'en-GB') {
  return render(<MemoryRouter initialEntries={['/' + locale + '/reporting']}>
    <Routes><Route path="/:locale/reporting" element={<ReportingPage/>}/></Routes>
  </MemoryRouter>)
}

test('a diagnosed visitor outage leaves today and registration history intact and clears on retry', async () => {
  const server = installFakeServer()
  try {
    server.on('GET', students, { data: { ...registrations, coverageStatus: 'unavailable', coverageReason: 'ANALYTICS_QUERY_FAILED' } })
    openReport('zh-CN')
    await screen.findByText('ANALYTICS_QUERY_FAILED')
    assert.match(document.body.textContent, /浏览数据查询失败/)
    assert.match(document.body.textContent, /今日新增注册 · 2/)
    assert.deepEqual(kpis(), ['—', '8', '—'])
    assert.equal(screen.queryAllByText('此数据源暂不可用').length, 0)
    click('注册')
    assert.ok(screen.getByRole('button', { name: date + ' · 注册 8' }))
    server.on('GET', students, { data: { ...registrations, uniqueVisitors: 4, coverageStatus: 'complete',
      registrationReason: 'REGISTRATION_INVALID_DATA', newRegistrations: null, totalRegisteredStudents: null,
      todayRegistrations: null, daily: [{ date, visitors: 4, registrations: null, paying: null }] } })
    click('重试')
    await screen.findByText('REGISTRATION_INVALID_DATA')
    assert.deepEqual(codes(), ['REGISTRATION_INVALID_DATA'])
    assert.deepEqual(kpis(), ['4', '—', '—'])
    click('访客')
    assert.ok(screen.getByRole('button', { name: date + ' · 访客 4' }))
  } finally { server.restore() }
})

test('course diagnostics distinguish no coverage, observed views without names and verified zero', async () => {
  const server = installFakeServer()
  try {
    server.on('GET', students, { data: registrations })
    server.on('GET', courses, { data: { ...unknown, coverageReason: 'ANALYTICS_OUTSIDE_WINDOW', coverageStartDate: '2026-12-17' } })
    openReport()
    click('Course Views')
    await screen.findByText('ANALYTICS_OUTSIDE_WINDOW')
    assert.match(document.body.textContent, /2026-12-17/)
    assert.deepEqual(kpis(), ['—','—','—'])
    assert.equal(screen.queryAllByText('Data source unavailable').length, 0)
    assert.equal(screen.queryAllByText('Data unavailable').length, 0)
    server.on('GET', courses, { data: { ...unknown, coverageReason: 'ANALYTICS_NO_VERIFIED_DATA' } })
    click('Retry')
    await screen.findByText('ANALYTICS_NO_VERIFIED_DATA')
    assert.equal(screen.queryAllByText('No courses viewed in this period').length, 0)
    server.on('GET', courses, { data: { ...period, coverageStatus: 'complete', courseNamesReason: 'COURSE_NAMES_TIMEOUT',
      totalViews: 5, uniqueViewers: 2, coursesViewed: 1, daily: [{ date, views: 5 }],
      courses: [{ courseId: 'c1', courseName: 'c1', totalViews: 5, uniqueViewers: 2 }] } })
    click('Retry')
    await screen.findByText('COURSE_NAMES_TIMEOUT')
    assert.ok(screen.getByText('c1'))
    assert.deepEqual(kpis(), ['5', '2', '1'])
    server.on('GET', courses, { data: { ...unknown, coverageStatus: 'complete', totalViews: 0,
      uniqueViewers: 0, coursesViewed: 0, daily: [{ date, views: 0 }] } })
    click('Retry')
    await screen.findByText('No courses viewed in this period')
    assert.deepEqual(kpis(), ['0','0','0'])
    assert.deepEqual(codes(), [])
  } finally { server.restore() }
})

test('an unverified live total keeps verified daily zeros, one diagnostic and independent registrations', async () => {
  const server = installFakeServer()
  try {
    server.on('GET', students, { data: { ...registrations, window: 'through-today', endDate: '2026-12-17',
      coverageStatus: 'unverified', coverageReason: 'ANALYTICS_NO_VERIFIED_DATA',
      coverageStartDate: date, coverageVerifiedThrough: date, registrationReason: 'ANALYTICS_QUERY_FAILED',
      daily: [{ date, visitors: 0, registrations: 6, paying: null },
        { date: '2026-12-17', visitors: null, registrations: 2, paying: null }] } })
    openReport()
    await screen.findByText('ANALYTICS_NO_VERIFIED_DATA')
    assert.deepEqual(codes(), ['ANALYTICS_NO_VERIFIED_DATA'])
    assert.equal(document.querySelectorAll('.reportNotice').length, 1)
    assert.match(document.querySelector('.reportNotice')!.textContent, /2026-12-16/)
    assert.deepEqual(kpis(), ['—', '8', '—'])
    assert.ok(screen.getByRole('button', { name: date + ' · Visitors 0' }))
    click('Registrations')
    assert.ok(screen.getByRole('button', { name: '2026-12-17 · Registrations 2' }))
  } finally { server.restore() }
})

test('only fixed report codes reach the screen, including transport, legacy and malformed replies', async () => {
  const server = installFakeServer()
  try {
    for (const [reply, expected] of [
      [{ status: 400, error: 'INVALID_INPUT' }, 'INVALID_INPUT'],
      [{ status: 401, error: 'invalid_token' }, 'REPORTING_SIGN_IN_REQUIRED'],
      [{ status: 403, error: 'NOT_AUTHORISED' }, 'REPORTING_FORBIDDEN'],
      [{ status: 504, error: 'REPORTING_UNAVAILABLE' }, 'REPORTING_TIMEOUT'],
      [{ status: 503, error: 'REPORTING_ACCESS_DENIED' }, 'REPORTING_ACCESS_DENIED'],
      [{ status: 503, error: 'REPORTING_NOT_CONNECTED' }, 'REPORTING_NOT_CONNECTED'],
      [{ status: 502, error: 'REPORTING_UNREACHABLE' }, 'REPORTING_UNREACHABLE'],
      [{ status: 502, error: 'REPORTING_INVALID_RESPONSE' }, 'REPORTING_INVALID_RESPONSE'],
      [{ status: 503, error: 'ANALYTICS_INVALID_RESULT' }, 'ANALYTICS_INVALID_RESULT'],
      [{ status: 503, error: 'ANALYTICS_COVERAGE_INCOMPLETE' }, 'ANALYTICS_COVERAGE_INCOMPLETE'],
      [{ status: 503, error: 'ANALYTICS_UNAVAILABLE' }, 'ANALYTICS_UNAVAILABLE'],
      [{ status: 503, error: 'constructor' }, 'REPORTING_UNAVAILABLE'],
      [{ status: 503, error: 'SECRET query text' }, 'REPORTING_UNAVAILABLE'],
      [{ data: null }, 'REPORTING_INVALID_RESPONSE'],
      [{ data: { ...period, daily: [null] } }, 'REPORTING_INVALID_RESPONSE'],
    ] as const) {
      server.on('GET', students, reply)
      const view = openReport()
      await screen.findByText(expected)
      assert.doesNotMatch(document.body.textContent, /SECRET|constructor|invalid_token|NOT_AUTHORISED/)
      view.unmount()
    }
    server.on('GET', students, () => { throw new Error('SECRET') })
    openReport()
    await screen.findByText('REPORTING_REQUEST_FAILED')
    server.on('GET', students, { data: { ...registrations, coverageStatus: 'unavailable', coverageReason: 'SECRET',
      registrationReason: 'toString' } })
    click('Retry')
    await screen.findByText('8')
    assert.doesNotMatch(document.body.textContent, /SECRET|toString/)
  } finally { server.restore() }
})

test('late failures cannot replace the active tab or reappear when returning to the same query', async () => {
  const server = installFakeServer()
  const delayed = deferred<Reply>()
  const pending = deferred<Reply>()
  try {
    server.on('GET', students, { status: 503, error: 'REPORTING_SOURCES_FAILED' })
    server.on('GET', courses, () => delayed.promise)
    openReport()
    await screen.findByText('REPORTING_SOURCES_FAILED')
    click('Course Views')
    server.on('GET', students, () => pending.promise)
    click('Visitors & Students')
    assert.deepEqual(codes(), [])
    delayed.resolve({ status: 504, error: 'REPORTING_TIMEOUT' })
    pending.resolve({ data: registrations })
    await waitFor(() => assert.deepEqual(kpis(), ['—','8','—']))
    assert.deepEqual(codes(), [])
  } finally { server.restore() }
})

test('payment provenance keeps only verified subtotals and distinguishes test, demo and unverifiable rows', async () => {
  const server = installFakeServer()
  const orders = '/api/reporting/orders'
  const evidence = { mode: 'live', unverifiedOrders: 2, demoOrders: 3,
    otherModeOrders: 4, invalidOrders: 5, undatedDemoOrders: 6 }
  const data = { ...period, scope: 'order_records', window: 'through-today', todayDate: date, currency: 'USD',
    recordedOrders: 1, recordedAmountMinor: 3900, undatedOrders: 7, daily: [{ date, recordedOrders: 1 }], evidence }
  try {
    server.on('GET', students, { data: { ...registrations, ordersAvailable: true } })
    server.on('GET', orders, { data })
    openReport()
    await screen.findByText('8')
    click('Orders')
    await screen.findByText('Live payments (verified subtotal)', { selector: 'dt' })
    assert.deepEqual(kpis(), ['1', 'US$39.00', '—'])
    assert.ok(screen.getByText('Verified Stripe test payments'))
    assert.deepEqual(Array.from(document.querySelectorAll('.reportExcluded dd'), el => el.textContent), ['2','3','4','7','6','5'])
    const zero = { ...data, recordedAmountMinor: 0, recordedOrders: 0, undatedOrders: 0, daily: [{ date, recordedOrders: 0 }] }
    for (const changes of [
      { unverifiedOrders: 1, invalidOrders: 0 },
      { unverifiedOrders: 0, invalidOrders: 1 },
    ]) {
      server.on('GET', orders, { data: { ...zero, evidence: { ...evidence, ...changes } } })
      click('Refresh report')
      await screen.findByText('ORDER_VERIFICATION_INCOMPLETE')
      assert.deepEqual(kpis(), ['—', '—', '—'])
      assert.equal(screen.queryAllByText('No activity in this period').length, 0)
    }
    server.on('GET', orders, { data: { ...zero, evidence: { ...evidence, mode: 'test', invalidOrders: 0, unverifiedOrders: 0 } } })
    click('Refresh report')
    await screen.findByText('Verified Stripe live payments')
    assert.deepEqual(kpis(), ['0', 'US$0.00', '—'])
    // A legacy unavailable result or a failed read must never look like a verified zero.
    server.on('GET', orders, { data: { ...zero, evidence: { ...evidence, invalidOrders: 0,
      unverifiedOrders: 0, verificationConfigured: false } } })
    click('Refresh report')
    await screen.findByText('ORDERS_UNAVAILABLE')
    assert.deepEqual(kpis(), [])
    assert.equal(screen.queryAllByText('No activity in this period').length, 0)
    server.on('GET', orders, { status: 503, error: 'ORDERS_UNAVAILABLE' })
    click('Retry')
    await screen.findByText('ORDERS_UNAVAILABLE')
    assert.deepEqual(kpis(), [])
    server.on('GET', orders, { data: { ...data, evidence: { ...evidence, verificationConfigured: true } } })
    click('Retry')
    await screen.findByText('ORDER_VERIFICATION_INCOMPLETE')
    assert.deepEqual(kpis(), ['1', 'US$39.00', '—'])
    server.on('GET', orders, { data: { ...data, evidence: { ...evidence, mode: 'secret' } } })
    click('Refresh report')
    await screen.findByText('REPORTING_INVALID_RESPONSE')
    assert.equal(document.body.textContent.includes('secret'), false)
    assert.deepEqual(kpis(), [])
    server.on('GET', orders, { status: 502, error: 'ORDER_EVIDENCE_UNSUPPORTED' })
    click('Retry')
    await screen.findByText('ORDER_EVIDENCE_UNSUPPORTED')
    assert.deepEqual(kpis(), [])
    server.on('GET', orders, { data })
    click('Retry')
    await screen.findByText('ORDER_VERIFICATION_INCOMPLETE')
    assert.deepEqual(kpis(), ['1', 'US$39.00', '—'])
  } finally { server.restore() }
})
