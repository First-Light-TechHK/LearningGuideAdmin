import assert from 'node:assert/strict'
import test from 'node:test'
import { http } from '../src/api/client'
import { knowledgeApi, type Course } from '../src/api/knowledge'
import { courseLabelText, findKnowledgeCourseOption, knowledgeCourseOptions } from '../src/components/knowledge/courseIdentity'
import { useKnowledgeStore } from '../src/stores/knowledgeStore'

const first = { id: 'k1', courseCode: 'C001', title: 'Same name', displayTitle: 'Same name' } as Course
const second = { ...first, id: 'k2', courseCode: 'C027', commerceCourseId: 's2' }

test('labels preserve IDs when course titles coincide or are missing', () => {
  assert.equal(courseLabelText(first), 'C001 · Same name')
  assert.equal(courseLabelText(second), 'C027 · Same name')
  assert.equal(courseLabelText({ ...second, displayTitle: null }), 'C027')
})

test('legacy aliases remain selectable without guessing from a matching online title or slug', () => {
  const legacy = { ...first, externalId: 'modeling-life', legacyTitle: 'Modeling life', courseCode: null }
  const online = { externalId: 'sci001', legacyExternalId: 'modeling-life', title: 'Modeling life', localCourseId: null, status: 'not_synced' as const }
  const groups = knowledgeCourseOptions([legacy], [online])
  assert.deepEqual(groups.online.map(entry => entry.value), ['sci001'])
  assert.equal(findKnowledgeCourseOption(groups, 'sci001')?.localCourseId, null)
  assert.equal(findKnowledgeCourseOption(groups, 'modeling-life')?.localCourseId, legacy.id)
  assert.equal(courseLabelText(groups.legacy[0].course), 'Modeling life')
  assert.equal(findKnowledgeCourseOption(knowledgeCourseOptions([legacy], []), 'modeling-life')?.value, 'knowledge:k1')

  const synced = { ...second, externalId: null }
  const afterSync = knowledgeCourseOptions([legacy, synced], [{ ...online, localCourseId: synced.id }])
  assert.equal(findKnowledgeCourseOption(afterSync, 'modeling-life')?.localCourseId, legacy.id)
  assert.equal(findKnowledgeCourseOption(afterSync, 'sci001')?.localCourseId, synced.id)
})

test('only confirmed links share a selection and archived knowledge stays out of the picker', () => {
  const groups = knowledgeCourseOptions([
    { ...second, externalId: 'modeling-life' },
    { ...first, courseStatus: 'archived' },
  ], [
    { externalId: 's2', title: 'Online title', localCourseId: 'k2', status: 'synced' },
    { externalId: 's1', title: 'Stale online title', localCourseId: 'k1', status: 'synced' },
  ])
  assert.deepEqual(groups.online.map(entry => entry.value), ['knowledge:k2'])
  assert.deepEqual(groups.legacy, [])
  assert.equal(findKnowledgeCourseOption(groups, 'modeling-life')?.value, 'knowledge:k2')
  assert.equal(findKnowledgeCourseOption(groups, 's2')?.value, 'knowledge:k2')
  assert.equal(findKnowledgeCourseOption(groups, 'k1'), undefined)
})

