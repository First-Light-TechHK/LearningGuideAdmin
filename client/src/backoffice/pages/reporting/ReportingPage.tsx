import { reportingI18n } from './reportingI18n'
import { diagnosticFor, requestDiagnostic, type Diagnostic } from './reportDiagnostics'
import { useEffect, useState } from 'react'
import { boRequest } from '../../lib/api'
import { useLocale } from '../../lib/navigation'
import { ReportingChart } from './ReportingChart'
import './reporting.css'

type Metric = number | null
type Period = {
  startDate: string; endDate: string; timeZone: string
  window?: 'through-today' | 'completed'; asOf?: string
  ordersAvailable?: boolean
  coverageStartDate?: string | null
  coverageVerifiedThrough?: string | null
  coverageStatus?: 'complete' | 'partial' | 'unverified' | 'unavailable'
  coverageReason?: string
}
type OrderReport = Period & {
  scope: 'order_records'; recordedOrders: number; recordedAmountMinor: number; currency: 'USD'; undatedOrders: number
  todayDate?: string
  evidence: {
    mode: 'live' | 'test'; verificationConfigured?: boolean // legacy responses only
    unverifiedOrders: number; demoOrders: number; otherModeOrders: number
    invalidOrders?: number; undatedDemoOrders?: number
  }
  daily: { date: string; recordedOrders: number }[]
}
type StudentReport = Period & {
  registrationReason?: string
  uniqueVisitors: Metric; newRegistrations: Metric; newPayingStudents: Metric; totalRegisteredStudents: Metric
  todayRegistrations?: Metric; todayDate?: string
  daily: { date: string; visitors: Metric; registrations: Metric; paying: Metric }[]
}
type CourseReport = Period & {
  courseNamesReason?: string
  totalViews: Metric; uniqueViewers: Metric; coursesViewed: Metric
  daily: { date: string; views: Metric }[]
  courses: { courseId: string; courseName: string; totalViews: number; uniqueViewers: Metric }[] | null
}
type Tab = 'students' | 'course-views' | 'orders'
type Report = { tab: 'students'; data: StudentReport } | { tab: 'course-views'; data: CourseReport } | { tab: 'orders'; data: OrderReport }

type ReportResult = Report | { tab: 'failed'; diagnostic: Diagnostic; data?: never }

// A legacy server may omit coverage metadata. Reject malformed structures
// instead of rendering a broken series or silently reporting an empty period.
function validReport(report: Report): ReportResult {
  const { data } = report
  const invalid = { tab: 'failed', diagnostic: 'REPORTING_INVALID_RESPONSE' } as const
  if (!data || epochDay(data.startDate) === null || epochDay(data.endDate) === null ||
      !Array.isArray(data.daily) || !data.daily.every(day => epochDay(day?.date) !== null)) return invalid
  if (report.tab === 'orders') {
    const d = report.data
    const e = d.evidence
    if (e === undefined) return { tab: 'failed', diagnostic: 'ORDER_EVIDENCE_UNSUPPORTED' }
    if (e?.verificationConfigured === false) return { tab: 'failed', diagnostic: 'ORDERS_UNAVAILABLE' }
    const count = (n: number) => Number.isSafeInteger(n) && n >= 0
    if (!e || (e.mode !== 'live' && e.mode !== 'test') ||
        (e.verificationConfigured !== undefined && e.verificationConfigured !== true) ||
        d.scope !== 'order_records' || d.currency !== 'USD' ||
        !(d.window === 'completed' || (d.window === 'through-today' && d.todayDate === d.endDate)) ||
        ![d.recordedOrders, d.recordedAmountMinor, d.undatedOrders, e.unverifiedOrders, e.demoOrders, e.otherModeOrders].every(count) ||
        (e.invalidOrders !== undefined && !count(e.invalidOrders)) ||
        (e.undatedDemoOrders !== undefined && !count(e.undatedDemoOrders)) ||
        (d.recordedOrders === 0) !== (d.recordedAmountMinor === 0) ||
        !d.daily.every(day => count(day.recordedOrders))) return invalid
  }
  if (report.tab === 'course-views') {
    const rows = report.data.courses
    if (rows != null && (!Array.isArray(rows) || !rows.every(row => typeof row?.courseId === 'string' &&
      (row.courseName == null || typeof row.courseName === 'string')))) return invalid
  }
  return report
}

