// B1：课程包分块导入 complete 后作业仍在 VALIDATING（阶段 PACKAGE_QUEUED），
// 前端必须继续轮询 GET /import/:jobId 到 AWAITING_CONFIRM / FAILED / CANCELLED：
// 课程列表弹窗在 VALIDATING 不出现确认按钮，失败显示错误并可取消；
// 版本页「导入课程包」必须先轮询到 AWAITING_CONFIRM 再 POST confirm（否则 409）。
import './support/dom'

import assert from 'node:assert/strict'
import { afterEach, beforeEach, mock, test } from 'node:test'

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { act } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { EmployeeContext } from '../src/backoffice/employeeSession'
import type { ApiFailure } from '../src/backoffice/lib/api'
import { rememberAccountFeatures } from '../src/backoffice/lib/capabilities'
import { IMPORT_POLL_INTERVAL_MS, uploadCoursePackage } from '../src/backoffice/lib/packageUpload'
import { CourseManagementPage } from '../src/backoffice/pages/CourseManagementPage'
import { CourseVersionsSection } from '../src/backoffice/pages/course-editor/CourseVersionsSection'
import { FailureProvider } from '../src/backoffice/pages/course-editor/feedback'
import { absent, employee, installFakeServer, type FakeServer } from './support/helpdesk-fake'

const VALIDATING_JOB = {
  jobId: 'job-1',
  status: 'VALIDATING',
  stage: 'PACKAGE_QUEUED',
  progress: 88,
  error: null,
  courseId: null,
  package: null,
  conflict: null,
  report: { errors: [], warnings: [] },
}

const AWAITING_JOB = {
  ...VALIDATING_JOB,
  status: 'AWAITING_CONFIRM',
  stage: 'VALIDATING',
  progress: 100,
}

const FAILED_JOB = {
  ...VALIDATING_JOB,
  status: 'FAILED',
  progress: 100,
  error: 'Missing video file lesson-2/video.mp4',
}

const COURSE = {
  id: 'c1',
  code: 'C1',
  hasDraft: true,
  liveStatus: 'ONLINE',
  learningLanguages: ['en-GB'],
  defaultContentLanguage: 'en-GB',
  localizations: [],
  lessons: [],
  completeness: {
    completedSteps: 3,
    canPublish: true,
    publishBlockerCodes: [],
    incompleteLessons: [],
    steps: {
      courseInformation: { complete: true, missing: [] },
      content: { complete: true, missing: [] },
      trial: { complete: true, missing: [] },
    },
  },
} as never

/** 201 MB（> PACKAGE_DIRECT_UPLOAD_BYTES）：走分块会话；底层字节很小，status 只由 server 回包决定。 */
function bigPackageFile(): File {
  const file = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], 'big-course.lgcourse.zip')
  Object.defineProperty(file, 'size', { value: 201 * 1024 * 1024 })
  return file
}

type XhrRequest = { method: string; url: string }
let xhrRequests: XhrRequest[] = []

/** uploadFileWithProgress 走 XMLHttpRequest：每块立即成功，测试只关心编排顺序。 */
function installFakeXhr(): () => void {
  const original = globalThis.XMLHttpRequest
  class FakeXhr {
    upload: { onprogress: ((event: ProgressEvent) => void) | null } = { onprogress: null }
    status = 200
    statusText = 'OK'
    responseText = JSON.stringify({ success: true, data: { jobId: 'job-1', progress: 100 } })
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

/** mock 定时器下把 fetch/React 的微任务与 0ms 任务都排干（React scheduler 走 MessageChannel→setTimeout(0)）。 */
async function settle(rounds = 24): Promise<void> {
  await act(async () => {
    for (let i = 0; i < rounds; i += 1) {
      mock.timers.tick(0)
      await new Promise((resolve) => setImmediate(resolve))
    }
  })
}

/** 走完一个 1.5s 轮询等待。 */
async function nextPoll(): Promise<void> {
  await act(async () => {
    mock.timers.tick(IMPORT_POLL_INTERVAL_MS)
  })
  await settle()
}

let restoreXhr: (() => void) | null = null
let server: FakeServer | null = null

beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout'] })
  rememberAccountFeatures(null)
  xhrRequests = []
  restoreXhr = installFakeXhr()
})

