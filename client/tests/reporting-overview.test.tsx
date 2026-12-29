import './support/dom'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { afterEach, test } from 'node:test'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { reportingI18n } from '../src/backoffice/pages/reporting/reportingI18n'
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
  server.on('GET','/api/reporting/course-views', { data:{ ...period,coverageStatus:'complete',totalViews:6,uniqueViewers:1,coursesViewed:6,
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
  server.on('GET','/api/reporting/course-views', { data: { ...period, coverageStatus:'complete', totalViews: 3, uniqueViewers: null, coursesViewed: 2, daily: [{ date:'2026-11-23', views:3 }], courses: [{ courseId:'a', courseName:'Missing viewers', totalViews:2, uniqueViewers:null }, { courseId:'b', courseName:'Zero viewers', totalViews:1, uniqueViewers:0 }] } })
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
    // The three completed periods still have no live window or refresh button.
    assert.ok(screen.getByRole('option', { name: '昨天' }))
    assert.ok(screen.getByRole('option', { name: '今天' }))
    assert.equal(screen.queryByRole('button', { name: '刷新报表' }), null)
    const amountLabel = screen.getByText('已付款订单总额 · USD')
    assert.equal(amountLabel.nextElementSibling?.textContent, amount.format(138))
    fireEvent.change(screen.getByLabelText('统计周期'), { target: { value: '1' } })
    await screen.findByText(amount.format(0))
    fireEvent.change(screen.getByLabelText('统计周期'), { target: { value: '30' } })
    await waitFor(() => assert.equal(screen.getByText('已付款订单总额 · USD').nextElementSibling?.textContent, '—'))
    assert.ok(server.callsTo('GET', '/api/reporting/orders').every(call => !call.query.has('window') && !call.query.has('asOf')))
  } finally { server.restore() }
})

test('undated order history distinguishes unknown periods from dated subtotals in both locales', async () => {
  for (const copy of [
    { locale: 'en-GB', tab: 'Orders', period: 'Period', empty: 'No activity in this period', unknown: 'Data source unavailable',
      subtotal: 'Paid order records (dated subtotal)', pointUnknown: 'Data unavailable' },
    { locale: 'zh-CN', tab: '订单', period: '统计周期', empty: '所选期间暂无活动', unknown: '此数据源暂不可用',
      subtotal: '已付款订单记录（有付款时间的小计）', pointUnknown: '数据暂不可用' },
  ]) {
    const server = installFakeServer()
    const dates = { startDate: '2026-12-04', endDate: '2026-12-10', timeZone: 'Asia/Hong_Kong' }
    server.on('GET', '/api/reporting/students', { data: { ...dates, ordersAvailable: true,
      uniqueVisitors: 5, newRegistrations: 10, totalRegisteredStudents: 10, newPayingStudents: null, daily: [] } })
    server.on('GET', '/api/reporting/orders', call => {
      const period = call.query.get('period')
      const recordedOrders = period === '30' ? 2 : 0
      return { data: { ...dates, scope: 'order_records', currency: 'USD', recordedOrders, recordedAmountMinor: recordedOrders * 6900,
        paidOrders: null, netCollectedMinor: null, undatedOrders: period === '1' ? 0 : 18,
        daily: [{ date: '2026-12-08', recordedOrders }, { date: '2026-12-09', recordedOrders: 0 }] } }
    })
    const values = () => Array.from(document.querySelectorAll('.reportKpis dd'), item => item.textContent)
    const usd = (n: number) => new Intl.NumberFormat(copy.locale, { style: 'currency', currency: 'USD' }).format(n)
    try {
      render(<MemoryRouter initialEntries={['/' + copy.locale + '/reporting']}><Routes><Route path="/:locale/reporting" element={<ReportingPage/>}/></Routes></MemoryRouter>)
      // Wait for the capability-bearing Students response before opening Orders.
      await waitFor(() => assert.equal(values()[0], '5'))
      fireEvent.click(screen.getByRole('button', { name: copy.tab }))
      await screen.findByText(/ · 18$/)
      assert.deepEqual(values(), ['—', '—', '—'])
      assert.ok(screen.getByText(copy.unknown))
      assert.equal(screen.queryByText(copy.empty), null)
      fireEvent.change(screen.getByLabelText(copy.period), { target: { value: '30' } })
      await screen.findByText(usd(138))
      assert.deepEqual(values(), ['2', usd(138), '—'])
      assert.ok(screen.getByRole('group', { name: copy.subtotal }))
      assert.ok(screen.getByRole('button', { name: '2026-12-09 · ' + copy.subtotal + ' ' + copy.pointUnknown }))
      fireEvent.change(screen.getByLabelText(copy.period), { target: { value: '1' } })
      await screen.findByText(usd(0))
      assert.deepEqual(values(), ['0', usd(0), '—'])
      assert.ok(screen.getByText(copy.empty))
      assert.equal(screen.queryByText(/ · 18$/), null)
    } finally {
      server.restore()
      cleanup()
    }
  }
})

