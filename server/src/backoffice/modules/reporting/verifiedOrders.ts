function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function day(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return false;
  const stamp = Date.parse(value);
  return (
    Number.isFinite(stamp) &&
    new Date(stamp).toISOString().slice(0, 10) === value
  );
}

// Date.parse alone accepts local times and rolls invalid calendar dates forward.
const zonedTimestamp =
  /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/;

function queryInstant(value: unknown): number | undefined {
  if (
    typeof value !== 'string' ||
    !zonedTimestamp.test(value) ||
    !day(value.slice(0, 10))
  )
    return undefined;
  const instant = Date.parse(value);
  return Number.isFinite(instant) ? instant : undefined;
}

// Only Portal can verify payments. Admin accepts the negotiated aggregate,
// checks its shape and consistency, and exposes no individual evidence.
export function projectVerifiedOrders(
  data: Record<string, unknown>,
  params: URLSearchParams,
) {
  const {
    evidence,
    recordedOrders,
    recordedAmountMinor,
    undatedOrders,
    startDate,
    endDate,
    daily,
  } = data;
  const period = Number(params.get('period'));
  const window = params.get('window') ?? 'completed';
  if (
    data.scope !== 'order_records' ||
    data.currency !== 'USD' ||
    data.timeZone !== 'Asia/Hong_Kong' ||
    data.window !== window ||
    data.period !== period ||
    !day(startDate) ||
    !day(endDate) ||
    (window === 'through-today' && data.todayDate !== endDate) ||
    !count(recordedOrders) ||
    !count(recordedAmountMinor) ||
    !count(undatedOrders) ||
    (recordedOrders === 0) !== (recordedAmountMinor === 0) ||
    !Array.isArray(daily) ||
    daily.length !== period ||
    !record(evidence)
  )
    return null;

  const {
    mode,
    verificationConfigured,
    unverifiedOrders,
    demoOrders,
    otherModeOrders,
    invalidOrders = 0,
    undatedDemoOrders = 0,
  } = evidence;
  // During a rolling upgrade an old Portal may still send placeholder zeros.
  // Only the legacy response carries this flag. Never forward it to clients.
  if (verificationConfigured === false) return 'unavailable' as const;
  if (
    (mode !== 'live' && mode !== 'test') ||
    (verificationConfigured !== undefined && verificationConfigured !== true) ||
    !count(unverifiedOrders) ||
    !count(demoOrders) ||
    !count(otherModeOrders) ||
    !count(invalidOrders) ||
    !count(undatedDemoOrders)
  )
    return null;

  const series = [];
  let total = 0;
  const start = Date.parse(startDate);
  for (const row of daily as unknown[]) {
    if (
      !record(row) ||
      !day(row.date) ||
      Date.parse(row.date) !== start + series.length * 86400000 ||
      !count(row.recordedOrders)
    )
      return null;
    total += row.recordedOrders;
    series.push({
      date: row.date,
      recordedOrders: row.recordedOrders,
      paidOrders: null,
      netCollectedMinor: null,
    });
  }
  if (series.at(-1)?.date !== endDate || total !== recordedOrders) return null;
  const asOf = queryInstant(data.asOf);
  if (data.asOf !== undefined && asOf === undefined) return null;
  if (window === 'through-today') {
    // Match Portal's Hong Kong window [00:00, next 00:00) in UTC+08:00.
    const midnight = Date.parse(endDate) - 8 * 3_600_000;
    if (asOf === undefined || asOf < midnight || asOf >= midnight + 86_400_000)
      return null;
  }
  return {
    scope: 'order_records',
    period,
    window,
    startDate,
    endDate,
    timeZone: 'Asia/Hong_Kong',
    ...(window === 'through-today' &&
      asOf !== undefined && {
        todayDate: endDate,
        asOf: new Date(asOf).toISOString(),
      }),
    currency: 'USD',
    currencies: ['USD'],
    recordedOrders,
    recordedAmountMinor,
    undatedOrders,
    paidOrders: null,
    netCollectedMinor: null,
    daily: series,
    evidence: {
      mode,
      unverifiedOrders,
      demoOrders,
      otherModeOrders,
      invalidOrders,
      undatedDemoOrders,
    },
  };
}