afterEach(() => {
  cleanup()
  mock.timers.reset()
  restoreXhr?.()
  restoreXhr = null
  server?.restore()
  server = null
  rememberAccountFeatures(null)
})

function fakeServer(): FakeServer {
  server = installFakeServer()
  server.on('GET', '/api/backoffice/courses', {
    data: { courses: [], page: 1, pageSize: 20, pages: 0, total: 0 },
  })
  server.on('GET', '/api/backoffice/courses/categories', { data: [] })
  server.on('POST', '/api/backoffice/courses/import/package/session', {
    data: { jobId: 'job-1', chunkSize: 201 * 1024 * 1024 },
  })
  return server
}

function renderCourseManagement(locale = 'en-GB', role: Parameters<typeof employee>[0] = 'ADMIN') {
  return render(
    <MemoryRouter initialEntries={[`/${locale}/course`]}>
      <Routes>
        <Route
          path="/:locale/course"
          element={
            <EmployeeContext.Provider value={employee(role)}>
              <CourseManagementPage />
            </EmployeeContext.Provider>
          }
        />
        <Route path="/:locale/course/:courseId" element={<div data-testid="original-course" />} />
      </Routes>
    </MemoryRouter>,
  )
}

function choosePackageFile(file: File, chinese = false) {
  fireEvent.click(screen.getByRole('button', { name: chinese ? /^导入/ : /^Import/ }))
  fireEvent.click(screen.getByRole('menuitem', { name: chinese ? '导入课程包' : 'Import course package' }))
  const input = document.querySelector<HTMLInputElement>('input[accept=".zip,.lgcourse.zip"]')
  assert.ok(input, 'package file input should be rendered')
  fireEvent.change(input, { target: { files: [file] } })
}

test('SCI001 大小的课程包分 31 块上传，小包仍直传', async () => {
  const fake = fakeServer()
  fake.on('POST', '/api/backoffice/courses/import/package/session', {
    data: { jobId: 'job-1', chunkSize: 5 * 1024 * 1024 },
  })
  fake.on('POST', '/api/backoffice/courses/import/package/job-1/complete', { data: AWAITING_JOB })
  const file = new File(['zip'], 'SCI001_3.1.zip')
  Object.defineProperty(file, 'size', { value: 160877067 })
  const result = await uploadCoursePackage(file)
  assert.equal(result.success, true)
  assert.equal(xhrRequests.length, 31)
  for (const [index, request] of xhrRequests.entries()) {
    assert.deepEqual(request, { method: 'PUT', url: `/api/backoffice/courses/import/package/job-1/chunk?index=${index}` })
  }
  assert.equal(fake.callsTo('POST', '/api/backoffice/courses/import/package/job-1/complete').length, 1)
  await uploadCoursePackage(new File(['zip'], 'small.zip'))
  assert.deepEqual(xhrRequests[31], { method: 'POST', url: '/api/backoffice/courses/import' })
})

test('网关未返回 JSON 时，中文导入弹窗仍显示失败阶段和 HTTP 状态码', async () => {
  const fake = fakeServer()
  fake.on('POST', '/api/backoffice/courses/import/package/session', () => new Response('Bad Gateway', { status: 502 }))
  renderCourseManagement('zh-CN')
  choosePackageFile(bigPackageFile(), true)
  await settle()
  assert.match(screen.getByRole('dialog').textContent ?? '', /课程包上传失败.*HTTP_502/)
  assert.equal(xhrRequests.length, 0)
})

const archivedJob = {
  ...AWAITING_JOB,
  conflict: { existingCourseId: 'c1', existingCourseCode: 'SCI001', live: true, archived: true },
}

