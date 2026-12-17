import './support/dom'

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, test } from 'node:test'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import type { CourseDetail } from '../src/backoffice/contracts/course'
import { EmployeeContext } from '../src/backoffice/employeeSession'
import { CourseEditorPage } from '../src/backoffice/pages/CourseEditorPage'
import { employee, installFakeServer } from './support/helpdesk-fake'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const baseDetail = JSON.parse(read('./fixtures/course-completeness-low3.detail.json')) as CourseDetail

beforeEach(() => {
  window.sessionStorage.clear()
})

afterEach(cleanup)

test('Recommended reading card provides an inline Import button next to Download template and exposes template download in the modal', async () => {
  const detail: CourseDetail = structuredClone(baseDetail)
  const id = detail.id
  const server = installFakeServer()
  server.on('GET', `/api/backoffice/courses/${id}`, { data: detail })
  server.on('GET', `/api/backoffice/courses/${id}/versions`, { data: [] })
  server.on('GET', `/api/backoffice/courses/${id}/history`, { data: { items: [], total: 0, page: 1, pages: 1 } })
  server.on('GET', '/api/backoffice/courses/categories', { data: [] })
  server.on('POST', `/api/backoffice/courses/${id}/readings/import`, {
    data: { rowsRead: 1, added: 1, byLesson: [{ lessonCode: detail.lessons[0].code, added: 1 }], errors: [] },
  })

  try {
    render(
      <MemoryRouter initialEntries={[`/zh-CN/course/${id}`]}>
        <EmployeeContext.Provider value={employee('ADMIN')}>
          <Routes>
            <Route path="/:locale/course/:courseId" element={<CourseEditorPage />} />
          </Routes>
        </EmployeeContext.Provider>
      </MemoryRouter>,
    )

    fireEvent.click(await screen.findByTestId('course-tab-content'))
    const templateLink = (await screen.findByTestId('readings-template')) as HTMLAnchorElement
    const importBtn = screen.getByTestId('readings-import-open')

    assert.equal(templateLink.parentElement, importBtn.parentElement, 'Import button sits beside Download template')
    assert.equal(templateLink.getAttribute('href'), `/api/backoffice/courses/${id}/readings/template`)

    fireEvent.click(importBtn)

    const modalTemplateLink = (await screen.findByTestId('readings-modal-template')) as HTMLAnchorElement
    assert.equal(modalTemplateLink.getAttribute('href'), `/api/backoffice/courses/${id}/readings/template`)
    assert.match(document.body.textContent ?? '', /课时 ID/)

    assert.match(document.querySelector('.modalBackdrop')?.textContent ?? '', /第 3 列 Type/)
    const fileInput = document.querySelector<HTMLInputElement>('.modalBackdrop input[type="file"]')!
    assert.ok(fileInput, 'import modal should contain a file input')
    const file = new File(['Course ID,Lesson ID,Type,Title,Author,Why we recommend it\n'], 'readings.csv', {
      type: 'text/csv',
    })
    fireEvent.change(fileInput, { target: { files: [file] } })

    const submitBtn = document.querySelector<HTMLButtonElement>('.modalBackdrop button:not([disabled])')!
    const modalButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.modalBackdrop button'))
    const confirmImportBtn = modalButtons.find((btn) => btn.textContent?.trim() === '导入') ?? submitBtn
    fireEvent.click(confirmImportBtn)

    await waitFor(() => {
      assert.equal(server.callsTo('POST', `/api/backoffice/courses/${id}/readings/import`).length, 1)
    })
    assert.ok(await screen.findByTestId('reading-import-summary'))
  } finally {
    server.restore()
  }
})
