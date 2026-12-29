// 浏览器 E2E（真 Chromium + Vite dev server，API 在浏览器里假装）：课程页 RWD 布局契约。
// 锁住：页面本体不滚动（KPI：document / .content / 页面卡片三层都不滚）、吸顶页签、
// 面板内部滚动（版本列表、历史记录、课程列表表格）、无横向溢出、
// 版本页 Current / Versions / History 分段不纵向堆叠、1672×941 与 1280×800 两种视口。
// 运行：cd client && npm run test:e2e:course-layout（CI 与本地使用同一个脚本）。
// 截图：仅在设置了 UIUX_SHOTS 时保存（与其它 e2e 的 E2E_SHOTS 约定一致）。
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { chromium } from 'playwright'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))
const SHOTS = process.env.UIUX_SHOTS || null
if (SHOTS) mkdirSync(SHOTS, { recursive: true })

let server
let browser
let base

before(async () => {
  server = await createServer({ root, logLevel: 'error', server: { port: 0, strictPort: false, host: '127.0.0.1' } })
  await server.listen()
  base = `http://127.0.0.1:${server.httpServer.address().port}`
  const executablePath = process.env.PW_CHROMIUM || undefined
  browser = await chromium.launch(executablePath ? { executablePath, args: ['--headless=new', '--no-sandbox', '--mute-audio'] } : { args: ['--mute-audio'] })
})

after(async () => {
  await browser?.close()
  await server?.close()
})

const ok = (data, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify({ success: true, data, error: null }) })
const fail = (status, code, message) => ({ status, contentType: 'application/json', body: JSON.stringify({ success: false, data: null, error: { code, message } }) })

const WHEN = '2026-11-02T08:30:00.000Z'
const SESSION = { employee: { employeeId: 'e1', loginEmail: 'olive@example.com', role: 'ADMIN', displayName: 'Olive', accountStatus: 'ACTIVE', emailVerification: 'VERIFIED', displayStatus: 'Active', isBootstrapAdmin: false }, sidebarState: 'expanded' }
const CATEGORIES = [{ id: 'cat', name: 'Science' }]
const SUMMARY = { id: 'c1', code: 'CRS-1', slug: 'modelling-life', title: 'Modelling Life', subtitle: null, category: { id: 'cat', name: 'Science' }, learningMode: 'VIDEO_AND_TEXT', learningLanguages: ['en-GB', 'zh-CN'], lessonCount: 5, lifecycleStatus: 'PUBLISHED', liveStatus: 'ONLINE', liveVersionId: 'v26', liveVersionLabel: 'V4.2', liveVersionWentLiveAt: WHEN, hasDraft: true, trialEnabled: true, published: true, updatedAt: WHEN }
const lessonLocs = (language, title) => ({ language, title, description: title, textHtml: '<h1>x</h1>', videoAssetId: 'a1', video: { id: 'a1', originalName: 'x.mp4', size: 1024, mimeType: 'video/mp4', extension: 'mp4', createdAt: WHEN }, videoDurationSeconds: 60 })
const LESSON = (n) => ({
  id: `l${n}`, code: `LS-${n}`, sortOrder: n - 1,
  localizations: [lessonLocs('en-GB', `Modelling Life ${n}`), lessonLocs('zh-CN', `生命建模 ${n}`)],
  exhibits: [], readings: [], questions: [], applicationTest: null, triggers: [],
  learningPoints: [{ id: `p${n}`, language: 'en-GB', code: 'L1', title: 'Point one', source: 'MANUAL', timeSeconds: 10 }],
})
const LESSONS = [1, 2, 3, 4, 5].map(LESSON)
const DETAIL = {
  ...SUMMARY,
  defaultContentLanguage: 'en-GB', categoryId: 'cat', cover: null,
  localizations: [
    { language: 'en-GB', title: 'Modelling Life', shortDescription: 'Modelling Life', overview: 'Modelling Life', whatYouLearn: ['Understand modelling'], provides: ['Video lessons'] },
    { language: 'zh-CN', title: '生命建模', shortDescription: '生命建模', overview: '生命建模', whatYouLearn: [], provides: [] },
  ],
  lessons: LESSONS, plans: [], trialRows: [],
  completeness: {
    steps: { courseInformation: { complete: true, missing: [] }, content: { complete: false, missing: ['Lesson LS-2: title is required (en-GB)'] }, trial: { complete: true, missing: [] } },
    completedSteps: 2, canPublish: false, publishBlockers: [],
  },
}
const TRIAL = {
  enabled: true, learningMode: 'VIDEO_AND_TEXT', learningLanguages: ['en-GB', 'zh-CN'],
  rows: LESSONS.map((lesson, index) => ({ lessonId: lesson.id, code: lesson.code, index: index + 1, title: `Modelling Life ${index + 1}`, videoDurationSeconds: 60, inTrial: index < 2, videoCutoffSeconds: 30, textCutoffLearningPointId: null, textCutoffCode: null, status: 'READY', learningPoints: [] })),
}
// 足够多的版本（>一屏）用来验证 Versions 分段在面板内部滚动。
const VERSIONS = Array.from({ length: 26 }, (_, index) => ({
  id: `v${index + 1}`, versionNo: index + 1, versionLabel: `V${(index + 1).toFixed(1)}`, versionSeries: index + 1, versionMinor: 0,
  sourceEnvironment: index === 0 ? null : 'Sandbox', sourceVersionLabel: index === 0 ? null : `V${index.toFixed(1)}`,
  wentLiveAt: WHEN, exportedAt: null, createdAt: WHEN, isLive: index === 25,
}))
// 两页历史（分页保留），20 条一页同样超过一屏。
const HISTORY = {
  items: Array.from({ length: 20 }, (_, index) => ({ id: `h${index + 1}`, time: WHEN, operator: 'Olive', action: 'PUBLISH', versionNo: index + 1, detail: { versionLabel: `V${(index + 1).toFixed(1)}` } })),
  total: 40, page: 1, pages: 2,
}
const MEDIA_LIMITS = { imageBytes: 10485760, videoBytes: 1073741824, audioBytes: 209715200, pdfBytes: 52428800, modelBytes: 104857600, chunkSize: 8388608 }
const COURSE_ROW = (n) => ({
  ...SUMMARY, id: `c${n}`, code: `CRS-${n}`, slug: `course-${n}`, title: `Course ${n}`, hasDraft: n % 3 === 0, liveVersionLabel: n % 4 === 0 ? null : `V${n}.0`, published: n % 4 !== 0, liveStatus: n % 4 === 0 ? null : 'ONLINE',
})
const COURSE_LIST = {
  courses: Array.from({ length: 12 }, (_, index) => COURSE_ROW(index + 1)),
  total: 54, page: 1, pages: 5,
  counts: { total: 54, draft: 18, published: 40, online: 36, hidden: 4, offline: 0, notPublished: 14 },
}

