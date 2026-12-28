import type { PoolClient } from 'pg';

import type {
  AccountStatus,
  DisplayStatus,
  EmailVerification,
  EmployeeRole,
} from '../contracts/employee';
import { query } from '../lib/db';
import { revokeAllForEmployee } from './sessionRepository';

export type EmployeeRecord = {
  employeeId: string;
  loginEmail: string;
  role: EmployeeRole;
  accountStatus: AccountStatus;
  emailVerification: EmailVerification;
  emailVerifiedAt: Date | null;
  passwordHash: string | null;
  lastLoginAt: Date | null;
  isBootstrapAdmin: boolean;
  createdAt: Date;
};

type EmployeeRow = {
  employee_id: string;
  login_email: string;
  role: EmployeeRole;
  account_status: AccountStatus;
  email_verification: EmailVerification;
  email_verified_at: Date | null;
  password_hash: string | null;
  last_login_at: Date | null;
  is_bootstrap_admin: boolean;
  created_at: Date;
};

export type EmployeeListRecord = Omit<EmployeeRecord, 'emailVerifiedAt' | 'passwordHash' | 'createdAt'>;
type EmployeeListRow = Omit<EmployeeRow, 'email_verified_at' | 'password_hash' | 'created_at'>;

const LIST_COLUMNS = `employee_id, login_email, role, account_status, email_verification,
                      last_login_at, is_bootstrap_admin`;
const COLUMNS = `${LIST_COLUMNS}, email_verified_at, password_hash, created_at`;

function toListRecord(row: EmployeeListRow): EmployeeListRecord {
  return {
    employeeId: row.employee_id,
    loginEmail: row.login_email,
    role: row.role,
    accountStatus: row.account_status,
    emailVerification: row.email_verification,
    lastLoginAt: row.last_login_at,
    isBootstrapAdmin: row.is_bootstrap_admin,
  };
}

function toRecord(row: EmployeeRow): EmployeeRecord {
  return {
    ...toListRecord(row),
    emailVerifiedAt: row.email_verified_at,
    passwordHash: row.password_hash,
    createdAt: row.created_at,
  };
}

export async function findByLoginEmail(
  email: string,
): Promise<EmployeeRecord | null> {
  const rows = await query<EmployeeRow>(
    `SELECT ${COLUMNS} FROM employees WHERE login_email = $1`,
    [email],
  );
  return rows[0] ? toRecord(rows[0]) : null;
}

export async function findById(
  employeeId: string,
): Promise<EmployeeRecord | null> {
  const rows = await query<EmployeeRow>(
    `SELECT ${COLUMNS} FROM employees WHERE employee_id = $1`,
    [employeeId],
  );
  return rows[0] ? toRecord(rows[0]) : null;
}

/** PRD PORT-LOG-004：仅认证成功才更新 last_login_at。 */
export async function touchLastLogin(
  client: PoolClient,
  employeeId: string,
): Promise<void> {
  await client.query(
    `UPDATE employees SET last_login_at = now(), updated_at = now() WHERE employee_id = $1`,
    [employeeId],
  );
}

export async function createEmployee(input: {
  loginEmail: string;
  role: EmployeeRole;
  accountStatus: AccountStatus;
  passwordHash?: string | null;
  emailVerification?: EmailVerification;
  emailVerifiedAt?: Date | null;
  isBootstrapAdmin?: boolean;
}): Promise<EmployeeRecord> {
  const rows = await query<EmployeeRow>(
    `INSERT INTO employees
       (login_email, role, account_status, email_verification, email_verified_at,
        password_hash, is_bootstrap_admin)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING ${COLUMNS}`,
    [
      input.loginEmail,
      input.role,
      input.accountStatus,
      input.emailVerification ?? 'PENDING_VERIFICATION',
      input.emailVerifiedAt ?? null,
      input.passwordHash ?? null,
      input.isBootstrapAdmin ?? false,
    ],
  );
  const row = rows[0];
  if (!row) throw new Error('Failed to create employee');
  return toRecord(row);
}

/** 先锁员工行再写会话，使登录签发与停用吊销按同一员工串行。 */
export async function findByIdWithin(
  client: PoolClient,
  employeeId: string,
): Promise<EmployeeRecord | null> {
  const result = await client.query<EmployeeRow>(
    `SELECT ${COLUMNS} FROM employees WHERE employee_id = $1 FOR UPDATE`,
    [employeeId],
  );
  return result.rows[0] ? toRecord(result.rows[0]) : null;
}

