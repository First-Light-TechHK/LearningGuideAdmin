import type { CapabilityId } from '../../../common/capabilities';
import type { EmployeeRole } from '../../contracts/employee';
import type { ErrorCode } from '../../contracts/envelope';
import { withAdminGuard } from '../../lib/adminGuard';
import { tryRecordAuditEvent } from '../../repositories/auditRepository';
import * as employeeRepository from '../../repositories/employeeRepository';
import * as featureGrantRepository from '../../repositories/featureGrantRepository';
import {
  FEATURE_CATALOG,
  effectiveModuleLevel,
  isFeatureKey,
  resolveBaselineFeatures,
  resolveEffectiveFeatures,
  type EffectiveFeature,
  type FeatureCatalogEntry,
  type FeatureGrantMap,
  type FeatureKey,
} from './features';

/**
 * 账号级功能权限 API 的领域服务（owner 2026-11-20）：
 * - GET 返回 catalog + 显式 grants + 每项 effective；
 * - PUT 全量替换显式开关，校验 key，写 EMPLOYEE_FEATURES_CHANGED 审计（before/after）；
 * - 最后一个可用 Admin 的账号管理不能被关掉（含给自己关掉导致锁死）。
 */

export type FeatureGrantView = {
  feature: FeatureKey;
  allowed: boolean;
  updatedAt: string;
  updatedBy: string | null;
};

export type EmployeeFeaturesView = {
  employeeId: string;
  catalog: FeatureCatalogEntry[];
  grants: FeatureGrantView[];
  effective: EffectiveFeature[];
  /** 角色基线（不包含账号开关），用于解释 INHERIT 行。 */
  baseline: EffectiveFeature[];
};

export type SaveEmployeeFeaturesOutcome =
  | { ok: true; view: EmployeeFeaturesView }
  | {
      ok: false;
      code: Extract<ErrorCode, 'INVALID_INPUT' | 'PROTECTED_ADMIN_ACCOUNT'>;
    };

const CATALOG_ORDER = new Map<FeatureKey, number>(
  FEATURE_CATALOG.map((entry, index) => [entry.key, index]),
);

function sortGrants<T extends { feature: FeatureKey }>(grants: T[]): T[] {
  return grants.sort(
    (a, b) =>
      (CATALOG_ORDER.get(a.feature) ?? Number.MAX_SAFE_INTEGER) -
      (CATALOG_ORDER.get(b.feature) ?? Number.MAX_SAFE_INTEGER),
  );
}

function buildView(
  employee: { employeeId: string; role: EmployeeRole },
  rows: readonly featureGrantRepository.EmployeeFeatureGrantRow[],
  enabledCapabilities: ReadonlySet<CapabilityId>,
): EmployeeFeaturesView {
  const grants: FeatureGrantView[] = [];
  const map = new Map<FeatureKey, boolean>();
  for (const row of rows) {
    if (!isFeatureKey(row.feature)) continue;
    map.set(row.feature, row.allowed);
    grants.push({
      feature: row.feature,
      allowed: row.allowed,
      updatedAt: row.updatedAt.toISOString(),
      updatedBy: row.updatedBy,
    });
  }
  return {
    employeeId: employee.employeeId,
    catalog: FEATURE_CATALOG.map((entry) => ({ ...entry })),
    grants: sortGrants(grants),
    effective: resolveEffectiveFeatures({
      role: employee.role,
      grants: map,
      enabledCapabilities,
    }),
    baseline: resolveBaselineFeatures(employee.role),
  };
}

