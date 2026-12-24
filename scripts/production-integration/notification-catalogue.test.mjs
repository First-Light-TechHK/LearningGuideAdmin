import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const fields = ['name', 'triggerText', 'recipientText', 'sendsText'];

function checkCatalogue(templates, names, en, zh) {
  const ids = templates.map(({ id }) => id).sort();
  assert.ok(ids.length && new Set(ids).size === ids.length, 'empty or duplicate template IDs');
  for (const [source, entries] of Object.entries({ TEMPLATE_NAMES: names, 'en-GB': en, 'zh-CN': zh })) {
    assert.deepEqual(Object.keys(entries ?? {}).sort(), ids, source + ' template IDs');
  }
  for (const template of templates) {
    const { id } = template;
    for (const key of fields) {
      const path = id + '.' + key;
      const english = en[id]?.[key];
      const chinese = zh[id]?.[key];
      assert.ok(typeof english === 'string' && english.trim(), 'empty en-GB ' + path);
      assert.equal(english, key === 'name' ? names[id] : template[key], 'stale en-GB ' + path);
      assert.ok(typeof chinese === 'string' && /\p{Script=Han}/u.test(chinese) &&
        chinese.trim() !== english.trim(), 'untranslated zh-CN ' + path);
    }
  }
}

test('Admin notifications match the paired Portal catalogue', async () => {
  // run.py sets cwd to the archived Portal SHA. No runtime imports from its app.
  const { NOTIFICATION_TEMPLATES, TEMPLATE_NAMES } = await import(
    pathToFileURL(resolve('services/notifications/templates.ts'))
  );
  const read = locale => JSON.parse(readFileSync(
    new URL('../../client/src/backoffice/messages/' + locale + '.json', import.meta.url), 'utf8',
  )).notification.catalogue;
  checkCatalogue(NOTIFICATION_TEMPLATES, TEMPLATE_NAMES, read('en-GB'), read('zh-CN'));
});

const en = { name: 'Notice', triggerText: 'Created', recipientText: 'Owner', sendsText: 'Once' };
const zh = { name: '通知', triggerText: '创建时', recipientText: '负责人', sendsText: '一次' };
const template = { id: 'A', ...en };
const names = { A: en.name };

test('a new translated template needs no change to the checker', () => {
  checkCatalogue([template, { ...template, id: 'B' }], { ...names, B: en.name },
    { A: en, B: en }, { A: zh, B: zh });
});

test('a new template missing either translation fails', () => {
  for (const [english, chinese] of [[{}, { A: zh }], [{ A: en }, {}]]) {
    assert.throws(() => checkCatalogue([template], names, english, chinese), /template IDs/);
  }
});

test('changes to the Portal name or delivery rules require an English update', () => {
  assert.throws(() => checkCatalogue([template], { A: 'Updated' }, { A: en }, { A: zh }), /stale en-GB A.name/);
  for (const key of fields.slice(1)) {
    assert.throws(() => checkCatalogue([{ ...template, [key]: 'Updated' }], names,
      { A: en }, { A: zh }), /stale en-GB/);
  }
});

test('each English field must contain text even when the seed is also blank', () => {
  for (const key of fields) {
    const blank = { ...en, [key]: ' ' };
    assert.throws(() => checkCatalogue([{ id: 'A', ...blank }], { A: blank.name },
      { A: blank }, { A: zh }), /empty en-GB/);
  }
});

test('empty Chinese fields and English placeholders fail independently', () => {
  for (const key of fields) {
    for (const value of ['', en[key], 'Translation pending']) {
      assert.throws(() => checkCatalogue([template], names, { A: en },
        { A: { ...zh, [key]: value } }), /untranslated zh-CN/);
    }
  }
});

test('duplicate template IDs cannot silently collapse into one translation', () => {
  assert.throws(() => checkCatalogue([template, template], names, { A: en }, { A: zh }), /duplicate/);
});
