import { strict as assert } from 'node:assert';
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
      ['not_found', 502, 'REPORTING_UNAVAILABLE'],
      ['invalid_token', 503, 'REPORTING_NOT_CONNECTED'],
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
      response: { code: 'REPORTING_UNAVAILABLE' },
    });
    fetch.mockResolvedValueOnce(Response.json([]));
    await expect(controller.students()).rejects.toMatchObject({
      status: 502,
      response: { code: 'REPORTING_UNAVAILABLE' },
    });
  });
});