async function fetchReport(tab: Tab, period: number, signal: AbortSignal): Promise<ReportResult> {
  const params = new URLSearchParams({ period: String(period) })
  if (tab !== 'orders') params.set('coverage', 'observed')
  params.set('window', 'through-today')
  if (tab === 'orders') params.set('evidence', 'verified')
  const url = '/api/reporting/' + tab + '?' + params.toString()
  async function read<T>(wrap: (data: T) => Report): Promise<ReportResult> {
    const res = await boRequest<T>(url, { signal })
    if (res.success === false) return { tab: 'failed', diagnostic: requestDiagnostic(res) }
    return validReport(wrap(res.data))
  }
  if (tab === 'students') return read<StudentReport>(data => ({ tab, data }))
  if (tab === 'orders') return read<OrderReport>(data => ({ tab, data }))
  return read<CourseReport>(data => ({ tab, data }))
}

function epochDay(date: string | null | undefined) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null
  const instant = Date.parse(date + 'T00:00:00Z')
  return Number.isFinite(instant) && new Date(instant).toISOString().slice(0, 10) === date ? instant / 86_400_000 : null
}

function courseCoverage(report: CourseReport): NonNullable<Period['coverageStatus']> {
  if (report.coverageStatus !== undefined) return report.coverageStatus
  if (report.coverageVerifiedThrough !== undefined) return 'unavailable'
  // The legacy strict response was emitted only for a fully covered window.
  // Identify that response through its start date and continuous numeric series.
  const coverageStart = epochDay(report.coverageStartDate)
  const start = epochDay(report.startDate)
  const end = epochDay(report.endDate)
  if (coverageStart == null || start == null || end == null || coverageStart > start || end < start) return 'unavailable'
  const continuous = report.daily.length === end - start + 1 &&
    report.daily.every(({ date, views }, i) => epochDay(date) === start + i &&
      views !== null && Number.isSafeInteger(views) && views >= 0)
  return continuous ? 'complete' : 'unavailable'
}

function emptyCourseRanking(report: CourseReport, coverage: Period['coverageStatus']) {
  if (report.courses == null || coverage === 'unavailable') return 'unavailable'
  if (coverage === 'complete' && report.totalViews === 0) return 'verified-empty'
  if (coverage === 'partial' || coverage === 'unverified') {
    // An unverified aggregate can be null even when individual verified days have zero views.
    if (report.totalViews === 0 || (report.totalViews == null && report.daily.some(day => day.views === 0))) return 'observed-empty'
  }
  return 'unavailable'
}

