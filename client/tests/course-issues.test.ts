import './support/dom'
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import {
  formatCourseIssue,
  hasIssue,
  issueFieldLabel,
  issueLine,
  issueReasonText,
  issuesAt,
  issueText,
} from '../src/backoffice/lib/courseIssues'
import type { CourseIssue, Lesson } from '../src/backoffice/contracts/course'
import { parseTextLearningPoints } from '../src/backoffice/pages/course-editor/textLearningPoints'
import { exactLoc, lessonDraftOf, SHARED_LESSON_DRAFT_KEYS } from '../src/backoffice/pages/course-editor/drafts/lessonDraft'
import { fmtDuration, localizeMissing } from '../src/backoffice/pages/course-editor/shared-utils'

const issue = (over: Partial<CourseIssue>): CourseIssue =>
  ({ step: 'COURSE_INFORMATION', code: 'REQUIRED', message: 'Required', field: 'title', lessonId: null, language: null, ...over }) as CourseIssue

describe('server issues are placed by field path', () => {
  const issues = [
    issue({ language: 'en-GB' }),
    issue({ language: 'zh-CN' }),
    issue({ step: 'COURSE_CONTENT', lessonId: 'L1', language: 'en-GB' }),
    issue({ field: 'category' }),
  ]

  test('the step keeps Course Information and lesson fields called title apart', () => {
    assert.equal(issuesAt(issues, { step: 'COURSE_INFORMATION', field: 'title' }).length, 2)
    assert.equal(issuesAt(issues, { step: 'COURSE_CONTENT', lessonId: 'L1', field: 'title' }).length, 1)
  })

  test('language null means only the ones with no language', () => {
    assert.equal(issuesAt(issues, { field: 'category', language: null }).length, 1)
    assert.equal(issuesAt(issues, { field: 'title', language: null }).length, 0)
    assert.equal(hasIssue(issues, { field: 'title', language: 'zh-CN' }), true)
  })

  test('no issues give no line', () => {
    assert.equal(issueLine('en-GB', undefined, { field: 'title' }), null)
    assert.equal(issueLine('en-GB', [], { field: 'title' }), null)
  })

  test('a line is written in the current language, never the server sentence', () => {
    const line = issueLine('zh-CN', [issue({ code: 'REQUIRED', message: 'Required' })], { field: 'title' })
    assert.ok(line && line.length > 0)
    assert.doesNotMatch(line, /Required/)
  })
})

describe('text learning points', () => {
  test('reads actual H1 text, entities and exact stamps without breaking inner words', () => {
    const html = '<!-- <h1>Comment</h1> --><h1 data-lp=\'T7\'><b>Intro</b>duction<br>研究<span>方法</span> &amp; &#x26; &amp;lt;</h1>' +
      '<h2>Detail</h2><h1 data-other-data-lp="T8">2026 Outlook</h1>'
    assert.deepEqual(parseTextLearningPoints(html), [
      { heading: 'Introduction 研究方法 & & &lt;', code: 'T7' },
      { heading: '2026 Outlook', code: null },
    ])
  })

  test('headings are listed with the code the server stamped on them', () => {
    const points = parseTextLearningPoints('<h1 data-lp="T1">First</h1><p>x</p><h1>Second <b>one</b></h1><h2>skip</h2>')
    assert.deepEqual(points, [
      { heading: 'First', code: 'T1' },
      { heading: 'Second one', code: null },
    ])
  })
})

test('recognizes a single-quoted stamp without using a similarly named attribute', () => {
  const html = `<h1 data-lp='T3'><em>Intro</em>duction</h1><h2>Detail</h2>` +
    '<h1 data-other-data-lp="T4">研究方法</h1>'
  assert.deepEqual(parseTextLearningPoints(html), [
    { heading: 'Introduction', code: 'T3' },
    { heading: '研究方法', code: null },
  ])
})

test('learning point titles preserve inline words and decode entities once', () => {
  const html = '<h1 data-lp="T7"><b>Intro</b><i>duc</i>tion<br>研究<span>方法</span> &amp; R&#x26;D &amp;lt;</h1>' +
    '<h2>ignored</h2><h1>First <em>part</em>!&nbsp;Next</h1>'
  assert.deepEqual(parseTextLearningPoints(html), [
    { heading: 'Introduction 研究方法 & R&D &lt;', code: 'T7' },
    { heading: 'First part! Next', code: null },
  ])
})