async function open(viewport, locale = 'en-GB') {
  const context = await browser.newContext({ locale, timezoneId: 'Asia/Shanghai', viewport })
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  page.on('pageerror', (error) => console.error('pageerror', error.message))
  await page.route((url) => url.pathname.startsWith('/api/'), (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname
    if (path === '/api/session') return route.fulfill(ok(SESSION))
    if (path === '/api/health') return route.fulfill(ok({ status: 'ok', service: 'learning-guide-admin', environment: 'SANDBOX' }))
    if (path === '/api/backoffice/environment') return route.fulfill(ok({ label: 'Sandbox', publicSiteUrl: 'https://sandbox.example.com', versionNumberingMode: 'sandbox', stripeConfigured: false }))
    if (path === '/api/backoffice/courses/categories') return route.fulfill(ok(CATEGORIES))
    if (path === '/api/backoffice/courses/media-limits') return route.fulfill(ok(MEDIA_LIMITS))
    if (path === '/api/backoffice/courses') return route.fulfill(ok(COURSE_LIST))
    if (path === '/api/backoffice/courses/c1') return route.fulfill(ok(DETAIL))
    if (path === '/api/backoffice/courses/c1/trial') return route.fulfill(ok(TRIAL))
    if (path === '/api/backoffice/courses/c1/versions') return route.fulfill(ok(VERSIONS))
    if (/^\/api\/backoffice\/courses\/c1\/lessons\/l\d+\/video-segments$/.test(path)) {
      return route.fulfill(ok({ videoRevision: '1', segments: [{ id: 'segment-1', assetId: 'a1', durationSeconds: 60, originalName: 'x.mp4' }] }))
    }
    if (path === '/api/backoffice/courses/c1/history') return route.fulfill(ok(HISTORY))
    return route.fulfill(fail(404, 'NOT_FOUND', '请求的资源不存在'))
  })
  return { context, page }
}

async function shot(page, name) {
  if (!SHOTS) return
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

/** 三层滚动容器：文档、壳层内容区、页面卡片本体。 */
async function scrollState(page, pageTestId) {
  return page.evaluate((testId) => {
    const measure = (el) => el && ({ scrollY: el.scrollHeight, clientY: el.clientHeight, scrollX: el.scrollWidth, clientX: el.clientWidth })
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      document: measure(document.scrollingElement),
      content: measure(document.querySelector('.content')),
      page: measure(document.querySelector(`[data-testid="${testId}"]`)),
    }
  }, pageTestId)
}

/** 环境墙：钥石可见并写着 Sandbox；应用面在墙内（墙内缩只让外壳变小，不产生页面滚动）。 */
async function assertWall(page, label) {
  const keystone = page.getByTestId('env-keystone')
  await keystone.waitFor()
  assert.ok(await keystone.isVisible(), `${label}: 钥石应可见`)
  assert.match(await keystone.innerText(), /sandbox/i, `${label}: 钥石应写着 Sandbox`)
  const boxes = await page.evaluate(() => {
    const rect = (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, r: r.right, b: r.bottom } }
    return { wall: rect(document.querySelector('.envWall')), surface: rect(document.querySelector('.appSurface')) }
  })
  assert.ok(boxes.surface.x >= boxes.wall.x && boxes.surface.y >= boxes.wall.y && boxes.surface.r <= boxes.wall.r + 0.5 && boxes.surface.b <= boxes.wall.b + 0.5, `${label}: .appSurface 应在 .envWall 内`)
}

async function assertPageDoesNotScroll(page, pageTestId, label) {
  await assertWall(page, label)
  const m = await scrollState(page, pageTestId)
  const { width, height } = m.viewport
  assert.ok(m.document.scrollY <= height + 1, `${label}: 文档不应纵向滚动（scrollHeight ${m.document.scrollY} > innerHeight ${height}）`)
  assert.ok(m.document.scrollX <= width + 1, `${label}: 文档不应横向滚动（scrollWidth ${m.document.scrollX} > innerWidth ${width}）`)
  if (m.content) {
    assert.ok(m.content.scrollY <= m.content.clientY + 1, `${label}: 页面容器 .content 不应纵向滚动（scrollHeight ${m.content.scrollY} > clientHeight ${m.content.clientY}）`)
    assert.ok(m.content.scrollX <= m.content.clientX + 1, `${label}: 页面容器 .content 不应横向溢出（scrollWidth ${m.content.scrollX} > clientWidth ${m.content.clientX}）`)
  }
  if (m.page) {
    assert.ok(m.page.scrollY <= m.page.clientY + 1, `${label}: 页面卡片本体不应滚动（scrollHeight ${m.page.scrollY} > clientHeight ${m.page.clientY}）`)
    assert.ok(m.page.scrollX <= m.page.clientX + 1, `${label}: 页面卡片本体不应横向溢出（scrollWidth ${m.page.scrollX} > clientWidth ${m.page.clientX}）`)
  }
}

