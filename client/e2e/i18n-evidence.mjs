// Read raw catalogues, never the application's translation or formatting helpers.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import ts from 'typescript'
import { LOCALES } from '../src/backoffice/lib/i18n/config.ts'

export { LOCALES }
const read = path => fs.readFileSync(new URL('../src/' + path, import.meta.url), 'utf8')
const catalogues = new Map(LOCALES.map(locale => [locale, JSON.parse(read('backoffice/messages/' + locale + '.json'))]))
const source = ts.createSourceFile('App.tsx', read('App.tsx'), ts.ScriptTarget.Latest, true)
const routes = []
const rows = []
function visit(node) {
  if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText(source) === 'Route') {
    const path = node.attributes.properties.find(p => ts.isJsxAttribute(p) && p.name.text === 'path')
    if (path) {
      assert.ok(path.initializer && ts.isStringLiteral(path.initializer), 'Add a browser entry for the computed route')
      if (!['/:locale', '*'].includes(path.initializer.text)) routes.push(path.initializer.text)
    }
  }
  ts.forEachChild(node, visit)
}
visit(source)
assert.ok(routes.length && LOCALES.length > 1)

export function expected(locale, key, vars = {}) {
  const value = key.split('.').reduce((obj, part) => obj?.[part], catalogues.get(locale))
  assert.equal(typeof value, 'string', `No ${locale} message for ${key}`)
  assert.ok(value.trim())
  const names = [...value.matchAll(/\{(\w+)\}/g)].map(m => m[1])
  assert.deepEqual([...new Set(names)].sort(), Object.keys(vars).sort(), key)
  return value.replace(/\{(\w+)\}/g, (_, name) => String(vars[name]))
}

export function compare(actual, configured, id) {
  assert.equal(typeof actual, 'string', id)
  assert.doesNotMatch(actual, /\{\w+\}/u, `Unresolved placeholder at ${id}`)
  assert.equal(actual.trim(), configured.trim(), id)
}

// Each check has a location and a source key. Keep sensitive field values and
// raw page text out of exported receipts, including failed assertions.
export async function verify(page, locale, route, state, controls, options = {}) {
  assert.ok(routes.includes(route), 'Unknown route ' + route)
  assert.ok(controls.length)
  const row = { route, locale, state, status: 'failed', checks: 0, controls: [] }
  rows.push(row)
  const path = options.path ?? route
  row.reason = 'wrong route or page language'
  await page.locator('html[lang="' + locale + '"]').waitFor({ timeout: 10000 })
  const pathname = new URL(page.url()).pathname
  assert.equal(pathname, '/' + locale + '/' + path)
  assert.equal(await page.getAttribute('html', 'lang'), locale)
  if (options.opposite) assert.notEqual((await page.evaluate(() => navigator.language)).split('-')[0], locale.split('-')[0])
  row.checks = options.opposite ? 3 : 2
  for (const [selector, key, attr = 'text', vars = {}, literal] of controls) {
    const id = [locale, route, state, selector, attr, key].join(' / ')
    row.reason = 'control mismatch: ' + key
    const element = page.locator(selector)
    await element.waitFor({ state: 'visible', timeout: 10000 })
    const actual = attr === 'text' ? await element.innerText()
      : attr === 'inputValue' ? await element.inputValue() : await element.getAttribute(attr)
    const configured = literal ?? expected(locale, key, vars)
    compare(actual, configured, id)
    // Export only text already proven equal to our fixed fixtures or catalogue.
    // Inputs, email examples and any unexpected text never enter the artifact.
    const values = attr === 'inputValue' || configured.includes('@')
      ? { redacted: true }
      : { expected: configured.trim(), actual: actual.trim() }
    row.controls.push({ selector, attr, key, ...values })
    row.checks++
  }
  row.reason = 'unexpected redirect after render'
  assert.equal(new URL(page.url()).pathname, '/' + locale + '/' + path)
  row.status = 'passed'
  delete row.reason
}

export async function checkSettingsRedirect(page, locale, target) {
  const row = { locale, route: 'settings', state: 'index', status: 'failed', checks: 0, reason: 'Unexpected settings redirect' }
  rows.push(row)
  const url = new URL('/' + locale + '/' + target, page.url())
  await page.waitForURL(url.href, { timeout: 10000 })
  assert.equal(page.url(), url.href)
  row.checks++
  row.status = 'redirect'
  row.reason = 'Expected module index redirect to ' + target
}

export function assertCoverage() {
  for (const route of routes) for (const locale of LOCALES) {
    const scenarios = rows.filter(row => row.route === route && row.locale === locale)
    assert.ok(scenarios.length, 'Missing route ' + route + ' for ' + locale)
    for (const row of scenarios) {
      const allowed = route === 'settings' ? 'redirect' : 'passed'
      assert.equal(row.status, allowed, [route, locale, row.state, row.reason].join(' / '))
      if (allowed === 'passed') assert.ok(row.controls.length)
    }
  }
}

export function writeEvidence() {
  if (!process.env.I18N_BROWSER_REPORT) return
  for (const route of routes) for (const locale of LOCALES) {
    if (!rows.some(row => row.route === route && row.locale === locale)) {
      rows.push({ locale, route, state: 'uncovered', status: 'blocked', checks: 0, reason: 'No completed browser scenario for this route' })
    }
  }
  const evidence = { routes, locales: LOCALES, rows, runtime: 'Chromium + Vite, intercepted API fixtures' }
  fs.writeFileSync(process.env.I18N_BROWSER_REPORT, JSON.stringify(evidence, null, 2) + '\n')
}
