import { acceptStudy } from './support/study-fixture'
// X（用户现场，SIT）：课程包导入后手动补内容时，任何一次课程重载（上传展品、保存/删除展品……
// 都会走 onReload）都会把 CourseContentSection 里未保存的草稿重置成服务器快照。
// 用户步骤：Course Content → 输入学习文本 / 课时标题简介（不点底部 Save）→「+ Upload exhibits」
// → 文本被清空、lesson info 回退（before2 证据 x1/x4/x5）。根因是 L130-177 按对象引用同步草稿：
// GET 详情每次都返回新对象，draftSource.course !== course 恒成立，草稿全部 set 回服务器值。
// 这里锁住修复后的语义：
//   1) 重载不再吞掉未保存草稿（脏字段保留），未改动的字段仍跟随服务器；
//   2) 切换内容语言（= 课时身份变化）仍从服务器整份重新取草稿；
//   3) lesson info 填好并保存后，必填提示按服务器新快照刷新（Y 的良性路径，修复前后都应绿）。
import './support/dom'

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, test } from 'node:test'

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'

import type { CourseDetail, CourseIssue } from '../src/backoffice/contracts/course'
import { EmployeeContext } from '../src/backoffice/employeeSession'
import { LocaleSwitch } from '../src/backoffice/components/LocaleSwitch'
import { t } from '../src/backoffice/lib/i18n/messages'
import { CourseEditorPage } from '../src/backoffice/pages/CourseEditorPage'
import { employee, installFakeServer, type FakeServer } from './support/helpdesk-fake'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

/** 2026-11-20 从全新库抓的真实 GET /courses/:id 响应（完整双语课程，TEXT_ONLY，1 个课时）。 */
function fixture(): CourseDetail {
  return JSON.parse(read('./fixtures/course-completeness-low3.detail.json')) as CourseDetail
}

/** 导入后、还没手填学习内容的形态：两种语言的正文都是空的。 */
function importedShape(): CourseDetail {
  const detail = fixture()
  for (const lesson of detail.lessons) {
    for (const localization of lesson.localizations) localization.textHtml = null
  }
  return detail
}

type XhrRequest = { method: string; url: string }
let xhrRequests: XhrRequest[] = []

/** 「+ Upload exhibits」的单个文件上传走 XMLHttpRequest：立即成功，返回 media 资产。 */
function installFakeXhr(): () => void {
  const original = globalThis.XMLHttpRequest
  class FakeXhr {
    upload: { onprogress: ((event: ProgressEvent) => void) | null } = { onprogress: null }
    status = 200
    statusText = 'OK'
    responseText = JSON.stringify({
      success: true,
      data: { id: 'asset-1', kind: 'IMAGE', originalName: 'probe-exhibit.png' },
    })
    timeout = 0
    withCredentials = false
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    ontimeout: (() => void) | null = null
    onabort: (() => void) | null = null
    private method = ''
    private url = ''
    open(method: string, url: string) {
      this.method = method
      this.url = url
    }
    setRequestHeader() {}
    abort() {}
    send() {
      xhrRequests.push({ method: this.method, url: this.url })
      queueMicrotask(() => this.onload?.())
    }
  }
  Object.defineProperty(globalThis, 'XMLHttpRequest', { configurable: true, writable: true, value: FakeXhr })
  return () => {
    Object.defineProperty(globalThis, 'XMLHttpRequest', { configurable: true, writable: true, value: original })
  }
}

type EditorServer = {
  fake: FakeServer
  detailGets: () => number
  current: () => CourseDetail
  restore: () => void
}

/**
 * 真页面的假后端：GET 详情每次返回 structuredClone（和真 fetch 一样是新对象，正是重置块的触发条件）。
 * 写接口按服务器语义改内存里的 course，再让下一次 GET 带出来。
 */
