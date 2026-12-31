// 浏览器 E2E（真 Chromium + Vite dev server，API 在浏览器里假装）：BackOffice 每个模块只显示当前页面的语言。
// 检查的是浏览器最终渲染出来的文字，所以写死的文案、漏翻的 key、后端返回的句子、跟随浏览器语言的日期都会被抓到。
// 浏览器语言故意设成相反的语言。运行：npm run test:e2e:i18n（本地与 CI 共用）。
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { assertCoverage, compare, expected, LOCALES, checkSettingsRedirect, verify, writeEvidence } from './i18n-evidence.mjs'
import { chromium } from 'playwright'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))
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
  try {
    writeEvidence()
  } finally {
    await browser?.close()
    await server?.close()
  }
})

// 中文界面允许出现的英文：产品固定用词（AGENTS.md）和文件格式等专有名词。
const ZH_ALLOWED = ['Learning Guide BackOffice', 'Learning Guide', 'BackOffice', 'AI Tutor', 'HelpDesk', 'Help Desk', 'Portal', 'Improve Tutor', 'Stripe', 'Google Docs', 'Google', 'Wikimedia Commons', 'Markdown', 'OpenRouter', 'Lookup key', 'Word', 'Excel', 'LLM', 'FAQ', 'USD', 'AI', 'ID', 'URL', 'ZIP', 'JPG', 'PNG', 'WebM', 'MOV', 'MP4', 'MB', 'KB', 'zip', 'lgcourse', 'xlsx', 'csv', 'docx', 'px', 'mm', 'ss', 'EN', 'Top', 'en-GB', 'zh-CN', 'UTC']
const SWITCH_LABELS = ['Switch to English (UK)', '切换到简体中文']

function foreign(texts, locale, data) {
  return texts.filter((text) => {
    if (SWITCH_LABELS.includes(text)) return false
    let rest = text
    for (const value of [...data].sort((a, b) => b.length - a.length)) rest = rest.split(value).join(' ')
    if (locale === 'en-GB') return /[一-鿿]/.test(rest)
    for (const term of ZH_ALLOWED) rest = rest.split(term).join(' ')
    return /[A-Za-z]{2,}/.test(rest)
  })
}

async function rendered(page) {
  return page.evaluate(() => {
    const out = []
    const visible = (el) => {
      const style = getComputedStyle(el)
      if (style.display === 'none' || style.visibility === 'hidden') return false
      const box = el.getBoundingClientRect()
      return box.width > 1 && box.height > 1
    }
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement
      const text = node.textContent?.trim()
      if (!text || !parent || ['SCRIPT', 'STYLE', 'NOSCRIPT', 'OPTION'].includes(parent.tagName)) continue
      if (parent.closest("[hidden], .sr-only, [aria-hidden='true']")) continue
      if (parent.closest('code[lang="en"][translate="no"], cite[lang="en"]')) continue
      const collapsed = parent.closest('details:not([open])')
      if (collapsed && parent.closest('summary') !== collapsed.querySelector(':scope > summary')) continue
      if (visible(parent)) out.push(text)
    }
    for (const el of document.querySelectorAll('[placeholder], [aria-label], [title]')) {
      if (!visible(el) || el.closest('.anticon, .ant-segmented')) continue
      for (const name of ['placeholder', 'aria-label', 'title']) {
        const value = el.getAttribute(name)?.trim()
        if (value) out.push(value)
      }
    }
    return out
  })
}

async function expectOneLanguage(page, locale, label, fixtureData = []) {
  const texts = await rendered(page)
  assert.deepEqual(texts.filter(value => /\{\w+\}/u.test(value)), [], label + ' unresolved interpolation')
  const found = foreign(texts, locale, [...DATA, ...fixtureData])
  assert.deepEqual(found, [], `${label} (${locale}) 出现了另一种语言的文字`)
}

const ok = (data, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify({ success: true, data, error: null }) })
const fail = (status, code, message) => ({ status, contentType: 'application/json', body: JSON.stringify({ success: false, data: null, error: { code, message } }) })