async function assertTabsStickyAndPanelBounded(page, label) {
  const tabs = page.getByTestId('course-tabs')
  await tabs.waitFor()
  const tabsBox = await tabs.boundingBox()
  assert.ok(tabsBox && tabsBox.height > 20, `${label}: 页签栏应可见`)
  const position = await tabs.evaluate((el) => getComputedStyle(el).position)
  assert.equal(position, 'sticky', `${label}: 页签栏应吸顶（position: sticky），当前 ${position}`)
  const viewport = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))
  assert.ok(tabsBox.y >= 0 && tabsBox.y + tabsBox.height <= viewport.height + 1, `${label}: 页签栏应在视口内`)

  const panel = page.locator('[data-course-tab-panel]')
  assert.equal(await panel.count(), 1, `${label}: 应恰有一个页签内容面板`)
  const panelBox = await panel.boundingBox()
  assert.ok(panelBox && panelBox.height > 150, `${label}: 面板应有确定高度，实际 ${panelBox?.height}`)
  assert.ok(panelBox.y >= tabsBox.y + tabsBox.height - 1, `${label}: 面板应在页签栏下方`)
  assert.ok(panelBox.y + panelBox.height <= viewport.height + 1, `${label}: 面板不应超出视口底边`)
  const overflow = await panel.evaluate((el) => getComputedStyle(el).overflow)
  assert.equal(overflow, 'hidden', `${label}: 面板容器应裁切内容（overflow: hidden），滚动交给内部面板`)
}

/** 可滚动断言：内容确实超出，且能通过 scrollTop 滚动。 */
async function assertScrollable(page, testId, label) {
  const el = page.getByTestId(testId)
  await el.waitFor()
  const metrics = await el.evaluate((node) => ({ scrollHeight: node.scrollHeight, clientHeight: node.clientHeight, overflowY: getComputedStyle(node).overflowY }))
  assert.ok(metrics.scrollHeight > metrics.clientHeight + 1, `${label}: 内容应超出面板（scrollHeight ${metrics.scrollHeight} vs clientHeight ${metrics.clientHeight}）`)
  assert.ok(['auto', 'scroll'].includes(metrics.overflowY), `${label}: 面板应内部滚动（overflow-y ${metrics.overflowY}）`)
  const scrolled = await el.evaluate((node) => {
    node.scrollTop = 120
    return node.scrollTop
  })
  assert.ok(scrolled > 0, `${label}: 面板应能实际滚动`)
  await el.evaluate((node) => {
    node.scrollTop = 0
  })
}

/** 版本页：同一屏看草稿板、线上板和列表（两栏），内容在 versions-scroll 内滚动，文档不滚动。 */
async function assertVersionsPane(page, label) {
  await page.getByTestId('course-tab-versions').click()
  await page.waitForTimeout(250)
  // one "History ↓" link replaces the old three-link row (the pane already shows Current and Versions together)
  assert.equal(await page.getByTestId('versions-segment-history').count(), 1, `${label}: 应有 History 跳转`)
  assert.equal(await page.getByTestId('versions-segment-current').count(), 0, `${label}: 不再有 Current 跳转`)
  // Live tag text is whole inside its cell
  const tag = page.locator('.course-ui-liveTag').first()
  assert.equal((await tag.innerText()).trim(), 'Live', `${label}: Live 标签文字可见`)
  const tagBox = await tag.boundingBox()
  const cellBox = await tag.locator('xpath=ancestor::td[1]').boundingBox()
  assert.ok(tagBox.width >= 24 && tagBox.x + tagBox.width <= cellBox.x + cellBox.width + 1, `${label}: Live 标签应完整落在单元格内`)
  const draftBox = await page.getByTestId('versions-current-draft').boundingBox()
  const liveBox = await page.getByTestId('versions-current-live').boundingBox()
  const listBox = await page.getByTestId('versions-list').boundingBox()
  assert.ok(draftBox && liveBox && listBox, `${label}: 草稿板、线上板、列表应同时存在`)
  assert.ok(Math.abs(draftBox.x - liveBox.x) <= 2, `${label}: 草稿板与线上板应同列（x ${draftBox.x} vs ${liveBox.x}）`)
  assert.ok(draftBox.y + draftBox.height <= liveBox.y + 1, `${label}: 草稿板应在线上板上方`)
  assert.ok(draftBox.x + draftBox.width < listBox.x && liveBox.x + liveBox.width < listBox.x, `${label}: 两块板都应在列表左侧`)
  await assertScrollable(page, 'versions-scroll', `${label} 版本页`)
  await assertPageDoesNotScroll(page, 'course-editor-page', `${label} 版本页`)
}

const EDITOR_TABS = [
  ['info', 'Course Information'],
  ['content', 'Course Content'],
  ['trial', 'Trial'],
  ['versions', 'Versions & publishing'],
]

