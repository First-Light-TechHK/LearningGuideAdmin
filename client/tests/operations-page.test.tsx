import './support/dom'

import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { OperationsPage } from '../src/backoffice/pages/OperationsPage'
import { installFakeServer, type FakeServer } from './support/helpdesk-fake'

let fake: FakeServer | null = null

afterEach(() => {
  cleanup()
  fake?.restore()
  fake = null
})

test('publishing an empty Popular Courses list explains OPERATIONS_INVALID in Chinese instead of INTERNAL_ERROR', async () => {
  fake = installFakeServer()
  fake.on('GET', '/api/backoffice/operations/popular-courses', {
    data: { items: [], publishedAt: null, publishedBy: null },
  })
  fake.on('GET', '/api/backoffice/operations/discovery-banner', {
    data: { enabled: false, courseId: null, localized: null, publishedAt: null, publishedBy: null, invalid: false, course: null },
  })
  fake.on('GET', '/api/backoffice/courses', {
    data: {
      courses: [],
      total: 0,
      page: 1,
      pages: 1,
      counts: { total: 0, draft: 0, published: 0, online: 0, hidden: 0, offline: 0, notPublished: 0 },
    },
  })
  fake.on('POST', '/api/backoffice/operations/publish', () => new Response(
    JSON.stringify({
      success: false,
      data: null,
      error: { code: 'OPERATIONS_INVALID', message: 'Popular Courses must contain 1–6 courses before publishing.' },
    }),
    { status: 409, headers: { 'content-type': 'application/json' } },
  ))

  render(
    <MemoryRouter initialEntries={['/zh-CN/operations']}>
      <Routes>
        <Route path="/:locale/operations" element={<OperationsPage />} />
      </Routes>
    </MemoryRouter>,
  )

  await screen.findByText('尚未配置。')
  fireEvent.click(screen.getByRole('button', { name: '发布' }))

  const status = await screen.findByRole('status')
  await waitFor(() => {
    assert.match(status.textContent ?? '', /^发布失败[:：]\s*运营位还不能发布/)
  })
  const notice = status.textContent ?? ''
  assert.match(notice, /OPERATIONS_INVALID/)
  assert.match(notice, /HTTP 409/)
  assert.doesNotMatch(notice, /INTERNAL_ERROR/)
  assert.doesNotMatch(notice, /Popular Courses must contain/)
  assert.match(status.style.background, /#FDECEC|rgb\(253,\s*236,\s*236\)/i)
})
