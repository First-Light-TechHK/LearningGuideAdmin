import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { build } from 'vite';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FONT_FILES = [
  'AlbertSans-Variable.woff2',
  'AlbertSans-Italic-Variable.woff2',
  'Jost-Variable.woff2',
  'Jost-Italic-Variable.woff2',
  'CastoroTitling-Regular.woff2',
  'LibreBaskerville-Variable.woff2',
  'LibreBaskerville-Italic-Variable.woff2',
];
const FONTS = [
  { id: 'albert-sans', family: 'Albert Sans' },
  { id: 'jost', family: 'Jost' },
  { id: 'castoro-titling', family: 'Castoro Titling' },
  { id: 'libre-baskerville', family: 'Libre Baskerville' },
];
const SHOT_DIR = 'test-results/text-fonts';

let bundled;
async function getBundle() {
  if (!bundled) {
    bundled = build({
      configFile: false,
      root: ROOT,
      oxc: { jsx: { runtime: 'automatic' } },
      define: { 'process.env.NODE_ENV': JSON.stringify('production') },
      build: {
        write: false,
        lib: {
          entry: fileURLToPath(new URL('./text-fonts-harness.tsx', import.meta.url)),
          name: 'TextFontsHarness',
          formats: ['iife'],
        },
        rollupOptions: { output: {} },
      },
    }).then((result) => {
      const output = Array.isArray(result) ? result[0].output : result.output;
      return output.find((item) => item.type === 'chunk').code;
    });
  }
  return bundled;
}

function firstFamily(computed) {
  return computed.split(',')[0].trim().replace(/^["']|["']$/g, '');
}

async function openPage(browser, { viewport = { width: 1440, height: 900 }, path = '/' } = {}) {
  const page = await browser.newPage({ viewport });
  const fontRequests = [];
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith('/fonts/')) {
      const name = decodeURIComponent(url.pathname.split('/').pop() ?? '');
      fontRequests.push(name);
      try {
        const body = await readFile(new URL(`../public/fonts/${name}`, import.meta.url));
        return route.fulfill({ status: 200, contentType: 'font/woff2', body });
      } catch {
        return route.fulfill({ status: 404, body: '' });
      }
    }
    return route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html><head><meta charset="utf-8"><title>Text fonts</title></head><body><div id="root"></div></body></html>',
    });
  });
  await page.goto(`http://text-fonts.test${path}`);
  await page.addStyleTag({ path: fileURLToPath(new URL('../src/backoffice/backoffice.css', import.meta.url)) });
  await page.addStyleTag({ content: await readFile(new URL('../src/backoffice/courseFonts.css', import.meta.url), 'utf8') });
  await page.addScriptTag({ content: await getBundle() });
  await page.evaluate(async () => {
    const names = ['Albert Sans', 'Jost', 'Castoro Titling', 'Libre Baskerville'];
    await Promise.all(names.flatMap((name) => [
      document.fonts.load(`16px "${name}"`),
      document.fonts.load(`italic 16px "${name}"`),
    ]));
    await document.fonts.ready;
  });
  return { page, fontRequests };
}

async function mount(page, locale, initial) {
  await page.evaluate(({ locale, initial }) => window.mount(locale, initial), { locale, initial });
  await page.getByTestId('text-editor').waitFor();
  await page.evaluate(() => document.fonts.ready);
}

async function selectRange(page, startText, endText = startText) {
  await page.evaluate(({ startText, endText }) => {
    const editor = document.querySelector('[data-testid="text-editor"]');
    if (!(editor instanceof HTMLElement)) throw new Error('editor missing');
    editor.focus();
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    const chars = [];
    let node;
    while ((node = walker.nextNode())) {
      for (let i = 0; i < node.textContent.length; i++) chars.push({ node, i });
    }
    const full = chars.map(({ node, i }) => node.textContent[i]).join('');
    const start = full.indexOf(startText);
    const end = endText === startText ? start : full.indexOf(endText, start);
    if (start < 0 || end < 0) throw new Error(`selection text missing: ${startText} / ${endText}`);
    const endIndex = (endText === startText ? start : end) + endText.length;
    const range = document.createRange();
    range.setStart(chars[start].node, chars[start].i);
    range.setEnd(chars[endIndex - 1].node, chars[endIndex - 1].i + 1);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }, { startText, endText });
}

async function collapseCaret(page, text, offset = 0) {
  await page.evaluate(({ text, offset }) => {
    const editor = document.querySelector('[data-testid="text-editor"]');
    if (!(editor instanceof HTMLElement)) throw new Error('editor missing');
    editor.focus();
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    let node;
    let target;
    while ((node = walker.nextNode())) {
      const at = node.textContent.indexOf(text);
      if (at >= 0) { target = { node, at: at + offset }; break; }
    }
    if (!target) throw new Error(`caret text missing: ${text}`);
    const range = document.createRange();
    range.setStart(target.node, target.at);
    range.collapse(true);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }, { text, offset });
}

