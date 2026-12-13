import { portalTransport, type TransportOptions } from '../portalIntegration';
export {
  portalIntegrationConfig as portalStudentsConfig,
  type PortalIntegrationConfig as PortalStudentsConfig,
} from '../portalIntegration';

import type { StaffActor } from './contracts';

/**
 * Portal 学生管理集成接口（/api/integration/students、/api/integration/feature-access）的唯一客户端。
 *
 * - 地址：PORTAL_STUDENTS_BASE_URL，没配就用已有的 PORTAL_HELPDESK_BASE_URL（同一个 Portal）。
 * - 鉴权：Bearer PORTAL_STUDENTS_TOKEN，没配就用 PORTAL_HELPDESK_TOKEN（Portal 那边同样回退），
 *   已接好 HelpDesk 的环境不用新增密钥。每次请求现读，轮换不用重启。
 * - 任一未配置：503 STUDENTS_NOT_CONNECTED，且不发请求。
 * - Portal 的 RFC 9457 problem+json 在这里映射成 BackOffice 错误码；成功体原样转给页面（形状由 Portal 契约定）。
 */

export class StudentsError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'StudentsError';
  }
}

/** Portal problem code → BackOffice 错误码与状态；detail 只在校验类错误时转给员工（不含学员隐私以外的内容）。 */
const PROBLEM_MAP: Record<
  string,
  { status: number; code: string; useDetail: boolean }
> = {
  validation_failed: { status: 400, code: 'INVALID_INPUT', useDetail: true },
  students_unavailable: {
    status: 503,
    code: 'STUDENTS_UNAVAILABLE',
    useDetail: false,
  },
  not_found: { status: 404, code: 'STUDENT_NOT_FOUND', useDetail: false },
  version_conflict: { status: 409, code: 'VERSION_CONFLICT', useDetail: true },
  email_taken: { status: 409, code: 'EMAIL_TAKEN', useDetail: true },
  email_unverified: { status: 409, code: 'EMAIL_UNVERIFIED', useDetail: true },
  account_inactive: { status: 409, code: 'ACCOUNT_INACTIVE', useDetail: true },
  rate_limited: { status: 429, code: 'RATE_LIMITED', useDetail: true },
  email_unavailable: {
    status: 503,
    code: 'EMAIL_UNAVAILABLE',
    useDetail: true,
  },
  email_delivery_failed: {
    status: 502,
    code: 'EMAIL_DELIVERY_FAILED',
    useDetail: true,
  },
};

function notConnected(): StudentsError {
  return new StudentsError(
    503,
    'STUDENTS_NOT_CONNECTED',
    'Student Management is not connected yet',
  );
}

function unavailable(status = 502): StudentsError {
  return new StudentsError(
    status,
    'STUDENTS_UNAVAILABLE',
    'Student Management is unavailable, please try again',
  );
}

export type PortalStudentsClient = {
  get: (path: string) => Promise<Record<string, unknown>>;
  write: (
    method: 'PUT' | 'POST',
    path: string,
    body: Record<string, unknown>,
    actor: StaffActor,
  ) => Promise<Record<string, unknown>>;
};

export function createPortalStudentsClient(
  options: TransportOptions = {},
): PortalStudentsClient {
  const send = portalTransport(
    {
      disconnected: notConnected,
      unavailable,
      problem(code, detail) {
        if (!Object.hasOwn(PROBLEM_MAP, code)) return unavailable();
        const mapped = PROBLEM_MAP[code];
        const message =
          mapped.useDetail && detail !== undefined
            ? detail
            : mapped.code === 'STUDENT_NOT_FOUND'
              ? 'Student not found'
              : 'Request failed';
        return new StudentsError(mapped.status, mapped.code, message);
      },
    },
    options,
  );
  return {
    get: (path) => send('GET', path),
    write: (method, path, body, actor) =>
      send(method, path, { ...body, actor }),
  };
}