// 课程内容、人名是数据不是界面文案。
const DATA = ['Olive', 'olive@example.com', 'Modelling Life', '生命建模', 'CRS-1', 'LS-1', 'V1.0', 'L1', 'L2', 'name@company.com', 'name@example.com', '学习点一', 'Point one', 'Science', 'x.mp4', 'modelling-life', 'k1', 'Garfinkel, Shevtsov, Guo']
const SESSION = { employee: { employeeId: 'e1', loginEmail: 'olive@example.com', role: 'ADMIN', displayName: 'Olive', accountStatus: 'ACTIVE', emailVerification: 'VERIFIED', displayStatus: 'Active', isBootstrapAdmin: false }, sidebarState: 'expanded' }
const WHEN = '2026-11-02T08:30:00.000Z'
const SUMMARY = { id: 'c1', code: 'CRS-1', slug: 'modelling-life', title: 'Modelling Life', subtitle: null, category: { id: 'cat', name: 'Science' }, learningMode: 'VIDEO_AND_TEXT', learningLanguages: ['en-GB', 'zh-CN'], lessonCount: 1, lifecycleStatus: 'PUBLISHED', liveStatus: 'ONLINE', liveVersionId: 'v1', liveVersionLabel: 'V1.0', liveVersionWentLiveAt: WHEN, hasDraft: true, trialEnabled: true, published: true, updatedAt: WHEN }
const lessonLocs = (language, title) => ({ language, title, description: title, textHtml: '<h1>x</h1>', videoAssetId: 'a1', video: { id: 'a1', originalName: 'x.mp4', size: 1024, mimeType: 'video/mp4', extension: 'mp4', createdAt: WHEN }, videoDurationSeconds: 60 })
const LESSON = { id: 'l1', code: 'LS-1', sortOrder: 0, localizations: [lessonLocs('en-GB', 'Modelling Life'), lessonLocs('zh-CN', '生命建模')], exhibits: [], readings: [], questions: [], applicationTest: null, learningPoints: [{ id: 'p1', language: 'en-GB', code: 'L1', title: 'Point one', source: 'MANUAL', timeSeconds: 10 }, { id: 'p2', language: 'zh-CN', code: 'L1', title: '学习点一', source: 'MANUAL', timeSeconds: 10 }], triggers: [] }
const DETAIL = {
  ...SUMMARY, defaultContentLanguage: 'en-GB', categoryId: 'cat', cover: null, localizations: [{ language: 'en-GB', title: 'Modelling Life', shortDescription: 'Modelling Life', overview: 'Modelling Life', whatYouLearn: [], provides: [] }, { language: 'zh-CN', title: '生命建模', shortDescription: '生命建模', overview: '生命建模', whatYouLearn: [], provides: [] }],
  lessons: [LESSON], plans: [], trialRows: [],
  completeness: { steps: { courseInformation: { complete: true, missing: [] }, content: { complete: false, missing: ['Lesson LS-1: title is required (en-GB)'], lessons: [{ lessonId: 'l1', code: 'LS-1', studyComplete: true, understandingComplete: false, missing: ['Lesson LS-1: application test needs a question'] }] }, trial: { complete: true, missing: [] } }, completedSteps: 2, canPublish: false, publishBlockers: [] },
}
const TRIAL = { enabled: true, learningMode: 'VIDEO_AND_TEXT', learningLanguages: ['en-GB', 'zh-CN'], rows: [{ lessonId: 'l1', code: 'LS-1', index: 1, title: 'Modelling Life', videoDurationSeconds: 60, inTrial: true, videoCutoffSeconds: 30, textCutoffLearningPointId: null, textCutoffCode: null, status: 'READY', learningPoints: [] }] }
const VERSIONS = [{ id: 'v1', versionNo: 1, versionLabel: 'V1.0', versionSeries: 1, versionMinor: 0, sourceEnvironment: null, sourceVersionLabel: null, wentLiveAt: WHEN, exportedAt: null, createdAt: WHEN, isLive: true }]
const HISTORY = { items: [{ id: 'h1', time: WHEN, operator: 'Olive', action: 'PUBLISH', versionNo: 1, detail: { versionLabel: 'V1.0' } }], total: 1, page: 1, pages: 1 }
const POPULAR = { items: [], publishedAt: WHEN, publishedBy: 'Olive' }
const BANNER = { enabled: false, courseId: null, localized: null, publishedAt: WHEN, publishedBy: 'Olive', invalid: false, course: null }
const HOMEPAGE = { enabled: false, slides: null, publishedAt: WHEN, publishedBy: 'Olive' }
const KS_COURSE = { id: 'k1', title: 'Modelling Life', description: null, externalId: 'modelling-life', createdAt: WHEN, updatedAt: WHEN }

async function open(locale, overrides = {}) {
  const context = await browser.newContext({ locale: LOCALES.find(other => other !== locale), timezoneId: 'Asia/Shanghai', viewport: { width: 1440, height: 1000 } })
  const page = await context.newPage()
  page.on('pageerror', (error) => console.error('pageerror', error.message))
  await page.route((url) => url.pathname.startsWith('/api/'), (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname
    if (overrides[path]) return route.fulfill(overrides[path](route))
    if (path === '/api/preferences/locale') return route.fulfill(ok({}))
    if (path === '/api/session') return route.fulfill(ok(SESSION))
    if (path === '/api/backoffice/courses/categories') return route.fulfill(ok([{ id: 'cat', name: 'Science' }]))
    if (path === '/api/backoffice/courses') return route.fulfill(ok({ courses: [SUMMARY], total: 1, page: 1, pages: 1, counts: { total: 1, draft: 0, published: 1, online: 1, hidden: 0, offline: 0, notPublished: 0 } }))
    if (path === '/api/backoffice/courses/c1') return route.fulfill(ok(DETAIL))
    if (path === '/api/backoffice/courses/c1/lessons/l1/video-segments') {
      return route.fulfill(ok({ videoRevision: '1', segments: [{ id: 'segment-1', assetId: 'a1', durationSeconds: 60, originalName: 'x.mp4' }] }))
    }
    if (path === '/api/backoffice/courses/c1/trial') return route.fulfill(ok(TRIAL))
    if (path === '/api/backoffice/courses/c1/versions') return route.fulfill(ok(VERSIONS))
    if (path === '/api/backoffice/courses/c1/history') return route.fulfill(ok(HISTORY))
    if (path === '/api/backoffice/operations/popular-courses') return route.fulfill(ok(POPULAR))
    if (path === '/api/backoffice/operations/discovery-banner') return route.fulfill(ok(BANNER))
    if (path === '/api/backoffice/operations/homepage-banners') return route.fulfill(ok(HOMEPAGE))
    if (path === '/api/courses') return route.fulfill(ok([KS_COURSE]))
    if (path === '/api/courses/k1') return route.fulfill(ok({ ...KS_COURSE, pages: [] }))
    if (path === '/api/courses/k1/releases') return route.fulfill(ok([{ id: 'r1', versionTag: 'V1.0', revisionNotes: 'Modelling Life', createdAt: WHEN, isActive: true, isTestSelected: false, isEditing: false }]))
    if (path === '/api/sync/external-courses') return route.fulfill(ok([{ externalId: 'modelling-life', title: 'Modelling Life', localCourseId: 'k1', status: 'synced' }]))
    if (path === '/api/sync/course-titles') return route.fulfill(ok({ created: 0, courseCreated: 0, updated: 0, staleMarked: 0, unchanged: true }))
    if (path === '/api/tags') return route.fulfill(ok([]))
    if (path === '/api/ai/tutors') return route.fulfill(ok([{ courseId: 'k1', title: 'Modelling Life', online: true, externalId: 'modelling-life', hasLiveRelease: true, available: true, blockedReason: null }]))
    if (path === '/api/ai/models') return route.fulfill(ok([]))
    if (path === '/api/ai/prompts') return route.fulfill(ok([]))
    return route.fulfill(fail(404, 'NOT_FOUND', '请求的资源不存在'))
  })
  return { context, page }
}