test('one sync refreshes both lists and preserves selection, draft and prior data on error', async (t) => {
  const original = { ...knowledgeApi }
  const state = useKnowledgeStore.getState()
  t.after(() => {
    Object.assign(knowledgeApi, original)
    useKnowledgeStore.setState(state, true)
  })
  const draft = { pageId: 'p2', title: 'Draft', contentMd: 'Unsaved text', sectionTags: {}, saveState: 'dirty' as const }
  useKnowledgeStore.setState({ courses: [first, second], selectedCourseId: 'k2', selectedPageId: 'p2', selectedExternalId: 's2', draft })
  let reads = 0
  let writes = 0
  const summary = { created: 0, courseCreated: 0, updated: 1, staleMarked: 0, unchanged: false }
  knowledgeApi.syncCourseTitles = async () => { writes += 1; return summary }
  knowledgeApi.listCourses = async () => [first, { ...second, displayTitle: 'Renamed' }]
  knowledgeApi.listExternalCourses = async () => {
    reads += 1
    return [{ externalId: 's2', title: 'Renamed', localCourseId: 'k2', status: 'synced' }]
  }
  knowledgeApi.syncStructure = async () => { throw new Error('Unexpected write') }
  const refresh = useKnowledgeStore.getState().refreshCourseCatalogue
  assert.deepEqual(await Promise.all([refresh(), refresh()]), [summary, summary])
  const next = useKnowledgeStore.getState()
  assert.equal(reads, 1)
  assert.equal(writes, 1)
  assert.equal(courseLabelText(next.courses[1]), 'C027 · Renamed')
  assert.equal(next.courses[0], first)
  assert.equal(next.selectedCourseId, 'k2')
  assert.equal(next.selectedPageId, 'p2')
  assert.equal(next.selectedExternalId, 'knowledge:k2')
  knowledgeApi.syncCourseTitles = async () => { throw new Error('Source unavailable') }
  await assert.rejects(refresh(), /Source unavailable/)
  assert.equal(useKnowledgeStore.getState().externalCourses[0].title, 'Renamed')
  knowledgeApi.syncCourseTitles = async () => summary
  knowledgeApi.listExternalCourses = async () => []
  await refresh()
  const empty = useKnowledgeStore.getState()
  assert.deepEqual(empty.externalCourses, [])
  assert.equal(empty.selectedExternalId, 'knowledge:k2')
  assert.equal(empty.selectedCourseId, 'k2')
  assert.equal(empty.selectedPageId, 'p2')
  assert.equal(empty.draft, draft)
  assert.equal(courseLabelText(empty.courses[1]), 'C027 · Renamed')

  useKnowledgeStore.setState({ selectedExternalId: 'source-no-longer-in-directory' })
  await refresh()
  assert.equal(useKnowledgeStore.getState().selectedExternalId, null)
  assert.equal(useKnowledgeStore.getState().draft, draft)
})

test('a course list request started before sync cannot remove a newly synced library', async (t) => {
  const original = useKnowledgeStore.getState()
  t.after(() => useKnowledgeStore.setState(original, true))
  let finishInitialRead!: (courses: Course[]) => void
  const initialRead = new Promise<Course[]>(resolve => { finishInitialRead = resolve })
  t.mock.method(knowledgeApi, 'listCourses', async () => [first, second])
    .mock.mockImplementationOnce(() => initialRead)
  t.mock.method(knowledgeApi, 'syncCourseTitles', async () => ({
    created: 0, courseCreated: 1, updated: 0, staleMarked: 0, unchanged: false,
  }))
  t.mock.method(knowledgeApi, 'listExternalCourses', async () => [{
    externalId: 's2', title: second.title, localCourseId: second.id, status: 'synced',
  }])

  const initialLoad = useKnowledgeStore.getState().loadCourses()
  await useKnowledgeStore.getState().refreshCourseCatalogue()
  finishInitialRead([first])
  await initialLoad
  assert.deepEqual(useKnowledgeStore.getState().courses, [first, second])
})

function openEditedPage() {
  const store = useKnowledgeStore.getState()
  const page = { id: 'a', title: 'Title', contentMd: 'Body', sortOrder: 0, syncState: 'SYNCED' as const, sectionTags: { 'h1-title': ['tag'] } }
  const other = { ...page, id: 'b', sortOrder: 1 }
  const detail = { ...first, updatedAt: 'old-workspace', pages: [page, other] }
  useKnowledgeStore.setState({
    details: { k1: detail }, selectedCourseId: 'k1', selectedPageId: 'a',
    draft: { ...page, pageId: 'a', workspaceStamp: detail.updatedAt, saveState: 'dirty' },
  })
  return { store, page, other, detail }
}

test('a failed catalogue read after save blocks switching, then retries the read without overwriting another edit', async (t) => {
  const { store, page, other, detail } = openEditedPage()
  t.after(() => useKnowledgeStore.setState(store, true))
  const write = t.mock.method(knowledgeApi, 'updatePage', async () => page)
  const current = [{ ...page, contentMd: 'Later edit' }, { ...other, contentMd: 'New target' }]
  const read = t.mock.method(knowledgeApi, 'getCourse', async () => ({ ...detail, pages: current }))
  read.mock.mockImplementationOnce(async () => { throw new Error('lost read') })

  await store.selectPage('k1', other.id)
  const waiting = useKnowledgeStore.getState()
  assert.equal(waiting.selectedPageId, 'a')
  assert.equal(waiting.draft?.contentMd, page.contentMd)
  await store.selectPage('k1', other.id)
  assert.equal(write.mock.callCount(), 1)
  assert.equal(read.mock.callCount(), 2)
  assert.equal(useKnowledgeStore.getState().draft?.contentMd, 'New target')
  assert.deepEqual(useKnowledgeStore.getState().details.k1.pages, current)
})