/** 在持有该员工行锁的事务内更新账号与会话。 */
export async function updateEmployeeWithin(
  client: PoolClient,
  previous: EmployeeRecord,
  patch: {
    loginEmail?: string;
    role?: EmployeeRole;
    accountStatus?: AccountStatus;
  },
): Promise<{ updated: EmployeeRecord; revoked: number }> {
  const sets: string[] = [];
  const params: unknown[] = [];

  if (patch.loginEmail !== undefined) {
    params.push(patch.loginEmail);
    sets.push(`login_email = $${params.length}`);
  }
  if (patch.role !== undefined) {
    params.push(patch.role);
    sets.push(`role = $${params.length}`);
  }
  if (patch.accountStatus !== undefined) {
    params.push(patch.accountStatus);
    sets.push(`account_status = $${params.length}`);
  }

  sets.push('updated_at = now()');
  params.push(previous.employeeId);

  const result = await client.query<EmployeeRow>(
    `UPDATE employees SET ${sets.join(', ')} WHERE employee_id = $${params.length}
     RETURNING ${COLUMNS}`,
    params,
  );
  const row = result.rows[0];
  if (!row) throw new Error('Employee not found');
  const updated = toRecord(row);
  // 重复停用和重新启用也清除历史上未及时吊销的会话。
  const revoked =
    updated.accountStatus === 'INACTIVE' || previous.accountStatus === 'INACTIVE'
      ? await revokeAllForEmployee(updated.employeeId, client)
      : 0;
  return { updated, revoked };
}

/** 设置密码同时完成邮箱验证（PRD PORT-ACT-002 / PORT-PWD-004）。 */
export async function setPasswordAndVerify(
  employeeId: string,
  passwordHash: string,
): Promise<void> {
  await query(
    `UPDATE employees
        SET password_hash = $2,
            email_verification = 'VERIFIED',
            email_verified_at = COALESCE(email_verified_at, now()),
            updated_at = now()
      WHERE employee_id = $1`,
    [employeeId, passwordHash],
  );
}

export type EmployeeFilter = {
  email?: string;
  role?: EmployeeRole;
  status?: DisplayStatus;
  limit: number;
  offset: number;
};

function filterClause(filter: EmployeeFilter): {
  where: string;
  params: unknown[];
} {
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (filter.email) {
    // 用户输入里的 % _ \ 按字面匹配（PostgreSQL LIKE 默认转义符是 \）
    const literal = filter.email.toLowerCase().replace(/[\\%_]/g, '\\$&');
    params.push(`%${literal}%`);
    conditions.push(`login_email LIKE $${params.length}`);
  }
  if (filter.role) {
    params.push(filter.role);
    conditions.push(`role = $${params.length}`);
  }
  // PRD BR-PORT-004 的派生状态在 SQL 层等价展开，避免全表拉取后再过滤
  if (filter.status === 'Inactive') {
    conditions.push(`account_status = 'INACTIVE'`);
  } else if (filter.status === 'Pending') {
    conditions.push(
      `account_status = 'ACTIVE' AND email_verification = 'PENDING_VERIFICATION'`,
    );
  } else if (filter.status === 'Active') {
    conditions.push(
      `account_status = 'ACTIVE' AND email_verification = 'VERIFIED'`,
    );
  }

  const where =
    conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  return { where, params };
}

export async function listEmployees(
  filter: EmployeeFilter,
): Promise<{ rows: EmployeeListRecord[]; total: number }> {
  const { where, params } = filterClause(filter);
  const limitParameter = params.length + 1;
  const offsetParameter = params.length + 2;

  // 总数和页内行共用同一条语句的快照。左连接保留空页的总数。
  const result = await query<
    { total: string } & (EmployeeListRow | { employee_id: null })
  >(
    `SELECT totals.total, page.*
       FROM (SELECT COUNT(*)::text AS total FROM employees ${where}) AS totals
       LEFT JOIN (
         SELECT ${LIST_COLUMNS}, created_at FROM employees ${where}
          ORDER BY created_at DESC, login_email ASC
          LIMIT $${limitParameter} OFFSET $${offsetParameter}
       ) AS page ON TRUE
      ORDER BY page.created_at DESC, page.login_email ASC`,
    [...params, filter.limit, filter.offset],
  );

  return {
    rows: result.flatMap(row => row.employee_id === null ? [] : [toListRecord(row)]),
    total: Number(result[0]?.total ?? '0'),
  };
}