const PAGES = [
  ['课程列表', 'course'],
  ['课程编辑', 'course/c1'],
  ['运营位', 'operations'],
  ['Knowledge', 'knowledge'],
  ['AI Tutor', 'ai-tutor'],
  ['学员管理', 'student'],
  ['HelpDesk', 'help-desk'],
  ['设置', 'settings'],
  ['登录', 'sign-in'],
]

const switchChecks = [
  ['button.localeButton', 'shell.switchLanguage', 'aria-label'],
  ['button.localeButton', 'shell.switchLanguage', 'title'],
]
function overview(locale) {
  const zh = locale === 'zh-CN'
  return {
    course: [
      ['[data-testid="course-overview-page"] h1', 'legacy.overview', 'text', {}, zh ? '课程概览' : 'Course Overview'],
      ['[data-testid="course-overview-page"] .course-ui-overviewFilters select.filterSelect[aria-label]', 'legacy.category', 'aria-label', {}, zh ? '分类' : 'Category'],
    ],
    'course/c1': [
      ['.course-ui-crumb', 'course.ui.header.breadcrumb', 'aria-label'],
      ['button.course-ui-copy', 'course.ui.header.copyId', 'title'],
      ['button.course-ui-copy', 'course.ui.header.copyId', 'aria-label'],
    ],
    operations: [['main h1', 'operations.title']],
    knowledge: [['main button.ant-btn-primary:has(.anticon-sync)', 'knowledge.sync.button']],
    'ai-tutor': [['main [role="switch"]', 'aiTutor.online', 'aria-label']],
    student: [
      ['[data-testid="students-page"] h1', 'students.title'],
      ['[data-testid="students-page"] input[type="search"]', 'students.searchPlaceholder', 'placeholder'],
      ['[data-testid="students-page"] input[type="search"]', 'students.searchLabel', 'aria-label'],
      ['[data-testid="students-error"] button', 'students.retry'],
    ],
    'help-desk': [['.hdHeader h1', 'helpDesk.title'], ['.hdTabs', 'helpDesk.title', 'aria-label']],
    settings: [
      ['main h1', 'employees.title'],
      ['main input[type="search"]', 'employees.searchPlaceholder', 'placeholder'],
    ],
    'sign-in': [
      ['.authIntro h1', 'signIn.title'],
      ['#sign-in-email', 'signIn.emailPlaceholder', 'placeholder'],
      ['#sign-in-password', 'signIn.passwordPlaceholder', 'placeholder'],
      ['.inputShell .iconButton', 'signIn.showPassword', 'title'],
      ['.inputShell .iconButton', 'signIn.showPassword', 'aria-label'],
    ],
  }
}
function morePages(locale) {
  const zh = locale === 'zh-CN'
  const legacy = (selector, key, cn, en) => [selector, 'legacy.' + key, 'text', {}, zh ? cn : en]
  return [
    ['activate', 'missing-token', [
      ['.authCard a.button', 'activate.goSignIn'],
      ['.authTitle', 'activate.invalidTitle'],
      ['.authSubtitle', 'activate.missingToken'],
    ]],
    ['forgot-password', 'form', [
      ['.authTitle', 'forgot.title'],
      ['.authSubtitle', 'forgot.subtitle'],
      ['.authCard input[type=email]', 'signIn.emailPlaceholder', 'placeholder'],
      ['.authCard button[type=submit]', 'forgot.submit'],
    ]],
    ['reset-password', 'missing-token', [
      ['.authCard a.button', 'activate.goSignIn'],
      ['.authTitle', 'reset.invalidTitle'],
      ['.authSubtitle', 'reset.invalidBody'],
    ]],
    ['portal-preview/:courseId', 'missing-token', [
      legacy('h1 + p + a', 'portalPreview.back', '返回课程编辑', 'Back to course editor'),
      legacy('h1', 'portalPreview.unavailable', '预览不可用', 'Preview unavailable'),
      legacy('h1 + p', 'portalPreview.missing', '预览链接缺少课程或令牌。', 'The preview link is missing a course or token.'),
    ]],
    ['course/:courseId/preview', 'draft', [
      legacy('main .card nav a', 'preview.back', '← 返回编辑', '← Back to editor'),
      legacy('main .card nav button', 'preview.open', '在 Portal 中预览', 'Preview in Portal'),
      legacy('main .card nav span:last-of-type', 'preview.draft', '学员视角预览（草稿）', 'Learner view preview (draft)'),
      ['main .card h1', 'fixture.course.title', 'text', {}, SUMMARY.title],
    ]],
    ['order', 'empty', [
      ['#order-page-heading', 'orders.title'],
      ['main input[type=search]', 'orders.search', 'placeholder'],
      ['main input[type=search]', 'orders.search', 'aria-label'],
      ['.orderTable[aria-busy=false] .orderTableMessage', 'orders.empty'],
    ]],
    ['settings/employee-account', 'direct', overview(locale).settings],
    ['settings/payment-gateway', 'information', [
      ['main h1', 'settings.paymentGatewayTitle'],
      ['main .cardSubtitle', 'settings.paymentGatewayBody'],
    ]],
    ['settings/notification-configuration', 'templates', [
      ['main h1', 'notification.title'],
      ['.notificationTabs', 'notification.title', 'aria-label'],
    ]],
    ['settings/learning-access', 'load-error', [
      ['[data-testid=learning-access-page] h1', 'learningAccess.title'],
      ['[data-testid=learning-access-page] .cardSubtitle', 'learningAccess.subtitle'],
      ['[data-testid=learning-access-page] [role=alert] button', 'learningAccess.retry'],
    ]],
    ['settings/sandbox-reset', 'unavailable', [
      ['[data-testid=sandbox-reset-unavailable] h1', 'settings.sandboxResetTitle'],
      ['[data-testid=sandbox-reset-unavailable] p', 'settings.sandboxResetUnavailable'],
    ]],
  ]
}

