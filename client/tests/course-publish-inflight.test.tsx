import './support/dom'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test, type TestContext } from 'node:test'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import type { CourseDetail } from '../src/backoffice/contracts/course'
import { EmployeeContext } from '../src/backoffice/employeeSession'
import { CourseEditorPage } from '../src/backoffice/pages/CourseEditorPage'
import { deferred, employee, installFakeServer } from './support/helpdesk-fake'
import { acceptStudy } from './support/study-fixture'

const editedTitle = 'Changed in this tab'
const click = (id: string) => fireEvent.click(screen.getByTestId(id))
const title = () => (screen.getByTestId('lesson-title-en') as HTMLInputElement).value
const summaryLink = () => screen.getByText(/Go to Versions/, { selector: 'button' })

function assertPublicationLocked(phase: string) {
  const tab = screen.getByTestId('course-tab-versions')
  const shortcut = summaryLink()
  assert.ok(tab.hasAttribute('disabled'), 'Versions tab not locked: ' + phase)
  assert.ok(shortcut.hasAttribute('disabled'), 'Go to Versions not locked: ' + phase)
  fireEvent.click(tab)
  fireEvent.click(shortcut)
  assert.ok(!screen.queryByTestId('publish-open'), 'Entered Versions: ' + phase)
}

async function editor(t: TestContext) {
  const data: CourseDetail = JSON.parse(readFileSync(new URL('./fixtures/course-completeness-low3.detail.json', import.meta.url), 'utf8'))
  data.id = crypto.randomUUID()
  data.code = 'C016'
  data.revision = 6
  const base = '/api/backoffice/courses/' + data.id
  const study = base + '/lessons/' + data.lessons[0].id + '/study'
  const publish = base + '/publish'
  const server = installFakeServer()
  const response = (body: unknown) => Response.json({ success: true, data: body }, { headers: { etag: '"r' + data.revision + '"' } })
  const reply = deferred<void>()
  const readback = deferred<void>()
  t.after(() => {
    cleanup()
    server.restore()
    reply.resolve()
    readback.resolve()
    window.sessionStorage.clear()
  })
  server.on('GET', base, () => response(data))
  server.on('GET', base + '/trial', { data: { enabled: false, learningMode: data.learningMode, learningLanguages: data.learningLanguages, rows: [] } })
  server.on('GET', base + '/versions', { data: [] })
  server.on('GET', base + '/history', { data: { items: [], total: 0, page: 1, pages: 1 } })
  server.on('GET', '/api/backoffice/courses/categories', { data: [] })
  server.on('POST', publish, call => call.ifMatch === '"r' + data.revision + '"'
    ? response({ versionLabel: '1.0' })
    : { status: 409, error: 'COURSE_STALE', details: { revision: data.revision, updatedBy: 'emp-1', updatedByName: 'charis.ma' } })
  // The transaction has committed, but the browser hasn't read its valid strong ETag yet.
  server.on('PUT', study, async call => {
    const result = response(acceptStudy(data, call).data)
    await reply.promise
    return result
  })
  render(
    <MemoryRouter initialEntries={['/en-GB/course/' + data.id]}>
      <EmployeeContext.Provider value={employee('ADMIN')}>
        <Routes><Route path="/:locale/course/:courseId" element={<CourseEditorPage />} /></Routes>
      </EmployeeContext.Provider>
    </MemoryRouter>,
  )
  fireEvent.click(await screen.findByTestId('course-tab-content'))
  fireEvent.change(await screen.findByTestId('lesson-title-en'), { target: { value: editedTitle } })
  const save = async () => { await act(async () => { click('save-study') }) }
  const writes = () => server.callsTo('PUT', study)
  const publications = () => server.callsTo('POST', publish)
  const publishByHand = async () => {
    assert.equal(publications().length, 0)
    click('course-tab-versions')
    click('publish-open')
    await act(async () => { fireEvent.click(screen.getAllByText('Publish', { selector: 'button' }).at(-1)!) })
    assert.deepEqual(publications().map(call => call.ifMatch), ['"r7"'])
    assert.ok(!screen.queryByTestId('course-failure'))
  }
  return { server, base, data, study, save, reply, readback, response, writes, publications, publishByHand }
}

test('C016: a committed study save with a delayed r7 response cannot race either entry into Versions', async t => {
  const { server, base, data, save, reply, readback, response, writes, publishByHand } = await editor(t)
  server.on('GET', base, async () => { await readback.promise; return response(data) })
  await save()
  assert.equal(data.revision, 7)
  assert.deepEqual(writes().map(call => call.ifMatch), ['"r6"'])
  assertPublicationLocked('awaiting r7 receipt')
  assert.equal(title(), editedTitle)
  click('course-tab-info')
  assert.ok(screen.queryByTestId('course-tab-panel-info'))
  assertPublicationLocked('content is unmounted')
  click('course-tab-content')
  await act(async () => { reply.resolve() })
  assert.equal(server.callsTo('GET', base).length, 2)
  assertPublicationLocked('awaiting r7 readback')
  await act(async () => { readback.resolve() })
  await publishByHand()
  assert.equal(writes().length, 1)
})

