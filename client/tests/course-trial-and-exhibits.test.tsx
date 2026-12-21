import './support/dom'

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, test } from 'node:test'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import type { CourseDetail, TrialSettings } from '../src/backoffice/contracts/course'
import { EmployeeContext } from '../src/backoffice/employeeSession'
import { CourseEditorPage } from '../src/backoffice/pages/CourseEditorPage'
import { ExhibitDrawer } from '../src/backoffice/pages/course-editor/ExhibitDrawer'
import { formatCourseIssue } from '../src/backoffice/lib/courseIssues'
import { employee, installFakeServer, type FakeServer } from './support/helpdesk-fake'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const baseDetail = JSON.parse(read('./fixtures/course-completeness-low3.detail.json')) as CourseDetail

beforeEach(() => {
  window.sessionStorage.clear()
})

afterEach(cleanup)

for (const locale of ['en-GB', 'zh-CN']) {
  test(`exhibit fields keep the full value and recover after a localized limit error (${locale})`, async () => {
    const server = installFakeServer()
    try {
      const lesson = baseDetail.lessons[0]
      const url = `/api/backoffice/courses/${baseDetail.id}/lessons/${lesson.id}/exhibits/map`
      server.on('GET', '/api/backoffice/courses/media-limits', { data: {} })
      server.on('PUT', url, { data: {} })
      let saved = false
      render(<MemoryRouter initialEntries={[`/${locale}/course`]}>
        <ExhibitDrawer locale={locale} courseId={baseDetail.id} lesson={lesson} learningLanguages={['en-GB', 'zh-CN']}
          exhibit={{ id: 'map', code: 'E001', type: 'IMAGE', media: {id: 'image'}, thumbnail: null, localized: {
            'en-GB': {title: 'Compass', description: 'Iron needle'},
            'zh-CN': {title: '指南针', description: '磁针'},
          } }}
          busy={false} setBusy={() => {}} onClose={() => {}} onNotice={() => {}} onSaved={async () => { saved = true }} />
      </MemoryRouter>)
      const en = locale === 'en-GB'
      const save = screen.getByRole('button', {name: en ? 'Save exhibit' : '保存展品'})
      for (const [name, max] of [
        [en ? 'Chinese · Title' : '中文 · 标题', 255],
        [en ? 'English · Description' : '英文 · 描述', 5000],
        [en ? 'Source' : '来源', 2000],
      ] as const) {
        const field = screen.getByRole('textbox', {name: new RegExp('^' + name)}) as HTMLInputElement
        const boundary = '图'.repeat(max - 2) + '🌱'
        for (const invalid of [boundary + 'x', 'a\u0001b']) {
          fireEvent.change(field, { target: { value: invalid } })
          fireEvent.click(save)
          const warning = screen.getByRole('alert').textContent || ''
          assert.ok(warning.includes(name), warning)
          assert.ok(warning.includes(invalid.length > max ? String(max) : en ? 'control' : '控制字符'), warning)
          assert.equal(field.value, invalid)
          assert.equal(server.callsTo('PUT', url).length, 0)
        }
        fireEvent.change(field, {target: { value: boundary }})
      }
      fireEvent.click(save)
      await waitFor(() => assert.equal(saved, true))
      assert.equal(server.callsTo('PUT', url).length, 1)
      const line = formatCourseIssue(locale, {
        field: 'exhibits[E001].sourceText', code: 'DELIVERY_TEXT_TOO_LONG', message: 'Limit (2000)',
        step: 'COURSE_CONTENT', lessonCode: 'L001',
      })
      for (const token of ['L001', 'E001', en ? 'Source' : '来源', '2000']) assert.ok(line.includes(token), line)
    } finally {
      server.restore()
    }
  })
}

function renderEditorWithTrial(detail: CourseDetail, trial: TrialSettings, locale = 'en-GB'): FakeServer {
  const server = installFakeServer()
  const id = detail.id
  server.on('GET', `/api/backoffice/courses/${id}`, { data: detail })
  server.on('GET', `/api/backoffice/courses/${id}/trial`, { data: trial })
  server.on('GET', `/api/backoffice/courses/${id}/versions`, { data: [] })
  server.on('GET', `/api/backoffice/courses/${id}/history`, { data: { items: [], total: 0, page: 1, pages: 1 } })
  server.on('GET', '/api/backoffice/courses/categories', { data: [] })
  render(
    <MemoryRouter initialEntries={[`/${locale}/course/${id}`]}>
      <EmployeeContext.Provider value={employee('ADMIN')}>
        <Routes>
          <Route path="/:locale/course/:courseId" element={<CourseEditorPage />} />
        </Routes>
      </EmployeeContext.Provider>
    </MemoryRouter>,
  )
  return server
}

