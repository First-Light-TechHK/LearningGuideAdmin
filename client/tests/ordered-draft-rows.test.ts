import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mergeOrderedDraftRows } from '../src/backoffice/pages/course-editor/drafts/merge'

type Row = { id?: string; code: string; question: string; answer: string }
const first: Row = { id: 'one', code: 'K-0101', question: 'q', answer: 'a' }
const opts = { fields: ['question', 'answer'] as const, legacyKey: (row: Row) => row.code }

test('legacy drafts adopt a server id; disjoint edits merge field by field', () => {
  const { id: _id, ...old } = first
  const merged = mergeOrderedDraftRows([{ ...old, question: 'local' }], [old], [{ ...first, answer: 'remote' }], opts)
  assert.deepEqual(merged, [{ ...first, question: 'local', answer: 'remote' }])
})

test('an unsaved row and an imported row with identical codes and text survive repeated reloads', () => {
  const local: Row = { code: 'K-0102', question: 'same', answer: 'same' }
  const remote = { ...local, id: 'two' }
  const fresh = [first, remote]
  const merged = mergeOrderedDraftRows([first, local], [first], fresh, opts)
  assert.deepEqual(merged, [first, local, remote])
  assert.deepEqual(mergeOrderedDraftRows(merged, fresh, fresh, opts), merged)
})

test('report edit/edit, edit/delete and delete/edit conflicts, preserve remote insertions', () => {
  let conflicts = 0
  const config = { ...opts, onConflict: () => { conflicts++ } }
  const edited = { ...first, question: 'local' }
  const changed = { ...first, question: 'remote' }
  assert.deepEqual(mergeOrderedDraftRows([edited], [first], [changed], config), [edited])
  assert.deepEqual(mergeOrderedDraftRows([edited], [first], [], config), [{ ...edited, id: undefined }])
  assert.deepEqual(mergeOrderedDraftRows([], [first], [changed], config), [changed])
  assert.equal(conflicts, 3)
})

test('a baseline row missing on both sides is not resurrected', () => {
  const next = { ...first, id: 'new', code: 'K-0102' }
  assert.deepEqual(mergeOrderedDraftRows([], [first], [next], opts), [next])
})
