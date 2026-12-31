import type { ErrorCode } from '../../../contracts/envelope';
import {
  isSignInEligible,
  isValidEmail,
  normaliseEmail,
  type SessionEmployee,
} from '../../../contracts/employee';
import { withTransaction } from '../../../lib/db';
import { tryRecordAuditEvent } from '../../../repositories/auditRepository';
import * as employeeRepository from '../../../repositories/employeeRepository';
import { issueSession, toSessionEmployee } from './session';
import { burnPasswordCheck, verifyPassword } from './password';

export type EmailCheckResult = {
  exists: boolean;
  eligible: boolean;
  displayStatus: string | null;
};

/**
 * PRD PORT-LOG-002 / BR-PORT-006：
 * 只有 Active + Verified 才返回可登录；其余状态不给绿勾。
 */
export async function checkEmployeeEmail(
  rawEmail: string,
): Promise<EmailCheckResult> {
  if (!isValidEmail(rawEmail))
    return { exists: false, eligible: false, displayStatus: null };

  const employee = await employeeRepository.findByLoginEmail(
    normaliseEmail(rawEmail),
  );
  if (!employee) return { exists: false, eligible: false, displayStatus: null };

  return {
    exists: employee.emailVerification === 'VERIFIED',
    eligible: isSignInEligible(
      employee.accountStatus,
      employee.emailVerification,
    ),
    displayStatus:
      employee.accountStatus === 'INACTIVE'
        ? 'Inactive'
        : employee.emailVerification === 'VERIFIED'
          ? 'Active'
          : 'Pending',
  };
}

export type SignInOutcome =
  | {
      ok: true;
      employee: SessionEmployee;
      token: string;
      maxAgeSeconds: number;
    }
  | { ok: false; code: ErrorCode };

/** PRD PORT-LOG-004 / BR-PORT-005。 */
export async function signIn(input: {
  rawEmail: string;
  password: string;
  ipAddress: string | null;
  userAgent: string | null;
}): Promise<SignInOutcome> {
  const email = normaliseEmail(input.rawEmail);

  if (!isValidEmail(email) || input.password.length === 0) {
    await tryRecordAuditEvent({
      eventName: 'employee_login_attempt',
      actorEmployeeId: null,
      targetEmployeeId: null,
      action: 'SIGN_IN',
      result: 'FAILURE',
      ipAddress: input.ipAddress,
    });
    return { ok: false, code: 'INVALID_INPUT' };
  }

  const employee = await employeeRepository.findByLoginEmail(email);
  if (!employee) {
    await burnPasswordCheck(input.password);
    await tryRecordAuditEvent({
      eventName: 'employee_login_attempt',
      actorEmployeeId: null,
      targetEmployeeId: null,
      action: 'SIGN_IN',
      result: 'FAILURE',
      ipAddress: input.ipAddress,
    });
    // 与密码错误同码：登录接口不暴露邮箱是否存在
    return { ok: false, code: 'INVALID_CREDENTIALS' };
  }

  const auditBase = {
    eventName: 'employee_login_attempt',
    actorEmployeeId: employee.employeeId,
    targetEmployeeId: employee.employeeId,
    action: 'SIGN_IN',
    ipAddress: input.ipAddress,
  };

  // 先校验密码，账号状态只告诉知道密码的人
  const passwordOk = employee.passwordHash
    ? await verifyPassword(input.password, employee.passwordHash)
    : (await burnPasswordCheck(input.password), false);
  if (!passwordOk) {
    await tryRecordAuditEvent({ ...auditBase, result: 'FAILURE' });
    return { ok: false, code: 'INVALID_CREDENTIALS' };
  }

  // 耗时的密码校验留在事务外。签发前锁定员工并核对验证时的凭证，
  // 防止等候期间停用、改密或角色变更后仍按旧账号快照签发。
  const outcome = await withTransaction<SignInOutcome>(async (client) => {
    const current = await employeeRepository.findByIdWithin(
      client,
      employee.employeeId,
    );
    if (
      !current ||
      current.loginEmail !== employee.loginEmail ||
      current.passwordHash !== employee.passwordHash
    )
      return { ok: false, code: 'INVALID_CREDENTIALS' };
    if (current.accountStatus !== 'ACTIVE')
      return { ok: false, code: 'ACCOUNT_NOT_ACTIVE' };
    if (current.emailVerification !== 'VERIFIED')
      return { ok: false, code: 'EMAIL_NOT_VERIFIED' };

    const session = await issueSession(client, {
      employeeId: current.employeeId,
      ipAddress: input.ipAddress,
      userAgent: input.userAgent,
    });
    await employeeRepository.touchLastLogin(client, current.employeeId);
    return { ok: true, employee: toSessionEmployee(current), ...session };
  });
  await tryRecordAuditEvent({
    ...auditBase,
    result: outcome.ok
      ? 'SUCCESS'
      : outcome.code === 'INVALID_CREDENTIALS'
        ? 'FAILURE'
        : 'DENIED',
  });
  return outcome;
}
