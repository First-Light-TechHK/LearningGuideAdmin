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
  await page.route('**/api/**', async route => {
    if (new URL(route.request().url()).pathname === '/api/fixture') {
      if (!lesson) throw Error('Missing fixture');
      return route.fulfill({ json: lesson });
    }
    const body = route.request().postDataJSON();
    if (body.enabled && (!body.questions?.length || body.questions.some(q => !q.question.trim() || !q.referenceAnswer.trim())))
      return route.fulfill({ status: 400, json: { success: false, error: { code: 'REQUIRED', message: 'Question and answer required' } } });
    lesson ??= { id: 'lesson', code: 'L001', sortOrder: 1, localizations: [{ language: 'en-GB', title: 'Test lesson' }], questions: [] };
    lesson = { ...lesson, applicationTest: { enabled: body.enabled, questions: body.questions,
      scenario: body.scenario, referenceAnswer: body.referenceAnswer, assessmentCriteria: body.assessmentCriteria } };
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
  await add.last().click();
  const questions = page.getByTestId('application-scenario');
  const answers = page.getByTestId('application-answer');
  await questions.nth(1).fill('Second question');
  await answers.nth(1).fill('Second answer');
  await page.getByRole('checkbox', { name: 'Use the default criteria for this test' }).last().uncheck();
  const override = page.getByTestId('application-question-criteria');
  await override.fill(' ');
  await save.click();
  assert.equal(await override.getAttribute('aria-invalid'), 'true');
  assert.equal(lesson, undefined);
  await override.fill('Count three\nDivide by ten');
  await page.getByRole('button', { name: 'Move up' }).last().click();
  assert.equal(await questions.first().inputValue(), 'Second question');
  await page.getByTestId('application-enabled').uncheck();
  await saveAndCheck(200);
  assert.equal(lesson.applicationTest.enabled, false);
  assert.deepEqual(lesson.applicationTest.questions.map(q => q.question), ['Second question', 'First question']);
  const secondId = lesson.applicationTest.questions[0].id;
  await page.getByTestId('application-enabled').check();
  assert.equal(await questions.first().inputValue(), 'Second question');
  assert.equal(await override.inputValue(), 'Count three\nDivide by ten');
  assert.equal(lesson.applicationTest.questions[0].assessmentCriteria, 'Count three\nDivide by ten');
  assert.equal(lesson.applicationTest.questions[1].assessmentCriteria, null);
  await questions.first().fill('Edited second');
  await saveAndCheck(200);
  assert.equal(lesson.applicationTest.questions[0].question, 'Edited second');
  const lastSaved = structuredClone(lesson.applicationTest);
  await page.getByRole('button', { name: 'Delete question' }).last().click();
  assert.equal(await questions.count(), 1);
  await add.last().click();
  await saveAndCheck(400);
  assert.deepEqual(lesson.applicationTest, lastSaved);
  assert.equal(await questions.first().inputValue(), 'Edited second');
  assert.equal(await questions.last().inputValue(), '');
  await questions.last().fill('Replacement question');
  await answers.last().fill('Replacement answer');
  await saveAndCheck(200);
  assert.equal(lesson.applicationTest.questions[0].id, secondId);
  assert.deepEqual(lesson.applicationTest.questions.map(q => q.question), ['Edited second', 'Replacement question']);
  assert.equal(lesson.applicationTest.questions[1].referenceAnswer, 'Replacement answer');
  assert.notEqual(lesson.applicationTest.questions[1].id, 'first');
  await context.close();
});