test('已发布后归档的课程提示恢复，恢复后打开原课，不自动写入草稿', async () => {
  const fake = fakeServer()
  fake.on('POST', '/api/backoffice/courses/import/package/job-1/complete', { data: archivedJob })
  fake.on('POST', '/api/backoffice/courses/c1/unarchive', { data: { liveStatus: 'OFFLINE' } })
  fake.on('POST', '/api/backoffice/courses/import/job-1/cancel', { data: { status: 'CANCELLED' } })
  renderCourseManagement('zh-CN')
  choosePackageFile(bigPackageFile(), true)
  await settle()
  assert.ok(screen.getByText(/SCI001 已归档/))
  assert.equal(screen.queryByTestId('import-confirm-overwrite'), null)
  assert.equal(fake.callsTo('POST', '/api/backoffice/courses/c1/unarchive').length, 0)
  fireEvent.click(screen.getByRole('button', { name: '恢复并打开原课程' }))
  await settle()
  assert.equal(fake.callsTo('POST', '/api/backoffice/courses/c1/unarchive').length, 1)
  assert.equal(fake.callsTo('POST', '/api/backoffice/courses/import/job-1/cancel').length, 1)
  assert.equal(fake.callsTo('POST', '/api/backoffice/courses/import/job-1/confirm').length, 0)
  assert.ok(screen.getByTestId('original-course'))
})

test('未归档的已发布课程只引导到版本与发布，不提供恢复或覆盖', async () => {
  const fake = fakeServer()
  fake.on('POST', '/api/backoffice/courses/import/package/job-1/complete', {
    data: { ...archivedJob, conflict: { ...archivedJob.conflict, archived: false } },
  })
  renderCourseManagement('zh-CN')
  choosePackageFile(bigPackageFile(), true)
  await settle()
  assert.ok(screen.getByText(/SCI001 已有发布记录.*版本与发布/))
  assert.equal(screen.queryByRole('button', { name: '恢复并打开原课程' }), null)
  assert.equal(screen.queryByTestId('import-confirm-overwrite'), null)
})

test('恢复失败时保留导入任务并在弹窗内提示', async () => {
  const fake = fakeServer()
  fake.on('POST', '/api/backoffice/courses/import/package/job-1/complete', { data: archivedJob })
  fake.on('POST', '/api/backoffice/courses/c1/unarchive', { status: 409, error: 'COURSE_CHANGED' })
  renderCourseManagement('zh-CN')
  choosePackageFile(bigPackageFile(), true)
  await settle()
  fireEvent.click(screen.getByRole('button', { name: '恢复并打开原课程' }))
  await settle()
  assert.match(screen.getByRole('dialog').textContent ?? '', /恢复课程失败/)
  assert.equal(fake.callsTo('POST', '/api/backoffice/courses/import/job-1/cancel').length, 0)
  assert.equal(screen.queryByTestId('original-course'), null)
})

test('有导入权限但无删除权限时不能恢复或覆盖归档课程', async () => {
  rememberAccountFeatures({ features: ['module.course', 'course.view', 'course.import'] })
  const fake = fakeServer()
  fake.on('POST', '/api/backoffice/courses/import/package/job-1/complete', {
    data: { ...archivedJob, conflict: { ...archivedJob.conflict, live: false } },
  })
  renderCourseManagement('en-GB', 'COURSE_CREATOR')
  choosePackageFile(bigPackageFile())
  await settle()
  assert.ok(screen.getByText(/Ask an administrator/))
  assert.equal(screen.queryByRole('button', { name: 'Restore and open original course' }), null)
  assert.equal(screen.queryByTestId('import-confirm-overwrite'), null)
  assert.equal(screen.queryByTestId('import-confirm'), null)
})