test('course emptiness distinguishes verified periods, observed zero with gaps and unavailable days in both locales', async () => {
  for (const copy of [
    { locale:'en-GB', tab:'Course Views', ranking:'Course ranking', period:'Period', partial:'No course views on verified dates. Other dates have not been verified.', complete:'No courses viewed in this period', unavailable:'Data unavailable', retry:'Retry', chart:'Total views' },
    { locale:'zh-CN', tab:'课程浏览', ranking:'课程浏览排行', period:'统计周期', partial:'已核实日期暂无课程浏览，其他日期数据未核实。', complete:'此期间没有课程浏览记录', unavailable:'数据暂不可用', retry:'重试', chart:'总浏览量' },
  ]) {
    const server = installFakeServer()
    const dates = { startDate:'2026-12-02', endDate:'2026-12-08', timeZone:'Asia/Hong_Kong' }
    const data = { ...dates, totalViews:0, uniqueViewers:0, coursesViewed:0, courses:[] }
    let oneDay: 'complete' | 'unavailable' = 'complete'
    let thirtyDays: 'unverified' | 'unavailable' | 'failed' = 'unverified'
    const chartDays = [{ date:'2026-12-07', views:0 }, { date:'2026-12-08', views:null }]
    server.on('GET','/api/reporting/students', { data:{ ...dates, uniqueVisitors:0, newRegistrations:0, totalRegisteredStudents:0,
      newPayingStudents:null, daily:[] } })
    server.on('GET','/api/reporting/course-views', call => {
      const period = call.query.get('period')
      if (period === '7') return { data:{ ...data, coverageStatus:'partial', daily:chartDays } }
      const coverageStatus = period === '1' ? oneDay : thirtyDays
      if (coverageStatus === 'failed') return { status:503, error:'SOURCE_UNAVAILABLE' }
      if (coverageStatus === 'complete') return { data:{ ...data, coverageStatus, daily:[{ date:'2026-12-08',views:0 }] } }
      return { data:{ ...data, coverageStatus, totalViews:null,
        daily:coverageStatus === 'unverified' ? chartDays : chartDays.map(day => ({ ...day, views:null })) } }
    })
    try {
      render(<MemoryRouter initialEntries={['/' + copy.locale + '/reporting']}><Routes><Route path="/:locale/reporting" element={<ReportingPage/>}/></Routes></MemoryRouter>)
      fireEvent.click(screen.getByRole('button',{ name:copy.tab }))
      await screen.findByText(copy.partial)
      assert.equal(screen.queryByText(copy.complete),null)
      assert.ok(screen.getByRole('group',{ name:copy.chart }))
      assert.deepEqual(Array.from(document.querySelectorAll('.reportKpis dd'), item => item.textContent), ['0','0','0'])
      const setPeriod = (value: string) => fireEvent.change(screen.getByLabelText(copy.period),{ target:{ value } })
      setPeriod('1')
      await screen.findByText(copy.complete)
      assert.equal(screen.queryByText(copy.partial),null)
      assert.deepEqual(Array.from(document.querySelectorAll('.reportKpis dd'), item => item.textContent), ['0','0','0'])
      setPeriod('30')
      await screen.findByText(copy.partial)
      assert.ok(screen.getByRole('group',{ name:copy.chart }))
      oneDay = 'unavailable'
      setPeriod('1')
      assert.ok(await screen.findByText(copy.unavailable))
      assert.equal(screen.queryByText(copy.complete),null)
      assert.deepEqual(Array.from(document.querySelectorAll('.reportKpis dd'), item => item.textContent), ['—','—','—'])
      thirtyDays = 'failed'
      setPeriod('30')
      const retry = await screen.findByRole('button',{ name:copy.retry })
      assert.equal(screen.queryByRole('heading',{ name:copy.ranking }),null)
      thirtyDays = 'unavailable'
      fireEvent.click(retry)
      await screen.findByRole('heading',{ name:copy.ranking })
      assert.ok(screen.getByText(copy.unavailable))
    } finally {
      server.restore()
      cleanup()
    }
  }
})

