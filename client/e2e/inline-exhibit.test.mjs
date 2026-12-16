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
  const browser = await chromium.launch();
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
  const browser=await chromium.launch();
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
  const browser=await chromium.launch();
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