async function editorTabState(page, viewportName, tabId) {
  await page.getByTestId(`course-tab-${tabId}`).click()
  await page.waitForTimeout(200)
  const label = `${viewportName} 课程编辑/${tabId}`
  if (tabId === 'content') await page.getByTestId('lesson-video-row').waitFor({ state: 'attached' })
  await assertPageDoesNotScroll(page, 'course-editor-page', label)
  await assertTabsStickyAndPanelBounded(page, label)
  await shot(page, `editor-${tabId}-${viewportName}`)
}

test('1672×941：课程编辑每个页签页面本体不滚动、吸顶页签、面板内滚动', async () => {
  const { context, page } = await open({ width: 1672, height: 941 })
  try {
    await page.goto(`${base}/en-GB/course/c1`)
    await page.waitForLoadState('networkidle')

    // 状态只在头部摘要出现一次；页签不重复线上/草稿状态。
    const summary = page.getByTestId('course-status-summary')
    assert.equal(await summary.count(), 1, '头部应恰有一行状态摘要')
    const summaryText = await summary.innerText()
    assert.match(summaryText, /Draft/i, '状态摘要应包含 Draft 完成度')
    assert.match(summaryText, /Live/i, '状态摘要应包含 Live 版本')
    assert.equal(Math.round((await summary.boundingBox()).height), 40, '状态摘要应是一行 40px 高')
    assert.equal(await page.locator('[data-testid="course-editor-page"] > header').getByRole('button', { name: /Versions & publishing/ }).count(), 0, '页头不应再有“Versions & publishing”按钮')
    const tabsText = await page.getByTestId('course-tabs').innerText()
    assert.doesNotMatch(tabsText, /Online|Hidden|Offline/, '页签不应重复线上状态')

    for (const [tabId] of EDITOR_TABS) {
      await editorTabState(page, '1672', tabId)
    }

    // 版本与发布：Draft 板在上、Live 板在下（同一列），列表在它们右侧；整页在 versions-scroll 内滚动。
    await assertVersionsPane(page, '1672')
    await shot(page, 'editor-versions-1672')

    // 三个“本页内容”按钮只在 Versions 页签出现；点 History 把历史带进视野，分页可达。
    await page.getByTestId('versions-segment-history').click()
    await page.waitForTimeout(250)
    const pagination = page.getByTestId('versions-history-pagination')
    await pagination.waitFor()
    assert.ok(await pagination.isVisible(), '历史记录分页应可达')
    await assertPageDoesNotScroll(page, 'course-editor-page', '1672 历史记录')
    await page.getByTestId('course-tab-info').click()
    assert.equal(await page.getByTestId('versions-segment-history').count(), 0, '其它页签不应有“本页内容”按钮')
  } finally {
    await context.close()
  }
})

async function assertActionsAccessible(menu) {
  // 元素即使被滚动容器裁切，仍可能有非零尺寸并通过 isVisible。逐个检查实际命中点。
  const blocked = await menu.getByRole('button').evaluateAll((buttons) => buttons.filter(button => {
    const { left, top, width, height } = button.getBoundingClientRect()
    return !button.contains(document.elementFromPoint(left + width / 2, top + height / 2))
  }).map(button => button.innerText))
  assert.deepEqual(blocked, [], '所有课程操作的中心点都应可点击')
}

for (const [locale, width, height] of [['en-GB', 1280, 800], ['zh-CN', 880, 680]]) {
  test(`Course Actions: ${locale} 三行短表第二行和末行的菜单不被裁切`, async () => {
    const { context, page } = await open({ width, height }, locale)
    try {
      const courses = COURSE_LIST.courses.slice(0, 3)
      await page.route(url => url.pathname === '/api/backoffice/courses', route =>
        route.fulfill(ok({ courses, total: courses.length, page: 1, pages: 1 })))
      await page.goto(`${base}/${locale}/course`)
      await page.getByTestId('course-actions-c2').click()
      const menu = page.getByTestId('course-actions-menu-c2')
      await menu.waitFor()
      await shot(page, `course-actions-three-${locale}`)
      assert.equal(await menu.getByRole('button').count(), 5)
      await assertActionsAccessible(menu)
      await page.keyboard.press('Escape')
      await menu.waitFor({ state: 'hidden' })
      assert.ok(await page.getByTestId('course-actions-c2').evaluate(button => button === document.activeElement))
      await page.getByTestId('course-actions-c3').click()
      const last = page.getByTestId('course-actions-menu-c3')
      await last.waitFor()
      await assertActionsAccessible(last)
      await last.getByTestId('course-delete-c3').click()
      await page.getByTestId('delete-course-online-warning').waitFor()
      assert.match(await page.getByRole('dialog').innerText(), /CRS-3/)
    } finally {
      await context.close()
    }
  })
}

test('Course Actions: 四行短表逐行检查，第三行向上展开也不能被表头裁切', async () => {
  const { context, page } = await open({ width: 1280, height: 700 })
  try {
    const courses = COURSE_LIST.courses.slice(0, 4)
    await page.route(url => url.pathname === '/api/backoffice/courses', route =>
      route.fulfill(ok({ courses, total: courses.length, page: 1, pages: 1 })))
    await page.goto(`${base}/en-GB/course`)
    for (const { id } of courses) {
      const button = page.getByTestId(`course-actions-${id}`)
      await button.click()
      const menu = page.getByTestId(`course-actions-menu-${id}`)
      await menu.waitFor()
      await assertActionsAccessible(menu)
      const box = await menu.boundingBox()
      const anchor = await button.boundingBox()
      assert.ok(box.y >= 0 && box.y + box.height <= page.viewportSize().height)
      assert.ok(box.y >= anchor.y + anchor.height || box.y + box.height <= anchor.y + 1)
      if (id === 'c3') {
        await shot(page, 'course-actions-four-third')
        assert.ok(box.y < anchor.y, '用例必须实际覆盖第三行向上打开')
      }
      await page.keyboard.press('Escape')
      await menu.waitFor({ state: 'hidden' })
    }
  } finally {
    await context.close()
  }
})

