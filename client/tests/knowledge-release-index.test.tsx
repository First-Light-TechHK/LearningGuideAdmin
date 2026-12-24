import './support/dom'
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { ConfigProvider } from 'antd'
import { knowledgeApi, type ReleaseSummary } from '../src/api/knowledge'
import { buildAccess, WorkspaceAccessContext } from '../src/backoffice/lib/workspaceAccessState'
import { PublishPanel } from '../src/components/knowledge/PublishPanel'
import { App } from '../src/components/ui'
import { useKnowledgeStore } from '../src/stores/knowledgeStore'

const initial = useKnowledgeStore.getState()
const originalList = knowledgeApi.listReleases
const originalRebuild = knowledgeApi.rebuildReleaseIndex
const originalPublish = knowledgeApi.publish
const originalPackageImport = knowledgeApi.importReleasePackage

afterEach(() => {
  cleanup()
  useKnowledgeStore.setState(initial, true)
  knowledgeApi.listReleases = originalList
  knowledgeApi.rebuildReleaseIndex = originalRebuild
  knowledgeApi.publish = originalPublish
  knowledgeApi.importReleasePackage = originalPackageImport
})

test('previews the selected package before importing into an unpublished course', async () => {
  useKnowledgeStore.setState({ courses: [{ id:'target',title:'Target',courseCode:'B',description:null,externalId:null,createdAt:'',updatedAt:'' }] })
  knowledgeApi.listReleases = async () => []
  const file = new File(['zip'], 'v1.lgknowledge.zip')
  const actions: string[] = []
  let uploaded!: () => void
  let respond!: () => void
  knowledgeApi.importReleasePackage = async (id, selected, action, options) => {
    if (actions.length < 2) {
      const progress = (loaded: number) => options!.onUploadProgress!({ loaded, total: 4, bytes: 2, lengthComputable: true })
      progress(2)
      uploaded = () => progress(4)
      await new Promise<void>(resolve => { respond = resolve })
    }
    assert.equal(id,'target')
    assert.equal(selected,file)
    actions.push(action)
    if (action === 'apply' && actions.length === 2) throw new Error('Write failed')
    return {id:action==='apply'?'v1':null,versionTag:'V1',sourceCourse:'A',pages:1,cards:4,images:1,duplicate:false,draft:false,unlinkedCards:['Card 1'],conflicts:['F1'],types:[{type:'concept',count:4}]}
  }
  render(<MemoryRouter initialEntries={['/en-GB']}><Routes><Route path="/:locale" element={
    <ConfigProvider theme={{ token: { motion: false } }}><App>
      <WorkspaceAccessContext.Provider value={buildAccess('ADMIN', 'knowledge')}><PublishPanel /></WorkspaceAccessContext.Provider>
    </App></ConfigProvider>
  } /></Routes></MemoryRouter>)
  fireEvent.click(await screen.findByRole('button',{name:'Version history'}))
  const dialog=within(await screen.findByRole('dialog'))
  assert.equal(dialog.getAllByRole('button', {name:'Choose file'}).length, 1)
  await act(async()=> fireEvent.change(dialog.getByLabelText('Upload version package'),{target:{files:[file]}}))
  assert.equal(dialog.getByRole('progressbar', { name: /Uploading for preview/ }).getAttribute('value'), '50')
  act(uploaded)
  assert.equal(dialog.getByRole('progressbar', { name: /validating package/ }).hasAttribute('value'), false)
  await act(async () => respond())
  assert.ok(dialog.getByText('Validated, awaiting confirmation'))
  assert.deepEqual(actions,['preview'])
  assert.ok(dialog.getByText(/4 teaching entries/))
  assert.ok(dialog.getByText(/Import into B · Target/))
  assert.ok(dialog.getByText(/Relink them after importing: Card 1/))
  assert.ok(dialog.getByText(/F1/))
  await act(async()=>fireEvent.click(dialog.getByRole('button',{name:'Add this version'})))
  assert.equal(dialog.getByRole('progressbar', { name: /Uploading again to apply/ }).getAttribute('value'), '50')
  act(uploaded)
  assert.equal(dialog.getByRole('progressbar', { name: /Saving/ }).hasAttribute('value'), false)
  await act(async () => respond())
  assert.ok(dialog.getByRole('alert').textContent?.includes('Write failed'))
  assert.equal(dialog.queryByRole('progressbar'), null)
  await act(async()=>fireEvent.click(dialog.getByRole('button',{name:'Add this version'})))
  assert.deepEqual(actions,['preview','apply','apply'])
  assert.ok(dialog.getByText('Package applied'))
  assert.ok(dialog.getByRole('listitem').textContent?.includes('Card 1'))
})

