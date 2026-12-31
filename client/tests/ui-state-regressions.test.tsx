import './support/dom'

import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import type { Lesson } from '../src/backoffice/contracts/course'
import type { StudentList } from '../src/backoffice/contracts/students'
import { EmployeeContext } from '../src/backoffice/employeeSession'
import { UnderstandingPanel } from '../src/backoffice/pages/course-editor/UnderstandingPanel'
import { StudentManagementPage } from '../src/backoffice/pages/StudentManagementPage'
import { MarkdownToolbar } from '../src/components/knowledge/MarkdownToolbar'
import { deferred, employee, installFakeServer, type Reply } from './support/helpdesk-fake'

afterEach(cleanup)

function lesson(id: string): Lesson {
  return {
    id, code: id, sortOrder: 1, localizations: [], exhibits: [], readings: [],
    questions: [{ code: 'K-0001', question: `Question ${id}`, referenceAnswer: `Answer ${id}` }],
    applicationTest: { scenario: `Scenario ${id}`, referenceAnswer: `Application ${id}` },
    learningPoints: [],
  }
}

test('understanding drafts survive parent renders and reset on lesson/language changes', () => {
  const first = lesson('one')
  const props = {
    locale: 'en-GB', courseId: 'course', lesson: first, language: 'en-GB', busy: false,
    setBusy: () => {}, onSaved: () => Promise.resolve(), onNotice: () => {},
  }
  const view = render(<UnderstandingPanel {...props} />)
  fireEvent.change(screen.getByDisplayValue('Question one'), { target: { value: 'Unsaved draft' } })
  view.rerender(<UnderstandingPanel {...props} busy />)
  assert.ok(screen.getByDisplayValue('Unsaved draft'))
  view.rerender(<UnderstandingPanel {...props} language="zh-CN" />)
  assert.ok(screen.getByDisplayValue('Question one'))
  view.rerender(<UnderstandingPanel {...props} lesson={lesson('two')} />)
  assert.ok(screen.getByDisplayValue('Question two'))
  assert.ok(screen.getByDisplayValue('Scenario two'))
  assert.equal(screen.queryByDisplayValue('Question one'), null)
})

test('legacy overrides take priority and clearing switches only this question to AI assessment', async () => {
  const server = installFakeServer()
  const path = '/api/backoffice/courses/course/lessons/overrides/application-test'
  server.on('PUT', path, { data: { enabled: true } })
  const first = lesson('overrides')
  const row = { id: 'b', question: 'Same', referenceAnswer: '30%', assessmentCriteria: 'Three' }
  first.applicationTest = { ...first.applicationTest!, questions: [row], assessmentCriteria: 'Shared' }
  try {
    render(<UnderstandingPanel locale="en-GB" courseId="course" lesson={first} language="en-GB" busy={false}
      canEdit setBusy={() => {}} onSaved={() => Promise.resolve()} onNotice={() => {}} />)
    const override = screen.getByDisplayValue('Three')
    const save = () => act(async () => { fireEvent.click(screen.getByText('Save Application Test')) })
    assert.equal(screen.queryByLabelText('Use the default criteria for this test'), null)
    assert.equal(screen.queryByDisplayValue('Shared'), null)
    fireEvent.change(override, {target: {value: '-'}})
    await save()
    assert.equal(override.getAttribute('aria-invalid'), 'true')
    fireEvent.change(override, {target: {value: 'item\n'.repeat(101)}})
    await save()
    assert.equal(server.callsTo('PUT', path).length, 0)
    fireEvent.change(override, {target: {value: 'Three out of ten'}})
    await save()
    fireEvent.change(override, {target: {value: '  \n '}})
    assert.ok(screen.getByText(/Leave blank for AI/))
    await save()
    const rows = server.callsTo('PUT', path).map(call => (call.body as {questions: unknown[]}).questions)
    assert.deepEqual(rows, [[{ ...row, assessmentCriteria: 'Three out of ten' }], [{ ...row, assessmentCriteria: null }]])
  } finally {
    server.restore()
  }
})

test('application criteria are optional free text, isolated by language and saved or cleared with the test', async () => {
  const server = installFakeServer()
  const path = '/api/backoffice/courses/course/lessons/criteria/application-test'
  server.on('PUT', path, { data: { enabled: true } })
  const first = lesson('criteria')
  const props = {
    locale: 'zh-CN', courseId: 'course', lesson: first, language: 'zh-CN', busy: false, canEdit: true,
    setBusy: () => {}, onSaved: () => Promise.resolve(), onNotice: () => {},
  }
  try {
    const view = render(<UnderstandingPanel {...props} />)
    const input = () => screen.getByRole('textbox', {name: '评分标准（选填）'}) as HTMLTextAreaElement
    assert.equal(input().required, false)
    assert.ok(within(screen.getByRole('region', {name:'应用测试'})).getByText(/自主评估/))
    const text = '说明假设\n\n接受等价表达 $x^2$'
    fireEvent.change(input(), {target: {value: text}})
    view.rerender(<UnderstandingPanel {...props} language="en-GB" locale="en-GB" />)
    assert.equal((screen.getByLabelText('Marking criteria (optional)') as HTMLTextAreaElement).value, '')
    view.rerender(<UnderstandingPanel {...props} />)
    assert.equal(input().value, text)
    const save = async () => act(async () => { fireEvent.click(screen.getByText('保存应用测试')) })
    await save()
    assert.deepEqual(server.callsTo('PUT', path)[0].body, {
      language: 'zh-CN', enabled: true, gradingPolicy: 'per-question-v1', expectedApplication: first.applicationTest,
      questions: [{id: 'legacy', question: 'Scenario criteria', referenceAnswer: 'Application criteria', assessmentCriteria: text}],
    })
    const saved = {...first, applicationTest: {...first.applicationTest!, assessmentCriteria: text}}
    view.rerender(<UnderstandingPanel {...props} lesson={saved} />)
    assert.equal(input().value, text)
    fireEvent.change(input(), {target: {value: ''}})
    await save()
    assert.equal((server.callsTo('PUT', path)[1].body as {questions: {assessmentCriteria: string | null}[]}).questions[0].assessmentCriteria, null)
    view.rerender(<UnderstandingPanel {...props} />)
    assert.equal(input().value, '')
  } finally {
    server.restore()
  }
})