export function ReportingPage() {
  const locale = useLocale()
  const text = reportingI18n(locale)
  const { copy } = text
  const tabs = { students: copy.students, 'course-views': copy.courses, orders: copy.orders }
  const activities = { visitors: copy.visitors, registrations: copy.registrations, paying: copy.paying }
  const [tab, setTab] = useState<Tab>('students')
  const [period, setPeriod] = useState(7)
  const [series, setSeries] = useState<keyof typeof activities>('visitors')
  const [expanded, setExpanded] = useState(false)
  const [attempt, retry] = useState(0)
  const [response, setResponse] = useState<{ key: string; report: ReportResult }>()
  // Older Portal deployments do not yet expose the orders endpoint.
  const [ordersAvailable, setOrdersAvailable] = useState<boolean>()
  const disconnected = tab === 'orders' && ordersAvailable === false
  const key = [tab, period, attempt].join('/')
  useEffect(() => {
    if (disconnected) return
    const controller = new AbortController()
    void fetchReport(tab, period, controller.signal).then(report => {
      if (controller.signal.aborted) return
      if (report.tab === 'students' || report.tab === 'course-views') setOrdersAvailable(report.data.ordersAvailable === true)
      setResponse({ key, report })
    })
    return () => controller.abort()
  }, [tab, period, key, disconnected])
  const report = !disconnected && response?.key === key ? response.report : undefined
  const periodInfo = report?.data
  // The server confirms the window. An older Portal may ignore the opt-in.
  const live = periodInfo?.window === 'through-today'
  const asOf = live && periodInfo.asOf && Number.isFinite(Date.parse(periodInfo.asOf))
    ? new Intl.DateTimeFormat(locale, { timeZone: 'Asia/Hong_Kong', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .format(new Date(periodInfo.asOf)) : null
  const coverage = report?.tab === 'course-views' ? courseCoverage(report.data) : periodInfo?.coverageStatus
  const coverageIssue = tab !== 'orders' && coverage !== 'complete'
    ? diagnosticFor('coverage', periodInfo?.coverageReason) : undefined
  const coverageDates = <>
    {epochDay(periodInfo?.coverageStartDate) !== null && <> · {copy.availableFrom} {periodInfo?.coverageStartDate}</>}
    {epochDay(periodInfo?.coverageVerifiedThrough) !== null && <> · {copy.verifiedThrough} {periodInfo?.coverageVerifiedThrough}</>}
  </>
  const notice = (id: Diagnostic) => <p className="reportNotice" role="status">
    <span>{copy.diagnostics[id]}</span>
    {id === coverageIssue && coverageDates}
    <code lang="en" translate="no">{id}</code>
  </p>
  const incomplete = coverage === 'partial' || coverage === 'unverified'
  const observedLabel = (label: string) => incomplete ? text.observed(label) : label
  const unavailable = copy.unavailable
  const format = text.number
  const valueText = text.metric
  const kpi = (label: string, value: string) => <div className="reportKpi" key={label}><dt>{label}</dt><dd>{value === unavailable ? <span title={unavailable} aria-label={unavailable}>—</span> : value}</dd></div>
  const reload = <button type="button" onClick={() => retry(attempt + 1)}>{copy.retry}</button>
  const stats = (points: { date: string; value: Metric }[]) => {
    if (!points.length || points.some(p => p.value == null)) return null
    if (points.every(p => p.value === 0)) return null
    const peak = points.reduce((best, p) => p.value! > best.value! ? p : best)
    return <div className="reportStats"><span>{copy.average} <strong>{text.average(points.reduce((sum, p) => sum + p.value!, 0) / points.length)}</strong></span><span>{copy.peak} <strong>{format(peak.value!)}</strong> · {peak.date}</span></div>
  }
  let content
  if (report?.tab === 'students') {
    const d = report.data
    const registrationIssue = diagnosticFor('registration', d.registrationReason)
    const seriesIssue = { visitors: coverageIssue, registrations: registrationIssue, paying: undefined }[series]
    const endDay = epochDay(d.endDate)
    const todayDate = endDay !== null && epochDay(d.todayDate) === endDay + (live ? 0 : 1) ? d.todayDate : undefined
    const visitorStart = live && series === 'visitors' ? d.coverageStartDate : null
    const points = d.daily.filter(day => !visitorStart || day.date >= visitorStart)
      .map(day => ({ date: day.date, value: day[series] }))
    const studentSeriesUnavailable = !!seriesIssue && points.every(point => point.value == null)
    const todayRegistrations = todayDate && typeof d.todayRegistrations === 'number' && Number.isSafeInteger(d.todayRegistrations) && d.todayRegistrations >= 0
      ? d.todayRegistrations
      : null
    content = <>
      {registrationIssue && notice(registrationIssue)}
      <p>{copy.today} · <strong>{valueText(todayRegistrations)}</strong>
        {todayDate && <> · <time dateTime={todayDate}>{todayDate}</time> {copy.todayHint}</>}
      </p>
      <dl className="reportKpis">{kpi(observedLabel(copy.uniqueVisitors), valueText(d.uniqueVisitors))}{kpi(copy.newRegistrations, valueText(d.newRegistrations))}{kpi(copy.newPayingStudents, valueText(d.newPayingStudents))}</dl>
      {d.newPayingStudents == null && <details className="reportNote"><summary>{copy.notes}</summary><p>{copy.firstTimeHint}</p></details>}
      <p>{live ? copy.currentTotal : copy.historicalTotal} · {valueText(d.totalRegisteredStudents)}</p>
      <section><h2>{copy.dailyActivity}</h2><div className="reportControls">
        {(Object.keys(activities) as (keyof typeof activities)[]).map(s => <button key={s} type="button" aria-pressed={series === s} onClick={() => setSeries(s)}>{activities[s]}</button>)}
      </div>
      {!studentSeriesUnavailable && <>
        {(series !== 'visitors' || !incomplete) && stats(points)}
        <ReportingChart key={series} dates={points.map(p => p.date)} allowEmptyPeriod={!live}
          line={{ label: activities[series], values: points.map(p => p.value), format }} title={activities[series]} locale={locale}/>
      </>}</section>
      {(registrationIssue || coverageIssue || [d.uniqueVisitors,d.newRegistrations,d.totalRegisteredStudents].includes(null)) && reload}
    </>
  } else if (report?.tab === 'course-views') {
    const d = report.data
    const views = copy.views
    const viewers = copy.viewers
    const unavailableCoverage = coverage === 'unavailable'
    const namesIssue = !unavailableCoverage && d.courses?.length ? diagnosticFor('names', d.courseNamesReason) : undefined
    const metricText = (value: Metric) => valueText(unavailableCoverage ? null : value)
    const dailyViews = d.daily.map(({ date, views }) => ({ date, value: unavailableCoverage ? null : views }))
    const ranking = unavailableCoverage ? null : d.courses
    const emptyRankingText = {
      'verified-empty': copy.verifiedEmpty,
      'observed-empty': copy.observedEmpty,
      unavailable,
    }
    content = <><dl className="reportKpis">{kpi(observedLabel(views),metricText(d.totalViews))}{kpi(observedLabel(viewers),metricText(d.uniqueViewers))}{kpi(observedLabel(copy.coursesViewed),metricText(d.coursesViewed))}</dl>
      {namesIssue && notice(namesIssue)}
      {!(unavailableCoverage && coverageIssue) && <div className="reportCourseGrid"><section><h2>{copy.dailyViews}</h2>{coverage === 'complete' && stats(dailyViews)}<ReportingChart dates={dailyViews.map(p=>p.date)} line={{ label: views, values: dailyViews.map(p=>p.value), format }} title={views} locale={locale} allowEmptyPeriod={coverage === 'complete'}/></section>
      <section><h2>{copy.ranking}</h2>{!ranking?.length ? <p>{emptyRankingText[emptyCourseRanking(d, coverage)]}</p> :
        <><p className="reportHint">{copy.rankingHint}</p>
        {d.totalViews != null && d.totalViews > 0 && <p className="reportInsight">{copy.topShare} · <strong>{text.percentage(ranking[0].totalViews / d.totalViews)}</strong></p>}
        <div className="reportRankingHead"><span>{copy.course}</span><span>{copy.viewsAndViewers}</span><span>{copy.averageViews}</span></div>
        <ol className="reportRanking">{(expanded ? ranking : ranking.slice(0,5)).map((row, i) => <li key={row.courseId}>
          <div className="reportRankTitle"><span className="reportRankNumber">{i + 1}</span><strong>{row.courseName || row.courseId}</strong></div>
          <div className="reportCompare" aria-label={text.comparison(row.totalViews, row.uniqueViewers)}><div className="reportCompareTrack"><div className="reportViewsBar" style={{ width: `${ranking[0].totalViews ? row.totalViews / ranking[0].totalViews * 100 : 0}%` }}/>{row.uniqueViewers != null && <div className="reportViewersBar" style={{ width: `${ranking[0].totalViews ? row.uniqueViewers / ranking[0].totalViews * 100 : 0}%` }}/>}</div><span>{views}: {format(row.totalViews)} · {viewers}: {valueText(row.uniqueViewers)}</span></div>
          <div className="reportRatio"><span className="reportMobileLabel">{copy.averagePerViewer}</span>{row.uniqueViewers == null ? unavailable : row.uniqueViewers === 0 ? '—' : text.perViewer(row.totalViews / row.uniqueViewers)}</div>
        </li>)}</ol>
        {ranking.length > 5 && <button type="button" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>{expanded ? copy.topFive : text.viewAll(ranking.length)}</button>}</>}</section>
      </div>}{(namesIssue || coverageIssue || unavailableCoverage || d.totalViews == null || d.uniqueViewers == null || d.coursesViewed == null || d.courses == null) && reload}</>
  }
  if (report?.tab === 'orders') {
    const d = report.data
    const e = d.evidence
    const testMode = e.mode === 'test'
    const partial = d.undatedOrders > 0 || e.unverifiedOrders > 0 || (e.invalidOrders ?? 0) > 0
    const canShowSubtotal = !partial || d.recordedOrders > 0
    const subtotalLabel = (label: string) => partial ? text.verifiedSubtotal(label) : label
    const count = subtotalLabel(testMode ? copy.testPaidRecords : copy.paidRecords)
    const amount = subtotalLabel(testMode ? copy.testPaidTotal : copy.paidTotal)
    const excluded = (label: string, n: number) => <div><dt>{label}</dt><dd>{format(n)}</dd></div>
    content = <>
      <p className="reportHint">{testMode ? copy.testNotice : copy.liveNotice}</p>
      {partial && notice('ORDER_VERIFICATION_INCOMPLETE')}
      <dl className="reportKpis">
        {kpi(count, valueText(canShowSubtotal ? d.recordedOrders : null))}
        {kpi(amount + ' · ' + d.currency, canShowSubtotal ? text.currency(d.recordedAmountMinor / 100, d.currency) : unavailable)}
        {kpi(copy.net + ' · ' + d.currency, unavailable)}
      </dl>
      <p className="reportHint">{copy.netHint}</p>
      <section><h2>{copy.excludedOrders}</h2>
        <h3>{copy.excludedPeriod}</h3>
        <dl className="reportExcluded">
          {excluded(copy.unverifiedOrders, e.unverifiedOrders)}
          {excluded(copy.demoOrders, e.demoOrders)}
          {excluded(testMode ? copy.otherLiveOrders : copy.otherTestOrders, e.otherModeOrders)}
        </dl>
        <h3>{copy.excludedHistory}</h3>
        <dl className="reportExcluded">
          {excluded(copy.undatedOrders, d.undatedOrders)}
          {excluded(copy.undatedDemoOrders, e.undatedDemoOrders ?? 0)}
          {excluded(copy.invalidOrders, e.invalidOrders ?? 0)}
        </dl>
      </section>
      {canShowSubtotal && <section><h2>{copy.dailyOrders}</h2>
        <ReportingChart dates={d.daily.map(p => p.date)} line={{ label: count, values: d.daily.map(p => partial && p.recordedOrders === 0 ? null : p.recordedOrders), format }} title={count} locale={locale} allowEmptyPeriod={!partial}/>
      </section>}
    </>
  }
  if (disconnected) content = <section className="reportPending"><h2>{copy.purchase}</h2><p>{copy.disconnected}</p></section>

  return <main className="reportPage"><h1>{copy.title}</h1><div className="reportFilters">
    <nav aria-label={copy.choose}>{(Object.keys(tabs) as Tab[]).map(t=><button key={t} type="button" aria-pressed={t===tab} onClick={() => {
      if (t !== tab) { setResponse(undefined); setTab(t) }
    }}>{tabs[t]}</button>)}</nav>
    <label>{copy.period} <select value={period} onChange={e=>{setResponse(undefined);setPeriod(Number(e.target.value));setExpanded(false)}}>{[[1,periodInfo && !live ? copy.yesterday : copy.todayPeriod],[7,copy.lastSeven],[30,copy.lastThirty]].map(([v,label])=><option key={v} value={v}>{label}</option>)}</select></label>
    {live && <button type="button" onClick={() => retry(n => n + 1)}>{copy.refresh}</button>}
    </div>
    <p className="reportPeriod">
      {tab === 'students' && periodInfo && !live && copy.historical}
      {periodInfo && <strong>{periodInfo.startDate} – {periodInfo.endDate} · </strong>}
      {live ? <>{copy.liveHint}{asOf && <> · {asOf}</>}</> : periodInfo && copy.historyHint}
    </p>
    {tab !== 'orders' && <>
      <p className="reportHint">{copy.consentHint}</p>
      <details className="reportScope">
        <summary>{copy.about}</summary>
        <p>{copy.consentDetails}</p>
      </details>
      {coverageIssue ? notice(coverageIssue) : coverage === 'unavailable' && <p className="reportNotice" role="status">
        {copy.noCoverage}
      </p>}
      {!coverageIssue && incomplete && <p className="reportNotice" role="status">
        {coverage === 'partial'
          ? copy.partial
          : copy.unverified}
        {' '}{copy.observedHint}
        {coverageDates}
      </p>}
    </>}
    {disconnected ? content : report === undefined ? <p role="status">{copy.loading}</p>
      : report.tab === 'failed' ? <div>{notice(report.diagnostic)}{reload}</div> : content}
  </main>
}
