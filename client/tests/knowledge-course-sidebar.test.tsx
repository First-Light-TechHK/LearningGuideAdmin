import './support/dom'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { ConfigProvider } from 'antd'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { knowledgeApi, type Course, type ExternalCourseStatus, type PageNode } from '../src/api/knowledge'
import type { SessionEmployee } from '../src/backoffice/contracts/employee'
import { EmployeeContext } from '../src/backoffice/employeeSession'
import { buildAccess, WorkspaceAccessContext } from '../src/backoffice/lib/workspaceAccessState'
import { Sidebar } from '../src/components/layout/Sidebar'
import { App } from '../src/components/ui'
import { useKnowledgeStore } from '../src/stores/knowledgeStore'
import { clearWorkspaceSessions, employeeWorkspace } from '../src/stores/workspaceSession'

const legacy: Course = {
  id: 'old-library', externalId: 'modeling-life', title: 'Modeling life', legacyTitle: 'Modeling life',
  description: null, createdAt: '', updatedAt: '', courseStatus: 'unlinked',
}
const other = { ...legacy, id: 'other-library', title: 'Another library', externalId: 'other', legacyTitle: undefined }
const unchanged = { created: 0, courseCreated: 0, updated: 0, staleMarked: 0, unchanged: true }
const page: PageNode = {
  id: 'old-page', title: 'Original knowledge page', contentMd: 'Original content',
  sectionTags: {}, sortOrder: 0, syncState: 'SYNCED',
}
const employee: SessionEmployee = {
  employeeId: 'legacy-picker-test', loginEmail: 'test@example.test', role: 'ADMIN', displayName: 'Test user',
  accountStatus: 'ACTIVE', emailVerification: 'VERIFIED', displayStatus: 'Active', isBootstrapAdmin: false,
}

function renderSidebar(target: string | null, url = '/en-GB/knowledge', role: SessionEmployee['role'] = 'ADMIN') {
  employeeWorkspace(employee.employeeId).write('pages.target', target)
  return render(<MemoryRouter initialEntries={[url]}><Routes>
    <Route path="/:locale/knowledge" element={<ConfigProvider virtual={false} theme={{ token: { motion: false } }}><App>
      <EmployeeContext.Provider value={{ ...employee, role }}>
        <WorkspaceAccessContext.Provider value={buildAccess(role, 'knowledge')}><Sidebar /></WorkspaceAccessContext.Provider>
      </EmployeeContext.Provider>
    </App></ConfigProvider>} />
  </Routes></MemoryRouter>)
}

test('a saved legacy course stays open when the online catalogue fails or becomes empty', async (t) => {
  const original = useKnowledgeStore.getState()
  t.after(() => { cleanup(); clearWorkspaceSessions(); useKnowledgeStore.setState(original, true) })
  t.mock.method(knowledgeApi, 'listExternalCourses', async () => { throw new Error('Catalogue unavailable') })
  t.mock.method(knowledgeApi, 'syncCourseTitles', async () => unchanged)
  t.mock.method(knowledgeApi, 'listCourses', async () => [legacy, other])
  t.mock.method(knowledgeApi, 'getCourse', async id => ({ ...(id === legacy.id ? legacy : other), pages: id === legacy.id ? [page] : [] }))
  useKnowledgeStore.setState({ courses: [legacy, other] })
  renderSidebar('modeling-life')
  await screen.findByText('Catalogue unavailable')
  await screen.findByText(page.title)
  assert.equal(useKnowledgeStore.getState().selectedExternalId, 'knowledge:old-library')

  fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Course catalogue' }))
  await screen.findByText('Legacy knowledge courses')
  const draft = { pageId: page.id, title: page.title, contentMd: 'Unsaved text', sectionTags: {}, saveState: 'dirty' as const }
  act(() => useKnowledgeStore.setState({ draft, selectedPageId: page.id, selectedCourseId: legacy.id }))
  knowledgeApi.listExternalCourses = async () => []
  fireEvent.click(screen.getByRole('button', { name: /Sync course titles/ }))
  await waitFor(() => assert.equal(useKnowledgeStore.getState().externalCoursesError, null))
  assert.equal(useKnowledgeStore.getState().selectedExternalId, 'knowledge:old-library')
  assert.equal(useKnowledgeStore.getState().draft, draft)
})