// A real template response can contain English rules even in a Chinese session.
// Keep learner copy separate from the operator's locale throughout the edit flow.
for (const locale of LOCALES) {
  test('Notification rules, bilingual preview and history ' + locale, async () => {
    const id = 'SUB_RENEWAL_SUCCESS'
    const route = 'settings/notification-configuration'
    const key = 'notification.catalogue.' + id
    const template = {
      id, category: 'subscription', locked: true, enabled: true, emailEnabled: false,
      channels: ['in_app', 'email'], buttonLink: '/account', variables: ['plan_name'],
      name: 'Old name', triggerText: 'Old trigger', recipientText: 'Old recipient', sendsText: 'Old frequency',
      en: { title: 'Notice', message: 'Confirmed', subject: 'Renewed', emailBody: '{{plan_name}}' },
      zh: { title: '通知', message: '已确认', subject: '已续费', emailBody: '{{plan_name}}' },
    }
    const entry = {
      id: 'record', templateId: id, notificationName: template.name, recipientEmail: 'qa@example.test',
      channel: 'in_app', category: 'subscription', status: 'delivered', occurredAt: '2026-12-18T02:00:00Z',
    }
    const { context, page } = await open(locale, {
      '/api/backoffice/notifications/templates': () => ok({ templates: [template] }),
      '/api/backoffice/notifications/broadcasts': () => ok({ broadcasts: [], total: 0 }),
      '/api/backoffice/notifications/send-log': () => ok({ items: [entry], total: 1 }),
    })
    try {
      await page.goto(base + '/' + locale + '/' + route)
      await verify(page, locale, route, 'system list', [
        ['.notificationName', key + '.name'],
        ['.notificationTriggerClamp', key + '.triggerText', 'title'],
        ['.notificationStatusCell [role=switch]', key + '.name', 'aria-label'],
      ], { opposite: true })
      await page.getByTestId('notification-edit-' + id).click()
      await page.getByRole('tab', { name: expected(locale, 'notification.editor.email'), exact: true }).click()
      for (const language of [locale, ...LOCALES.filter(other => other !== locale)]) {
        if (language !== locale) await page.locator('.notificationLangButton[aria-pressed=false]').click()
        await verify(page, locale, route, 'email ' + language, [
          ['.notificationBreadcrumb span:last-child', key + '.name'],
          ['.notificationEditorTitle', key + '.name'],
          ['.notificationSystemField:nth-child(1) .notificationSystemValue', key + '.triggerText'],
          ['.notificationSystemField:nth-child(2) .notificationSystemValue', key + '.recipientText'],
          ['.notificationSystemField:nth-child(3) .notificationSystemValue', key + '.sendsText'],
          ['.notificationPreviewHead > span:first-child', 'notification.preview.title'],
          ['.notificationMailBody', 'copy language', 'lang', {}, language],
          ['.notificationMailSubject', 'subject', 'text', {}, template[language.split('-')[0]].subject],
          ['.notificationMailText', 'plan', 'text', {}, expected(language, 'notification.preview.samplePlan')],
          ['.notificationMailFooter', 'footer', 'text', {}, expected(language, 'notification.preview.emailFooter')],
        ])
      }
      await page.locator('.notificationCrumbLink').click()
      await page.getByRole('button', { name: expected(locale, 'notification.tabs.sendLog'), exact: true }).click()
      await verify(page, locale, route, 'send log', [
        ['.notificationLogNotificationCell > div:first-child > span:first-child', key + '.name'],
      ])
      for (const width of [1450, 390]) {
        await page.setViewportSize({ width, height: 900 })
        const overlap = await page.locator('.notificationDateTime').evaluate(cell => {
          const range = document.createRange()
          range.selectNodeContents(cell)
          return range.getBoundingClientRect().right > cell.nextElementSibling.getBoundingClientRect().left
        })
        assert.equal(overlap, false, locale + ' date overlaps recipient at ' + width)
      }
    } finally {
      await context.close()
    }
  })
}

