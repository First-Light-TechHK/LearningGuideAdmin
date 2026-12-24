import assert from 'node:assert/strict'
import { afterEach, describe, test } from 'node:test'

import {
  cachedCustomLessonNumberingEnabled,
  customLessonNumberingEnabledFromEnvironment,
  rememberEnvironment,
} from '../src/backoffice/lib/capabilities'
import {
  courseCodeMatchesCategory,
  courseCodePrefixForCategory,
  lessonNumberOf,
  parseLessonNumberInput,
  sortLessonsByNumber,
} from '../src/backoffice/lib/courseNumbering'
import { lessonCreateBody, lessonNumberBody } from '../src/backoffice/lib/courseRequests'

afterEach(() => {
  rememberEnvironment(null)
})

describe('customLessonNumberingEnabled environment capability', () => {
  test('defaults to false and only accepts boolean true', () => {
    assert.equal(cachedCustomLessonNumberingEnabled(), false)
    assert.equal(customLessonNumberingEnabledFromEnvironment(null), false)
    assert.equal(customLessonNumberingEnabledFromEnvironment({}), false)
    assert.equal(customLessonNumberingEnabledFromEnvironment({ customLessonNumberingEnabled: 'true' }), false)
    assert.equal(customLessonNumberingEnabledFromEnvironment({ customLessonNumberingEnabled: 1 }), false)
    assert.equal(customLessonNumberingEnabledFromEnvironment({ customLessonNumberingEnabled: true }), true)
  })

  test('remembers the capability with the environment payload', () => {
    rememberEnvironment({ capabilities: ['course'], customLessonNumberingEnabled: true })
    assert.equal(cachedCustomLessonNumberingEnabled(), true)
    rememberEnvironment({ capabilities: ['course'], customLessonNumberingEnabled: false })
    assert.equal(cachedCustomLessonNumberingEnabled(), false)
    rememberEnvironment(null)
    assert.equal(cachedCustomLessonNumberingEnabled(), false)
  })
})

describe('course numbering client helpers', () => {
  test('maps the three numbered categories (English or localized Chinese names) to their prefix', () => {
    assert.equal(courseCodePrefixForCategory('Science'), 'S')
    assert.equal(courseCodePrefixForCategory('  science '), 'S')
    assert.equal(courseCodePrefixForCategory('科学'), 'S')
    assert.equal(courseCodePrefixForCategory('Chinese Humanities'), 'E')
    assert.equal(courseCodePrefixForCategory('中国人文'), 'E')
    assert.equal(courseCodePrefixForCategory('European Humanities'), 'W')
    assert.equal(courseCodePrefixForCategory('欧洲人文'), 'W')
    assert.equal(courseCodePrefixForCategory('Society'), null)
    assert.equal(courseCodePrefixForCategory('社会'), null)
    assert.equal(courseCodePrefixForCategory(null), null)
    assert.equal(courseCodePrefixForCategory(undefined), null)
  })

  test('checks prefixed categories against ^PREFIX\\d{3}$ and leaves unnumbered categories unrestricted', () => {
    assert.equal(courseCodeMatchesCategory('S001', 'Science'), true)
    assert.equal(courseCodeMatchesCategory(' s001 ', '科学'), true)
    assert.equal(courseCodeMatchesCategory('S01', 'Science'), false)
    assert.equal(courseCodeMatchesCategory('C001', 'Science'), false)
    assert.equal(courseCodeMatchesCategory('W1000', 'European Humanities'), false)
    assert.equal(courseCodeMatchesCategory('W999', 'European Humanities'), true)
    assert.equal(courseCodeMatchesCategory('CUSTOM-1', 'Society'), true)
    assert.equal(courseCodeMatchesCategory('CUSTOM-1', null), true)
  })

  test('derives the effective lesson number and sorts by it without mutating the input', () => {
    assert.equal(lessonNumberOf({ lessonNumber: 5, code: 'S001-L02', sortOrder: 2 }), 5)
    assert.equal(lessonNumberOf({ code: 'S001-L03', sortOrder: 1 }), 3)
    assert.equal(lessonNumberOf({ code: 'L003', sortOrder: 9 }), 3)
    assert.equal(lessonNumberOf({ code: 'INTRO', sortOrder: 7 }), 7)
    const lessons = [
      { id: 'c', sortOrder: 1, code: 'S001-L03', lessonNumber: 3 },
      { id: 'a', sortOrder: 3, code: 'S001-L01', lessonNumber: 1 },
      { id: 'b', sortOrder: 2, code: 'S001-L02', lessonNumber: 2 },
    ]
    assert.deepEqual(sortLessonsByNumber(lessons).map((lesson) => lesson.id), ['a', 'b', 'c'])
    assert.deepEqual(lessons.map((lesson) => lesson.id), ['c', 'a', 'b'])
  })

  test('parses manual Lesson Number input strictly as integers 1..9999', () => {
    assert.equal(parseLessonNumberInput('03'), 3)
    assert.equal(parseLessonNumberInput(' 9999 '), 9999)
    for (const bad of ['', '0', '10000', '1.5', '-1', 'abc', '1e2']) {
      assert.equal(parseLessonNumberInput(bad), null, bad)
    }
  })

  test('builds lesson create and renumber request bodies', () => {
    assert.deepEqual(lessonCreateBody('en-GB', 'Intro'), { titles: { 'en-GB': 'Intro' } })
    assert.deepEqual(lessonCreateBody('en-GB', 'Intro', 3), { titles: { 'en-GB': 'Intro' }, lessonNumber: 3 })
    assert.deepEqual(lessonNumberBody(3), { lessonNumber: 3 })
  })
})