function installEditorServer(initial: CourseDetail): EditorServer {
  const fake = installFakeServer()
  let current = structuredClone(initial)
  let gets = 0
  const id = initial.id
  const lessonId = initial.lessons[0].id

  fake.on('GET', `/api/backoffice/courses/${id}`, () => {
    gets += 1
    return { data: structuredClone(current) }
  })
  fake.on('GET', `/api/backoffice/courses/${id}/trial`, {
    data: { enabled: false, learningMode: initial.learningMode, learningLanguages: initial.learningLanguages, rows: [] },
  })
  fake.on('GET', `/api/backoffice/courses/${id}/versions`, { data: [] })
  fake.on('GET', `/api/backoffice/courses/${id}/history`, { data: { items: [], total: 0, page: 1, pages: 1 } })
  fake.on('GET', '/api/backoffice/courses/categories', { data: [] })
  fake.on('GET', '/api/backoffice/courses/media-limits', {
    data: { imageBytes: 20_000_000, videoBytes: 500_000_000, audioBytes: 10_000_000, pdfBytes: 20_000_000, modelBytes: 25_000_000, chunkSize: 5_000_000 },
  })
  fake.on('POST', `/api/backoffice/courses/${id}/lessons/${lessonId}/exhibits`, () => {
    current.lessons[0].exhibits.push({ id: 'exhibit-1', code: 'E001', type: 'IMAGE', media: null, thumbnail: null, localized: {} })
    return { data: {} }
  })
  fake.on('PUT', new RegExp(`^/api/backoffice/courses/${id}/lessons/${lessonId}/exhibits/`), { data: {} })
  fake.on('PUT', `/api/backoffice/courses/${id}/lessons/${lessonId}/study`, (call) => {
    const reply = acceptStudy(current, call)
    if (reply.data.accepted.descEn?.trim()) {
      // 服务器重算完整性：补上简介后，这条 REQUIRED 消失。
      current.completeness.issues = (current.completeness.issues ?? []).filter(
        (issue) => !(issue.step === 'COURSE_CONTENT' && issue.lessonId === lessonId && issue.field === 'description'),
      );
      const step = (current.completeness.steps.content.lessons ?? []).find((item) => item.lessonId === lessonId)
      if (step) {
        step.missing = []
        step.issues = []
        step.infoComplete = true
      }
    }
    return reply
  })

  return {
    fake,
    detailGets: () => gets,
    current: () => current,
    restore: () => fake.restore(),
  }
}

let restoreXhr: (() => void) | null = null
let server: EditorServer | null = null

beforeEach(() => {
  window.sessionStorage.clear()
  xhrRequests = []
  restoreXhr = installFakeXhr()
})

afterEach(() => {
  cleanup()
  restoreXhr?.()
  restoreXhr = null
  server?.restore()
  server = null
})

function renderEditor(detail: CourseDetail): EditorServer {
  server = installEditorServer(detail)
  render(
    <MemoryRouter initialEntries={[`/en-GB/course/${detail.id}`]}>
      <EmployeeContext.Provider value={employee('ADMIN')}>
        <Routes>
          <Route path="/:locale/course/:courseId" element={<CourseEditorPage />} />
        </Routes>
      </EmployeeContext.Provider>
    </MemoryRouter>,
  )
  return server
}

async function openContentTab() {
  const tab = await screen.findByRole('button', { name: /Course Content/ })
  fireEvent.click(tab)
  await screen.findByTestId('content-root')
}

function textEditor(): HTMLDivElement {
  const editor = document.querySelector<HTMLDivElement>('[contenteditable="true"]')
  assert.ok(editor, 'study text editor should be rendered')
  return editor
}

/** 在正文编辑器里输入（TextEditor 的 onInput 读 currentTarget.innerHTML）。 */
function typeStudyText(marker: string) {
  const editor = textEditor()
  editor.innerHTML = `<h1>${marker} Heading</h1><p>${marker} paragraph typed before saving anything.</p>`
  fireEvent.input(editor)
  return editor
}

/** 用户现场 X1 的动作：Exhibits 区「+ Upload exhibits」选一张图片。 */
function uploadExhibit(...names: string[]) {
  if (names.length === 0) names.push('probe-exhibit.png')
  const input = document.querySelector<HTMLInputElement>('input[type="file"][multiple]')
  assert.ok(input, 'batch exhibit upload input should be rendered')
  fireEvent.change(input, {
    target: { files: names.map(name => new File(['image-bytes'], name, { type: 'image/png' })) },
  })
}

