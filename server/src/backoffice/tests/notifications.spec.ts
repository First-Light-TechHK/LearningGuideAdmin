import assert from 'node:assert/strict';

import type { SessionEmployee } from '../contracts/employee';
import type { AuditEventInput } from '../repositories/auditRepository';
import { courseLaunchEventParams } from '../../commerce-courses/publishing.service';
import { visibleReplyEventFor } from '../modules/helpdesk/helpdeskService';
import type { EnquiryDetail } from '../modules/helpdesk/contracts';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import {
  BackofficeNotificationsController,
  NOTIFICATIONS_SERVICE,
} from '../nest/notifications.controller';
import { routeAccess } from '../nest/route-access';
import {
  courseLaunchEventKey,
  emitNotificationEvent,
  notifyHelpdeskReply,
  ticketReplyEventKey,
} from '../modules/notification/events';
import { createNotificationsService } from '../modules/notification/notificationsService';
import {
  createPortalNotificationsClient,
  notificationTimeoutMs,
  NotificationsError,
  type PortalNotificationsClient,
} from '../modules/notification/portalNotificationsClient';
import type { NotificationTemplate } from '../modules/notification/contracts';

/**
 * Notification P0（设计 §3/§5）：路由归类与 Admin-only、Portal 客户端错误映射、
 * 模板/广播校验与审计、事件幂等键与失败不阻塞。
 */

const employee: SessionEmployee = {
  employeeId: 'emp-notify',
  loginEmail: 'jack@example.com',
  role: 'ADMIN',
  displayName: 'Jack',
  accountStatus: 'ACTIVE',
  emailVerification: 'VERIFIED',
  displayStatus: 'Active',
  isBootstrapAdmin: false,
};

const template: NotificationTemplate = {
  id: 'SUB_RENEWAL_REMINDER',
  category: 'subscription',
  channels: ['in_app', 'email'],
  locked: true,
  enabled: true,
  triggerText: '5 days before the subscription end date',
  recipientText: 'The subscriber',
  sendsText: 'Once per billing period',
  buttonLink: '{{app_url}}/my-learning/subscription',
  en: {
    title: 'Your subscription renews soon',
    message: 'Your {{plan_name}} renews for {{renewal_amount}}.',
    buttonText: 'Manage subscription',
    subject: 'Renews soon',
    emailBody: 'Hi {{user_name}}, your {{plan_name}} renews.',
    emailButtonText: 'Manage subscription',
  },
  zh: {
    title: '你的订阅即将续费',
    message: '你的{{plan_name}}将续费 {{renewal_amount}}。',
    buttonText: '管理订阅',
    subject: '即将续费',
    emailBody: '你好 {{user_name}}，你的{{plan_name}}将续费。',
    emailButtonText: '管理订阅',
  },
  updatedAt: '2026-11-02T06:20:00.000Z',
  updatedBy: 'Jack',
  variables: ['plan_name', 'renewal_amount', 'renewal_date', 'user_name'],
};

function fakePortal(overrides: Partial<PortalNotificationsClient> = {}) {
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  const portal: PortalNotificationsClient = {
    get: (path) => {
      calls.push({ method: 'GET', path });
      return Promise.resolve({
        ok: true,
        templates: [template],
        all: 12500,
        paid: 3200,
      });
    },
    send: (method, path, body) => {
      calls.push({ method, path, body });
      return Promise.resolve({
        ok: true,
        template: {},
        broadcast: { id: 'b1' },
      });
    },
    ...overrides,
  };
  return { portal, calls };
}

function fakeAudit() {
  const events: AuditEventInput[] = [];
  return {
    events,
    audit: (event: AuditEventInput) => {
      events.push(event);
      return Promise.resolve();
    },
  };
}

describe('notification route access', () => {
  it('maps every /api/backoffice/notifications route to the Settings menu, Admin only', () => {
    const cases: Array<[string, string, string]> = [
      ['GET', '/api/backoffice/notifications/templates', 'VIEW'],
      ['PUT', '/api/backoffice/notifications/templates/SUB_SUCCESS', 'PUBLISH'],
      [
        'POST',
        '/api/backoffice/notifications/templates/SUB_SUCCESS/test',
        'PUBLISH',
      ],
      ['GET', '/api/backoffice/notifications/audiences', 'VIEW'],
      ['GET', '/api/backoffice/notifications/broadcasts?page=1', 'VIEW'],
      ['POST', '/api/backoffice/notifications/broadcasts', 'PUBLISH'],
      ['POST', '/api/backoffice/notifications/broadcasts/test', 'PUBLISH'],
      ['PATCH', '/api/backoffice/notifications/broadcasts/b1', 'PUBLISH'],
      ['GET', '/api/backoffice/notifications/send-log', 'VIEW'],
      ['GET', '/api/backoffice/notifications/send-log/log-1', 'VIEW'],
    ];
    for (const [method, path, action] of cases) {
      assert.deepEqual(routeAccess(method, path), {
        kind: 'menu',
        menus: ['settings'],
        action,
        adminOnly: true,
      });
    }
  });

  it('keeps other unregistered backoffice paths Admin-only instead of Settings', () => {
    assert.deepEqual(routeAccess('GET', '/api/backoffice/other'), {
      kind: 'employeeAdmin',
    });
  });
});