async function selectElementText(page, text) {
  await page.evaluate((text) => {
    const editor = document.querySelector('[data-testid="text-editor"]');
    if (!(editor instanceof HTMLElement)) throw new Error('editor missing');
    editor.focus();
    const element = Array.from(editor.querySelectorAll('p, h1, h2, li')).find((node) => node.textContent.includes(text));
    if (!element) throw new Error(`element text missing: ${text}`);
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }, text);
}

async function openFontMenu(page) {
  await page.getByTestId('text-editor-font-button').click();
  const menu = page.getByTestId('text-editor-font-menu');
  await menu.waitFor();
  return menu;
}

async function chooseFont(page, id) {
  await openFontMenu(page);
  await page.getByTestId(`text-editor-font-option-${id}`).click();
  await page.getByTestId('text-editor-font-menu').waitFor({ state: 'detached' });
}

function assertCleanFontMarkup(html, label = 'editor') {
  assert.doesNotMatch(html, /<font\b/i, `${label}: generated <font> elements must be normalized`);
  assert.doesNotMatch(html, /style="[^"]*font-family/i, `${label}: font-family must not remain in inline styles`);
  assert.doesNotMatch(html, /<span data-font="[^"]*">\s*<\/span>/i, `${label}: empty data-font spans must be removed`);
}

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

async function pressUndo(page) {
  await page.keyboard.press(`${MOD}+z`);
  await page.waitForTimeout(30);
}

async function pressRedo(page) {
  await page.keyboard.press(`${MOD}+Shift+z`);
  await page.waitForTimeout(30);
}

async function editorState(page) {
  const html = await page.getByTestId('text-editor').innerHTML();
  const saved = await page.evaluate(() => window.savedHtml);
  const text = await page.getByTestId('text-editor').innerText();
  return { html, saved, text };
}

function assertCleanSavedState(page, { html, saved, text }, label) {
  assert.ok(html !== undefined);
  assertCleanFontMarkup(html, label);
  assertCleanFontMarkup(saved ?? '', label);
  assert.ok(typeof text === 'string');
  return { html, saved };
}

async function expectFamily(locator, family) {
  const computed = await locator.evaluate((el) => getComputedStyle(el).fontFamily);
  assert.equal(firstFamily(computed), family, `expected ${family} first in ${computed}`);
}

