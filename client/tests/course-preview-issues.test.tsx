import './support/dom'

import assert from 'node:assert/strict'
import { afterEach, describe, test } from 'node:test'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import type { CourseDetail, CourseIssue, Lesson, PreviewCourse } from '../src/backoffice/contracts/course'
import { CoursePreviewPage } from '../src/backoffice/pages/CoursePreviewPage'
import { CourseInfoSection } from '../src/backoffice/pages/course-editor/CourseInfoSection'
import { FailureProvider } from '../src/backoffice/pages/course-editor/feedback'
import { UnderstandingPanel } from '../src/backoffice/pages/course-editor/UnderstandingPanel'
import { installFakeServer } from './support/helpdesk-fake'

afterEach(() => {
  cleanup()
  // Unmount flushes the editor's unsaved draft into this test tab.
  window.sessionStorage.clear()
})

function previewCourse(lessons: PreviewCourse['completeness']['steps']['content']['lessons']): PreviewCourse {
  return {
    id: 'c1',
    code: 'C001',
    slug: 'c001',
    versionLabel: null,
    category: null,
    learningMode: 'VIDEO_AND_TEXT',
    learningLanguages: ['en-GB', 'zh-CN'],
    defaultContentLanguage: 'en-GB',
    coverUrl: null,
    title: 'Preview Course',
    shortDescription: 'Short',
    overview: 'Overview',
    whatYouLearn: [],
    provides: [],
    localizations: [],
    lessonCount: 0,
    totalDurationSeconds: 0,
    lessons: [],
    trial: { enabled: false, available: false, rows: [] },
    plans: [],
    completeness: {
      steps: {
        courseInformation: { complete: true, missing: [] },
        content: { complete: false, missing: [], lessons },
        trial: { complete: true, missing: [] },
      },
      completedSteps: 2,
      canPublish: false,
      publishBlockers: [],
      issues: [],
      incompleteLessons: [],
    },
  }
}

