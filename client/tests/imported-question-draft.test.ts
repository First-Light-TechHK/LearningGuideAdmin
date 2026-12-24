import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mergeUnderstandingDraft, parseUnderstandingDraft, type UnderstandingDraft } from '../src/backoffice/pages/course-editor/drafts/understandingDraft'

const seed = Array.from({length: 6}, (_, i) => ({ code: 'K-010' + (i+1), question: 'original ' + i, referenceAnswer: 'answer ' + i }))
const imported = ['2','5','8'].map((q,i) => ({ code: 'K-010' + (7+i), question: q, referenceAnswer: String(Number(q)+1) }))
const base: UnderstandingDraft = {knowledgeEnabled: true, questions:seed, applicationEnabled:false, applicationScenario:'', applicationAnswer:'', applicationCriteria:''}
const fresh = {...base,questions:[...seed,...imported]}

test('application overrides stay with their question through refresh and restore', () => {
  const a = { id: 'a', question: 'Same', referenceAnswer: '70%', assessmentCriteria: 'A' }
  const b = { ...a, id: 'b', referenceAnswer: '30%', assessmentCriteria: 'B' }
  const before = { ...base, applicationQuestions: [a, b] }
  const mine = { ...before, applicationQuestions: [{ ...a, assessmentCriteria: 'local' }, b] }
  const server = { ...before, applicationQuestions: [a, { ...b, assessmentCriteria: 'remote' }] }
  const merged = mergeUnderstandingDraft(mine, before, server)
  assert.deepEqual(merged.applicationQuestions?.map(q => q.assessmentCriteria), ['local', 'remote'])
  assert.deepEqual(parseUnderstandingDraft(merged), merged)
  assert.equal(parseUnderstandingDraft({ ...before, applicationQuestions: [{ ...b, assessmentCriteria: 2 }] }), null)
})
test('after three rows are imported, an empty unsaved draft keeps its local deletions and shows all three new questions', () => {
  const result = mergeUnderstandingDraft({...base,questions:[]},base,fresh)
  assert.deepEqual(result.questions, imported)
  assert.deepEqual(mergeUnderstandingDraft(result,fresh,fresh).questions,imported)
})
test('import preserves edited existing rows, local additions and unsaved application answers', () => {
  const mine = {...base,questions:[{...seed[0],question:'edited'},...seed.slice(1),{code:'K-0007',question:'my note',referenceAnswer:'my answer'}],applicationScenario:'local application'}
  const result = mergeUnderstandingDraft(mine,base,fresh)
  assert.deepEqual(result.questions,[...mine.questions,...imported])
  assert.equal(result.applicationScenario,'local application')
})

test('legacy drafts keep their edits and inherit criteria only when unchanged locally', () => {
  const legacy = parseUnderstandingDraft({...base, applicationCriteria: undefined, applicationAnswer: 'unsaved'})
  assert.ok(legacy)
  const server = {...base, applicationCriteria: 'First\nSecond'}
  const merged = mergeUnderstandingDraft(legacy, base, server)
  assert.equal(merged.applicationAnswer, 'unsaved')
  assert.equal(merged.applicationCriteria, server.applicationCriteria)
  assert.equal(mergeUnderstandingDraft({...merged, applicationCriteria: ''}, server, server).applicationCriteria, '')
  assert.equal(parseUnderstandingDraft({...base, applicationCriteria: []}), null)
})