for (const locale of LOCALES) {
  test('Additional routes ' + locale, async t => {
    const { context, page } = await open(locale, {
      '/api/orders': () => ok({ items: [], categories: [], total: 0, page: 1 }),
      '/api/backoffice/courses/c1/preview': () => ok({
        ...DETAIL, lessons: [], lessonCount: 0, trial: { enabled: false }, whatYouLearn: [], provides: [],
      }),
      '/api/backoffice/sandbox/reset': () => fail(403, 'FORBIDDEN', ''),
    })
    try {
      for (const [route, state, controls] of morePages(locale)) {
        await t.test(route, async () => {
          const path = route.replace(':courseId', 'c1')
          await page.goto(base + '/' + locale + '/' + path)
          const checks = route.startsWith('portal-preview/') ? controls : [...controls, ...switchChecks]
          await verify(page, locale, route, state, checks, { path, opposite: true })
        })
      }
    } finally {
      await context.close()
    }
  })
}

const templates = { 'course/c1': 'course/:courseId', 'help-desk': 'help-desk/:ticketId?' }
for (const locale of LOCALES) {
  test(`BackOffice ${locale}：每个模块都只显示当前语言，<html lang> 跟随`, async () => {
    const { context, page } = await open(locale)
    try {
      for (const [label, path] of PAGES) {
        await page.goto(`${base}/${locale}/${path}`)
        const target = path === 'settings' ? 'settings/employee-account' : path
        if (target !== path) await checkSettingsRedirect(page, locale, target)
        await verify(page, locale, templates[path] ?? target, path === 'student' ? 'load-error' : 'landing',
          [...overview(locale)[path], ...switchChecks], { path: target, opposite: true })
        await expectOneLanguage(page, locale, label)
      }
    } finally {
      await context.close()
    }
  })

  test(`课程编辑 ${locale}：内容、试看、版本各区块只显示当前语言，日期不跟浏览器语言`, async () => {
    const { context, page } = await open(locale)
    try {
      await page.goto(`${base}/${locale}/course/c1`)
      await page.getByTestId('course-tab-content').waitFor()
      const tabs = await page.locator('section button, nav button, [role="tab"]').allInnerTexts()
      for (const name of locale === 'zh-CN' ? ['课程内容', '试看设置', '版本与发布'] : ['Course Content', 'Trial', 'Versions']) {
        const tab = page.getByRole('button', { name: new RegExp(name) }).first()
        if (await tab.count()) {
          await tab.click()
          if (name === '课程内容' || name === 'Course Content') {
            await page.getByTestId('lesson-video-list').getByText('x.mp4').first().waitFor()
            const help = page.locator('details').filter({ hasText: 'Modeling Life' }).first()
            await help.locator('summary').click()
            await help.getByText(locale === 'zh-CN' ? '介绍状态空间的入门读物。' : 'An introduction to state spaces.').waitFor()
            const typeToken = help.locator('code[lang="en"][translate="no"]').getByText('Book', { exact: true }).first()
            await typeToken.waitFor()
          }
          const id = { 课程内容: 'content', 'Course Content': 'content', 试看设置: 'trial', Trial: 'trial', 版本与发布: 'versions', Versions: 'versions' }[name]
          const label = name === 'Versions' ? 'Versions & publishing' : name
          const checks = [
            [`[data-testid="course-tab-${id}"] > span:not([class])`, 'legacy.tab.' + id, 'text', {}, label],
            [`[data-testid="course-tab-${id}"]`, 'selected', 'aria-pressed', {}, 'true'],
          ]
          await page.getByTestId('course-tab-panel-' + id).waitFor()
          if (id === 'content') checks.push(['label[for="course-content-language"]', 'legacy.contentLanguage', 'text', {}, locale === 'zh-CN' ? '内容语言' : 'Content language'])
          await verify(page, locale, 'course/:courseId', id, checks, { path: 'course/c1' })
          await expectOneLanguage(page, locale, `课程编辑/${name}`)
          if (id === 'content') {
            for (const [language, suffix, title] of [['zh-CN', 'zh', '生命建模'], ['en-GB', 'en', 'Modelling Life']]) {
              await page.locator('#course-content-language').selectOption(language)
              await verify(page, locale, 'course/:courseId', 'content-' + language, [
                ['#course-content-language', 'fixture.contentLanguage', 'inputValue', {}, language],
                ['[data-testid=lesson-title-' + suffix + ']', 'fixture.lessonTitle', 'inputValue', {}, title],
                ['[data-testid=save-study]', 'common.save'],
                ...switchChecks,
              ], { path: 'course/c1', opposite: true })
            }
          }
        } else {
          assert.fail(`没找到区块 ${name}，当前按钮：${tabs.join(' | ')}`)
        }
      }
    } finally {
      await context.close()
    }
  })
}