test('BUG-0402: bilingual trial cut-offs enable Save immediately without blur, map canonical fields to defaultContentLanguage, and allow disabling trial', async () => {
  const detail: CourseDetail = structuredClone(baseDetail)
  detail.learningMode = 'VIDEO_AND_TEXT'
  detail.defaultContentLanguage = 'en-GB'
  detail.learningLanguages = ['en-GB', 'zh-CN']
  const lesson = detail.lessons[0]

  const trial: TrialSettings = {
    enabled: true,
    learningMode: 'VIDEO_AND_TEXT',
    learningLanguages: ['en-GB', 'zh-CN'],
    defaultContentLanguage: 'en-GB',
    rows: [
      {
        lessonId: lesson.id,
        code: lesson.code,
        index: 1,
        title: 'Lesson EN',
        videoDurationSeconds: 180,
        inTrial: true,
        videoCutoffSeconds: null,
        textCutoffLearningPointId: null,
        textCutoffCode: null,
        status: 'READY',
        learningPoints: [
          { id: 'tp-en-1', language: 'en-GB', code: 'T1', title: 'EN Point 1' },
          { id: 'tp-zh-1', language: 'zh-CN', code: 'T1', title: '中文学习点 1' },
        ],
        localizations: [
          { language: 'en-GB', title: 'Lesson EN', videoAssetId: 'v-en', videoDurationSeconds: 180 },
          { language: 'zh-CN', title: '中文课时', videoAssetId: 'v-zh', videoDurationSeconds: 600 },
        ],
        videoCutoffByLanguage: null,
        textCutoffByLanguage: null,
      },
    ],
  }

  const server = renderEditorWithTrial(detail, trial)
  try {
    fireEvent.click(await screen.findByTestId('course-tab-trial'))
    await screen.findByTestId('trial-root')

    // Switch top content language dropdown to zh-CN while defaultContentLanguage stays en-GB.
    fireEvent.change(screen.getByRole('combobox', { name: 'Content language' }), { target: { value: 'zh-CN' } })

    const saveBtn = () => screen.getByTestId('trial-save') as HTMLButtonElement
    assert.equal(saveBtn().disabled, true, 'Save is disabled until all learning languages have cut-offs')

    // EN cut-off (duration 3:00)
    fireEvent.click(screen.getByTestId('trial-lang-en-GB'))
    assert.match(screen.getByTestId('trial-table').textContent ?? '', /3:00/)
    const enVideoInput = document.querySelector<HTMLInputElement>('input[data-issue-field="trial.cutoff.video"]')!
    const enTextSelect = document.querySelector<HTMLSelectElement>('select[data-issue-field="trial.cutoff.text"]')!
    fireEvent.focus(enVideoInput)
    fireEvent.change(enVideoInput, { target: { value: '1:30' } })
    fireEvent.change(enTextSelect, { target: { value: 'tp-en-1' } })

    // Still disabled because zh-CN is not filled yet
    assert.equal(saveBtn().disabled, true)

    // Switch to ZH pill without blurring EN input; input resets cleanly and shows ZH duration 10:00
    fireEvent.click(screen.getByTestId('trial-lang-zh-CN'))
    assert.match(screen.getByTestId('trial-table').textContent ?? '', /10:00/)
    const zhVideoInput = document.querySelector<HTMLInputElement>('input[data-issue-field="trial.cutoff.video"]')!
    assert.equal(zhVideoInput.value, '', 'switching cutoff language does not carry over previous language text')
    const zhTextSelect = document.querySelector<HTMLSelectElement>('select[data-issue-field="trial.cutoff.text"]')!
    fireEvent.change(zhTextSelect, { target: { value: 'tp-zh-1' } })
    fireEvent.focus(zhVideoInput)
    fireEvent.change(zhVideoInput, { target: { value: '5:00' } })

    // Save MUST be enabled immediately on change (without requiring blur!)
    assert.equal(saveBtn().disabled, false)

    server.on('PUT', `/api/backoffice/courses/${detail.id}/trial`, { data: trial })
    fireEvent.click(saveBtn())
    await waitFor(() => assert.equal(server.callsTo('PUT', `/api/backoffice/courses/${detail.id}/trial`).length, 1))

    const sent = server.callsTo('PUT', `/api/backoffice/courses/${detail.id}/trial`)[0].body as {
      enabled: boolean
      rows: Array<{
        lessonId: string
        videoCutoffSeconds: number | null
        textCutoffLearningPointId: string | null
        videoCutoffByLanguage: Record<string, number | null>
        textCutoffByLanguage: Record<string, string | null>
      }>
    }
    assert.equal(sent.enabled, true)
    assert.equal(sent.rows[0].videoCutoffSeconds, 90, 'canonical videoCutoffSeconds belongs to defaultContentLanguage en-GB')
    assert.equal(sent.rows[0].textCutoffLearningPointId, 'tp-en-1', 'canonical textCutoffLearningPointId belongs to defaultContentLanguage en-GB')
    assert.deepEqual(sent.rows[0].videoCutoffByLanguage, { 'en-GB': 90, 'zh-CN': 300 })
    assert.deepEqual(sent.rows[0].textCutoffByLanguage, { 'en-GB': 'tp-en-1', 'zh-CN': 'tp-zh-1' })

    // Clear ZH cutoff so Save disables, then disable trial checkbox -> Save must re-enable!
    fireEvent.change(zhVideoInput, { target: { value: '' } })
    assert.equal(saveBtn().disabled, true)
    const trialCheckbox = screen.getByLabelText('Trial enabled') as HTMLInputElement
    fireEvent.click(trialCheckbox)
    assert.equal(saveBtn().disabled, false, 'disabling trial must never be blocked by missing cut-offs')
  } finally {
    server.restore()
  }
})

