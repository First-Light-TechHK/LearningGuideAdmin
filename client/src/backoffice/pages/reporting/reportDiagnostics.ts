import type { ApiFailure } from '../../lib/api'
import type { Messages } from '../../lib/i18n/messages'

export type Diagnostic = keyof Messages['reporting']['diagnostics']

// Treat every wire code as untrusted. A hint for one source cannot explain
// another source, and provider messages or unknown codes must never reach UI.
const analyticsFailures = ['ANALYTICS_QUERY_FAILED', 'ANALYTICS_INVALID_RESULT', 'ANALYTICS_COVERAGE_INCOMPLETE'] as const
const allowed = {
  coverage: [...analyticsFailures, 'ANALYTICS_DISABLED', 'ANALYTICS_START_INVALID',
    'ANALYTICS_OUTSIDE_WINDOW', 'ANALYTICS_NO_VERIFIED_DATA'],
  registration: ['REGISTRATION_SOURCE_FAILED', 'REGISTRATION_INVALID_DATA'],
  names: ['COURSE_NAMES_TIMEOUT', 'COURSE_NAMES_UNAVAILABLE'],
  request: [...analyticsFailures, 'INVALID_INPUT', 'REPORTING_TIMEOUT', 'REPORTING_UNREACHABLE', 'REPORTING_INVALID_RESPONSE',
    'REPORTING_NOT_CONNECTED', 'REPORTING_ACCESS_DENIED', 'REPORTING_SOURCES_FAILED',
    'ANALYTICS_UNAVAILABLE', 'STUDENTS_UNAVAILABLE', 'ORDERS_UNAVAILABLE', 'ORDER_EVIDENCE_UNSUPPORTED'],
} satisfies Record<string, Diagnostic[]>

export function diagnosticFor(source: keyof typeof allowed, value: unknown): Diagnostic | undefined {
  return allowed[source].find(id => id === value)
}

export function requestDiagnostic({ status, code }: ApiFailure): Diagnostic {
  if (status === 401) return 'REPORTING_SIGN_IN_REQUIRED'
  if (status === 403) return 'REPORTING_FORBIDDEN'
  if (status === 504) return 'REPORTING_TIMEOUT'
  if (!status) return 'REPORTING_REQUEST_FAILED'
  if (status >= 200 && status < 300) return 'REPORTING_INVALID_RESPONSE'
  return diagnosticFor('request', code) ?? 'REPORTING_UNAVAILABLE'
}
