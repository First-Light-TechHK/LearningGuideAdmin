'use strict'
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')

// Only identifiers and title sentinels are required. No uploaded media or lessons from a live tenant.
module.exports = async function courseSave({ context, anonymous, admin, sql, stage, revoke }) {
  stage('course-seed')
  const id = randomUUID(), lesson = randomUUID()
  sql(`
    INSERT INTO "CommerceCourse" (id,code,slug,"learningMode","learningLanguages",revision,"updatedAt")
      VALUES ('${id}', 'QA-1','qa-1','TEXT_ONLY','["en-GB","zh-CN"]',7,now());
    INSERT INTO "Lesson" (id,"courseId",code,"sortOrder","updatedAt")
      VALUES ('${lesson}','${id}','L001',1,now());
    INSERT INTO "LessonLocalization" (id,"lessonId",language,title)
      VALUES ('${randomUUID()}','${lesson}','en-GB','baseline')`)
  const endpoint = admin + '/api/backoffice/courses/' + id + '/lessons/' + lesson + '/study'
  async function open(title) {
    const page = await context.newPage()
    page.setDefaultTimeout(30000)
    await page.goto(admin + '/en-GB/course/' + id)
    await page.getByTestId('course-tab-content').click()
    await page.waitForFunction(value => document.querySelector('[data-testid="lesson-title-en"]')?.value === value, title)
    return page
  }
  function persisted(revision, title, receipts) {
    const row = sql(`SELECT c.revision, t.title,
        (SELECT count(*) FROM "LessonStudyReceipt" r WHERE r."lessonId" = l.id)
      FROM "CommerceCourse" c JOIN "Lesson" l ON l."courseId" = c.id
      JOIN "LessonLocalization" t ON t."lessonId" = l.id
      WHERE c.id = '${id}' AND l.id = '${lesson}' AND t.language='en-GB'`)
    assert.equal(row.trim(), [revision, title, receipts].join('|'))
  }
  async function save(page, base, status) {
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url() === endpoint && r.request().method() === 'PUT'),
      page.getByTestId('save-study').click(),
    ])
    assert.equal(response.status(), status)
    assert.equal(response.request().headers()['if-match'], `"r${base}"`)
    const body = response.request().postDataJSON()
    assert.ok(body.requestId)
    const { data, error } = await response.json()
    if (status === 200) {
      assert.equal(data.requestId, body.requestId)
      assert.equal(data.revision, base + 1)
      assert.equal(data.accepted.titleEn, body.patch.titleEn)
      assert.equal(response.headers().etag, `"r${base+1}"`)
    } else {
      assert.equal(error.code, 'COURSE_STALE')
      assert.equal(error.details.revision, base + 1)
    }
    return { body, data }
  }

  stage('course-open')
  const [first, second] = await Promise.all([open('baseline'), open('baseline')])
  await first.getByTestId('lesson-title-en').fill('tab A')
  await second.getByTestId('lesson-title-en').fill('tab B')
  // Commit a real request, then discard just its response. No success body is mocked.
  stage('course-lost-response')
  let lost
  await first.route(endpoint, async route => {
    const response = await route.fetch({ maxRedirects: 0 })
    lost = { status: response.status(), body: route.request().postDataJSON(), data: (await response.json()).data }
    await route.abort('connectionreset')
  }, { times: 1 })
  await first.getByTestId('save-study').click()
  await first.getByTestId('content-save-status').filter({ hasText: 'Could not confirm this save.' }).waitFor()
  assert.equal(lost.status, 200)
  assert.equal(await first.getByTestId('lesson-title-en').inputValue(), 'tab A')
  persisted(8, 'tab A', 1)
  stage('course-first-retry')
  const a = await save(first, 7, 200)
  assert.deepEqual(a.body, lost.body)
  assert.deepEqual(a.data, lost.data)
  persisted(8, 'tab A', 1)
  stage('course-stale')
  const b = await save(second, 7, 412)
  assert.notEqual(a.body.requestId, b.body.requestId)
  await second.getByTestId('study-conflict-titleEn').waitFor()
  assert.equal(await second.getByTestId('lesson-title-en').inputValue(), 'tab B')
  persisted(8, 'tab A', 1)
  await (await open('tab A')).close()

  stage('course-resolve')
  await second.getByTestId('keep-local-titleEn').click()
  const resolved = await save(second, 8, 200)
  assert.notEqual(resolved.body.requestId, b.body.requestId)
  persisted(9, 'tab B', 2)
  stage('course-replay')
  const replay = data => context.request.put(endpoint, {
    headers: { 'If-Match': '"r7"', Origin: admin }, data,
  })
  const retry = await replay(a.body)
  assert.equal(retry.status(), 200)
  assert.deepEqual((await retry.json()).data, a.data)
  const different = await replay({ ...a.body, patch: { ...a.body.patch, titleEn: 'different' } })
  assert.equal(different.status(), 409)
  assert.equal((await different.json()).error.code, 'REQUEST_ID_REUSED')
  persisted(9, 'tab B', 2)
  await (await open('tab B')).close()
  stage('course-authorization')
  const unauthenticated = await anonymous.request.put(endpoint, {
    headers: { 'If-Match': '"r7"', Origin: admin }, data: a.body,
  })
  assert.equal(unauthenticated.status(), 401)
  revoke()
  assert.equal((await context.request.get(admin + '/api/backoffice/courses/' + id)).status(), 200)
  const denied = await replay(a.body)
  assert.equal(denied.status(), 403)
  assert.equal((await denied.json()).error.code, 'NOT_AUTHORISED')
  const newWrite = await context.request.put(endpoint, {
    headers: { 'If-Match': '"r9"', Origin: admin }, data: { ...a.body, requestId: randomUUID() },
  })
  assert.equal(newWrite.status(), 403)
  persisted(9, 'tab B', 2)
  await first.close()
  await second.close()
  return { initialRevision: 7, droppedResponseRetried: true, conflict: 412, resolvedRevision: 9, lateReplayRevision: a.data.revision,
    changedReplay: different.status(), persistedReceipts: 2,
    anonymous: unauthenticated.status(), revokedReplay: denied.status(), viewOnlyWrite: newWrite.status() }
}
