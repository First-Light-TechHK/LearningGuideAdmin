import './support/dom'

import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { PortalCoursePreviewPage } from '../src/backoffice/pages/PortalCoursePreviewPage'
import type { PortalPreviewContent } from '../src/backoffice/contracts/course'
import { installFakeServer } from './support/helpdesk-fake'

afterEach(cleanup)

const englishVideo = '/api/portal/v1/media/course/assets/english'
const chineseVideo = '/api/portal/v1/media/course/assets/chinese'

async function renderLesson(locale: string, language: string, contents: PortalPreviewContent[], legacy = false) {
  const detail = projection(legacy ? 'version' : 'draft', ['en-GB', 'zh-CN'])
  const lesson = detail.sections[0].lessons[0]
  const media = { ...lesson.mediaByLanguage, [language]: { durationSeconds: 434, contents } }
  const selected = legacy ? { ...lesson, contents, mediaByLanguage: undefined } : { ...lesson, mediaByLanguage: media }
  const server = installFakeServer()
  server.on('GET', '/api/backoffice/courses/course/portal-preview/content', {
    data: { ...detail, sections: [{ id: 's', lessons: [selected] }] },
  })
  try {
    const page = render(
      <MemoryRouter initialEntries={[`/${locale}/portal-preview/course?token=local%2Bpreview&contentLanguage=${language}`]}>
        <Routes><Route path="/:locale/portal-preview/:courseId" element={<PortalCoursePreviewPage />} /></Routes>
      </MemoryRouter>,
    )
    await screen.findByRole('article')
    return page.container
  } finally { server.restore() }
}

for (const [locale, language, label, points, exhibits] of [
  ['en-GB', 'zh-CN', 'Video', ['结构化表达', '倾听'], ['沟通金字塔', '会议片段']],
  ['zh-CN', 'en-GB', '视频', ['Structured Expression', 'Active Listening'], ['Communication Pyramid', 'Meeting Clip']],
] as const) {
  test(`Portal-style preview in ${locale} keeps each ${language} video with its own points and unique triggers`, async () => {
    const contents = points.flatMap((title, index) => {
      const id = 'segment-' + index
      const node = { id: 'trigger', title: exhibits[index], triggerTime: index ? 15 : 0 }
      const root = {
        id, type: 'video', title: '', url: `/api/portal/v1/media/course/assets/${language}-${index}`,
        videoSegment: { id, index, offsetSeconds: index ? 205 : 0, durationSeconds: index ? 229 : 205 },
        nodes: [node],
      }
      return [root, { ...root, id: id + '-point', title, startSeconds: index ? 200 : 0 }]
    })
    const container = await renderLesson(locale, language, contents)
    const players = container.querySelectorAll('video')
    assert.equal(players.length, 2)
    players.forEach((player, index) => {
      assert.equal(player.lang, language)
      assert.equal(player.getAttribute('src'), `/api/backoffice/courses/course/portal-preview/media/${language}-${index}?token=local%2Bpreview`)
      const segment = player.closest('section')!
      assert.equal(segment.querySelector('h4')?.textContent, `${label} ${index + 1}`)
      assert.deepEqual([...segment.querySelectorAll('li')].map(item => item.textContent), [
        points[index] + (index ? ' · 3:20' : ' · 0:00'),
        exhibits[index] + (index ? ' · 0:15' : ' · 0:00'),
      ])
    })
  })
}

test('an older unsegmented preview uses one player for all points and repeated exhibit references', async () => {
  const old = { type: 'video', url: englishVideo, nodes: [{ id: 'e', title: 'Diagram', triggerTime: 5 }] }
  const page = await renderLesson('en-GB', 'en-GB', [
    { ...old, id: 'p1', title: 'Intro', startSeconds: 0 },
    { ...old, id: 'p2', title: 'Conclusion', startSeconds: 50 },
  ], true)
  assert.equal(page.querySelectorAll('video').length, 1)
  assert.deepEqual([...page.querySelectorAll('article li')].map(item => item.textContent), [
    'Intro · 0:00', 'Conclusion · 0:50', 'Diagram · 0:05',
  ])
})

