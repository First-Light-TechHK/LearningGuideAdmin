import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { createServer } from 'vite'

const welcome = 'Welcome! Try $E=mc^2$.'
const question = 'In this course, what exactly is a **state**?'
const stateAnswer = [
  'A **state** is the condition of a system at a given time [1].',
  'For cooling coffee, its temperature is a state variable [2].',
  '',
  'Sources',
  '[1] Modeling Life · State',
  '[2] Lesson 3 · States',
].join('\n')
const courseImage = '/api/files/images/c1/22222222-2222-4222-8222-222222222222.png'
const richAnswer = [
  'Intro:',
  '$$', '\\begin{bmatrix}1 & 2 \\\\ 3 & 4\\end{bmatrix}', '$$',
  '    中文缩进段落。',
  '- Item $c$',
  '',
  '| Symbol | Meaning |', '| --- | --- |', '| E | Energy |',
  '',
  '![Diagram](' + courseImage + ')',
  '',
  '```text', 'long'.repeat(180), '```',
  '',
  'Sources', '[1] Lesson 3',
].join('\r\n')

const composerSelector = '.ai-test-composer'

async function assertTooltipOnRight(tooltip, trigger) {
  await tooltip.waitFor()
  const [popup, anchor] = await Promise.all([tooltip.boundingBox(), trigger.boundingBox()])
  assert.ok(popup && anchor && popup.x >= anchor.x + anchor.width, 'The hint should open beside its trigger')
}

async function assertCourseHeader(page, { changeCourse, online }) {
  const combobox = page.getByRole('combobox', { name: changeCourse })
  const select = page.locator('.ant-select').filter({ has: combobox })
  const header = select.locator('..')
  const onlineSwitch = header.getByRole('switch', { name: online })
  assert.equal(await header.locator('.knowledge-course-identity').count(), 1)
  assert.equal(await select.locator('.knowledge-course-code').textContent(), 'ERH001 · ')
  assert.ok(await select.locator('.knowledge-course-name').evaluate(element => element.scrollWidth > element.clientWidth))
  const courseBox = await select.boundingBox()
  const switchBox = await onlineSwitch.boundingBox()
  assert.ok(courseBox.x + courseBox.width <= switchBox.x)
  assert.ok(Math.abs(courseBox.y + courseBox.height / 2 - switchBox.y - switchBox.height / 2) <= 1)
  assert.ok(await header.evaluate(element => element.scrollWidth <= element.clientWidth + 1))
  assert.equal(await onlineSwitch.getAttribute('aria-checked'), 'true')
  return combobox
}

async function assertToolbar(page, releaseName, { live, setLive, newChat, truncated, allowScroll = false }) {
  const toolbar = page.locator('.ai-test-toolbar')
  const release = toolbar.getByRole('button', { name: releaseName, exact: true })
  await release.waitFor()
  const testing = await page.getByRole('button', { name: /^AI (Testing|测试)$/ }).boundingBox()
  const chat = await page.locator('.ant-card').filter({ has: toolbar }).boundingBox()
  assert.ok(testing && chat && testing.y + testing.height <= chat.y)
  assert.ok(Math.abs(testing.x - chat.x) <= 1, 'AI Testing aligns with the left edge of the chat')
  assert.ok(Math.abs(testing.x + testing.width - chat.x - chat.width) <= 1, 'AI Testing spans the chat width')
  assert.ok(!await release.getAttribute('title'))
  assert.equal(await toolbar.locator('.knowledge-course-identity').count(), 0)
  if (truncated !== undefined) {
    const { available, required } = await release.evaluate((element) => ({
      available: element.clientWidth, required: element.scrollWidth,
    }))
    assert.equal(required > available + 1, truncated, `Release label uses ${required}px with ${available}px available`)
  }
  const scrolls = await toolbar.evaluate((element) => element.scrollWidth > element.clientWidth + 1)
  assert.ok(allowScroll || !scrolls, 'The controls should fit inside the toolbar at desktop width')
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1))

  const liveButton = toolbar.getByRole('button', { name: setLive, exact: true })
  const newChatButton = toolbar.getByRole('button', { name: newChat })
  assert.equal(await liveButton.isDisabled(), true)
  const controls = [release, toolbar.getByText(live, { exact: true }), liveButton,
    toolbar.locator('.ai-segmented'), newChatButton]
  const bounds = await Promise.all(controls.map(control => control.boundingBox()))
  const center = bounds[0].y + bounds[0].height / 2
  for (const [index, box] of bounds.entries()) {
    assert.ok(Math.abs(box.y + box.height / 2 - center) <= 1)
    if (index > 0) assert.ok(box.x >= bounds[index - 1].x + bounds[index - 1].width - 1)
  }
  if (scrolls) {
    await newChatButton.focus()
    assert.ok(await newChatButton.evaluate((button) => {
      return button.getBoundingClientRect().right <= button.parentElement.getBoundingClientRect().right + 1
    }), 'Keyboard focus reveals the New Chat button inside the narrow toolbar')
  }
}