test('Exhibit batch: a lost receipt followed by a stale draft offers manual recovery without replaying files', async () => {
  const detail = importedShape()
  detail.revision = 6
  const s = renderEditor(detail)
  await openContentTab()
  const path = `/api/backoffice/courses/${detail.id}/lessons/${detail.lessons[0].id}/exhibits`
  s.fake.on('POST', path, (call) => {
    const current = s.current()
    if (call.ifMatch !== `"r${current.revision}"`) return { status: 409, error: 'COURSE_STALE' }
    const code = current.revision === 6 ? 'E008' : 'E009'
    current.lessons[0].exhibits.push({ id: code, code, type: 'IMAGE', media: null, thumbnail: null, localized: {} })
    current.revision = current.revision! + 1
    if (code === 'E008') throw new TypeError('response lost after commit')
    return { data: {} }
  })
  const gets = s.detailGets()
  typeStudyText('unsaved-body')
  fireEvent.change(screen.getByTestId('lesson-title-en'), { target: { value: 'unsaved-title' } })
  fireEvent.change(screen.getByTestId('lesson-desc-en'), { target: { value: 'unsaved-description' } })

  uploadExhibit('H.png', 'I.png')
  const failure = await screen.findByTestId('course-failure')
  assert.match(failure.textContent!, /H\.png.*No response was received.*I\.png.*draft has changed/i)
  assert.equal(s.detailGets(), gets)
  assert.deepEqual(s.fake.callsTo('POST', path).map(c => c.ifMatch), ['"r6"', '"r6"'])
  const reload = failure.querySelector('button[data-testid="course-failure-reload"]')
  assert.ok(reload, 'the batch conflict should offer Reload inside the alert')
  assert.match(failure.textContent!, /Copy my text first/)
  assert.equal(screen.getAllByRole('button', { name: 'Reload' }).length, 2)

  fireEvent.click(reload)
  assert.equal((await screen.findByTestId('exhibit-row')).dataset.exhibitCode, 'E008')
  assert.equal(s.detailGets(), gets + 1)
  assert.equal(s.fake.callsTo('POST', path).length, 2)
  uploadExhibit('I.png')
  await waitFor(() => assert.equal(screen.getAllByTestId('exhibit-row').length, 2))
  assert.deepEqual(s.fake.callsTo('POST', path).map(c => c.ifMatch), ['"r6"', '"r6"', '"r7"'])
  assert.match(textEditor().textContent!, /unsaved-body/)
  assert.equal((screen.getByTestId('lesson-title-en') as HTMLInputElement).value, 'unsaved-title')
  assert.equal((screen.getByTestId('lesson-desc-en') as HTMLTextAreaElement).value, 'unsaved-description')
})

for (const stale of [true, false]) {
  test(`Exhibit batch: partial success and a final non-version 409 ${stale ? 'preserve earlier stale recovery' : 'do not suggest a stale draft'}`, async () => {
    const detail = importedShape()
    const s = renderEditor(detail)
    await openContentTab()
    const gets = s.detailGets()
    const path = `/api/backoffice/courses/${detail.id}/lessons/${detail.lessons[0].id}/exhibits`
    s.fake.on('POST', path, () => {
      const index = s.fake.callsTo('POST', path).length
      if (index === 1) {
        s.current().lessons[0].exhibits.push({ id: 'A', code: 'E001', type: 'IMAGE', media: null, thumbnail: null, localized: {} })
        return { data: {} }
      }
      if (index === 2 && !stale) throw new TypeError('network')
      return { status: 409, error: index === 2 ? 'COURSE_STALE' : 'EXHIBIT_IN_USE' }
    })
    uploadExhibit('A.png', 'B.png', 'C.png')
    const failure = await screen.findByTestId('course-failure')
    assert.match(failure.textContent!, /Uploaded 1\/3 exhibits.*B\.png.*C\.png.*still used/)
    assert.match(failure.textContent!, stale ? /draft has changed/i : /No response was received/)
    assert.equal(screen.getByTestId('exhibit-row').dataset.exhibitCode, 'E001')
    assert.equal(s.detailGets(), gets + 1)
    assert.equal(s.fake.callsTo('POST', path).length, 3)
    assert.equal(!!failure.querySelector('[data-testid="course-failure-reload"]'), stale)
  })
}

async function waitForReloadToApply() {
  await waitFor(() => {
    assert.ok((server?.detailGets() ?? 0) >= 2, 'the course should be reloaded after the exhibit action')
  })
}