test('Course Actions: 单击切换课程、点击外部关闭、键盘展开后可进入编辑页', async () => {
  const { context, page } = await open({ width: 1280, height: 800 })
  try {
    await page.goto(`${base}/en-GB/course`)
    const first = page.getByTestId('course-actions-c1')
    const menu = page.getByTestId('course-actions-menu-c1')
    await page.getByTestId('course-actions-c2').click()
    await page.getByTestId('course-actions-menu-c2').waitFor()
    await first.click()
    await menu.waitFor()
    assert.equal(await page.getByTestId('course-actions-menu-c2').count(), 0)
    await page.getByRole('heading', { name: 'Course Overview' }).click()
    await menu.waitFor({ state: 'hidden' })
    await first.press('Enter')
    const edit = menu.getByRole('button', { name: 'Edit content' })
    assert.ok(await edit.evaluate(button => button === document.activeElement))
    await page.keyboard.press('Enter')
    await page.getByTestId('course-editor-page').waitFor()
    assert.equal(new URL(page.url()).pathname, '/en-GB/course/c1')
    await page.getByTestId('course-tab-panel-content').waitFor()
    await page.goBack()
    await first.click()
    await menu.getByRole('button', { name: 'Versions', exact: true }).click()
    await page.getByTestId('course-tab-panel-versions').waitFor()
  } finally {
    await context.close()
  }
})

test('Course Actions: 矮视口长表末行可操作，表格滚动和窗口缩放不遗留菜单', async () => {
  const { context, page } = await open({ width: 1024, height: 600 })
  try {
    await page.goto(`${base}/en-GB/course`)
    const table = page.getByTestId('course-overview-table-wrap')
    const pagination = page.getByTestId('course-overview-pagination')
    const trigger = page.getByTestId('course-actions-c12')
    const menu = page.getByTestId('course-actions-menu-c12')
    await trigger.waitFor()
    const before = await pagination.boundingBox()
    await trigger.click()
    await menu.waitFor()
    await shot(page, 'course-actions-last-1024')
    await assertActionsAccessible(menu)
    assert.ok(await menu.getByRole('button', { name: 'Change status' }).isDisabled())
    await table.evaluate(node => { node.scrollTop = 0 })
    await menu.waitFor({ state: 'hidden' })
    assert.deepEqual(await pagination.boundingBox(), before)
    await trigger.click()
    await menu.waitFor()
    await page.setViewportSize({ width: 960, height: 600 })
    await menu.waitFor({ state: 'hidden' })
  } finally {
    await context.close()
  }
})

test('1672×941：课程列表页页面本体不滚动、表格内滚动、分页固定底部', async () => {
  const { context, page } = await open({ width: 1672, height: 941 })
  try {
    await page.goto(`${base}/en-GB/course`)
    await page.waitForLoadState('networkidle')
    await page.getByTestId('course-overview-table-wrap').waitFor()

    await assertPageDoesNotScroll(page, 'course-overview-page', '1672 课程列表')
    assert.equal(await page.getByRole('heading', { name: 'Course Overview' }).count(), 1, '页头标题应为 Course Overview')
    for (const name of ['Operations', 'Create course', 'Import']) {
      assert.ok(await page.getByRole('button', { name }).first().isVisible(), `页头应有 ${name} 动作`)
    }
    await assertScrollable(page, 'course-overview-table-wrap', '1672 课程表格')
    const pagination = page.getByTestId('course-overview-pagination')
    await pagination.waitFor()
    const before = await pagination.boundingBox()
    await page.getByTestId('course-overview-table-wrap').evaluate((node) => {
      node.scrollTop = 160
    })
    const after = await pagination.boundingBox()
    assert.ok(Math.abs(before.y - after.y) <= 1, '分页条应固定在卡片底部，不随表格滚动')
    const viewport = await page.evaluate(() => ({ height: window.innerHeight }))
    assert.ok(after.y + after.height <= viewport.height + 1, '分页条应在视口内')
    await assertPageDoesNotScroll(page, 'course-overview-page', '1672 课程列表（表格滚动后）')
    await shot(page, 'course-overview-1672')
  } finally {
    await context.close()
  }
})

test('1280×800：同样的布局契约仍然成立', async () => {
  const { context, page } = await open({ width: 1280, height: 800 })
  try {
    await page.goto(`${base}/en-GB/course/c1`)
    await page.waitForLoadState('networkidle')
    assert.equal(Math.round((await page.getByTestId('course-status-summary').boundingBox()).height), 40, '1280: 状态摘要应是 40px 高')
    assert.ok((await page.getByTestId('course-tabs').boundingBox()).height < 60, '1280: 页签行不应折成两行')
    for (const [tabId] of EDITOR_TABS) {
      await editorTabState(page, '1280', tabId)
    }
    await assertVersionsPane(page, '1280')

    await page.goto(`${base}/en-GB/course`)
    await page.waitForLoadState('networkidle')
    await page.getByTestId('course-overview-table-wrap').waitFor()
    const wrap = await page.getByTestId('course-overview-table-wrap').boundingBox()
    const actions = await page.getByRole('button', { name: /^Actions/ }).first().boundingBox()
    assert.ok(actions.x >= wrap.x - 1 && actions.x + actions.width <= wrap.x + wrap.width + 1, '1280: Actions 按钮应完整落在表格可见区内')
    await assertPageDoesNotScroll(page, 'course-overview-page', '1280 课程列表')
    await assertScrollable(page, 'course-overview-table-wrap', '1280 课程表格')
    await shot(page, 'course-overview-1280')
  } finally {
    await context.close()
  }
})

