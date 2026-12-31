import type { Prisma } from '@prisma/client';
import type { AppRole } from '../app-roles';

export const NATIVE_POOL_MAX = 5;
export const SANDBOX_POOL_MAX = 20;

function count(key: string, raw?: string, allowZero = false): number {
  if (allowZero && raw === '0') return 0;
  if (!raw || !/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
    throw new Error('Invalid ' + key);
  }
  return Number(raw);
}

// Net budget for a physical PG cluster after maintenance, migrations and
// other services. Reserve the full old pool allocations until they exit.
export function prismaOptions(
  env: Record<string, string | undefined>,
  roles: readonly AppRole[],
): Prisma.PrismaClientOptions | undefined {
  if (
    env.PG_APP_CONNECTION_BUDGET === undefined &&
    env.PG_APP_LEGACY_CONNECTIONS === undefined &&
    env.ADMIN_DB_CONNECTION_BUDGET === undefined &&
    env.ADMIN_DB_MAX_PROCESSES === undefined
  ) return undefined;

  const total = count('PG_APP_CONNECTION_BUDGET', env.PG_APP_CONNECTION_BUDGET);
  const legacy = count('PG_APP_LEGACY_CONNECTIONS', env.PG_APP_LEGACY_CONNECTIONS ?? '0', true);
  const portal = count('PORTAL_DB_CONNECTION_BUDGET', env.PORTAL_DB_CONNECTION_BUDGET, true);
  const admin = count('ADMIN_DB_CONNECTION_BUDGET', env.ADMIN_DB_CONNECTION_BUDGET);
  if (admin + portal + legacy > total) throw new Error('PG_APP_CONNECTION_BUDGET exceeded');
  const processes = count('ADMIN_DB_MAX_PROCESSES', env.ADMIN_DB_MAX_PROCESSES);

  // Admin and agent use the same native singleton, including the evaluation
  // worker. Even with reset disabled, sandbox writes still take a session lock.
  const native = roles.includes('admin') || roles.includes('agent') ? NATIVE_POOL_MAX : 0;
  const locks = roles.includes('admin') && env.APP_ENV?.toUpperCase() === 'SANDBOX' ? SANDBOX_POOL_MAX : 0;
  const available = Math.floor(admin / processes) - native - locks;
  if (available < 2) throw new Error('ADMIN_DB_CONNECTION_BUDGET leaves fewer than two Prisma connections');

  let url: URL;
  try {
    url = new URL(env.DATABASE_URL ?? '');
  } catch {
    throw new Error('Invalid DATABASE_URL');
  }
  if (url.protocol !== 'postgresql:' && url.protocol !== 'postgres:') {
    throw new Error('Bounded Prisma pools require a PostgreSQL DATABASE_URL');
  }
  const existing = url.searchParams.getAll('connection_limit');
  if (existing.length > 1) throw new Error('Duplicate Prisma connection_limit');
  const max = existing.length ? count('connection_limit', existing[0]) : 10;
  url.searchParams.set('connection_limit', String(Math.min(max, available)));
  return { datasourceUrl: url.href };
}