test('requires revision notes and submits only those notes for the selected course', async () => {
  useKnowledgeStore.setState({ courses: [{ id: 'c1', title: 'Course 1', description: null, externalId: null, createdAt: '', updatedAt: '' }] })
  knowledgeApi.listReleases = async () => []
  const calls: Parameters<typeof knowledgeApi.publish>[] = []
  knowledgeApi.publish = async (...args) => {
    calls.push(args)
    return {} as Awaited<ReturnType<typeof knowledgeApi.publish>>
  }
  render(<MemoryRouter initialEntries={['/en-GB']}><Routes><Route path="/:locale" element={
    <ConfigProvider theme={{ token: { motion: false } }}><App>
      <WorkspaceAccessContext.Provider value={buildAccess('ADMIN', 'knowledge')}>
        <PublishPanel />
      </WorkspaceAccessContext.Provider>
    </App></ConfigProvider>
  } /></Routes></MemoryRouter>)
  fireEvent.click(await screen.findByRole('button', { name: 'Create Release' }))
  const dialog = within(await screen.findByRole('dialog'))
  const notes = dialog.getByRole('textbox')
  const publish = dialog.getByRole<HTMLButtonElement>('button', { name: 'Publish' })
  fireEvent.change(notes, { target: { value: '   ' } })
  assert.equal(publish.disabled, true)
  fireEvent.change(notes, { target: { value: ' Reviewed ' } })
  await act(async () => fireEvent.click(publish))
  assert.deepEqual(calls, [['c1', 'Reviewed']])
})

test('shows the failed release index and refreshes its status after rebuilding', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  useKnowledgeStore.setState({ courses: [{ id: 'c1', title: 'Course 1', description: null, externalId: null, createdAt: '', updatedAt: '' }] })
  const release: ReleaseSummary = {
    id: 'r1', versionTag: 'Release 1', revisionNotes: '', createdAt: '2026-11-23T03:00:00Z',
    isActive: false, isEditing: true, isTestSelected: true, indexStatus: 'failed', indexChunkCount: 0, hasEditorSnapshot: true,
  }
  let lists = 0
  knowledgeApi.listReleases = async () => {
    lists++
    return [release]
  }
  const rebuilt: string[] = []
  knowledgeApi.rebuildReleaseIndex = async (id) => {
    rebuilt.push(id)
    return { id }
  }

  render(<MemoryRouter initialEntries={['/en-GB']}><Routes><Route path="/:locale" element={
    <ConfigProvider theme={{ token: { motion: false } }}><App>
      <WorkspaceAccessContext.Provider value={buildAccess('ADMIN', 'knowledge')}>
        <PublishPanel />
      </WorkspaceAccessContext.Provider>
    </App></ConfigProvider>
  } /></Routes></MemoryRouter>)
  assert.ok(await screen.findByText('Index build failed'))
  fireEvent.click(screen.getByText('Release 1'))
  const history = within(await screen.findByRole('dialog'))
  assert.ok(history.getByText('Index build failed'))
  assert.ok(history.getByRole('button', { name: 'Download files for Release 1' }))
  assert.equal(history.queryByRole('button', { name: 'Delete version Release 1' }), null)
  assert.equal(history.queryByRole('button', { name: 'Switch to this version' }), null)

  await act(async () => fireEvent.click(history.getByRole('button', { name: 'Rebuild index' })))
  assert.deepEqual(rebuilt, ['r1'])
  assert.ok(history.getByText('Building index'))
  release.indexStatus = 'ready'
  release.indexChunkCount = 42
  await act(async () => t.mock.timers.tick(3000))
  assert.ok(history.getByText('Index ready (42 chunks)'))
  await act(async () => t.mock.timers.tick(3000))
  assert.equal(lists, 2)
})

const releaseForDownload: ReleaseSummary = {
  id: 'current', versionTag: 'V2', revisionNotes: 'Teaching entries updated', createdAt: '2026-11-27T08:00:00Z',
  isActive: true, isEditing: true, isTestSelected: true, hasEditorSnapshot: true,
}

