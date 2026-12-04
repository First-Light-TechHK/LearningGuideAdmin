import './support/dom'
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { ReportingPage } from '../src/backoffice/pages/reporting/ReportingPage'
import { deferred, installFakeServer, type Reply } from './support/helpdesk-fake'
afterEach(cleanup)

test('period is shared, a late response cannot overwrite courses, unavailable orders can retry', async () => {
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
    fireEvent.change(screen.getByLabelText('Period'),{target:{value:'30'}})
    fireEvent.click(screen.getByRole('button',{name:'Course Views'}))
    await screen.findByText('Course 0')
    assert.ok(screen.getByText(/Only visitors who allowed optional analytics are included/))
    assert.equal(screen.queryByText('Course 5'),null)
    fireEvent.click(screen.getByRole('button',{name:'View all (6)'}))
    await screen.findByText('Course 5')
    delayed.resolve({data:null})
    assert.equal(server.callsTo('GET','/api/reporting/course-views')[0].query.get('period'),'30')
    fireEvent.click(screen.getByRole('button',{name:'Orders'}))
    await screen.findByText('Data unavailable')
    assert.equal(screen.queryByText('Course 5'),null)
    server.on('GET','/api/reporting/orders',call=>({data:{...period,currency:call.query.get('currency'),currencies:['USD','HKD'],paidOrders:0,netCollectedMinor:-1060,
      daily:dates.map(date=>({date,paidOrders:0,netCollectedMinor:-530}))}}))
    fireEvent.click(screen.getByRole('button',{name:'Retry'}))
    const currency = await screen.findByLabelText('Currency')
    fireEvent.change(currency,{target:{value:'HKD'}})
    await waitFor(()=>assert.equal(server.callsTo('GET','/api/reporting/orders').at(-1)?.query.get('currency'),'HKD'))
    await screen.findByText(/HKD.*10\.60/)
  } finally {server.restore()}
})