test('a rejected page write keeps text, tags and workspace identity and retries the write', async (t) => {
  const { store, page, detail } = openEditedPage()
  t.after(() => useKnowledgeStore.setState(store, true))
  const write = t.mock.method(knowledgeApi, 'updatePage', async () => page)
  write.mock.mockImplementationOnce(async () => { throw new Error('conflict') })
  const read = t.mock.method(knowledgeApi, 'getCourse', async () => detail)
  assert.equal(await store.flushSave(), false)
  assert.equal(useKnowledgeStore.getState().draft?.saveState, 'error')
  assert.equal(read.mock.callCount(), 0)
  assert.equal(await store.flushSave(), true)
  assert.equal(write.mock.callCount(), 2)
  for (const call of write.mock.calls) {
    assert.deepEqual(call.arguments.slice(0, 3), ['a', {
      title: page.title, contentMd: page.contentMd, sectionTags: page.sectionTags,
    }, detail.updatedAt])
    assert.equal(call.arguments.at(3), undefined)
  }
  assert.equal(useKnowledgeStore.getState().draft?.saveState, 'saved')
})

test('new text typed during save survives a failed refresh and is written once', async (t) => {
  const { store, page, other, detail } = openEditedPage()
  t.after(() => useKnowledgeStore.setState(store, true))
  const latest = { ...page, contentMd: 'Later' }
  const write = t.mock.method(knowledgeApi, 'updatePage', async () => latest)
  write.mock.mockImplementationOnce(async () => page)
  t.mock.method(knowledgeApi, 'getCourse', async () => ({ ...detail, pages: [latest, other] }))
    .mock.mockImplementationOnce(async () => { throw new Error('lost read') })
  const pending = store.flushSave()
  store.editDraft({ contentMd: latest.contentMd })
  assert.equal(await pending, false)
  const typed = useKnowledgeStore.getState().draft
  assert.equal(await store.flushSave(), true)
  assert.equal(typed?.contentMd, latest.contentMd)
  assert.equal(typed?.saveState, 'dirty')
  assert.deepEqual(write.mock.calls.map(c => c.arguments[1].contentMd), ['Body', 'Later'])
})

test('a late save cannot refresh over an activated workspace with the same page ID', async (t) => {
  const { store, page, detail } = openEditedPage()
  t.after(() => useKnowledgeStore.setState(store, true))
  let release!: (row: typeof page) => void
  const pending = new Promise<typeof page>(resolve => { release = resolve })
  t.mock.method(knowledgeApi, 'updatePage', () => pending)
  const activated = { ...detail, updatedAt: 'new-workspace', pages: [{ ...page, contentMd: 'Activated' }] }
  const read = t.mock.method(knowledgeApi, 'getCourse', async () => detail)
  read.mock.mockImplementationOnce(async () => activated)
  const saving = store.flushSave()
  const finishActivation = store.prepareActivateRelease('k1')
  await finishActivation()
  release(page)
  await saving
  assert.equal(read.mock.callCount(), 1)
  assert.deepEqual(useKnowledgeStore.getState().details.k1, activated)
  assert.equal(useKnowledgeStore.getState().draft, null)
})

test('a slow read started before activation cannot overwrite newer course details', async (t) => {
  const { store, page, detail } = openEditedPage()
  t.after(() => useKnowledgeStore.setState(store, true))
  const activated = { ...detail, updatedAt: 'new-workspace', pages: [{ ...page, contentMd: 'Activated' }] }
  let finish!: (data: typeof detail) => void
  const late = new Promise<typeof detail>(resolve => { finish = resolve })
  let started!: () => void
  const reading = new Promise<void>(resolve => { started = resolve })
  t.mock.method(knowledgeApi, 'updatePage', async () => page)
  const read = t.mock.method(knowledgeApi, 'getCourse', async () => activated)
  read.mock.mockImplementationOnce(() => { started(); return late })
  const saving = store.flushSave()
  await reading
  const finishActivation = store.prepareActivateRelease('k1')
  await finishActivation()
  finish(detail)
  await saving
  assert.deepEqual(useKnowledgeStore.getState().details.k1, activated)
  assert.equal(useKnowledgeStore.getState().draft, null)
})

