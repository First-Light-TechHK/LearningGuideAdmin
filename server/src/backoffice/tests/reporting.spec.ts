import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { routeAccess } from '../nest/route-access';
import { capabilityForPath } from '../../common/capabilities';
import { reportingPeriod } from '../nest/reporting.controller';

describe('reporting access and inputs', () => {
  it('requires Reporting VIEW for every read and is governed by its capability', () => {
    assert.deepEqual(routeAccess('GET', '/api/reporting/students'), { kind: 'menu', menus: ['reporting'], action: 'VIEW' });
    assert.deepEqual(capabilityForPath('/api/reporting/students'), ['reporting']);
  });
  it('only accepts the three completed-day periods', () => {
    assert.equal(reportingPeriod(undefined), '7');
    assert.equal(reportingPeriod('30'), '30');
    assert.throws(() => reportingPeriod('2'));
  });
});
