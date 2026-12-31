import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import type { Server } from 'node:http';
import request from 'supertest';

import { configureApp } from '../../common/app-setup';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transform.interceptor';
import { PrismaService } from '../../prisma/prisma.service';
import {
  EMPLOYEE_ROLES,
  type EmployeeRole,
  type SessionEmployee,
} from '../contracts/employee';
import { resolveSession } from '../modules/user-authentication/services/session';
import { BackofficeAccessGuard } from '../nest/backoffice-access.guard';
import { BackofficeOrdersController } from '../nest/orders.controller';
import { PortalOrdersClient } from '../modules/orders/portalOrdersClient';

/**
 * 守卫层证明（owner 2026-11-20）：
 * - 角色矩阵给基线，账号开关可加可减；
 * - 课程动作 import / export / publish / edit / view 各自独立；
 *   create / delete 没有账号开关，只由角色矩阵控制（旧词表 grant 读取时忽略）；
 * - 环境能力（ADMIN_CAPABILITIES）永远优先于账号开关；
 * - /api/admin/employees/** 归 accounts：默认 Admin-only，账号级开关可移除或降到只读。
 *
 * 会话与 grants 仓储都 mock 掉，不连数据库；这不是纯函数测试，走的是真实 Nest 管道与守卫。
 */
jest.mock('../modules/user-authentication/services/session', () => ({
  resolveSession: jest.fn(),
}));

// 每个用例都要启动一次真实 Nest 管道；并行跑全量单测时 5s 默认超时会被 CPU 竞争打穿。
jest.setTimeout(30_000);

const mockGrantMaps = new Map<string, Map<string, boolean>>();
const findCourseCategories = jest.fn();
jest.mock('../repositories/featureGrantRepository', () => ({
  mapForEmployee: jest.fn((employeeId: string) =>
    Promise.resolve(
      mockGrantMaps.get(employeeId) ?? new Map<string, boolean>(),
    ),
  ),
}));

@Controller()
class FakeBackofficeController {
  @Get('backoffice/courses') listCourses() {
    return { ok: true };
  }
  @Post('backoffice/courses')
  @HttpCode(200)
  createCourse() {
    return { ok: true };
  }
  @Put('backoffice/courses/:id')
  @HttpCode(200)
  editCourse() {
    return { ok: true };
  }
  @Delete('backoffice/courses/:id')
  @HttpCode(200)
  deleteCourse() {
    return { ok: true };
  }
  @Post('backoffice/courses/:id/publish')
  @HttpCode(200)
  publishCourse() {
    return { ok: true };
  }
  @Post('backoffice/courses/:id/import')
  @HttpCode(200)
  importCourse() {
    return { ok: true };
  }
  @Post('backoffice/courses/import')
  @HttpCode(200)
  importWholeCourse() {
    return { ok: true };
  }
  @Post('backoffice/courses/:id/export')
  @HttpCode(200)
  exportCourse() {
    return { ok: true };
  }
  @Get('backoffice/operations/popular-courses') operations() {
    return { ok: true };
  }
  @Get('courses') listKnowledgeCourses() {
    return { ok: true };
  }
  @Get('helpdesk/tickets') tickets() {
    return { ok: true };
  }
  @Get('admin/employees') listEmployees() {
    return { ok: true };
  }
  @Patch('admin/employees/:id') updateEmployee() {
    return { ok: true };
  }
  @Get('admin/employees/:id/features') readFeatures() {
    return { ok: true };
  }
  @Put('admin/employees/:id/features')
  @HttpCode(200)
  saveFeatures() {
    return { ok: true };
  }
}

function employeeFor(role: EmployeeRole): SessionEmployee {
  return {
    employeeId: `emp-${role}`,
    loginEmail: `${role.toLowerCase()}@example.com`,
    role,
    displayName: role.toLowerCase(),
    accountStatus: 'ACTIVE',
    emailVerification: 'VERIFIED',
    displayStatus: 'Active',
    isBootstrapAdmin: false,
  };
}