for (const succeeds of [true, false]) {
  test(`switching after save only uses the latest overlapping course read (latest succeeds: ${succeeds})`, async (t) => {
    const { store, page, other, detail } = openEditedPage()
    t.after(() => useKnowledgeStore.setState(store, true))
    const fresh = { ...detail, pages: [page, { ...other, contentMd: 'Fresh target' }] }
    const write = t.mock.method(knowledgeApi, 'updatePage', async () => page)
    const read = t.mock.method(knowledgeApi, 'getCourse', async () => fresh)
    const started = Promise.withResolvers<void>()
    const firstRead = Promise.withResolvers<typeof detail>()
    read.mock.mockImplementationOnce(() => { started.resolve(); return firstRead.promise })
    if (!succeeds) read.mock.mockImplementationOnce(async () => { throw new Error('unavailable') }, 1)
    const selecting = store.selectPage('k1', other.id)
    await started.promise
    const newer = store.refreshDetail('k1', true)
    if (succeeds) await newer
    else await assert.rejects(newer, /unavailable/)
    firstRead.resolve(detail)
    await selecting
    if (!succeeds) {
      assert.equal(useKnowledgeStore.getState().selectedPageId, page.id)
      await store.selectPage('k1', other.id)
    }
    assert.equal(write.mock.callCount(), 1)
    assert.equal(useKnowledgeStore.getState().draft?.contentMd, 'Fresh target')
  })
}

test('a lost edit acknowledgement cannot replace another editor’s later tags after a catalogue refresh', async (t) => {
  const { store, page, detail } = openEditedPage()
  t.after(() => useKnowledgeStore.setState(store, true))
  let version = { ...page, editStamp: 'base' }
  const [first, second] = ['mine', 'later']
  const requests: string[] = []
  t.mock.method(http, 'put', async (_url: string, data: typeof page, config: { headers: Record<string, string> }) => {
    const stamp = config.headers['X-Page-Stamp']
    requests.push(stamp)
    if (stamp !== version.editStamp) throw Object.assign(new Error('Changed'), { code: 'CONFLICT' })
    version = { ...version, ...data, editStamp: first }
    throw new Error('no response')
  })
  t.mock.method(knowledgeApi, 'getCourse', async () => ({ ...detail, pages: [version, detail.pages[1]] }))
  useKnowledgeStore.setState({ draft: null, selectedPageId: null })
  await store.refreshDetail('k1', true)
  await store.selectPage('k1', 'a')
  store.editDraft({ contentMd: 'My change' })
  assert.equal(await store.flushSave(), false)
  assert.equal(version.contentMd, 'My change')
  version = { ...version, sectionTags: { 'h1-title': ['later tag'] }, editStamp: second }
  await store.refreshDetail('k1', true)
  await store.selectPage('k1', 'b')
  const current = useKnowledgeStore.getState()
  assert.deepEqual(requests, ['base', 'base'])
  assert.equal(current.selectedPageId, 'a')
  assert.equal(current.draft?.contentMd, 'My change')
  assert.equal(current.draft?.saveState, 'conflict')
  assert.deepEqual(version.sectionTags, { 'h1-title': ['later tag'] })
})

test('new input follows the acknowledged page version even if the catalogue read failed', async (t) => {
  const { store, page, detail } = openEditedPage()
  t.after(() => useKnowledgeStore.setState(store, true))
  let row = { ...page, editStamp: 'initial' }
  const sent: string[] = []
  t.mock.method(http, 'put', async (_url: string, data: typeof page, config: { headers: Record<string, string> }) => {
    sent.push(config.headers['X-Page-Stamp'])
    row = { ...row, ...data, editStamp: 'commit-' + sent.length }
    return { data: row }
  })
  t.mock.method(knowledgeApi, 'getCourse', async () => ({ ...detail, pages: [row] }))
    .mock.mockImplementationOnce(async () => { throw new Error('read unavailable') }, 1)
  useKnowledgeStore.setState({ selectedPageId: null, draft: null })
  await store.refreshDetail('k1', true)
  await store.selectPage('k1', 'a')
  store.editDraft({ title: 'Updated' })
  const save = store.flushSave()
  store.editDraft({ contentMd: 'More text' })
  assert.equal(await save, false)
  assert.equal(await store.flushSave(), true)
  assert.deepEqual(sent, ['initial', 'commit-1'])
  assert.equal(row.title, 'Updated')
  assert.equal(row.contentMd, 'More text')
})
