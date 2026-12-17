import { portalTransport } from '../portalIntegration';
import { projectVerifiedOrders } from './verifiedOrders';

export type Report = 'students' | 'course-views' | 'orders';

export class ReportError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message = 'Report unavailable',
  ) {
    super(message);
  }
}

const accessDenied = () => new ReportError(503, 'REPORTING_ACCESS_DENIED');
const timeout = () => new ReportError(504, 'REPORTING_TIMEOUT');
const invalidResponse = () =>
  new ReportError(502, 'REPORTING_INVALID_RESPONSE');

const send = portalTransport({
  disconnected: (reason) =>
    reason === 'rejected'
      ? accessDenied()
      : new ReportError(503, 'REPORTING_NOT_CONNECTED'),
  unavailable: (status) =>
    status === 504 ? timeout() : new ReportError(502, 'REPORTING_UNREACHABLE'),
  responseFailure: (reason) =>
    reason === 'timeout' ? timeout() : invalidResponse(),
  problem(code, _detail, status) {
    // Gateways can reject the request without a Portal JSON error.
    if (status === 504) return timeout();
    if (status === 401 || status === 403) return accessDenied();
    switch (code) {
      case 'validation_failed':
        return new ReportError(400, 'INVALID_INPUT', 'Invalid reporting query');
      case 'order_evidence_unsupported':
        return new ReportError(502, 'ORDER_EVIDENCE_UNSUPPORTED');
      case 'analytics_query_failed':
      case 'analytics_invalid_result':
      case 'analytics_coverage_incomplete':
      case 'reporting_sources_failed':
      case 'analytics_unavailable':
      case 'orders_unavailable':
      case 'students_unavailable':
        return new ReportError(503, code.toUpperCase());
      default:
        return new ReportError(502, 'REPORTING_UNAVAILABLE');
    }
  },
});

export async function readPortalReport(
  report: Report,
  params: URLSearchParams,
) {
  const upstream = new URLSearchParams(params);
  // All clients require verified payments, including old completed-day UIs.
  if (report === 'orders') upstream.set('evidence', 'verified');
  const data = await send('GET', `/reporting/${report}?${upstream.toString()}`);
  if (report === 'orders') {
    if (data.evidence === undefined) {
      throw new ReportError(502, 'ORDER_EVIDENCE_UNSUPPORTED');
    }
    const orders = projectVerifiedOrders(data, params);
    if (orders === 'unavailable')
      throw new ReportError(503, 'ORDERS_UNAVAILABLE');
    if (!orders) throw invalidResponse();
    // Older clients always show "Test environment" and interpret zero as
    // a known amount. They only understand the legacy undated-order warning.
    const legacy = !params.has('window') && !params.has('evidence');
    const e = orders.evidence;
    if (
      legacy &&
      (e.mode === 'live' || e.unverifiedOrders > 0 || e.invalidOrders > 0)
    ) {
      throw new ReportError(502, 'ORDER_EVIDENCE_UNSUPPORTED');
    }
    return orders;
  }
  // Every report, including legacy and unverified periods, carries a daily series.
  if (!Array.isArray(data.daily)) throw invalidResponse();
  return data;
}