test('font toolbar menu previews each course font, groups options and reflects the selection', async () => {
  const browser = await chromium.launch({ args: ['--mute-audio'] });
  try {
    const { page, fontRequests } = await openPage(browser);
    await mount(page, 'en-GB', '<h1 data-lp="T1">Heading</h1><p>Hello <span data-font="jost">Jost</span> world</p>');

    for (const font of FONTS) {
      assert.equal(await page.evaluate((family) => document.fonts.check(`16px "${family}"`), font.family), true, font.family);
    }
    for (const name of FONT_FILES) assert.ok(fontRequests.includes(name), `font file not requested: ${name}`);
    for (const family of ['Albert Sans', 'Jost', 'Libre Baskerville']) {
      assert.equal(await page.evaluate((f) => document.fonts.check(`italic 16px "${f}"`), family), true, `italic ${family}`);
    }

    const button = page.getByTestId('text-editor-font-button');
    assert.match(await button.innerText(), /Default font/);
    assert.doesNotMatch(await button.textContent(), /▾/, 'the dropdown arrow must be a clear chevron, not a tiny text glyph');
    assert.equal(await button.getAttribute('aria-haspopup'), 'menu');
    assert.equal(await button.getAttribute('aria-expanded'), 'false');
    const chevron = button.locator('svg');
    assert.equal(await chevron.count(), 1, 'font button needs an inline chevron SVG');
    assert.equal(await chevron.getAttribute('aria-hidden'), 'true');
    const chevronBox = await chevron.boundingBox();
    assert.ok(
      chevronBox && chevronBox.width >= 9 && chevronBox.width <= 16 && chevronBox.height >= 6 && chevronBox.height <= 12,
      `chevron should be a legible 9–16 × 6–12 px icon, got ${JSON.stringify(chevronBox)}`,
    );
    const buttonBox = await button.boundingBox();
    for (const label of ['B', 'I', '• List']) {
      const referenceBox = await page.getByRole('button', { name: label, exact: true }).boundingBox();
      assert.ok(
        buttonBox && referenceBox && Math.abs(buttonBox.height - referenceBox.height) <= 1,
        `font button height ${buttonBox?.height} should match ${label} button height ${referenceBox?.height}`,
      );
    }
    assert.equal(
      await button.evaluate((el) => el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))),
      false,
      'font button must keep the editor selection on mousedown',
    );

    const menu = await openFontMenu(page);
    assert.equal(await menu.getAttribute('role'), 'menu');
    assert.equal(await button.getAttribute('aria-expanded'), 'true');
    assert.equal(await page.getByTestId('text-editor-font-option-default').getAttribute('role'), 'menuitemradio');
    assert.equal(await page.getByTestId('text-editor-font-option-default').getAttribute('aria-checked'), 'true');
    assert.match(await page.getByTestId('text-editor-font-option-default').innerText(), /✓/);
    assert.doesNotMatch(await page.getByTestId('text-editor-font-option-jost').innerText(), /✓/);

    await expectFamily(page.getByTestId('text-editor-font-option-default'), 'Inter');
    for (const font of FONTS) {
      const option = page.getByTestId(`text-editor-font-option-${font.id}`);
      assert.equal(await option.getAttribute('role'), 'menuitemradio');
      assert.equal(await option.getAttribute('aria-checked'), 'false');
      assert.equal(await option.evaluate((el, family) => el.style.fontFamily.includes(family), font.family), true);
      await expectFamily(option, font.family);
    }
    const menuText = await menu.innerText();
    assert.match(menuText, /Rational/);
    assert.match(menuText, /Literary/);
    assert.match(menuText, /All caps/);
    assert.equal(
      await page.getByTestId('text-editor-font-option-jost').evaluate((el) => el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))),
      false,
      'menu options must keep the editor selection on mousedown',
    );

    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
    assert.equal(await button.getAttribute('aria-expanded'), 'false');

    await selectRange(page, 'Hello');
    await openFontMenu(page);
    assert.equal(await page.evaluate(() => window.getSelection().toString()), 'Hello');
    await page.keyboard.press('Escape');
    await page.getByTestId('text-editor-font-menu').waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => window.getSelection().toString()), 'Hello');

    await collapseCaret(page, 'Jost', 1);
    await page.waitForFunction(() => document.querySelector('[data-testid="text-editor-font-button"]')?.textContent?.includes('Jost'));
    await expectFamily(button, 'Jost');
    await openFontMenu(page);
    assert.equal(await page.getByTestId('text-editor-font-option-jost').getAttribute('aria-checked'), 'true');
    assert.match(await page.getByTestId('text-editor-font-option-jost').innerText(), /✓/);
    await page.mouse.click(8, 8);
    await page.getByTestId('text-editor-font-menu').waitFor({ state: 'detached' });
  } finally {
    await browser.close();
  }
});