function waitForComposerHeight(page, height) {
  return page.waitForFunction(({ selector, height }) => {
    const input = document.querySelector(selector + ' textarea')
    return input && Math.abs(input.getBoundingClientRect().height - height) <= 1
  }, { selector: composerSelector, height })
}

async function assertComposerButton(page) {
  const composer = page.locator(composerSelector)
  const input = await composer.locator('textarea').boundingBox()
  const button = await composer.locator('button').boundingBox()
  assert.ok(input && button)
  assert.deepEqual([button.width, button.height], [112, 32])
  assert.ok(Math.abs(button.x - input.x - input.width - 8) <= 1)
  assert.ok(Math.abs(button.y + button.height - input.y - input.height) <= 1)
  assert.ok(await composer.locator('button').evaluate((element) => element.scrollWidth <= element.clientWidth + 1))
}

async function checkComposerGrowth(page, line) {
  const composer = page.locator(composerSelector)
  const input = composer.locator('textarea')
  const height = () => input.evaluate((element) => element.getBoundingClientRect().height)
  const oneRow = await height()
  const lineHeight = await input.evaluate((element) => parseFloat(getComputedStyle(element).lineHeight))
  assert.equal(await composer.locator('button').isDisabled(), true)
  await assertComposerButton(page)

  await input.fill(line)
  assert.equal(await height(), oneRow)
  await input.press('End')
  await input.press('Shift+Enter')
  await input.press('x')
  assert.equal(await input.inputValue(), line + '\nx')
  await waitForComposerHeight(page, oneRow + lineHeight)
  await assertComposerButton(page)

  const fourRows = oneRow + 3 * lineHeight
  await input.fill(Array(80).fill(line).join(' '))
  await waitForComposerHeight(page, fourRows)
  assert.doesNotMatch(await input.inputValue(), /\n/)
  await assertComposerButton(page)

  await input.fill(Array(4).fill(line).join('\n'))
  await waitForComposerHeight(page, fourRows)
  const pasted = Array(8).fill(line).join('\n')
  await page.evaluate((content) => navigator.clipboard.writeText(content), pasted)
  await input.press('ControlOrMeta+A')
  await input.press('ControlOrMeta+V')
  assert.equal(await input.inputValue(), pasted)
  await waitForComposerHeight(page, fourRows)
  assert.ok(await input.evaluate((element) => element.scrollHeight > element.clientHeight))
  await assertComposerButton(page)
  assert.equal(await page.evaluate(() => window.tutorRequests.length), 0)
  return oneRow
}

