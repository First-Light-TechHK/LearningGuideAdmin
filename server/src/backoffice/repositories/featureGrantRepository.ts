import type { PoolClient } from 'pg';

import type { EmployeeRole } from '../contracts/employee';
import { pool, query } from '../lib/db';
import {
  isFeatureKey,
  type FeatureGrantMap,
  type FeatureKey,
} from '../modules/rbac/features';

/** 缺少显式开关的键继承角色基线。 */
export type EmployeeFeatureGrantRow = {
  feature: string;
  allowed: boolean;
  updatedAt: Date;
  updatedBy: string | null;
};

type GrantRow = {
  feature: string;
  allowed: boolean;
  updated_at: Date;
  updated_by: string | null;
};

function toGrant(row: GrantRow): EmployeeFeatureGrantRow {
  return {
    feature: row.feature,
    allowed: row.allowed,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by,
  };
}

export async function listByEmployee(
  employeeId: string,
  client?: PoolClient,
): Promise<EmployeeFeatureGrantRow[]> {
  const { rows } = await (client ?? pool()).query<GrantRow>(
    `SELECT feature, allowed, updated_at, updated_by
       FROM employee_feature_grants
      WHERE employee_id = $1
      ORDER BY feature`,
    [employeeId],
  );
  return rows.map(toGrant);
}

/** 一个 SQL 快照内读取角色与开关，也能区分零开关与员工不存在。 */
export async function readEmployeeGrants(employeeId: string): Promise<{
  employeeId: string;
  role: EmployeeRole;
  grants: EmployeeFeatureGrantRow[];
} | null> {
  const rows = await query<
    { employee_id: string; role: EmployeeRole } &
      (GrantRow | { feature: null })
  >(
    `SELECT e.employee_id, e.role, g.feature, g.allowed, g.updated_at, g.updated_by
       FROM employees e
       LEFT JOIN employee_feature_grants g ON g.employee_id = e.employee_id
      WHERE e.employee_id = $1`,
    [employeeId],
  );
  const employee = rows[0];
  if (!employee) return null;
  return {
    employeeId: employee.employee_id,
    role: employee.role,
    grants: rows.flatMap((row) => (row.feature === null ? [] : [toGrant(row)])),
  };
}

/** 未知历史键按继承处理。 */
export function toGrantMap(
  rows: readonly EmployeeFeatureGrantRow[],
): FeatureGrantMap {
  const map = new Map<FeatureKey, boolean>();
  for (const row of rows) {
    if (isFeatureKey(row.feature)) map.set(row.feature, row.allowed);
  }
  return map;
}

export async function mapForEmployee(
  employeeId: string,
): Promise<FeatureGrantMap> {
  return toGrantMap(await listByEmployee(employeeId));
}

/** 仅在管理员事务中调用。PUT 保留提交的键，历史未知键随其他省略键清除。 */
export async function replaceForEmployeeWithin(
  client: PoolClient,
  employeeId: string,
  grants: ReadonlyArray<{ feature: FeatureKey; allowed: boolean }>,
  updatedBy: string,
  before: readonly EmployeeFeatureGrantRow[],
): Promise<EmployeeFeatureGrantRow[]> {
  const features = grants.map((grant) => grant.feature);
  const { rows } = await client.query<GrantRow>(
    `WITH submitted AS (
       SELECT feature, allowed
         FROM unnest($2::text[], $3::boolean[]) AS input(feature, allowed)
     ), removed AS (
       DELETE FROM employee_feature_grants
        WHERE employee_id = $1 AND NOT (feature = ANY($2::text[]))
     )
     INSERT INTO employee_feature_grants (employee_id, feature, allowed, updated_by)
     SELECT $1, feature, allowed, $4 FROM submitted
     ON CONFLICT (employee_id, feature) DO UPDATE
       SET allowed = EXCLUDED.allowed,
           updated_at = now(),
           updated_by = EXCLUDED.updated_by
     WHERE employee_feature_grants.allowed IS DISTINCT FROM EXCLUDED.allowed
     RETURNING feature, allowed, updated_at, updated_by`,
    [employeeId, features, grants.map((grant) => grant.allowed), updatedBy],
  );
  const submitted = new Set<string>(features);
  const persisted = new Map(
    before.filter((row) => submitted.has(row.feature)).map((row) => [row.feature, row]),
  );
  for (const row of rows) persisted.set(row.feature, toGrant(row));
  return [...persisted.values()];
}

/** 其它 Active + Verified 且仍有账号管理权限的 Admin 是否存在。 */
export async function hasOtherAccountsCapableAdmin(
  client: PoolClient,
  employeeId: string,
): Promise<boolean> {
  const { rows } = await client.query<{ present: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM employees e
        WHERE e.employee_id <> $1
          AND e.role = 'ADMIN'
          AND e.account_status = 'ACTIVE'
          AND e.email_verification = 'VERIFIED'
          AND NOT EXISTS (
            SELECT 1 FROM employee_feature_grants g
             WHERE g.employee_id = e.employee_id
               AND g.feature = 'module.accounts'
               AND g.allowed = false
          )
     ) AS present`,
    [employeeId],
  );
  return rows[0].present;
}