/** 校验 PUT 的 grants 数组：必须是已知 key、布尔值、无重复。 */
function parseGrantInput(
  raw: unknown,
): Array<{ feature: FeatureKey; allowed: boolean }> | null {
  if (!Array.isArray(raw)) return null;
  const seen = new Set<FeatureKey>();
  const parsed: Array<{ feature: FeatureKey; allowed: boolean }> = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null || Array.isArray(item))
      return null;
    const feature = (item as { feature?: unknown }).feature;
    const allowed = (item as { allowed?: unknown }).allowed;
    if (!isFeatureKey(feature) || typeof allowed !== 'boolean') return null;
    if (seen.has(feature)) return null;
    seen.add(feature);
    parsed.push({ feature, allowed });
  }
  return sortGrants(parsed);
}

function serializeGrantMap(map: FeatureGrantMap): string {
  return JSON.stringify(
    FEATURE_CATALOG.filter((entry) => map.has(entry.key)).map((entry) => ({
      feature: entry.key,
      allowed: map.get(entry.key),
    })),
  );
}

export async function getEmployeeFeatures(
  employeeId: string,
  enabledCapabilities: ReadonlySet<CapabilityId>,
): Promise<EmployeeFeaturesView | null> {
  const employee = await featureGrantRepository.readEmployeeGrants(employeeId);
  return employee ? buildView(employee, employee.grants, enabledCapabilities) : null;
}

export async function saveEmployeeFeatures(input: {
  employeeId: string;
  /** PUT body 里的 grants 原始值（未校验）。 */
  grants: unknown;
  actorEmployeeId: string;
  ipAddress: string | null;
  enabledCapabilities: ReadonlySet<CapabilityId>;
}): Promise<SaveEmployeeFeaturesOutcome> {
  const parsed = parseGrantInput(input.grants);
  if (!parsed) return { ok: false, code: 'INVALID_INPUT' };
  const after: FeatureGrantMap = new Map(
    parsed.map(({ feature, allowed }) => [feature, allowed]),
  );

  return withAdminGuard<SaveEmployeeFeaturesOutcome>(async (client) => {
    const employee = await employeeRepository.findByIdWithin(client, input.employeeId);
    if (!employee) return { ok: false, code: 'INVALID_INPUT' };

    const rows = await featureGrantRepository.listByEmployee(employee.employeeId, client);
    const before = featureGrantRepository.toGrantMap(rows);
    const accountsLevel = (grants: FeatureGrantMap) =>
      effectiveModuleLevel(employee.role, 'module.accounts', grants, input.enabledCapabilities);
    if (
      employee.role === 'ADMIN' &&
      employee.accountStatus === 'ACTIVE' &&
      employee.emailVerification === 'VERIFIED' &&
      accountsLevel(before) === 'FULL' &&
      accountsLevel(after) !== 'FULL' &&
      !(await featureGrantRepository.hasOtherAccountsCapableAdmin(client, employee.employeeId))
    ) {
      return { ok: false, code: 'PROTECTED_ADMIN_ACCOUNT' };
    }

    const persisted = await featureGrantRepository.replaceForEmployeeWithin(
      client, employee.employeeId, parsed, input.actorEmployeeId, rows,
    );
    await tryRecordAuditEvent({
      eventName: 'EMPLOYEE_FEATURES_CHANGED',
      actorEmployeeId: input.actorEmployeeId,
      targetEmployeeId: employee.employeeId,
      action: 'UPDATE_EMPLOYEE',
      oldValue: serializeGrantMap(before),
      newValue: serializeGrantMap(after),
      result: 'SUCCESS',
      ipAddress: input.ipAddress,
    }, client);

    return { ok: true, view: buildView(employee, persisted, input.enabledCapabilities) };
  });
}

const requestGrantsCache = new WeakMap<object, Promise<FeatureGrantMap>>();

/** 单请求内缓存该员工的功能开关（守卫解析会话后加载一次，会话接口复用）。 */
export function grantsForRequest(
  request: object,
  employeeId: string,
): Promise<FeatureGrantMap> {
  let cached = requestGrantsCache.get(request);
  if (!cached) {
    cached = featureGrantRepository.mapForEmployee(employeeId);
    requestGrantsCache.set(request, cached);
  }
  return cached;
}
