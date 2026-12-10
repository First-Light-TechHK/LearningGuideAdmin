import './support/dom'

import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { PortalCoursePreviewPage } from '../src/backoffice/pages/PortalCoursePreviewPage'
import { installFakeServer } from './support/helpdesk-fake'

afterEach(cleanup)

const englishVideo = '/api/portal/v1/media/course/assets/english'
const chineseVideo = '/api/portal/v1/media/course/assets/chinese'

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
      } finally { server.restore() }
    })
  }
}