test('BUG-0400: image exhibit without thumbnail falls back to media preview, and failed exhibit creation shows error alert instead of success toast', async () => {
  const detail: CourseDetail = structuredClone(baseDetail)
  detail.lessons[0].exhibits = [
    {
      id: 'ex-img-1',
      code: 'E001',
      type: 'IMAGE',
      mediaAssetId: 'media-img-1',
      thumbnailAssetId: null,
      media: { id: 'media-img-1', kind: 'IMAGE', originalName: 'chart.png' },
      thumbnail: null,
      localized: { 'en-GB': { title: 'Chart', description: 'Desc' } },
    },
  ]

  const trial: TrialSettings = {
    enabled: false,
    learningMode: detail.learningMode,
    learningLanguages: detail.learningLanguages,
    defaultContentLanguage: detail.defaultContentLanguage,
    rows: [],
  }

  // Stub XMLHttpRequest for uploadFileWithProgress
  const OriginalXHR = globalThis.XMLHttpRequest
  class FakeXHR {
    status = 201
    statusText = 'Created'
    responseText = JSON.stringify({ success: true, data: { id: 'uploaded-img-2', kind: 'IMAGE', originalName: 'photo.png' }, message: '操作成功' })
    withCredentials = false
    timeout = 0
    upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null }
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    ontimeout: (() => void) | null = null
    onabort: (() => void) | null = null
    open() {}
    getResponseHeader() { return null }
    abort() {}
    send() {
      setTimeout(() => {
        this.onload?.()
      }, 0)
    }
  }
  Object.defineProperty(globalThis, 'XMLHttpRequest', {
    configurable: true,
    writable: true,
    value: FakeXHR,
  })

  const server = renderEditorWithTrial(detail, trial)
  try {
    fireEvent.click(await screen.findByTestId('course-tab-content'))
    const row = await screen.findByTestId('exhibit-row')
    const img = row.querySelector('img')
    assert.ok(img, 'IMAGE exhibit with null thumbnail must fall back to rendering media image')
    assert.equal(img?.getAttribute('src'), `/api/backoffice/courses/${detail.id}/media/media-img-1`)

    // Simulate POST /exhibits failing (e.g. 409 COURSE_STALE) after /media succeeded
    server.on('POST', `/api/backoffice/courses/${detail.id}/lessons/${detail.lessons[0].id}/exhibits`, {
      status: 409,
      error: 'COURSE_STALE',
    })
    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"][multiple]')!
    const file = new File([new Uint8Array([137, 80, 78, 71])], 'photo.png', { type: 'image/png' })
    fireEvent.change(fileInput, { target: { files: [file] } })

    const failure = await screen.findByTestId('course-failure')
    assert.equal(failure.getAttribute('data-stale'), 'true')
    const toast = await screen.findByTestId('course-toast')
    assert.match(toast.className, /isError/, 'failed exhibit upload must show error toast, never green success toast')

    const createdCalls = server.callsTo('POST', `/api/backoffice/courses/${detail.id}/lessons/${detail.lessons[0].id}/exhibits`)
    assert.equal(createdCalls.length, 1)
    assert.deepEqual(createdCalls[0].body, {
      type: 'IMAGE',
      mediaAssetId: 'uploaded-img-2',
      thumbnailAssetId: 'uploaded-img-2',
      localized: {},
    })
  } finally {
    Object.defineProperty(globalThis, 'XMLHttpRequest', {
      configurable: true,
      writable: true,
      value: OriginalXHR,
    })
    server.restore()
  }
})

