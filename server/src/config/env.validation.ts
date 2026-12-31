import { createHmac } from 'node:crypto';

/**
 * 环境变量启动校验（开发文档 §7 Phase 2 第 6 项、§8）。
 * 由 ConfigModule.forRoot 的 validate 钩子调用：缺失关键变量时抛出明确错误，
 * 使进程在启动阶段即失败退出，避免运行期出现难以定位的连接错误。
 */
export function validateEnv(
  config: Record<string, unknown>,
): Record<string, unknown> {
  if (!config.DATABASE_URL) {
    throw new Error(
      '环境变量 DATABASE_URL 缺失：请在 server/.env 中配置 PostgreSQL 连接串（可参考 .env.example）',
    );
  }
  return localIntegrationDefaults(config);
}

function url(value: unknown): URL | null {
  return typeof value === 'string' && URL.canParse(value)
    ? new URL(value)
    : null;
}

function isLoopback(address: URL | null): boolean {
  return (
    !!address && ['localhost', '127.0.0.1', '[::1]'].includes(address.hostname)
  );
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function localIntegrationDefaults(
  config: Record<string, unknown>,
): Record<string, unknown> {
  const appEnv = text(config.APP_ENV).toUpperCase();
  const portal = url(config.PORTAL_ORDERS_BASE_URL);
  const token = text(config.PORTAL_ORDERS_TOKEN);
  if (
    (appEnv !== 'DEV' && (appEnv || config.NODE_ENV === 'production')) ||
    !isLoopback(url(config.DATABASE_URL)) ||
    !portal ||
    !isLoopback(portal) ||
    !['http:', 'https:'].includes(portal.protocol) ||
    !token
  )
    return config;

  const originKeys = [
    'PORTAL_STUDENTS_BASE_URL',
    'PORTAL_HELPDESK_BASE_URL',
    'PORTAL_NOTIFICATIONS_BASE_URL',
  ];
  if (
    originKeys.some((key) => {
      const value = text(config[key]);
      const origin = url(value);
      return (
        value &&
        (!origin ||
          !isLoopback(origin) ||
          !['http:', 'https:'].includes(origin.protocol))
      );
    })
  )
    return config;

  const credential = (name: string) =>
    createHmac('sha256', token)
      .update(`lg-local-integration-v1:${name}`)
      .digest('base64url');
  const adminApiKey = text(config.AUTH_TOKEN) || credential('admin-api');
  const defaults = {
    PORTAL_STUDENTS_BASE_URL: portal.origin,
    PORTAL_STUDENTS_TOKEN: credential('students'),
    PORTAL_HELPDESK_BASE_URL: portal.origin,
    PORTAL_HELPDESK_TOKEN: credential('portal-helpdesk'),
    PORTAL_NOTIFICATIONS_BASE_URL: portal.origin,
    PORTAL_NOTIFICATIONS_TOKEN: credential('notifications'),
    ADMIN_HELPDESK_TOKEN: credential('admin-helpdesk'),
    AUTH_TOKEN: adminApiKey,
    KS_SERVICE_TOKEN: adminApiKey,
    TUTOR_FEEDBACK_SERVICE_TOKEN: credential('feedback'),
  };
  return {
    ...config,
    ...Object.fromEntries(
      Object.entries(defaults).filter(([key]) => !text(config[key])),
    ),
  };
}
