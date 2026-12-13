import { hasLanguageSpecificDirty } from '../src/backoffice/pages/course-editor/useOtherDirtyLanguages'
import { nextStudyCommand, studyOutcome } from '../src/backoffice/pages/course-editor/drafts/studyOutcome'
import { test } from 'node:test'
import type { CourseDetail } from '../src/backoffice/contracts/course'
import { acceptCourseDetail } from '../src/backoffice/pages/course-editor/drafts/studyReadback'
import assert from 'node:assert/strict'
import { emptyLessonDraft } from '../src/backoffice/pages/course-editor/drafts/lessonDraft'
import {
  acknowledgeStudy,
  refreshStudy,
  resolveStudy,
  settleStudy,
  startStudySave,
} from '../src/backoffice/pages/course-editor/drafts/studySave'

const target = {
  courseId: 'course',
  lessonId: 'lesson',
  revision: 7,
  language: 'en-GB',
  hasVideo: true,
  hasText: true,
}
const base = { ...emptyLessonDraft(), titleEn: 'original', textHtml: 'original' }
const draft = { ...base, titleEn: 'mine', textHtml: 'editing' }

test('send freezes only edited fields and the condition, without touching untouched media or legacy rows', () => {
  const local = structuredClone(draft)
  const sent = startStudySave(target, { base, draft: local }, 'A')
  local.titleEn = 'later'
  assert.deepEqual(sent.body, {
    requestId: 'A',
    language: 'en-GB',
    patch: { titleEn: 'mine', textHtml: 'editing' },
  })
  assert.equal(sent.revision, 7)
  assert.equal(sent.sent.titleEn, 'mine')
  assert.deepEqual(startStudySave(target, { base, draft: base }, 'B').body.patch, {})
})

test('repeated refresh, stale adjudication, explicit choices and unrelated remote changes', () => {
  const remote = { ...base, titleEn: 'theirs', descZh: 'changed' }
  let state = refreshStudy({ draft, base }, remote)
  state = refreshStudy({ ...state, base: remote }, remote)
  assert.deepEqual(state.conflicts, ['titleEn'])
  assert.equal(state.draft.descZh, 'changed')
  assert.equal(state.draft.textHtml, 'editing')
  assert.equal(resolveStudy({ ...state, base: remote }, 9, 8, 'titleEn', 'remote'), null)
  assert.equal(resolveStudy({ ...state, base: remote }, 9, 9, 'titleZh', 'remote'), null)
  for (const choice of ['local', 'remote'] as const) {
    const result = resolveStudy({ ...state, base: remote }, 9, 9, 'titleEn', choice)!
    assert.deepEqual(result.conflicts, [])
    assert.equal(result.draft.titleEn, choice === 'local' ? 'mine' : 'theirs')
  }
  assert.deepEqual(refreshStudy({ draft, base }, { ...base, descZh: 'changed' }).conflicts, [])
})

test('late success after r9, wrong ID, and late 412 after same-revision resolution never touch the new draft', () => {
  const sent = startStudySave(target, { base, draft }, 'A')
  const saved = { requestId: 'A', revision: 8, accepted: sent.body.patch }
  assert.equal(settleStudy(sent, 7, saved), 'apply')
  assert.equal(settleStudy(sent, 9, saved), 'ignore')
  assert.equal(settleStudy(sent, 7, { ...saved, requestId: 'B' }), 'invalid')
  assert.equal(settleStudy(sent, 7, { stale: 8 }), 'refresh')
  assert.equal(settleStudy(sent, 8, { stale: 8 }), 'ignore')
  assert.equal(settleStudy(sent, 9, { stale: 8 }), 'ignore')
  const accepted = { titleEn: 'mine', textHtml: 'stamped' }
  const next = acknowledgeStudy({ base, draft: { ...draft, textHtml: 'later' } }, draft, accepted, false)
  assert.equal(next.base.textHtml, 'stamped')
  assert.equal(next.draft.textHtml, 'later')
  const zh = acknowledgeStudy({ base, draft: { ...draft, textHtml: '未保存' } }, draft, accepted, true)
  assert.equal(zh.base.titleEn, 'mine')
  assert.equal(zh.draft.textHtml, '未保存')
  assert.equal(zh.base.textHtml, 'original')
})

