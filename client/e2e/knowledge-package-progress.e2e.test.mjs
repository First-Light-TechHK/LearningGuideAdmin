import assert from 'node:assert/strict'
import { before, after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))
const course = { id: 'k1', title: '回归课程', externalId: null, description: null }
const release = { id: 'r1', versionTag: '课程版本 1', revisionNotes: '初版', createdAt: '2026-11-23T03:00:00Z',
  isEditing: true, indexStatus: 'ready', indexChunkCount: 42, hasEditorSnapshot: true }
const report = { duplicate: false, draft: false, sourceCourse: '源课程', versionTag: '来源版本', pages: 1,
  cards: 1, images: 0, types: [{ type: 'misunderstanding', count: 1 }], unlinkedCards: ['M03 · 胜率和占比'], conflicts: [] }
const packagePath = '/api/courses/k1/release-package/'
const filePath = '/api/releases/r1/'
let server, browser, handle

before(async () => {
  server = await createServer({ root, logLevel: 'error', server: { port: 0, host: '127.0.0.1' },
    plugins: [{ name: 'knowledge-transfer-fixtures', configureServer(vite) {
      vite.middlewares.use((req, res, next) => {
        if (handle && (req.url.startsWith(packagePath) || req.url.startsWith(filePath))) {
          handle(req, res).catch(next)
        } else next()
      })
    } }],
  })
  await server.listen()
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM || undefined,
    args: ['--disable-gpu', '--renderer-process-limit=1', '--js-flags=--max-old-space-size=192', '--disable-dev-shm-usage'] })
})

after(async () => {
  await browser?.close()
  await server?.close()
  assert.ok(!server?.httpServer?.listening)
})

async function history(t) {
  const context = await browser.newContext({ viewport: { width: 1152, height: 800 } })
  const errors = []
  t.after(async () => {
    handle = undefined
    await context.close()
    assert.deepEqual(errors, [])
  })
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  page.on('pageerror', error => errors.push(error.message))
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const path = new URL(route.request().url()).pathname
    if (path.startsWith(packagePath) || path.startsWith(filePath)) return route.continue()
    const data = path === '/api/session' ? { employee: { employeeId: 'e1', role: 'ADMIN', displayName: 'Test',
      loginEmail: 'test@example.com', accountStatus: 'ACTIVE', emailVerification: 'VERIFIED' }, sidebarState: 'expanded' }
      : path === '/api/courses' ? [course]
        : path === '/api/courses/k1' ? { ...course, pages: [] }
          : path === '/api/courses/k1/releases' ? [release] : []
    return route.fulfill({ json: { success: true, data, error: null } })
  })
  await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/zh-CN/knowledge')
  await page.waitForLoadState('networkidle')
  await page.getByRole('tab', { name: '版本', exact: true }).click()
  await page.getByRole('table').getByText(release.versionTag, { exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '历史版本' })
  await dialog.waitFor()
  return { page, dialog }
}

