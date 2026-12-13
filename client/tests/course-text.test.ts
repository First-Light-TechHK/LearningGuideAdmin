import { evaluationText, taskStatusLabel } from '../src/backoffice/lib/i18n/evaluationText'
import assert from 'node:assert/strict';
import test from 'node:test';

import { courseText, courseUiLocale } from '../src/backoffice/lib/i18n/courseText.ts';

test('course copy retains the legacy locale selection', () => {
  for (const [locale, expected] of [
    ['zh-CN', 'zh-CN'],
    ['zh-Hant', 'zh-CN'],
    ['en-GB', 'en-GB'],
    ['en-US', 'en-GB'],
    ['ZH-CN', 'en-GB'],
    ['', 'en-GB'],
  ] as const) {
    assert.equal(courseUiLocale(locale), expected);
  }
});

test('course copy preserves significant spaces, punctuation, zero and opaque values', () => {
  assert.equal(courseText('en-GB', 'course.preview.trialRangePrefix'), 'Trial: ');
  assert.equal(courseText('zh-CN', 'course.preview.trialRangePrefix'), '试看范围：');
  assert.equal(courseText('zh-CN', 'course.preview.moreUnits', { count: 0 }), ' 等共 0 项');
  assert.equal(courseText('en-GB', 'course.preview.moreUnits', { count: 0 }), ' (+0 more)');
  assert.equal(courseText('en-GB', 'course.list.packageExported', { courseCode: '{count}' }),
    'Exported {count}. Downloading the package.');
});

test('a repeated video duration stays visible at both locations', () => {
  const vars = { videoDuration: '1:07' };
  assert.equal(courseText('en-GB', 'course.content.savedTimeOutOfRange', vars),
    'Saved value exceeds the video length of 1:07; enter a time between 0:00 and 1:07 and click Save.');
  assert.equal(courseText('zh-CN', 'course.content.savedTimeOutOfRange', vars),
    '已保存的值超出视频时长 1:07；请填写 0:00–1:07 之间的时间并点击保存。');
});


test('migrated labels keep opaque tokens, whitespace, counts and unknown provider states', () => {
  assert.equal(courseText('en-GB', 'course.planLabels.savedSync'), 'Plans saved. Stripe sync: ')
  assert.equal(courseText('zh-CN', 'course.planLabels.everyMonths', { months: 12 }), '每12个月')
  assert.equal(courseText('en-GB', 'course.planLabels.duplicateKeys', { keys: 'A_{keys}' }),
    'Duplicate lookup keys — pick a different billing period per plan: A_{keys}')
  assert.equal(taskStatusLabel('en-GB', 'running'), 'running')
  assert.equal(taskStatusLabel('zh-CN', 'running'), '运行中')
  assert.equal(taskStatusLabel('zh-CN', 'new-provider-state'), 'new-provider-state')
})

test('evaluation errors translate named sheets without translating provider IDs', () => {
  assert.equal(evaluationText('INVALID_QUESTIONS_SHEET', false), 'Questions工作表缺失或有合并单元格')
  assert.equal(evaluationText('INVALID_QUESTIONS_SHEET', true), 'Questions sheet is missing or contains merged cells')
  assert.equal(evaluationText('NEW_CODE', true), 'NEW_CODE')
  assert.equal(evaluationText('completed', true), 'Finished')
})
