import assert from 'node:assert/strict';
import {test} from 'node:test';
import {chromium} from 'playwright';
import {build} from 'vite';
import {mkdir,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
let bundled;
async function getBundle() {
  if (!bundled) bundled = build({
    configFile:false, root:fileURLToPath(new URL('..',import.meta.url)),
    oxc:{jsx:{runtime:'automatic'}}, define:{'process.env.NODE_ENV':JSON.stringify('production')},
    build:{write:false,lib:{entry:fileURLToPath(new URL('./inline-exhibit-harness.tsx',import.meta.url)),name:'InlineHarness',formats:['iife']},
      rollupOptions:{output:{}}}
  }).then(result=>{
    const output=Array.isArray(result)?result[0].output:result.output;
    return output.find(item=>item.type==='chunk').code;
  });
  return bundled;
}
test("isolated editor links, replaces and unlinks images and selected text", async () => {
  const bundle = await getBundle();
  const browser = await chromium.launch({args:['--mute-audio']});
  const log = [];
  await mkdir("test-results/inline-exhibit", {recursive:true});
  try {
    const page=await browser.newPage();
    let uploads=0;
    await page.route("**/*", async route=>{
      if (route.request().method()==="POST" && new URL(route.request().url()).pathname.endsWith("/media")) {
        uploads++;
        return route.fulfill({json:{success:true,data:{id:"replacement"}}});
      }
      return route.fulfill({contentType:"text/html",body:'<div id="root"></div>'});
    });
    await page.goto("http://inline-editor.test");
    await page.addScriptTag({content:bundle});
    for (const locale of ["en-GB","zh-CN"]) {
      const zh=locale==="zh-CN";
      await page.evaluate(p=>window.mount(p),locale);
      const editor=page.getByTestId("text-editor");
      await editor.locator("img").click();
      await page.getByRole("button",{name:zh?"关联展品":"Link exhibit"}).click();
      await page.getByRole("button",{name:zh?/图示/:/Diagram/}).click();
      assert.equal(await editor.locator('img[data-exhibit-id="e1"]').count(),1);
      await page.locator('input[type=file][accept="image/*"]').nth(1).setInputFiles({name:"new.png",mimeType:"image/png",buffer:Buffer.from("picture")});
      await page.waitForFunction(()=>document.querySelector('[data-testid="text-editor"] img')?.getAttribute("src")?.endsWith("/replacement"));
      assert.equal(await editor.locator('img[data-exhibit-id="e1"]').count(),1);
      await page.getByRole("button",{name:zh?"解除展品关联":"Unlink exhibit"}).click();
      assert.equal(await editor.locator('img[data-exhibit-id]').count(),0);
      assert.equal(await editor.locator('img[src$="/replacement"]').count(),1);
      await editor.locator("p").first().evaluate(el=>{
        const selection=window.getSelection(), range=document.createRange();
        range.selectNodeContents(el); selection.removeAllRanges(); selection.addRange(range);
      });
      await page.getByRole("button",{name:zh?"关联展品":"Link exhibit"}).click();
      await page.getByRole("button",{name:zh?/视频/:/Video/}).click();
      assert.equal(await editor.locator('span[data-exhibit-id="e2"]').count(),1);
      await editor.locator('img').click();
      assert.equal(await page.getByRole('button',{name:zh?'删除图片':'Delete image'}).count(),1);
      await editor.locator('span[data-exhibit-id="e2"]').click();
      assert.equal(await page.getByRole('button',{name:zh?'删除图片':'Delete image'}).count(),0);
      assert.equal(await page.getByRole('button',{name:zh?'查看展品':'View exhibit'}).count(),1);
      await page.getByRole("button",{name:zh?"解除展品关联":"Unlink exhibit"}).click();
      assert.equal(await editor.locator('span[data-exhibit-id]').count(),0);
      assert.match(await editor.innerText(),/Read this passage/);
      log.push(locale+" image linked, replaced, unlinked; selected text linked and unlinked");
    }
    assert.equal(uploads,2);
  } finally {
    await writeFile("test-results/inline-exhibit/editor-interaction.log",log.join("\n"));
    await browser.close();
  }
});

test("staff preview filters executable markup and opens only known exhibits", async () => {
  const bundle = await getBundle();
  const browser=await chromium.launch({args:['--mute-audio']});
  try {
    const page=await browser.newPage();
    await page.route("**/*",route=>route.fulfill({contentType:"text/html",body:'<div id="root"></div>'}));
    await page.goto("http://inline-preview.test/preview");
    await page.addScriptTag({content:bundle});
    await page.getByRole("button",{name:"Open diagram"}).waitFor();
    assert.equal(await page.locator('#root [onclick],#root [onerror],#root script').count(),0);
    assert.equal(await page.getByText("Missing").getAttribute("role"),null);
    assert.equal(await page.locator('img[src^="https://outside.test"]').count(),0);
    await page.getByRole("button",{name:"Open diagram"}).click();
    await page.getByRole("dialog").waitFor();
    assert.equal(await page.evaluate(()=>Boolean(window.compromised)),false);
  } finally { await browser.close(); }
});

test('late image upload cannot overwrite a changed selection or another language', async () => {
  const bundle=await getBundle();
  const browser=await chromium.launch({args:['--mute-audio']});
  try {
    const page=await browser.newPage();
    let release;
    let started;
    let requestStarted=new Promise(resolve=>{started=resolve});
    let gate=new Promise(resolve=>{release=resolve});
    await page.route('**/*',async route=>{
      if (route.request().method()==='POST' && new URL(route.request().url()).pathname.endsWith('/media')) {
        started();
        await gate;
        return route.fulfill({json:{success:true,data:{id:'late'}}});
      }
      return route.fulfill({contentType:'text/html',body:'<div id="root"></div>'});
    });
    await page.goto('http://inline-editor.test');
    await page.addScriptTag({content:bundle});
    await page.evaluate(()=>window.mount('en-GB'));
    await page.getByTestId('text-editor').locator('img').click();
    await page.locator('input[type=file][accept="image/*"]').nth(1).setInputFiles({name:'new.png',mimeType:'image/png',buffer:Buffer.from('image')});
    await requestStarted;
    await page.getByTestId('text-editor').locator('p').first().click();
    release();
    await page.waitForFunction(()=>!document.querySelector('input[type=file][accept="image/*"]')?.disabled);
    assert.equal(await page.getByTestId('text-editor').locator('img[src$="/late"]').count(),0);
    requestStarted=new Promise(resolve=>{started=resolve});
    gate=new Promise(resolve=>{release=resolve});
    await page.getByTestId('text-editor').locator('img').click();
    await page.locator('input[type=file][accept="image/*"]').nth(1).setInputFiles({name:'new.png',mimeType:'image/png',buffer:Buffer.from('image')});
    await requestStarted;
    await page.evaluate(()=>window.mount('zh-CN'));
    const response=page.waitForResponse(r=>r.request().method()==='POST' && r.url().endsWith('/media'));
    release();
    await response;
    assert.equal(await page.getByTestId('text-editor').locator('img[src$="/late"]').count(),0);
  } finally { await browser.close(); }
});

test('text and image targets stay separate during rapid switching and reopening', async () => {
  const bundle = await getBundle();
  const browser = await chromium.launch({ args: ['--mute-audio'] });
  try {
    const page = await browser.newPage();
    await page.route('**/*', route => route.fulfill({contentType:'text/html', body:'<div id="root"></div>'}));
    await page.goto('http://inline-editor.test');
    await page.addScriptTag({content:bundle});
    for (const locale of ['en-GB', 'zh-CN']) {
      await page.evaluate(locale => window.mount(locale), locale);
      const editor = page.getByTestId('text-editor');
      const zh = locale === 'zh-CN';
      const link = page.getByRole('button', {name:zh ? '关联展品' : 'Link exhibit', exact:true});
      const video = page.getByRole('button', {name:zh ? /视频/ : /Video/});
      const diagram = page.getByRole('button', {name:zh ? /图示/ : /Diagram/});
      async function dragText(text) {
        const paragraph = editor.getByText(text, {exact:true});
        await paragraph.scrollIntoViewIfNeeded();
        const points = await paragraph.evaluate(el => {
          const node = el.firstChild;
          const range = document.createRange();
          const rect = (start, end) => {
            range.setStart(node, start); range.setEnd(node, end);
            const r = range.getBoundingClientRect();
            return {x:r.x, right:r.right, y:r.y + r.height / 2};
          };
          const first = rect(0, 1), last = rect(node.textContent.length - 1, node.textContent.length);
          return {start:{x:first.x + 0.1, y:first.y}, end:{x:last.right - 0.1, y:last.y}};
        });
        await page.mouse.move(points.start.x, points.start.y);
        await page.mouse.down();
        await page.mouse.move(points.end.x, points.end.y, {steps:12});
        await page.mouse.up();
        assert.equal(await page.evaluate(() => window.getSelection().toString()), text);
      }
      await dragText('Read this passage.');
      await link.click(); await video.click();
      // Clicking an image may leave the previous text range selected in Chromium.
      await editor.locator('img').click();
      await link.click(); await diagram.click();
      assert.equal(await editor.locator('span[data-exhibit-id="e2"]').count(), 1);
      assert.equal(await editor.locator('img[data-exhibit-id="e1"]').count(), 1);
      await dragText('Compare the diagram.');
      await link.click(); await video.click();
      assert.equal(await editor.locator('span[data-exhibit-id="e2"]').count(), 2);
      assert.equal(await editor.locator('img[data-exhibit-id="e1"]').count(), 1);
      // Cancelling the picker must not change any existing association.
      const saved = await page.evaluate(() => window.savedHtml);
      assert.equal(await editor.innerHTML(), saved);
      await editor.locator('img').click(); await link.click();
      await page.getByRole('dialog').waitFor({state:'visible'});
      await page.keyboard.press('Escape');
      await page.getByRole('dialog').waitFor({state:'hidden'});
      assert.equal(await editor.innerHTML(), saved);
      await page.evaluate(({locale, saved}) => window.mount(locale, saved), {locale, saved});
      assert.equal(await editor.locator('span[data-exhibit-id="e2"]').count(), 2);
      assert.equal(await editor.locator('img[data-exhibit-id="e1"]').count(), 1);
      await page.evaluate(locale => window.mount(locale), zh ? 'en-GB' : 'zh-CN');
      assert.equal(await editor.locator('[data-exhibit-id]').count(), 0);
    }
  } finally { await browser.close(); }
});

test('dragging outside the editor cannot reassign a link even if Chromium clips the selection', async () => {
  const browser = await chromium.launch({args:['--mute-audio']});
  try {
    const page = await browser.newPage();
    await page.setContent('<p id="outside">Outside the editor</p><div id="root"></div>');
    await page.addScriptTag({content:await getBundle()});
    const initial = '<p><span data-exhibit-id="e1">Original link</span> plain text</p>';
    await page.evaluate(html => window.mount('en-GB', html), initial);
    const editor = page.getByTestId('text-editor');
    const link = page.getByRole('button', {name:'Link exhibit', exact:true});
    const original = editor.locator('[data-exhibit-id="e1"]');
    const inside = await original.boundingBox();
    const outside = await page.locator('#outside').boundingBox();
    await page.mouse.move(inside.x + inside.width / 2, inside.y + inside.height / 2);
    await page.mouse.down();
    await page.mouse.move(outside.x + 10, outside.y + outside.height / 2, {steps:16});
    await page.mouse.up();
    await link.click();
    assert.equal(await page.getByRole('dialog').count(), 0);
    assert.equal(await page.evaluate(() => window.notices.length), 1);
    // A real Range can also cross the editor without any pointer events.
    await original.click();
    await original.evaluate(el => {
      window.getSelection().setBaseAndExtent(el.firstChild, 2, document.querySelector('#outside').firstChild, 3);
    });
    await link.click();
    assert.equal(await page.getByRole('dialog').count(), 0);
    assert.equal(await page.evaluate(() => window.notices.length), 2);
    assert.equal(await editor.innerHTML(), initial);
    // A fresh intentional click may edit the original link.
    await original.click();
    await link.click();
    await page.getByRole('button', {name:/Video/}).click();
    assert.equal(await editor.locator('[data-exhibit-id="e2"]').textContent(), 'Original link');
  } finally { await browser.close(); }
});

test('crossing existing links, images or paragraphs is rejected in either drag direction', async () => {
  const bundle = await getBundle();
  const browser = await chromium.launch({args:['--mute-audio']});
  try {
    const page = await browser.newPage({viewport:{width:1200,height:900}});
    await page.route('**/*', route => route.fulfill({contentType:'text/html',body:'<div id="root"></div>'}));
    await page.goto('http://inline-editor.test');
    await page.addScriptTag({content:bundle});
    for (const locale of ['en-GB','zh-CN']) {
      const initial = '<p><span data-exhibit-id="e1" data-exhibit-code="E001">甲乙</span>丙丁</p><p>戊己</p><p><img src="/image" alt="Picture"></p><p>庚辛</p>';
      await page.evaluate(({locale,initial}) => {window.notices=[];window.savedHtml=undefined;window.mount(locale,initial)}, {locale,initial});
      const editor = page.getByTestId('text-editor');
      const link = page.getByRole('button',{name:locale === 'zh-CN' ? '关联展品' : 'Link exhibit',exact:true});
      const video = page.getByRole('button',{name:locale === 'zh-CN' ? /视频/ : /Video/});
      async function drag(from, to) {
        // A drag starting inside the preceding selection moves the highlighted
        // content on Linux. Start each independent selection with a caret.
        await editor.click({position:{x:6, y:6}});
        assert.equal(await page.evaluate(() => window.getSelection().isCollapsed), true);
        const before = await editor.innerHTML();
        const points = await editor.evaluate((el, [from,to]) => {
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          const chars = [];
          while (walker.nextNode()) {
            const node = walker.currentNode;
            for (let i=0;i<node.textContent.length;i++) chars.push({node,i});
          }
          function point(index, trailing) {
            const {node,i} = chars[index];
            const range = document.createRange();
            range.setStart(node,i); range.setEnd(node,i+1);
            const r = range.getBoundingClientRect();
            return {x:trailing?r.right-0.1:r.left+0.1,y:r.y+r.height/2};
          }
          return [point(from,from>to),point(to,from<to)];
        }, [from,to]);
        await page.mouse.move(points[0].x,points[0].y);
        await page.mouse.down();
        await page.mouse.move(points[1].x,points[1].y,{steps:15});
        await page.mouse.up();
        assert.equal(await editor.innerHTML(), before, `drag ${from} to ${to} should only select`);
        const selected = await page.evaluate(() => window.getSelection().toString().replace(/\s/g, ''));
        assert.equal(selected, '甲乙丙丁戊己庚辛'.slice(Math.min(from,to),Math.max(from,to)+1));
      }
      const unchanged = await editor.innerHTML();
      for (const [from,to] of [[1,2],[2,1],[0,4],[4,0],[3,6],[6,3]]) {
        await drag(from,to);
        const count = await page.evaluate(() => window.notices.length);
        await link.click();
        assert.equal(await page.getByRole('dialog').count(),0);
        assert.equal(await page.evaluate(() => window.notices.length),count+1);
        assert.equal(await editor.innerHTML(),unchanged);
        assert.equal(await page.evaluate(() => window.savedHtml),undefined);
      }
      // A neighbouring plain selection is safe, and selecting within an old
      // link replaces only that link. Both changes reach onChange.
      await drag(2,3);
      await link.click(); await video.click();
      assert.equal(await editor.locator('span[data-exhibit-id="e1"]').textContent(),'甲乙');
      assert.equal(await editor.locator('span[data-exhibit-id="e2"]').textContent(),'丙丁');
      assert.match(await page.evaluate(() => window.savedHtml),/data-exhibit-id="e2"/);
      await drag(0,1);
      await link.click(); await video.click();
      assert.equal(await editor.locator('span[data-exhibit-id="e2"]').count(),2);
      assert.equal(await editor.locator('span span').count(),0);
      const saved = await page.evaluate(() => window.savedHtml);
      await page.evaluate(({locale,saved}) => window.mount(locale,saved), {locale,saved});
      assert.equal(await editor.locator('span[data-exhibit-id="e2"]').count(),2);
    }
  } finally { await browser.close(); }
});

test('linking or cancelling an exhibit keeps the editor scroll position and selection', async () => {
  const bundle = await getBundle();
  const browser = await chromium.launch({args:['--mute-audio']});
  try {
    const page = await browser.newPage({viewport: {width: 1600, height: 900}});
    // Match the backoffice layout: main.content is the scroll container and the
    // picker modal is fixed to the viewport, so focusing the modal search input
    // does not move the editor beneath it. Disable scroll anchoring so toolbar
    // buttons appearing does not mask or mimic a focus scroll.
    await page.route('**/*', route => route.fulfill({
      contentType: 'text/html',
      body: `<style>
        html,body{margin:0;height:100%}
        #root{height:100vh;overflow-y:auto;overflow-anchor:none}
        .modalBackdrop{position:fixed;inset:0;display:flex;align-items:flex-start;justify-content:center;padding:180px 20px 40px;overflow-y:auto;z-index:1000}
        .modal{width:100%;max-width:832px;background:#fff}
      </style><div id="root"></div>`,
    }));
    await page.goto('http://inline-editor.test');
    await page.addScriptTag({content: bundle});
    const paragraphs = count => Array.from({length: count}, (_, index) =>
      `<p>Paragraph ${index + 1}. Read this long lesson carefully before moving on.</p>`).join('');
    const inMiddle = '<p>Paragraph 61. Look at this picture: <img src="/api/backoffice/courses/course/media/old" alt="Picture" style="display:block;width:240px;height:120px"> and keep reading.</p>';
    await page.evaluate(html => window.mount('en-GB', html), `${paragraphs(60)}${inMiddle}${paragraphs(40)}`);
    const editor = page.getByTestId('text-editor');
    const scroller = page.locator('#root');
    const image = editor.locator('img');
    // Scroll the image into the middle of the scroll container: the user is
    // editing in the body of a long lesson, far from the top of the editor.
    const scrollTop = await page.evaluate(() => {
      const container = document.querySelector('#root');
      const img = document.querySelector('[data-testid="text-editor"] img');
      const containerBox = container.getBoundingClientRect();
      const imageBox = img.getBoundingClientRect();
      container.scrollTop += (imageBox.top + imageBox.height / 2) - (containerBox.top + containerBox.height / 2);
      return container.scrollTop;
    });
    assert.ok(scrollTop > 300, `expected the editor to be scrolled well down, got ${scrollTop}`);
    await image.click();
    await page.evaluate(() => {
      const selection = window.getSelection();
      window.selectionBeforeLink = selection && selection.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
    });
    assert.equal(await page.evaluate(() => {
      const before = window.selectionBeforeLink;
      const editorElement = document.querySelector('[data-testid="text-editor"]');
      return Boolean(before && editorElement.contains(before.startContainer) && editorElement.contains(before.endContainer));
    }), true, 'clicking the image should leave a selection inside the editor');
    const selectionRestored = () => page.evaluate(() => {
      const selection = window.getSelection();
      const before = window.selectionBeforeLink;
      if (!selection || !selection.rangeCount || !before) return false;
      const range = selection.getRangeAt(0);
      return range.startContainer === before.startContainer && range.startOffset === before.startOffset &&
        range.endContainer === before.endContainer && range.endOffset === before.endOffset;
    });
    await page.getByRole('button', {name: 'Link exhibit', exact: true}).click();
    await page.getByRole('dialog').waitFor({state: 'visible'});
    await page.getByRole('button', {name: /Diagram/}).click();
    assert.equal(await editor.locator('img[data-exhibit-id="e1"]').count(), 1);
    assert.equal(await scroller.evaluate(el => el.scrollTop), scrollTop, 'linking an exhibit must not scroll the editor back to the top');
    assert.equal(await selectionRestored(), true, 'the selection must return to where it was before linking');
    // Opening the picker on the linked image and dismissing it with Escape must
    // not move the viewport either.
    await image.click();
    await page.getByRole('button', {name: 'Link exhibit', exact: true}).click();
    await page.getByRole('dialog').waitFor({state: 'visible'});
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({state: 'hidden'});
    assert.equal(await scroller.evaluate(el => el.scrollTop), scrollTop, 'cancelling the picker must not scroll the editor back to the top');
    assert.equal(await selectionRestored(), true, 'cancelling the picker must keep the selection where it was');
  } finally { await browser.close(); }
});

test('cancelling the exhibit picker keeps focus on the trigger and selection inside the linked span in Chromium', async () => {
  const bundle = await getBundle();
  const browser = await chromium.launch({args: ['--mute-audio']});
  try {
    const page = await browser.newPage({viewport: {width: 1200, height: 800}});
    await page.route('**/*', route => route.fulfill({
      contentType: 'text/html',
      body: `<style>
        html,body{margin:0;height:100%}
        #root{height:100vh;overflow-y:auto;overflow-anchor:none}
        .modalBackdrop{position:fixed;inset:0;display:flex;align-items:flex-start;justify-content:center;padding:120px 20px 40px;overflow-y:auto;z-index:1000}
        .modal{width:100%;max-width:560px;background:#fff}
      </style><div id="root"></div>`,
    }));
    await page.goto('http://inline-editor.test');
    await page.addScriptTag({content: bundle});
    const filler = Array.from({length: 60}, (_, index) =>
      `<p>Paragraph ${index + 1}. Read this long lesson carefully before moving on.</p>`).join('');
    const initial = `<h1>Lesson title</h1>${filler}<p>Middle <span data-exhibit-id="e1" data-exhibit-code="E001">linked passage</span> here.</p>${filler}`;
    await page.evaluate(html => window.mount('en-GB', html), initial);
    const editor = page.getByTestId('text-editor');
    const link = page.getByRole('button', {name: 'Link exhibit', exact: true});
    const dialog = page.getByRole('dialog');
    const span = editor.locator('span[data-exhibit-id="e1"]');
    await span.scrollIntoViewIfNeeded();
    const scrollTop = await page.evaluate(() => {
      const container = document.querySelector('#root');
      const target = document.querySelector('[data-testid="text-editor"] span[data-exhibit-id="e1"]');
      const c = container.getBoundingClientRect();
      const r = target.getBoundingClientRect();
      container.scrollTop += (r.top + r.height / 2) - (c.top + c.height / 2);
      return container.scrollTop;
    });
    assert.ok(scrollTop > 300, `expected the editor to be scrolled well down, got ${scrollTop}`);

    async function selectLinkedPassage() {
      await page.evaluate(() => {
        const target = document.querySelector('[data-testid="text-editor"] span[data-exhibit-id="e1"]');
        const text = target.firstChild;
        const range = document.createRange();
        range.setStart(text, 0);
        range.setEnd(text, text.textContent.length);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      });
    }
    async function state() {
      return page.evaluate(() => {
        const selection = window.getSelection();
        const range = selection && selection.rangeCount ? selection.getRangeAt(0) : null;
        const span = document.querySelector('[data-testid="text-editor"] span[data-exhibit-id="e1"]');
        const linkButton = Array.from(document.querySelectorAll('button'))
          .find(button => button.textContent.trim() === 'Link exhibit');
        return {
          activeIsLinkButton: document.activeElement === linkButton,
          selected: selection?.toString(),
          inLinkedSpan: Boolean(range && span && span.contains(range.startContainer) && span.contains(range.endContainer)),
          startOffset: range?.startOffset,
          endOffset: range?.endOffset,
          html: document.querySelector('[data-testid="text-editor"]').innerHTML,
          scrollTop: document.querySelector('#root').scrollTop,
        };
      });
    }

    for (const mode of ['Escape', 'closeButton', 'backdrop']) {
      await selectLinkedPassage();
      await link.click();
      await dialog.waitFor({state: 'visible'});
      if (mode === 'Escape') await page.keyboard.press('Escape');
      else if (mode === 'closeButton') await page.locator('.modalClose').click();
      else await page.locator('.modalBackdrop').click({position: {x: 5, y: 5}});
      await dialog.waitFor({state: 'hidden'});
      const after = await state();
      assert.equal(after.activeIsLinkButton, true, `${mode}: activeElement must be the Link exhibit trigger button`);
      assert.equal(after.selected, 'linked passage', `${mode}: the original range must be restored`);
      assert.equal(after.inLinkedSpan, true, `${mode}: the restored selection must stay inside the linked span, not the heading`);
      assert.equal(after.startOffset, 0, `${mode}: selection start offset must be restored`);
      assert.equal(after.endOffset, 14, `${mode}: selection end offset must be restored`);
      assert.equal(after.html, initial, `${mode}: cancelling the picker must not change the editor content`);
      assert.equal(after.scrollTop, scrollTop, `${mode}: cancelling the picker must not scroll the editor`);
    }
  } finally { await browser.close(); }
});