// Knowledge 的「同步」按钮：失败时后端的句子直接弹给用户。
const syncFailure = [['.ant-message-error .ant-message-custom-content > span:last-child, .ant-message-custom-content.ant-message-error > span:last-child', 'knowledge.sync.catalogueFailed']]
async function syncKnowledge(page, locale) {
  await page.goto(`${base}/${locale}/knowledge`)
  await page.getByRole('button', { name: locale === 'zh-CN' ? '同步课程标题' : 'Sync course titles' }).click()
}

test('后端中文报错：英文页面看到英文，没有译文时给通用提示，绝不显示中文', async () => {
  const known = await open('en-GB', { '/api/sync/external-courses': () => fail(404, 'NOT_FOUND', '课程不存在') })
  try {
    await syncKnowledge(known.page, 'en-GB')
    await known.page.getByText('Could not refresh the course catalogue. Try again.').first().waitFor()
    await verify(known.page, 'en-GB', 'knowledge', 'sync-not-found', syncFailure)
    await expectOneLanguage(known.page, 'en-GB', 'Knowledge 报错')
  } finally {
    await known.context.close()
  }
  const unknown = await open('en-GB', { '/api/sync/external-courses': () => fail(500, 'INTERNAL_ERROR', '某个从没见过的后端报错') })
  try {
    await syncKnowledge(unknown.page, 'en-GB')
    await unknown.page.getByText('Could not refresh the course catalogue. Try again.').first().waitFor()
    await verify(unknown.page, 'en-GB', 'knowledge', 'sync-unknown', syncFailure)
    await expectOneLanguage(unknown.page, 'en-GB', 'Knowledge 未知报错')
  } finally {
    await unknown.context.close()
  }
})

test('后端英文报错：中文页面不显示英文句子', async () => {
  const { context, page } = await open('zh-CN', { '/api/sync/external-courses': () => fail(500, 'INTERNAL_ERROR', 'Connection terminated unexpectedly') })
  try {
    await syncKnowledge(page, 'zh-CN')
    await page.getByText('无法刷新课程目录，请重试。').first().waitFor()
    await verify(page, 'zh-CN', 'knowledge', 'sync-unknown', syncFailure)
    await expectOneLanguage(page, 'zh-CN', 'Knowledge 英文报错')
  } finally {
    await context.close()
  }
})

for (const [locale, message, expected] of [
  ['en-GB', '课程不存在', 'Could not load course: This course no longer exists.'],
  ['zh-CN', 'Course not found', '课程加载失败: 这门课程已不存在。'],
]) {
  test(`课程加载失败 ${locale}：按服务端错误码翻译`, async () => {
    const { context, page } = await open(locale, { '/api/backoffice/courses/c1': () => fail(404, 'COURSE_NOT_FOUND', message) })
    try {
      await page.goto(`${base}/${locale}/course/c1`)
      const diagnostic = '(COURSE_NOT_FOUND · HTTP 404)'
      await page.getByText(expected).first().waitFor()
      await verify(page, locale, 'course/:courseId', 'not-found', [
        ['main p[role=alert]', 'legacy.course.loadFailure', 'text', {}, expected + ' ' + diagnostic],
      ], { path: 'course/c1', opposite: true })
      await expectOneLanguage(page, locale, '课程加载失败', [diagnostic])
    } finally {
      await context.close()
    }
  })
}

async function publishedDate(page, locale) {
  const formatted = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Shanghai',
  }).format(new Date(WHEN))
  const label = locale === 'zh-CN' ? '最近发布' : 'Last published'
  const operator = locale === 'zh-CN' ? '操作人' : 'Operator'
  await verify(page, locale, 'operations', 'published-date', [
    ['.tableScroll + p', 'legacy.publishDate', 'text', {}, label + ': ' + formatted + ' · ' + operator + ': Olive'],
  ], { opposite: true })
}

test('日期按页面语言显示，不跟浏览器语言', async () => {
  const en = await open('en-GB')
  try {
    await en.page.goto(`${base}/en-GB/operations`)
    await en.page.getByText(/Last published: \d+ Nov 2026, \d\d:\d\d/).first().waitFor()
    await publishedDate(en.page, 'en-GB')
  } finally {
    await en.context.close()
  }
  const zh = await open('zh-CN')
  try {
    await zh.page.goto(`${base}/zh-CN/operations`)
    await zh.page.getByText(/最近发布: 2026年11月\d+日/).first().waitFor()
    await publishedDate(zh.page, 'zh-CN')
  } finally {
    await zh.context.close()
  }
})