describe('Portal notifications client', () => {
  const original = {
    base: process.env.PORTAL_NOTIFICATIONS_BASE_URL,
    token: process.env.PORTAL_NOTIFICATIONS_TOKEN,
  };

  afterEach(() => {
    if (original.base === undefined)
      delete process.env.PORTAL_NOTIFICATIONS_BASE_URL;
    else process.env.PORTAL_NOTIFICATIONS_BASE_URL = original.base;
    if (original.token === undefined)
      delete process.env.PORTAL_NOTIFICATIONS_TOKEN;
    else process.env.PORTAL_NOTIFICATIONS_TOKEN = original.token;
  });

  it('returns 503 without sending when the token or base URL is missing', async () => {
    delete process.env.PORTAL_NOTIFICATIONS_BASE_URL;
    delete process.env.PORTAL_NOTIFICATIONS_TOKEN;
    let calls = 0;
    const client = createPortalNotificationsClient({
      fetchImpl: () => {
        calls += 1;
        return Promise.resolve(new Response('{}'));
      },
    });
    await assert.rejects(
      () => client.get('/templates'),
      (error: unknown) =>
        error instanceof NotificationsError &&
        error.status === 503 &&
        error.code === 'NOTIFICATIONS_NOT_CONNECTED',
    );
    assert.equal(calls, 0);
  });

  it('sends X-Notifications-Token and maps a stale template to 409 TEMPLATE_CONFLICT', async () => {
    process.env.PORTAL_NOTIFICATIONS_BASE_URL = 'https://portal.example.com';
    process.env.PORTAL_NOTIFICATIONS_TOKEN = 'service-token';
    let seen: { url: string; init?: RequestInit } | null = null;
    const client = createPortalNotificationsClient({
      fetchImpl: ((url: string, init?: RequestInit) => {
        seen = { url, init };
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ok: false,
              code: 'conflict',
              error: 'Template changed',
              current: { updatedAt: '2026-11-03T00:00:00.000Z' },
            }),
            { status: 409, headers: { 'content-type': 'application/json' } },
          ),
        );
      }) as typeof fetch,
    });
    await assert.rejects(
      () =>
        client.send('PUT', '/templates/SUB_SUCCESS', {
          enabled: true,
          operator: 'Jack',
        }),
      (error: unknown) =>
        error instanceof NotificationsError &&
        error.status === 409 &&
        error.code === 'TEMPLATE_CONFLICT' &&
        (error.details?.current as { updatedAt?: string })?.updatedAt ===
          '2026-11-03T00:00:00.000Z',
    );
    assert.equal(
      (seen as unknown as { url: string }).url,
      'https://portal.example.com/api/integration/notifications/templates/SUB_SUCCESS',
    );
    assert.equal(
      (
        (seen as unknown as { init: RequestInit }).init.headers as Record<
          string,
          string
        >
      )['x-notifications-token'],
      'service-token',
    );
  });

  it('treats a rejected service token as not connected', async () => {
    process.env.PORTAL_NOTIFICATIONS_BASE_URL = 'https://portal.example.com';
    process.env.PORTAL_NOTIFICATIONS_TOKEN = 'wrong';
    const client = createPortalNotificationsClient({
      fetchImpl: () =>
        Promise.resolve(
          new Response(JSON.stringify({ ok: false }), { status: 401 }),
        ),
    });
    await assert.rejects(
      () => client.get('/templates'),
      (error: unknown) =>
        error instanceof NotificationsError &&
        error.code === 'NOTIFICATIONS_NOT_CONNECTED',
    );
  });
});

