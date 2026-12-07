import assert from 'node:assert/strict'
import test from 'node:test'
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