test('1000×800（<1100）：分栏纵向折叠，仍无横向溢出且页面不滚动', async () => {
  const { context, page } = await open({ width: 1000, height: 800 })
  try {
    await page.goto(`${base}/en-GB/course/c1`)
    await page.waitForLoadState('networkidle')
    await page.getByTestId('course-tab-versions').click()
    await page.waitForTimeout(200)
    await assertPageDoesNotScroll(page, 'course-editor-page', '1000 课程编辑')
    await assertTabsStickyAndPanelBounded(page, '1000 课程编辑')

    // <1240：板在上、列表在线上板下方（堆叠），无横向溢出。
    const liveBox = await page.getByTestId('versions-current-live').boundingBox()
    const listBox = await page.getByTestId('versions-list').boundingBox()
    assert.ok(listBox.y >= liveBox.y + liveBox.height - 1, `<1240 时列表应在线上板下方（live 底 ${liveBox.y + liveBox.height}，列表顶 ${listBox.y}）`)
    await shot(page, 'editor-versions-1000')

    await page.goto(`${base}/en-GB/course`)
    await page.waitForLoadState('networkidle')
    await page.getByTestId('course-overview-table-wrap').waitFor()
    const state = await scrollState(page, 'course-overview-page')
    assert.ok(state.document.scrollX <= state.viewport.width + 1, '1000 课程列表不应横向滚动')
    assert.ok(state.content.scrollX <= state.content.clientX + 1, '1000 课程列表 .content 不应横向溢出')
    await shot(page, 'course-overview-1000')
  } finally {
    await context.close()
  }
})

test('880×800（<900）：页面本体不滚动、无横向溢出（壳层 cardGrow 断点）', async () => {
  const { context, page } = await open({ width: 880, height: 800 })
  try {
    await page.goto(`${base}/en-GB/course/c1`)
    await page.waitForLoadState('networkidle')
    await page.getByTestId('course-tab-versions').click()
    await page.waitForTimeout(200)
    await assertPageDoesNotScroll(page, 'course-editor-page', '880 课程编辑')
    await assertTabsStickyAndPanelBounded(page, '880 课程编辑')

    await page.goto(`${base}/en-GB/course`)
    await page.waitForLoadState('networkidle')
    await page.getByTestId('course-overview-table-wrap').waitFor()
    const state = await scrollState(page, 'course-overview-page')
    assert.ok(state.document.scrollX <= state.viewport.width + 1, '880 课程列表不应横向滚动')
    assert.ok(state.content.scrollX <= state.content.clientX + 1, '880 课程列表 .content 不应横向溢出')
    await shot(page, 'course-overview-880')
  } finally {
    await context.close()
  }
})

test('the top course language selector is reachable on narrow screens and preserves the study draft', async () => {
  DETAIL.lessons[0].learningPoints.push({ id: 'point-en-video', language: 'en-GB', code: 'V1', title: 'Old video point', source: 'VIDEO', timeSeconds: 22, sortOrder: 0 })
  for (const locale of ['en-GB', 'zh-CN']) {
    for (const viewport of [{ width: 320, height: 640 }, { width: 390, height: 844 }, { width: 880, height: 800 }]) {
      const { context, page } = await open(viewport, locale)
      try {
        await page.goto(`${base}/${locale}/course/c1`)
        await page.getByTestId('course-tab-content').click()
        const language = page.getByRole('combobox', { name: locale === 'en-GB' ? 'Content language' : '内容语言', exact: true })
        await language.waitFor()
        const reachable = await language.evaluate(element => {
          const { x, y, width, height } = element.getBoundingClientRect()
          return x >= 0 && y >= 0 && x + width <= innerWidth && y + height <= innerHeight &&
            document.elementFromPoint(x + width / 2, y + height / 2) === element
        })
        assert.ok(reachable, `${locale}, ${viewport.width}px: top course language is visible and hit-testable`)
        assert.equal(await language.count(), 1)
        const switchLocale = page.getByRole('button', { name: /切换到|Switch to/i })
        await switchLocale.click({ trial: true })
        const point = page.getByTestId('point-title').last()
        await point.fill('Uncommitted editable point')
        await page.getByTestId('course-tab-versions').focus()
        await page.keyboard.press('Tab')
        assert.equal(await language.evaluate(element => document.activeElement === element), true)
        await language.selectOption('zh-CN')
        await page.getByTestId('study-lang-dirty-en-GB').waitFor()
        assert.equal(await page.getByTestId('study-lang-zh-CN').getAttribute('aria-current'), 'true')
        await language.selectOption('en-GB')
        assert.equal(await point.inputValue(), 'Uncommitted editable point')
      } finally {
        await context.close()
      }
    }
  }
})