test('only a strict legacy report with complete consecutive verified dates can say the period had no course views', async () => {
  const server = installFakeServer()
  const date = '2026-12-08'
  const data = { startDate:date, endDate:date, timeZone:'Asia/Hong_Kong', coverageStartDate:'2026-12-02',
    totalViews:0, uniqueViewers:0, coursesViewed:0, courses:[], daily:[{date,views:0}] }
  let variant: 'complete' | 'gap' | 'unattested' = 'complete'
  server.on('GET','/api/reporting/students', { data:{ ...data, uniqueVisitors:0, newRegistrations:0, totalRegisteredStudents:0, newPayingStudents:null } })
  server.on('GET','/api/reporting/course-views', () => {
    if (variant === 'gap') return { data:{ ...data,startDate:'2026-12-02' } }
    if (variant === 'unattested') return { data:{ ...data,coverageStartDate:null } }
    return { data }
  })
  try {
    render(<MemoryRouter initialEntries={['/en-GB/reporting']}><Routes><Route path="/:locale/reporting" element={<ReportingPage/>}/></Routes></MemoryRouter>)
    fireEvent.click(screen.getByRole('button',{name:'Course Views'}))
    assert.ok(await screen.findByText('No courses viewed in this period'))
    assert.ok(screen.getByText('No activity in this period'))
    assert.deepEqual(Array.from(document.querySelectorAll('.reportKpis dd'), item => item.textContent), ['0','0','0'])
    variant = 'gap'
    fireEvent.change(screen.getByLabelText('Period'), { target:{ value:'1' } })
    assert.ok(await screen.findByText('Data unavailable'))
    assert.equal(screen.queryByText('No activity in this period'),null)
    assert.deepEqual(Array.from(document.querySelectorAll('.reportKpis dd'), item => item.textContent), ['—','—','—'])
    variant = 'unattested'
    fireEvent.change(screen.getByLabelText('Period'), { target:{ value:'30' } })
    assert.ok(await screen.findByText('Data unavailable'))
    assert.equal(screen.queryByText('No courses viewed in this period'),null)
    assert.deepEqual(Array.from(document.querySelectorAll('.reportKpis dd'), item => item.textContent), ['—','—','—'])
  } finally { server.restore() }
})