async function openDownloadHistory(role: 'ADMIN' | 'COURSE_CREATOR', archived = false) {
  useKnowledgeStore.setState({ courses: [{ ...(archived && { courseStatus: 'archived' as const }), id: 'c1', title: 'Course 1', description: null, externalId: null, createdAt: '', updatedAt: '' }] })
  knowledgeApi.listReleases = async () => [releaseForDownload, {
    ...releaseForDownload, id: 'old', versionTag: 'V1', isActive: false, isEditing: false, isTestSelected: false, hasEditorSnapshot: false,
  }]
  render(<MemoryRouter initialEntries={['/en-GB']}><Routes><Route path="/:locale" element={
    <ConfigProvider theme={{ token: { motion: false } }}><App>
      <WorkspaceAccessContext.Provider value={buildAccess(role, 'knowledge')}><PublishPanel /></WorkspaceAccessContext.Provider>
    </App></ConfigProvider>
  } /></Routes></MemoryRouter>)
  fireEvent.click(await screen.findByText('V2'))
  return within(await screen.findByRole('dialog', { name: 'Version history' }))
}

test('closing history aborts draft download and ignores its late completion', async (t) => {
  let signal: AbortSignal
  let finish!: () => void
  t.mock.method(knowledgeApi, 'exportKnowledgeDraft', async (course, options) => {
    assert.equal(course, 'c1')
    signal = options.signal
    options.progress('draft.zip', 4, 10)
    await new Promise<void>(resolve => { finish = resolve })
    return { blob: new Blob(['draft']), filename: 'draft.zip' }
  })
  const save = t.mock.method(HTMLAnchorElement.prototype, 'click', () => undefined)
  const history = await openDownloadHistory('ADMIN', true)
  fireEvent.click(history.getByRole('button', { name: 'Download current draft' }))
  assert.equal(history.getByRole('progressbar').getAttribute('value'), '40')
  fireEvent.click(history.getByRole('button', { name: 'Close' }))
  assert.equal(signal!.aborted, true)
  await act(async () => finish())
  assert.equal(save.mock.callCount(), 0)
})

test('the same upload control recognises a draft and refreshes the editable workspace', async () => {
  const history = await openDownloadHistory('ADMIN')
  const actions: string[] = []
  useKnowledgeStore.setState({ refreshDetail: async id => { actions.push('refresh:' + id) } })
  knowledgeApi.importReleasePackage = async (id, file, action) => {
    assert.equal(id, 'c1')
    assert.equal(file.name, 'old.lgknowledge.zip')
    actions.push(action)
    return { id: null, versionTag: 'Draft', sourceCourse: 'Old', draft: true, unlinkedCards: [],
      pages: 1, cards: 1, images: 0, duplicate: false, conflicts: [], types: [] }
  }
  const file = new File(['zip'], 'old.lgknowledge.zip')
  await act(async () => fireEvent.change(history.getByLabelText('Upload version package'), { target: { files: [file] } }))
  assert.equal(history.queryByRole('button', { name: 'Add this version' }), null)
  await act(async () => fireEvent.click(history.getByRole('button', { name: 'Append to current draft' })))
  assert.deepEqual(actions, ['preview', 'apply', 'refresh:c1'])
})

test('keeps preview controls outside the focusable page content', async (t) => {
  t.mock.method(knowledgeApi, 'getRelease', async (id: string) => {
    assert.equal(id, 'current')
    return {
      ...releaseForDownload,
      courseId: 'c1',
      snapshotData: { pages: [{ id: 'p1', title: 'Page 1', contentMd: '## Archived content', sectionTags: null }] },
    }
  })
  const history = await openDownloadHistory('ADMIN')
  fireEvent.click(history.getAllByRole('button', { name: 'Preview' })[0])
  const preview = within(await screen.findByRole('dialog', { name: 'Version preview' }))
  const content = await preview.findByRole('region', { name: 'Page 1' })
  assert.equal(content.tabIndex, 0)
  assert.ok(within(content).getByRole('heading', { name: 'Archived content' }))
  assert.equal(content.contains(preview.getByRole('combobox')), false)
  const back = preview.getByRole('button', { name: 'Back to version history' })
  assert.equal(content.contains(back), false)
  fireEvent.click(back)
  assert.ok(history.getByRole('button', { name: 'Download files for V2' }))
})