test('课程列表：分块导入 complete 返回 VALIDATING 时先轮询，AWAITING_CONFIRM 才出现确认按钮', async () => {
  const fake = fakeServer()
  fake.on('POST', '/api/backoffice/courses/import/package/job-1/complete', { data: VALIDATING_JOB })
  fake.on('GET', '/api/backoffice/courses/import/job-1', { data: AWAITING_JOB })
  fake.on('POST', '/api/backoffice/courses/import/job-1/confirm', { data: { courseId: 'c-new' } })

  renderCourseManagement()
  choosePackageFile(bigPackageFile())
  await settle()

  // complete 已返回 VALIDATING/PACKAGE_QUEUED：显示校验进度，确认按钮不出现，也还没开始轮询。
  assert.ok(screen.getByTestId('import-validating'), 'validating progress should be visible')
  assert.ok(screen.getByText('Validating'))
  absent(screen.queryByTestId('import-confirm'), 'confirm must not render while VALIDATING')
  assert.equal(fake.callsTo('GET', '/api/backoffice/courses/import/job-1').length, 0)
  assert.equal(fake.callsTo('POST', '/api/backoffice/courses/import/package/job-1/complete').length, 1)
  assert.equal(xhrRequests.length, 1, 'one chunk uploaded through the chunked session')

  // 一个轮询周期后到达 AWAITING_CONFIRM：确认按钮出现，校验进度消失，confirm 尚未提交。
  await nextPoll()
  assert.ok(screen.getByTestId('import-confirm'), 'confirm should appear after AWAITING_CONFIRM')
  assert.equal(screen.queryByTestId('import-validating'), null)
  assert.equal(fake.callsTo('GET', '/api/backoffice/courses/import/job-1').length, 1)
  assert.equal(fake.callsTo('POST', '/api/backoffice/courses/import/job-1/confirm').length, 0)
})

test('the Chinese import panel localises current and unknown server status codes', async () => {
  const fake = fakeServer()
  fake.on('POST', '/api/backoffice/courses/import/package/job-1/complete', { data: VALIDATING_JOB })
  fake.on('GET', '/api/backoffice/courses/import/job-1', { data: { ...VALIDATING_JOB, status: 'UNRECOGNISED_PHASE' } })
  const view = renderCourseManagement('zh-CN')
  choosePackageFile(bigPackageFile(), true)
  await settle()
  assert.ok(screen.getByText('正在校验'))
  await nextPoll()
  assert.ok(screen.getByText('状态未知'))
  assert.doesNotMatch(view.container.textContent ?? '', /UNRECOGNISED_PHASE/)
})

test('课程列表：轮询到 FAILED 显示校验错误并可取消导入', async () => {
  const fake = fakeServer()
  fake.on('POST', '/api/backoffice/courses/import/package/job-1/complete', { data: VALIDATING_JOB })
  fake.on('GET', '/api/backoffice/courses/import/job-1', { data: FAILED_JOB })
  fake.on('POST', '/api/backoffice/courses/import/job-1/cancel', { data: { jobId: 'job-1', status: 'CANCELLED' } })

  renderCourseManagement()
  choosePackageFile(bigPackageFile())
  await settle()
  await nextPoll()

  const error = screen.getByTestId('import-error')
  assert.match(error.textContent ?? '', /Missing video file/)
  absent(screen.queryByTestId('import-confirm'), 'confirm must not render for a failed job')
  const cancel = screen.getByTestId('import-cancel')
  fireEvent.click(cancel)
  await settle()
  assert.equal(fake.callsTo('POST', '/api/backoffice/courses/import/job-1/cancel').length, 1)
  // 取消后弹窗关闭
  await settle()
  assert.equal(document.querySelector('[role="dialog"]'), null)
})

function renderVersions(onFailure: (action: string, failure: ApiFailure) => void) {
  return render(
    <MemoryRouter>
      <EmployeeContext.Provider value={employee('ADMIN')}>
        <FailureProvider value={onFailure}>
          <CourseVersionsSection
            locale="en-GB"
            course={COURSE}
            versions={[]}
            history={null}
            historyPage={1}
            setHistoryPage={() => {}}
            busy={false}
            setBusy={() => {}}
            onReload={async () => {}}
            onNotice={() => {}}
          />
        </FailureProvider>
      </EmployeeContext.Provider>
    </MemoryRouter>,
  )
}