test('AI Tutor keeps both headers on one row and preserves chat and composer behaviour', async () => {
  const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0 } })
  let browser
  try {
    await server.listen()
    browser = await chromium.launch({ args: ['--disable-gpu', '--renderer-process-limit=1'] })
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] })
    const page = await context.newPage()
    page.setDefaultTimeout(9000)
    await page.addInitScript(() => {
      const fetch = window.fetch
      window.tutorRequests = []
      window.fetch = (url, options) => {
        if (url !== '/api/ai/chat-stream') return fetch(url, options)
        window.tutorRequests.push(JSON.parse(options.body))
        return Promise.resolve(new Response(new ReadableStream({
          start(controller) {
            window.pushTutorFrame = (frame) => {
              controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(frame) + '\n\n'))
              if (frame.done || frame.error) controller.close()
            }
          },
        }), { headers: { 'Content-Type': 'text/event-stream' } }))
      }
    })
    const mode = { systemPrompt: null, templateId: null }
    const shortReleaseName = 'Modeling life_202611302349'
    const longReleaseName = `${'ModelingLifeAndTheDynamicsOfLivingSystems'.repeat(5)}_202611302349`
    const courses = [
      { id: 'c1', courseCode: 'ERH001', title: 'European Civilisation 1648–1945: '.repeat(6), externalId: 'european-civilisation', pages: [] },
      { id: 'c2', courseCode: 'OTH015', title: 'Another course', externalId: 'another-course', pages: [] },
    ]
    const config = { courseId: 'c1', releaseId: 'r1', releaseTag: longReleaseName, isLive: true, online: true,
      hasApiKey: true, hasLiveRelease: true, model: 'fixture-model', llmProvider: 'openrouter',
      runningSolution: 'ai-chat', welcomeMsg: welcome, main: mode, lecture: mode, socratic: mode, assessment: mode }
    await page.route(url => url.pathname.startsWith('/api/'), (route) => {
      const path = new URL(route.request().url()).pathname
      if (path === courseImage) return route.fulfill({ contentType: 'image/png', body: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/XbkAAAAASUVORK5CYII=', 'base64',
      ) })
      const data = path === '/api/session' ? { employee: { employeeId: 'e1', loginEmail: 'test@example.com', role: 'ADMIN',
        displayName: 'Test', accountStatus: 'ACTIVE', emailVerification: 'VERIFIED' } }
        : path === '/api/courses' ? courses
          : path === '/api/ai/config/c1' ? config
            : path === '/api/courses/c1/releases' ? [{ id: config.releaseId, versionTag: config.releaseTag, isActive: true }] : []
      return route.fulfill({ json: { success: true, data, error: null } })
    })
    const origin = 'http://127.0.0.1:' + server.httpServer.address().port
    await page.goto(origin + '/en-GB/ai-tutor')
    const chat = page.locator('.ai-test-messages')
    const assistant = chat.locator('.tutor-message-row.assistant')
    const user = chat.locator('.tutor-message-row.user')
    const input = page.getByPlaceholder('Ask the tutor a question...')
    const send = page.getByText('Send', { exact: true })
    const push = (frames) => page.evaluate((events) => {
      for (const frame of events) window.pushTutorFrame(frame)
    }, frames)
    const submit = async (content, count) => {
      await input.fill(content)
      await send.click()
      await page.waitForFunction(expected => window.tutorRequests.length === expected, count)
    }

    await assistant.first().locator('.katex').waitFor()
    const courseSelector = await assertCourseHeader(page, { changeCourse: 'Change Course', online: 'Online' })
    const courseLabel = page.locator('.ant-select').filter({ has: courseSelector }).locator('.knowledge-course-identity')
    const courseTooltip = page.getByRole('tooltip').filter({ hasText: 'ERH001' })
    await courseLabel.hover()
    await assertTooltipOnRight(courseTooltip, courseLabel)
    const lecture = page.locator('.ant-segmented-item-label').getByText('Lecture', { exact: true }).first()
    await lecture.hover()
    assert.ok(!await lecture.locator('..').getAttribute('title'))
    await assert.rejects(page.getByRole('tooltip', { name: 'Lecture', exact: true }).waitFor({ timeout: 500 }), { name: 'TimeoutError' })

    await courseSelector.press('ArrowDown')
    const courseOptions = page.locator('.ant-select-dropdown:visible .ant-select-item-option')
    const shortCourse = courseOptions.filter({ hasText: 'Another course' })
    await shortCourse.hover()
    assert.ok(!await shortCourse.getAttribute('title'))
    await assert.rejects(page.getByRole('tooltip').filter({ hasText: 'Another course' }).waitFor({ timeout: 500 }), { name: 'TimeoutError' })
    const longCourse = courseOptions.filter({ hasText: 'ERH001' })
    const longCourseLabel = longCourse.locator('.knowledge-course-identity')
    await longCourseLabel.hover()
    await assertTooltipOnRight(courseTooltip, longCourseLabel)
    await courseSelector.fill('ERH001')
    await longCourse.waitFor()
    assert.equal(await courseOptions.count(), 1)
    await page.getByRole('button', { name: 'Manage all online tutors' }).waitFor()
    await courseSelector.press('Escape')
    await assertToolbar(page, longReleaseName, { live: 'Live', setLive: 'Set Live', newChat: 'New Chat', truncated: true })
    const longRelease = page.getByRole('button', { name: longReleaseName, exact: true })
    await longRelease.hover()
    await assertTooltipOnRight(page.getByRole('tooltip', { name: longReleaseName, exact: true }), longRelease)
    await longRelease.press('Enter')
    const releaseMenu = page.getByRole('menu').filter({ hasText: longReleaseName })
    await releaseMenu.waitFor()
    await page.keyboard.press('Escape')
    await releaseMenu.waitFor({ state: 'hidden' })
    await checkComposerGrowth(page, 'A state is a snapshot.')
    await submit(question, 1)
    await assertComposerButton(page)
    await push([{ delta: stateAnswer.slice(0, 62) }])
    await assistant.last().getByText('state', { exact: true }).waitFor()
    await push([{ delta: stateAnswer.slice(62) }, { done: true }])
    const state = assistant.last()
    const sources = state.locator('.tutor-answer-sources')
    await sources.waitFor()
    assert.deepEqual(await sources.locator('p').allTextContents(), ['Sources', '[1] Modeling Life · State', '[2] Lesson 3 · States'])
    assert.equal(await user.last().locator('strong').textContent(), 'state')
    assert.ok(await state.locator('time').getAttribute('datetime'))
    assert.deepEqual(await state.locator('.tutor-answer').evaluate((answer) => {
      const p = getComputedStyle(answer.querySelector('p'))
      const strong = getComputedStyle(answer.querySelector('strong'))
      const sources = getComputedStyle(answer.querySelector('.tutor-answer-sources'))
      const bubble = getComputedStyle(answer.parentElement)
      return [p.fontSize, p.lineHeight, p.marginBottom, strong.fontWeight, sources.paddingLeft, sources.borderLeftWidth,
        getComputedStyle(answer).backgroundColor, bubble.backgroundColor, bubble.borderRadius, bubble.color]
    }), ['13px', '18px', '7.8px', '600', '0px', '0px', 'rgba(0, 0, 0, 0)', 'rgb(248, 249, 251)', '12px 12px 12px 3px', 'rgb(82, 97, 126)'])
    await state.getByRole('button', { name: 'Copy' }).click()
    await page.getByText('Copy as Markdown', { exact: true }).click()
    const copied = await page.evaluate(() => navigator.clipboard.readText())
    assert.equal(copied.replace(/\r\n/g, '\n'), stateAnswer)

    await submit('Show a state vector $x(t)$.', 2)
    await user.last().locator('.katex').waitFor()
    const split = richAnswer.indexOf('1 & 2')
    await push([{ delta: richAnswer.slice(0, split) }])
    await assistant.last().getByText('Intro:', { exact: true }).waitFor()
    await push([{ delta: richAnswer.slice(split) }, { done: true }])
    const rich = assistant.last()
    await rich.locator('.tutor-answer-sources').waitFor()
    assert.equal(await rich.locator('.katex-display').count(), 1)
    assert.equal(await rich.locator('.katex-error').count(), 0)
    assert.equal(await rich.locator('table tr').count(), 2)
    assert.equal(await rich.locator('img').getAttribute('src'), courseImage)
    assert.equal(await rich.locator('pre').count(), 1)
    await page.setViewportSize({ width: 1050, height: 900 })
    assert.ok(await chat.evaluate((list) => list.scrollWidth <= list.clientWidth + 1))
    assert.ok(await rich.locator('pre').evaluate((block) => block.scrollWidth > block.clientWidth))

    await page.reload()
    await assistant.last().locator('.katex-display').waitFor()
    await submit('Start another example.', 1)
    await push([{ delta: 'Partial **answer**' }])
    await assistant.last().locator('strong').waitFor()
    await page.getByText('Stop', { exact: true }).click()
    await assistant.last().getByRole('status').getByText('Response stopped').waitFor()
    assert.equal(await assistant.last().locator('strong').textContent(), 'answer')

    await submit('Try an interrupted example.', 2)
    await push([{ delta: 'Still readable.' }, { error: 'AI response was interrupted' }])
    await assistant.last().getByRole('status').getByText('Incomplete response').waitFor()
    assert.equal(await assistant.last().locator('.tutor-answer').textContent(), 'Still readable.')

    await page.getByText('New Chat', { exact: true }).click()
    assert.equal(await user.count(), 0)
    assert.equal(await assistant.count(), 1)
    await page.reload()
    await assistant.first().locator('.katex').waitFor()
    assert.equal(await assistant.count(), 1)

    config.releaseTag = shortReleaseName
    await page.goto(origin + '/zh-CN/ai-tutor')
    await assistant.first().locator('.katex').waitFor()
    await assertCourseHeader(page, { changeCourse: '切换课程', online: '上线' })
    const chineseToolbar = { live: '已上线', setLive: '设为上线', newChat: '新对话' }
    await assertToolbar(page, shortReleaseName, { ...chineseToolbar, allowScroll: true })
    const shortRelease = page.getByRole('button', { name: shortReleaseName, exact: true })
    const shortReleaseTooltip = page.getByRole('tooltip', { name: shortReleaseName, exact: true })
    await shortRelease.hover()
    await shortReleaseTooltip.waitFor()
    await page.setViewportSize({ width: 1440, height: 900 })
    await shortReleaseTooltip.waitFor({ state: 'hidden' })
    await assertToolbar(page, shortReleaseName, { ...chineseToolbar, truncated: false })
    await page.setViewportSize({ width: 1050, height: 900 })
    const oneRow = await checkComposerGrowth(page, '状态是系统在某一时刻的条件。')
    const chineseInput = page.getByPlaceholder('向导师提问…')
    const chineseQuestion = '什么是状态？\n请举一个例子。'
    await chineseInput.fill(chineseQuestion)
    await chineseInput.dispatchEvent('compositionstart', { data: 'zhuangtai' })
    await chineseInput.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, isComposing: true })
    await chineseInput.dispatchEvent('compositionend', { data: '状态' })
    await chineseInput.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 229 })
    assert.equal(await chineseInput.inputValue(), chineseQuestion)
    assert.equal(await page.evaluate(() => window.tutorRequests.length), 0)

    await chineseInput.press('Enter')
    await page.getByText('停止生成', { exact: true }).waitFor()
    assert.equal(await page.evaluate(() => window.tutorRequests[0]?.message), chineseQuestion)
    assert.equal(await chineseInput.inputValue(), '')
    await waitForComposerHeight(page, oneRow)
    await assertComposerButton(page)
    await push([{ delta: '状态就是系统在某一时刻的条件。' }, { done: true }])
    await page.getByText('发送', { exact: true }).waitFor()
    await assertComposerButton(page)
  } finally {
    await browser?.close()
    await server.close()
  }
})
