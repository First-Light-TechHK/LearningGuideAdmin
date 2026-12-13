import { portalTransport } from '../portalIntegration';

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

const send = portalTransport({
  disconnected: () => new ReportError(503, 'REPORTING_NOT_CONNECTED'),
  unavailable: (status = 502) =>
    new ReportError(status, 'REPORTING_UNAVAILABLE'),
  problem(code) {
    switch (code) {
      case 'validation_failed':
        return new ReportError(400, 'INVALID_INPUT', 'Invalid reporting query');
      case 'analytics_unavailable':
      case 'orders_unavailable':
      case 'students_unavailable':
        return new ReportError(503, code.toUpperCase());
      default:
        return new ReportError(502, 'REPORTING_UNAVAILABLE');
    }
  },
});

export function readPortalReport(report: Report, params: URLSearchParams) {
  return send('GET', `/reporting/${report}?${params.toString()}`);
}