test('X1/X5：未保存的学习文本和 lesson info 在上传展品触发的重载后不再消失（且展品已落库）', async () => {
  const detail = importedShape()
  renderEditor(detail)
  await openContentTab()

  const marker = 'PROBE-TEXT-DRAFT-20261123'
  typeStudyText(marker)
  const title = 'PROBE-TITLE-DRAFT-20261123'
  const description = 'PROBE-DESC-DRAFT-20261123'
  fireEvent.change(screen.getByTestId('lesson-title-en'), { target: { value: title } })
  fireEvent.change(screen.getByTestId('lesson-desc-en'), { target: { value: description } })

  uploadExhibit()
  await waitForReloadToApply()
  // 展品行出现 = 重载带回的新数据已经渲染；修复前编辑器在这一步已经被重置成服务器空文本。
  await screen.findByTestId('exhibit-row')

  assert.match(textEditor().innerHTML, new RegExp(marker), 'unsaved study text must survive the exhibit reload')
  assert.equal((screen.getByTestId('lesson-title-en') as HTMLInputElement).value, title)
  assert.equal((screen.getByTestId('lesson-desc-en') as HTMLTextAreaElement).value, description)
  // 未保存的内容仍然没有被偷偷保存——重载只是不再覆盖草稿。
  assert.equal(server!.current().lessons[0].exhibits.length, 1)
})

test('X4：在展品抽屉里保存展品触发的重载同样不吞未保存的学习文本', async () => {
  const detail = fixture()
  detail.lessons[0].exhibits.push({
    id: 'exhibit-1',
    code: 'E001',
    type: 'IMAGE',
    media: { id: 'media-1' },
    thumbnail: { id: 'thumb-1' },
    localized: {
      'en-GB': { title: 'Existing exhibit', description: 'Already complete.' },
      'zh-CN': { title: '已有展品', description: '已经补齐。' },
    },
  })
  for (const localization of detail.lessons[0].localizations) localization.textHtml = null
  renderEditor(detail)
  await openContentTab()

  const marker = 'PROBE-TEXT-DRAWER-20261123'
  typeStudyText(marker)

  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Save exhibit' }))
  await waitForReloadToApply()

  await waitFor(() => {
    assert.match(textEditor().innerHTML, new RegExp(marker), 'unsaved study text must survive the exhibit drawer reload')
  })
})

test('切换内容语言仍是身份变化：草稿从服务器整份重新取（不会把英文草稿带进中文）', async () => {
  const detail = fixture()
  renderEditor(detail)
  await openContentTab()

  const marker = 'PROBE-TEXT-EN-ONLY-20261123'
  typeStudyText(marker)

  const language = screen.getByRole('combobox', { name: 'Content language' })
  assert.ok(language, 'top content language selector should be rendered for a bilingual course')
  fireEvent.change(language, { target: { value: 'zh-CN' } })

  await waitFor(() => {
    assert.match(textEditor().innerHTML, /贝塔标题/, 'Chinese draft should come from the server snapshot')
  })
  assert.doesNotMatch(textEditor().innerHTML, new RegExp(marker))
})