function projection(source: 'draft' | 'version', languages: string[]) {
  return {
    id: 'course', code: 'C001', slug: 'course', title: 'English course title',
    titlesByLanguage: { 'en-GB': 'English course title', 'zh-CN': '中文课程标题' },
    description: 'English overview',
    detailByLanguage: {
      'en-GB': { overview: 'English overview', whatYouLearn: ['English outcome'] },
      'zh-CN': { overview: '中文课程概览', whatYouLearn: ['中文学习目标'] },
    },
    learningLanguages: languages, defaultContentLanguage: 'en-GB', lessonCount: 1,
    totalDurationSeconds: 60, plans: [], preview: { source, versionLabel: source === 'version' ? '1.1' : null },
    sections: [{ id: 's', title: 'Lessons', lessons: [{
      id: 'lesson', title: 'English lesson', titlesByLanguage: { 'en-GB': 'English lesson', 'zh-CN': '中文课时' },
      contents: [{ id: 'en', type: 'video', url: englishVideo }],
      mediaByLanguage: {
        'en-GB': { durationSeconds: 60, contents: [{ id: 'en', type: 'video', url: englishVideo }] },
        ...(languages.includes('zh-CN') ? {
          'zh-CN': { durationSeconds: 120, contents: [{ id: 'zh', type: 'video', url: chineseVideo }] },
        } : {}),
      },
    }] }],
  }
}

for (const scenario of [
  { source: 'draft', query: '', languages: ['en-GB','zh-CN'], title: '中文课程标题', overview: '中文课程概览', asset: 'chinese', mediaLang: 'zh-CN' },
  { source: 'version', query: '&contentLanguage=zh-CN', languages: ['en-GB','zh-CN'], title: '中文课程标题', overview: '中文课程概览', asset: 'chinese', mediaLang: 'zh-CN' },
  { source: 'version', query: '&contentLanguage=en-GB', languages: ['en-GB','zh-CN'], title: 'English course title', overview: 'English overview', asset: 'english', mediaLang: 'en-GB' },
  { source: 'draft', query: '', languages: ['en-GB'], title: '中文课程标题', overview: '中文课程概览', asset: 'english', mediaLang: 'en-GB' },
] as const) {
  test(`Portal-style ${scenario.source} shows ${scenario.asset} media with ${scenario.title}`, async () => {
    const server = installFakeServer()
    server.on('GET', '/api/backoffice/courses/course/portal-preview/content', { data: projection(scenario.source, [...scenario.languages]) })
    try {
      const page = render(
        <MemoryRouter initialEntries={[`/zh-CN/portal-preview/course?token=local-test${scenario.query}`]}>
          <Routes><Route path="/:locale/portal-preview/:courseId" element={<PortalCoursePreviewPage />} /></Routes>
        </MemoryRouter>,
      )
      assert.ok(await screen.findByRole('heading', { name: scenario.title, exact: true }))
      assert.ok(await screen.findByText(scenario.overview))
      assert.ok(screen.getByRole('heading', { name: '课程概览', exact: true }))
      const video = page.container.querySelector('video')
      assert.equal(video?.getAttribute('src'), `/api/backoffice/courses/course/portal-preview/media/${scenario.asset}?token=local-test`)
      assert.equal(video?.closest('[lang]')?.getAttribute('lang'), scenario.mediaLang)
    } finally { server.restore() }
  })
}


for (const [locale, expected] of [
  ['en-GB', ['0 lessons', '1 lesson', '2 lessons']],
  ['zh-CN', ['0 个课时', '1 个课时', '2 个课时']],
] as const) {
  for (const [lessonCount, label] of expected.entries()) {
    test(`Portal-style preview both surfaces use ${label} in ${locale}`, async () => {
      const server = installFakeServer()
      const data = projection('version', ['en-GB', 'zh-CN'])
      data.lessonCount = lessonCount
      const lesson = data.sections[0].lessons[0]
      data.sections[0].lessons = Array.from({ length: lessonCount }, (_, index) => ({ ...lesson, id: `lesson-${index}` }))
      server.on('GET', '/api/backoffice/courses/course/portal-preview/content', { data })
      try {
        render(
          <MemoryRouter initialEntries={[`/${locale}/portal-preview/course?token=local-test`]}>
            <Routes><Route path="/:locale/portal-preview/:courseId" element={<PortalCoursePreviewPage />} /></Routes>
          </MemoryRouter>,
        )
        assert.equal((await screen.findAllByText(label)).length, 2)
        assert.ok(screen.getByText(locale === 'zh-CN' ? '英文 / 中文' : 'English / Chinese'))
      } finally { server.restore() }
    })
  }
}