function startVersionImport(file = bigPackageFile()) {
  fireEvent.click(screen.getByRole('button', { name: 'Import package' }))
  const input = document.querySelector<HTMLInputElement>('input[accept=".zip,.lgcourse.zip"]')
  assert.ok(input, 'version import file input should be rendered')
  fireEvent.change(input, { target: { files: [file] } })
  fireEvent.click(screen.getByRole('button', { name: 'Import' }))
}

test('版本页：complete 返回 VALIDATING 时先 GET 轮询到 AWAITING_CONFIRM，再 POST confirm', async () => {
  rememberAccountFeatures({ features: ['module.course', 'course.view', 'course.import'] })
  const fake = fakeServer()
  fake.on('POST', '/api/backoffice/courses/import/package/job-1/complete', { data: VALIDATING_JOB })
  fake.on('GET', '/api/backoffice/courses/import/job-1', { data: AWAITING_JOB })
  fake.on('POST', '/api/backoffice/courses/import/job-1/confirm', { data: { courseId: 'c1' } })

  renderVersions(() => {})
  startVersionImport()
  await settle()

  // 上传与 complete 完成，作业仍在 VALIDATING：绝不能直接 confirm。
  assert.equal(fake.callsTo('POST', '/api/backoffice/courses/import/package/job-1/complete').length, 1)
  assert.equal(fake.callsTo('GET', '/api/backoffice/courses/import/job-1').length, 0)
  assert.equal(fake.callsTo('POST', '/api/backoffice/courses/import/job-1/confirm').length, 0)

  await nextPoll()

  const polls = fake.callsTo('GET', '/api/backoffice/courses/import/job-1')
  const confirms = fake.callsTo('POST', '/api/backoffice/courses/import/job-1/confirm')
  assert.equal(polls.length, 1)
  assert.equal(confirms.length, 1, 'confirm runs only after AWAITING_CONFIRM')
  const pollIndex = fake.calls.indexOf(polls[0])
  const confirmIndex = fake.calls.indexOf(confirms[0])
  assert.ok(pollIndex < confirmIndex, `poll (${pollIndex}) must precede confirm (${confirmIndex})`)
  assert.deepEqual(confirms[0].body, { onConflict: 'ABORT', overwriteDraft: true })
})

test('版本页：轮询到 FAILED 时不 confirm，并给出明确的失败原因', async () => {
  rememberAccountFeatures({ features: ['module.course', 'course.view', 'course.import'] })
  const fake = fakeServer()
  fake.on('POST', '/api/backoffice/courses/import/package/job-1/complete', { data: VALIDATING_JOB })
  fake.on('GET', '/api/backoffice/courses/import/job-1', { data: FAILED_JOB })

  const failures: Array<{ action: string; failure: ApiFailure }> = []
  renderVersions((action, failure) => failures.push({ action, failure }))
  startVersionImport()
  await settle()
  await nextPoll()

  assert.equal(fake.callsTo('POST', '/api/backoffice/courses/import/job-1/confirm').length, 0)
  assert.equal(failures.length, 1)
  assert.match(failures[0].failure.message ?? '', /Missing video file/)
})

const jobUrl = '/api/backoffice/courses/import/job-1'
const packageUrl = '/api/backoffice/courses/import/package'
function versionFixture() {
  rememberAccountFeatures({ features: ['module.course', 'course.view', 'course.import'] })
  const fake = fakeServer()
  fake.on('POST', packageUrl + '/job-1/complete', { data: VALIDATING_JOB })
  fake.on('GET', jobUrl, { data: AWAITING_JOB })
  fake.on('POST', jobUrl + '/cancel', { data: { jobId: 'job-1', status: 'CANCELLED' } })
  fake.on('POST', jobUrl + '/confirm', { data: { courseId: 'c1' } })
  const failures: ApiFailure[] = []
  const view = renderVersions((_action, error) => failures.push(error))
  startVersionImport()
  return { fake, view, failures }
}

