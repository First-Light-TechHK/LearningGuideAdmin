import './support/dom'

import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { EmployeeContext } from '../src/backoffice/employeeSession'
import { CourseManagementPage } from '../src/backoffice/pages/CourseManagementPage'
import { employee, installFakeServer } from './support/helpdesk-fake'

beforeEach(() => {
  window.sessionStorage.clear()
})

afterEach(cleanup)

const sampleCourses = [
  {
    id: 'c-online',
    code: 'SCI001',
    slug: 'modeling-life',
    title: 'Modeling life',
    subtitle: null,
    category: { id: 'cat-1', name: 'Science' },
    learningMode: 'VIDEO_AND_TEXT',
    learningLanguages: ['en-GB'],
    lessonCount: 2,
    lifecycleStatus: 'LIVE',
    liveStatus: 'ONLINE',
    liveVersionId: 'v-1',
    liveVersionLabel: '1.2',
    liveVersionWentLiveAt: '2026-12-02T00:00:00.000Z',
    hasDraft: false,
    trialEnabled: true,
    published: true,
    updatedAt: '2026-12-02T08:00:00.000Z',
  },
  {
    id: 'c-draft',
    code: 'C013',
    slug: 'test-template-import',
    title: 'Test Template Import',
    subtitle: null,
    category: { id: 'cat-1', name: 'Science' },
    learningMode: 'VIDEO_AND_TEXT',
    learningLanguages: ['zh-CN', 'en-GB'],
    lessonCount: 1,
    lifecycleStatus: 'WORKING',
    liveStatus: 'HIDDEN',
    liveVersionId: null,
    liveVersionLabel: null,
    liveVersionWentLiveAt: null,
    hasDraft: true,
    trialEnabled: false,
    published: false,
    updatedAt: '2026-12-02T07:00:00.000Z',
  },
]

test('ADMIN can delete a course from Course Overview Actions menu with confirmation and Online warning', async () => {
  let courses = [...sampleCourses]
  const server = installFakeServer()
  server.on('GET', '/api/backoffice/courses', () => ({
    data: { courses, total: courses.length, page: 1, pageSize: 20, pages: 1 },
  }))
  server.on('GET', '/api/backoffice/courses/categories', { data: [{ id: 'cat-1', name: 'Science' }] })
  server.on('DELETE', '/api/backoffice/courses/c-online', () => {
    courses = courses.filter((item) => item.id !== 'c-online')
    return { data: { deleted: true, id: 'c-online', code: 'SCI001', archivedAt: '2026-12-02T09:00:00.000Z' } }
  })

  try {
    render(
      <MemoryRouter initialEntries={['/zh-CN/course']}>
        <EmployeeContext.Provider value={employee('ADMIN')}>
          <Routes>
            <Route path="/:locale/course" element={<CourseManagementPage />} />
          </Routes>
        </EmployeeContext.Provider>
      </MemoryRouter>,
    )

    const actionsBtn = await screen.findByTestId('course-actions-c-online')
    fireEvent.click(actionsBtn)

    const deleteItem = screen.getByTestId('course-delete-c-online')
    assert.equal(deleteItem.textContent?.trim(), '删除')
    fireEvent.click(deleteItem)

    assert.ok(await screen.findByTestId('delete-course-online-warning'), 'Online course shows online warning banner')

    fireEvent.click(screen.getByTestId('confirm-delete-course'))

    await waitFor(() => {
      assert.equal(server.callsTo('DELETE', '/api/backoffice/courses/c-online').length, 1)
    })
    await waitFor(() => {
      assert.equal(screen.queryByTestId('course-actions-c-online'), null, 'Deleted course disappears after reload')
    })
    assert.ok(screen.getByTestId('course-actions-c-draft'), 'Remaining course stays visible')
  } finally {
    server.restore()
  }
})

test('COURSE_CREATOR without DELETE permission does not see Delete in Course Overview Actions menu', async () => {
  const server = installFakeServer()
  server.on('GET', '/api/backoffice/courses', {
    data: { courses: sampleCourses, total: 2, page: 1, pageSize: 20, pages: 1 },
  })
  server.on('GET', '/api/backoffice/courses/categories', { data: [{ id: 'cat-1', name: 'Science' }] })

  try {
    render(
      <MemoryRouter initialEntries={['/zh-CN/course']}>
        <EmployeeContext.Provider value={employee('COURSE_CREATOR')}>
          <Routes>
            <Route path="/:locale/course" element={<CourseManagementPage />} />
          </Routes>
        </EmployeeContext.Provider>
      </MemoryRouter>,
    )

    fireEvent.click(await screen.findByTestId('course-actions-c-draft'))
    assert.ok(screen.getByTestId('course-actions-menu-c-draft'))
    assert.equal(screen.queryByTestId('course-delete-c-draft'), null)
  } finally {
    server.restore()
  }
})