function grant(role: EmployeeRole, entries: Array<[string, boolean]>): void {
  mockGrantMaps.set(`emp-${role}`, new Map(entries));
}

async function createApp(
  rawCapabilities: string | undefined,
  includePrisma = true,
): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({
    controllers: [FakeBackofficeController, BackofficeOrdersController],
    providers: [
      PortalOrdersClient,
      ...(includePrisma
        ? [
            {
              provide: PrismaService,
              useValue: {
                courseCatalogueEntry: { findMany: findCourseCategories },
              },
            },
          ]
        : []),
      {
        provide: ConfigService,
        useValue: {
          get: (key: string) =>
            key === 'ADMIN_CAPABILITIES' ? rawCapabilities : process.env[key],
        },
      },
      { provide: APP_GUARD, useClass: BackofficeAccessGuard },
      { provide: APP_FILTER, useClass: AllExceptionsFilter },
      { provide: APP_INTERCEPTOR, useClass: TransformInterceptor },
    ],
  }).compile();
  const app = moduleRef.createNestApplication({ logger: false });
  configureApp(app);
  await app.init();
  return app;
}

describe('BackofficeAccessGuard: account feature grants', () => {
  let app: INestApplication | undefined;

  beforeEach(() => {
    mockGrantMaps.clear();
    findCourseCategories.mockReset();
    findCourseCategories.mockResolvedValue([]);
    (resolveSession as jest.Mock).mockImplementation((token?: string) =>
      Promise.resolve(
        token && (EMPLOYEE_ROLES as readonly string[]).includes(token)
          ? employeeFor(token as EmployeeRole)
          : null,
      ),
    );
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
    jest.restoreAllMocks();
  });

  const server = (): Server => app!.getHttpServer() as Server;
  const as = (role: EmployeeRole) => `lgbo_session=${role}`;

  it('allows order viewing and Stripe receipts to readers, and binds confirmation to the authenticated editor', async () => {
    app = await createApp(undefined);
    jest.replaceProperty(process, 'env', {
      ...process.env,
      PORTAL_ORDERS_BASE_URL: 'http://portal.example.test',
      PORTAL_ORDERS_TOKEN: 'order-transport-test-token',
    });
    const portalFetch = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation((input) => {
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        return Promise.resolve(
          Response.json(
            url.endsWith('/receipt')
              ? { url: 'https://invoice.stripe.com/i/test' }
              : { ok: true },
          ),
        );
      });
    await request(server()).get('/api/orders').expect(401);
    await request(server())
      .get('/api/orders?search=order&status=paid&dateBasis=attempt')
      .set('Cookie', as('COURSE_CREATOR'))
      .expect(200);
    const [listUrl, listInit] = portalFetch.mock.calls.at(-1)!;
    expect(listUrl).toBe(
      'http://portal.example.test/api/integration/orders?search=order&status=paid&dateBasis=attempt',
    );
    expect(listInit?.method).toBe('GET');
    expect(new Headers(listInit?.headers).get('authorization')).toBe(
      'Bearer order-transport-test-token',
    );
    await request(server())
      .get('/api/orders/order-test/receipt')
      .set('Cookie', as('COURSE_CREATOR'))
      .expect(302)
      .expect('Location', 'https://invoice.stripe.com/i/test');
    await request(server())
      .post('/api/orders/order-test/confirm-refund')
      .set('Cookie', as('COURSE_CREATOR'))
      .expect(403);
    expect(portalFetch).toHaveBeenCalledTimes(2);
    await request(server())
      .post('/api/orders/order-test/sync')
      .set('Cookie', as('COURSE_CREATOR'))
      .expect(403);
    expect(portalFetch).toHaveBeenCalledTimes(2);
    portalFetch.mockResolvedValueOnce(
      Response.json({ state: 'queued' }, { status: 202 }),
    );
    await request(server())
      .post('/api/orders/order-test/sync')
      .set('Cookie', as('ADMIN'))
      .send({ operatorId: 'forged', status: 'paid' })
      .expect(202);
    expect(portalFetch).toHaveBeenLastCalledWith(
      'http://portal.example.test/api/integration/orders/order-test/sync',
      expect.objectContaining({
        method: 'POST',
        body: '{"operatorId":"emp-ADMIN"}',
      }),
    );
    // A malformed success cannot be reported to the employee as a queued job.
    await request(server())
      .post('/api/orders/order-test/sync')
      .set('Cookie', as('ADMIN'))
      .expect(502);
    for (const [code, status] of [
      ['order_not_found', 404],
      ['sync_conflict', 409],
      ['sync_rate_limited', 429],
      ['orders_unavailable', 503],
    ] as const) {
      portalFetch.mockResolvedValueOnce(Response.json({ code }, { status }));
      await request(server())
        .post('/api/orders/order-test/sync')
        .set('Cookie', as('ADMIN'))
        .expect(status);
    }
    for (const suffix of [
      '?version=2&orderStatus=pending&orderType=upgrade&syncStatus=retry&issuesOnly=true&dateBasis=created',
      '/order-test?version=2',
      '/reconciliation/issues?page=2&pageSize=10',
    ]) {
      await request(server())
        .get('/api/orders' + suffix + '&operatorId=forged')
        .set('Cookie', as('COURSE_CREATOR'))
        .expect(200);
      expect(portalFetch).toHaveBeenLastCalledWith(
        'http://portal.example.test/api/integration/orders' + suffix,
        expect.objectContaining({ method: 'GET' }),
      );
    }
    await request(server())
      .post('/api/orders/order-test/refund-preview')
      .set('Cookie', as('COURSE_CREATOR'))
      .expect(403);
    await request(server())
      .post('/api/orders/order-test/refund-preview')
      .set('Cookie', as('ADMIN'))
      .send({ operatorId: 'forged' })
      .expect(200);
    expect(portalFetch).toHaveBeenLastCalledWith(
      'http://portal.example.test/api/integration/orders/order-test/refund-preview',
      expect.objectContaining({ body: '{"operatorId":"emp-ADMIN"}' }),
    );
    const revision = 'a'.repeat(64);
    await request(server())
      .post('/api/orders/order-test/confirm-refund')
      .set('Cookie', as('ADMIN'))
      .send({ operatorId: 'forged', revision })
      .expect(200);
    expect(portalFetch).toHaveBeenLastCalledWith(
      'http://portal.example.test/api/integration/orders/order-test/confirm-refund',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ operatorId: 'emp-ADMIN', revision }),
      }),
    );
  });

  it('requires an order editor, a valid review revision and the matching order for historical payment decisions', async () => {
    app = await createApp(undefined);
    jest.replaceProperty(process, 'env', {
      ...process.env,
      PORTAL_ORDERS_BASE_URL: 'http://portal.example.test',
      PORTAL_ORDERS_TOKEN: 'order-transport-test-token',
    });
    const portal = jest
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('Unexpected Portal request'));
    const url = '/api/orders/order-test/resolve-payment';
    const revision = 'b'.repeat(64);
    const action = 'accept_historical';
    await request(server()).post(url).send({ action, revision }).expect(401);
    await request(server())
      .post(url)
      .set('Cookie', as('COURSE_CREATOR'))
      .send({ action, revision })
      .expect(403);
    for (const invalid of [
      { action: 'charge', revision },
      { action, revision: 'stale' },
      { action, revision: [revision] },
    ]) {
      await request(server())
        .post(url)
        .set('Cookie', as('ADMIN'))
        .send(invalid)
        .expect(400);
    }
    expect(portal).not.toHaveBeenCalled();
    for (const decision of [action, 'verify_refund']) {
      const evidence =
        decision === action
          ? { historicalPaymentAcceptedAt: '2026-12-29T08:15:00Z' }
          : { orderStatus: 'refunded' };
      portal.mockResolvedValueOnce(
        Response.json({ order: { id: 'order-test', ...evidence } }),
      );
      await request(server())
        .post(url)
        .set('Cookie', as('ADMIN'))
        .send({ action: decision, revision, operatorId: 'forged', amount: 0 })
        .expect(200);
      expect(portal).toHaveBeenLastCalledWith(
        'http://portal.example.test/api/integration/orders/order-test/resolve-payment',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            operatorId: 'emp-ADMIN',
            revision,
            action: decision,
          }),
        }),
      );
    }
    for (const order of [
      { id: 'other', historicalPaymentAcceptedAt: '2026-12-29T08:15:00Z' },
      { id: 'order-test' },
      { id: 'order-test', historicalPaymentAcceptedAt: 'invalid' },
    ]) {
      portal.mockResolvedValueOnce(Response.json({ order }));
      await request(server())
        .post(url)
        .set('Cookie', as('ADMIN'))
        .send({ action, revision })
        .expect(502);
    }
    portal.mockResolvedValueOnce(
      Response.json({ code: 'sync_conflict' }, { status: 409 }),
    );
    await request(server())
      .post(url)
      .set('Cookie', as('ADMIN'))
      .send({ action, revision })
      .expect(409);
  });

  it('returns the approved course categories to order readers without course access', async () => {
    app = await createApp(undefined);
    grant('COURSE_CREATOR', [['course.view', false]]);
    findCourseCategories.mockResolvedValue(
      [
        'Science',
        'Chinese Humanities',
        'European Humanities',
        'Society',
        'Additional category',
      ].map((name, index) => ({ id: String(index), name })),
    );
    jest.replaceProperty(process, 'env', {
      ...process.env,
      PORTAL_ORDERS_BASE_URL: 'http://portal.example.test',
      PORTAL_ORDERS_TOKEN: 'order-transport-test-token',
    });
    jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() =>
        Promise.resolve(
          Response.json({ items: [], total: 0, page: 1, pageSize: 10 }),
        ),
      );
    const cookie = as('COURSE_CREATOR');
    await request(server())
      .get('/api/backoffice/courses')
      .set('Cookie', cookie)
      .expect(403);
    const response = await request(server())
      .get('/api/orders')
      .set('Cookie', cookie)
      .expect(200);
    expect(response.body as unknown).toMatchObject({
      data: {
        categories: [
          { id: 'category:Science', name: 'Science' },
          { id: 'category:Chinese Humanities', name: 'Chinese Humanities' },
          { id: 'category:European Humanities', name: 'European Humanities' },
          { id: 'category:Society', name: 'Society' },
        ],
      },
    });
    expect(findCourseCategories).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { parentId: null, status: 'ACTIVE' },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      }),
    );
    findCourseCategories.mockRejectedValueOnce(new Error('unavailable'));
    const degraded = await request(server())
      .get('/api/orders')
      .set('Cookie', cookie)
      .expect(200);
    expect(degraded.body as unknown).toMatchObject({
      data: { categories: null, items: [] },
    });
  });

  it('lists orders when no course catalogue provider is registered', async () => {
    app = await createApp(undefined, false);
    jest.replaceProperty(process, 'env', {
      ...process.env,
      PORTAL_ORDERS_BASE_URL: 'http://portal.example.test',
      PORTAL_ORDERS_TOKEN: 'order-transport-test-token',
    });
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(Response.json({ items: [{ id: 'order-example' }] }));
    await request(server())
      .get('/api/orders')
      .set('Cookie', as('COURSE_CREATOR'))
      .expect(200)
      .expect(({ body }) => {
        expect(body as unknown).toMatchObject({
          data: { items: [{ id: 'order-example' }], categories: null },
        });
      });
  });

  async function expectStatus(
    role: EmployeeRole,
    method: 'get' | 'post' | 'put' | 'patch' | 'delete',
    path: string,
    status: number,
  ): Promise<void> {
    const response = await request(server())
      [method](path)
      .set('Cookie', as(role));
    if (response.status !== status) {
      throw new Error(
        `${method.toUpperCase()} ${path} as ${role}: expected ${status}, got ${response.status} ${JSON.stringify(response.body)}`,
      );
    }
  }

  it('inherits the role matrix when no account switch exists', async () => {
    app = await createApp(undefined);
    await expectStatus(
      'ADMIN',
      'post',
      '/api/backoffice/courses/c1/publish',
      200,
    );
    await expectStatus(
      'GRAPHIC_DESIGNER',
      'put',
      '/api/backoffice/courses/c1',
      200,
    );
    for (const path of [
      '/api/backoffice/courses',
      '/api/backoffice/courses/c1/publish',
      '/api/backoffice/courses/c1/import',
      '/api/backoffice/courses/c1/export',
    ]) {
      await expectStatus('GRAPHIC_DESIGNER', 'post', path, 403);
    }
    await expectStatus('COURSE_CREATOR', 'get', '/api/backoffice/courses', 200);
    await expectStatus(
      'COURSE_CREATOR',
      'put',
      '/api/backoffice/courses/c1',
      403,
    );
  });

  it('opens import, export, publish and edit independently', async () => {
    app = await createApp(undefined);
    grant('GRAPHIC_DESIGNER', [['course.import', true]]);
    await expectStatus(
      'GRAPHIC_DESIGNER',
      'post',
      '/api/backoffice/courses/c1/import',
      200,
    );
    await expectStatus(
      'GRAPHIC_DESIGNER',
      'post',
      '/api/backoffice/courses/c1/export',
      403,
    );
    await expectStatus(
      'GRAPHIC_DESIGNER',
      'post',
      '/api/backoffice/courses/c1/publish',
      403,
    );

    grant('COURSE_CREATOR', [['course.export', true]]);
    await expectStatus(
      'COURSE_CREATOR',
      'post',
      '/api/backoffice/courses/c1/export',
      200,
    );
    await expectStatus(
      'COURSE_CREATOR',
      'post',
      '/api/backoffice/courses/c1/import',
      403,
    );

    grant('COURSE_CREATOR', [['course.edit', true]]);
    await expectStatus(
      'COURSE_CREATOR',
      'put',
      '/api/backoffice/courses/c1',
      200,
    );

    grant('GRAPHIC_DESIGNER', [['course.publish', true]]);
    await expectStatus(
      'GRAPHIC_DESIGNER',
      'post',
      '/api/backoffice/courses/c1/publish',
      200,
    );
    await expectStatus(
      'GRAPHIC_DESIGNER',
      'post',
      '/api/backoffice/courses',
      403,
    );

    // 新建/删除不再有账号级开关（permissions.md：新建/删除只由角色矩阵控制）。
    // 存量 grant 行（旧词表）读取时按未知 key 忽略：既不能给 View/Edit 放行，也不能收回 Full。
    grant('COURSE_CREATOR', [['course.create', true]]);
    await expectStatus(
      'COURSE_CREATOR',
      'post',
      '/api/backoffice/courses',
      403,
    );

    await expectStatus('ADMIN', 'delete', '/api/backoffice/courses/c1', 200);
    grant('ADMIN', [['course.delete', false]]);
    await expectStatus('ADMIN', 'delete', '/api/backoffice/courses/c1', 200);
    grant('GRAPHIC_DESIGNER', [['course.delete', true]]);
    await expectStatus(
      'GRAPHIC_DESIGNER',
      'delete',
      '/api/backoffice/courses/c1',
      403,
    );
    await expectStatus(
      'OPERATION_ADMIN',
      'delete',
      '/api/backoffice/courses/c1',
      200,
    );
  });

  it('lets a denied action switch tighten even an Admin', async () => {
    app = await createApp(undefined);
    grant('ADMIN', [['course.publish', false]]);
    await expectStatus(
      'ADMIN',
      'post',
      '/api/backoffice/courses/c1/publish',
      403,
    );
    await expectStatus('ADMIN', 'put', '/api/backoffice/courses/c1', 200);

    grant('ADMIN', [
      ['module.course', false],
      ['course.publish', true],
    ]);
    await expectStatus('ADMIN', 'get', '/api/backoffice/courses', 403);
    await expectStatus(
      'ADMIN',
      'post',
      '/api/backoffice/courses/c1/publish',
      403,
    );
  });

  it('lets an allowed module switch lift a role NONE to VIEW, and no further', async () => {
    app = await createApp(undefined);
    await expectStatus('OPERATION_ADMIN', 'get', '/api/courses', 403);
    grant('OPERATION_ADMIN', [['module.knowledge', true]]);
    await expectStatus('OPERATION_ADMIN', 'get', '/api/courses', 200);
  });

  it('keeps the operations switch independent from Course content', async () => {
    app = await createApp(undefined);
    grant('ADMIN', [['module.operations', false]]);
    await expectStatus(
      'ADMIN',
      'get',
      '/api/backoffice/operations/popular-courses',
      403,
    );
    await expectStatus('ADMIN', 'get', '/api/backoffice/courses', 200);
    grant('ADMIN', [['module.operations', true]]);
    await expectStatus(
      'ADMIN',
      'get',
      '/api/backoffice/operations/popular-courses',
      200,
    );
  });

  it('environment capability always beats an allowed account switch', async () => {
    app = await createApp('course');
    grant('ADMIN', [['module.helpdesk', true]]);
    await expectStatus('ADMIN', 'get', '/api/helpdesk/tickets', 403);
    await expectStatus('ADMIN', 'get', '/api/backoffice/courses', 200);
    await expectStatus(
      'ADMIN',
      'get',
      '/api/backoffice/operations/popular-courses',
      403,
    );
  });

  it('keeps employee accounts Admin-only by default', async () => {
    app = await createApp(undefined);
    await expectStatus('FINANCE', 'get', '/api/admin/employees', 403);
    await expectStatus('FINANCE', 'patch', '/api/admin/employees/e1', 403);
    await expectStatus('ADMIN', 'get', '/api/admin/employees', 200);
    await expectStatus('ADMIN', 'patch', '/api/admin/employees/e1', 200);
    await expectStatus('ADMIN', 'get', '/api/admin/employees/e1/features', 200);
    await expectStatus('ADMIN', 'put', '/api/admin/employees/e1/features', 200);
  });

  it('accounts grants cannot widen account management beyond Admin (PRD §3.3)', async () => {
    app = await createApp(undefined);
    grant('FINANCE', [['module.accounts', true]]);
    // 账号开关只能收紧，不能把员工账号管理授给非 Admin
    await expectStatus('FINANCE', 'get', '/api/admin/employees', 403);
    await expectStatus('FINANCE', 'patch', '/api/admin/employees/e1', 403);
    await expectStatus(
      'FINANCE',
      'get',
      '/api/admin/employees/e1/features',
      403,
    );
    await expectStatus(
      'FINANCE',
      'put',
      '/api/admin/employees/e1/features',
      403,
    );
  });

  it('an accounts denial removes account management from an Admin', async () => {
    app = await createApp(undefined);
    grant('ADMIN', [['module.accounts', false]]);
    await expectStatus('ADMIN', 'get', '/api/admin/employees', 403);
    await expectStatus('ADMIN', 'get', '/api/admin/employees/e1/features', 403);
    await expectStatus('ADMIN', 'put', '/api/admin/employees/e1/features', 403);
  });

  it('accounts capability is enforced by the environment too', async () => {
    app = await createApp('course,accounts');
    await expectStatus('ADMIN', 'get', '/api/admin/employees', 200);
    await app?.close();
    app = await createApp('course');
    await expectStatus('ADMIN', 'get', '/api/admin/employees', 403);
  });

  it('rejects signed-out calls before any feature decision', async () => {
    app = await createApp(undefined);
    await request(server()).get('/api/backoffice/courses').expect(401);
    await request(server()).get('/api/admin/employees').expect(401);
  });
});