const crashChecks = [
  ['.ant-result-title', 'errorBoundary.title'],
  ['.ant-result-extra button', 'errorBoundary.reload'],
]
test('页面崩溃时的错误页也是当前语言', async () => {
  const broken = () => ok({ ...DETAIL, completeness: undefined })
  const en = await open('en-GB', { '/api/backoffice/courses/c1': broken })
  try {
    await en.page.goto(`${base}/en-GB/course/c1`)
    await en.page.getByRole('button', { name: 'Reload' }).waitFor()
    await en.page.getByText('This page could not be displayed').waitFor()
    await verify(en.page, 'en-GB', 'course/:courseId', 'render-error', crashChecks, { path: 'course/c1' })
  } finally {
    await en.context.close()
  }
  const zh = await open('zh-CN', { '/api/backoffice/courses/c1': broken })
  try {
    await zh.page.goto(`${base}/zh-CN/course/c1`)
    await zh.page.getByText('页面渲染异常').waitFor()
    await verify(zh.page, 'zh-CN', 'course/:courseId', 'render-error', crashChecks, { path: 'course/c1' })
  } finally {
    await zh.context.close()
  }
})

test('语言切换：点一下整页换语言，语言名称也跟着换', async () => {
  const { context, page } = await open('en-GB')
  try {
    await page.goto(`${base}/en-GB/course`)
    await page.getByRole('cell', { name: 'English, Chinese' }).first().waitFor()
    await page.getByRole('button', { name: '切换到简体中文' }).click()
    await page.waitForURL(/\/zh-CN\/course/)
    await page.getByRole('cell', { name: '英文, 中文' }).first().waitFor()
    assert.equal(await page.evaluate(() => document.documentElement.lang), 'zh-CN')
    await expectOneLanguage(page, 'zh-CN', '切换后的课程列表')
  } finally {
    await context.close()
  }
})

const dates = Array.from({ length: 7 }, (_, i) => '2026-12-' + String(i + 4).padStart(2, '0'))
const reportBase = { startDate: dates[0], endDate: dates.at(-1), timeZone: 'Asia/Hong_Kong', ordersAvailable: true, coverageStatus: 'complete' }
const studentReport = {
  ...reportBase, todayRegistrations: 12, todayDate: '2026-12-11', uniqueVisitors: 7, newRegistrations: 2,
  totalRegisteredStudents: 1001, newPayingStudents: null,
  daily: dates.map((date, i) => ({ date, visitors: i + 1, registrations: i === 0 ? 2 : 0, paying: null })),
}
const reportNav = [
  ['.reportPage h1', 'reporting.title'],
  ['.reportFilters nav', 'reporting.choose', 'aria-label'],
  ['.reportFilters nav button:nth-child(1)', 'reporting.students'],
  ['.reportFilters nav button:nth-child(2)', 'reporting.courses'],
  ['.reportFilters nav button:nth-child(3)', 'reporting.orders'],
]
const reportButton = (page, tab) => page.locator('.reportFilters nav button').nth(tab)