describe('issueText localizes lesson and trial issue codes', () => {
  const codes = [
    'LESSON_REQUIRED',
    'TRIAL_NO_LESSONS',
    'TRIAL_NO_SELECTION',
    'TRIAL_NOT_CONTIGUOUS',
    'TRIAL_NOT_CONSECUTIVE',
    'TRIAL_LOCKED',
    'TRIAL_RECONFIRM',
    'TRIAL_VIDEO_CUTOFF',
    'TRIAL_TEXT_CUTOFF',
  ]

  test('all lesson and trial codes resolve cleanly in en-GB and zh-CN without UNKNOWN fallback', () => {
    const unknownEn = issueText('en-GB', { code: 'UNKNOWN', message: '' })
    const unknownZh = issueText('zh-CN', { code: 'UNKNOWN', message: '' })
    for (const code of codes) {
      const en = issueText('en-GB', { code, message: '' })
      const zh = issueText('zh-CN', { code, message: '' })
      assert.notEqual(en, unknownEn, `${code} should have en-GB message`)
      assert.notEqual(zh, unknownZh, `${code} should have zh-CN message`)
      assert.notEqual(en, zh, `${code} should differ between en-GB and zh-CN`)
    }
  })
})

describe('issueFieldLabel localizes all fields across steps', () => {
  test('COURSE_INFORMATION fields use 1-based display for learn[i] and provides[i]', () => {
    assert.equal(issueFieldLabel('en-GB', { step: 'COURSE_INFORMATION', field: 'category' }), 'Category')
    assert.equal(issueFieldLabel('zh-CN', { step: 'COURSE_INFORMATION', field: 'cover' }), '课程封面')
    assert.equal(issueFieldLabel('en-GB', { step: 'COURSE_INFORMATION', field: 'learningLanguages' }), 'Learning languages')
    assert.equal(issueFieldLabel('en-GB', { step: 'COURSE_INFORMATION', field: 'title' }), 'Course title')
    assert.equal(issueFieldLabel('zh-CN', { step: 'COURSE_INFORMATION', field: 'shortDescription' }), '简述')
    assert.equal(issueFieldLabel('en-GB', { step: 'COURSE_INFORMATION', field: 'overview' }), 'Overview')
    assert.equal(issueFieldLabel('en-GB', { step: 'COURSE_INFORMATION', field: 'learn' }), "What you'll learn")
    assert.match(issueFieldLabel('en-GB', { step: 'COURSE_INFORMATION', field: 'learn[0]' }), /What you'll learn.*1/)
    assert.match(issueFieldLabel('zh-CN', { step: 'COURSE_INFORMATION', field: 'learn[2]' }), /你将学到什么.*3/)
    assert.equal(issueFieldLabel('zh-CN', { step: 'COURSE_INFORMATION', field: 'provides' }), '本课程提供')
    assert.match(issueFieldLabel('en-GB', { step: 'COURSE_INFORMATION', field: 'provides[3]' }), /This course provides.*4/)
  })

  test('COURSE_CONTENT and TRIAL fields localize cleanly with 1-based row numbers where indexed', () => {
    assert.equal(issueFieldLabel('en-GB', { step: 'COURSE_CONTENT', field: 'lessons' }), 'Lessons')
    assert.equal(issueFieldLabel('en-GB', { step: 'COURSE_CONTENT', part: 'LESSON_INFO', field: 'title' }), 'Lesson title')
    assert.equal(issueFieldLabel('zh-CN', { step: 'COURSE_CONTENT', part: 'LESSON_INFO', field: 'description' }), '课时简介')
    assert.equal(issueFieldLabel('en-GB', { step: 'COURSE_CONTENT', part: 'STUDY', field: 'video' }), 'Video')
    assert.equal(issueFieldLabel('zh-CN', { step: 'COURSE_CONTENT', part: 'STUDY', field: 'video.duration' }), '视频时长')
    assert.equal(issueFieldLabel('en-GB', { step: 'COURSE_CONTENT', part: 'STUDY', field: 'videoLearningPoints' }), 'Video learning points')
    assert.match(issueFieldLabel('en-GB', { step: 'COURSE_CONTENT', part: 'STUDY', field: 'videoLearningPoints[V2].title', rowKey: 'V2' }), /V2.*Title/i)
    assert.match(issueFieldLabel('zh-CN', { step: 'COURSE_CONTENT', part: 'STUDY', field: 'videoLearningPoints[V2].timeSeconds', rowKey: 'V2' }), /V2.*时间/)
    assert.match(issueFieldLabel('en-GB', { step: 'COURSE_CONTENT', part: 'STUDY', field: 'triggers[0].exhibitId', rowKey: '0' }), /Row 1.*Exhibit/i)
    assert.match(issueFieldLabel('zh-CN', { step: 'COURSE_CONTENT', part: 'STUDY', field: 'triggers[1].timeSeconds', rowKey: '1' }), /第 2 行.*时间/)
    assert.equal(issueFieldLabel('zh-CN', { step: 'COURSE_CONTENT', part: 'STUDY', field: 'text' }), '文字内容')
    assert.equal(issueFieldLabel('en-GB', { step: 'COURSE_CONTENT', part: 'STUDY', field: 'textLearningPoints' }), 'Text learning points')
    assert.match(issueFieldLabel('en-GB', { step: 'COURSE_CONTENT', part: 'STUDY', field: 'textLearningPoints[T1].title', rowKey: 'T1' }), /T1.*Title/i)
    assert.match(issueFieldLabel('zh-CN', { step: 'COURSE_CONTENT', part: 'STUDY', field: 'textLearningPoints[T1].body', rowKey: 'T1' }), /T1.*正文/)
    assert.match(issueFieldLabel('en-GB', { step: 'COURSE_CONTENT', part: 'STUDY', field: 'exhibits[E001].type', rowKey: 'E001' }), /E001.*Media type/i)
    assert.match(issueFieldLabel('zh-CN', { step: 'COURSE_CONTENT', part: 'STUDY', field: 'exhibits[E001].media', rowKey: 'E001' }), /E001.*文件/)
    assert.match(issueFieldLabel('en-GB', { step: 'COURSE_CONTENT', part: 'STUDY', field: 'exhibits[E001].thumbnail', rowKey: 'E001' }), /E001.*Thumbnail/i)
    assert.match(issueFieldLabel('zh-CN', { step: 'COURSE_CONTENT', part: 'STUDY', field: 'exhibits[E001].title', rowKey: 'E001' }), /E001.*标题/)
    assert.match(issueFieldLabel('en-GB', { step: 'COURSE_CONTENT', part: 'STUDY', field: 'exhibits[E001].description', rowKey: 'E001' }), /E001.*Description/i)
    assert.equal(issueFieldLabel('zh-CN', { step: 'COURSE_CONTENT', part: 'STUDY', field: 'readings' }), '推荐阅读')
    assert.match(issueFieldLabel('en-GB', { step: 'COURSE_CONTENT', part: 'STUDY', field: 'readings[0].type' }), /Row 1.*Type/i)
    assert.match(issueFieldLabel('zh-CN', { step: 'COURSE_CONTENT', part: 'STUDY', field: 'readings[0].title' }), /第 1 行.*标题/)
    assert.match(issueFieldLabel('en-GB', { step: 'COURSE_CONTENT', part: 'STUDY', field: 'readings[1].author' }), /Row 2.*Author/i)
    assert.match(issueFieldLabel('zh-CN', { step: 'COURSE_CONTENT', part: 'STUDY', field: 'readings[2].whyRecommended' }), /第 3 行.*推荐理由/)
    assert.equal(issueFieldLabel('en-GB', { step: 'COURSE_CONTENT', part: 'UNDERSTANDING', field: 'knowledge' }), 'Knowledge test')
    assert.match(issueFieldLabel('en-GB', { step: 'COURSE_CONTENT', part: 'UNDERSTANDING', field: 'knowledge[K-0001].question', rowKey: 'K-0001' }), /K-0001.*Question/i)
    assert.match(issueFieldLabel('zh-CN', { step: 'COURSE_CONTENT', part: 'UNDERSTANDING', field: 'knowledge[K-0001].referenceAnswer', rowKey: 'K-0001' }), /K-0001.*参考答案/)
    assert.equal(issueFieldLabel('zh-CN', { step: 'COURSE_CONTENT', part: 'UNDERSTANDING', field: 'application' }), '应用测试')
    assert.match(issueFieldLabel('en-GB', { step: 'COURSE_CONTENT', part: 'UNDERSTANDING', field: 'application.scenario' }), /Application test.*Question/i)
    assert.match(issueFieldLabel('zh-CN', { step: 'COURSE_CONTENT', part: 'UNDERSTANDING', field: 'application.referenceAnswer' }), /应用测试.*参考答案/)
    assert.equal(issueFieldLabel('en-GB', { step: 'TRIAL', field: 'trial.lessons' }), 'Trial lessons')
    assert.equal(issueFieldLabel('zh-CN', { step: 'TRIAL', field: 'trial.cutoff.video' }), '视频试看截止点')
    assert.equal(issueFieldLabel('en-GB', { step: 'TRIAL', field: 'trial.cutoff.text' }), 'Text trial cut-off')
  })
})

describe('issueReasonText and formatCourseIssue handle BEYOND_VIDEO_LENGTH and omitLesson', () => {
  const course = {
    lessons: [
      {
        id: 'lesson-1',
        code: 'L001',
        sortOrder: 1,
        localizations: [
          { language: 'en-GB', title: 'Lesson 1', description: '', textHtml: null, video: null, videoDurationSeconds: 120 },
          { language: 'zh-CN', title: '第一课', description: '', textHtml: null, video: null, videoDurationSeconds: 497 },
        ],
        exhibits: [],
        readings: [],
        questions: [],
        applicationTest: null,
        learningPoints: [
          { id: 'lp-zh-1', language: 'zh-CN', code: 'V1', title: 'Point 1', source: 'VIDEO', timeSeconds: 498 },
          { id: 'lp-zh-0', language: 'zh-CN', code: 'V0', title: 'Point 0', source: 'VIDEO', timeSeconds: 0 },
        ],
        triggers: [
          { id: 'tr-zh-1', language: 'zh-CN', exhibitId: 'ex-1', timeSeconds: 500 },
        ],
      },
    ],
  } as unknown as Parameters<typeof issueReasonText>[2]

  test('BEYOND_VIDEO_LENGTH looks up point or trigger timeSeconds and exact localization videoDurationSeconds', () => {
    const lpIssue: CourseIssue = {
      code: 'BEYOND_VIDEO_LENGTH',
      step: 'COURSE_CONTENT',
      part: 'STUDY',
      lessonId: 'lesson-1',
      lessonCode: 'L001',
      lessonPosition: 1,
      language: 'zh-CN',
      field: 'videoLearningPoints[V1].timeSeconds',
      rowKey: 'V1',
      message: 'Beyond video length (8:17)',
    }
    assert.equal(issueReasonText('en-GB', lpIssue, course), 'Entered 8:18, video is 8:17')
    assert.equal(issueReasonText('zh-CN', lpIssue, course), '时间填了 8:18，视频只有 8:17')

    const zeroIssue: CourseIssue = { ...lpIssue, field: 'videoLearningPoints[V0].timeSeconds', rowKey: 'V0' }
    assert.equal(issueReasonText('en-GB', zeroIssue, course), 'Entered 0:00, video is 8:17')

    const triggerIssue: CourseIssue = { ...lpIssue, field: 'triggers[0].timeSeconds', rowKey: '0' }
    assert.equal(issueReasonText('zh-CN', triggerIssue, course), '时间填了 8:20，视频只有 8:17')

    assert.equal(issueReasonText('en-GB', lpIssue), 'Beyond video length (8:17)')
  })

  test('BEYOND_VIDEO_LENGTH does not fall back to localizations[0] when target language has no duration', () => {
    const missingZhDurationCourse = {
      lessons: [
        {
          id: 'lesson-1',
          code: 'L001',
          sortOrder: 1,
          localizations: [
            { language: 'en-GB', title: 'Lesson 1', description: '', textHtml: null, video: null, videoDurationSeconds: 120 },
          ],
          exhibits: [],
          readings: [],
          questions: [],
          applicationTest: null,
          learningPoints: [
            { id: 'lp-zh-1', language: 'zh-CN', code: 'V1', title: 'Point 1', source: 'VIDEO', timeSeconds: 498 },
          ],
          triggers: [],
        },
      ],
    } as unknown as Parameters<typeof issueReasonText>[2]
    const lpIssue: CourseIssue = {
      code: 'BEYOND_VIDEO_LENGTH',
      step: 'COURSE_CONTENT',
      part: 'STUDY',
      lessonId: 'lesson-1',
      lessonCode: 'L001',
      lessonPosition: 1,
      language: 'zh-CN',
      field: 'videoLearningPoints[V1].timeSeconds',
      rowKey: 'V1',
      message: 'Beyond video length (8:17)',
    }
    assert.equal(issueReasonText('en-GB', lpIssue, missingZhDurationCourse), 'Beyond video length (8:17)')
  })

  test('formatCourseIssue formats with and without omitLesson', () => {
    const lpIssue: CourseIssue = {
      code: 'BEYOND_VIDEO_LENGTH',
      step: 'COURSE_CONTENT',
      part: 'STUDY',
      lessonId: 'lesson-1',
      lessonCode: 'L001',
      lessonPosition: 1,
      language: 'zh-CN',
      field: 'videoLearningPoints[V1].timeSeconds',
      rowKey: 'V1',
      message: 'Beyond video length (8:17)',
    }
    assert.equal(
      formatCourseIssue('en-GB', lpIssue, { course }),
      'L001 · Lesson 1 · Chinese · Video learning point V1 · Time: Entered 8:18, video is 8:17',
    )
    assert.equal(
      formatCourseIssue('zh-CN', lpIssue, { course }),
      'L001 · 第 1 课 · 中文 · 视频学习点 V1 · 时间：时间填了 8:18，视频只有 8:17',
    )
    assert.equal(
      formatCourseIssue('en-GB', lpIssue, { course, omitLesson: true }),
      'Chinese · Video learning point V1 · Time: Entered 8:18, video is 8:17',
    )
  })
})

describe('shared-utils fmtDuration and localizeMissing', () => {
  test('fmtDuration rounds total seconds before dividing so 119.6 becomes 2:00, not 1:60', () => {
    assert.equal(fmtDuration(119.6), '2:00')
    assert.equal(fmtDuration(59.6), '1:00')
    assert.equal(fmtDuration(497), '8:17')
    assert.equal(fmtDuration(0), '—')
    assert.equal(fmtDuration(null), '—')
  })

  test('localizeMissing preserves language and field context on new format and supports legacy format', () => {
    assert.equal(localizeMissing('zh-CN', 'Lesson L001 · zh-CN · video: Video is required'), '中文 · 视频：请上传视频')
    assert.equal(localizeMissing('en-GB', 'Lesson L001 · zh-CN · video: Video is required'), 'Chinese · Video: Video is required')
    assert.equal(localizeMissing('zh-CN', 'Lesson L001 · en-GB · text: Text is required'), '英文 · 文字内容：请填写正文')
    assert.equal(localizeMissing('zh-CN', 'Lesson L001: title is required (zh-CN)'), '标题缺失（zh-CN）')
    assert.equal(localizeMissing('en-GB', 'Lesson L001: title is required (zh-CN)'), 'title is required (zh-CN)')
  })
})

describe('lessonDraft exactLoc and SHARED_LESSON_DRAFT_KEYS', () => {
  const enOnlyLesson: Lesson = {
    id: 'lesson-1',
    code: 'L001',
    sortOrder: 1,
    localizations: [
      { language: 'en-GB', title: 'English Title', description: 'English Desc', textHtml: '<p>English body</p>', video: null, videoDurationSeconds: 120 },
    ],
    exhibits: [],
    readings: [],
    questions: [],
    applicationTest: null,
    learningPoints: [],
  }

  test('exactLoc finds exact language without falling back to localizations[0]', () => {
    assert.equal(exactLoc(enOnlyLesson, 'en-GB')?.title, 'English Title')
    assert.equal(exactLoc(enOnlyLesson, 'zh-CN'), undefined)
    assert.equal(exactLoc(undefined, 'en-GB'), undefined)
  })

  test('lessonDraftOf does not leak en-GB title/description/textHtml into zh-CN', () => {
    const zhDraft = lessonDraftOf(enOnlyLesson, 'zh-CN')
    assert.equal(zhDraft.titleEn, 'English Title')
    assert.equal(zhDraft.descEn, 'English Desc')
    assert.equal(zhDraft.titleZh, '')
    assert.equal(zhDraft.descZh, '')
    assert.equal(zhDraft.textHtml, '')
  })

  test('SHARED_LESSON_DRAFT_KEYS lists all shared fields across languages', () => {
    assert.deepEqual([...SHARED_LESSON_DRAFT_KEYS], ['titleEn', 'titleZh', 'descEn', 'descZh', 'readingRows'])
  })
})

test('an inline boundary cannot create an entity in the heading', () => {
  assert.deepEqual(parseTextLearningPoints('<h1>R&cop<b>y;</b> &amp;lt;</h1>'), [
    { heading: 'R&copy; &lt;', code: null },
  ])
})
