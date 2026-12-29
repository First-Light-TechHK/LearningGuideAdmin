import { prismaOptions } from './connection-budget';
import type { AppRole } from '../app-roles';

const base = {
  PG_APP_CONNECTION_BUDGET: '62',
  PG_APP_LEGACY_CONNECTIONS: '12',
  PORTAL_DB_CONNECTION_BUDGET: '30',
  ADMIN_DB_CONNECTION_BUDGET: '20',
  ADMIN_DB_MAX_PROCESSES: '2',
  DATABASE_URL: 'postgresql://localhost/test?schema=custom&pool_timeout=4',
};

function allowed(roles: AppRole[], env = base) {
  const url = new URL(prismaOptions(env, roles)!.datasourceUrl!);
  expect(url.searchParams.get('schema')).toBe('custom');
  expect(url.searchParams.get('pool_timeout')).toBe('4');
  return Number(url.searchParams.get('connection_limit'));
}

it('reserves one shared native pool per admin or agent replica and keeps smaller explicit caps', () => {
  expect(prismaOptions({}, ['admin'])).toBeUndefined();
  expect(allowed(['admin', 'agent'])).toBe(5);
  expect(allowed(['agent'])).toBe(5);
  expect(allowed(['ks'])).toBe(10);
  expect(allowed(['admin'], { ...base, DATABASE_URL: base.DATABASE_URL + '&connection_limit=3' })).toBe(3);
  expect(allowed(['admin'], { ...base, DATABASE_URL: base.DATABASE_URL + '&connection_limit=80' })).toBe(5);
});

it('accounts for sandbox lock sessions even when the reset feature is disabled', () => {
  const sandbox = { ...base, APP_ENV: 'sandbox', SANDBOX_RESET_ENABLED: 'false' };
  expect(() => allowed(['admin'], sandbox)).toThrow(/ADMIN_DB_CONNECTION_BUDGET/);
  expect(allowed(['agent'], sandbox)).toBe(5);
  expect(allowed(['admin'], {
    ...sandbox, PG_APP_CONNECTION_BUDGET: '102', ADMIN_DB_CONNECTION_BUDGET: '60',
  })).toBe(5);
});

it('rejects overcommit during a downgrade, partial declarations and malformed limits', () => {
  expect(() => allowed(['admin'], { ...base, PG_APP_CONNECTION_BUDGET: '61' })).toThrow(/PG_APP_CONNECTION_BUDGET/);
  expect(() => allowed(['admin'], { ...base, ADMIN_DB_MAX_PROCESSES: '3' })).toThrow(/ADMIN_DB_CONNECTION_BUDGET/);
  for (const key of Object.keys(base)) {
    expect(() => prismaOptions({ ...base, [key]: '' }, ['admin'])).toThrow();
  }
  expect(() => prismaOptions({ ADMIN_DB_CONNECTION_BUDGET: '20' }, ['admin'])).toThrow();
  for (const limit of ['0', '-1', '1.5', '3&connection_limit=4']) {
    expect(() => allowed(['admin'], { ...base, DATABASE_URL: base.DATABASE_URL + '&connection_limit=' + limit })).toThrow();
  }
});