test('C016: a rejected save keeps the text for correction and cannot publish the old draft', async t => {
  const { server, study, data, save, reply, writes, publications, publishByHand } = await editor(t)
  server.on('PUT', study, async () => { await reply.promise; return { status: 400, error: 'VALIDATION_ERROR' } })
  await save()
  assertPublicationLocked('awaiting rejected save')
  await act(async () => { reply.resolve() })
  assertPublicationLocked('save rejected')
  assert.equal(title(), editedTitle)
  assert.equal(data.revision, 6)
  assert.equal(publications().length, 0)
  assert.equal(writes().length, 1)
  server.on('PUT', study, call => Response.json({ success: true, ...acceptStudy(data, call) }, { headers: { etag: '"r7"' } }))
  fireEvent.change(screen.getByTestId('lesson-title-en'), { target: { value: 'Corrected' } })
  await save()
  assert.equal(title(), 'Corrected')
  assert.deepEqual(writes().map(call => call.ifMatch), ['"r6"', '"r6"'])
  await publishByHand()
})

test('C016: even a matching early Reload cannot unlock publication while the study request is in flight', async t => {
  const { server, base, save, reply, writes, publishByHand } = await editor(t)
  await save()
  await act(async () => { fireEvent.click(screen.getByText('Reload', { selector: 'button' })) })
  assert.equal(server.callsTo('GET', base).length, 2)
  assertPublicationLocked('r7 detail arrived before its receipt')
  await act(async () => { reply.resolve() })
  assert.equal(title(), editedTitle)
  assert.equal(writes().length, 1)
  await publishByHand()
})

test('C016: a rejected second save cannot hide a pending write for the same lesson and language', async t => {
  const { server, base, data, study, save, reply, response, writes, publishByHand } = await editor(t)
  const obsolete = response(data)
  const reload = async () => {
    await act(async () => { fireEvent.click(screen.getByText('Reload', { selector: 'button' })) })
  }
  server.on('PUT', study, async call => {
    if (writes().length === 2) return { status: 400, error: 'VALIDATION_ERROR' }
    // The first request is still travelling to the server during the second attempt.
    await reply.promise
    return response(acceptStudy(data, call).data)
  })
  await save()
  click('course-tab-info')
  click('course-tab-content')
  fireEvent.change(screen.getByTestId('lesson-title-en'), { target: { value: 'Second title' } })
  await save()
  assert.deepEqual(writes().map(call => call.ifMatch), ['"r6"', '"r6"'])
  assert.equal(title(), 'Second title')
  assertPublicationLocked('the newer save was rejected')
  await reload()
  assert.equal(data.revision, 6)
  assert.equal(server.callsTo('GET', base).length, 2)
  assertPublicationLocked('an r6 review cannot settle a pending request')
  await act(async () => { reply.resolve() })
  assert.equal(data.revision, 7)
  assert.equal(title(), 'Second title')
  assertPublicationLocked('an older receipt cannot acknowledge the failed correction')
  // The superseded PUT still proves that r7 exists. A stale r6 replica read
  // must not release the guard or replace the unsaved second title.
  server.on('GET', base, () => obsolete)
  await reload()
  assert.equal(server.callsTo('GET', base).length, 3)
  assertPublicationLocked('review predates the superseded r7 receipt')
  assert.equal(title(), 'Second title')
  server.on('GET', base, () => response(data))
  await reload()
  assert.equal(server.callsTo('GET', base).length, 4)
  assert.equal(title(), 'Second title')
  assert.equal(writes().length, 2)
  await publishByHand()
})

for (const failure of ['lost receipt', 'failed readback', 'obsolete readback'] as const) {
  test('C016: ' + failure + ' requires an explicit read before publication without resubmitting study', async t => {
    const { server, base, data, study, save, reply, response, writes, publishByHand } = await editor(t)
    if (failure === 'lost receipt') {
      server.on('PUT', study, call => {
        acceptStudy(data, call)
        throw new TypeError('Connection lost after commit')
      })
    } else {
      const obsolete = response(data)
      server.on('GET', base, () => failure === 'failed readback'
        ? { status: 503, error: 'INTERNAL_ERROR' }
        : obsolete)
      reply.resolve()
    }
    await save()
    assert.equal(data.revision, 7)
    assert.equal(title(), editedTitle)
    assert.equal(writes().length, 1)
    assertPublicationLocked(failure)
    const priorReads = server.callsTo('GET', base).length
    server.on('GET', base, () => response(data))
    await act(async () => { fireEvent.click(screen.getByText('Reload', { selector: 'button' })) })
    assert.equal(server.callsTo('GET', base).length, priorReads + 1)
    assert.equal(title(), editedTitle)
    await publishByHand()
    assert.equal(writes().length, 1)
  })
}