for (const [locale, message] of [
  ['en-GB', 'Preview is temporarily unavailable. Try again later.'],
  ['zh-CN', '预览暂时不可用，请稍后重试。'],
] as const) {
  test(`preview displays a localised service error in ${locale} without exposing internal text`, async () => {
    const server = installFakeServer()
    server.on('GET', '/api/backoffice/courses/course/portal-preview/content', { status: 503, error: 'UPSTREAM_TIMEOUT' })
    try {
      render(
        <MemoryRouter initialEntries={[`/${locale}/portal-preview/course?token=local-test`]}>
          <Routes><Route path="/:locale/portal-preview/:courseId" element={<PortalCoursePreviewPage />} /></Routes>
        </MemoryRouter>,
      )
      assert.ok(await screen.findByText(message))
      assert.equal(screen.queryByText(/UPSTREAM_TIMEOUT/), null)
    } finally { server.restore() }
  })
}

// Invalid as new course input. Exercise a defensive read of a future or
// unrecognised payload without extending the application's locale list.
test('a language outside the catalogue keeps its code instead of borrowing an English label', async () => {
  const server = installFakeServer()
  server.on('GET', '/api/backoffice/courses/course/portal-preview/content', {
    data: projection('version', ['en-GB', 'zh-CN', 'fr-FR']),
  })
  try {
    render(
      <MemoryRouter initialEntries={['/zh-CN/portal-preview/course?token=local-test']}>
        <Routes><Route path="/:locale/portal-preview/:courseId" element={<PortalCoursePreviewPage />} /></Routes>
      </MemoryRouter>,
    )
    assert.ok(await screen.findByText('英文 / 中文 / fr-FR'))
    assert.equal(screen.queryByText('英文 / 中文 / 英文'), null)
  } finally { server.restore() }
})

for (const source of ['draft', 'version'] as const) {
  test(`Portal-style ${source} binds inline media and authored exhibit cards to the previewed course`, async () => {
    const detail = projection(source, ['en-GB'])
    const text = {
      id: 'body', type: 'text',
      html: '<p>Before</p><img alt="Diagram" src="/api/backoffice/courses/course/media/diagram">' +
        '<div data-exhibit-card="ex-1"></div><img alt="Unrelated" src="/api/backoffice/courses/other/media/diagram"><p>After</p>',
      nodes: [
        { id: 'inline-diagram', type: 'image', title: 'Diagram', url: '/api/portal/v1/media/course/assets/diagram' },
        { id: 'ex-1', type: 'image', title: 'Sea & <sky>', description: 'Authored caption', url: '/api/portal/v1/media/course/assets/sky' },
      ],
    }
    const lesson = detail.sections[0].lessons[0]
    const server = installFakeServer()
    const localized = { ...lesson.mediaByLanguage['en-GB'], contents: [text] }
    server.on('GET', '/api/backoffice/courses/course/portal-preview/content', {
      data: { ...detail, sections: [{ id: 's', lessons: [{ ...lesson, mediaByLanguage: { 'en-GB': localized } }] }] },
    })
    try {
      const page = render(
        <MemoryRouter initialEntries={['/en-GB/portal-preview/course?token=local%2Bpreview']}>
          <Routes><Route path="/:locale/portal-preview/:courseId" element={<PortalCoursePreviewPage />} /></Routes>
        </MemoryRouter>,
      )
      await screen.findByText('Before')
      const prefix = '/api/backoffice/courses/course/portal-preview/media/'
      assert.equal(screen.getByAltText('Diagram').getAttribute('src'), prefix + 'diagram?token=local%2Bpreview')
      fireEvent.click(screen.getByRole('button', { name: 'Sea & <sky>' }))
      assert.equal(screen.getByAltText('Sea & <sky>').getAttribute('src'), prefix + 'sky?token=local%2Bpreview')
      assert.ok(screen.getByText('Authored caption'))
      assert.ok(screen.getByText('After'))
      assert.equal(page.container.querySelector('.coursePreviewRichText img[alt="Unrelated"][src]'), null)
    } finally { server.restore() }
  })
}