test('a direct link selects its legacy course ahead of a saved filter for another course', async (t) => {
  const original = useKnowledgeStore.getState()
  t.after(() => { cleanup(); clearWorkspaceSessions(); useKnowledgeStore.setState(original, true) })
  t.mock.method(knowledgeApi, 'listExternalCourses', async () => [])
  useKnowledgeStore.setState({
    courses: [legacy, other], selectedExternalId: 'knowledge:other-library',
    details: { [legacy.id]: { ...legacy, pages: [page] }, [other.id]: { ...other, pages: [] } },
  })
  renderSidebar('knowledge:other-library', `/en-GB/knowledge?courseId=${legacy.id}&pageId=${page.id}`)
  await screen.findByText(page.title)
  assert.equal(useKnowledgeStore.getState().selectedExternalId, 'knowledge:old-library')
})

test('same-name offline courses and legacy knowledge have separate directory selections', async (t) => {
  const original = useKnowledgeStore.getState()
  t.after(() => { cleanup(); clearWorkspaceSessions(); useKnowledgeStore.setState(original, true) })
  const offline: ExternalCourseStatus = {
    externalId: 'sci001-uuid', courseCode: 'SCI001', title: legacy.title,
    courseStatus: 'offline', localCourseId: null, status: 'not_synced',
  }
  t.mock.method(knowledgeApi, 'listExternalCourses', async () => [offline])
  t.mock.method(knowledgeApi, 'listCourses', async () => [legacy])
  t.mock.method(knowledgeApi, 'syncCourseTitles', async () => unchanged)
  useKnowledgeStore.setState({ courses: [legacy], details: { [legacy.id]: { ...legacy, pages: [page] } } })
  renderSidebar('modeling-life')
  await screen.findByText(page.title)

  const catalogue = screen.getByRole('combobox', { name: 'Course catalogue' })
  fireEvent.mouseDown(catalogue)
  await screen.findByText('Offline courses')
  await screen.findByText('Legacy knowledge courses')
  const options = within(screen.getByRole('listbox'))
  fireEvent.change(catalogue, { target: { value: 'Modeling life' } })
  assert.equal(options.getAllByRole('option').length, 2)
  fireEvent.change(catalogue, { target: { value: 'SCI001' } })
  assert.equal(options.getAllByRole('option').length, 1)
  fireEvent.click(options.getByRole('option', { name: /SCI001/ }))
  await screen.findByText('This course has no knowledge library content yet.')
  assert.equal(useKnowledgeStore.getState().selectedExternalId, offline.externalId)
  assert.equal(screen.queryByText(page.title), null)

  fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Course catalogue' }))
  fireEvent.click(within(await screen.findByRole('listbox')).getByRole('option', { name: /^Modeling life/ }))
  await screen.findByText(page.title)
  assert.equal(useKnowledgeStore.getState().selectedExternalId, 'knowledge:old-library')

  fireEvent.click(screen.getByRole('button', { name: /Sync course titles/ }))
  await screen.findByText('There are no online courses yet.')
  assert.ok(screen.getByText(page.title))
  assert.equal(useKnowledgeStore.getState().selectedExternalId, 'knowledge:old-library')
})