test('保存中文学习与探索后保留尚未保存的英文正文草稿', async () => {
  const detail = fixture()
  const lessonId = detail.lessons[0].id
  detail.learningMode = 'VIDEO_AND_TEXT'
  for (const localization of detail.lessons[0].localizations) {
    localization.video = { id: `video-${localization.language}`, originalName: 'synthetic.mp4', size: 1200, mimeType: 'video/mp4' }
    localization.videoAssetId = `video-${localization.language}`
    localization.videoDurationSeconds = 600
  }
  detail.lessons[0].learningPoints.push({ id: 'english-video-lp', lessonId, language: 'en-GB', code: 'V1', title: 'Original English video point', source: 'VIDEO', timeSeconds: 17, sortOrder: 0 })
  renderEditor(detail)
  await openContentTab()

  const englishMarker = 'UNSAVED-ENGLISH-BODY-20261201'
  const englishVideoMarker = 'UNSAVED-ENGLISH-VIDEO-LP-20261201'
  fireEvent.change(screen.getByTestId('point-title'), { target: { value: englishVideoMarker } })
  fireEvent.click(screen.getByRole('button', { name: 'Text' }))
  typeStudyText(englishMarker)
  await new Promise((resolve) => setTimeout(resolve, 600))

  fireEvent.change(screen.getByRole('combobox', { name: 'Content language' }), { target: { value: 'zh-CN' } })
  await waitFor(() => assert.match(textEditor().innerHTML, /贝塔标题/))
  const chineseMarker = 'SAVED-CHINESE-BODY-20261201'
  typeStudyText(chineseMarker)
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitForReloadToApply()

  assert.match(server!.current().lessons[0].localizations.find((row) => row.language === 'zh-CN')?.textHtml ?? '', new RegExp(chineseMarker))
  assert.doesNotMatch(server!.current().lessons[0].localizations.find((row) => row.language === 'en-GB')?.textHtml ?? '', new RegExp(englishMarker))
  const lessonPuts = server!.fake.callsTo('PUT', `/api/backoffice/courses/${detail.id}/lessons/${lessonId}/study`)
  assert.equal(lessonPuts.length, 1)
  assert.ok(lessonPuts.some((call) => (call.body as { language?: string; textHtml?: string }).language === 'zh-CN' && (call.body as { patch: {textHtml?: string} }).patch.textHtml?.includes(chineseMarker)))

  fireEvent.change(screen.getByRole('combobox', { name: 'Content language' }), { target: { value: 'en-GB' } })
  await waitFor(() => assert.match(textEditor().innerHTML, new RegExp(englishMarker)))
  assert.doesNotMatch(textEditor().innerHTML, new RegExp(chineseMarker))
  fireEvent.click(screen.getByRole('button', { name: 'Video' }))
  await waitFor(() => assert.equal((screen.getByTestId('point-title') as HTMLInputElement).value, englishVideoMarker))
})