test('older servers that only return completed days keep today separate and do not double count', async () => {
  for (const copy of [
    { locale: 'en-GB', label: 'New registrations today', hint: 'Hong Kong time, as of this query', registrations: 'Registrations', average: 'Average per day', unavailable: 'Data unavailable' },
    { locale: 'zh-CN', label: '今日新增注册', hint: '香港时间，截至本次查询', registrations: '注册', average: '每日平均', unavailable: '数据暂不可用' },
  ]) {
    const server = installFakeServer()
    const history = {
      startDate: '2026-12-04', endDate: '2026-12-10', timeZone: 'Asia/Hong_Kong',
      uniqueVisitors: 0, newRegistrations: 14, totalRegisteredStudents: 31, newPayingStudents: 0,
      daily: Array.from({ length: 7 }, (_, index) => ({ date: `2026-12-${String(4 + index).padStart(2, '0')}`, visitors: 0, registrations: 2, paying: 0 })),
    }
    let today = {}
    server.on('GET', '/api/reporting/students', () => ({ data: { ...history, ...today } }))
    const renderReport = () => render(<MemoryRouter initialEntries={[`/${copy.locale}/reporting`]}><Routes><Route path="/:locale/reporting" element={<ReportingPage/>}/></Routes></MemoryRouter>)
    try {
      for (const [fields, expected, date] of [
        [{}, copy.unavailable, null],
        [{ todayDate: '2026-12-11', todayRegistrations: 0 }, '0', '2026-12-11'],
        [{ todayDate: '2026-12-11', todayRegistrations: 9 }, '9', '2026-12-11'],
        [{ todayDate: '2026-12-11', todayRegistrations: null }, copy.unavailable, '2026-12-11'],
        [{ todayDate: '2026-12-11', todayRegistrations: -1 }, copy.unavailable, '2026-12-11'],
        [{ todayDate: '2026-12-11', todayRegistrations: '3' }, copy.unavailable, '2026-12-11'],
        [{ todayDate: '2026-02-30', todayRegistrations: 9 }, copy.unavailable, null],
        [{ todayDate: history.endDate, todayRegistrations: 9 }, copy.unavailable, null],
        [{ todayDate: '2026-12-12', todayRegistrations: 9 }, copy.unavailable, null],
      ] as const) {
        today = fields
        const view = renderReport()
        const line = await screen.findByText((_, el) => el?.tagName === 'P' && el.textContent.startsWith(copy.label))
        assert.equal(line.querySelector('strong')?.textContent, expected)
        assert.equal(line.querySelector('time')?.dateTime ?? null, date)
        assert.equal(line.textContent.includes(copy.hint), date !== null)
        assert.ok(screen.getByText('2026-12-04 – 2026-12-10 ·'))
        assert.ok(screen.getByText('14'))
        fireEvent.click(screen.getByRole('button', { name: copy.registrations }))
        assert.equal(screen.getByText(copy.average).querySelector('strong')?.textContent, '2')
        assert.ok(screen.getByRole('button', { name: `2026-12-10 · ${copy.registrations} 2` }))
        assert.equal(screen.queryByRole('button', { name: /^2026-12-11/ }), null)
        view.unmount()
      }
    } finally { server.restore() }
  }
})

test('live registration totals, the last chart point and refresh all include today, even at zero', async () => {
  for (const [locale, registrations, refresh, today] of [
    ['zh-CN', '注册', '刷新报表', '今天'], ['en-GB', 'Registrations', 'Refresh report', 'Today'],
  ]) {
    const server = installFakeServer()
    let count = 2
    const calls: string[] = []
    server.on('GET', '/api/reporting/students', call => {
      calls.push(call.query.toString())
      const days = Number(call.query.get('period'))
      const daily = Array.from({length: days}, (_, i) => ({
        date: '2026-12-' + (18 - days + i), visitors: 1, paying: null,
        registrations: i === days - 1 ? count : 1,
      }))
      return { data: {
        window: 'through-today', asOf: '2026-12-17T04:12:30Z', todayDate: '2026-12-17', todayRegistrations: count,
        timeZone: 'Asia/Hong_Kong', startDate: daily[0].date, endDate: '2026-12-17',
        uniqueVisitors: 1, newRegistrations: days - 1 + count, newPayingStudents: null,
        totalRegisteredStudents: 50 + count, daily,
      } }
    })
    try {
      const view = render(<MemoryRouter initialEntries={[`/${locale}/reporting`]}><Routes><Route path="/:locale/reporting" element={<ReportingPage/>}/></Routes></MemoryRouter>)
      fireEvent.click(await screen.findByRole('button', { name: registrations }))
      assert.ok(screen.getByRole('option', { name: today }))
      assert.match(document.querySelector('.reportPeriod')!.textContent, /2026-12-11 – 2026-12-17.*12:12/)
      assert.equal(document.querySelectorAll('.reportKpi dd')[1].textContent, '8')
      assert.equal(document.querySelectorAll('.reportPlot rect').length, 7)
      assert.ok(screen.getByRole('button', { name: '2026-12-17 · ' + registrations + ' 2' }))
      count = 3
      fireEvent.click(screen.getByRole('button', { name: refresh }))
      await screen.findByRole('button', { name: '2026-12-17 · ' + registrations + ' 3' })
      assert.equal(document.querySelectorAll('.reportKpi dd')[1].textContent, '9')
      count = 0
      fireEvent.change(screen.getByRole('combobox'), { target: { value: '1' } })
      await screen.findByRole('button', { name: '2026-12-17 · ' + registrations + ' 0' })
      assert.equal(document.querySelectorAll('.reportPlot rect').length, 1)
      assert.equal(document.querySelectorAll('.reportKpi dd')[1].textContent, '0')
      assert.deepEqual(calls, [7, 7, 1].map(period => `period=${period}&include=csv&coverage=observed&window=through-today`))
      view.unmount()
    } finally { server.restore() }
  }
})