for (const close of ['Cancel', 'Close', 'Escape', 'backdrop', 'unmount']) {
  test('version import stops on ' + close + ' before confirmation, even with an outstanding poll', async () => {
    const { fake, view } = versionFixture()
    const pending = Promise.withResolvers<{ data: typeof AWAITING_JOB }>()
    fake.on('GET', jobUrl, () => pending.promise)
    await settle()
    await nextPoll()
    assert.equal(fake.callsTo('GET', jobUrl).length, 1)
    if (close === 'Escape') fireEvent.keyDown(document, { key: 'Escape' })
    else if (close === 'backdrop') fireEvent.click(screen.getByRole('dialog').parentElement!)
    else if (close === 'unmount') view.unmount()
    else fireEvent.click(screen.getByRole('button', { name: close }))
    pending.resolve({ data: AWAITING_JOB })
    await settle()
    assert.equal(fake.callsTo('POST', jobUrl + '/confirm').length, 0)
    assert.equal(fake.callsTo('POST', jobUrl + '/cancel').length, 1)
    assert.equal(screen.queryByRole('dialog'), null)
  })
}

test('a late session id is cancelled before uploading its first chunk', async () => {
  rememberAccountFeatures({ features: ['module.course', 'course.view', 'course.import'] })
  const fake = fakeServer()
  const pending = Promise.withResolvers<{ data: { jobId: string } }>()
  fake.on('POST', packageUrl + '/session', () => pending.promise)
  fake.on('POST', jobUrl + '/cancel', { data: { jobId: 'job-1', status: 'CANCELLED' } })
  renderVersions(() => {})
  startVersionImport()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  pending.resolve({ data: { jobId: 'job-1' } })
  await settle()
  assert.equal(xhrRequests.length, 0)
  assert.equal(fake.callsTo('POST', jobUrl + '/cancel').length, 1)
  assert.equal(fake.callsTo('POST', packageUrl + '/job-1/complete').length, 0)
})

test('failed cancellation is reported and never falls through to confirm', async () => {
  const { fake, failures } = versionFixture()
  fake.on('POST', jobUrl + '/cancel', { status: 409, error: 'PACKAGE_CONFLICT' })
  await settle()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  await nextPoll()
  assert.equal(fake.callsTo('GET', jobUrl).length, 0)
  assert.equal(fake.callsTo('POST', jobUrl + '/confirm').length, 0)
  assert.equal(failures[0]?.status, 409)
})

test('no cancel promise after confirmation starts, even via Escape', async () => {
  const { fake } = versionFixture()
  const pending = Promise.withResolvers<{ data: { courseId: string } }>()
  fake.on('POST', jobUrl + '/confirm', () => pending.promise)
  await settle()
  await nextPoll()
  assert.equal(fake.callsTo('POST', jobUrl + '/confirm').length, 1)
  for (const name of ['Cancel', 'Close']) assert.ok((screen.getByRole('button', { name }) as HTMLButtonElement).disabled)
  fireEvent.keyDown(document, { key: 'Escape' })
  fireEvent.click(screen.getByRole('dialog').parentElement!)
  assert.ok(screen.getByRole('dialog'))
  pending.resolve({ data: { courseId: 'c1' } })
  await settle()
  assert.equal(fake.callsTo('POST', jobUrl + '/cancel').length, 0)
  assert.equal(screen.queryByRole('dialog'), null)
})