test('applies, switches and clears fonts on selected text and inside existing font ancestors', async () => {
  const browser = await chromium.launch({ args: ['--mute-audio'] });
  try {
    const { page } = await openPage(browser);
    await mount(page, 'en-GB', '<p>Before target after.</p><p data-font="albert-sans">Pre-styled text.</p>');
    const editor = page.getByTestId('text-editor');
    const button = page.getByTestId('text-editor-font-button');

    await selectRange(page, 'target');
    await chooseFont(page, 'albert-sans');
    assert.equal(await editor.innerHTML(), '<p>Before <span data-font="albert-sans">target</span> after.</p><p data-font="albert-sans">Pre-styled text.</p>');
    assertCleanFontMarkup(await editor.innerHTML());
    assert.match(await button.innerText(), /Albert Sans/);
    await expectFamily(button, 'Albert Sans');
    assert.match(await page.evaluate(() => window.savedHtml), /<span data-font="albert-sans">target<\/span>/);
    await openFontMenu(page);
    assert.equal(await page.getByTestId('text-editor-font-option-albert-sans').getAttribute('aria-checked'), 'true');
    await page.keyboard.press('Escape');
    await page.getByTestId('text-editor-font-menu').waitFor({ state: 'detached' });

    await selectRange(page, 'target');
    await chooseFont(page, 'jost');
    assert.equal(await editor.innerHTML(), '<p>Before <span data-font="jost">target</span> after.</p><p data-font="albert-sans">Pre-styled text.</p>');
    assertCleanFontMarkup(await editor.innerHTML());
    assert.match(await button.innerText(), /Jost/);

    await selectRange(page, 'target');
    await chooseFont(page, 'default');
    assert.equal(await editor.innerHTML(), '<p>Before target after.</p><p data-font="albert-sans">Pre-styled text.</p>');
    assert.match(await button.innerText(), /Default font/);

    await selectRange(page, 'styled');
    await chooseFont(page, 'default');
    const resetSpan = editor.locator('p[data-font="albert-sans"] span[data-font="default"]');
    assert.equal(await resetSpan.innerText(), 'styled');
    await expectFamily(resetSpan, 'Inter');

    await selectElementText(page, 'Pre-styled');
    await chooseFont(page, 'default');
    assert.equal(
      await editor.innerHTML(),
      '<p>Before target after.</p><p data-font="albert-sans"><span data-font="default">Pre-styled text.</span></p>',
    );
    assertCleanFontMarkup(await editor.innerHTML());

    await mount(page, 'en-GB', '<p><span data-font="albert-sans">Albert whole</span> after</p>');
    await selectRange(page, 'Albert whole');
    await chooseFont(page, 'jost');
    assert.equal(await editor.innerHTML(), '<p><span data-font="jost">Albert whole</span> after</p>');
    await selectRange(page, 'Albert whole');
    await chooseFont(page, 'default');
    assert.equal(await editor.innerHTML(), '<p>Albert whole after</p>');

    await mount(page, 'en-GB', '<p>Before <span data-font="jost">styled</span> after.</p>');
    await selectRange(page, 'Before', 'after.');
    await chooseFont(page, 'albert-sans');
    assert.equal(await editor.innerHTML(), '<p><span data-font="albert-sans">Before styled after.</span></p>');
    assertCleanFontMarkup(await editor.innerHTML());
    await expectFamily(editor.locator('span[data-font="albert-sans"]'), 'Albert Sans');
    assert.equal(await editor.locator('span[data-font="jost"]').count(), 0);

    await mount(page, 'en-GB', '<p><span data-font="jost">Styled</span> and <span data-font="albert-sans">other</span>.</p>');
    await selectRange(page, 'Styled', 'other.');
    await chooseFont(page, 'default');
    assert.equal(await editor.innerHTML(), '<p>Styled and other.</p>');
    assertCleanFontMarkup(await editor.innerHTML());
  } finally {
    await browser.close();
  }
});

test('applies fonts across paragraphs/list items and handles collapsed blocks and inline spans', async () => {
  const browser = await chromium.launch({ args: ['--mute-audio'] });
  try {
    const { page } = await openPage(browser);
    await mount(page, 'en-GB',
      '<h1>Heading text</h1><p>First para.</p><p>Second para.</p>' +
      '<ul><li>List one</li><li>List two</li></ul><p>Plain para.</p>');
    const editor = page.getByTestId('text-editor');
    const button = page.getByTestId('text-editor-font-button');

    await selectRange(page, 'First para.', 'List one');
    await chooseFont(page, 'jost');
    assert.equal(await editor.locator('p').nth(0).innerHTML(), '<span data-font="jost">First para.</span>');
    assert.equal(await editor.locator('p').nth(1).innerHTML(), '<span data-font="jost">Second para.</span>');
    assert.equal(await editor.locator('li').nth(0).innerHTML(), '<span data-font="jost">List one</span>');
    assert.equal(await editor.locator('li').nth(1).getAttribute('data-font'), null);
    assert.equal(await editor.locator('ul > li').count(), 2);
    assertCleanFontMarkup(await editor.innerHTML());

    await collapseCaret(page, 'Second para.', 2);
    await page.waitForFunction(() => document.querySelector('[data-testid="text-editor-font-button"]')?.textContent?.includes('Jost'));
    await chooseFont(page, 'libre-baskerville');
    assert.equal(await editor.locator('p').nth(1).innerHTML(), '<span data-font="libre-baskerville">Second para.</span>');
    assert.match(await button.innerText(), /Libre Baskerville/);

    await collapseCaret(page, 'Heading text', 2);
    await chooseFont(page, 'albert-sans');
    assert.equal(await editor.locator('h1').innerHTML(), 'Heading text');
    assert.equal(await editor.locator('h1').getAttribute('data-font'), 'albert-sans');
    await expectFamily(editor.locator('h1'), 'Albert Sans');
    assertCleanFontMarkup(await editor.innerHTML());
    await collapseCaret(page, 'Heading text', 2);
    await chooseFont(page, 'default');
    assert.equal(await editor.locator('h1').getAttribute('data-font'), null);

    await collapseCaret(page, 'Plain para.', 2);
    await chooseFont(page, 'castoro-titling');
    assert.equal(await editor.locator('p').nth(2).getAttribute('data-font'), 'castoro-titling');
    await collapseCaret(page, 'Plain para.', 2);
    await chooseFont(page, 'default');
    assert.equal(await editor.locator('p').nth(2).getAttribute('data-font'), null);

    await mount(page, 'en-GB', 'Bare text');
    await collapseCaret(page, 'Bare text', 2);
    await chooseFont(page, 'jost');
    assert.equal(await editor.textContent(), 'Bare text');
    assert.equal(await editor.getAttribute('data-font'), null);
    assertCleanFontMarkup(await editor.innerHTML());
  } finally {
    await browser.close();
  }
});