test('cancel closes file selection and leaves version history open', async () => {
  const history = await openDownloadHistory('ADMIN')
  fireEvent.click(history.getByRole('button', { name: 'Download files for V2' }))
  const dialog = within(await screen.findByRole('dialog', { name: 'Download version files' }))
  assert.equal(dialog.queryAllByRole('button', { name: 'Back to version history' }).length, 0)
  fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }))
  assert.equal(screen.queryAllByRole('dialog', { name: 'Download version files' }).length, 0)
  assert.ok(history.getByRole('button', { name: 'Download files for V2' }))
})

test('offers only reading documents and a migration ZIP, then retries only the failed file', async (t) => {
  const requests: string[] = []
  const saved: string[] = []
  let failPackage = true
  t.mock.method(knowledgeApi, 'exportRelease', async (id: string, kind: string) => {
    requests.push(`${id}/${kind}`)
    if (kind === 'package' && failPackage) throw new Error('Download failed')
    return { blob: new Blob(['zip']), filename: kind === 'package' ? 'V2.lgknowledge.zip' : 'V2.zip' }
  })
  t.mock.method(URL, 'createObjectURL', () => 'blob:release-transfer-test')
  t.mock.method(HTMLAnchorElement.prototype, 'click', function (this: HTMLAnchorElement) { saved.push(this.download) })

  const history = await openDownloadHistory('ADMIN')
  assert.equal(history.getAllByRole('button', { name: 'Download files for V2' }).length, 1)
  assert.ok(history.getByRole('button', { name: 'Delete version V1' }))
  fireEvent.click(history.getByRole('button', { name: 'Download files for V2' }))
  const dialog = within(await screen.findByRole('dialog', { name: 'Download version files' }))
  const items = dialog.getAllByRole<HTMLInputElement>('checkbox')
  assert.equal(items.length, 2)
  assert.match(items[0].parentElement?.textContent ?? '', /Reading documents.*\.zip/)
  assert.match(items[1].parentElement?.textContent ?? '', /Download version package.*\.lgknowledge\.zip/)
  assert.equal(dialog.getByRole<HTMLButtonElement>('button', { name: 'Next' }).disabled, true)
  fireEvent.click(dialog.getByRole('button', { name: 'Select all' }))
  assert.ok(items.every(item => item.checked))
  fireEvent.click(dialog.getByRole('button', { name: 'Next' }))
  fireEvent.click(dialog.getByRole('button', { name: 'Back' }))
  assert.ok(dialog.getAllByRole<HTMLInputElement>('checkbox').every(item => item.checked))
  fireEvent.click(dialog.getByRole('button', { name: 'Next' }))
  assert.deepEqual(requests, [])
  await act(async () => fireEvent.click(dialog.getByRole('button', { name: 'Download files (2)' })))
  assert.deepEqual(requests, ['current/export', 'current/package'])
  assert.deepEqual(saved, ['V2.zip'])
  assert.ok(dialog.getByRole('alert'))
  failPackage = false
  await act(async () => fireEvent.click(dialog.getByRole('button', { name: 'Download remaining files (1)' })))
  assert.deepEqual(requests, ['current/export', 'current/package', 'current/package'])
  assert.deepEqual(saved, ['V2.zip', 'V2.lgknowledge.zip'])
  assert.equal(dialog.queryByRole('alert'), null)
})

test('legacy packages are selectable individually and via select all, with a recovery warning', async () => {
  const history = await openDownloadHistory('COURSE_CREATOR')
  assert.equal(history.queryByLabelText('Upload version package'), null)
  assert.equal(history.queryByRole('button', { name: 'Switch to this version' }), null)
  assert.equal(history.queryByRole('button', { name: 'Delete version V1' }), null)
  fireEvent.click(history.getByRole('button', { name: 'Download files for V1' }))
  const dialog = within(await screen.findByRole('dialog', { name: 'Download version files' }))
  assert.ok(dialog.getByText(/Teaching entries cannot be restored/))
  const version = dialog.getAllByRole<HTMLInputElement>('checkbox')[1]
  fireEvent.click(version)
  assert.equal(version.checked, true)
  fireEvent.click(version)
  fireEvent.click(dialog.getByRole('button', { name: 'Select all' }))
  assert.deepEqual(dialog.getAllByRole<HTMLInputElement>('checkbox').map(item => [item.checked, item.disabled]), [
    [true, false], [true, false],
  ])
  fireEvent.click(dialog.getByRole('button', { name: 'Next' }))
  assert.ok(dialog.getByRole('button', { name: 'Download files (2)' }))
  assert.ok(dialog.getByText('Reading documents'))
  assert.ok(dialog.getByText('Download version package'))
})
