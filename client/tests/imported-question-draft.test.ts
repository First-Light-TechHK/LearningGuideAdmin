import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mergeUnderstandingDraft, parseUnderstandingDraft, understandingDraftOf, type UnderstandingDraft } from '../src/backoffice/pages/course-editor/drafts/understandingDraft'

const seed = Array.from({length: 6}, (_, i) => ({ code: 'K-010' + (i+1), question: 'original ' + i, referenceAnswer: 'answer ' + i }))
const imported = ['2','5','8'].map((q,i) => ({ code: 'K-010' + (7+i), question: q, referenceAnswer: String(Number(q)+1) }))
const base: UnderstandingDraft = {knowledgeEnabled: true, questions:seed, applicationEnabled:false, applicationQuestions:[]}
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
  const mine = {...base,questions:[{...seed[0],question:'edited'},...seed.slice(1),{code:'K-0007',question:'my note',referenceAnswer:'my answer'}],applicationQuestions:[{id:'legacy', question:'local application', referenceAnswer:''}]}
  const result = mergeUnderstandingDraft(mine,base,fresh)
  assert.deepEqual(result.questions,[...mine.questions,...imported])
  assert.equal(result.applicationQuestions[0].question,'local application')
})

test('legacy drafts keep their edits and inherit criteria only when unchanged locally', () => {
  const stored = {...base, applicationQuestions: undefined, applicationScenario: 'Legacy', applicationAnswer: 'saved'}
  const original = parseUnderstandingDraft(stored)!
  const legacy = parseUnderstandingDraft({...stored, applicationAnswer: 'unsaved'})!
  const server = parseUnderstandingDraft({...stored, applicationCriteria: 'First\nSecond'})!
  const merged = mergeUnderstandingDraft(legacy, original, server)
  assert.equal(merged.applicationQuestions[0].referenceAnswer, 'unsaved')
  assert.equal(merged.applicationQuestions[0].assessmentCriteria, 'First\nSecond')
  const cleared = parseUnderstandingDraft({...stored, applicationCriteria: ''})!
  assert.equal(mergeUnderstandingDraft(cleared, server, server).applicationQuestions[0].assessmentCriteria, undefined)
  assert.equal(parseUnderstandingDraft({...base, applicationCriteria: []}), null)
})

test('blank legacy overrides use the old shared text once in saved data and draft storage', () => {
  const blank = {id:'a', question:'Same', referenceAnswer:'A', assessmentCriteria:' \n '}
  const old = {scenario:'Same', referenceAnswer:'A', questions:[blank], assessmentCriteria:'Shared'}
  const lesson = {questions:[], applicationTest:old} as unknown as Parameters<typeof understandingDraftOf>[0]
  assert.equal(understandingDraftOf(lesson).applicationQuestions[0].assessmentCriteria, 'Shared')
  const restored = parseUnderstandingDraft({...base, applicationQuestions:[blank], applicationCriteria:'Shared'})!
  assert.equal(restored.applicationQuestions[0].assessmentCriteria, 'Shared')
  restored.applicationQuestions[0].assessmentCriteria = ''
  assert.equal(parseUnderstandingDraft(restored)!.applicationQuestions[0].assessmentCriteria, undefined)
  const pending = parseUnderstandingDraft({...base, applicationCriteria:'Unsaved'})!
  assert.deepEqual(pending.applicationQuestions, [{id:'legacy', question:'', referenceAnswer:'', assessmentCriteria:'Unsaved'}])
})

test('legacy shared marking is expanded once and never returns after clearing a restored row', () => {
  const a = {id:'a', question:'Same', referenceAnswer:'A'}
  const b = {...a, id:'b', assessmentCriteria:'custom'}
  const stored = {...base, applicationQuestions:[a,b], applicationCriteria:'shared'}
  const converted = parseUnderstandingDraft(stored)!
  assert.deepEqual(converted.applicationQuestions.map(q=>q.assessmentCriteria), ['shared','custom'])
  converted.applicationQuestions[0].assessmentCriteria = ''
  assert.deepEqual(parseUnderstandingDraft(converted)!.applicationQuestions.map(q=>q.assessmentCriteria), [undefined,'custom'])
  const server = parseUnderstandingDraft({...stored,applicationQuestions:[b,a]})!
  const merged = mergeUnderstandingDraft(converted, parseUnderstandingDraft(stored)!, server)
  assert.deepEqual(merged.applicationQuestions.map(q=>[q.id,q.assessmentCriteria]), [['b','custom'],['a','']])
})

test('a remote deletion retains local edits with a fresh identity and reports a conflict', () => {
  const a = {id:'a', question:'A', referenceAnswer:'A', assessmentCriteria:'A'}
  const original = {...base, applicationQuestions:[a]}
  const mine = {...base, applicationQuestions:[{...a, assessmentCriteria:'local'}]}
  let conflicts = 0
  const result = mergeUnderstandingDraft(mine, original, base, () => { conflicts++ })
  assert.equal(conflicts, 1)
  assert.ok(result.applicationQuestions[0].id)
  assert.notEqual(result.applicationQuestions[0].id, 'a')
  assert.equal(result.applicationQuestions[0].assessmentCriteria, 'local')
  assert.deepEqual(parseUnderstandingDraft(result), result)
})