test('fonts coexist with bold, italic, headings, exhibit links and existing toolbar actions', async () => {
  const browser = await chromium.launch({ args: ['--mute-audio'] });
  try {
    const { page } = await openPage(browser);
    await mount(page, 'en-GB',
      '<h1 data-lp="T1">Heading <span data-font="jost">Jost</span> tail</h1>' +
      '<p><strong>Bold text</strong> and <em>italic text</em> here.</p>' +
      '<p>See <span data-exhibit-id="e1" data-exhibit-code="E001">linked passage</span> now.</p>' +
      '<p>Apply bold here and Apply italic there.</p>' +
      '<p>Make this H2 later.</p>' +
      '<p>Fresh link target.</p>');
    const editor = page.getByTestId('text-editor');

    await selectRange(page, 'Bold text');
    await chooseFont(page, 'albert-sans');
    assert.equal(await editor.locator('strong', { hasText: 'Bold text' }).count(), 1);
    assert.match(await editor.locator('[data-font="albert-sans"]').innerText(), /Bold text/);
    assertCleanFontMarkup(await editor.innerHTML());

    await selectRange(page, 'italic text');
    await chooseFont(page, 'libre-baskerville');
    assert.equal(await editor.locator('em', { hasText: 'italic text' }).count(), 1);
    assert.match(await editor.locator('[data-font="libre-baskerville"]').innerText(), /italic text/);

    await selectRange(page, 'Heading');
    await chooseFont(page, 'castoro-titling');
    assert.equal(await editor.locator('h1[data-lp="T1"]').count(), 1);
    assert.equal(await editor.locator('h1').innerText(), 'Heading Jost tail');
    assert.equal(await editor.locator('h1 span[data-font="castoro-titling"]').innerText(), 'Heading');
    assert.equal(await editor.locator('h1 span[data-font="jost"]').innerText(), 'Jost');
    assertCleanFontMarkup(await editor.innerHTML());

    await selectRange(page, 'linked passage');
    await chooseFont(page, 'jost');
    const link = editor.locator('span[data-exhibit-id="e1"][data-exhibit-code="E001"]');
    assert.equal(await link.count(), 1);
    assert.equal(await link.innerText(), 'linked passage');
    assert.equal(await link.locator('span[data-font="jost"]').innerText(), 'linked passage');
    await link.click();
    assert.equal(await page.getByRole('button', { name: 'View exhibit' }).count(), 1);
    await page.getByRole('button', { name: 'View exhibit' }).click();
    await page.getByRole('dialog').waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    await link.click();
    await page.getByRole('button', { name: 'Unlink exhibit' }).click();
    assert.equal(await editor.locator('[data-exhibit-id]').count(), 0);
    assert.match(await editor.innerText(), /linked passage/);
    assert.equal(await editor.locator('span[data-font="jost"]', { hasText: 'linked passage' }).innerText(), 'linked passage');

    await selectRange(page, 'Apply bold');
    await page.getByRole('button', { name: 'B', exact: true }).click();
    assert.equal(await editor.locator('b, strong', { hasText: 'Apply bold' }).count(), 1);

    await selectRange(page, 'Apply italic');
    await page.getByRole('button', { name: 'I', exact: true }).click();
    assert.equal(await editor.locator('i, em', { hasText: 'Apply italic' }).count(), 1);

    await selectRange(page, 'Make this H2 later.');
    await page.getByRole('button', { name: 'H2', exact: true }).click();
    assert.equal(await editor.locator('h2', { hasText: 'Make this H2 later.' }).count(), 1);

    await selectRange(page, 'Fresh link target');
    await page.getByRole('button', { name: 'Link exhibit', exact: true }).click();
    await page.getByRole('dialog').waitFor();
    await page.getByRole('button', { name: /Video/ }).click();
    assert.equal(await editor.locator('span[data-exhibit-id="e2"]').innerText(), 'Fresh link target');
    await editor.locator('span[data-exhibit-id="e2"]').click();
    await page.getByRole('button', { name: 'Unlink exhibit' }).click();
    assert.equal(await editor.locator('span[data-exhibit-id="e2"]').count(), 0);
    assert.match(await editor.innerText(), /Fresh link target/);

    const html = await editor.innerHTML();
    assertCleanFontMarkup(html);
    assert.match(html, /<(?:b|strong)>Apply bold<\/(?:b|strong)>/);
    assert.match(html, /<(?:i|em)>Apply italic<\/(?:i|em)>/);
    assert.match(html, /<h2>Make this H2 later\.<\/h2>/);
  } finally {
    await browser.close();
  }
});