describe('CoursePreviewPage pending lesson issues', () => {
  test('the preview labels trial boundaries in the route language', async () => {
    const server = installFakeServer()
    server.on('GET', '/api/backoffice/courses/c1/preview', {
      data: {
        ...previewCourse([]),
        lessons: [{
          id: 'l1', index: 1, code: 'L001', title: 'Trial lesson', description: null,
          videoAssetId: null, videoDurationSeconds: 60, textHtml: null,
          learningPoints: [], exhibits: [], readings: [],
          knowledgeTest: { enabled: false, questions: [] }, applicationTest: null,
          trial: { status: 'READY', videoCutoffSeconds: 30, textCutoffLearningPointId: 'LP1' },
        }],
      } satisfies PreviewCourse,
    })
    try {
      for (const [locale, expected] of [
        ['zh-CN', '试看范围：视频 0:30 · 文本学习点 LP1'],
        ['en-GB', 'Trial: Video 0:30 · Text learning point LP1'],
      ]) {
        const page = render(
          <MemoryRouter initialEntries={[`/${locale}/course/c1/preview`]}>
            <Routes><Route path="/:locale/course/:courseId/preview" element={<CoursePreviewPage />} /></Routes>
          </MemoryRouter>,
        )
        assert.ok(await screen.findByText(expected))
        page.unmount()
      }
    } finally {
      server.restore()
    }
  })

  test('labels lessons with the learner Lesson Number instead of the filtered position', async () => {
    const server = installFakeServer()
    server.on('GET', '/api/backoffice/courses/c1/preview', {
      data: {
        ...previewCourse([]),
        lessons: [{
          id: 'l3', index: 1, lessonNumber: 3, code: 'S001-L03', title: 'Third lesson', description: null,
          videoAssetId: null, videoDurationSeconds: 60, textHtml: null,
          learningPoints: [], exhibits: [], readings: [],
          knowledgeTest: { enabled: false, questions: [] }, applicationTest: null,
          trial: null,
        }],
      } satisfies PreviewCourse,
    })
    try {
      const page = render(
        <MemoryRouter initialEntries={['/en-GB/course/c1/preview']}>
          <Routes><Route path="/:locale/course/:courseId/preview" element={<CoursePreviewPage />} /></Routes>
        </MemoryRouter>,
      )
      await waitFor(() => assert.match(page.container.textContent ?? '', /Lesson 3/))
      assert.match(page.container.textContent ?? '', /Lesson 3/)
      assert.doesNotMatch(page.container.textContent ?? '', /Lesson 1/)
    } finally {
      server.restore()
    }
  })

  test('the preview reports a course error in the route language instead of the API code', async () => {
    const server = installFakeServer()
    server.on('GET', '/api/backoffice/courses/c1/preview', { status: 404, error: 'COURSE_NOT_FOUND' })
    try {
      for (const [locale, message] of [
        ['zh-CN', '加载失败：这门课程已不存在。'],
        ['en-GB', 'Load failed: This course no longer exists.'],
      ]) {
        const page = render(
          <MemoryRouter initialEntries={[`/${locale}/course/c1/preview`]}>
            <Routes><Route path="/:locale/course/:courseId/preview" element={<CoursePreviewPage />} /></Routes>
          </MemoryRouter>,
        )
        assert.ok(await screen.findByText(message))
        assert.doesNotMatch(page.container.textContent ?? '', /INTERNAL_ERROR|COURSE_NOT_FOUND/)
        page.unmount()
      }
    } finally {
      server.restore()
    }
  })

  test('prefers structured lesson.issues with language and field instead of bare Required or Text is required', async () => {
    const server = installFakeServer()
    server.on('GET', '/api/backoffice/courses/c1/preview', {
      data: previewCourse([
        {
          lessonId: 'l1',
          code: 'L001',
          position: 1,
          studyComplete: false,
          understandingComplete: true,
          missing: ['Lesson L001 · en-GB · title: Required', 'Lesson L001 · zh-CN · title: Required'],
          issues: [
            { code: 'REQUIRED', step: 'COURSE_CONTENT', part: 'LESSON_INFO', lessonId: 'l1', lessonCode: 'L001', lessonPosition: 1, language: 'en-GB', field: 'title', message: 'Required' },
            { code: 'REQUIRED', step: 'COURSE_CONTENT', part: 'LESSON_INFO', lessonId: 'l1', lessonCode: 'L001', lessonPosition: 1, language: 'zh-CN', field: 'title', message: 'Required' },
            { code: 'TEXT_REQUIRED', step: 'COURSE_CONTENT', part: 'STUDY', lessonId: 'l1', lessonCode: 'L001', lessonPosition: 1, language: 'zh-CN', field: 'text', message: 'Text is required' },
          ],
        },
        {
          lessonId: 'l2',
          code: 'L002',
          position: 2,
          studyComplete: false,
          understandingComplete: true,
          missing: ['Lesson L002 · zh-CN · video: Video is required'],
        },
      ]),
    })
    try {
      render(
        <MemoryRouter initialEntries={['/en-GB/course/c1/preview']}>
          <Routes>
            <Route path="/:locale/course/:courseId/preview" element={<CoursePreviewPage />} />
          </Routes>
        </MemoryRouter>,
      )
      const items = await screen.findAllByRole('listitem')
      assert.equal(items.length, 2)
      assert.match(items[0].textContent ?? '', /L001 — English · Lesson title: Required; Chinese · Lesson title: Required; Chinese · Text content: Text is required/)
      assert.doesNotMatch(items[0].textContent ?? '', /L001 — Required/)
      assert.match(items[1].textContent ?? '', /L002 — Chinese · Video: Video is required/)
    } finally {
      server.restore()
    }
  })

  test('dedupes and truncates pending lesson issues at 6 items with +N more in zh-CN', async () => {
    const server = installFakeServer()
    const issueList: CourseIssue[] = [
      { code: 'REQUIRED', step: 'COURSE_CONTENT', part: 'LESSON_INFO', lessonId: 'l1', lessonCode: 'L001', lessonPosition: 1, language: 'en-GB', field: 'title', message: 'Required' },
      { code: 'REQUIRED', step: 'COURSE_CONTENT', part: 'LESSON_INFO', lessonId: 'l1', lessonCode: 'L001', lessonPosition: 1, language: 'en-GB', field: 'title', message: 'Required' },
      { code: 'REQUIRED', step: 'COURSE_CONTENT', part: 'LESSON_INFO', lessonId: 'l1', lessonCode: 'L001', lessonPosition: 1, language: 'zh-CN', field: 'title', message: 'Required' },
      { code: 'REQUIRED', step: 'COURSE_CONTENT', part: 'LESSON_INFO', lessonId: 'l1', lessonCode: 'L001', lessonPosition: 1, language: 'en-GB', field: 'description', message: 'Required' },
      { code: 'REQUIRED', step: 'COURSE_CONTENT', part: 'LESSON_INFO', lessonId: 'l1', lessonCode: 'L001', lessonPosition: 1, language: 'zh-CN', field: 'description', message: 'Required' },
      { code: 'VIDEO_REQUIRED', step: 'COURSE_CONTENT', part: 'STUDY', lessonId: 'l1', lessonCode: 'L001', lessonPosition: 1, language: 'en-GB', field: 'video', message: 'Video is required' },
      { code: 'TEXT_REQUIRED', step: 'COURSE_CONTENT', part: 'STUDY', lessonId: 'l1', lessonCode: 'L001', lessonPosition: 1, language: 'zh-CN', field: 'text', message: 'Text is required' },
      { code: 'REQUIRED', step: 'COURSE_CONTENT', part: 'STUDY', lessonId: 'l1', lessonCode: 'L001', lessonPosition: 1, field: 'readings', message: 'Required' },
    ]
    server.on('GET', '/api/backoffice/courses/c1/preview', {
      data: previewCourse([
        {
          lessonId: 'l1',
          code: 'L001',
          position: 1,
          studyComplete: false,
          understandingComplete: true,
          missing: [],
          issues: issueList,
        },
      ]),
    })
    try {
      render(
        <MemoryRouter initialEntries={['/zh-CN/course/c1/preview']}>
          <Routes>
            <Route path="/:locale/course/:courseId/preview" element={<CoursePreviewPage />} />
          </Routes>
        </MemoryRouter>,
      )
      const item = await screen.findByRole('listitem')
      assert.match(item.textContent ?? '', /英文 · 课时标题：必填/)
      assert.match(item.textContent ?? '', /等共 7 项/)
      assert.doesNotMatch(item.textContent ?? '', /推荐阅读/)
    } finally {
      server.restore()
    }
  })
})