test('sync replaces an online placeholder with the existing knowledge editing workflow', async (t) => {
  const original = useKnowledgeStore.getState()
  t.after(() => { cleanup(); clearWorkspaceSessions(); useKnowledgeStore.setState(original, true) })
  const online: ExternalCourseStatus = {
    externalId: 'online-course', courseCode: 'ERH001', title: legacy.title,
    courseStatus: 'active', localCourseId: null, status: 'not_synced',
  }
  const linked: ExternalCourseStatus = {
    ...online, externalId: 'linked-course', courseCode: 'C002', title: other.title,
    localCourseId: other.id, status: 'synced',
  }
  let catalogue = [online, linked]
  let libraries: Course[] = [legacy, other]
  const newLibrary: Course = {
    ...legacy, id: 'new-library', externalId: online.externalId, legacyTitle: undefined,
    commerceCourseId: online.externalId, courseCode: online.courseCode,
    title: 'European Civilisation', courseStatus: 'active',
  }
  const newPage = { ...page, id: 'new-page', title: 'New knowledge page' }
  let newPages: PageNode[] = []
  t.mock.method(knowledgeApi, 'listExternalCourses', async () => catalogue)
  t.mock.method(knowledgeApi, 'listCourses', async () => libraries)
  t.mock.method(knowledgeApi, 'syncCourseTitles', async () => {
    catalogue = [{ ...online, title: newLibrary.title, localCourseId: newLibrary.id, status: 'synced' }, linked]
    libraries = [legacy, other, newLibrary]
    return { ...unchanged, courseCreated: 1, unchanged: false }
  })
  t.mock.method(knowledgeApi, 'getCourse', async () => ({ ...newLibrary, pages: newPages }))
  t.mock.method(knowledgeApi, 'createPage', async (id, { title }) => {
    assert.equal(id, newLibrary.id)
    assert.equal(title, newPage.title)
    newPages = [newPage]
    return newPage
  })
  useKnowledgeStore.setState({
    courses: [legacy, other],
    details: { [legacy.id]: { ...legacy, pages: [page] }, [other.id]: { ...other, pages: [] } },
  })
  renderSidebar(null)
  const tree = within(screen.getByRole('tree'))
  const onlineRow = (await tree.findByText('ERH001 ·')).closest<HTMLElement>('[role="treeitem"]')
  assert.ok(onlineRow)
  const onlineItem = within(onlineRow)
  assert.ok(onlineItem.getByText('Unlinked'))
  assert.equal(Boolean(onlineItem.queryByRole('img', { name: 'more' })), false)
  assert.equal(tree.getAllByText(legacy.title).length, 2)
  assert.equal(tree.getAllByText(other.title).length, 1)
  assert.ok(tree.getByText(page.title))

  fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Course catalogue' }))
  await screen.findByText('Online courses')
  await screen.findByText('Legacy knowledge courses')
  assert.equal(within(screen.getByRole('listbox')).getAllByRole('option').length, 3)

  fireEvent.click(screen.getByRole('button', { name: /Sync course titles/ }))
  await tree.findByText('European Civilisation')
  assert.equal(tree.getAllByText(legacy.title).length, 1)
  assert.ok(tree.getByText(page.title))

  fireEvent.change(screen.getByPlaceholderText('Search title or headings…'), { target: { value: 'erh001' } })
  assert.ok(tree.getByText('European Civilisation'))
  assert.equal(Boolean(tree.queryByText(page.title)), false)

  const courseRow = tree.getByText('European Civilisation').closest<HTMLElement>('[role="treeitem"]')
  assert.ok(courseRow)
  fireEvent.click(within(courseRow).getByRole('img', { name: 'more' }))
  fireEvent.click(await screen.findByText('New page'))
  const dialog = await screen.findByRole('dialog')
  fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: newPage.title } })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Create', exact: true }))
  await waitFor(() => assert.equal(Boolean(screen.queryByRole('dialog')), false))
  fireEvent.click(await tree.findByText(newPage.title))
  await waitFor(() => assert.equal(useKnowledgeStore.getState().draft?.pageId, newPage.id))
})

test('all courses shows online entries even before the first knowledge library exists', async (t) => {
  const original = useKnowledgeStore.getState()
  t.after(() => { cleanup(); clearWorkspaceSessions(); useKnowledgeStore.setState(original, true) })
  t.mock.method(knowledgeApi, 'listExternalCourses', async () => [{
    externalId: 'online-course', courseCode: 'ERH001', title: 'European Civilisation',
    localCourseId: null, status: 'not_synced',
  }])
  renderSidebar(null)
  await screen.findByRole('tree')
  assert.ok(within(screen.getByRole('tree')).getByText('European Civilisation'))
  assert.equal(screen.queryByText('No knowledge courses yet.'), null)
})

test('view-only staff can open a legacy course with its full title tooltip, without a sync action', async (t) => {
  const original = useKnowledgeStore.getState()
  t.after(() => { cleanup(); clearWorkspaceSessions(); useKnowledgeStore.setState(original, true) })
  t.mock.method(knowledgeApi, 'listExternalCourses', async () => [])
  useKnowledgeStore.setState({ courses: [legacy], details: { [legacy.id]: { ...legacy, pages: [page] } } })
  renderSidebar(legacy.externalId, '/en-GB/knowledge', 'COURSE_CREATOR')
  await screen.findByText(page.title)
  assert.equal(screen.queryByRole('button', { name: /Sync course titles/ }), null)

  const select = screen.getByRole('combobox', { name: 'Course catalogue' }).closest('.ant-select')
  const label = select?.querySelector('.knowledge-course-identity')
  assert.ok(label)
  fireEvent.mouseOver(label)
  assert.equal((await screen.findByRole('tooltip')).textContent, legacy.title)
  assert.ok(document.querySelector('.ant-tooltip-placement-right'))
})
