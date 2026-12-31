import { ReportError, type Report } from './portalReports';

const summaryMetrics = {
  students: [
    'uniqueVisitors',
    'newRegistrations',
    'newPayingStudents',
    'totalRegisteredStudents',
  ],
  'course-views': ['totalViews', 'uniqueViewers', 'coursesViewed'],
  orders: [
    'recordedOrders',
    'recordedAmountMinor',
    'undatedOrders',
    'paidOrders',
    'netCollectedMinor',
  ],
} as const;

const dailyMetrics = {
  students: ['visitors', 'registrations', 'paying'],
  'course-views': ['views'],
  orders: ['recordedOrders', 'paidOrders', 'netCollectedMinor'],
} as const;

const invalid = () => new ReportError(502, 'REPORTING_INVALID_RESPONSE');

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw invalid();
  return value as Record<string, unknown>;
}

function day(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    throw invalid();
  const time = new Date(value + 'T00:00:00Z');
  if (!Number.isFinite(+time) || time.toISOString().slice(0, 10) !== value)
    throw invalid();
  return value;
}

function text(value: unknown) {
  return typeof value === 'string' ? value : '';
}

function csvCell(value: string | number) {
  if (typeof value === 'number') return String(value);
  // Quoting preserves field boundaries. A leading apostrophe also protects
  // names that spreadsheet applications might otherwise evaluate as formulas.
  const safe = /^[\s]*[=+@-]|^[\t\r\n]/u.test(value) ? "'" + value : value;
  return /[",\r\n]/.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe;
}

// A legacy or unverified period has no source and no amounts. Never promote
// a gross subtotal or a subset of verified days to a period net amount.
function assertOrderNet(
  data: Record<string, unknown>,
  params: URLSearchParams,
) {
  if (!Array.isArray(data.daily)) throw invalid();
  const days = data.daily.map(asRecord);
  if (
    data.netSource === undefined &&
    data.netCollectedMinor == null &&
    days.every((row) => row.netCollectedMinor == null)
  )
    return;

  // appEnvName() defaults missing and unknown values to DEV.
  const env = process.env.APP_ENV?.trim().toUpperCase() ?? '';
  const period = Number(params.get('period'));
  if (
    !['DEV', 'SIT', 'UAT', 'SANDBOX'].includes(env) ||
    data.netSource !== 'stripe_test' ||
    data.scope !== 'order_records' ||
    data.timeZone !== 'Asia/Hong_Kong' ||
    data.currency !== 'USD' ||
    (params.get('currency') ?? 'USD') !== data.currency ||
    data.undatedOrders !== 0 ||
    data.paidOrders !== null ||
    data.period !== period ||
    days.length !== period ||
    typeof data.netCollectedMinor !== 'number' ||
    !Number.isSafeInteger(data.netCollectedMinor)
  )
    throw invalid();

  const start = Date.parse(day(data.startDate));
  let sum = 0n;
  for (const [i, row] of days.entries()) {
    const net = row.netCollectedMinor;
    if (
      Date.parse(day(row.date)) !== start + i * 86_400_000 ||
      row.paidOrders !== null ||
      typeof net !== 'number' ||
      !Number.isSafeInteger(net)
    )
      throw invalid();
    sum += BigInt(net);
  }
  if (
    days.at(-1)?.date !== data.endDate ||
    sum !== BigInt(data.netCollectedMinor)
  )
    throw invalid();
}

// An older Portal can ignore the new query and return yesterday. Use the
// Portal cutoff, not the Admin response clock, when a request spans midnight.
export function assertOrderWindow(
  data: Record<string, unknown>,
  params: URLSearchParams,
) {
  assertOrderNet(data, params);
  if (params.get('window') !== 'through-today') {
    if (data.window != null && data.window !== 'completed') throw invalid();
    return;
  }
  const start = day(data.startDate);
  const asOf = text(data.asOf);
  const instant = Date.parse(asOf);
  if (
    data.window !== 'through-today' ||
    data.period !== 1 ||
    data.scope !== 'order_records' ||
    data.currency !== 'USD' ||
    data.timeZone !== 'Asia/Hong_Kong' ||
    data.endDate !== start ||
    !Array.isArray(data.daily) ||
    data.daily.length !== 1 ||
    asRecord(data.daily[0]).date !== start ||
    asRecord(data.daily[0]).recordedOrders !== data.recordedOrders ||
    !Number.isSafeInteger(data.recordedOrders) ||
    !Number.isFinite(instant) ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(asOf) ||
    new Date(instant).toISOString().slice(0, 19) !== asOf.slice(0, 19) ||
    new Date(instant + 8 * 3_600_000).toISOString().slice(0, 10) !== start
  )
    throw invalid();
}

export function buildReportExport(
  report: Report,
  data: Record<string, unknown>,
  params: URLSearchParams,
) {
  if (report === 'orders') assertOrderWindow(data, params);
  const start = day(data.startDate);
  const end = day(data.endDate);
  const window = data.window ?? 'completed';
  if (
    start > end ||
    data.timeZone !== 'Asia/Hong_Kong' ||
    (window !== 'completed' && window !== 'through-today') ||
    (report === 'orders' &&
      (data.scope !== 'order_records' || data.currency !== 'USD'))
  ) {
    throw invalid();
  }
  // In completed reports the first instant of the next Hong Kong day is excluded.
  const instant =
    window === 'completed'
      ? new Date(end + 'T16:00:00Z')
      : new Date(text(data.asOf));
  if (
    !Number.isFinite(+instant) ||
    (window === 'through-today' &&
      new Date(+instant + 8 * 3_600_000).toISOString().slice(0, 10) !== end)
  ) {
    throw invalid();
  }
  const rows: (string | number)[][] = [
    ['section', 'metric', 'date', 'courseId', 'courseName', 'value'],
  ];
  const metadata = (key: string, value: string) =>
    rows.push(['metadata', key, '', '', '', value]);
  for (const [key, value] of Object.entries({
    report,
    startDate: start,
    endDate: end,
    timeZone: data.timeZone,
    window,
    asOf: instant.toISOString(),
    cutoffBoundary: window === 'completed' ? 'exclusive' : 'inclusive',
  }))
    metadata(key, value);
  for (const key of [
    'coverageStartDate',
    'coverageVerifiedThrough',
    'coverageStatus',
    'coverageReason',
    'registrationReason',
    'courseNamesReason',
    'currency',
    'scope',
  ]) {
    if (typeof data[key] === 'string') metadata(key, data[key]);
  }
  if (report === 'orders' && data.netSource === 'stripe_test')
    metadata('netSource', data.netSource);

  function addMetrics(
    section: string,
    names: readonly string[],
    source: Record<string, unknown>,
    date = '',
    courseId = '',
    courseName = '',
  ) {
    for (const metric of names) {
      const value = source[metric];
      rows.push([
        section,
        metric,
        date,
        courseId,
        courseName,
        typeof value === 'number' && Number.isSafeInteger(value) ? value : '',
      ]);
    }
  }

  addMetrics('summary', summaryMetrics[report], data);
  if (report === 'students' && data.todayDate != null) {
    addMetrics('today', ['todayRegistrations'], data, day(data.todayDate));
  }
  if (!Array.isArray(data.daily)) throw invalid();
  for (const item of data.daily) {
    const row = asRecord(item);
    const date = day(row.date);
    if (date < start || date > end) throw invalid();
    addMetrics('daily', dailyMetrics[report], row, date);
  }
  if (report === 'course-views') {
    if (data.courses != null && !Array.isArray(data.courses)) throw invalid();
    for (const item of data.courses ?? []) {
      const row = asRecord(item);
      const id = text(row.courseId);
      if (!id) throw invalid();
      addMetrics(
        'course',
        ['totalViews', 'uniqueViewers'],
        row,
        '',
        id,
        text(row.courseName) || id,
      );
    }
  }
  return {
    filename: `reporting-${report}-${start}-${end}.csv`,
    csv: rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n',
  };
}