test('undo and redo reverse selection fonts without reordering text or leaking font markup', async () => {
  const browser = await chromium.launch({ args: ['--mute-audio'] });
  try {
    const { page } = await openPage(browser);
    const editor = page.getByTestId('text-editor');

    await mount(page, 'en-GB', '<p>Before target after</p>');
    await selectRange(page, 'target');
    await chooseFont(page, 'jost');
    assert.equal(await editor.innerHTML(), '<p>Before <span data-font="jost">target</span> after</p>');

    await pressUndo(page);
    let state = assertCleanSavedState(page, await editorState(page), 'undo after applying a font');
    assert.equal(state.html, '<p>Before target after</p>');
    assert.equal(state.saved, '<p>Before target after</p>');
    assert.equal(await editor.innerText(), 'Before target after');

    await pressRedo(page);
    state = assertCleanSavedState(page, await editorState(page), 'redo after applying a font');
    assert.equal(state.html, '<p>Before <span data-font="jost">target</span> after</p>');
    assert.equal(state.saved, '<p>Before <span data-font="jost">target</span> after</p>');
    assert.equal(await editor.innerText(), 'Before target after');

    await mount(page, 'en-GB', '<p>Before <span data-font="jost">Jost</span> after</p>');
    await selectRange(page, 'Before', 'after');
    await chooseFont(page, 'albert-sans');
    assert.equal(await editor.innerHTML(), '<p><span data-font="albert-sans">Before Jost after</span></p>');

    await pressUndo(page);
    state = assertCleanSavedState(page, await editorState(page), 'undo after applying across an existing font span');
    assert.equal(state.html, '<p>Before <span data-font="jost">Jost</span> after</p>');
    assert.equal(state.saved, state.html);
    assert.equal(await editor.innerText(), 'Before Jost after');

    await pressRedo(page);
    state = assertCleanSavedState(page, await editorState(page), 'redo after applying across an existing font span');
    assert.equal(state.html, '<p><span data-font="albert-sans">Before Jost after</span></p>');
    assert.equal(state.saved, state.html);
    assert.equal(await editor.innerText(), 'Before Jost after');

    await mount(page, 'en-GB', '<p><span data-font="albert-sans">Albert whole</span> after</p>');
    await selectRange(page, 'Albert whole');
    await chooseFont(page, 'jost');
    assert.equal(await editor.innerHTML(), '<p><span data-font="jost">Albert whole</span> after</p>');

    await pressUndo(page);
    state = assertCleanSavedState(page, await editorState(page), 'undo after switching an existing font span');
    assert.equal(state.html, '<p><span data-font="albert-sans">Albert whole</span> after</p>');
    assert.equal(state.saved, state.html);
    assert.equal(await editor.innerText(), 'Albert whole after');

    await pressRedo(page);
    state = assertCleanSavedState(page, await editorState(page), 'redo after switching an existing font span');
    assert.equal(state.html, '<p><span data-font="jost">Albert whole</span> after</p>');
    assert.equal(state.saved, state.html);

    await mount(page, 'en-GB', '<p><span data-font="albert-sans">Albert whole</span> after</p>');
    await selectRange(page, 'Albert whole');
    await chooseFont(page, 'default');
    assert.equal(await editor.innerHTML(), '<p>Albert whole after</p>');

    await pressUndo(page);
    state = assertCleanSavedState(page, await editorState(page), 'undo after resetting an existing font span');
    assert.equal(state.html, '<p><span data-font="albert-sans">Albert whole</span> after</p>');
    assert.equal(state.saved, state.html);

    await pressRedo(page);
    state = assertCleanSavedState(page, await editorState(page), 'redo after resetting an existing font span');
    assert.equal(state.html, '<p>Albert whole after</p>');
    assert.equal(state.saved, state.html);
  } finally {
    await browser.close();
  }
});