test('P04 P07 package preview waits for confirmation and failed application preserves the file and unresolved cards', async t => {
  const { dialog } = await history(t)
  const calls = []
  const gates = [Promise.withResolvers(), Promise.withResolvers(), Promise.withResolvers()]
  handle = async (req, res) => {
    const parts = []
    for await (const part of req) parts.push(part)
    const index = calls.length
    calls.push([req.method, req.url.slice(packagePath.length), Buffer.concat(parts).includes('isolated-package')])
    await gates[index]?.promise
    res.writeHead(index === 1 ? 409 : 200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(index === 1 ? { success: false, error: { code: 'CONFLICT', message: '版本冲突' } }
      : { success: true, data: report }))
  }
  try {
    const box = dialog.locator('.release-history-package')
    await box.locator('input[type=file]').setInputFiles({ name: 'sample.lgknowledge.zip', mimeType: 'application/zip',
      buffer: Buffer.from('isolated-package') })
    await box.getByRole('progressbar', { name: /正在校验版本包.*sample/ }).waitFor()
    assert.equal(await box.getByText('已应用版本包').count(), 0)
    gates[0].resolve()
    await box.getByText('校验通过，等待确认').waitFor()
    await box.getByText(/M03/).waitFor()
    assert.equal(await box.getByRole('progressbar').count(), 0)
    const apply = box.getByRole('button', { name: '确认新增版本' })
    for (const index of [1, 2]) {
      await apply.click()
      await box.getByRole('progressbar', { name: /正在写入.*sample/ }).waitFor()
      assert.equal(await box.getByText('已应用版本包').count(), 0)
      gates[index].resolve()
      if (index === 1) {
        await box.getByRole('alert').waitFor()
        await box.getByText('校验通过，等待确认').waitFor()
        assert.equal(await box.getByText('已应用版本包').count(), 0)
      }
    }
    await box.getByText('已应用版本包').waitFor()
    await box.getByText('以下教学条目仍需核对关联').waitFor()
    await box.getByRole('listitem').filter({ hasText: 'M03' }).waitFor()
    await box.getByRole('progressbar').waitFor({ state: 'hidden' })
    assert.equal(await apply.count(), 0)
    assert.equal(await box.getByRole('alert').count(), 0)
    assert.deepEqual(calls, [['POST', 'preview', true], ['POST', 'apply', true], ['POST', 'apply', true]])
  } finally { gates.forEach(gate => gate.resolve()) }
})

test('P05 retries only the failed second ZIP and verifies both downloaded bodies', async t => {
  const { page, dialog } = await history(t)
  const calls = []
  const gates = [Promise.withResolvers(), Promise.withResolvers(), Promise.withResolvers()]
  handle = async (req, res) => {
    const id = req.url.slice(filePath.length)
    const index = calls.length
    calls.push(id)
    await gates[index]?.promise
    if (index === 1) {
      res.writeHead(503, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ success: false, error: { message: '下载失败' } }))
    } else {
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="' + id + '.zip"' })
      res.end('fixture-' + id)
    }
  }
  async function checkFile(index, expected) {
    const event = page.waitForEvent('download')
    gates[index].resolve()
    const file = await event
    assert.equal(file.suggestedFilename(), expected + '.zip')
    const chunks = []
    for await (const part of await file.createReadStream()) chunks.push(part)
    assert.equal(Buffer.concat(chunks).toString(), 'fixture-' + expected)
  }
  try {
    await dialog.getByRole('button', { name: '下载 课程版本 1 的文件' }).click()
    const files = page.getByRole('dialog', { name: '下载版本文件' })
    await files.getByRole('checkbox', { name: /阅读文档/ }).check()
    await files.getByRole('checkbox', { name: /下载版本包/ }).check()
    await files.getByRole('button', { name: '下一步' }).click()
    await files.getByRole('button', { name: '下载 2 个文件' }).click()
    await files.getByRole('progressbar', { name: /正在生成文件.*阅读文档/ }).waitFor()
    await files.getByText(/1\/2 · 正在生成文件/).waitFor()
    await checkFile(0, 'export')
    await files.getByRole('progressbar', { name: /正在生成文件.*下载版本包/ }).waitFor()
    await files.getByText(/2\/2 · 正在生成文件/).waitFor()
    gates[1].resolve()
    await files.getByRole('alert').waitFor()
    assert.equal(await files.getByRole('button', { name: '再次下载' }).count(), 1)
    await files.getByRole('button', { name: '下载剩余 1 个文件' }).click()
    await files.getByRole('progressbar', { name: /正在生成文件.*下载版本包/ }).waitFor()
    await checkFile(2, 'package')
    await files.getByRole('progressbar').waitFor({ state: 'hidden' })
    await files.getByRole('button', { name: '再次下载' }).nth(1).waitFor()
    assert.equal(await files.getByRole('alert').count(), 0)
    assert.deepEqual(calls, ['export', 'package', 'package'])
  } finally { gates.forEach(gate => gate.resolve()) }
})