describe('CourseInfoSection issue highlighting and focus', () => {
  const baseCourse: CourseDetail = {
    id: 'c1',
    code: 'C001',
    slug: 'c001',
    learningMode: 'VIDEO_AND_TEXT',
    learningLanguages: ['en-GB', 'zh-CN'],
    defaultContentLanguage: 'en-GB',
    categoryId: null,
    cover: null,
    subtitle: null,
    lifecycleStatus: 'DRAFT',
    liveStatus: 'OFFLINE',
    liveVersionId: null,
    hasDraft: true,
    trialEnabled: false,
    localizations: [
      { language: 'en-GB', title: '', shortDescription: '', overview: '', whatYouLearn: [''], provides: [''] },
      { language: 'zh-CN', title: '', shortDescription: '', overview: '', whatYouLearn: [''], provides: [''] },
    ],
    lessons: [],
    plans: [],
    trialRows: [],
    completeness: {
      steps: {
        courseInformation: { complete: false, missing: [] },
        content: { complete: true, missing: [], lessons: [] },
        trial: { complete: true, missing: [] },
      },
      completedSteps: 2,
      canPublish: false,
      publishBlockers: [],
      issues: [
        { code: 'REQUIRED', step: 'COURSE_INFORMATION', field: 'category', message: 'Required' },
        { code: 'REQUIRED', step: 'COURSE_INFORMATION', field: 'cover', message: 'Required' },
        { code: 'REQUIRED', step: 'COURSE_INFORMATION', field: 'title', language: 'en-GB', message: 'Required' },
        { code: 'REQUIRED', step: 'COURSE_INFORMATION', field: 'shortDescription', language: 'zh-CN', message: 'Required' },
        { code: 'REQUIRED', step: 'COURSE_INFORMATION', field: 'overview', language: 'en-GB', message: 'Required' },
        { code: 'REQUIRED', step: 'COURSE_INFORMATION', field: 'learn[0]', language: 'en-GB', message: 'Required' },
        { code: 'REQUIRED', step: 'COURSE_INFORMATION', field: 'provides[0]', language: 'zh-CN', message: 'Required' },
      ],
    },
  }

  const infoProps = {
    locale: 'en-GB', categories: [{ id: 'cat-1', name: 'Science' }], busy: false,
    setBusy: () => {}, onReload: async () => {}, onNotice: () => {}, onNext: () => {}, canEdit: true,
  }

  test('titles and descriptions stay required without counters or clipping in either language', async () => {
    const server = installFakeServer()
    const path = '/api/backoffice/courses/c1/information'
    server.on('PUT', path, { data: {} })
    try {
      render(<CourseInfoSection {...infoProps} course={baseCourse} />)
      assert.equal(screen.getByTestId('info-title-en').getAttribute('aria-invalid'), 'true')
      assert.equal(screen.getByTestId('info-desc-zh').getAttribute('aria-invalid'), 'true')
      const copy = [
        { side: 'en', language: 'en-GB', title: 'A'.repeat(31), shortDescription: 'a'.repeat(2955) },
        { side: 'zh', language: 'zh-CN', title: '名'.repeat(15), shortDescription: '文'.repeat(101) },
      ]
      for (const { side, title, shortDescription } of copy) {
        for (const [field, value] of [['title', title], ['desc', shortDescription]]) {
          const input = screen.getByTestId('info-' + field + '-' + side)
          assert.ok(!input.hasAttribute('maxlength'))
          fireEvent.change(input, { target: { value } })
          assert.ok(!input.hasAttribute('aria-invalid'))
          assert.equal(within(input.parentElement!).queryAllByText(/^\d+\s*\/\s*\d+$/).length, 0)
        }
      }
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
      await waitFor(() => assert.equal(server.callsTo('PUT', path).length, 1))
      const body = server.callsTo('PUT', path)[0].body as { localizations: Record<string, Record<string, string>> }
      for (const { language, title, shortDescription } of copy) {
        assert.equal(body.localizations[language].title, title)
        assert.equal(body.localizations[language].shortDescription, shortDescription)
      }
    } finally {
      server.restore()
    }
  })

  test('course information hides existing credits and omits them when saving edits', async () => {
    const course = structuredClone(baseCourse)
    for (const loc of course.localizations) {
      loc.licensor = 'Institute ' + loc.language
      loc.professorName = 'Professor ' + loc.language
    }
    const server = installFakeServer()
    const path = '/api/backoffice/courses/c1/information'
    server.on('PUT', path, { data: {} })
    try {
      const view = render(<CourseInfoSection {...infoProps} course={course} />)
      for (const locale of ['zh-CN', 'en-GB']) {
        view.rerender(<CourseInfoSection {...infoProps} course={course} locale={locale} />)
        const panel = screen.getByTestId('info-right')
        assert.doesNotMatch(panel.textContent ?? '', /Learning materials licensed from|Professor name|学习资料授权方|教授姓名/)
        assert.equal(within(panel).queryAllByDisplayValue(/^(Institute|Professor) /).length, 0)
      }
      fireEvent.change(screen.getByTestId('info-title-en'), { target: { value: 'Edited' } })
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
      await waitFor(() => assert.equal(server.callsTo('PUT', path).length, 1))
      const body = server.callsTo('PUT', path)[0].body as { localizations: Record<string, Record<string, unknown>> }
      assert.equal(body.localizations['en-GB'].title, 'Edited')
      for (const { language } of course.localizations) {
        assert.ok(!Object.hasOwn(body.localizations[language], 'licensor'))
        assert.ok(!Object.hasOwn(body.localizations[language], 'professorName'))
      }
    } finally {
      server.restore()
    }
  })

  test('a failed save does not apply old Required and list errors to the current bilingual draft', async () => {
    const course = structuredClone(baseCourse)
    course.completeness.issues!.push(
      { code: 'REQUIRED', step: 'COURSE_INFORMATION', field: 'overview', language: 'zh-CN', message: 'Required' },
      { code: 'MIN_ITEMS', step: 'COURSE_INFORMATION', field: 'learn', language: 'en-GB', message: 'At least 4 items' },
    )
    const server = installFakeServer()
    const path = '/api/backoffice/courses/c1/information'
    server.on('PUT', path, { error: 'VALIDATION_ERROR', details: { field: 'localizations.en-GB.overview' } })
    const failures: string[] = []
    try {
      render(<FailureProvider value={(action) => failures.push(action)}>
        <CourseInfoSection {...infoProps} course={course} />
      </FailureProvider>)
      const en = screen.getByTestId('info-overview-en') as HTMLTextAreaElement
      const zh = screen.getByTestId('info-overview-zh') as HTMLTextAreaElement
      fireEvent.change(en, { target: { value: 'a'.repeat(727) } })
      fireEvent.change(zh, { target: { value: '中'.repeat(218) } })
      assert.ok(screen.getByText('727 / 1000'))
      assert.ok(screen.getByText('218 / 1000'))
      assert.equal(en.hasAttribute('aria-invalid'), false)
      assert.equal(zh.hasAttribute('aria-invalid'), false)
      assert.ok(screen.getByText('At least 4 items'))
      for (let n = 0; n < 3; n++) fireEvent.click(screen.getByTestId('info-add-learn'))
      assert.equal(screen.queryByText('At least 4 items'), null)
      assert.equal(screen.getByTestId('learn-zh-3').getAttribute('aria-invalid'), 'true')
      fireEvent.change(screen.getByTestId('learn-zh-3'), { target: { value: '新增' } })
      assert.equal(screen.getByTestId('learn-zh-3').hasAttribute('aria-invalid'), false)
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
      await waitFor(() => assert.match(failures[0] ?? '', /C001.*English.*Overview/))
      assert.equal(en.value.length, 727)
      assert.equal(zh.hasAttribute('aria-invalid'), false)
      fireEvent.change(en, { target: { value: '   ' } })
      assert.equal(en.getAttribute('aria-invalid'), 'true')
      assert.equal(zh.hasAttribute('aria-invalid'), false)
    } finally {
      server.restore()
    }
  })

  test('each overview accepts 1000 Unicode code points and blocks changed excess without clipping the draft', async () => {
    const server = installFakeServer()
    const path = '/api/backoffice/courses/c1/information'
    server.on('PUT', path, { data: {} })
    const course = structuredClone(baseCourse)
    let next = 0
    const props = { ...infoProps, course, onNext: () => { next++ } }
    try {
      const view = render(<CourseInfoSection {...props} />)
      const en = screen.getByTestId('info-overview-en') as HTMLTextAreaElement
      const zh = screen.getByTestId('info-overview-zh') as HTMLTextAreaElement
      const text = 'a'.repeat(999) + '🌏'
      fireEvent.change(en, { target: { value: text } })
      fireEvent.change(zh, { target: { value: '中'.repeat(1001) } })
      assert.equal(en.hasAttribute('aria-invalid'), false)
      assert.ok(screen.getByText('1000 / 1000'))
      assert.equal(zh.getAttribute('aria-invalid'), 'true')
      assert.equal(zh.value.length, 1001)
      assert.match(within(zh.parentElement!).getByTestId('field-issue').textContent ?? '', /1 character over/)
      fireEvent.click(screen.getByRole('button', { name: 'Save & next' }))
      assert.equal(server.callsTo('PUT', path).length, 0)
      assert.equal(next, 0)
      assert.equal(document.activeElement, zh)
      view.rerender(<CourseInfoSection {...props} locale="zh-CN" />)
      assert.match(within(zh.parentElement!).getByTestId('field-issue').textContent ?? '', /超出 1 个字符/)
      fireEvent.change(zh, { target: { value: '中'.repeat(1000) } })
      fireEvent.click(screen.getByRole('button', { name: /保存.*下一步/ }))
      await waitFor(() => assert.equal(next, 1))
      const body = server.callsTo('PUT', path)[0].body as { localizations: Record<string, { overview: string }> }
      assert.equal(body.localizations['en-GB'].overview, text)
      assert.equal(body.localizations['zh-CN'].overview, '中'.repeat(1000))
    } finally {
      server.restore()
    }
  })

  test('an existing oversized overview stays editable without blocking unrelated field saves', async () => {
    const server = installFakeServer()
    const path = '/api/backoffice/courses/c1/information'
    server.on('PUT', path, { data: {} })
    const course = structuredClone(baseCourse)
    const legacy = ' '.repeat(2) + 'a'.repeat(1003)
    course.localizations[0].overview = legacy
    course.completeness.issues = [
      { code: 'COURSE_OVERVIEW_TOO_LONG', step: 'COURSE_INFORMATION', field: 'overview', language: 'en-GB', message: 'Too long (5)' },
    ]
    try {
      render(<CourseInfoSection {...infoProps} course={course} />)
      const en = screen.getByTestId('info-overview-en') as HTMLTextAreaElement
      assert.match(within(en.parentElement!).getByTestId('field-issue').textContent ?? '', /5 characters over/)
      fireEvent.change(screen.getByTestId('info-title-zh'), { target: { value: '新名' } })
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
      await waitFor(() => assert.equal(server.callsTo('PUT', path).length, 1))
      const body = server.callsTo('PUT', path)[0].body as { localizations: Record<string, { overview: string }> }
      assert.equal(body.localizations['en-GB'].overview, legacy)
      fireEvent.change(en, { target: { value: 'a'.repeat(999) } })
      assert.equal(en.hasAttribute('aria-invalid'), false)
    } finally {
      server.restore()
    }
  })

  test('applies red border and aria-invalid on fields with server issues', () => {
    render(
      <CourseInfoSection
        locale="en-GB"
        course={baseCourse}
        categories={[{ id: 'cat-1', name: 'Science' }]}
        busy={false}
        setBusy={() => {}}
        onReload={async () => {}}
        onNotice={() => {}}
        onNext={() => {}}
        canEdit={true}
      />,
    )
    for (const testId of ['info-category', 'info-cover-trigger', 'info-title-en', 'info-desc-zh', 'info-overview-en', 'learn-en-0', 'provides-zh-0']) {
      const el = screen.getByTestId(testId)
      assert.equal(el.getAttribute('aria-invalid'), 'true', `${testId} should have aria-invalid`)
      assert.match(el.style.borderColor, /#b42318|rgb\(180, 35, 24\)/i, `${testId} should have red border`)
    }
    assert.equal(screen.getByTestId('info-title-zh').getAttribute('aria-invalid'), null)
  })

  test('explains that 400 × 185 px describes the fitted cover and the size limit applies to the original', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => Response.json({ success: true, data: { imageBytes: 20 * 1024 * 1024 } });
    try {
      const props = {
        course: baseCourse, categories: [], busy: false, setBusy: () => {},
        onReload: async () => {}, onNotice: () => {}, onNext: () => {}, canEdit: true,
      };
      const view = render(<CourseInfoSection {...props} locale="en-GB" />);
      assert.ok(await screen.findByText(/fitted automatically to 400 × 185 px.*original image up to 20\.0 MB/i));
      view.rerender(<CourseInfoSection {...props} locale="zh-CN" />);
      assert.ok(screen.getByText(/自动适配为 400 × 185 px.*原图不得超过 20\.0 MB/));
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('issueFocus focuses category, cover trigger, learn, and provides add buttons', async () => {
    const focused = { count: 0 }
    const props = {
      locale: 'en-GB',
      course: baseCourse,
      categories: [{ id: 'cat-1', name: 'Science' }],
      busy: false,
      setBusy: () => {},
      onReload: async () => {},
      onNotice: () => {},
      onNext: () => {},
      canEdit: true,
      onIssueFocused: () => { focused.count += 1 },
    }
    const view = render(<CourseInfoSection {...props} issueFocus={{ code: 'REQUIRED', step: 'COURSE_INFORMATION', field: 'category', message: 'Required' }} />)
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)) })
    assert.equal(document.activeElement, screen.getByTestId('info-category'))

    view.rerender(<CourseInfoSection {...props} issueFocus={{ code: 'REQUIRED', step: 'COURSE_INFORMATION', field: 'cover', message: 'Required' }} />)
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)) })
    assert.equal(document.activeElement, screen.getByTestId('info-cover-trigger'))

    view.rerender(<CourseInfoSection {...props} issueFocus={{ code: 'MIN_ITEMS', step: 'COURSE_INFORMATION', field: 'learn', language: 'en-GB', message: 'At least 4 items' }} />)
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)) })
    assert.equal(document.activeElement, screen.getByTestId('info-add-learn'))

    view.rerender(<CourseInfoSection {...props} issueFocus={{ code: 'MIN_ITEMS', step: 'COURSE_INFORMATION', field: 'provides', language: 'en-GB', message: 'At least 4 items' }} />)
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)) })
    assert.equal(document.activeElement, screen.getByTestId('info-add-provides'))
    assert.equal(focused.count, 4)
  })
})