describe('notification service', () => {
  const savedEnv = {
    base: process.env.PORTAL_NOTIFICATIONS_BASE_URL,
    token: process.env.PORTAL_NOTIFICATIONS_TOKEN,
  };
  afterEach(() => {
    for (const [name, value] of [
      ['PORTAL_NOTIFICATIONS_BASE_URL', savedEnv.base],
      ['PORTAL_NOTIFICATIONS_TOKEN', savedEnv.token],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  /** The real client over a fake Portal that answers every request with `status` and `body`. */
  function serviceOverPortal(status: number, body: unknown) {
    process.env.PORTAL_NOTIFICATIONS_BASE_URL = 'https://portal.example.com';
    process.env.PORTAL_NOTIFICATIONS_TOKEN = 'service-token';
    const fetches: string[] = [];
    const portal = createPortalNotificationsClient({
      fetchImpl: ((url: string) => {
        fetches.push(url);
        return Promise.resolve(
          new Response(JSON.stringify(body), {
            status,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }) as typeof fetch,
    });
    const { events, audit } = fakeAudit();
    return {
      service: createNotificationsService({ portal, audit }),
      fetches,
      events,
    };
  }

  it('keeps Admin send-log list and detail scoped to subscription records', async () => {
    const entry = {
      id: 'log-1',
      templateId: 'SUB_SUCCESS',
      channel: 'in_app',
      status: 'read',
    };
    const { service, fetches } = serviceOverPortal(200, {
      ok: true,
      items: [entry],
      entry,
      timeline: [],
      total: 1,
    });
    await service.sendLog({
      recipient: 'learner@example.test',
      category: 'support',
      channel: 'email',
    });
    await service.sendLogDetail('log-1');
    const list = new URL(fetches[0]);
    const detail = new URL(fetches[1]);
    assert.equal(list.searchParams.get('category'), 'subscription');
    assert.equal(list.searchParams.get('recipient'), 'learner@example.test');
    assert.equal(detail.searchParams.get('category'), 'subscription');
    assert.equal(list.searchParams.get('channel'), 'in_app');
    assert.equal(detail.searchParams.get('channel'), 'in_app');
  });

  it('prevents non-inbox entries and counts from leaking even from a mixed legacy Portal response', async () => {
    const inbox = {
      id: 'one',
      templateId: 'SUB_SUCCESS',
      channel: 'in_app',
      status: 'failed',
      failureReason: 'missing data',
    };
    const hidden = [
      { ...inbox, id: 'two', channel: 'email' },
      { ...inbox, id: 'three', category: 'support' },
      { ...inbox, id: 'four', broadcastId: 'b1', templateId: null },
    ];
    const { service } = serviceOverPortal(200, {
      ok: true,
      items: [inbox, ...hidden],
      total: 4,
      page: 1,
      pageSize: 20,
    });
    const list = await service.sendLog({ status: 'failed' });
    assert.deepEqual(list.items, [inbox]);
    assert.equal(list.total, 1);
    await assert.rejects(service.sendLog({ status: 'sent' }), { status: 400 });
    for (const entry of hidden) {
      const old = serviceOverPortal(200, {
        ok: true,
        entry,
        message: { body: 'private' },
        timeline: [],
      });
      await assert.rejects(old.service.sendLogDetail(entry.id), {
        status: 404,
        code: 'NOT_FOUND',
      });
    }
  });

  it('preserves in-app failures but never exposes the email timeline of the same notification', async () => {
    const failed = {
      channel: 'in_app',
      status: 'failed',
      occurredAt: '2026-12-01',
      failureReason: 'missing data',
    };
    const entry = { ...failed, id: 'log-1', category: 'subscription' };
    const { service } = serviceOverPortal(200, {
      ok: true,
      entry,
      timeline: [
        failed,
        { channel: 'email', status: 'failed', failureReason: 'SMTP' },
        { status: 'failed', failureReason: 'Unscoped legacy bounce' },
        { status: 'sent' },
      ],
    });
    assert.deepEqual((await service.sendLogDetail(entry.id)).timeline, [
      failed,
    ]);
  });

  it('keeps the email test result usable without exposing an old email log id', async () => {
    const payload = { channel: 'email', language: 'en' };
    const { service } = serviceOverPortal(200, {
      ok: true,
      ...payload,
      sentTo: employee.loginEmail,
      logId: 'legacy',
    });
    const result = await service.testTemplate(employee, template.id, payload);
    assert.equal(result.sentTo, employee.loginEmail);
    assert.equal('logId' in result, false);
    const failed = serviceOverPortal(502, {
      ok: false,
      code: 'email_failed',
      logId: 'legacy',
    });
    await assert.rejects(
      failed.service.testTemplate(employee, template.id, payload),
      (err: unknown) =>
        err instanceof NotificationsError &&
        err.code === 'EMAIL_FAILED' &&
        err.details?.logId === undefined,
    );
  });

  it('blocks historic email IDs through the Nest HTTP endpoint even with an older Portal', async () => {
    const entry = {
      id: 'old-mail',
      templateId: 'SUB_RENEWAL_FAILED',
      channel: 'email',
      status: 'failed',
    };
    const { service, fetches } = serviceOverPortal(200, {
      ok: true,
      items: [entry],
      total: 1,
      page: 1,
      pageSize: 20,
      entry,
      message: { body: 'private SMTP details' },
      timeline: [],
    });
    const module = await Test.createTestingModule({
      controllers: [BackofficeNotificationsController],
      providers: [{ provide: NOTIFICATIONS_SERVICE, useValue: service }],
    }).compile();
    const app = module.createNestApplication();
    try {
      await app.init();
      const http = request(app.getHttpServer() as App);
      const route = '/backoffice/notifications/send-log';
      const list = await http
        .get(route + '?channel=email&category=support&id=old-mail')
        .expect(200);
      const body = list.body as { items: unknown[]; total: number };
      assert.deepEqual(body.items, []);
      assert.equal(body.total, 0);
      assert.equal(list.text.includes('old-mail'), false);
      const detail = await http
        .get(route + '/old-mail?channel=email')
        .expect(404);
      assert.equal((detail.body as { code: string }).code, 'NOT_FOUND');
      assert.equal(detail.text.includes('SMTP'), false);
      for (const path of fetches) {
        const params = new URL(path).searchParams;
        assert.equal(params.get('channel'), 'in_app');
        assert.equal(params.get('category'), 'subscription');
        assert.equal(params.has('id'), false);
      }
    } finally {
      await app.close();
    }
  });

  it('passes a Portal validation_failed message through as 400 INVALID_INPUT (NTF-BO-017)', async () => {
    const message =
      'Unknown variable {{amount_due}}. Use {{renewal_amount}} instead.';
    const { service } = serviceOverPortal(400, {
      ok: false,
      code: 'validation_failed',
      error: message,
      issues: [{ field: 'en.message', message }],
    });
    await assert.rejects(
      () =>
        service.updateTemplate(employee, template.id, {
          en: { ...template.en, message: 'Payment of {{amount_due}} failed.' },
        }),
      (error: unknown) =>
        error instanceof NotificationsError &&
        error.status === 400 &&
        error.code === 'INVALID_INPUT' &&
        error.message === message &&
        Array.isArray(error.details?.issues),
    );
  });

  it('passes a Portal locked answer through as 400 TEMPLATE_LOCKED', async () => {
    const { service } = serviceOverPortal(400, {
      ok: false,
      code: 'locked',
      error: 'Subscription notifications always stay on',
    });
    await assert.rejects(
      () => service.updateTemplate(employee, template.id, { enabled: false }),
      (error: unknown) =>
        error instanceof NotificationsError &&
        error.status === 400 &&
        error.code === 'TEMPLATE_LOCKED',
    );
  });

  it('rejects an id with a path in it before any request is made', async () => {
    const { service, fetches } = serviceOverPortal(200, { ok: true });
    for (const id of ['..', 'a/b', '', 'x'.repeat(81)]) {
      for (const call of [
        () => service.updateTemplate(employee, id, { enabled: true }),
        () =>
          service.testTemplate(employee, id, {
            channel: 'email',
            language: 'en',
          }),
        () => service.patchBroadcast(employee, id, { action: 'send' }),
        () => service.broadcastDetail(id),
      ]) {
        await assert.rejects(
          call,
          (error: unknown) =>
            error instanceof NotificationsError &&
            error.status === 400 &&
            error.code === 'INVALID_INPUT',
        );
      }
    }
    await assert.rejects(() => service.sendLogDetail('..'));
    assert.deepEqual(fetches, []);
  });

  it('ignores an operator sent in the body and uses the signed-in employee', async () => {
    const { portal, calls } = fakePortal();
    const { audit } = fakeAudit();
    const service = createNotificationsService({ portal, audit });
    await service.updateTemplate(employee, template.id, {
      enabled: true,
      operator: 'mallory',
    });
    await service.createBroadcast(employee, {
      titleEn: 'Hello',
      bodyEn: 'World',
      audience: 'all',
      operator: 'mallory',
    });
    for (const write of calls.filter((call) => call.method !== 'GET'))
      assert.equal((write.body as { operator?: string }).operator, 'Jack');
  });

  it('injects the operator and records before/after for a template save', async () => {
    const { portal, calls } = fakePortal();
    const { events, audit } = fakeAudit();
    const service = createNotificationsService({ portal, audit });
    await service.updateTemplate(employee, template.id, {
      en: { ...template.en, title: 'Renewals are coming' },
      expectedUpdatedAt: template.updatedAt,
    });
    const write = calls.find((call) => call.method === 'PUT');
    assert.ok(write);
    assert.equal((write?.body as { operator?: string }).operator, 'Jack');
    assert.equal(
      (write?.body as { expectedUpdatedAt?: string }).expectedUpdatedAt,
      template.updatedAt,
    );
    assert.equal(events.length, 1);
    assert.equal(events[0].eventName, 'template_saved');
    assert.equal(events[0].actorEmployeeId, employee.employeeId);
    assert.ok(events[0].oldValue?.includes(template.en.title ?? ''));
    assert.ok(events[0].newValue?.includes('Renewals are coming'));
  });

  it('forwards independent email switches without changing the subscription lock', async () => {
    const { portal, calls } = fakePortal();
    const { events, audit } = fakeAudit();
    const service = createNotificationsService({ portal, audit });
    for (const emailEnabled of [true, false]) {
      await service.updateTemplate(employee, 'SUB_RENEWAL_SUCCESS', {
        emailEnabled,
        expectedUpdatedAt: null,
        locked: false,
      });
      assert.deepEqual(calls.at(-1)?.body, {
        emailEnabled,
        expectedUpdatedAt: null,
        operator: 'Jack',
      });
      assert.equal(events.at(-1)?.eventName, 'template_toggled');
    }
  });

  it('records a switch change as template_toggled even with expectedUpdatedAt', async () => {
    const unlocked = { ...template, locked: false };
    const { portal } = fakePortal({
      get: () =>
        Promise.resolve({ ok: true, templates: [unlocked] } as Record<
          string,
          unknown
        >),
    });
    const { events, audit } = fakeAudit();
    const service = createNotificationsService({ portal, audit });
    await service.updateTemplate(employee, template.id, {
      enabled: false,
      expectedUpdatedAt: template.updatedAt,
    });
    assert.equal(events[0].eventName, 'template_toggled');
  });

  it('sends a test with the operator email from the session, never the request', async () => {
    const { portal, calls } = fakePortal();
    const { events, audit } = fakeAudit();
    const service = createNotificationsService({ portal, audit });
    await service.testTemplate(employee, template.id, {
      channel: 'email',
      language: 'zh',
      operatorEmail: 'attacker@example.com',
    });
    const test = calls.find((call) => call.path.endsWith('/test'));
    assert.ok(test);
    assert.equal(
      (test?.body as { operatorEmail?: string }).operatorEmail,
      'jack@example.com',
    );
    assert.equal((test?.body as { operator?: string }).operator, 'Jack');
    assert.equal(events[0].eventName, 'test_sent');
  });

  it('sends a broadcast test with the on-screen content to the session operator only (NTF-BC-014)', async () => {
    const { portal, calls } = fakePortal();
    const { events, audit } = fakeAudit();
    const service = createNotificationsService({ portal, audit });
    await service.testBroadcast(employee, {
      titleEn: 'Unsaved',
      bodyEn: 'On screen',
      audience: 'paid',
      operatorEmail: 'attacker@example.com',
      operator: 'Mallory',
      extra: 'dropped',
    });
    const test = calls.find((call) => call.path === '/broadcasts/test');
    assert.equal(test?.method, 'POST');
    assert.deepEqual(test?.body, {
      titleEn: 'Unsaved',
      bodyEn: 'On screen',
      audience: 'paid',
      operatorEmail: 'jack@example.com',
      operator: 'Jack',
    });
    assert.equal(events[0].eventName, 'test_sent');
    await assert.rejects(
      service.testBroadcast(employee, {
        titleEn: 'x',
        bodyEn: 'y',
        language: 'fr',
      }),
      {
        code: 'INVALID_INPUT',
      },
    );
  });

  it('records the created broadcast identity and audience in the audit', async () => {
    const { portal } = fakePortal();
    const { events, audit } = fakeAudit();
    const service = createNotificationsService({ portal, audit });
    await service.createBroadcast(employee, {
      titleEn: 'Hello',
      bodyEn: 'Body',
      audience: 'paid',
    });
    assert.equal(events[0].eventName, 'broadcast_draft_saved');
    assert.deepEqual(JSON.parse(events[0].newValue!), {
      request: {
        titleEn: 'Hello',
        bodyEn: 'Body',
        audience: 'paid',
        operator: 'Jack',
      },
      broadcastId: 'b1',
    });
  });

  it('confirmed broadcast creation forwards its key with trusted employee identity only on create', async () => {
    const creationId = '007b4bb3-9e81-44e9-a2ff-b61c4f0f1122';
    const copy = {
      titleEn: 'Hi',
      bodyEn: 'Announcement',
      audience: 'all',
      titleZh: null,
      bodyZh: null,
      buttonText: null,
      buttonLink: null,
    };
    const writes: unknown[] = [];
    const { portal } = fakePortal({
      send: (_method, _path, body) => {
        writes.push(body);
        return Promise.resolve({
          ok: true,
          broadcast: { ...copy, id: 'b1', status: 'draft' },
        });
      },
    });
    const { audit } = fakeAudit();
    const service = createNotificationsService({ portal, audit });
    const input = { ...copy, creationId, creatorId: 'other', operator: 'fake' };
    await service.createBroadcast(employee, input);
    assert.deepEqual(writes[0], {
      ...copy,
      creationId,
      creatorId: employee.employeeId,
      operator: employee.displayName,
    });
    await service.patchBroadcast(employee, 'b1', {
      ...input,
      action: 'update',
    });
    await service.testBroadcast(employee, { ...input, language: 'en' });
    for (const write of writes.slice(1)) {
      assert.ok(!Object.hasOwn(write as object, 'creatorId'));
      assert.ok(!Object.hasOwn(write as object, 'creationId'));
    }
  });

  it('confirmed broadcast never records successful delivery for invalid Portal receipts', async () => {
    const copy = {
      titleEn: 'Title',
      bodyEn: 'Message',
      titleZh: null,
      bodyZh: null,
      buttonText: null,
      buttonLink: null,
      audience: 'paid',
    };
    const sent = { ...copy, id: 'b1', status: 'sent', recipients: 1 };
    const invalid = [
      undefined,
      { ...sent, id: 'other' },
      { ...sent, status: 'draft' },
      { ...sent, titleEn: 'Other' },
      { ...sent, audience: 'all' },
      { ...sent, buttonLink: '/wrong' },
      { ...sent, recipients: 2 },
    ];
    for (const broadcast of invalid) {
      const { portal } = fakePortal({
        send: () => Promise.resolve({ ok: true, recipients: 1, broadcast }),
      });
      const { events, audit } = fakeAudit();
      const service = createNotificationsService({ portal, audit });
      await assert.rejects(
        service.patchBroadcast(employee, 'b1', {
          ...copy,
          action: 'send_confirmed',
        }),
        (e: unknown) => e instanceof NotificationsError && e.status === 502,
      );
      assert.deepEqual(
        events.map((e) => e.result),
        ['FAILURE'],
      );
    }
  });

  it('keeps one draft and one send when committed broadcast receipts are lost', async () => {
    process.env.PORTAL_NOTIFICATIONS_BASE_URL = 'https://example.invalid';
    process.env.PORTAL_NOTIFICATIONS_TOKEN = 'fixture';
    const copy = {
      titleEn: 'Update',
      bodyEn: 'Synthetic broadcast',
      titleZh: null,
      bodyZh: null,
      buttonText: null,
      buttonLink: null,
      audience: 'paid',
    };
    const creationId = '007b4bb3-9e81-44e9-a2ff-b61c4f0f1122';
    const messages = new Map<string, string>([['unrelated', 'unchanged']]);
    const drafts = new Map<string, Record<string, unknown>>();
    const writes: Array<{ method: string; id: unknown; action: unknown }> = [];
    let sent = false;
    const portal = createPortalNotificationsClient({
      fetchImpl: (_url, init) => {
        if (init?.method === 'GET')
          return Promise.resolve(Response.json({ ok: true, all: 3, paid: 1 }));
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        if (init?.method === 'POST') {
          const key = JSON.stringify([body.creatorId, body.creationId]);
          writes.push({ method: 'POST', id: key, action: undefined });
          const previous = drafts.get(key);
          if (previous)
            return Promise.resolve(
              Response.json({ ok: true, broadcast: previous }),
            );
          drafts.set(key, { ...copy, id: 'b1', status: 'draft' });
          return Promise.reject(
            Object.assign(new Error('Draft reply lost'), { name: 'TimeoutError' }),
          );
        }
        const id = new URL(String(_url)).pathname.split('/').at(-1);
        writes.push({ method: 'PATCH', id, action: body.action });
        assert.equal(id, 'b1');
        if (!sent) {
          // Resolve the paid audience at send time, after estimates were read.
          sent = true;
          messages.set('paid-a:b1', copy.bodyEn);
          messages.set('paid-b:b1', copy.bodyEn);
          return Promise.resolve(new Response('{truncated', { status: 200 }));
        }
        return Promise.resolve(
          Response.json({
            ok: true,
            broadcast: { ...copy, id: 'b1', status: 'sent', recipients: 2 },
            recipients: 2,
          }),
        );
      },
    });
    const { audit, events } = fakeAudit();
    const service = createNotificationsService({ portal, audit });
    assert.equal((await service.audiences()).paid, 1);
    const lostCreate = service.createBroadcast(employee, { ...copy, creationId });
    await assert.rejects(lostCreate, {
      status: 504,
      code: 'BROADCAST_UNCONFIRMED',
    });
    assert.equal(writes.length, 1);
    const saved = await service.createBroadcast(employee, { ...copy, creationId });
    assert.equal((saved.broadcast as { id: string }).id, 'b1');
    const confirmation = { ...copy, action: 'send_confirmed' };
    await assert.rejects(service.patchBroadcast(employee, 'b1', confirmation), {
      status: 502,
      code: 'BROADCAST_UNCONFIRMED',
    });
    assert.equal(writes.length, 3);
    assert.equal(
      (await service.patchBroadcast(employee, 'b1', confirmation)).recipients,
      2,
    );

    assert.equal(drafts.size, 1);
    assert.deepEqual(writes[0], writes[1]);
    assert.deepEqual(writes.slice(2), [
      { method: 'PATCH', id: 'b1', action: 'send_confirmed' },
      { method: 'PATCH', id: 'b1', action: 'send_confirmed' },
    ]);
    assert.deepEqual([...messages], [
      ['unrelated', 'unchanged'],
      ['paid-a:b1', copy.bodyEn],
      ['paid-b:b1', copy.bodyEn],
    ]);
    assert.deepEqual(events.map((event) => event.result), [
      'FAILURE',
      'SUCCESS',
      'FAILURE',
      'SUCCESS',
    ]);
    for (const event of [events[0], events[2]]) {
      assert.equal(JSON.parse(event.newValue!).outcome, 'unconfirmed');
    }
    assert.equal(JSON.parse(events[3].newValue!).recipients, 2);
  });

  it('confirmed broadcast maps a withdrawn draft to a conflict with failure audit', async () => {
    const { service, events } = serviceOverPortal(409, {
      ok: false,
      code: 'not_draft',
    });
    await assert.rejects(
      service.patchBroadcast(employee, 'b1', { action: 'send_confirmed' }),
      (e: unknown) =>
        e instanceof NotificationsError &&
        e.status === 409 &&
        e.code === 'BROADCAST_NOT_DRAFT',
    );
    assert.deepEqual(
      events.map((e) => e.result),
      ['FAILURE'],
    );
  });

  it('forwards the confirmed broadcast snapshot only and audits the session operator', async () => {
    const calls: Array<{ method: string; path: string; body: unknown }> = [];
    const { portal } = fakePortal({
      send: (method, path, body) => {
        calls.push({ method, path, body });
        return Promise.resolve({
          ok: true,
          recipients: 1,
          broadcast: { ...body, id: 'b1', status: 'sent', recipients: 1 },
        });
      },
    });
    const { audit, events } = fakeAudit();
    const service = createNotificationsService({ portal, audit });
    const snapshot = {
      action: 'send_confirmed',
      titleEn: 'Title',
      bodyEn: 'Body',
      titleZh: '标题',
      bodyZh: '正文',
      buttonText: null,
      buttonLink: null,
      audience: 'paid',
    };
    await service.patchBroadcast(employee, 'b1', {
      ...snapshot,
      operator: 'untrusted',
      creationId: 'untrusted',
      creatorId: 'fake',
      recipients: 100,
    });
    assert.deepEqual(
      calls.filter((c) => c.method !== 'GET'),
      [
        {
          method: 'PATCH',
          path: '/broadcasts/b1',
          body: { ...snapshot, operator: employee.displayName },
        },
      ],
    );
    assert.equal(events.length, 1);
    assert.equal(events[0].eventName, 'broadcast_sent');
    assert.equal(events[0].action, 'notification-broadcast:b1');
    assert.equal(events[0].actorEmployeeId, employee.employeeId);
    assert.equal(events[0].result, 'SUCCESS');
  });

  it('maps a confirmed broadcast conflict, records failure and never falls back to send', async () => {
    process.env.PORTAL_NOTIFICATIONS_BASE_URL = 'https://example.invalid';
    process.env.PORTAL_NOTIFICATIONS_TOKEN = 'fixture';
    let writes = 0;
    const portal = createPortalNotificationsClient({
      fetchImpl: (_input, init) => {
        if (init?.method === 'GET')
          return Promise.resolve(Response.json({ ok: true }));
        writes++;
        return Promise.resolve(
          Response.json(
            {
              ok: false,
              code: 'broadcast_conflict',
              current: { bodyEn: 'Other draft' },
            },
            { status: 409 },
          ),
        );
      },
    });
    const { audit, events } = fakeAudit();
    const service = createNotificationsService({ portal, audit });
    await assert.rejects(
      service.patchBroadcast(employee, 'b1', {
        action: 'send_confirmed',
        titleEn: 'Hi',
        bodyEn: 'Body',
        titleZh: null,
        bodyZh: null,
        buttonText: null,
        buttonLink: null,
        audience: 'all',
      }),
      (error: unknown) =>
        error instanceof NotificationsError &&
        error.code === 'BROADCAST_CONFLICT' &&
        error.status === 409 &&
        !error.details?.current,
    );
    assert.equal(writes, 1);
    assert.equal(events.length, 1);
    assert.equal(events[0].eventName, 'broadcast_sent');
    assert.equal(events[0].result, 'FAILURE');
  });

  it('records broadcast_sent and injects the operator', async () => {
    const { portal, calls } = fakePortal();
    const { events, audit } = fakeAudit();
    const service = createNotificationsService({ portal, audit });
    await service.patchBroadcast(employee, 'b1', { action: 'send' });
    const write = calls.find((call) => call.method === 'PATCH');
    assert.deepEqual(write?.body, { action: 'send', operator: 'Jack' });
    assert.equal(events[0].eventName, 'broadcast_sent');
    assert.equal(events[0].action, 'notification-broadcast:b1');
  });

  it('serves the templates service under the notification injection token', () => {
    assert.equal(NOTIFICATIONS_SERVICE.description, 'NOTIFICATIONS_SERVICE');
  });
});

describe('notification event hooks', () => {
  it('maps a first-published course to COURSE_NEW_LAUNCH params (title/category/deep link)', () => {
    assert.deepEqual(
      courseLaunchEventParams({
        code: 'C001',
        slug: 'renaissance-in-florence',
        defaultContentLanguage: 'en-GB',
        localizations: [
          { language: 'zh-CN', title: '佛罗伦萨的文艺复兴' },
          { language: 'en-GB', title: 'The Renaissance in Florence' },
        ],
        category: {
          name: 'Art & Humanities',
          localized: {
            'en-GB': { name: 'Art & Humanities' },
            'zh-CN': { name: '艺术与人文' },
          },
        },
      }),
      {
        courseTitle: 'The Renaissance in Florence',
        categoryName: 'Art & Humanities',
        courseLink: '/en-GB/portal/courses/renaissance-in-florence',
      },
    );
  });

  it('falls back to the course code and category key when localized copy is missing', () => {
    assert.deepEqual(
      courseLaunchEventParams({
        code: 'C002',
        slug: 'no-title',
        defaultContentLanguage: null,
        localizations: [],
        category: { name: 'Society', localized: {} },
      }),
      {
        courseTitle: 'C002',
        categoryName: 'Society',
        courseLink: '/en-GB/portal/courses/no-title',
      },
    );
  });

  function detail(messages: EnquiryDetail['messages']): EnquiryDetail {
    return {
      id: 't9',
      subject: "Can't play the video in Lesson 3",
      student: {
        id: 'u1',
        name: 'Margaret',
        accountEmail: 'margaret@example.com',
        contactEmail: null,
        joinedAt: null,
        totalEnquiries: null,
        currentCourse: null,
      },
      messages,
    } as unknown as EnquiryDetail;
  }

  it('emits HELPDESK_TICKET_REPLIED only for learner-visible agent replies', () => {
    const visible = visibleReplyEventFor(
      detail([
        {
          id: 'm1',
          authorKind: 'learner',
          authorName: 'Margaret',
          body: 'Help',
          internal: false,
          attachments: [],
          createdAt: '2026-11-23T01:00:00.000Z',
        },
        {
          id: 'm2',
          authorKind: 'agent',
          authorName: 'Jack',
          body: 'Here is the fix',
          internal: false,
          attachments: [],
          createdAt: '2026-11-23T02:00:00.000Z',
        },
      ]),
    );
    assert.deepEqual(visible, {
      ticketId: 't9',
      replyId: 'm2',
      ticketSubject: "Can't play the video in Lesson 3",
      ticketLink: '/en-GB/account/my-learning/support/t9',
      email: 'margaret@example.com',
    });

    const internalOnly = visibleReplyEventFor(
      detail([
        {
          id: 'm3',
          authorKind: 'agent',
          authorName: 'Jack',
          body: 'Internal note',
          internal: true,
          attachments: [],
          createdAt: '2026-11-23T03:00:00.000Z',
        },
      ]),
    );
    assert.equal(internalOnly, null);
  });
});

describe('notification events', () => {
  const original = {
    base: process.env.PORTAL_NOTIFICATIONS_BASE_URL,
    token: process.env.PORTAL_NOTIFICATIONS_TOKEN,
  };

  afterEach(() => {
    if (original.base === undefined)
      delete process.env.PORTAL_NOTIFICATIONS_BASE_URL;
    else process.env.PORTAL_NOTIFICATIONS_BASE_URL = original.base;
    if (original.token === undefined)
      delete process.env.PORTAL_NOTIFICATIONS_TOKEN;
    else process.env.PORTAL_NOTIFICATIONS_TOKEN = original.token;
  });

  it('uses course+version and ticket+reply event keys', () => {
    assert.equal(courseLaunchEventKey('c1', 'v3'), 'course:c1:v3');
    assert.equal(ticketReplyEventKey('t9', 'm4'), 'ticket:t9:m4');
  });

  it('posts the service token and event payload', async () => {
    process.env.PORTAL_NOTIFICATIONS_BASE_URL = 'https://portal.example.com';
    process.env.PORTAL_NOTIFICATIONS_TOKEN = 'service-token';
    let seen: { url: string; init?: RequestInit } | null = null;
    const ok = await emitNotificationEvent(
      {
        eventType: 'COURSE_NEW_LAUNCH',
        eventKey: 'course:c1:v3',
        params: { course_title: 'Florence' },
      },
      {
        fetchImpl: ((url: string, init?: RequestInit) => {
          seen = { url, init };
          return Promise.resolve(new Response('{"ok":true}', { status: 200 }));
        }) as typeof fetch,
      },
    );
    assert.equal(ok, true);
    assert.equal(
      (seen as unknown as { url: string }).url,
      'https://portal.example.com/api/integration/notifications/events',
    );
    const init = (seen as unknown as { init: RequestInit }).init;
    assert.equal(
      (init.headers as Record<string, string>)['x-notifications-token'],
      'service-token',
    );
    const body = typeof init.body === 'string' ? init.body : '';
    assert.match(body, /course:c1:v3/);
  });

  it('sends the learner account email with a ticket reply event', async () => {
    process.env.PORTAL_NOTIFICATIONS_BASE_URL = 'https://portal.example.com';
    process.env.PORTAL_NOTIFICATIONS_TOKEN = 'service-token';
    const captured: { body?: Record<string, unknown> } = {};
    await notifyHelpdeskReply(
      {
        ticketId: 't9',
        replyId: 'm2',
        ticketSubject: 'Video',
        ticketLink: '/en-GB/account/my-learning/support/t9',
        email: 'margaret@example.com',
      },
      {
        fetchImpl: ((_url: string, init?: RequestInit) => {
          captured.body =
            typeof init?.body === 'string'
              ? (JSON.parse(init.body) as Record<string, unknown>)
              : undefined;
          return Promise.resolve(new Response('{"ok":true}', { status: 200 }));
        }) as typeof fetch,
      },
    );
    assert.equal(captured.body?.eventType, 'HELPDESK_TICKET_REPLIED');
    assert.equal(captured.body?.eventKey, 'ticket:t9:m2');
    assert.equal(captured.body?.email, 'margaret@example.com');
  });

  it('returns false (never throws) when notifications are not configured', async () => {
    delete process.env.PORTAL_NOTIFICATIONS_BASE_URL;
    delete process.env.PORTAL_NOTIFICATIONS_TOKEN;
    let calls = 0;
    const ok = await emitNotificationEvent(
      { eventType: 'COURSE_NEW_LAUNCH', eventKey: 'course:c1:v3' },
      {
        fetchImpl: () => {
          calls += 1;
          return Promise.resolve(new Response('{}'));
        },
      },
    );
    assert.equal(ok, false);
    assert.equal(calls, 0);
  });

  it('returns false when Portal is unreachable, so the main flow continues', async () => {
    process.env.PORTAL_NOTIFICATIONS_BASE_URL = 'https://portal.example.com';
    process.env.PORTAL_NOTIFICATIONS_TOKEN = 'service-token';
    const ok = await emitNotificationEvent(
      { eventType: 'HELPDESK_TICKET_REPLIED', eventKey: 'ticket:t9:m4' },
      {
        fetchImpl: () => Promise.reject(new Error('ECONNREFUSED')),
      },
    );
    assert.equal(ok, false);
  });
});

describe('notification broadcast timeouts', () => {
  it('allows the 20,000-recipient send more time without changing other requests', () => {
    assert.equal(
      notificationTimeoutMs('PATCH', '/broadcasts/abc', {
        action: 'send_confirmed',
      }),
      120000,
    );
    assert.equal(
      notificationTimeoutMs('PATCH', '/broadcasts/abc', { action: 'send' }),
      120000,
    );
    assert.equal(
      notificationTimeoutMs('PATCH', '/broadcasts/abc', { action: 'update' }),
      8000,
    );
    assert.equal(notificationTimeoutMs('GET', '/broadcasts', undefined), 8000);
  });
});