test('chart hit targets reset the pointer focus outline while keeping a keyboard focus-visible outline', () => {
  const css = readFileSync(new URL('../src/backoffice/pages/reporting/reporting.css', import.meta.url), 'utf8')
  const pointerReset = /\.reportPlot \[tabindex\]:focus\s*\{[^}]*outline:\s*none\s*;?[^}]*\}/
  assert.match(css, pointerReset, 'clicking a chart point must not leave the browser focus outline on the transparent hit rect')
  const pointerResetAt = css.search(pointerReset)
  const keyboardOutlineAt = css.search(/\.reportPlot \[tabindex\]:focus-visible\s*\{[^}]*outline:\s*3px solid #2774c8/)
  assert.ok(keyboardOutlineAt >= 0, 'keyboard focus on chart points still needs a visible custom outline')
  assert.ok(keyboardOutlineAt > pointerResetAt, 'the focus-visible rule must come after the focus reset to win the cascade')
})

test('today is a distinct order window with one Hong Kong day, refresh and matching CSV', async () => {
  const server = installFakeServer()
  const dates = { startDate: '2026-12-28', endDate: '2026-12-28', timeZone: 'Asia/Hong_Kong' }
  const date = '2026-12-29'
  const history = { ...dates, scope: 'order_records', currency: 'USD', recordedOrders: 1, recordedAmountMinor: 3900,
    undatedOrders: 0, daily: [{ date: dates.endDate, recordedOrders: 1 }] }
  server.on('GET', '/api/reporting/students', { data: { ...dates, ordersAvailable: true,
    uniqueVisitors: 0, newRegistrations: 0, totalRegisteredStudents: 0, newPayingStudents: null, daily: [] } })
  let stale = false
  server.on('GET', '/api/reporting/orders', call => {
    if (stale || !call.query.has('window')) return { data: history }
    return { data: { ...history, period: 1, startDate: date, endDate: date, window: 'through-today',
      asOf: '2026-12-28T16:05:00.000Z', recordedOrders: 10, recordedAmountMinor: 41100,
      daily: [{ date, recordedOrders: 10 }], csvExport: { filename: 'today.csv', csv: date + ',10' } } }
  })
  try {
    render(<MemoryRouter initialEntries={['/zh-CN/reporting']}><Routes><Route path="/:locale/reporting" element={<ReportingPage/>}/></Routes></MemoryRouter>)
    await screen.findByText('截至期末注册学员总数 · 0')
    fireEvent.click(screen.getByRole('button', { name: '订单' }))
    await screen.findByText(/香港时间，截至昨天/)
    const select = screen.getByLabelText('统计周期')
    const today = screen.getByRole('option', { name: '今天' }) as HTMLOptionElement
    assert.notEqual(today.value, (screen.getByRole('option', { name: '昨天' }) as HTMLOptionElement).value)
    fireEvent.change(select, { target: { value: today.value } })
    await screen.findByText(/香港时间，含今天，统计至本次查询 · 00:05/)
    const query = server.callsTo('GET', '/api/reporting/orders').at(-1)!.query
    assert.deepEqual(Object.fromEntries(query), { period: '1', include: 'csv', window: 'through-today' })
    assert.ok(screen.getByRole('button', { name: date + ' · 已付款订单记录 10' }))
    const usd = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'USD' })
    assert.equal(screen.getByText('已付款订单总额 · USD').nextElementSibling?.textContent, usd.format(411))
    assert.equal(screen.getByText('净收款 · USD').nextElementSibling?.textContent, '—')
    assert.ok(screen.getByRole('button', { name: '下载 CSV' }))
    stale = true
    fireEvent.click(screen.getByRole('button', { name: '刷新报表' }))
    await screen.findByText('REPORTING_INVALID_RESPONSE')
    assert.equal(screen.queryByRole('button', { name: '下载 CSV' }), null)
    assert.equal(screen.queryByText(usd.format(39)), null)
    fireEvent.change(select, { target: { value: '1' } })
    await screen.findByText(usd.format(39))
    assert.equal(server.callsTo('GET', '/api/reporting/orders').at(-1)!.query.has('window'), false)
    assert.equal(screen.queryByRole('button', { name: '刷新报表' }), null)
  } finally { server.restore() }
})

