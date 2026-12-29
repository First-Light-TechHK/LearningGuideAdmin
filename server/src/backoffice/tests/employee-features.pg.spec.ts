import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Pool, type PoolClient } from 'pg';

import { parseEnabledCapabilities } from '../../common/capabilities';
import { ADMIN_GUARD_LOCK_KEY } from '../lib/adminGuard';
import * as db from '../lib/db';
import { generateSecret, usePersistedSessionSecret } from '../lib/env';
import {
  getEmployeeFeatures,
  saveEmployeeFeatures,
} from '../modules/rbac/employeeFeatures';
import { resolveSession } from '../modules/user-authentication/services/session';
import { hashPassword } from '../modules/user-authentication/services/password';
import { signIn } from '../modules/user-authentication/services/signIn';
import { listEmployees, updateEmployee } from '../modules/employee-account/services/employeeAccount';
import {
  effectiveModuleLevel,
  type FeatureGrantMap,
  type FeatureKey,
} from '../modules/rbac/features';
import * as featureGrantRepository from '../repositories/featureGrantRepository';

/**
 * 账号级功能开关的数据层（owner 2026-11-20）：真实 PostgreSQL，独立 schema，
 * 只跑员工身份与功能开关两个迁移。覆盖读/写/清空、输入校验、审计 before/after、
 * 以及「最后一个可用 Admin 的账号管理不能被关掉」的保护。
 * 需要 HELPDESK_TEST_DATABASE_URL（本地临时库）；CI 里必须有。
 */
const url = process.env.HELPDESK_TEST_DATABASE_URL;
if (!url && process.env.CI === 'true')
  throw new Error('HELPDESK_TEST_DATABASE_URL is required when CI=true');
const describeDb = url ? describe : describe.skip;

const MIGRATIONS = join(__dirname, '../../../prisma/migrations');
const ALL = parseEnabledCapabilities(undefined);

const ADMIN_A = '0192cccc-0000-7000-8000-000000000001';
const ADMIN_B = '0192cccc-0000-7000-8000-000000000002';
const FINANCE_C = '0192cccc-0000-7000-8000-000000000003';