test('undo and redo reverse collapsed caret font changes on blocks and inline spans', async () => {
  const browser = await chromium.launch({ args: ['--mute-audio'] });
  try {
    const { page } = await openPage(browser);
    const editor = page.getByTestId('text-editor');

    await mount(page, 'en-GB', '<p>Hello world</p>');
    await collapseCaret(page, 'Hello', 2);
    await chooseFont(page, 'jost');
    assert.equal(await editor.innerHTML(), '<p data-font="jost">Hello world</p>');
    await page.waitForFunction(() => document.querySelector('[data-testid="text-editor-font-button"]')?.textContent?.includes('Jost'));

    await pressUndo(page);
    let state = assertCleanSavedState(page, await editorState(page), 'undo block font');
    assert.equal(state.html, '<p>Hello world</p>');
    assert.equal(state.saved, state.html);
    await pressRedo(page);
    state = assertCleanSavedState(page, await editorState(page), 'redo block font');
    assert.equal(state.html, '<p data-font="jost">Hello world</p>');
    assert.equal(state.saved, state.html);

    await mount(page, 'en-GB', '<p><span data-font="jost">Hello</span> world</p>');
    await collapseCaret(page, 'Hello', 2);
    await chooseFont(page, 'albert-sans');
    assert.equal(await editor.innerHTML(), '<p><span data-font="albert-sans">Hello</span> world</p>');

    await pressUndo(page);
    state = assertCleanSavedState(page, await editorState(page), 'undo inline font');
    assert.equal(state.html, '<p><span data-font="jost">Hello</span> world</p>');
    assert.equal(state.saved, state.html);
    await pressRedo(page);
    state = assertCleanSavedState(page, await editorState(page), 'redo inline font');
    assert.equal(state.html, '<p><span data-font="albert-sans">Hello</span> world</p>');
    assert.equal(state.saved, state.html);
  } finally {
    await browser.close();
  }
});

test('editor history keeps ordinary typing and formatting undo working with font edits', async () => {
  const browser = await chromium.launch({ args: ['--mute-audio'] });
  try {
    const { page } = await openPage(browser);
    const editor = page.getByTestId('text-editor');

    await mount(page, 'en-GB', '<p>Hello</p>');
    await collapseCaret(page, 'Hello', 5);
    await page.keyboard.type(' world');
    assert.equal(await editor.innerHTML(), '<p>Hello world</p>');
    await pressUndo(page);
    assert.equal(await editor.innerHTML(), '<p>Hello</p>');
    await pressRedo(page);
    assert.equal(await editor.innerHTML(), '<p>Hello world</p>');

    await selectRange(page, 'world');
    await page.keyboard.type('there');
    assert.equal(await editor.innerHTML(), '<p>Hello there</p>');
    await pressUndo(page);
    assert.equal(await editor.innerHTML(), '<p>Hello world</p>');
    await pressRedo(page);
    assert.equal(await editor.innerHTML(), '<p>Hello there</p>');

    await selectRange(page, 'Hello');
    await page.getByRole('button', { name: 'B', exact: true }).click();
    assert.equal(await editor.innerHTML(), '<p><b>Hello</b> there</p>');
    await pressUndo(page);
    assert.equal(await editor.innerHTML(), '<p>Hello there</p>');
    await pressRedo(page);
    assert.equal(await editor.innerHTML(), '<p><b>Hello</b> there</p>');
  } finally {
    await browser.close();
  }
});

test('editor input normalizes whitelisted font markup and strips empty font spans', async () => {
  const browser = await chromium.launch({ args: ['--mute-audio'] });
  try {
    const { page } = await openPage(browser);
    await mount(page, 'en-GB', '<p>Hello world</p>');

    await page.evaluate(() => {
      const target = document.querySelector('[data-testid="text-editor"]');
      target.innerHTML = '<p><span data-font="jost"></span>Hello <font face="Jost">world</font></p>';
      target.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: null }));
    });
    await page.waitForFunction(() => window.savedHtml?.includes('data-font'));
    const state = assertCleanSavedState(page, await editorState(page), 'normalized input');
    assert.equal(state.html, '<p>Hello <span data-font="jost">world</span></p>');
    assert.equal(state.saved, '<p>Hello <span data-font="jost">world</span></p>');
  } finally {
    await browser.close();
  }
});

test('keeps data-font in the staff preview sanitizer', async () => {
  const browser = await chromium.launch({ args: ['--mute-audio'] });
  try {
    const { page } = await openPage(browser, { path: '/preview' });
    const preview = page.locator('.coursePreviewRichText');
    await preview.waitFor();
    for (const font of FONTS) {
      const locator = preview.locator(`[data-font="${font.id}"]`);
      assert.equal(await locator.count(), 1, font.id);
      await expectFamily(locator, font.family);
    }
    assert.equal(await preview.locator('[data-font="default"]').count(), 1);
    assert.equal(await preview.locator('h1 [data-font="albert-sans"]').innerText(), 'Preview heading');
  } finally {
    await browser.close();
  }
});

