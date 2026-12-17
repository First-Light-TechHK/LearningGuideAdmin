import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { courseErrorText } from '../src/backoffice/lib/courseErrors'
import { requestPublication } from '../src/backoffice/lib/coursePublication'

const original = globalThis.fetch
afterEach(() => { globalThis.fetch = original })

function simulate(conflict: boolean) {
  const requests: unknown[] = []
  globalThis.fetch = async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)))
    const warn = conflict && requests.length === 1
    return new Response(JSON.stringify(warn ? {
      success: false, error: {
        code: 'COURSE_TITLE_CONFLICT',
        details: { courseCode: 'C003', confirmation: 'snapshot-token', conflicts: [
          { code: 'SCI001', versionLabel: '1.2', language: 'en-GB', title: 'Modeling life' },
        ] },
      },
    } : { success: true, data: {} }), { status: warn ? 409 : 200 })
  }
  return requests
}

test('ordinary publication is single-step and cancellation never repeats the request', async () => {
  const body = { notifyLearners: true }
  const ordinary = simulate(false)
  const published = await requestPublication('/publish', body, 'en-GB', () => assert.fail('no conflict'))
  assert.equal(published?.success, true)
  assert.deepEqual(ordinary, [body])
  const canceled = simulate(true)
  assert.equal(await requestPublication('/publish', body, 'en-GB', () => false), null)
  assert.deepEqual(canceled, [body])
})

test('listing and renaming show the conflicting course, language and version, then preserve the original operation', async () => {
  for (const body of [{ notifyLearners: true }, { status: 'ONLINE', reason: 'QA' }]) {
    const requests = simulate(true)
    const result = await requestPublication('/course', body, 'zh-CN', (message) => {
      for (const field of ['C003', 'SCI001', '1.2', '英文', 'Modeling life']) assert.ok(message.includes(field))
      return true
    })
    assert.equal(result?.success, true)
    assert.deepEqual(requests, [body, { ...body, confirmDuplicateTitle: 'snapshot-token' }])
  }
})

test('a reserved online URL is actionable in both languages and cannot be confirmed away', async () => {
  globalThis.fetch = async () => new Response(JSON.stringify({
    success: false, error: {
      code: 'COURSE_SLUG_CONFLICT',
      details: { courseCode: 'C003', conflictingCode: 'SCI001', versionLabel: '1.2', slug: 'modeling-life' },
    },
  }), { status: 409 })
  for (const locale of ['zh-CN', 'en-GB']) {
    const result = await requestPublication('/publish', { notifyLearners: true }, locale, () => assert.fail('URL conflicts cannot be confirmed'))
    assert.ok(result && !result.success)
    const text = courseErrorText(locale, result)
    for (const field of ['C003', 'SCI001', '1.2', 'modeling-life']) assert.ok(text.includes(field), text)
    assert.match(text, locale === 'zh-CN' ? /网址/ : /URL/)
  }
})