async function waitForBlockedWriter(client: PoolClient): Promise<void> {
  const deadline = Date.now() + 4000;
  for (;;) {
    const blockers = await client.query(
      'SELECT 1 FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))',
    );
    if (blockers.rows.length) return;
    if (Date.now() > deadline) throw new Error('未观测到预期的事务交错');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describeDb('employee feature grants (PostgreSQL)', () => {
  const schema = `effeatures_${process.pid}_${Date.now()}`;
  const saved = { url: process.env.DATABASE_URL };
  let admin: Pool;

  async function insertEmployee(
    employeeId: string,
    email: string,
    role: string,
    status = 'ACTIVE',
    verification = 'VERIFIED',
  ): Promise<void> {
    await db.query(
      `INSERT INTO employees
         (employee_id, login_email, role, account_status, email_verification,
          email_verified_at, password_hash)
       VALUES ($1, $2, $3, $4, $5, now(), 'scrypt$x')`,
      [employeeId, email, role, status, verification],
    );
  }

  async function setGrants(
    employeeId: string,
    grants: Array<{ feature: FeatureKey; allowed: boolean }>,
    actorEmployeeId: string,
  ) {
    const result = await saveEmployeeFeatures({
      employeeId, grants, actorEmployeeId, ipAddress: null, enabledCapabilities: ALL,
    });
    if (!result.ok) throw new Error(result.code);
    return result.view;
  }

  async function grantRows(): Promise<
    Array<{ feature: string; allowed: boolean }>
  > {
    return db.query<{ feature: string; allowed: boolean }>(
      `SELECT feature, allowed FROM employee_feature_grants
        WHERE employee_id = $1 ORDER BY feature`,
      [ADMIN_A],
    );
  }

  async function latestAudit(): Promise<{
    event_name: string;
    actor_employee_id: string;
    target_employee_id: string;
    old_value: string;
    new_value: string;
    result: string;
  } | null> {
    const rows = await db.query<{
      event_name: string;
      actor_employee_id: string;
      target_employee_id: string;
      old_value: string;
      new_value: string;
      result: string;
    }>(
      `SELECT event_name, actor_employee_id, target_employee_id, old_value, new_value, result
         FROM audit_events
        WHERE event_name = 'EMPLOYEE_FEATURES_CHANGED' AND target_employee_id = $1
        ORDER BY event_id DESC LIMIT 1`,
      [ADMIN_A],
    );
    return rows[0] ?? null;
  }

  beforeAll(async () => {
    admin = new Pool({ connectionString: url });
    await admin.query(`CREATE SCHEMA ${schema}`);
    const scoped = new URL(url as string);
    scoped.searchParams.set('options', `-c search_path=${schema}`);
    await db.closePool();
    process.env.DATABASE_URL = scoped.toString();
    await db.query(
      readdirSync(MIGRATIONS)
        .filter(
          (dir) =>
            dir.endsWith('backoffice_employees') ||
            dir.endsWith('employee_feature_grants'),
        )
        .sort()
        .map((dir) =>
          readFileSync(join(MIGRATIONS, dir, 'migration.sql'), 'utf8'),
        )
        .join('\n'),
    );
  }, 60_000);

  afterAll(async () => {
    await db.closePool();
    process.env.DATABASE_URL = saved.url;
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
  });

  beforeEach(async () => {
    await db.query(
      `TRUNCATE employee_feature_grants, audit_events, employees CASCADE`,
    );
    await insertEmployee(ADMIN_A, 'admin.a@example.com', 'ADMIN');
    await insertEmployee(ADMIN_B, 'admin.b@example.com', 'ADMIN');
    await insertEmployee(FINANCE_C, 'finance.c@example.com', 'FINANCE');
  });

  it('keeps filtered employee reads proportional to the page and preserves the empty-page count', async () => {
    const emails = Array.from({ length: 201 }, (_, i) =>
      `page_${String(i).padStart(3, '0')}@example.invalid`,
    );
    // Same creation time deliberately exercises the secondary sort. The
    // similarly named control must not match the literal underscore filter.
    await db.query(
      `INSERT INTO employees (login_email, role, account_status, email_verification, password_hash, created_at)
       SELECT email, 'FINANCE', 'ACTIVE', 'VERIFIED', 'scrypt$x', now()
       FROM unnest($1::text[]) AS x(email)`,
      [['pagex0@example.invalid', ...emails.slice().reverse()]],
    );

    async function read(page: number, pageSize: number) {
      const query = jest.spyOn(db, 'query');
      try {
        const result = await listEmployees({
          email: 'PAGE_', role: 'FINANCE', status: 'Active', page, pageSize,
        });
        const offset = (page - 1) * pageSize;
        const expected = emails.slice(offset, offset + pageSize);
        expect(result.total).toBe(emails.length);
        expect(result.items.map((item) => item.loginEmail)).toEqual(expected);

        // Count data actually transferred to the repository. Allow a separate
        // count query or an empty-page sentinel, including both together, without binding the SQL.
        const replies = await Promise.all(
          query.mock.results.map(({ value }) => value as Promise<unknown[]>),
        );
        const rows = replies.flat();
        expect(replies.length).toBeGreaterThan(0);
        expect(rows.length).toBeLessThanOrEqual(Math.max(1, expected.length) + 1);
        for (const row of rows) expect(row).not.toHaveProperty('password_hash');
        return replies.length;
      } finally {
        query.mockRestore();
      }
    }

    const small = await read(1, 10);
    const large = await read(2, 100);
    expect(large).toBeLessThanOrEqual(small + 1);
    await read(3, 100);
    await read(4, 100);
  });

  describe('停用与会话边界', () => {
    beforeAll(() => usePersistedSessionSecret(generateSecret()));

    const edit = (accountStatus: string) =>
      updateEmployee({
        employeeId: FINANCE_C,
        accountStatus,
        actorEmployeeId: ADMIN_B,
        locale: 'en-GB',
        appUrl: 'https://example.invalid',
        ipAddress: null,
      });
    const credentials = {
      rawEmail: 'finance.c@example.com',
      password: 'Synthetic-employee-42',
      ipAddress: null,
      userAgent: null,
    };

    beforeEach(async () => {
      await db.query(
        'UPDATE employees SET password_hash=$1 WHERE employee_id=$2',
        [await hashPassword(credentials.password), FINANCE_C],
      );
    });

    async function login() {
      const outcome = await signIn(credentials);
      if (!outcome.ok) throw new Error(outcome.code);
      return outcome.token;
    }

    it('吊销失败不提交状态或审计，重试停用再启用只允许新登录', async () => {
      const first = await login();
      const second = await login();
      await db.query(`CREATE FUNCTION deny_session_update() RETURNS trigger AS $$
         BEGIN RAISE EXCEPTION 'synthetic revoke failure'; END;
         $$ LANGUAGE plpgsql;
         CREATE TRIGGER deny_session_update BEFORE UPDATE OF revoked_at ON employee_sessions
         FOR EACH ROW EXECUTE FUNCTION deny_session_update();`);
      try {
        await expect(edit('INACTIVE')).rejects.toThrow(
          'synthetic revoke failure',
        );
      } finally {
        await db.query('DROP TRIGGER deny_session_update ON employee_sessions');
      }
      expect(
        await db.query(
          'SELECT account_status FROM employees WHERE employee_id=$1',
          [FINANCE_C],
        ),
      ).toEqual([{ account_status: 'ACTIVE' }]);
      expect(
        await db.query(
          "SELECT 1 FROM audit_events WHERE event_name='employee_status_changed'",
        ),
      ).toHaveLength(0);
      expect((await resolveSession(first))?.employeeId).toBe(FINANCE_C);
      expect((await resolveSession(second))?.employeeId).toBe(FINANCE_C);
      expect((await edit('INACTIVE')).ok).toBe(true);
      expect((await edit('ACTIVE')).ok).toBe(true);
      expect(await resolveSession(first)).toBeNull();
      expect(await resolveSession(second)).toBeNull();
      expect((await resolveSession(await login()))?.employeeId).toBe(FINANCE_C);
    });

    it.each(['ACTIVE', 'INACTIVE'])(
      '遗留未吊销会话不会因 %s 操作复活',
      async (status) => {
        const token = await login();
        expect((await edit('ACTIVE')).ok).toBe(true);
        expect((await resolveSession(token))?.employeeId).toBe(FINANCE_C);
        await db.query(
          "UPDATE employees SET account_status='INACTIVE' WHERE employee_id=$1",
          [FINANCE_C],
        );
        expect((await edit(status)).ok).toBe(true);
        expect(
          await db.query(
            'SELECT 1 FROM employee_sessions WHERE revoked_at IS NULL',
          ),
        ).toHaveLength(0);
        if (status === 'INACTIVE') expect((await edit('ACTIVE')).ok).toBe(true);
        expect(await resolveSession(token)).toBeNull();
      },
    );

    it('停用写入已持有员工行时，先前读到可登录的请求不能在停用后签发会话', async () => {
      const writer = await db.pool().connect();
      let attempt: ReturnType<typeof signIn> | undefined;
      try {
        await writer.query('BEGIN');
        await writer.query(
          "UPDATE employees SET account_status='INACTIVE' WHERE employee_id=$1",
          [FINANCE_C],
        );
        attempt = signIn(credentials);
        // 等待真实锁交错，避免用 sleep 猜密码计算用时。
        await waitForBlockedWriter(writer);
        await writer.query('COMMIT');
        expect((await attempt).ok).toBe(false);
        expect(await db.query('SELECT 1 FROM employee_sessions')).toHaveLength(
          0,
        );
        expect(
          await db.query(
            'SELECT last_login_at FROM employees WHERE employee_id=$1',
            [FINANCE_C],
          ),
        ).toEqual([{ last_login_at: null }]);
      } finally {
        await writer.query('ROLLBACK');
        writer.release();
        await attempt;
      }
    }, 10000);
  });

  describe('repository', () => {
    it('reads, replaces and clears the explicit switches', async () => {
      await setGrants(
        ADMIN_A,
        [
          { feature: 'module.knowledge', allowed: true },
          { feature: 'course.publish', allowed: false },
        ],
        ADMIN_B,
      );
      let map: FeatureGrantMap =
        await featureGrantRepository.mapForEmployee(ADMIN_A);
      expect(map.get('module.knowledge')).toBe(true);
      expect(map.get('course.publish')).toBe(false);
      expect(map.size).toBe(2);

      const rows = await db.query<{ updated_by: string | null }>(
        `SELECT updated_by FROM employee_feature_grants WHERE employee_id = $1`,
        [ADMIN_A],
      );
      expect(rows.every((row) => row.updated_by === ADMIN_B)).toBe(true);

      // PUT 是全量语义：第二次只提交发布开关，此前的 knowledge 行被清掉
      await setGrants(
        ADMIN_A,
        [{ feature: 'course.publish', allowed: true }],
        ADMIN_A,
      );
      map = await featureGrantRepository.mapForEmployee(ADMIN_A);
      expect(map.size).toBe(1);
      expect(map.has('module.knowledge')).toBe(false);
      expect(map.get('course.publish')).toBe(true);

      // 幂等：同样内容再写一次结果不变
      await setGrants(
        ADMIN_A,
        [{ feature: 'course.publish', allowed: true }],
        ADMIN_A,
      );
      expect((await grantRows()).length).toBe(1);

      await setGrants(ADMIN_A, [], ADMIN_A);
      expect(await grantRows()).toEqual([]);
    });

    it('checks for another usable Admin who has account management', async () => {
      const hasOther = () => db.withTransaction((client) =>
        featureGrantRepository.hasOtherAccountsCapableAdmin(client, ADMIN_A),
      );
      expect(await hasOther()).toBe(true);
      await setGrants(ADMIN_B, [{ feature: 'module.accounts', allowed: false }], ADMIN_A);
      expect(await hasOther()).toBe(false);
      await setGrants(FINANCE_C, [{ feature: 'module.accounts', allowed: true }], ADMIN_A);
      expect(await hasOther()).toBe(false);
      await setGrants(ADMIN_B, [], ADMIN_A);
      expect(await hasOther()).toBe(true);
    });
  });

  describe('service', () => {
    it('returns the full catalogue plus explicit grants and effective result', async () => {
      await setGrants(
        FINANCE_C,
        [
          { feature: 'module.knowledge', allowed: true },
          { feature: 'course.publish', allowed: true },
        ],
        ADMIN_A,
      );
      const view = await getEmployeeFeatures(FINANCE_C, ALL);
      expect(view).not.toBeNull();
      // 10 module + 5 课程动作（新建/删除不在账号级目录里）
      expect(view?.catalog.length).toBe(15);
      expect(view?.catalog.map((entry) => entry.key)).not.toContain(
        'course.create',
      );
      expect(view?.catalog.map((entry) => entry.key)).not.toContain(
        'course.delete',
      );
      expect(view?.grants.map((row) => row.feature)).toEqual([
        'module.knowledge',
        'course.publish',
      ]);
      const byKey = new Map(
        (view?.effective ?? []).map((entry) => [entry.key, entry]),
      );
      expect(byKey.get('module.knowledge')?.allowed).toBe(true);
      expect(byKey.get('module.knowledge')?.level).toBe('VIEW');
      expect(byKey.get('course.publish')?.allowed).toBe(true);
      expect(byKey.get('course.import')?.allowed).toBe(false);
      expect(byKey.get('module.accounts')?.level).toBe('NONE');
    });

    it('returns null for an unknown employee', async () => {
      expect(
        await getEmployeeFeatures('0192cccc-0000-7000-8000-00000000ffff', ALL),
      ).toBeNull();
    });

    it('rejects unknown keys, duplicates and non-boolean switches', async () => {
      for (const grants of [
        [{ feature: 'module.unknown', allowed: true }],
        // 新建/删除已从账号级功能目录移除：PUT 不能再写入它们
        [{ feature: 'course.create', allowed: true }],
        [{ feature: 'course.delete', allowed: true }],
        [{ feature: 'course.publish', allowed: 'yes' }],
        [
          { feature: 'course.publish', allowed: true },
          { feature: 'course.publish', allowed: false },
        ],
        'nope',
        {},
        [null],
      ]) {
        const outcome = await saveEmployeeFeatures({
          employeeId: ADMIN_A,
          grants,
          actorEmployeeId: ADMIN_B,
          ipAddress: '127.0.0.1',
          enabledCapabilities: ALL,
        });
        expect(outcome.ok).toBe(false);
        expect(outcome.ok === false && outcome.code).toBe('INVALID_INPUT');
      }
      expect(await grantRows()).toEqual([]);
    });

    it('ignores stale rows for keys removed from the catalogue (idempotent on read)', async () => {
      // 升级前的存量行：功能目录里已经没有 course.create / course.delete。
      await db.query(
        `INSERT INTO employee_feature_grants
           (employee_id, feature, allowed, updated_by)
         VALUES ($1, 'course.create', true, $2),
                ($1, 'course.delete', true, $2),
                ($1, 'course.publish', true, $2)`,
        [FINANCE_C, ADMIN_A],
      );

      // 读取：未知 key 按"继承角色"处理，不出现在 grants / effective / catalog。
      const map = await featureGrantRepository.mapForEmployee(FINANCE_C);
      expect(map.has('course.create' as unknown as FeatureKey)).toBe(false);
      expect(map.has('course.delete' as unknown as FeatureKey)).toBe(false);
      expect(map.get('course.publish')).toBe(true);

      const view = await getEmployeeFeatures(FINANCE_C, ALL);
      expect(view?.grants.map((row) => row.feature)).toEqual([
        'course.publish',
      ]);
      const effectiveKeys = (view?.effective ?? []).map((entry) => entry.key);
      expect(effectiveKeys).not.toContain('course.create');
      expect(effectiveKeys).not.toContain('course.delete');

      // 再保存一次（全量替换）会把存量行清掉，展示结果保持一致（幂等）。
      const saved = await saveEmployeeFeatures({
        employeeId: FINANCE_C,
        grants: [{ feature: 'course.publish', allowed: true }],
        actorEmployeeId: ADMIN_A,
        ipAddress: null,
        enabledCapabilities: ALL,
      });
      expect(saved.ok).toBe(true);
      const rows = await db.query<{ feature: string }>(
        `SELECT feature FROM employee_feature_grants
          WHERE employee_id = $1 ORDER BY feature`,
        [FINANCE_C],
      );
      expect(rows.map((row) => row.feature)).toEqual(['course.publish']);
      const after = await getEmployeeFeatures(FINANCE_C, ALL);
      const shape = (grants: typeof view) =>
        grants?.grants.map(({ feature, allowed }) => ({ feature, allowed }));
      expect(shape(after)).toEqual(shape(view));
      expect(after?.effective).toEqual(view?.effective);
    });

    it('rejects a nonexistent employee', async () => {
      const outcome = await saveEmployeeFeatures({
        employeeId: '0192cccc-0000-7000-8000-00000000ffff',
        grants: [],
        actorEmployeeId: ADMIN_A,
        ipAddress: null,
        enabledCapabilities: ALL,
      });
      expect(outcome.ok).toBe(false);
      expect(outcome.ok === false && outcome.code).toBe('INVALID_INPUT');
    });

    it('writes the audit row with before and after values', async () => {
      const outcome = await saveEmployeeFeatures({
        employeeId: ADMIN_A,
        grants: [
          { feature: 'module.knowledge', allowed: false },
          { feature: 'course.publish', allowed: true },
        ],
        actorEmployeeId: ADMIN_B,
        ipAddress: '10.0.0.9',
        enabledCapabilities: ALL,
      });
      expect(outcome.ok).toBe(true);
      const map = await featureGrantRepository.mapForEmployee(ADMIN_A);
      expect(map.get('module.knowledge')).toBe(false);
      expect(map.get('course.publish')).toBe(true);

      const audit = await latestAudit();
      expect(audit).not.toBeNull();
      expect(audit?.actor_employee_id).toBe(ADMIN_B);
      expect(audit?.target_employee_id).toBe(ADMIN_A);
      expect(audit?.result).toBe('SUCCESS');
      expect(JSON.parse(audit!.old_value)).toEqual([]);
      expect(JSON.parse(audit!.new_value)).toEqual([
        { feature: 'module.knowledge', allowed: false },
        { feature: 'course.publish', allowed: true },
      ]);

      // 第二次修改的 before 是上一次的状态
      await saveEmployeeFeatures({
        employeeId: ADMIN_A,
        grants: [{ feature: 'module.knowledge', allowed: true }],
        actorEmployeeId: ADMIN_B,
        ipAddress: null,
        enabledCapabilities: ALL,
      });
      const second = await latestAudit();
      expect(JSON.parse(second!.old_value)).toEqual([
        { feature: 'module.knowledge', allowed: false },
        { feature: 'course.publish', allowed: true },
      ]);
      expect(JSON.parse(second!.new_value)).toEqual([
        { feature: 'module.knowledge', allowed: true },
      ]);
    });

    it('refuses to turn off the last usable Admin account management', async () => {
      await db.query(`DELETE FROM employees WHERE employee_id = $1`, [ADMIN_B]);
      const outcome = await saveEmployeeFeatures({
        employeeId: ADMIN_A,
        grants: [{ feature: 'module.accounts', allowed: false }],
        actorEmployeeId: ADMIN_A,
        ipAddress: null,
        enabledCapabilities: ALL,
      });
      expect(outcome.ok).toBe(false);
      expect(outcome.ok === false && outcome.code).toBe(
        'PROTECTED_ADMIN_ACCOUNT',
      );
      expect(await grantRows()).toEqual([]);
    });

    it('allows turning off one Admin while another usable Admin remains', async () => {
      const outcome = await saveEmployeeFeatures({
        employeeId: ADMIN_A,
        grants: [{ feature: 'module.accounts', allowed: false }],
        actorEmployeeId: ADMIN_A,
        ipAddress: null,
        enabledCapabilities: ALL,
      });
      expect(outcome.ok).toBe(true);
      const map = await featureGrantRepository.mapForEmployee(ADMIN_A);
      expect(map.get('module.accounts')).toBe(false);
    });

    it('does not count Admins who already have accounts switched off', async () => {
      await setGrants(
        ADMIN_B,
        [{ feature: 'module.accounts', allowed: false }],
        ADMIN_A,
      );
      const outcome = await saveEmployeeFeatures({
        employeeId: ADMIN_A,
        grants: [{ feature: 'module.accounts', allowed: false }],
        actorEmployeeId: ADMIN_A,
        ipAddress: null,
        enabledCapabilities: ALL,
      });
      expect(outcome.ok).toBe(false);
      expect(outcome.ok === false && outcome.code).toBe(
        'PROTECTED_ADMIN_ACCOUNT',
      );
    });

    it('never lets an account switch exceed the environment capability', async () => {
      const restricted = parseEnabledCapabilities('course,accounts');
      const outcome = await saveEmployeeFeatures({
        employeeId: FINANCE_C,
        grants: [
          { feature: 'module.knowledge', allowed: true },
          { feature: 'course.publish', allowed: true },
        ],
        actorEmployeeId: ADMIN_A,
        ipAddress: null,
        enabledCapabilities: restricted,
      });
      expect(outcome.ok).toBe(true);
      if (outcome.ok) {
        const byKey = new Map(
          outcome.view.effective.map((entry) => [entry.key, entry]),
        );
        expect(byKey.get('module.knowledge')?.allowed).toBe(false);
        // 环境没开 knowledge：即便账号开关允许，也不生效
        expect(byKey.get('module.knowledge')?.level).toBe('NONE');
        // course 能力开着，动作开关照常生效
        expect(byKey.get('course.publish')?.allowed).toBe(true);
      }

      const noAccounts = parseEnabledCapabilities('course');
      expect(
        effectiveModuleLevel(
          'ADMIN',
          'module.accounts',
          new Map([['module.accounts', true]]),
          noAccounts,
        ),
      ).toBe('NONE');
    });
  });

  describe('last usable Admin — role/status and concurrency', () => {
    it('refuses to demote or deactivate the last usable Admin (self-lockout)', async () => {
      await db.query(`DELETE FROM employees WHERE employee_id = $1`, [ADMIN_B]);
      const demote = await updateEmployee({
        employeeId: ADMIN_A,
        role: 'FINANCE',
        actorEmployeeId: ADMIN_A,
        locale: 'en-GB',
        appUrl: 'http://localhost',
        ipAddress: null,
      });
      expect(demote.ok).toBe(false);
      expect(demote.ok === false && demote.code).toBe(
        'PROTECTED_ADMIN_ACCOUNT',
      );
      const inactive = await updateEmployee({
        employeeId: ADMIN_A,
        accountStatus: 'INACTIVE',
        actorEmployeeId: ADMIN_A,
        locale: 'en-GB',
        appUrl: 'http://localhost',
        ipAddress: null,
      });
      expect(inactive.ok).toBe(false);
      expect(inactive.ok === false && inactive.code).toBe(
        'PROTECTED_ADMIN_ACCOUNT',
      );
      const rows = await db.query<{ role: string; account_status: string }>(
        `SELECT role, account_status FROM employees WHERE employee_id = $1`,
        [ADMIN_A],
      );
      expect(rows[0]).toEqual({ role: 'ADMIN', account_status: 'ACTIVE' });
    });

    it('allows demotion when another usable Admin remains', async () => {
      const outcome = await updateEmployee({
        employeeId: ADMIN_A,
        role: 'FINANCE',
        actorEmployeeId: ADMIN_A,
        locale: 'en-GB',
        appUrl: 'http://localhost',
        ipAddress: null,
      });
      expect(outcome.ok).toBe(true);
    });

    it('rechecks the promoted sole Admin after a role and status transaction', async () => {
      const writer = await db.pool().connect();
      let save: ReturnType<typeof saveEmployeeFeatures> | undefined;
      try {
        await writer.query('BEGIN');
        await writer.query('SELECT pg_advisory_xact_lock($1)', [
          ADMIN_GUARD_LOCK_KEY,
        ]);
        await writer.query("UPDATE employees SET role='ADMIN' WHERE employee_id=$1", [
          FINANCE_C,
        ]);
        await writer.query(
          "UPDATE employees SET account_status='INACTIVE' WHERE employee_id IN ($1, $2)",
          [ADMIN_A, ADMIN_B],
        );
        save = saveEmployeeFeatures({
          employeeId: FINANCE_C,
          grants: [{ feature: 'module.accounts', allowed: false }],
          actorEmployeeId: ADMIN_B,
          ipAddress: null,
          enabledCapabilities: ALL,
        });
        await waitForBlockedWriter(writer);
        await writer.query('COMMIT');
        expect(await save).toEqual({
          ok: false,
          code: 'PROTECTED_ADMIN_ACCOUNT',
        });
        expect((await getEmployeeFeatures(FINANCE_C, ALL))?.effective).toEqual(
          expect.arrayContaining([expect.objectContaining({ key: 'module.accounts', level: 'FULL' })]),
        );
        expect(await db.query('SELECT 1 FROM employee_feature_grants')).toHaveLength(0);
        expect(await db.query("SELECT 1 FROM audit_events WHERE event_name='EMPLOYEE_FEATURES_CHANGED'")).toHaveLength(0);
      } finally {
        await writer.query('ROLLBACK');
        writer.release();
        await save;
      }
    }, 10000);

    it('serializes concurrent account-management shutoffs (no 0-admin outcome)', async () => {
      const [a, b] = await Promise.all([
        saveEmployeeFeatures({
          employeeId: ADMIN_A,
          grants: [{ feature: 'module.accounts', allowed: false }],
          actorEmployeeId: ADMIN_A,
          ipAddress: null,
          enabledCapabilities: ALL,
        }),
        saveEmployeeFeatures({
          employeeId: ADMIN_B,
          grants: [{ feature: 'module.accounts', allowed: false }],
          actorEmployeeId: ADMIN_B,
          ipAddress: null,
          enabledCapabilities: ALL,
        }),
      ]);
      const successes = [a, b].filter((outcome) => outcome.ok).length;
      expect(successes).toBe(1);
      const capable = await db.query<{ count: number }>(
        `SELECT COUNT(*)::int AS count FROM employees e
          WHERE e.role = 'ADMIN' AND e.account_status = 'ACTIVE'
            AND e.email_verification = 'VERIFIED'
            AND NOT EXISTS (
              SELECT 1 FROM employee_feature_grants g
               WHERE g.employee_id = e.employee_id
                 AND g.feature = 'module.accounts' AND g.allowed = false
            )`,
      );
      expect(capable[0]?.count).toBe(1);
    });
  });
});
