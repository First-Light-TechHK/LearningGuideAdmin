import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';

let server, browser, base;
before(async () => {
  server = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), logLevel: 'error',
    server: { port: 0, host: '127.0.0.1' } });
  await server.listen();
  base = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ ...(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {}),
    args: ['--mute-audio', '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
});
after(async () => { await browser?.close(); await server?.close(); });
test('edit, reorder, disable, reopen and validate application questions in Chromium', async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  let lesson;
  let downloads = 0, failNextSave = false;
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/understanding/template')) {
      assert.equal(url.searchParams.get('lessonId'), 'lesson');
      assert.equal(url.searchParams.get('language'), 'en-GB');
      if (!downloads++) return route.fulfill({ status: 500, body: '{}' });
      return route.fulfill({ headers: { 'content-disposition': 'attachment; filename=lesson.xlsx' }, body: 'saved' });
    }
    if (new URL(route.request().url()).pathname === '/api/fixture') {
      if (!lesson) throw Error('Missing fixture');
      return route.fulfill({ json: lesson });
    }
    const body = route.request().postDataJSON();
    assert.equal(body.gradingPolicy, 'per-question-v1');
    assert.ok(!('assessmentCriteria' in body));
    if (lesson) assert.deepEqual(body.expectedApplication, lesson.applicationTest);
    if (failNextSave) {
      failNextSave = false;
      return route.fulfill({ status: 400, json: { success: false, error: { code: 'INVALID', message: 'Invalid' } } });
    }
    if (body.enabled && (!body.questions?.length || body.questions.some(q => !q.question.trim() || !q.referenceAnswer.trim())))
      return route.fulfill({ status: 400, json: { success: false, error: { code: 'REQUIRED', message: 'Question and answer required' } } });
    lesson ??= { id: 'lesson', code: 'L001', sortOrder: 1, localizations: [{ language: 'en-GB', title: 'Test lesson' }], questions: [] };
    const questions = body.questions.map(({ assessmentCriteria, ...row }) => ({
      ...row, gradingPolicy: 'per-question-v1', ...(assessmentCriteria && { assessmentCriteria }),
    }));
    lesson = { ...lesson, applicationTest: { enabled: body.enabled, questions,
      scenario: body.questions[0].question, referenceAnswer: body.questions[0].referenceAnswer, assessmentCriteria: null } };
    return route.fulfill({ json: { success: true, data: { enabled: body.enabled } } });
  });
  await page.goto(base + '/e2e/fixtures/application-multi/');
  const add = page.getByRole('button', { name: '+ Add' });
  const save = page.getByRole('button', { name: 'Save application test' });
  async function saveAndCheck(status) {
    const response = page.waitForResponse(r => r.url().endsWith('/application-test') && r.request().method() === 'PUT');
    const readback = status === 200 ? page.waitForResponse(r => r.url().endsWith('/api/fixture')) : null;
    await save.click();
    assert.equal((await response).status(), status);
    if (readback) assert.equal((await readback).status(), 200);
  }
  const q = page.getByTestId('application-scenario');
  const answer = page.getByTestId('application-answer');
  const criteria = page.getByTestId('application-question-criteria');
  const remove = page.getByRole('button', { name: 'Delete question' });
  const download = page.getByRole('button', { name: 'Export Excel' });
  assert.equal(await q.inputValue(), 'First question');
  assert.equal(await remove.count(), 0);
  assert.equal(await page.getByText('Use the default criteria for this test').count(), 0);
  const title = await page.getByRole('heading', { name: /Application Test/i }).boundingBox();
  const link = await download.boundingBox();
  const toggle = await page.getByTestId('application-enabled').boundingBox();
  assert.ok(link.x > title.x + title.width && link.x + link.width < toggle.x);
  assert.ok(Math.abs(link.y + link.height / 2 - title.y - title.height / 2) < 4);
  assert.equal(await criteria.count(), 1);
  await criteria.fill('Check the first answer');
  await page.getByText('Only saved content will be exported.').waitFor();
  await download.click();
  await page.getByText(/Could not export/).waitFor();
  const file = page.waitForEvent('download');
  await download.click();
  assert.equal((await file).suggestedFilename(), 'lesson.xlsx');
  assert.equal(downloads, 2);
  assert.equal(lesson, undefined);
  await add.last().click();
  assert.equal(await criteria.inputValue(), '');
  await q.fill('Second question');
  await answer.fill('Second answer');
  await criteria.fill('-');
  await save.click();
  assert.equal(await criteria.getAttribute('aria-invalid'), 'true');
  assert.equal(lesson, undefined);
  await criteria.fill('Count three\nDivide by ten');
  await page.getByRole('button', { name: 'Move up' }).click();
  assert.equal(await q.inputValue(), 'Second question');
  await page.getByTestId('application-enabled').uncheck();
  await saveAndCheck(200);
  assert.equal(lesson.applicationTest.enabled, false);
  assert.deepEqual(lesson.applicationTest.questions.map(row => row.question), ['Second question', 'First question']);
  const secondId = lesson.applicationTest.questions[0].id;
  await page.getByTestId('application-enabled').check();
  assert.equal(await q.inputValue(), 'Second question');
  assert.equal(await criteria.inputValue(), 'Count three\nDivide by ten');
  assert.equal(lesson.applicationTest.questions[0].assessmentCriteria, 'Count three\nDivide by ten');
  assert.equal(lesson.applicationTest.questions[1].assessmentCriteria, 'Check the first answer');
  await page.getByRole('button', {name:/Question 2/}).click();
  assert.equal(await criteria.inputValue(), 'Check the first answer');
  await criteria.fill('   ');
  await page.getByRole('button', {name:/Question 1/}).click();
  await q.fill('Edited second');
  await saveAndCheck(200);
  assert.equal(lesson.applicationTest.questions[0].question, 'Edited second');
  assert.equal(lesson.applicationTest.questions[1].assessmentCriteria, undefined);
  await page.getByRole('button', {name:/Question 2/}).click();
  assert.equal(await criteria.inputValue(), '');
  await page.getByText(/Leave blank for AI/).waitFor();
  await page.getByRole('button', {name:/Question 1/}).click();
  const lastSaved = structuredClone(lesson.applicationTest);
  await remove.last().click();
  await page.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(await remove.count(), 2);
  await remove.last().click();
  await page.getByRole('button', { name: 'Confirm deletion' }).click();
  assert.equal(await remove.count(), 0);
  assert.equal(await q.inputValue(), 'Edited second');
  await add.last().click();
  await save.click();
  assert.equal(await q.getAttribute('aria-invalid'), 'true');
  assert.deepEqual(lesson.applicationTest, lastSaved);
  await q.fill('Replacement question');
  await answer.fill('Replacement answer');
  failNextSave = true;
  await saveAndCheck(400);
  assert.equal(await q.inputValue(), 'Replacement question');
  assert.deepEqual(lesson.applicationTest, lastSaved);
  await saveAndCheck(200);
  assert.equal(lesson.applicationTest.questions[0].id, secondId);
  assert.deepEqual(lesson.applicationTest.questions.map(row => row.question), ['Edited second', 'Replacement question']);
  assert.equal(lesson.applicationTest.questions[1].referenceAnswer, 'Replacement answer');
  assert.notEqual(lesson.applicationTest.questions[1].id, 'first');
  await context.close();
});
