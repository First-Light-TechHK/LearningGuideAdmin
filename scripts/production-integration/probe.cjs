const assert = require('node:assert/strict')
const cp = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const cfg = JSON.parse(fs.readFileSync(0, 'utf8'))
const { psql, portalName, adminName, portal, admin, token, owner, pgdata, login, restricted, loginPassword } = cfg
const dayNow = () => Math.floor((Date.now() + 8 * 3_600_000) / 86_400_000)
let stage = 'seed'
function checkPrivateRun() {
  const run = path.dirname(pgdata)
  assert.match(run, /^\/(?:private\/)?tmp\/lg-qa-[a-z0-9_]{8}$/)
  assert.equal(path.basename(pgdata), 'pg')
  assert.equal(fs.realpathSync(process.env.HOME), run)
  assert.equal(fs.realpathSync(pgdata), pgdata)
  assert.equal(process.ppid, cfg.launcherPid)
  const marker = path.join(run, 'run-proof')
  const stat = fs.lstatSync(marker)
  assert.ok(stat.isFile() && stat.uid === process.getuid() && (stat.mode & 0o777) === 0o600)
  assert.match(cfg.marker, /^[0-9a-f]{64}$/)
  assert.equal(fs.readFileSync(marker, 'ascii'), cfg.marker)
}
const hkDay = Date.parse(cfg.today) / 86_400_000
const quote = value => "'" + String(value).replaceAll("'", "''") + "'"
function sql(statement, database = portalName) {
  assert.ok([portalName, adminName].includes(database))
  assert.match(owner, /^qa_[a-f0-9]{24}$/)
  assert.equal(database, owner + (database === portalName ? '_p' : '_a'))
  assert.equal(dayNow(), hkDay)
  const guard = `DO $qa$ BEGIN
    IF current_setting('data_directory') <> ${quote(pgdata)}
       OR current_setting('cluster_name') <> ${quote(owner)}
       OR current_database() <> ${quote(database)}
       OR current_user <> ${quote(owner)}
       OR inet_server_addr() <> '127.0.0.1'::inet THEN
      RAISE EXCEPTION 'Unexpected QA database identity';
    END IF;
  END $qa$;`
  return cp.execFileSync(psql, ['-X', '-w', '-h', '127.0.0.1', '-p', String(cfg.port), '-U', owner, '-d', database,
    '-v', 'ON_ERROR_STOP=1', '-qAt', '-c', 'BEGIN; ' + guard + statement + '; COMMIT;'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: { PATH: process.env.PATH, PGPASSWORD: cfg.password } })
}
async function checkUi(page, count, requestedWindow) {
  const request = page.waitForResponse(r => r.url().startsWith(admin + '/api/reporting/students?'))
  await page.goto(admin + '/en-GB/reporting')
  const response = await request
  assert.equal(new URL(response.url()).searchParams.get('window'), 'through-today')
  const report = (await response.json()).data
  if (requestedWindow) assert.equal(report.window, requestedWindow)
  const line = page.locator('p').filter({ hasText: 'New registrations today' })
  await line.waitFor({ timeout: 20_000 })
  assert.equal(await line.locator('strong').textContent(), count)
  assert.equal(await line.locator('time').textContent(), cfg.today)
  if (report.window === 'through-today') {
    assert.match(await page.locator('.reportPeriod').textContent(), /including today/)
    assert.equal(report.endDate, cfg.today)
    await page.getByRole('button', { name: 'Registrations', exact: true }).click()
    if (count === 'Data unavailable') {
      await page.getByText('REGISTRATION_SOURCE_FAILED', { exact: true }).waitFor()
    } else {
      await page.getByRole('button', { name: cfg.today + ' · Registrations ' + count, exact: true }).waitFor()
    }
    if (count === '1') {
      await page.locator('.reportFilters select').selectOption('30')
      await page.getByRole('button', { name: 'Course Views', exact: true }).click()
      await page.locator('.reportCourseGrid').waitFor()
      assert.equal(await page.locator('.reportKpi dd').first().textContent(), '6')
      assert.equal(await page.locator('.reportPlot rect').count(), 11)
    }
  } else {
    // Backward compatibility with the pinned completed-day Portal.
    assert.match(await page.locator('.reportPeriod').textContent(), /Today is excluded/)
  }
}
async function checkOrderUi(page, report) {
  await page.goto(admin + '/en-GB/reporting')
  await page.getByText('New registrations today', { exact: false }).first().waitFor()
  await page.locator('.reportFilters select').selectOption('1')
  await page.locator('.reportPeriod strong').filter({ hasText: cfg.today + ' – ' + cfg.today }).waitFor()
  const request = page.waitForResponse(r => r.url().startsWith(admin + '/api/reporting/orders?'))
  await page.getByRole('button', { name: 'Orders', exact: true }).click()
  const response = await request
  assert.equal(response.status(), 200)
  const params = new URL(response.url()).searchParams
  assert.equal(params.get('period'), '1')
  assert.equal(params.get('window'), 'through-today')
  assert.equal(params.get('evidence'), 'verified')
  const e = report.evidence
  assert.equal(Object.hasOwn(e, 'verificationConfigured'), false)
  await page.getByText('ORDER_VERIFICATION_INCOMPLETE', { exact: true }).waitFor()
  assert.deepEqual(await page.locator('.reportKpi dd').allTextContents(), ['—', '—', '—'])
  assert.equal(await page.locator('.reportPlot').count(), 0)
  assert.deepEqual(await page.locator('.reportExcluded dd').allTextContents(),
    [e.unverifiedOrders, e.demoOrders, e.otherModeOrders, report.undatedOrders, e.undatedDemoOrders, e.invalidOrders].map(String))
}
;(async () => {
  checkPrivateRun()
  const { chromium } = require(cfg.playwright)
  const browser = await chromium.launch({ args: ['--mute-audio'] })
  try {
    const context = await browser.newContext({ ignoreHTTPSErrors: true })
    stage = 'authentication'
    const path = '/api/reporting/students?period=1&coverage=observed'
    assert.equal((await context.request.get(admin + path)).status(), 401)
    const signed = await context.request.post(admin + '/api/auth/sign-in', {
      headers: { Origin: admin },
      data: { email: login, password: loginPassword },
    })
    assert.equal(signed.status(), 200)
    const mark = label => { stage = label }
    stage = 'authorization'
    sql(`WITH restricted AS (
      INSERT INTO employees (login_email, role, account_status, email_verification, email_verified_at, password_hash)
      SELECT ${quote(restricted)}, 'GRAPHIC_DESIGNER', 'ACTIVE', 'VERIFIED', now(), password_hash
      FROM employees WHERE is_bootstrap_admin RETURNING employee_id
    ) INSERT INTO employee_feature_grants (employee_id, feature, allowed)
      SELECT employee_id, 'module.reporting', false FROM restricted`, adminName)
    const forbidden = await browser.newContext({ ignoreHTTPSErrors: true })
    const restrictedLogin = await forbidden.request.post(admin + '/api/auth/sign-in', {
      headers: { Origin: admin },
      data: { email: restricted, password: loginPassword },
    })
    assert.equal(restrictedLogin.status(), 200)
    const restrictedReport = await forbidden.request.get(admin + path)
    assert.equal(restrictedReport.status(), 403)
    // GRAPHIC_DESIGNER can edit existing courses but was denied reporting.
    // Revoke just course.edit after a successful write to verify that a cached
    // receipt cannot disclose data after access is lost.
    const anonymous = await browser.newContext({ ignoreHTTPSErrors: true })
    const course = await require('./course.cjs')({
      context: forbidden, anonymous, admin, sql: statement => sql(statement, adminName), stage: mark,
      revoke: () => sql(`INSERT INTO employee_feature_grants (employee_id, feature, allowed)
        SELECT employee_id, 'course.edit', false FROM employees WHERE login_email=${quote(restricted)}`, adminName),
    })
    await anonymous.close()
    await forbidden.close()
    if (cfg.mode === 'admin') {
      console.log(JSON.stringify({ course }))
      return
    }
    assert.equal(cfg.mode, 'paired')
    const page = await context.newPage()
    const summary = await require(cfg.contract)({
      portal, token, today: cfg.today, sql, stage: mark,
      observe: {
        ui: (count, requestedWindow) => checkUi(page, count, requestedWindow),
        async report(tab, period, expected, upstream) {
          const params = new URLSearchParams({ period: String(period) })
          if (tab !== 'orders') params.set('coverage', 'observed')
          if (upstream?.window === 'through-today') params.set('window', 'through-today')
          if (tab === 'orders') params.set('evidence', 'verified')
          const response = await context.request.get(admin + `/api/reporting/${tab}?${params}`)
          assert.equal(response.status(), expected)
          if (expected === 200) {
            assert.equal(response.headers()['cache-control'], 'private, no-store')
            const actual = (await response.json()).data
            if (upstream.window === 'through-today' && upstream.asOf !== undefined) {
              // Two separate requests have different query timestamps.
              assert.ok(Number.isFinite(Date.parse(actual.asOf)))
              assert.ok(Date.parse(actual.asOf) >= Date.parse(upstream.asOf))
              assert.deepEqual({ ...actual, asOf: upstream.asOf }, upstream)
            } else assert.deepEqual(actual, upstream)
            if (tab === 'orders' && period === 1 && upstream.window === 'through-today' &&
                upstream.recordedOrders === 0 && upstream.evidence.unverifiedOrders > 0) {
              await checkOrderUi(page, upstream)
            }
          }
        },
      },
    })
    console.log(JSON.stringify({ course, summary: { ...summary, authStatuses: [401, restrictedReport.status()] } }))
  } finally {
    await browser.close()
  }
})().catch(error => {
  const line = error.stack?.match(/(?:probe|course|contract)\.cjs:\d+/)?.[0]
  console.log(JSON.stringify({ failedStage: stage, line }))
  process.exitCode = 1
})