test('captures font menu and applied-font editor screenshots in both locales', async () => {
  const browser = await chromium.launch({ args: ['--mute-audio'] });
  await mkdir(SHOT_DIR, { recursive: true });
  const log = [];
  try {
    const { page } = await openPage(browser);
    const initial =
      '<h1 data-lp="T1">Learning point by default</h1>' +
      '<p>Default paragraph in Inter with <strong>bold body</strong> and <em>italic body</em>.</p>' +
      '<p>Albert Sans paragraph with <strong>bold Albert</strong> and <em>italic Albert</em>.</p>' +
      '<p>Jost paragraph preview text.</p>' +
      '<p>Castoro Titling headline sample.</p>' +
      '<p>Libre Baskerville paragraph with serif body.</p>' +
      '<p>Exhibit <span data-exhibit-id="e1" data-exhibit-code="E001">linked passage</span> stays linked.</p>';
    await mount(page, 'en-GB', initial);
    const editor = page.getByTestId('text-editor');

    for (const [text, id] of [
      ['Albert Sans paragraph', 'albert-sans'],
      ['Jost paragraph preview', 'jost'],
      ['Castoro Titling headline', 'castoro-titling'],
      ['Libre Baskerville paragraph', 'libre-baskerville'],
    ]) {
      await selectElementText(page, text);
      await chooseFont(page, id);
    }
    await selectRange(page, 'linked passage');
    await chooseFont(page, 'jost');
    assert.equal(await editor.locator('p span[data-font="albert-sans"] strong', { hasText: 'bold Albert' }).count(), 1);
    assert.equal(await editor.locator('p span[data-font="albert-sans"] em').count(), 1);
    assert.equal(await editor.locator('p span[data-font="albert-sans"] strong', { hasText: 'bold Albert' }).evaluate((el) => getComputedStyle(el).fontWeight), '700');
    assert.equal(await editor.locator('p span[data-font="albert-sans"] em').evaluate((el) => getComputedStyle(el).fontStyle), 'italic');
    assert.equal(await editor.locator('span[data-exhibit-id="e1"] span[data-font="jost"]').count(), 1);
    assertCleanFontMarkup(await editor.innerHTML());
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: `${SHOT_DIR}/02-applied-fonts-editor.png` });
    log.push('02-applied-fonts-editor.png: en-GB editor after applying Albert Sans, Jost, Castoro Titling and Libre Baskerville');

    await collapseCaret(page, 'Jost paragraph preview', 1);
    await page.waitForFunction(() => document.querySelector('[data-testid="text-editor-font-button"]')?.textContent?.includes('Jost'));
    await page.getByTestId('text-editor-font-button').screenshot({ path: `${SHOT_DIR}/05-font-button.png` });
    log.push('05-font-button.png: font toolbar button with Jost active and visible chevron');
    const menu = await openFontMenu(page);
    assert.equal(await page.getByTestId('text-editor-font-option-jost').getAttribute('aria-checked'), 'true');
    assert.match(await menu.innerText(), /Rational/);
    assert.match(await menu.innerText(), /Literary/);
    await page.screenshot({ path: `${SHOT_DIR}/01-font-menu-open.png` });
    log.push('01-font-menu-open.png: en-GB toolbar font menu open with Jost checked');
    await page.keyboard.press('Escape');
    await page.getByTestId('text-editor-font-menu').waitFor({ state: 'detached' });

    const styled = await editor.innerHTML();
    await mount(page, 'zh-CN', styled);
    await collapseCaret(page, 'Learning point by default', 2);
    await page.waitForFunction(() => document.querySelector('[data-testid="text-editor-font-button"]')?.textContent?.includes('默认字体'));
    const zhMenu = await openFontMenu(page);
    const zhText = await zhMenu.innerText();
    assert.match(zhText, /默认字体/);
    assert.match(zhText, /理性/);
    assert.match(zhText, /文艺/);
    assert.match(zhText, /全大写/);
    assert.equal(await page.getByTestId('text-editor-font-option-default').getAttribute('aria-checked'), 'true');
    await page.screenshot({ path: `${SHOT_DIR}/03-font-menu-zh-CN.png` });
    log.push('03-font-menu-zh-CN.png: zh-CN toolbar font menu open with Chinese copy');
    await page.keyboard.press('Escape');
    await page.getByTestId('text-editor-font-menu').waitFor({ state: 'detached' });

    const previewPage = await openPage(browser, { path: '/preview' });
    await previewPage.page.locator('.coursePreviewRichText').waitFor();
    await previewPage.page.screenshot({ path: `${SHOT_DIR}/04-staff-preview.png` });
    log.push('04-staff-preview.png: staff preview rendering fonts through the global stylesheet');
  } finally {
    await writeFile(`${SHOT_DIR}/visual-log.txt`, log.join('\n') + '\n');
    await browser.close();
  }
});
