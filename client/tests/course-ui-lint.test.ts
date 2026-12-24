import assert from 'node:assert/strict'
import { test } from 'node:test'
import { inspectCourseSource, checkOverviewLimits } from '../scripts/lint-course-ui.mjs'

const rules = (source: string) => inspectCourseSource('sample.tsx', source).map(issue => issue.rule)

test('course action menus must escape the scrollable table, ordinary inline controls can stay', () => {
  const menu = '<div style={{position: "absolute"}}><button>Versions</button></div>'
  assert.deepEqual(rules('<td>{open && ' + menu + '}</td>'), ['course-menu-clipping'])
  assert.deepEqual(rules('<td>{createPortal(' + menu + ', document.body)}</td>'), [])
  assert.deepEqual(rules('<td><div><button>Open</button></div></td>'), [])
})

test('course overview limits cannot drift across locales or writes', () => {
  assert.deepEqual(rules('<Field hint={`${overviewEn.length} / 650`} />'), ['course-overview-counter'])
  assert.deepEqual(rules('<Field hint={zhOverview.hint} />'), [])
  assert.deepEqual(rules('<Field hint={`${title.length} / 30`} />'), [])
  const limit = 'const OVERVIEW_LIMIT = 1000'
  assert.ok(checkOverviewLimits(limit, 'const OVERVIEW_LIMIT = 380'))
  assert.ok(checkOverviewLimits('', ''))
  assert.equal(checkOverviewLimits(limit, 'export const OVERVIEW_LIMIT = 1_000'), null)
})

test('finishing the byte transfer must not mark the video as complete', () => {
  assert.deepEqual(rules('upload({ onProcessing: () => mark(id, { pct: 100 }) })'), ['course-upload-progress'])
  assert.deepEqual(rules('mark(id, { phase: "saving", pct: 100 })'), ['course-upload-progress'])
  assert.deepEqual(rules('mark(id, { phase: "processing" })'), [])
  assert.deepEqual(rules('mark(id, { phase: "done", pct: 100 })'), [])
})

test('forward the API failure instead of keeping only the legacy fallback code', () => {
  assert.deepEqual(rules('const r = {success:false,error:done.error,errorMessage:done.message}'), ['course-error-context'])
  assert.deepEqual(rules('const r = {success:false,stage:"complete",failure:done}'), [])
})