for (const locale of ['zh-CN', 'en-GB'] as const) {
  test(`BUG-0422: ${locale} explains category access without a course price, including while adding a plan`, async (t) => {
    const server = renderEditorWithTrial({ ...baseDetail, plans: [] }, {
      enabled: false, learningMode: baseDetail.learningMode, rows: [],
    }, locale)
    t.after(server.restore)
    fireEvent.click(await screen.findByTestId('course-tab-trial'))
    const panel = await screen.findByTestId('trial-pricing')
    const empty = locale === 'zh-CN' ? '尚未设置单课价格' : 'No course price set'
    const coverage = locale === 'zh-CN' ? /没有有效单课价格.*上线.*所属分类套餐/ : /without a valid course price.*category plan.*published/i
    const entitlement = locale === 'zh-CN' ? /该分类的有效订阅/ : /active subscription to that category/i
    assert.match(panel.textContent ?? '', coverage)
    assert.match(panel.textContent ?? '', entitlement)
    assert.ok(panel.textContent?.includes(empty))
    fireEvent.click(screen.getByRole('button', { name: locale === 'zh-CN' ? '+ 添加套餐' : '+ Add plan' }))
    assert.ok(!panel.textContent?.includes(empty))
    assert.match(panel.textContent ?? '', coverage)
    assert.match(panel.textContent ?? '', entitlement)
    assert.equal(server.callsTo('PUT', `/api/backoffice/courses/${baseDetail.id}/plans`).length, 0)
  })
}

for (const locale of ['en-GB', 'zh-CN']) {
  test(`batch exhibit rows and issue labels use positions while references retain their IDs (${locale})`, async () => {
    const detail: CourseDetail = structuredClone(baseDetail)
    const lesson = detail.lessons[0]
    lesson.exhibits = ['E0101', 'E0102', 'E103', 'E104'].map((code, index) => ({
      id: 'record-' + index, code, sortOrder: [1,2,5,9][index], type: 'IMAGE', media: null,
      thumbnail: null, localized: {},
    }))
    detail.completeness.issues = [{
      step: 'COURSE_CONTENT', part: 'STUDY', lessonId: lesson.id, lessonCode: lesson.code,
      field: 'exhibits[E103].title', rowKey: 'E103', code: 'REQUIRED', message: 'Required',
    }]
    const server = renderEditorWithTrial(detail, {
      enabled: false, learningLanguages: detail.learningLanguages, learningMode: detail.learningMode,
      defaultContentLanguage: detail.defaultContentLanguage, rows: [],
    }, locale)
    try {
      fireEvent.click(await screen.findByTestId('course-tab-content'))
      const rows = await screen.findAllByTestId('exhibit-row')
      assert.deepEqual(rows.map(row => row.querySelector('[data-testid="exhibit-position"]')?.textContent), ['1', '2', '3', '4'])
      const row = rows[2]
      assert.equal(row.getAttribute('data-exhibit-code'), 'E103')
      assert.doesNotMatch(row.textContent ?? '', /E103/)
      const issue = formatCourseIssue(locale, detail.completeness.issues[0], { course: detail })
      assert.match(issue, /(?:Exhibit|展品) 3/)
      assert.match(row.textContent ?? '', locale === 'en-GB' ? /Exhibit 3.*[Tt]itle/ : /展品 3.*标题/)
      fireEvent.click(row.querySelector('[data-testid="exhibit-action"]')!)
      assert.equal((await screen.findByTestId('exhibit-current-position')).textContent, '3')
      // Only this explicitly labelled field exposes the stable package/HTML reference.
      assert.ok(screen.getByDisplayValue('E103'))
    } finally {
      server.restore()
    }
  })
}
