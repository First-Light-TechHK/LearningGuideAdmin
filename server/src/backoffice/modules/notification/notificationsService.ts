import type { SessionEmployee } from '../../contracts/employee';
import type { AuditEventInput } from '../../repositories/auditRepository';
import {
  IN_APP_LOG_STATUSES,
  NOTIFICATION_CHANNELS,
  NOTIFICATION_LANGUAGES,
  type NotificationSendLogItem,
  type NotificationTemplate,
} from './contracts';
import {
  NotificationsError,
  type PortalNotificationsClient,
} from './portalNotificationsClient';

/**
 * Notification Configuration 的 Admin 服务：转发、操作人注入、BackOffice 审计。
 * 文案限长、变量、中文成对、按钮、锁定等业务校验只在 Portal 做（它返回带建议的
 * `validation_failed` / `locked`，客户端把它们映射成 400 INVALID_INPUT / TEMPLATE_LOCKED），
 * 这里不再保留第二份规则。权限由全局守卫按 settings + Admin-only 校验。
 */

/** 拼进 Portal 路径的 ID：只允许字母数字、下划线和连字符（挡住 `..`、`a/b`）。 */
const ID = /^[A-Za-z0-9_-]{1,80}$/;

const TEMPLATE_FIELDS = [
  'enabled',
  'emailEnabled',
  'en',
  'zh',
  'expectedUpdatedAt',
] as const;
const BROADCAST_FIELDS = [
  'titleEn',
  'bodyEn',
  'titleZh',
  'bodyZh',
  'buttonText',
  'buttonLink',
  'audience',
] as const;
const SEND_LOG_FILTERS = [
  'recipient',
  'template',
  'from',
  'to',
  'page',
] as const;

const SEND_LOG_SCOPE = { category: 'subscription', channel: 'in_app' } as const;

function isInAppEvent(value: unknown) {
  if (!value || typeof value !== 'object') return false;
  const event = value as Record<string, unknown>;
  return (
    event.channel === SEND_LOG_SCOPE.channel &&
    IN_APP_LOG_STATUSES.some((status) => status === event.status)
  );
}

function isSubscriptionEntry(value: unknown): value is NotificationSendLogItem {
  if (!isInAppEvent(value)) return false;
  const row = value as Record<string, unknown>;
  // Older Portal versions omit category. Their subscription templates use SUB_ IDs.
  return (
    !row.broadcastId &&
    (row.category === SEND_LOG_SCOPE.category ||
      (row.category == null &&
        typeof row.templateId === 'string' &&
        row.templateId.startsWith('SUB_')))
  );
}

function invalid(message: string): NotificationsError {
  return new NotificationsError(400, 'INVALID_INPUT', message);
}

function bodyOf(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    throw invalid('Request body must be an object');
  return raw as Record<string, unknown>;
}

function idOf(raw: unknown): string {
  if (typeof raw !== 'string' || !ID.test(raw))
    throw invalid('id is not valid');
  return raw;
}

function oneOf<T extends string>(
  values: readonly T[],
  raw: unknown,
  field: string,
): T {
  if (typeof raw === 'string' && (values as readonly string[]).includes(raw))
    return raw as T;
  throw invalid(`${field} is not valid`);
}

/** 只转发白名单里出现的字段；操作人、邮箱一律来自会话，不来自请求体。 */
function pick(
  body: Record<string, unknown>,
  fields: readonly string[],
): Record<string, unknown> {
  return Object.fromEntries(
    fields
      .filter((field) => field in body)
      .map((field) => [field, body[field]]),
  );
}

function unconfirmedBroadcast(status = 502) {
  return new NotificationsError(
    status,
    'BROADCAST_UNCONFIRMED',
    'Broadcast receipt could not be verified',
  );
}

// A write may have committed even when Portal's response cannot be read.
async function checkedBroadcast(
  write: Promise<Record<string, unknown>>,
  expected: Record<string, unknown>,
  sentId?: string,
) {
  const result = await write.catch((error: unknown) => {
    if (
      error instanceof NotificationsError &&
      error.code === 'NOTIFICATIONS_UNAVAILABLE'
    )
      throw unconfirmedBroadcast(error.status);
    throw error;
  });
  const record = result.broadcast as Record<string, unknown> | undefined;
  const count = result.recipients;
  if (
    result.ok === true &&
    record &&
    typeof record.id === 'string' &&
    ID.test(record.id) &&
    BROADCAST_FIELDS.every((key) => {
      const value = expected[key];
      return (
        record[key] ===
        (typeof value === 'string' ? value.trim() || null : (value ?? null))
      );
    }) &&
    (sentId === undefined
      ? record.status === 'draft'
      : record.id === sentId &&
        record.status === 'sent' &&
        typeof count === 'number' &&
        Number.isSafeInteger(count) &&
        count >= 0 &&
        record.recipients === count)
  )
    return result;
  throw unconfirmedBroadcast();
}