test('pending row IDs survive insertion, deletion and reordering, without leaking into replacements', () => {
  const reading = (id: string) => ({ clientId: id, type: 'BOOK', title: id, author: '', whyRecommended: '' })
  const point = (id: string) => ({ clientId: id, title: id, timeText: '0:13' })
  const sent = { ...base, readingRows: ['A', 'B', 'C'].map(reading), videoLps: ['A', 'B', 'C'].map(point) }
  const edited = {
    ...base,
    readingRows: [reading('C'), reading('D'), { ...reading('A'), title: 'updated' }],
    videoLps: [point('C'), point('D'), { ...point('A'), title: 'updated' }],
  }
  const result = acknowledgeStudy(
    { base, draft: edited },
    sent,
    {
      readingRows: sent.readingRows.map(({ clientId, ...row }) => ({ ...row, id: 'r-' + clientId })),
      videoLps: sent.videoLps.map(({ clientId, ...row }) => ({
        ...row,
        id: 'p-' + clientId,
        code: 'V-' + clientId,
      })),
    },
    false,
  )
  assert.deepEqual(
    result.draft.readingRows.map((row) => row.id),
    ['r-C', undefined, 'r-A'],
  )
  assert.deepEqual(
    result.draft.videoLps.map((row) => row.id),
    ['p-C', undefined, 'p-A'],
  )
  assert.deepEqual(
    result.draft.videoLps.map((row) => row.code),
    ['V-C', undefined, 'V-A'],
  )
  assert.equal(result.draft.readingRows[2].title, 'updated')
  assert.equal(result.draft.videoLps[2].title, 'updated')
  assert.equal(result.base.readingRows[1].id, 'r-B')
})

test('three subsequent revisions do not authorize an old conflict decision', () => {
  let state = { base, draft, conflicts: [] as (keyof typeof draft)[] }
  for (const revision of [8, 9, 10, 11]) {
    const remote = { ...base, titleEn: 'remote ' + revision }
    state = { ...refreshStudy(state, remote), base: remote }
    assert.deepEqual(state.conflicts, ['titleEn'])
  }
  assert.equal(resolveStudy(state, 11, 8, 'titleEn', 'remote'), null)
  assert.equal(state.draft.titleEn, 'mine')
  assert.equal(resolveStudy(state, 11, 11, 'titleEn', 'remote')!.draft.titleEn, 'remote 11')
})

test('a pending deletion remains a choice when a remote editor changes that reading', () => {
  const row = { id: 'a', type: 'BOOK', title: 'old', author: '', whyRecommended: '' }
  const initial = { ...base, readingRows: [row] }
  const remote = { ...base, readingRows: [{ ...row, title: 'new' }] }
  const first = refreshStudy({ base: initial, draft: base }, remote)
  const state = { ...refreshStudy({ ...first, base: remote }, remote), base: remote }
  assert.deepEqual(state.conflicts, ['readingRows'])
  assert.deepEqual(resolveStudy(state, 8, 8, 'readingRows', 'local')!.draft.readingRows, [])
  assert.deepEqual(resolveStudy(state, 8, 8, 'readingRows', 'remote')!.draft.readingRows, remote.readingRows)
})

for (const deletion of ['local', 'remote'] as const) {
  for (const choice of ['local', 'remote'] as const) {
    test(`${deletion} deletion vs edit: ${choice} choice preserves concurrent remote rows and independent unsaved fields`, () => {
      const row = (id: string, title: string) => ({ id, type: 'BOOK', title, author: '', whyRecommended: '' })
      const original = row('one', 'original')
      const other = row('two', 'original')
      const edited = row('one', 'edited')
      const updated = row('two', 'changed by another editor')
      const added = row('three', 'added by another editor')
      const localRows = deletion === 'local' ? [other] : [edited, other]
      const remoteRows = deletion === 'remote' ? [updated, added] : [edited, updated, added]
      const initial = { ...base, readingRows: [original, other] }
      const local = { ...draft, readingRows: localRows }
      const remote = { ...base, readingRows: remoteRows }
      const first = refreshStudy({ base: initial, draft: local }, remote)
      const latest = refreshStudy({ ...first, base: remote }, remote)
      assert.deepEqual(latest.conflicts, ['readingRows'])
      const result = resolveStudy({ ...latest, base: remote }, 8, 8, 'readingRows', choice)!
      assert.deepEqual(result.conflicts, [])
      assert.equal(result.draft.titleEn, 'mine')
      assert.equal(result.draft.textHtml, 'editing')
      const retained = deletion === choice ? [] : [deletion === 'remote' ? { ...edited, id: undefined } : edited]
      assert.deepEqual(result.draft.readingRows, [...retained, updated, added])
      const save = startStudySave(
        { ...target, revision: 8, readingVersion: 'r8-list' },
        { base: remote, draft: result.draft },
        'B',
      )
      if (choice === 'remote') {
        assert.equal(save.body.patch.readings, undefined)
      } else {
        assert.equal(save.body.expectedVersion, 'r8-list')
        assert.deepEqual(
          save.body.patch.readings?.map((row) => row.id),
          [...retained.map((row) => row.id), 'two', 'three'],
        )
      }
    })
  }
}

