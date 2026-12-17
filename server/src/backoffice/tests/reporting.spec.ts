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
  it('requires Reporting VIEW for every read and is governed by its capability', () => {
    assert.deepEqual(routeAccess('GET', '/api/reporting/students'), {
      kind: 'menu',
      menus: ['reporting'],
      action: 'VIEW',
    });
    assert.deepEqual(capabilityForPath('/api/reporting/students'), [
      'reporting',
    ]);
  });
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
      ['order_evidence_unsupported', 502, 'ORDER_EVIDENCE_UNSUPPORTED'],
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
      'https://portal.invalid/api/integration/reporting/orders?period=7&currency=USD&evidence=verified',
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

  const orderReport = {
    scope: 'order_records',
    period: 1,
    currency: 'USD',
    currencies: ['USD'],
    window: 'through-today',
    asOf: '2026-12-17T04:05:06.000Z',
    timeZone: 'Asia/Hong_Kong',
    todayDate: '2026-12-17',
    startDate: '2026-12-17',
    endDate: '2026-12-17',
    recordedOrders: 1,
    recordedAmountMinor: 3900,
    undatedOrders: 3,
    paidOrders: null,
    netCollectedMinor: null,
    daily: [
      {
        date: '2026-12-17',
        recordedOrders: 1,
        paidOrders: null,
        netCollectedMinor: null,
      },
    ],
    evidence: {
      mode: 'test',
      unverifiedOrders: 2,
      otherModeOrders: 1,
      demoOrders: 4,
    },
  };

  it('requests verified orders, preserves the legacy completed period and sends only aggregate fields', async () => {
    const fetch = jest.spyOn(globalThis, 'fetch');
    const path = '/api/reporting/orders?period=1';
    const upstream =
      'https://portal.invalid/api/integration/reporting/orders?period=1';
    const legacy = {
      ...orderReport,
      asOf: undefined,
      todayDate: undefined,
      window: 'completed',
      evidence: { ...orderReport.evidence, unverifiedOrders: 0 },
    };
    fetch.mockResolvedValueOnce(Response.json(legacy));
    const first = await request(app.getHttpServer()).get(path).expect(200);
    expect(first.body).toMatchObject({
      data: {
        window: 'completed',
        evidence: { invalidOrders: 0, undatedDemoOrders: 0 },
      },
    });
    expect(first.body).not.toHaveProperty('data.todayDate');
    expect(first.body).not.toHaveProperty('data.asOf');
    expect(fetch.mock.lastCall?.[0]).toBe(upstream + '&evidence=verified');
    fetch.mockResolvedValueOnce(
      Response.json({
        ...orderReport,
        privateKey: 'secret',
        evidence: { ...orderReport.evidence, signature: 'secret' },
        daily: [{ ...orderReport.daily[0], orderId: 'secret' }],
      }),
    );
    const result = await request(app.getHttpServer())
      .get(path + '&window=through-today&evidence=verified')
      .expect(200);
    expect(result.body).toMatchObject({ data: orderReport, success: true });
    expect(result.text).not.toContain('secret');
    expect(fetch.mock.lastCall?.[0]).toBe(
      upstream + '&window=through-today&evidence=verified',
    );
    fetch.mockClear();
    for (const invalid of [
      'window=',
      'window=unknown',
      'window=through-today&window=through-today',
      'evidence=raw',
      'evidence=verified&evidence=verified',
    ]) {
      await request(app.getHttpServer())
        .get(path + '&' + invalid)
        .expect(400);
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ['2026-12-16T16:00:00Z', '2026-12-16T16:00:00.000Z'],
    ['2026-12-17T23:59:59.999+08:00', '2026-12-17T15:59:59.999Z'],
    ['2026-12-16T17:30:00-05:00', '2026-12-16T22:30:00.000Z'],
  ])(
    'converts a zoned order timestamp %s within the Hong Kong day',
    async (asOf, canonical) => {
      jest
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(Response.json({ ...orderReport, asOf }));
      const result = await request(app.getHttpServer())
        .get(
          '/api/reporting/orders?period=1&window=through-today&evidence=verified',
        )
        .expect(200);
      expect(result.body).toHaveProperty('data.asOf', canonical);
    },
  );

  it.each([
    undefined,
    null,
    1797509106000,
    '',
    'not-a-date',
    '2026-12-17',
    '2026-12-17T06:30:00',
    '2026-12-17T08:00:00+15:00',
    '2026-12-17T04:00:00+00:60',
    '2026-12-16T24:00:00Z',
    '2026-12-16T15:59:59.999Z',
    '2026-12-17T16:00:00.000Z',
    '2026-12-17T01:00:00+12:00',
  ])(
    'rejects missing, invalid or cross-day live order timestamp %p',
    async (asOf) => {
      jest
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(Response.json({ ...orderReport, asOf }));
      const result = await request(app.getHttpServer())
        .get(
          '/api/reporting/orders?period=1&window=through-today&evidence=verified',
        )
        .expect(502);
      expect(result.body).toHaveProperty(
        'error.code',
        'REPORTING_INVALID_RESPONSE',
      );
      expect(result.body).toHaveProperty('data', null);
    },
  );

  it('rejects a non-leap day even if the parser would roll it onto the requested date', async () => {
    const date = '2026-03-01';
    const bad = {
      ...orderReport,
      todayDate: date,
      startDate: date,
      endDate: date,
      asOf: '2026-02-29T08:00:00Z',
      daily: [{ ...orderReport.daily[0], date }],
    };
    const fetch = jest.spyOn(globalThis, 'fetch');
    for (const window of ['through-today', 'completed']) {
      fetch.mockResolvedValueOnce(Response.json({ ...bad, window }));
      const result = await request(app.getHttpServer())
        .get(
          '/api/reporting/orders?period=1&evidence=verified' +
            (window === 'completed' ? '' : '&window=through-today'),
        )
        .expect(502);
      expect(result.body).toHaveProperty(
        'error.code',
        'REPORTING_INVALID_RESPONSE',
      );
    }
  });

  it('keeps all-history exclusions and withholds unavailable legacy totals until recovery', async () => {
    const upstream = {
      ...orderReport,
      recordedOrders: 0,
      recordedAmountMinor: 0,
      daily: [{ ...orderReport.daily[0], recordedOrders: 0 }],
      evidence: {
        ...orderReport.evidence,
        mode: 'live',
        otherModeOrders: 0,
        invalidOrders: 4,
        undatedDemoOrders: 5,
      },
    };
    const path =
      '/api/reporting/orders?period=1&window=through-today&evidence=verified';
    const fetch = jest.spyOn(globalThis, 'fetch');
    const http = request(app.getHttpServer());
    fetch.mockResolvedValueOnce(Response.json(upstream));
    const result = await http.get(path).expect(200);
    expect(result.body).toHaveProperty('data', upstream);
    for (const data of [upstream, orderReport]) {
      fetch.mockResolvedValueOnce(
        Response.json({
          ...data,
          evidence: { ...data.evidence, verificationConfigured: false },
        }),
      );
      const unavailable = await http.get(path).expect(503);
      expect(unavailable.body).toMatchObject({
        data: null,
        error: { code: 'ORDERS_UNAVAILABLE' },
      });
    }
    fetch.mockResolvedValueOnce(
      Response.json({
        ...orderReport,
        evidence: { ...orderReport.evidence, verificationConfigured: true },
      }),
    );
    const recovered = await http.get(path).expect(200);
    expect(recovered.body).toMatchObject({ data: orderReport });
    expect(recovered.body).not.toHaveProperty(
      'data.evidence.verificationConfigured',
    );
  });

  it('keeps an old test-only UI from treating a partial or live total as a test period total', async () => {
    const fetch = jest.spyOn(globalThis, 'fetch');
    const legacy = {
      ...orderReport,
      asOf: undefined,
      todayDate: undefined,
      window: 'completed',
      evidence: { ...orderReport.evidence, unverifiedOrders: 0 },
    };
    const path = '/api/reporting/orders?period=1';
    for (const change of [
      { mode: 'live' },
      { unverifiedOrders: 1 },
      { invalidOrders: 1 },
    ]) {
      const report = {
        ...legacy,
        evidence: { ...legacy.evidence, ...change },
      };
      fetch.mockImplementation(() => Promise.resolve(Response.json(report)));
      const old = await request(app.getHttpServer()).get(path).expect(502);
      expect(old.body).toHaveProperty(
        'error.code',
        'ORDER_EVIDENCE_UNSUPPORTED',
      );
      expect(old.body).toHaveProperty('data', null);
      const current = await request(app.getHttpServer())
        .get(path + '&evidence=verified')
        .expect(200);
      expect(current.body).toMatchObject({
        data: {
          window: 'completed',
          evidence: report.evidence,
          recordedAmountMinor: 3900,
        },
      });
    }
  });

  it('does not expose legacy, inconsistent or malformed upstream totals as verified orders', async () => {
    const fetch = jest.spyOn(globalThis, 'fetch');
    for (const [change, code] of [
      [{ evidence: undefined }, 'ORDER_EVIDENCE_UNSUPPORTED'],
      [
        { evidence: { ...orderReport.evidence, mode: 'demo' } },
        'REPORTING_INVALID_RESPONSE',
      ],
      [
        {
          evidence: {
            ...orderReport.evidence,
            verificationConfigured: 'false',
          },
        },
        'REPORTING_INVALID_RESPONSE',
      ],
      [
        { evidence: { ...orderReport.evidence, unverifiedOrders: -1 } },
        'REPORTING_INVALID_RESPONSE',
      ],
      [
        { evidence: { ...orderReport.evidence, invalidOrders: null } },
        'REPORTING_INVALID_RESPONSE',
      ],
      [
        { evidence: { ...orderReport.evidence, undatedDemoOrders: 0.5 } },
        'REPORTING_INVALID_RESPONSE',
      ],
      [{ window: 'completed' }, 'REPORTING_INVALID_RESPONSE'],
      [{ currency: 'HKD' }, 'REPORTING_INVALID_RESPONSE'],
      [{ recordedAmountMinor: 0 }, 'REPORTING_INVALID_RESPONSE'],
      [{ startDate: '2026-12-16' }, 'REPORTING_INVALID_RESPONSE'],
      [{ daily: [] }, 'REPORTING_INVALID_RESPONSE'],
      [{ undatedOrders: -1 }, 'REPORTING_INVALID_RESPONSE'],
      [{ todayDate: '2026-12-18' }, 'REPORTING_INVALID_RESPONSE'],
      [{ recordedOrders: 2 }, 'REPORTING_INVALID_RESPONSE'],
    ] as const) {
      fetch.mockResolvedValueOnce(Response.json({ ...orderReport, ...change }));
      const result = await request(app.getHttpServer())
        .get('/api/reporting/orders?period=1&window=through-today')
        .expect(502);
      expect(result.body).toMatchObject({
        data: null,
        success: false,
        error: { code },
      });
      expect(result.text).not.toContain('3900');
    }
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