test('course information keeps existing localized credits when a long description is saved and reopened', async () => {
  const { context, page } = await open({ width: 1280, height: 800 })
  try {
    await page.route(url => url.origin !== base, route => route.abort())
    let course = structuredClone(DETAIL)
    const credits = [
      { licensor: 'Institute', professorName: 'A. Lee' },
      { licensor: '学院', professorName: '李老师' },
    ]
    course.localizations.forEach((loc, index) => Object.assign(loc, credits[index]))
    await page.route('**/api/backoffice/courses/c1', route => route.fulfill(ok(course)))
    await page.route('**/api/backoffice/courses/c1/information', route => {
      const { localizations } = route.request().postDataJSON()
      course = {
        ...course,
        localizations: course.localizations.map(loc => ({ ...loc, ...localizations[loc.language] })),
      }
      return route.fulfill(ok(course))
    })
    const save = async () => {
      const reload = page.waitForResponse(response => new URL(response.url()).pathname === '/api/backoffice/courses/c1')
      await page.getByRole('button', { name: 'Save', exact: true }).click()
      await reload
    }
    await page.goto(`${base}/en-GB/course/c1`)
    await page.getByTestId('course-tab-info').click()
    const description = page.getByTestId('info-desc-en')
    const text = 'A'.repeat(2955)
    await description.fill(text)
    // A concurrent change must not be overwritten by the editor's original copy.
    credits[0].professorName = 'B. Lee'
    course.localizations[0].professorName = credits[0].professorName
    await save()
    assert.equal(course.localizations[0].shortDescription, text)
    assert.deepEqual(course.localizations.map(({ licensor, professorName }) => ({ licensor, professorName })), credits)
    await page.reload()
    assert.equal(await description.inputValue(), text)
    assert.equal(await page.getByText('2955 / 225', { exact: true }).count(), 0)
    await shot(page, 'course-information-reopened')
    for (const field of ['info-professor-en', 'info-professor-zh', 'info-licensor-en', 'info-licensor-zh']) {
      assert.equal(await page.getByTestId(field).count(), 0)
    }
  } finally {
    await context.close()
  }
})

test('course preview reflows without obscuring lessons or metadata in either language', async () => {
  const slug = 'ocean-' + 'current'.repeat(8)
  const projection = {
    id: 'c1', code: 'CRS-1', slug, title: 'Oceans and climate',
    titlesByLanguage: { 'en-GB': 'Oceans and climate', 'zh-CN': '海洋与气候' },
    detailByLanguage: {
      'en-GB': { licensor: 'Institute', professorName: 'A. Lee', provides: ['One', 'Two', 'Three', 'Four', 'Five', 'Six'] },
      'zh-CN': { professorName: '   ', provides: ['完整课程'] },
    },
    description: 'How do currents affect the climate?', whatYouLearn: ['Compare the currents'],
    learningLanguages: ['en-GB', 'zh-CN'], defaultContentLanguage: 'en-GB',
    lessonCount: 1, totalDurationSeconds: 60, plans: [],
    preview: { source: 'version', versionLabel: '1.1' },
    sections: [{ id: 's', lessons: [{
      id: 'lesson', title: 'Ocean currents', titlesByLanguage: { 'zh-CN': '探索洋流' },
      contents: [{ id: 'text', type: 'text', html: '<p>Currents</p>' }],
    }] }],
  }
  for (const locale of ['en-GB', 'zh-CN']) {
    const { context, page } = await open({width: 1440, height: 900}, locale)
    try {
      await page.route('**/api/backoffice/courses/c1/portal-preview/content?*', route => route.fulfill(ok(projection)))
      await page.goto(base + '/' + locale + '/portal-preview/c1?token=local-test')
      const preview = page.locator('[data-portal-preview]')
      await preview.getByRole('heading', {name: projection.titlesByLanguage[locale],exact:true}).waitFor()
      await preview.getByText(slug,{exact:true}).waitFor()
      const credits = preview.locator('aside li')
      if (locale === 'en-GB') {
        const items = await credits.allTextContents()
        assert.match(items[0], /Institute/)
        assert.match(items[1], /Professor.*A\. Lee/)
        assert.equal(items.length, 8)
        assert.deepEqual(await credits.locator('span + span').allTextContents(), ['One', 'Two', 'Three', 'Four', 'Five', 'Six'])
      } else {
        assert.equal(await credits.count(), 1)
        assert.match(await credits.first().textContent(), /完整课程/)
        assert.doesNotMatch(await preview.innerText(), /A\. Lee|Professor|教授|Institute/)
      }
      await page.evaluate(() => document.fonts.ready)
      for (const width of [1440, 880, 768, 390, 320]) {
        await page.setViewportSize({width,height:800})
        const result = await preview.evaluate(root => {
          const content = root.querySelector('article').closest('section').parentElement
          const side = root.querySelector('aside')
          const a = content.getBoundingClientRect()
          const b = side.getBoundingClientRect()
          const clipped = Array.from(root.querySelectorAll('article, h1, h2, h3, dd, a, video')).filter(el => {
            const r = el.getBoundingClientRect()
            return r.left < -1 || r.right > innerWidth + 1 || el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0
          }).map(el => el.tagName)
          return {
            clipped, overflow: root.scrollWidth > root.clientWidth + 1,
            beside: a.right <= b.left + 1, below: a.bottom <= b.top + 1,
          }
        })
        const label = locale + ' at ' + width + 'px'
        assert.deepEqual(result.clipped, [], label + ' clips content')
        assert.equal(result.overflow, false, label + ' overflows')
        assert.ok(result.beside || result.below, label + ' columns overlap')
        if (width <= 390) assert.ok(result.below, label + ' stacks metadata')
        if (width >= 1280) assert.ok(result.beside, label + ' keeps the desktop layout')
      }
    } finally {
      await context.close()
    }
  }
})