for (const locale of LOCALES) {
  test(`Reporting ${locale}: configured metrics, chart access, missing values, empty periods and retry`, async () => {
    let scenario = 'normal'
    const { context, page } = await open(locale, {
      '/api/reporting/students': () => scenario === 'error'
        ? fail(504, 'REPORTING_TIMEOUT', 'source unavailable')
        : ok({ ...studentReport, todayRegistrations: scenario === 'zero' ? 0 : 12 }),
      '/api/reporting/course-views': () => {
        if (scenario === 'unverified') return ok({ ...reportBase, coverageStatus: 'unavailable',
          coverageReason: 'ANALYTICS_NO_VERIFIED_DATA', totalViews: null, uniqueViewers: null, coursesViewed: null,
          courses: [], daily: dates.map(date => ({ date, views: null })) })
        const empty = scenario === 'empty'
        return ok({ ...reportBase, totalViews: empty ? 0 : 6, uniqueViewers: empty ? 0 : 3, coursesViewed: empty ? 0 : 1,
          courses: empty ? [] : [{ courseId: 'c1', courseName: 'Modelling Life', totalViews: 6, uniqueViewers: 3 }],
          daily: dates.map((date, i) => ({ date, views: empty || i ? 0 : 6 })) })
      },
      '/api/reporting/orders': () => ok({ ...reportBase, scope: 'order_records', currency: 'USD',
        recordedAmountMinor: 12345, recordedOrders: 3, undatedOrders: 2,
        daily: dates.map((date, i) => ({ date, recordedOrders: i ? 0 : 3 })) }),
    })
    try {
      const label = key => expected(locale, 'reporting.' + key)
      const literal = (selector, key, value) => [selector, key, 'text', {}, value]
      await page.goto(`${base}/${locale}/reporting`)
      await page.locator('.reportPage time').waitFor()
      await expectOneLanguage(page, locale, 'reporting')
      const point = { date: dates[0], label: label('visitors'), value: '1' }
      await verify(page, locale, 'reporting', 'students', [
        ...reportNav,
        literal('.reportPage p:has(time)', 'reporting.today+todayHint', `${label('today')} · 12 · 2026-12-11 ${label('todayHint')}`),
        ['.reportKpi:nth-child(1) dt', 'reporting.uniqueVisitors'],
        ['.reportKpi:nth-child(3) dd span', 'reporting.unavailable', 'title'],
        ['.reportKpi:nth-child(3) dd span', 'reporting.unavailable', 'aria-label'],
        ['.reportPlot svg', 'reporting.visitors', 'aria-label'],
        ['.reportPlot rect >> nth=0', 'reporting.chartPoint', 'aria-label', point],
        ['.reportChartHint', 'reporting.chartHint'],
      ], { opposite: true })
      await page.locator('.reportPlot rect').first().focus()
      await page.keyboard.press('ArrowRight')
      await verify(page, locale, 'reporting', 'chart-keyboard', [
        ['.reportPlot output', 'reporting.chartPoint', 'text', { ...point, date: dates[1], value: '2' }],
      ])
      await reportButton(page, 1).click()
      await verify(page, locale, 'reporting', 'ranking', [
        ['.reportRankingHead span:first-child', 'reporting.course'],
        literal('.reportInsight strong', 'format.percent', new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 }).format(1)),
        ['.reportCompare', 'reporting.comparison', 'aria-label',
          { views: label('views'), total: '6', viewers: label('viewers'), unique: '3' }],
        ['.reportRatio', 'reporting.perViewer', 'text', { value: '2.0' }],
      ])
      await reportButton(page, 2).click()
      await page.locator('.reportNotice[role=status]').waitFor()
      await verify(page, locale, 'reporting', 'dated-orders', [
        literal('.reportKpi:nth-child(2) dt', 'reporting.datedSubtotal+paidTotal', expected(locale, 'reporting.datedSubtotal', { label: label('paidTotal') }) + ' · USD'),
        literal('.reportKpi:nth-child(2) dd', 'USD', new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD' }).format(123.45)),
        literal('.reportNotice[role=status]', 'reporting.undatedNotice', label('undatedNotice') + ' · 2'),
      ])
      scenario = 'empty'
      await reportButton(page, 1).click()
      await verify(page, locale, 'reporting', 'verified-empty', [
        ['.reportCourseGrid section:first-child p[role=status]', 'reporting.empty'],
        ['.reportCourseGrid section:nth-child(2) p', 'reporting.verifiedEmpty'],
      ])
      scenario = 'error'
      await reportButton(page, 0).click()
      await verify(page, locale, 'reporting', 'error', [
        ['.reportPage .reportNotice[role=status] span', 'reporting.diagnostics.REPORTING_TIMEOUT'],
        literal('.reportPage .reportNotice code', 'diagnostic', 'REPORTING_TIMEOUT'),
        ['.reportPage .reportNotice + button', 'reporting.retry'],
      ])
      scenario = 'zero'
      await page.locator('.reportPage .reportNotice + button').click()
      await verify(page, locale, 'reporting', 'retry-zero', [
        literal('.reportPage p:has(time)', 'reporting.today+todayHint', `${label('today')} · 0 · 2026-12-11 ${label('todayHint')}`),
      ])
      scenario = 'unverified'
      await reportButton(page, 1).click()
      await verify(page, locale, 'reporting', 'unverified-empty', [
        ['.reportPage .reportNotice[role=status] span', 'reporting.diagnostics.ANALYTICS_NO_VERIFIED_DATA'],
        literal('.reportPage .reportNotice code', 'diagnostic', 'ANALYTICS_NO_VERIFIED_DATA'),
        literal('.reportKpi:first-child dd', 'unknown-count', '—'),
      ])
      await expectOneLanguage(page, locale, 'reporting diagnosis')
    } finally {
      await context.close()
    }
  })

  test(`Configured switch and reload preserve route and language from ${locale}`, async () => {
    const { context, page } = await open(locale)
    const target = LOCALES.find(other => other !== locale)
    try {
      const suffix = '/course?qa=1#overview'
      await page.goto(base + '/' + locale + suffix)
      await verify(page, locale, 'course', 'before-switch', [...overview(locale).course, ...switchChecks], { opposite: true })
      await page.locator('button.localeButton').click()
      await page.waitForURL(base + '/' + target + suffix)
      await page.locator('html[lang="' + target + '"]').waitFor()
      await verify(page, target, 'course', 'after-switch', [...overview(target).course, ...switchChecks])
      await page.reload()
      await page.locator('[data-testid="course-overview-page"]').waitFor()
      assert.equal(page.url(), base + '/' + target + suffix)
      await verify(page, target, 'course', 'reload', [...overview(target).course, ...switchChecks])
    } finally {
      await context.close()
    }
  })
}

test('dictionary comparison rejects a wrong key in the same language and an unresolved placeholder', async () => {
  for (const locale of LOCALES) {
    const { context, page } = await open(locale)
    try {
      await page.goto(base + '/' + locale + '/sign-in')
      const heading = page.locator('.authIntro h1')
      await heading.waitFor()
      const check = async () => compare(await heading.innerText(), expected(locale, 'signIn.title'), 'sign-in title')
      await check()
      await heading.evaluate((el, text) => { el.textContent = text }, expected(locale, 'signIn.forgotPassword'))
      await assert.rejects(check, assert.AssertionError)
      await heading.evaluate(el => { el.textContent = '{count}' })
      await assert.rejects(check, /Unresolved placeholder/)
    } finally {
      await context.close()
    }
  }
})

test('Every configured language reaches each declared route or its expected index redirect', assertCoverage)
