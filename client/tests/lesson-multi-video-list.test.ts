import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachLessonVideo } from '../src/backoffice/lib/lessonVideoList.ts';

test('new videos append without replacing the legacy first segment', () => {
  assert.deepEqual(attachLessonVideo([{ id: 'legacy', assetId: 'a' }], 'b'), [
    { id: 'legacy', assetId: 'a' }, { assetId: 'b' },
  ]);
});

test('retrying a failed earlier selection inserts before the next successful file', () => {
  assert.deepEqual(attachLessonVideo([{ id: 'legacy', assetId: 'a' }, { id: 'third', assetId: 'c' }], 'b', { beforeId: 'third' }), [
    { id: 'legacy', assetId: 'a' }, { assetId: 'b' }, { id: 'third', assetId: 'c' },
  ]);
});

test('replace is limited to the requested segment', () => {
  assert.deepEqual(attachLessonVideo([{ id: 'one', assetId: 'a' }, { id: 'two', assetId: 'b' }], 'c', { replaceId: 'two' }), [
    { id: 'one', assetId: 'a' }, { id: 'two', assetId: 'c' },
  ]);
});