test('Y 的良性路径：lesson info 填好并保存后，服务器重算的必填提示随之消失（英文简介）', async () => {
  const detail = fixture()
  const lesson = detail.lessons[0]
  const lessonId = lesson.id
  const localizations = lesson.localizations
  const en = localizations.find((item) => item.language === 'en-GB')!
  en.description = ''
  detail.completeness.issues = [
    {
      code: 'REQUIRED',
      step: 'COURSE_CONTENT',
      part: 'LESSON_INFO',
      lessonId,
      lessonCode: lesson.code,
      lessonPosition: 1,
      language: 'en-GB',
      field: 'description',
      message: 'Required',
    } satisfies CourseIssue,
  ]
  renderEditor(detail)
  await openContentTab()

  await screen.findByTestId('lesson-desc-en')
  await waitFor(() => {
    assert.equal(screen.getAllByTestId('field-issue').length, 1, 'English description should show the server Required hint')
  })

  fireEvent.change(screen.getByTestId('lesson-desc-en'), { target: { value: 'PROBE-DESC-SAVED-20261123' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitForReloadToApply()

  // 保存序列确实把双语课时信息发给了服务器。
  const lessonPuts = server!.fake.callsTo('PUT', `/api/backoffice/courses/${detail.id}/lessons/${lessonId}/study`)
  assert.equal(lessonPuts.length, 1)
  assert.ok(lessonPuts.some((call) => (call.body as {patch: { descEn?: string }}).patch.descEn === 'PROBE-DESC-SAVED-20261123'))
  // 保存后按服务器新快照刷新：必填提示消失，输入值保留。
  await waitFor(() => {
    assert.equal(screen.queryAllByTestId('field-issue').length, 0, 'Required should clear after save + reload')
  })
  assert.equal((screen.getByTestId('lesson-desc-en') as HTMLTextAreaElement).value, 'PROBE-DESC-SAVED-20261123')
})

test('Bug 6: 切换语言保留未保存的共享字段（标题/简介/阅读），同时各语言正文互不覆盖', async () => {
  const detail = fixture()
  renderEditor(detail)
  await openContentTab()

  fireEvent.change(screen.getByTestId('lesson-title-en'), { target: { value: 'SHARED-TITLE-EN' } })
  fireEvent.change(screen.getByTestId('lesson-desc-zh'), { target: { value: 'SHARED-DESC-ZH' } })
  fireEvent.change(screen.getByTestId('reading-title'), { target: { value: 'SHARED-BOOK-TITLE' } })

  fireEvent.change(screen.getByRole('combobox', { name: 'Content language' }), { target: { value: 'zh-CN' } })

  await waitFor(() => {
    assert.match(textEditor().innerHTML, /贝塔标题/)
  })
  assert.equal((screen.getByTestId('lesson-title-en') as HTMLInputElement).value, 'SHARED-TITLE-EN')
  assert.equal((screen.getByTestId('lesson-desc-zh') as HTMLTextAreaElement).value, 'SHARED-DESC-ZH')
  assert.equal((screen.getByTestId('reading-title') as HTMLInputElement).value, 'SHARED-BOOK-TITLE')
})

test('Bug 6: 在 zh-CN 保存后同步共享字段到 en-GB 草稿；若 en-GB 变回 clean 则清理记录', async () => {
  const detail = fixture()
  const lessonId = detail.lessons[0].id
  const enKey = `lg.bo.course-editor.draft.v1:${detail.id}:study:${lessonId}:en-GB`
  renderEditor(detail)
  await openContentTab()

  // Scenario A: only shared field edited in en-GB, then switched to zh-CN and saved -> en-GB draft removed
  fireEvent.change(screen.getByTestId('lesson-title-en'), { target: { value: 'SHARED-ONLY-TITLE' } })
  fireEvent.change(screen.getByRole('combobox', { name: 'Content language' }), { target: { value: 'zh-CN' } })
  await waitFor(() => assert.ok(window.sessionStorage.getItem(enKey)))

  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitForReloadToApply()
  await waitFor(() => assert.equal(window.sessionStorage.getItem(enKey), null, 'clean other-language draft should be removed after shared save'))

  // Scenario B: shared + language-specific edited in en-GB, switched to zh-CN and saved -> en-GB keeps textHtml and syncs shared base/draft
  fireEvent.change(screen.getByRole('combobox', { name: 'Content language' }), { target: { value: 'en-GB' } })
  await waitFor(() => assert.match(textEditor().innerHTML, /Alpha heading/))
  typeStudyText('UNSAVED-EN-ONLY')
  fireEvent.change(screen.getByTestId('lesson-title-en'), { target: { value: 'SHARED-AND-LOCAL-TITLE' } })

  fireEvent.change(screen.getByRole('combobox', { name: 'Content language' }), { target: { value: 'zh-CN' } })
  await waitFor(() => assert.match(textEditor().innerHTML, /贝塔标题/))
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => assert.ok(server!.detailGets() >= 3))

  const stored = JSON.parse(window.sessionStorage.getItem(enKey)!)
  assert.equal(stored.base.titleEn, 'SHARED-AND-LOCAL-TITLE')
  assert.equal(stored.draft.titleEn, 'SHARED-AND-LOCAL-TITLE')
  assert.match(stored.draft.textHtml, /UNSAVED-EN-ONLY/)
})

test('Bug 6: 仅修改共享字段切换语言时不误报其他语言有未保存草稿；修改当前语言正文后才提示', async () => {
  const detail = fixture()
  renderEditor(detail)
  await openContentTab()

  fireEvent.change(screen.getByTestId('lesson-title-zh'), { target: { value: 'SHARED-ONLY-TITLE-ZH' } })
  fireEvent.change(screen.getByRole('combobox', { name: 'Content language' }), { target: { value: 'zh-CN' } })
  await waitFor(() => assert.match(textEditor().innerHTML, /贝塔标题/))
  assert.equal((screen.getByTestId('lesson-title-zh') as HTMLInputElement).value, 'SHARED-ONLY-TITLE-ZH')

  // Allow any queued autosave flush effects to settle before checking absent indicators
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(Boolean(screen.queryByTestId('study-lang-dirty-en-GB')), false)
  assert.equal(Boolean(screen.queryByTestId('content-other-draft-note')), false)

  fireEvent.change(screen.getByRole('combobox', { name: 'Content language' }), { target: { value: 'en-GB' } })
  await waitFor(() => assert.match(textEditor().innerHTML, /Alpha heading/))
  typeStudyText('EN-SPECIFIC-BODY')

  fireEvent.change(screen.getByRole('combobox', { name: 'Content language' }), { target: { value: 'zh-CN' } })
  await waitFor(() => assert.match(textEditor().innerHTML, /贝塔标题/))
  await screen.findByTestId('study-lang-dirty-en-GB')
  await screen.findByTestId('content-other-draft-note')
})


function CurrentLocation() {
  const { pathname, search, hash } = useLocation()
  return <output data-testid="locale-location">{pathname + search + hash}</output>
}

test('the header switches UI language without leaving the chosen lesson or losing its unsaved draft', async () => {
  const detail = fixture()
  const coursePath = `/course/${detail.id}`
  const target = `?tab=content&lessonId=${detail.lessons[0].id}&section=study%20notes&tag=a&tag=b#lesson-outline`
  server = installEditorServer(detail)
  server.fake.on('POST', '/api/preferences/locale', { data: {} })
  render(
    <MemoryRouter initialEntries={[`/en-GB${coursePath}${target}`]}>
      <EmployeeContext.Provider value={employee('ADMIN')}>
        <Routes>
          <Route path="/:locale/course/:courseId" element={<><LocaleSwitch persist /><CurrentLocation /><CourseEditorPage /></>} />
        </Routes>
      </EmployeeContext.Provider>
    </MemoryRouter>,
  )
  await screen.findByTestId('content-root')
  typeStudyText('Unsubmitted chapter')
  for (const [from, to] of [['en-GB', 'zh-CN'], ['zh-CN', 'en-GB']] as const) {
    fireEvent.click(screen.getByRole('button', { name: t(from, 'shell.switchLanguage') }))
    await waitFor(() => assert.equal(screen.getByTestId('locale-location').textContent, `/${to}${coursePath}${target}`))
    await screen.findByTestId('content-root')
    assert.match(textEditor().innerHTML, /Unsubmitted chapter/)
  }
  assert.deepEqual(server.fake.callsTo('POST', '/api/preferences/locale').map(call => call.body), [
    { locale: 'zh-CN' }, { locale: 'en-GB' },
  ])
  assert.equal(server.fake.calls.filter(call => call.path.startsWith('/api/backoffice/courses') && call.method !== 'GET').length, 0)
})

test('the sign-in header switches locale without adding URL parameters or writing preferences', async () => {
  const fake = installFakeServer()
  try {
    render(
      <MemoryRouter initialEntries={['/zh-CN/sign-in']}>
        <Routes>
          <Route path="/:locale/sign-in" element={<><LocaleSwitch persist={false} /><CurrentLocation /></>} />
        </Routes>
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByRole('button', { name: t('zh-CN', 'shell.switchLanguage') }))
    await waitFor(() => assert.equal(screen.getByTestId('locale-location').textContent, '/en-GB/sign-in'))
    assert.equal(fake.callsTo('POST', '/api/preferences/locale').length, 0)
  } finally {
    fake.restore()
  }
})

for (const action of ['lesson', 'language', 'edit', 'unchanged'] as const) {
  test(`Word conversion only applies to its original unchanged draft after ${action}`, async () => {
    const detail = fixture()
    const second = structuredClone(detail.lessons[0])
    second.id = 'second'
    second.code = 'L002'
    second.sortOrder = 2
    for (const loc of second.localizations) {
      loc.lessonId = second.id
      loc.title = 'Second lesson'
      loc.textHtml = '<p>Other draft</p>'
    }
    detail.lessons.push(second)
    const editor = renderEditor(detail)
    const upload = Promise.withResolvers<{ data: { html: string } }>()
    const path = `/api/backoffice/courses/${detail.id}/docx`
    editor.fake.on('POST', path, () => upload.promise)
    await openContentTab()
    const input = document.querySelector<HTMLInputElement>('input[accept=".docx"]')!
    fireEvent.change(input, { target: { files: [new File(['word'], 'sample.docx')] } })
    await waitFor(() => assert.ok(input.disabled))
    if (action === 'lesson') fireEvent.click(screen.getByRole('button', { name: /Second lesson/ }))
    if (action === 'language') fireEvent.change(screen.getByRole('combobox', { name: 'Content language' }), { target: { value: 'zh-CN' } })
    if (action === 'edit') typeStudyText('Newer changes')
    const expected = { lesson: 'Other draft', language: '贝塔标题', edit: 'Newer changes', unchanged: 'Converted Word' }[action]
    if (action !== 'unchanged') await waitFor(() => assert.ok(textEditor().textContent?.includes(expected)))
    await act(async () => { upload.resolve({ data: { html: '<p>Converted Word</p>' } }) })
    await waitFor(() => assert.equal(document.querySelector<HTMLInputElement>('input[accept=".docx"]')?.disabled, false))
    assert.ok(textEditor().textContent?.includes(expected), textEditor().innerHTML)
  })
}