for (const response of [{ status: 409, error: 'PACKAGE_CONFLICT' }, { status: 503, error: 'STORAGE_UNAVAILABLE' }, { data: { status: 'READY' } }]) {
  test('list never claims cancellation without an acknowledgement ' + JSON.stringify(response), async () => {
    const fake = fakeServer()
    fake.on('POST', packageUrl + '/job-1/complete', { data: AWAITING_JOB })
    fake.on('POST', jobUrl + '/cancel', response)
    renderCourseManagement()
    choosePackageFile(bigPackageFile())
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel import' }))
    await settle()
    assert.equal(fake.callsTo('POST', jobUrl + '/confirm').length, 0)
    assert.doesNotMatch(document.body.textContent ?? '', /Import cancelled/)
    assert.match(screen.getByRole('dialog').textContent ?? '', /could not confirm cancellation/i)
    fake.on('POST', jobUrl + '/cancel', { data: { jobId: 'job-1', status: 'CANCELLED' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel import' }))
    await settle()
    assert.equal(screen.queryByRole('dialog'), null)
    assert.match(document.body.textContent ?? '', /Import cancelled/)
  })
}


test('a late direct-upload response cannot commit after dismissal', async () => {
  rememberAccountFeatures({ features: ['module.course', 'course.view', 'course.import'] })
  const fake = fakeServer()
  fake.on('POST', jobUrl + '/cancel', { data: { status: 'CANCELLED' } })
  const upload = Promise.withResolvers<void>()
  globalThis.XMLHttpRequest = class extends XMLHttpRequest {
    send() {
      void upload.promise.then(() => {
        Object.defineProperty(this, 'responseText', { value: JSON.stringify({ success: true, data: AWAITING_JOB }) })
        this.onload?.(new window.ProgressEvent('load'))
      })
    }
  }
  renderVersions(() => {})
  startVersionImport(new File(['zip'], 'small.zip'))
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  upload.resolve()
  await settle()
  assert.equal(fake.callsTo('POST', jobUrl + '/cancel').length, 1)
  assert.equal(fake.callsTo('POST', jobUrl + '/confirm').length, 0)
})

test('a stale poll cannot take over the next import', async () => {
  const { fake, failures } = versionFixture()
  const pending = Promise.withResolvers<{ data: typeof AWAITING_JOB }>()
  fake.on('GET', jobUrl, () => pending.promise)
  await settle()
  await nextPoll()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  fake.on('POST', packageUrl + '/session', { data: { jobId: 'job-2', chunkSize: 201 * 1024 * 1024 } })
  fake.on('POST', packageUrl + '/job-2/complete', { data: { ...VALIDATING_JOB, jobId: 'job-2' } })
  fake.on('GET', '/api/backoffice/courses/import/job-2', { data: { ...AWAITING_JOB, jobId: 'job-2' } })
  fake.on('POST', '/api/backoffice/courses/import/job-2/confirm', { data: { courseId: 'c1' } })
  startVersionImport()
  await settle()
  pending.resolve({ data: AWAITING_JOB })
  await settle()
  assert.equal(fake.callsTo('POST', jobUrl + '/confirm').length, 0)
  assert.ok(screen.getByRole('dialog'))
  await nextPoll()
  assert.equal(fake.callsTo('POST', '/api/backoffice/courses/import/job-2/confirm').length, 1)
  assert.deepEqual(failures, [])
})

test('restoring an archive and cancelling the import have separate receipts', async () => {
  const fake = fakeServer()
  fake.on('POST', packageUrl + '/job-1/complete', { data: archivedJob })
  fake.on('POST', '/api/backoffice/courses/c1/unarchive', { data: { liveStatus: 'OFFLINE' } })
  fake.on('POST', jobUrl + '/cancel', { status: 409, error: 'PACKAGE_CONFLICT' })
  renderCourseManagement('zh-CN')
  choosePackageFile(bigPackageFile(), true)
  await settle()
  fireEvent.click(screen.getByRole('button', { name: '恢复并打开原课程' }))
  await settle()
  assert.match(screen.getByRole('dialog').textContent ?? '', /原课程已恢复，无法确认导入已取消/)
  assert.equal(screen.queryByRole('button', { name: '恢复并打开原课程' }), null)
  assert.equal(fake.callsTo('POST', jobUrl + '/confirm').length, 0)
})
