import { strict as assert } from 'node:assert';
import type { INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { configureApp } from '../../common/app-setup';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transform.interceptor';
import { createPortalStudentsClient } from '../modules/students/portalStudentsClient';
import { routeAccess } from '../nest/route-access';
import { capabilityForPath } from '../../common/capabilities';
import {
  BackofficeReportingController,
  reportingPeriod,
} from '../nest/reporting.controller';

describe('reporting access and inputs', () => {
  it.each(['students', 'course-views', 'orders'])(
    'requires Reporting VIEW and its capability for %s',
    (report) => {
      const endpoint = `/api/reporting/${report}`;
      for (const method of ['GET', 'HEAD']) {
        assert.deepEqual(routeAccess(method, endpoint), {
          kind: 'menu',
          menus: ['reporting'],
          action: 'VIEW',
        });
      }
      assert.deepEqual(capabilityForPath(endpoint), ['reporting']);
    },
  );
  it('forwards the Portal student report, including optional Hong Kong today data', async () => {
    const env = jest.replaceProperty(process, 'env', {
      ...process.env,
      PORTAL_STUDENTS_BASE_URL: 'https://portal.invalid',
      PORTAL_STUDENTS_TOKEN: 'test-token',
    });
    const fetch = jest.spyOn(globalThis, 'fetch');
    const controller = new BackofficeReportingController();
    const history = { endDate: '2026-12-10', newRegistrations: 12, daily: [] };
    try {
      for (const data of [
        history,
        { ...history, todayDate: '2026-12-11', todayRegistrations: 0 },
        { ...history, todayDate: '2026-12-11', todayRegistrations: null },
      ]) {
        fetch.mockResolvedValueOnce(Response.json(data));
        assert.deepEqual(await controller.students('7', 'observed'), data);
        assert.equal(
          fetch.mock.lastCall?.[0],
          'https://portal.invalid/api/integration/reporting/students?period=7&coverage=observed',
        );
      }
    } finally {
      fetch.mockRestore();
      env.restore();
    }
  });
  it('only accepts the three completed-day periods', () => {
    assert.equal(reportingPeriod(undefined), '7');
    assert.equal(reportingPeriod('30'), '30');
    assert.throws(() => reportingPeriod('2'));
  });
});

describe('Portal report boundary', () => {
  afterEach(() => jest.restoreAllMocks());

  it('isolates reporting failures from student management and never forwards provider detail', async () => {
    jest.replaceProperty(process, 'env', {
      ...process.env,
      PORTAL_STUDENTS_BASE_URL: 'https://portal.invalid',
      PORTAL_STUDENTS_TOKEN: 'test-token',
    });
    const fetch = jest.spyOn(globalThis, 'fetch');
    const controller = new BackofficeReportingController();
    for (const [code, status, expected] of [
      ['analytics_unavailable', 503, 'ANALYTICS_UNAVAILABLE'],
      ['orders_unavailable', 503, 'ORDERS_UNAVAILABLE'],
      ['not_found', 502, 'REPORTING_UNAVAILABLE'],
      ['invalid_token', 503, 'REPORTING_ACCESS_DENIED'],
      ['email_taken', 502, 'REPORTING_UNAVAILABLE'],
      ['constructor', 502, 'REPORTING_UNAVAILABLE'],
    ] as const) {
      fetch.mockResolvedValueOnce(
        Response.json({ code, detail: 'private data' }, { status: 503 }),
      );
      await expect(controller.orders('7', 'usd')).rejects.toMatchObject({
        status,
        response: {
          code: expected,
          message: 'Report unavailable',
        },
      });
    }
    expect(fetch).toHaveBeenCalledWith(
      'https://portal.invalid/api/integration/reporting/orders?period=7&currency=USD',
      expect.objectContaining({ method: 'GET', redirect: 'error' }),
    );
  });

  it('rechecks configuration and distinguishes timeout from malformed success', async () => {
    jest.replaceProperty(process, 'env', {
      ...process.env,
      PORTAL_STUDENTS_BASE_URL: 'https://portal.invalid',
      PORTAL_STUDENTS_TOKEN: '',
      PORTAL_HELPDESK_TOKEN: '',
    });
    const fetch = jest.spyOn(globalThis, 'fetch');
    const controller = new BackofficeReportingController();
    await expect(controller.students()).rejects.toMatchObject({
      status: 503,
      response: { code: 'REPORTING_NOT_CONNECTED' },
    });
    expect(fetch).not.toHaveBeenCalled();
    process.env.PORTAL_STUDENTS_TOKEN = 'test-token';
    fetch.mockRejectedValueOnce(
      Object.assign(new Error(), { name: 'TimeoutError' }),
    );
    await expect(controller.courseViews()).rejects.toMatchObject({
      status: 504,
      response: { code: 'REPORTING_TIMEOUT' },
    });
    fetch.mockResolvedValueOnce(Response.json([]));
    await expect(controller.students()).rejects.toMatchObject({
      status: 502,
      response: { code: 'REPORTING_INVALID_RESPONSE' },
    });
  });
});

describe('Reporting HTTP envelopes', () => {
  let app: INestApplication<App>;
  const path = '/api/reporting/course-views?period=30&coverage=observed';
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [BackofficeReportingController],
      providers: [
        { provide: APP_FILTER, useClass: AllExceptionsFilter },
        { provide: APP_INTERCEPTOR, useClass: TransformInterceptor },
      ],
    }).compile();
    app = module.createNestApplication({ logger: false });
    configureApp(app);
    await app.init();
  });
  afterAll(async () => app.close());
  beforeEach(() => {
    jest.replaceProperty(process, 'env', {
      ...process.env,
      PORTAL_STUDENTS_BASE_URL: 'https://portal.invalid',
      PORTAL_STUDENTS_TOKEN: 'test-token',
    });
  });
  afterEach(() => jest.restoreAllMocks());

  it.each(['students', 'course-views'])(
    'forwards through-today only with observed coverage for %s',
    async (report) => {
      const fetch = jest
        .spyOn(globalThis, 'fetch')
        .mockImplementation(() =>
          Promise.resolve(Response.json({ daily: [] })),
        );
      for (const query of [
        'period=7',
        'period=30&coverage=observed',
        'period=1&coverage=observed&window=through-today',
        'period=7&coverage=observed&window=through-today',
        'period=30&coverage=observed&window=through-today',
      ]) {
        await request(app.getHttpServer())
          .get(`/api/reporting/${report}?${query}`)
          .expect(200);
        expect(fetch.mock.lastCall?.[0]).toBe(
          `https://portal.invalid/api/integration/reporting/${report}?${query}`,
        );
      }
      fetch.mockClear();
      for (const query of [
        'window=through-today',
        'coverage=observed&window=',
        'coverage=observed&window=unknown',
        'coverage=strict&window=through-today',
        'coverage=observed&coverage=observed&window=through-today',
        'coverage=observed&window=through-today&window=through-today',
      ]) {
        await request(app.getHttpServer())
          .get(`/api/reporting/${report}?${query}`)
          .expect(400);
      }
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it('keeps the Hong Kong order window, recorded cents and unknown net only in their own fields', async () => {
    const report = {
      period: 1,
      startDate: '2026-12-03',
      endDate: '2026-12-03',
      timeZone: 'Asia/Hong_Kong',
      currency: 'USD',
      currencies: ['USD'],
      scope: 'order_records',
      recordedOrders: 2,
      recordedAmountMinor: 13800,
      undatedOrders: 0,
      paidOrders: null,
      netCollectedMinor: null,
      daily: [
        { date: '2026-12-03', recordedOrders: 2, paidOrders: null, netCollectedMinor: null },
      ],
    };
    const fetch = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json(report));
    const response = await request(app.getHttpServer())
      .get('/api/reporting/orders?period=1&currency=usd')
      .expect(200)
      .expect('Cache-Control', 'private, no-store');
    expect(response.body).toMatchObject({ data: report, success: true, error: null });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(
      'https://portal.invalid/api/integration/reporting/orders?period=1&currency=USD',
      expect.objectContaining({ method: 'GET' }),
    );
  });

  it('preserves existing student management body-error behavior', async () => {
    const stalled = new Response();
    jest
      .spyOn(stalled, 'text')
      .mockRejectedValueOnce(new DOMException('deadline', 'AbortError'));
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(stalled);
    await expect(
      createPortalStudentsClient().get('/students'),
    ).rejects.toMatchObject({
      status: 502,
      code: 'STUDENTS_UNAVAILABLE',
    });
  });

  function failure(status: number, code: string) {
    return request(app.getHttpServer())
      .get(path)
      .expect(status)
      .expect({
        success: false,
        data: null,
        error: { code, message: 'Report unavailable' },
      });
  }

  it.each([
    ['analytics_query_timeout', 'ANALYTICS_QUERY_TIMEOUT'],
    ['analytics_query_failed', 'ANALYTICS_QUERY_FAILED'],
    ['analytics_invalid_result', 'ANALYTICS_INVALID_RESULT'],
    ['analytics_coverage_incomplete', 'ANALYTICS_COVERAGE_INCOMPLETE'],
    ['reporting_sources_failed', 'REPORTING_SOURCES_FAILED'],
    ['integration_disabled', 'REPORTING_ACCESS_DENIED'],
    ['students_unavailable', 'STUDENTS_UNAVAILABLE'],
  ])('only exposes the public code for %s', async (code, expected) => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        Response.json(
          { code, message: 'internal message', detail: 'private data' },
          { status: 503 },
        ),
      );
    await failure(503, expected);
  });

  it.each([
    [504, 504, 'REPORTING_TIMEOUT'],
    [401, 503, 'REPORTING_ACCESS_DENIED'],
    [403, 503, 'REPORTING_ACCESS_DENIED'],
    [500, 502, 'REPORTING_UNAVAILABLE'],
    [200, 502, 'REPORTING_INVALID_RESPONSE'],
  ] as const)(
    'handles non-JSON gateway status %d',
    async (upstream, status, code) => {
      jest
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(
          new Response('private gateway error', { status: upstream }),
        );
      await failure(status, code);
    },
  );

  it('distinguishes body timeout, connection failure and malformed success', async () => {
    const stalled = new Response();
    jest
      .spyOn(stalled, 'text')
      .mockRejectedValueOnce(
        new DOMException('internal deadline', 'AbortError'),
      );
    const fetch = jest.spyOn(globalThis, 'fetch');
    fetch.mockResolvedValueOnce(stalled);
    await failure(504, 'REPORTING_TIMEOUT');
    fetch.mockRejectedValueOnce(new TypeError('internal hostname'));
    await failure(502, 'REPORTING_UNREACHABLE');
    fetch.mockResolvedValueOnce(Response.json({ detail: 'private data' }));
    await failure(502, 'REPORTING_INVALID_RESPONSE');
  });

  it('preserves coverage facts and optional diagnostics on success', async () => {
    const data = {
      coverageStatus: 'unavailable',
      coverageReason: 'ANALYTICS_NO_VERIFIED_DATA',
      totalViews: null,
      daily: [{ date: '2026-12-16', views: null }],
      courses: [],
    };
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(data));
    const response = await request(app.getHttpServer()).get(path).expect(200);
    expect(response.body).toMatchObject({ data, success: true, error: null });
  });
});