test('orders display signed test net, distinguish zero and reject unverified totals in both locales', async () => {
  for (const copy of [
    { locale: 'zh-CN', tab: '订单', period: '统计周期', hint: /不扣手续费/ },
    { locale: 'en-GB', tab: 'Orders', period: 'Period', hint: /before fees/ },
  ]) {
    const server = installFakeServer()
    const dates = { startDate: '2026-12-01', endDate: '2026-12-07', timeZone: 'Asia/Hong_Kong' }
    server.on('GET', '/api/reporting/students', { data: { ...dates, ordersAvailable: true,
      uniqueVisitors: 5, newRegistrations: 0, totalRegisteredStudents: 5, newPayingStudents: null, daily: [] } })
    let invalid = false
    server.on('GET', '/api/reporting/orders', call => {
      const period = Number(call.query.get('period'))
      const today = call.query.has('window')
      const daily = (period === 7 ? [1750, 0, 0, 0, 0, 0, -2000] : [0]).map((netCollectedMinor, i) => ({
        date: '2026-12-0' + (i + 1), recordedOrders: i ? 0 : 1, paidOrders: null, netCollectedMinor,
      }))
      return { data: { ...dates, period, endDate: daily.at(-1)!.date, scope: 'order_records', currency: 'USD',
        ...(today ? { window: 'through-today', asOf: '2026-12-01T01:00:00.000Z' } : {}),
        recordedOrders: 1, recordedAmountMinor: 1750, paidOrders: null, undatedOrders: 0,
        netSource: invalid ? 'stripe_live' : 'stripe_test', netCollectedMinor: period === 7 ? -250 : today ? 500 : 0,
        daily, csvExport: { filename: 'orders.csv', csv: 'fixture' } } }
    })
    const values = () => Array.from(document.querySelectorAll('.reportKpis dd'), item => item.textContent)
    const usd = new Intl.NumberFormat(copy.locale, { style: 'currency', currency: 'USD' })
    try {
      render(<MemoryRouter initialEntries={['/' + copy.locale + '/reporting']}><Routes><Route path="/:locale/reporting" element={<ReportingPage/>}/></Routes></MemoryRouter>)
      await waitFor(() => assert.equal(values()[0], '5'))
      fireEvent.click(screen.getByRole('button', { name: copy.tab }))
      await screen.findByText(usd.format(17.5))
      assert.deepEqual(values(), ['1', usd.format(17.5), usd.format(-2.5)])
      assert.ok(screen.getByText(copy.hint))
      const change = (value: string) => fireEvent.change(screen.getByLabelText(copy.period), { target: { value } })
      change('1')
      await screen.findByText(usd.format(0))
      assert.deepEqual(values(), ['1', usd.format(17.5), usd.format(0)])
      change('today')
      await screen.findByText('REPORTING_INVALID_RESPONSE')
      assert.deepEqual(values(), [])
      invalid = true
      change('7')
      await screen.findByText('REPORTING_INVALID_RESPONSE')
      assert.deepEqual(values(), [])
    } finally {
      server.restore()
      cleanup()
    }
  }
})

test('test net preserves cents across signed safe integer amounts', () => {
  const { usdMinor } = reportingI18n('zh-CN')
  assert.ok(usdMinor(-1).startsWith('-'))
  assert.ok(usdMinor(-1).endsWith('0.01'))
  assert.ok(usdMinor(Number.MAX_SAFE_INTEGER - 1).endsWith('90,071,992,547,409.90'))
})