test('course overview limits follow the current draft in both languages and recover after failed saves', async () => {
  for (const locale of ['en-GB', 'zh-CN']) {
    const { context, page } = await open({ width: 1440, height: 880 }, locale)
    try {
      await page.route(url => url.origin !== base, route => route.abort())
      const course = structuredClone(DETAIL)
      course.localizations.forEach(loc => { loc.overview = '' })
      course.completeness.steps.courseInformation.complete = false
      course.completeness.issues = course.localizations.map(({ language }) => ({
        step: 'COURSE_INFORMATION', code: 'REQUIRED', field: 'overview', language, message: 'Required',
      }))
      let saves = 0
      await page.route('**/api/backoffice/courses/c1', route => route.fulfill(ok(course)))
      await page.route('**/api/backoffice/courses/c1/information', route => {
        if (++saves === 1) return route.fulfill(fail(503, 'INTERNAL_ERROR', 'Service unavailable'))
        const { localizations } = route.request().postDataJSON()
        course.localizations = course.localizations.map(loc => ({ ...loc, ...localizations[loc.language] }))
        course.completeness.issues = []
        return route.fulfill(ok(course))
      })
      await page.goto(`${base}/${locale}/course/c1`)
      const en = page.getByTestId('info-overview-en')
      const zh = page.getByTestId('info-overview-zh')
      const save = page.getByRole('button', { name: locale === 'en-GB' ? 'Save' : '保存', exact: true })
      const normalBorder = await page.getByTestId('info-desc-en').evaluate(el => getComputedStyle(el).borderColor)
      assert.equal(await en.getAttribute('aria-invalid'), 'true')
      assert.equal(await zh.getAttribute('aria-invalid'), 'true')
      await en.fill('a'.repeat(727))
      await zh.fill('中'.repeat(218))
      const failed = page.waitForResponse(response => response.url().endsWith('/c1/information'))
      await save.click()
      assert.equal((await failed).status(), 503)
      for (const count of [727, 218]) await page.getByText(`${count} / 1000`, { exact: true }).waitFor()
      assert.equal(await en.getAttribute('aria-invalid'), null)
      assert.equal(await zh.getAttribute('aria-invalid'), null)
      assert.equal(await en.evaluate(el => getComputedStyle(el).borderColor), normalBorder)
      await page.getByText('727 / 1000', { exact: true }).scrollIntoViewIfNeeded()
      await shot(page, 'overview-corrected-' + locale)
      const text = 'b'.repeat(999) + '🌏'
      await en.fill(text)
      await zh.fill('中'.repeat(1001))
      await save.click()
      assert.ok(await zh.evaluate(el => el === document.activeElement))
      assert.equal(await zh.inputValue(), '中'.repeat(1001))
      assert.equal(await en.getAttribute('aria-invalid'), null)
      await page.getByText(locale === 'en-GB' ? /1 character over/ : /超出 1 个字符/).waitFor()
      await shot(page, 'overview-limit-' + locale)
      assert.equal(saves, 1)
      await zh.fill('中'.repeat(1000))
      const reload = page.waitForResponse(response => response.url().endsWith('/courses/c1'))
      await save.click()
      await reload
      assert.equal(saves, 2)
      assert.equal(course.localizations[0].overview, text)
      assert.equal(course.localizations[1].overview, '中'.repeat(1000))
      await page.reload()
      assert.equal(await en.inputValue(), text)
      assert.equal(await zh.inputValue(), '中'.repeat(1000))
      assert.equal(await page.getByText('1000 / 1000', { exact: true }).count(), 2)
    } finally {
      await context.close()
    }
  }
})

test('lesson list drag reorder submits every lesson in the new order and reloads the numbering', async () => {
  const { context, page } = await open({ width: 1280, height: 800 })
  try {
    let course = structuredClone(DETAIL)
    course.lessons = course.lessons.map((lesson, index) => ({ ...lesson, sortOrder: index + 1 }))
    const reorders = []
    await page.route('**/api/backoffice/courses/c1', route => route.fulfill(ok(course)))
    await page.route('**/api/backoffice/courses/c1/lessons/reorder', route => {
      const { lessonIds } = route.request().postDataJSON()
      reorders.push(lessonIds)
      const byId = new Map(course.lessons.map(lesson => [lesson.id, lesson]))
      course = {
        ...course,
        lessons: lessonIds.map((id, index) => ({ ...byId.get(id), sortOrder: index + 1 })),
      }
      return route.fulfill(ok(course))
    })
    await page.goto(`${base}/en-GB/course/c1`)
    await page.getByTestId('course-tab-content').click()
    await page.getByTestId('lesson-drag-handle').first().waitFor()
    const order = () => page.getByTestId('lesson-row').evaluateAll(rows => rows.map(row => row.dataset.lessonCode))
    assert.deepEqual(await order(), ['LS-1', 'LS-2', 'LS-3', 'LS-4', 'LS-5'])

    const saved = page.waitForResponse(response =>
      new URL(response.url()).pathname.endsWith('/lessons/reorder') && response.request().method() === 'PUT')
    await page.getByTestId('lesson-drag-handle').nth(4).dragTo(page.getByTestId('lesson-row').first())
    assert.equal((await saved).status(), 200)
    await page.waitForFunction(() => document.querySelector('[data-testid="lesson-row"]')?.dataset.lessonCode === 'LS-5')
    assert.deepEqual(reorders, [['l5', 'l1', 'l2', 'l3', 'l4']], 'the whole new order is sent once')
    assert.deepEqual(await order(), ['LS-5', 'LS-1', 'LS-2', 'LS-3', 'LS-4'], 'the list comes back in the server order')
    assert.match(await page.getByTestId('lesson-row').first().locator('button').innerText(), /^1\. Modelling Life 5/)
    await shot(page, 'lessons-dragged')
  } finally {
    await context.close()
  }
})