function actorOf(employee: SessionEmployee): string {
  return employee.displayName || employee.loginEmail;
}

export type NotificationsService = ReturnType<
  typeof createNotificationsService
>;

export function createNotificationsService(deps: {
  portal: PortalNotificationsClient;
  audit: (event: AuditEventInput) => Promise<void>;
}) {
  const { portal } = deps;

  async function audit(
    employee: SessionEmployee,
    eventName: string,
    action: string,
    values: { before?: unknown; after?: unknown },
    result: AuditEventInput['result'] = 'SUCCESS',
  ) {
    await deps.audit({
      eventName,
      actorEmployeeId: employee.employeeId,
      targetEmployeeId: null,
      action,
      oldValue:
        values.before === undefined ? null : JSON.stringify(values.before),
      newValue:
        values.after === undefined ? null : JSON.stringify(values.after),
      result,
    });
  }

  /** 失败也记一笔（被拒的敏感操作同样要可追溯），再把原错误抛回给员工。 */
  async function audited<T>(
    employee: SessionEmployee,
    eventName: string,
    action: string,
    request: unknown,
    work: () => Promise<T>,
    before?: () => Promise<unknown>,
    auditAfter?: (result: T) => unknown,
  ): Promise<T> {
    const previous = before ? await before().catch(() => undefined) : undefined;
    try {
      const result = await work();
      await audit(
        employee,
        eventName,
        action,
        { before: previous, after: auditAfter ? auditAfter(result) : request },
        'SUCCESS',
      );
      return result;
    } catch (error) {
      if (
        error instanceof NotificationsError &&
        (error.status < 500 || error.code === 'BROADCAST_UNCONFIRMED')
      )
        await audit(
          employee,
          eventName,
          action,
          {
            before: previous,
            after: {
              request,
              error: error.code,
              ...(error.code === 'BROADCAST_UNCONFIRMED'
                ? { outcome: 'unconfirmed' }
                : {}),
            },
          },
          'FAILURE',
        );
      throw error;
    }
  }

  async function templates(): Promise<{
    ok: true;
    templates: NotificationTemplate[];
  }> {
    const body = await portal.get('/templates');
    return body as unknown as { ok: true; templates: NotificationTemplate[] };
  }

  /** 审计的“之前”：Portal 的写入响应只带保存后的模板，所以保存前读一次。 */
  async function templateBefore(id: string): Promise<unknown> {
    return (await templates()).templates.find((item) => item.id === id);
  }

  async function updateTemplate(
    employee: SessionEmployee,
    rawId: string,
    rawBody: unknown,
  ) {
    const id = idOf(rawId);
    const body = bodyOf(rawBody);
    const payload = {
      ...pick(body, TEMPLATE_FIELDS),
      operator: actorOf(employee),
    };
    const eventName =
      ('enabled' in body || 'emailEnabled' in body) &&
      !('en' in body) &&
      !('zh' in body)
        ? 'template_toggled'
        : 'template_saved';
    return audited(
      employee,
      eventName,
      `notification-template:${id}`,
      payload,
      () => portal.send('PUT', `/templates/${id}`, payload),
      () => templateBefore(id),
    );
  }

  async function testTemplate(
    employee: SessionEmployee,
    rawId: string,
    rawBody: unknown,
  ) {
    const id = idOf(rawId);
    const body = bodyOf(rawBody);
    const channel = oneOf(NOTIFICATION_CHANNELS, body.channel, 'channel');
    const language = oneOf(NOTIFICATION_LANGUAGES, body.language, 'language');
    const payload = {
      channel,
      language,
      ...pick(body, ['copy']),
      operatorEmail: employee.loginEmail,
      operator: actorOf(employee),
    };
    return audited(
      employee,
      'test_sent',
      `notification-template:${id}`,
      { channel, language },
      () => portal.send('POST', `/templates/${id}/test`, payload),
    );
  }

  async function audiences() {
    return portal.get('/audiences');
  }

  async function listBroadcasts(rawPage?: unknown) {
    const page = Number(rawPage ?? '1');
    if (!Number.isInteger(page) || page < 1)
      throw invalid('page must be a positive integer');
    return portal.get(`/broadcasts?page=${page}`);
  }

  async function broadcastDetail(rawId: string) {
    return portal.get(`/broadcasts/${idOf(rawId)}`);
  }

  async function createBroadcast(employee: SessionEmployee, rawBody: unknown) {
    const body = bodyOf(rawBody);
    const keyed = Object.hasOwn(body, 'creationId');
    const payload = {
      ...pick(body, BROADCAST_FIELDS),
      ...(keyed
        ? { creationId: body.creationId, creatorId: employee.employeeId }
        : {}),
      operator: actorOf(employee),
    };
    return audited(
      employee,
      'broadcast_draft_saved',
      'notification-broadcast',
      payload,
      () => {
        const write = portal.send('POST', '/broadcasts', payload);
        return keyed ? checkedBroadcast(write, payload) : write;
      },
      undefined,
      (result) => ({
        request: payload,
        broadcastId:
          (result.broadcast as { id?: unknown } | undefined)?.id ?? null,
      }),
    );
  }

  /** “Send test to me”（NTF-BC-014）：转发屏幕上的内容，收件人固定为会话里的操作人。 */
  async function testBroadcast(employee: SessionEmployee, rawBody: unknown) {
    const body = bodyOf(rawBody);
    const payload = {
      ...pick(body, BROADCAST_FIELDS),
      ...(body.language === undefined
        ? {}
        : {
            language: oneOf(NOTIFICATION_LANGUAGES, body.language, 'language'),
          }),
      operatorEmail: employee.loginEmail,
      operator: actorOf(employee),
    };
    return audited(
      employee,
      'test_sent',
      'notification-broadcast',
      {
        titleEn: body.titleEn,
        audience: body.audience,
        language: body.language,
        channel: 'in_app',
      },
      () => portal.send('POST', '/broadcasts/test', payload),
    );
  }

  async function patchBroadcast(
    employee: SessionEmployee,
    rawId: string,
    rawBody: unknown,
  ) {
    const id = idOf(rawId);
    const body = bodyOf(rawBody);
    const action = oneOf(
      ['update', 'send', 'send_confirmed', 'withdraw', 'delete'] as const,
      body.action,
      'action',
    );
    const payload = {
      action,
      ...(action === 'update' || action === 'send_confirmed'
        ? pick(body, BROADCAST_FIELDS)
        : {}),
      operator: actorOf(employee),
    };
    const eventName =
      action === 'send' || action === 'send_confirmed'
        ? 'broadcast_sent'
        : action === 'withdraw'
          ? 'broadcast_withdrawn'
          : action === 'delete'
            ? 'broadcast_deleted'
            : 'broadcast_draft_saved';
    const request = { action, request: payload };
    return audited(
      employee,
      eventName,
      `notification-broadcast:${id}`,
      request,
      () => {
        const write = portal.send('PATCH', `/broadcasts/${id}`, payload);
        return action === 'send_confirmed'
          ? checkedBroadcast(write, payload, id)
          : write;
      },
      () => portal.get(`/broadcasts/${id}`),
      action === 'send_confirmed'
        ? (result) => ({ ...request, recipients: result.recipients })
        : undefined,
    );
  }

  async function sendLog(raw: Record<string, unknown>) {
    // Scope at the source, before counting and pagination. User-supplied scope is never forwarded.
    const params = new URLSearchParams(SEND_LOG_SCOPE);
    for (const key of SEND_LOG_FILTERS) {
      const value = raw[key];
      if (value === undefined || value === '') continue;
      if (typeof value !== 'string') throw invalid(`${key} is not valid`);
      params.set(key, value);
    }
    if (raw.status !== undefined && raw.status !== '')
      params.set('status', oneOf(IN_APP_LOG_STATUSES, raw.status, 'status'));
    const result = await portal.get(`/send-log?${params.toString()}`);
    if (!Array.isArray(result.items))
      throw new NotificationsError(
        502,
        'NOTIFICATIONS_UNAVAILABLE',
        'Invalid send-log response',
      );
    const items = result.items.filter(isSubscriptionEntry);
    // A mixed response from a stale Portal cannot supply a trustworthy filtered total.
    return {
      ok: true,
      items,
      page: result.page,
      pageSize: result.pageSize,
      total: items.length === result.items.length ? result.total : items.length,
    };
  }

  async function sendLogDetail(rawId: string) {
    if (typeof rawId !== 'string' || rawId.length > 120 || /^\.*$/.test(rawId))
      throw invalid('id is not valid');
    const result = await portal.get(
      `/send-log/${encodeURIComponent(rawId)}?${new URLSearchParams(SEND_LOG_SCOPE).toString()}`,
    );
    const { entry, message } = result;
    const category = (message as { category?: unknown } | null)?.category;
    if (
      !isSubscriptionEntry(entry) ||
      entry.id !== rawId ||
      (category != null && category !== SEND_LOG_SCOPE.category)
    )
      throw new NotificationsError(404, 'NOT_FOUND', 'Request failed');
    // Pre-upgrade timelines combined channels without labelling each event.
    // Only the selected row itself has a trusted channel in that case.
    const timeline = Array.isArray(result.timeline)
      ? result.timeline.filter(isInAppEvent)
      : [];
    if (!timeline.length) {
      const { channel, status, occurredAt, failureReason } = entry;
      timeline.push({ channel, status, occurredAt, failureReason });
    }
    return { ok: true, entry, message, timeline, isTest: result.isTest };
  }

  return {
    templates,
    updateTemplate,
    testTemplate,
    audiences,
    listBroadcasts,
    broadcastDetail,
    createBroadcast,
    testBroadcast,
    patchBroadcast,
    sendLog,
    sendLogDetail,
  };
}
