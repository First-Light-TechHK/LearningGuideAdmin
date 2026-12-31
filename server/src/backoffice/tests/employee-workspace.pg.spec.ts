import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ConfigService } from '@nestjs/config';
import type { Response } from 'express';
import { Pool } from 'pg';

import * as db from '../lib/db';
import { generateSecret, usePersistedSessionSecret } from '../lib/env';
import { hashPassword } from '../modules/user-authentication/services/password';
import { BackofficeAuthController } from '../nest/auth.controller';
import { LOCALE_COOKIE_NAME } from '../nest/cookies';
import { BackofficeEmployeesController } from '../nest/employees.controller';
import type { BackofficeRequest } from '../nest/request-context';

const url = process.env.HELPDESK_TEST_DATABASE_URL;
if (!url && process.env.CI === 'true') {
  throw new Error('HELPDESK_TEST_DATABASE_URL is required when CI=true');
}

const describeDb = url ? describe : describe.skip;
const migrations = join(__dirname, '../../../prisma/migrations');
const config = new ConfigService({});
const accounts = new BackofficeEmployeesController(config);
const auth = new BackofficeAuthController(config);
const first = '0192dddd-0000-7000-8000-000000000001';
const second = '0192dddd-0000-7000-8000-000000000002';

describeDb('employee workspace reads (PostgreSQL)', () => {
  const schema = 'employee_workspace_' + process.pid;
  const previousUrl = process.env.DATABASE_URL;
  const password = 'Synthetic-workspace-42';
  let passwordHash: string;
  let admin: Pool;

  beforeAll(async () => {
    admin = new Pool({ connectionString: url });
    await admin.query('CREATE SCHEMA ' + schema);
    const scoped = new URL(url!);
    scoped.searchParams.set('options', '-c search_path=' + schema);
    process.env.DATABASE_URL = scoped.toString();
    usePersistedSessionSecret(generateSecret());
    passwordHash = await hashPassword(password);
    await db.query(
      readdirSync(migrations)
        .filter(name => /_(backoffice_employees|backoffice_rate_limits|employee_feature_grants)$/.test(name))
        .sort()
        .map(name => readFileSync(join(migrations, name, 'migration.sql'), 'utf8'))
        .join('\n'),
    );
  }, 60_000);

  afterAll(async () => {
    await db.closePool();
    await admin?.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await admin?.end();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  });

  beforeEach(async () => {
    await db.query('TRUNCATE employees CASCADE');
    await db.query(
      "INSERT INTO employees (employee_id, login_email, role, account_status, email_verification, created_at, password_hash, email_verified_at) VALUES " +
        "($1, 'alpha_%@example.invalid', 'FINANCE', 'ACTIVE', 'VERIFIED', '2026-10-01T00:00:00Z', $3, now()), " +
        "($2, 'beta@example.invalid', 'FINANCE', 'ACTIVE', 'VERIFIED', '2026-10-01T00:00:00Z', $3, now()), " +
        "(gen_random_uuid(), 'pending@example.invalid', 'FINANCE', 'ACTIVE', 'PENDING_VERIFICATION', now(), NULL, NULL), " +
        "(gen_random_uuid(), 'inactive@example.invalid', 'ADMIN', 'INACTIVE', 'VERIFIED', now(), $3, now())",
      [first, second, passwordHash],
    );
  });

  it('preserves compound filters, stable page ordering and the total beyond the final page', async () => {
    const page = await accounts.list(' EXAMPLE.INVALID ', 'FINANCE', 'Active', '2', '1');
    expect(page).toMatchObject({ items: [{ employeeId: second }], total: 2, page: 2, pageSize: 1 });
    expect(await accounts.list('example.invalid', 'FINANCE', 'Active', '3', '1')).toEqual({
      items: [], total: 2, page: 3, pageSize: 1,
    });
    expect(await accounts.list('missing@example.invalid', undefined, undefined, '1', '10')).toEqual({
      items: [], total: 0, page: 1, pageSize: 10,
    });
    expect((await accounts.list('_%', undefined, undefined, '1', '10')).items.map(item => item.employeeId)).toEqual([first]);
    expect((await accounts.list(undefined, 'FINANCE', 'Pending', '1', '10')).items.map(item => item.displayStatus)).toEqual(['Pending']);
    expect((await accounts.list(undefined, 'ADMIN', 'Inactive', '1', '10')).items.map(item => item.displayStatus)).toEqual(['Inactive']);
  });

  it('returns a single view even when a second connection commits a status change during the read', async () => {
    const realQuery = db.query;
    let reads = 0;
    const read = jest.spyOn(db, 'query').mockImplementation(async (statement, params) => {
      const rows = await realQuery(statement, params);
      if (++reads === 1) {
        await admin.query("UPDATE " + schema + ".employees SET account_status = 'INACTIVE' WHERE employee_id = $1", [first]);
      }
      return rows;
    });
    try {
      const result = await accounts.list(undefined, 'FINANCE', 'Active', '1', '10');
      expect(result.total).toBe(2);
      expect(result.items.map(item => item.employeeId)).toEqual([first, second]);
      expect(reads).toBe(1);
    } finally {
      read.mockRestore();
    }
    const next = await accounts.list(undefined, 'FINANCE', 'Active', '1', '10');
    expect(next.total).toBe(1);
    expect(next.items.map(item => item.employeeId)).toEqual([second]);
  });

  it('keeps language and sidebar writes tied to the employee when the browser changes accounts', async () => {
    async function signIn(email: string, cookie: string) {
      const request = { headers: { cookie: LOCALE_COOKIE_NAME + '=' + cookie } } as BackofficeRequest;
      const response = { cookie: jest.fn() } as unknown as Response;
      const result = await auth.signIn(request, response, { email, password, locale: 'en-GB' });
      expect(response.cookie).toHaveBeenCalledWith(LOCALE_COOKIE_NAME, result.locale, expect.any(Object));
      request.employee = result.employee;
      return { response, result, request };
    }

    const a = await signIn('alpha_%@example.invalid', 'en-GB');
    await auth.saveLocale(a.request, a.response, { locale: 'zh-CN' });
    await auth.saveSidebarState(a.request, { state: 'collapsed' });
    const b = await signIn('beta@example.invalid', 'en-GB');
    await auth.saveLocale(b.request, b.response, { locale: 'en-GB' });
    expect((await auth.session(b.request)).sidebarState).toBe('expanded');

    const again = await signIn('alpha_%@example.invalid', 'en-GB');
    expect(again.result.locale).toBe('zh-CN');
    expect((await auth.session(again.request, 'zh-CN')).sidebarState).toBe('collapsed');
    expect((await signIn('beta@example.invalid', 'zh-CN')).result.locale).toBe('en-GB');
    const stored = await admin.query(
      'SELECT employee_id, locale, sidebar_state FROM ' + schema + '.employee_ui_preferences ORDER BY employee_id',
    );
    expect(stored.rows).toEqual([
      { employee_id: first, locale: 'zh-CN', sidebar_state: 'collapsed' },
      { employee_id: second, locale: 'en-GB', sidebar_state: 'expanded' },
    ]);
  });
});