test('application export is scoped to a saved, enabled lesson and respects read-only access', () => {
  const current = lesson('export')
  const props = {
    locale: 'en-GB', courseId: 'course', lesson: current, language: 'en-GB', busy: false, canEdit: true,
    setBusy: () => {}, onSaved: () => Promise.resolve(), onNotice: () => {},
  }
  const view = render(<UnderstandingPanel {...props} />)
  const application = () => within(screen.getByRole('region', {name:'Application Test'}))
  const button = () => application().queryByRole('button', {name:'Export Excel'})
  assert.match(button()!.title, /Unsaved changes are excluded/)
  assert.ok(button()!.parentElement?.contains(screen.getByTestId('application-enabled')))
  view.rerender(<UnderstandingPanel {...props} canEdit={false} />)
  assert.ok(!button())
  assert.equal((screen.getByTestId('application-scenario') as HTMLTextAreaElement).readOnly, true)
  assert.ok(!application().queryByText('Save Application Test'))
  view.rerender(<UnderstandingPanel {...props} lesson={{...current, applicationTest:{...current.applicationTest!,enabled:false}}} />)
  assert.ok(!button())
  view.rerender(<UnderstandingPanel {...props} lesson={{...lesson('new'), applicationTest:null}} />)
  fireEvent.click(screen.getByTestId('application-enabled'))
  assert.ok(!button())
  assert.equal((screen.getByTestId('application-question-criteria') as HTMLTextAreaElement).value, '')
  assert.ok(!application().queryByRole('button', {name:'Delete question'}))
})

test('Markdown toolbar subscribes to the current editor and detaches the previous one', () => {
  const editor = {
    dom: document.createElement('div'),
    state: EditorState.create({ doc: '# First\n## Second', selection: { anchor: 3 } }),
  } as EditorView
  const view = render(<MemoryRouter><MarkdownToolbar view={editor} /></MemoryRouter>)
  const h1 = screen.getByRole('button', { name: 'H1' })
  assert.ok(h1.classList.contains('ant-btn-primary'))
  act(() => {
    editor.state = editor.state.update({ selection: { anchor: 12 } }).state
    fireEvent.keyUp(editor.dom)
  })
  assert.ok(screen.getByRole('button', { name: 'H2' }).classList.contains('ant-btn-primary'))
  assert.ok(!screen.getByRole('button', { name: 'H1' }).classList.contains('ant-btn-primary'))
  view.rerender(<MemoryRouter><MarkdownToolbar view={null} /></MemoryRouter>)
  act(() => fireEvent.keyUp(editor.dom))
  assert.ok((screen.getByRole('button', { name: 'H1' }) as HTMLButtonElement).disabled)
})

function studentPage(name: string, page: number): StudentList {
  return {
    items: [{
      id: name, name, email: `${name}@example.com`, accountStatus: 'active',
      emailVerification: 'verified', subscription: { count: 0, label: null, state: null },
      specialAccess: [], registeredAt: '2026-01-01T00:00:00Z',
    }],
    page, pageSize: 10, total: 20, counts: { total: 20, active: 20, inactive: 0 },
  }
}

test('student pagination keeps previous rows and ignores an older page response', async () => {
  const server = installFakeServer()
  const slow = deferred<Reply>()
  try {
    window.localStorage.clear()
    server.on('GET', '/api/students', (call) => call.query.get('page') === '2'
      ? slow.promise : { data: studentPage('First student', 1) })
    render(
      <MemoryRouter initialEntries={['/en-GB/student']}>
        <EmployeeContext.Provider value={employee('ADMIN')}>
          <Routes><Route path="/:locale/student" element={<StudentManagementPage />} /></Routes>
        </EmployeeContext.Provider>
      </MemoryRouter>,
    )
    await screen.findByText('First student')
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    await waitFor(() => assert.equal(server.callsTo('GET', '/api/students').length, 2))
    assert.ok(screen.getByText('First student'))
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }))
    await screen.findByText('First student')
    await act(async () => { slow.resolve({ data: studentPage('Stale student', 2) }) })
    assert.equal(screen.queryByText('Stale student'), null)
    assert.ok(screen.getByText('First student'))
  } finally {
    server.restore()
  }
})