test('only the live rejected command may request a lower revision check', () => {
  const sent = startStudySave(target, {base, draft}, 'A')
  assert.equal(settleStudy(sent, 7, {stale: 6}), 'recheck')
  for (const stale of [-1, 4.5, NaN, Infinity]) assert.equal(settleStudy(sent, 7, {stale}), 'ignore')
  assert.equal(settleStudy(sent, 8, {stale: 6}), 'ignore')
  assert.equal(settleStudy(sent, 8, {revision: 8, requestId: 'A', accepted: sent.body.patch}), 'confirm')
})

test('a lower detail needs an exact released claim for this course and cannot cross a confirmed floor', () => {
  const current = {id: 'course', revision: 8} as CourseDetail
  const lower = {...current, revision: 7}
  const check = {requestId: 'A', courseId: 'course', attempted: 8, reported: 7}
  const view = {course: current, studyHead: null}
  assert.equal(acceptCourseDetail(view, lower), view)
  assert.equal(acceptCourseDetail(view, lower, {...check, courseId: 'other'}), view)
  assert.equal(acceptCourseDetail(view, lower, {...check, attempted: 9}), view)
  assert.equal(acceptCourseDetail(view, lower, {...check, reported: 6}), view)
  assert.equal(acceptCourseDetail(view, lower, check).course, lower)
  const withReceipt = {course: current, studyHead: {courseId: 'course', revision: 8, lessons: new Map()}}
  assert.equal(acceptCourseDetail(withReceipt, lower, check), withReceipt)
  const unrelated = {...withReceipt, studyHead: {...withReceipt.studyHead, courseId: 'other'}}
  assert.equal(acceptCourseDetail(unrelated, lower, check).course, lower)
})


test('command reuse is isolated by lesson, language, patch, version and pending row identity', () => {
  const prior = startStudySave(target, { base, draft }, 'prior')
  const current = startStudySave(target, { base, draft }, 'current')
  assert.equal(nextStudyCommand(current, prior), prior)
  for (const changed of [
    { ...current, revision: 8 },
    { ...current, courseId: 'other' },
    { ...current, lessonId: 'other' },
    { ...current, body: { ...current.body, language: 'zh-CN' } },
    { ...current, body: { ...current.body, expectedVersion: 'readings-v2' } },
    startStudySave(target, { base, draft: { ...draft, titleEn: 'new' } }, 'changed'),
  ]) assert.equal(nextStudyCommand(changed, prior), changed)
  const empty = startStudySave(target, { base, draft: base }, 'none')
  assert.equal(nextStudyCommand(empty), null)
  assert.equal(nextStudyCommand(empty, undefined, prior), prior)
})

test('response policy routes late conflicts and ambiguous commits independently from React', () => {
  const command = startStudySave(target, { base, draft }, 'A')
  const failure = { success: false, error: 'INTERNAL_ERROR', data: null } as const
  for (const status of [undefined, 0, 500, 503]) {
    assert.deepEqual(studyOutcome(command, 7, { ...failure, status }), { kind: 'unconfirmed', awaitRows: false })
  }
  for (const status of [400, 403, 409]) {
    assert.equal(studyOutcome(command, 7, { ...failure, status }).kind, 'rejected')
  }
  const stale = { ...failure, status: 412, code: 'COURSE_STALE', details: { revision: 8 } }
  assert.deepEqual(studyOutcome(command, 7, stale), { kind: 'refresh', latest: 8 })
  assert.deepEqual(studyOutcome(command, 9, stale), { kind: 'ignore' })
  assert.deepEqual(studyOutcome(command, 7, { ...stale, details: { revision: 6 } }), { kind: 'recheck', latest: 6 })
})

test('language badges ignore shared titles and readings but include every local field', () => {
  const shared = { ...base, titleEn: 'renamed', descZh: '修改', readingRows: [
    { type: 'Book', title: 'Book', author: 'Writer', whyRecommended: 'Read' },
  ] }
  assert.equal(hasLanguageSpecificDirty(shared, base), false)
  for (const change of [
    { videoLps: [{ title: 'Intro', timeText: '0:03' }] },
    { triggerRows: [{ exhibitId: 'art', timeText: '0:20' }] },
    { textHtml: '<p>New</p>' },
  ]) {
    const edited = { ...base, ...change }
    assert.equal(hasLanguageSpecificDirty(edited, base), true)
    assert.equal(hasLanguageSpecificDirty(edited, structuredClone(edited)), false)
  }
})
