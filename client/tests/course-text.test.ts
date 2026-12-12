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