describe('UnderstandingPanel server issues and focus', () => {
  const lesson: Lesson = {
    id: 'l1',
    code: 'L001',
    sortOrder: 1,
    localizations: [],
    exhibits: [],
    readings: [],
    learningPoints: [],
    questions: [{ id: 'q1', code: 'K-0001', question: '', referenceAnswer: '' }],
    applicationTest: { scenario: '', referenceAnswer: '', enabled: true },
  }

  test('renders server IssueText, red borders, aria-invalid, and data-issue attributes', () => {
    const issues: CourseIssue[] = [
      { code: 'KNOWLEDGE_EMPTY', step: 'COURSE_CONTENT', part: 'UNDERSTANDING', lessonId: 'l1', field: 'knowledge', message: 'Required' },
      { code: 'REQUIRED', step: 'COURSE_CONTENT', part: 'UNDERSTANDING', lessonId: 'l1', field: 'knowledge[K-0001].question', rowKey: 'K-0001', message: 'Required' },
      { code: 'REFERENCE_ANSWER_MISSING', step: 'COURSE_CONTENT', part: 'UNDERSTANDING', lessonId: 'l1', field: 'knowledge[K-0001].referenceAnswer', rowKey: 'K-0001', message: 'Reference answer missing' },
      { code: 'APPLICATION_MISSING', step: 'COURSE_CONTENT', part: 'UNDERSTANDING', lessonId: 'l1', field: 'application', message: 'Required' },
      { code: 'REQUIRED', step: 'COURSE_CONTENT', part: 'UNDERSTANDING', lessonId: 'l1', field: 'application.scenario', message: 'Required' },
      { code: 'REFERENCE_ANSWER_MISSING', step: 'COURSE_CONTENT', part: 'UNDERSTANDING', lessonId: 'l1', field: 'application.referenceAnswer', message: 'Reference answer missing' },
    ]
    render(
      <UnderstandingPanel
        locale="en-GB"
        courseId="c1"
        lesson={lesson}
        language="en-GB"
        busy={false}
        setBusy={() => {}}
        onSaved={async () => {}}
        onNotice={() => {}}
        canEdit={true}
        issues={issues}
      />,
    )
    const texts = screen.getAllByTestId('field-issue').map((el) => el.textContent)
    assert.ok(texts.includes('Add at least one question'))
    assert.ok(texts.includes('Reference answer missing'))
    assert.ok(texts.includes('Complete the application test'))

    const row = document.querySelector<HTMLElement>('[data-issue-row="K-0001"]')
    assert.ok(row)
    const qInput = row.querySelector<HTMLElement>('[data-issue-field="question"]')!
    const aInput = row.querySelector<HTMLElement>('[data-issue-field="referenceAnswer"]')!
    assert.equal(qInput.getAttribute('aria-invalid'), 'true')
    assert.equal(aInput.getAttribute('aria-invalid'), 'true')
    assert.match(qInput.style.borderColor, /#b42318|rgb\(180, 35, 24\)/i)
    assert.match(aInput.style.borderColor, /#b42318|rgb\(180, 35, 24\)/i)

    const appScenario = screen.getByTestId('application-scenario')
    const appAnswer = screen.getByTestId('application-answer')
    assert.equal(appScenario.getAttribute('aria-invalid'), 'true')
    assert.equal(appAnswer.getAttribute('aria-invalid'), 'true')
    assert.match(appScenario.style.borderColor, /#b42318|rgb\(180, 35, 24\)/i)
    assert.match(appAnswer.style.borderColor, /#b42318|rgb\(180, 35, 24\)/i)
  })

  test('issueFocus focuses add-question, question row fields, application checkbox, scenario, and referenceAnswer', async () => {
    const focused = { count: 0 }
    const props = {
      locale: 'en-GB',
      courseId: 'c1',
      lesson,
      language: 'en-GB',
      busy: false,
      setBusy: () => {},
      onSaved: async () => {},
      onNotice: () => {},
      canEdit: true,
      onIssueFocused: () => { focused.count += 1 },
    }
    const view = render(<UnderstandingPanel {...props} issueFocus={{ code: 'KNOWLEDGE_EMPTY', step: 'COURSE_CONTENT', part: 'UNDERSTANDING', lessonId: 'l1', field: 'knowledge', message: 'Required' }} />)
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)) })
    assert.equal(document.activeElement, screen.getByTestId('add-question'))

    view.rerender(<UnderstandingPanel {...props} issueFocus={{ code: 'REFERENCE_ANSWER_MISSING', step: 'COURSE_CONTENT', part: 'UNDERSTANDING', lessonId: 'l1', field: 'knowledge[K-0001].referenceAnswer', rowKey: 'K-0001', message: 'Reference answer missing' }} />)
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)) })
    assert.equal(document.activeElement, document.querySelector('[data-issue-row="K-0001"] [data-issue-field="referenceAnswer"]'))

    view.rerender(<UnderstandingPanel {...props} issueFocus={{ code: 'APPLICATION_MISSING', step: 'COURSE_CONTENT', part: 'UNDERSTANDING', lessonId: 'l1', field: 'application', message: 'Required' }} />)
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)) })
    assert.equal(document.activeElement, screen.getByTestId('application-enabled'))

    view.rerender(<UnderstandingPanel {...props} issueFocus={{ code: 'REQUIRED', step: 'COURSE_CONTENT', part: 'UNDERSTANDING', lessonId: 'l1', field: 'application.scenario', message: 'Required' }} />)
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)) })
    assert.equal(document.activeElement, screen.getByTestId('application-scenario'))

    view.rerender(<UnderstandingPanel {...props} issueFocus={{ code: 'REFERENCE_ANSWER_MISSING', step: 'COURSE_CONTENT', part: 'UNDERSTANDING', lessonId: 'l1', field: 'application.referenceAnswer', message: 'Reference answer missing' }} />)
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)) })
    assert.equal(document.activeElement, screen.getByTestId('application-answer'))
    assert.equal(focused.count, 5)
  })
})

test('the learner preview sends explicit content language without replacing the interface locale or version', async () => {
  const server = installFakeServer()
  const path = '/api/backoffice/courses/c1/preview'
  server.on('GET', path, { data: previewCourse([]) })
  try {
    render(
      <MemoryRouter initialEntries={['/en-GB/course/c1/preview?versionId=v1&contentLanguage=zh-CN']}>
        <Routes><Route path="/:locale/course/:courseId/preview" element={<CoursePreviewPage />} /></Routes>
      </MemoryRouter>,
    )
    assert.ok(await screen.findByRole('heading', { name: 'Preview Course', exact: true }))
    assert.ok(screen.getByRole('heading', { name: 'Course outline', exact: true }))
    const [request] = server.callsTo('GET', path)
    assert.equal(request.query.get('versionId'), 'v1')
    assert.equal(request.query.get('contentLanguage'), 'zh-CN')
  } finally { server.restore() }
})
