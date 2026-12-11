import { strict as assert } from 'node:assert';
import { routeAccess } from '../nest/route-access';
import { capabilityForPath } from '../../common/capabilities';
import { BackofficeReportingController, reportingPeriod } from '../nest/reporting.controller';

describe('reporting access and inputs', () => {
  it('requires Reporting VIEW for every read and is governed by its capability', () => {
    assert.deepEqual(routeAccess('GET', '/api/reporting/students'), { kind: 'menu', menus: ['reporting'], action: 'VIEW' });
    assert.deepEqual(capabilityForPath('/api/reporting/students'), ['reporting']);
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
        assert.equal(fetch.mock.lastCall?.[0], 'https://portal.invalid/api/integration/reporting/students?period=7&coverage=observed');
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
