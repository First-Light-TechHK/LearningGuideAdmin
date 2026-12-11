import { useEffect, useState } from 'react'
import { boRequest } from '../../lib/api'
import { useLocale } from '../../lib/navigation'
import { ReportingChart } from './ReportingChart'
import './reporting.css'

type Metric = number | null
type Period = {
  startDate: string; endDate: string; timeZone: string
  ordersAvailable?: boolean
  coverageStartDate?: string | null
  coverageVerifiedThrough?: string | null
  coverageStatus?: 'complete' | 'partial' | 'unverified' | 'unavailable'
}
type OrderReport = Period & {
  scope: 'order_records'; recordedOrders: number; recordedAmountMinor?: number; currency: 'USD'; undatedOrders: number
  daily: { date: string; recordedOrders: number }[]
}
type StudentReport = Period & {
  uniqueVisitors: Metric; newRegistrations: Metric; newPayingStudents: Metric; totalRegisteredStudents: Metric
  todayRegistrations?: Metric; todayDate?: string
  daily: { date: string; visitors: Metric; registrations: Metric; paying: Metric }[]
}
type CourseReport = Period & {
  totalViews: Metric; uniqueViewers: Metric; coursesViewed: Metric
  daily: { date: string; views: Metric }[]
  courses: { courseId: string; courseName: string; totalViews: number; uniqueViewers: Metric }[] | null
}
type Tab = 'students' | 'course-views' | 'orders'
type Report = { tab: 'students'; data: StudentReport } | { tab: 'course-views'; data: CourseReport } | { tab: 'orders'; data: OrderReport }

async function fetchReport(tab: Tab, period: number, signal: AbortSignal): Promise<Report | null> {
  const params = new URLSearchParams({ period: String(period) })
  if (tab !== 'orders') params.set('coverage', 'observed')
  const url = '/api/reporting/' + tab + '?' + params.toString()
  if (tab === 'students') {
    const res = await boRequest<StudentReport>(url, { signal })
    return res.success ? { tab, data: res.data } : null
  }
  if (tab === 'orders') {
    const res = await boRequest<OrderReport>(url, { signal })
    return res.success && res.data?.scope === 'order_records' ? { tab, data: res.data } : null
  }
  const res = await boRequest<CourseReport>(url, { signal })
  return res.success ? { tab, data: res.data } : null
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
  const L = (zh: string, en: string) => locale === 'zh-CN' ? zh : en
  const tabs = { students: L('访客与学员', 'Visitors & Students'), 'course-views': L('课程浏览', 'Course Views'), orders: L('订单', 'Orders') }
  const activities = { visitors: L('访客', 'Visitors'), registrations: L('注册', 'Registrations'), paying: L('首次付费', 'Paying') }
  const [tab, setTab] = useState<Tab>('students')
  const [period, setPeriod] = useState(7)
  const [series, setSeries] = useState<keyof typeof activities>('visitors')
  const [expanded, setExpanded] = useState(false)
  const [attempt, retry] = useState(0)
  const [response, setResponse] = useState<{ key: string; report: Report | null }>()
  // Older Portal deployments do not yet expose the orders endpoint.
  const [ordersAvailable, setOrdersAvailable] = useState<boolean>()
  const disconnected = tab === 'orders' && ordersAvailable === false
  const key = [tab, period, attempt].join('/')
  useEffect(() => {
    if (disconnected) return
    const controller = new AbortController()
    void fetchReport(tab, period, controller.signal).then(report => {
      if (controller.signal.aborted) return
      if (report && report.tab !== 'orders') setOrdersAvailable(report.data.ordersAvailable === true)
      setResponse({ key, report })
    })
    return () => controller.abort()
  }, [tab, period, key, disconnected])
  const report = !disconnected && response?.key === key ? response.report : undefined
  const periodInfo = report?.data
  const coverage = report?.tab === 'course-views' ? courseCoverage(report.data) : periodInfo?.coverageStatus
  const incomplete = coverage === 'partial' || coverage === 'unverified'
  const observedLabel = (label: string) => incomplete ? label + L('（已采集）', ' (observed)') : label
  const unavailable = L('数据暂不可用', 'Data unavailable')
  const format = (value: number) => value.toLocaleString(locale)
  const valueText = (value: Metric) => value == null ? unavailable : format(value)
  const kpi = (label: string, value: string) => <div className="reportKpi" key={label}><dt>{label}</dt><dd>{value === unavailable ? <span title={unavailable} aria-label={unavailable}>—</span> : value}</dd></div>
  const reload = <button type="button" onClick={() => retry(attempt + 1)}>{L('重试', 'Retry')}</button>
  const stats = (points: { date: string; value: Metric }[]) => {
    if (!points.length || points.some(p => p.value == null)) return null
    if (points.every(p => p.value === 0)) return null
    const peak = points.reduce((best, p) => p.value! > best.value! ? p : best)
    return <div className="reportStats"><span>{L('每日平均', 'Average per day')} <strong>{(points.reduce((sum, p) => sum + p.value!, 0) / points.length).toLocaleString(locale, { maximumFractionDigits: 1 })}</strong></span><span>{L('峰值', 'Peak')} <strong>{format(peak.value!)}</strong> · {peak.date}</span></div>
  }
  let content
  if (report?.tab === 'students') {
    const d = report.data
    const endDay = epochDay(d.endDate)
    const todayDate = endDay !== null && epochDay(d.todayDate) === endDay + 1 ? d.todayDate : undefined
    const todayRegistrations = todayDate && typeof d.todayRegistrations === 'number' && Number.isSafeInteger(d.todayRegistrations) && d.todayRegistrations >= 0
      ? d.todayRegistrations
      : null
    content = <>
      <p>{L('今日新增注册', 'New registrations today')} · <strong>{valueText(todayRegistrations)}</strong>
        {todayDate && <> · <time dateTime={todayDate}>{todayDate}</time> {L('香港时间，截至本次查询', 'Hong Kong time, as of this query')}</>}
      </p>
      <dl className="reportKpis">{kpi(observedLabel(L('独立访客', 'Unique visitors')), valueText(d.uniqueVisitors))}{kpi(L('新增注册', 'New registrations'), valueText(d.newRegistrations))}{kpi(L('新增付费学员', 'New paying students'), valueText(d.newPayingStudents))}</dl>
      {d.newPayingStudents == null && <details className="reportNote"><summary>{L('数据说明', 'Data notes')}</summary><p>{L('缺少可核实的历史付款记录，暂无法统计首次付费。', 'First-time payer counts require verified payment history.')}</p></details>}
      <p>{L('截至期末注册学员总数', 'Total registered students at period end')} · {valueText(d.totalRegisteredStudents)}</p>
      <section><h2>{L('每日用户活动', 'Daily user activity')}</h2><div className="reportControls">
        {(Object.keys(activities) as (keyof typeof activities)[]).map(s => <button key={s} type="button" aria-pressed={series === s} onClick={() => setSeries(s)}>{activities[s]}</button>)}
      </div>{(series !== 'visitors' || !incomplete) && stats(d.daily.map(p => ({ date: p.date, value: p[series] })))}<ReportingChart dates={d.daily.map(p => p.date)} line={{ label: activities[series], values: d.daily.map(p => p[series]), format }} title={activities[series]} locale={locale}/></section>
      {[d.uniqueVisitors,d.newRegistrations,d.totalRegisteredStudents].includes(null) && reload}
    </>
  } else if (report?.tab === 'course-views') {
    const d = report.data
    const views = L('总浏览量', 'Total views')
    const viewers = L('独立访客', 'Unique viewers')
    const unavailableCoverage = coverage === 'unavailable'
    const metricText = (value: Metric) => valueText(unavailableCoverage ? null : value)
    const dailyViews = d.daily.map(({ date, views }) => ({ date, value: unavailableCoverage ? null : views }))
    const ranking = unavailableCoverage ? null : d.courses
    const emptyRankingText = {
      'verified-empty': L('此期间没有课程浏览记录', 'No courses viewed in this period'),
      'observed-empty': L('已核实日期暂无课程浏览，其他日期数据未核实。', 'No course views on verified dates. Other dates have not been verified.'),
      unavailable,
    }
    content = <><dl className="reportKpis">{kpi(observedLabel(views),metricText(d.totalViews))}{kpi(observedLabel(viewers),metricText(d.uniqueViewers))}{kpi(observedLabel(L('被浏览课程数','Courses viewed')),metricText(d.coursesViewed))}</dl>
      <div className="reportCourseGrid"><section><h2>{L('每日课程浏览量','Daily course views')}</h2>{coverage === 'complete' && stats(dailyViews)}<ReportingChart dates={dailyViews.map(p=>p.date)} line={{ label: views, values: dailyViews.map(p=>p.value), format }} title={views} locale={locale} allowEmptyPeriod={coverage === 'complete'}/></section>
      <section><h2>{L('课程浏览排行','Course ranking')}</h2>{!ranking?.length ? <p>{emptyRankingText[emptyCourseRanking(d, coverage)]}</p> :
        <><p className="reportHint">{L('按总浏览量排序。各课程独立访客不可相加。','Ranked by total views. Unique viewers across courses cannot be added together.')}</p>
        {d.totalViews != null && d.totalViews > 0 && <p className="reportInsight">{L('排名第一课程的浏览量占总浏览量','Top course share of total views')} · <strong>{(ranking[0].totalViews / d.totalViews * 100).toLocaleString(locale, { maximumFractionDigits: 1 })}%</strong></p>}
        <div className="reportRankingHead"><span>{L('课程','Course')}</span><span>{L('浏览量 / 独立访客','Views / viewers')}</span><span>{L('平均次数','Avg. views')}</span></div>
        <ol className="reportRanking">{(expanded ? ranking : ranking.slice(0,5)).map((row, i) => <li key={row.courseId}>
          <div className="reportRankTitle"><span className="reportRankNumber">{i + 1}</span><strong>{row.courseName || row.courseId}</strong></div>
          <div className="reportCompare" aria-label={views + ': ' + format(row.totalViews) + ', ' + viewers + ': ' + valueText(row.uniqueViewers)}><div className="reportCompareTrack"><div className="reportViewsBar" style={{ width: `${ranking[0].totalViews ? row.totalViews / ranking[0].totalViews * 100 : 0}%` }}/>{row.uniqueViewers != null && <div className="reportViewersBar" style={{ width: `${ranking[0].totalViews ? row.uniqueViewers / ranking[0].totalViews * 100 : 0}%` }}/>}</div><span>{views}: {format(row.totalViews)} · {viewers}: {valueText(row.uniqueViewers)}</span></div>
          <div className="reportRatio"><span className="reportMobileLabel">{L('平均每位访客浏览次数','Average views per viewer')}</span>{row.uniqueViewers == null ? unavailable : row.uniqueViewers === 0 ? '—' : (row.totalViews / row.uniqueViewers).toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + L(' 次 / 位访客',' views / viewer')}</div>
        </li>)}</ol>
        {ranking.length > 5 && <button type="button" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>{expanded ? L('显示前五','Show top 5') : L('查看全部','View all') + ' ('+ranking.length+')'}</button>}</>}</section>
      </div>{(unavailableCoverage || d.totalViews == null || d.uniqueViewers == null || d.coursesViewed == null || d.courses == null) && reload}</>
  }
  if (report?.tab === 'orders') {
    const d = report.data
    const hasUndatedOrders = d.undatedOrders > 0
    const canShowSubtotal = !hasUndatedOrders || d.recordedOrders > 0
    const subtotalLabel = hasUndatedOrders ? L('（有付款时间的小计）', ' (dated subtotal)') : ''
    const count = L('已付款订单记录', 'Paid order records') + subtotalLabel
    const amount = L('已付款订单总额', 'Paid order total') + subtotalLabel
    const amountMinor = d.recordedAmountMinor
    const orderAmount = canShowSubtotal && d.currency === 'USD' && amountMinor != null && Number.isSafeInteger(amountMinor) && amountMinor >= 0
      ? new Intl.NumberFormat(locale, { style: 'currency', currency: d.currency }).format(amountMinor / 100)
      : unavailable
    content = <>
      <p className="reportNotice">{L('测试环境 · 数据来自订单管理，可能含测试交易。按付款日统计，后续退款不扣减原订单笔数或金额。', 'Test environment · Order Management may include test transactions. Counts and amounts reflect the original payment date, even if refunded later.')}</p>
      <dl className="reportKpis">
        {kpi(count + ' · ' + d.currency, valueText(canShowSubtotal ? d.recordedOrders : null))}
        {kpi(amount + ' · ' + d.currency, orderAmount)}
        {kpi(L('净收款', 'Net collected') + ' · ' + d.currency, unavailable)}
      </dl>
      <p className="reportHint">{L('缺少正式交易标识和逐笔退款成功时间，暂无法核算净收款。', 'Net collected requires live transaction identifiers and the successful refund date for each refund.')}</p>
      {hasUndatedOrders && <p className="reportNotice" role="status">{L('部分历史记录缺少付款时间，无法判断是否属于本期。只显示有付款时间的小计，图中空缺不代表零。全部历史缺少付款时间的记录', 'Some historical records lack a payment date and cannot be assigned to this period. Only dated subtotals are shown, and gaps do not mean zero. Undated records across all history')} · {format(d.undatedOrders)}</p>}
      <section><h2>{L('每日已付款订单', 'Daily paid orders')}</h2>
        <ReportingChart dates={d.daily.map(p => p.date)} line={{ label: count, values: d.daily.map(p => hasUndatedOrders && p.recordedOrders === 0 ? null : p.recordedOrders), format }} title={count} locale={locale} allowEmptyPeriod={!hasUndatedOrders}/>
      </section>
    </>
  }
  if (disconnected) content = <section className="reportPending"><h2>{L('购买概览','Purchase overview')}</h2><p>{L('订单数据待接入。','Order data is not connected yet.')}</p></section>

  return <main className="reportPage"><h1>{L('报表','Reporting')}</h1><div className="reportFilters">
    <nav aria-label={L('选择报表','Choose report')}>{(Object.keys(tabs) as Tab[]).map(t=><button key={t} type="button" aria-pressed={t===tab} onClick={()=>setTab(t)}>{tabs[t]}</button>)}</nav>
    <label>{L('统计周期','Period')} <select value={period} onChange={e=>{setPeriod(Number(e.target.value));setExpanded(false)}}>{[[1,L('昨天','Yesterday')],[7,L('最近 7 天','Last 7 days')],[30,L('最近 30 天','Last 30 days')]].map(([v,label])=><option key={v} value={v}>{label}</option>)}</select></label>
    </div>
    <p className="reportPeriod">
      {tab === 'students' && L('历史统计 · ', 'Historical period · ')}
      {periodInfo && <strong>{periodInfo.startDate} – {periodInfo.endDate} · </strong>}
      {L('香港时间，截至昨天，不含今天', 'Hong Kong time, through yesterday. Today is excluded.')}
    </p>
    {tab !== 'orders' && <>
      <p className="reportHint">{L('访客按同意分析的浏览器标识去重，包含已登录和未登录的访问。', 'Visitors include signed-in and anonymous visits, counted once per consenting browser ID.')}</p>
      <details className="reportScope">
        <summary>{L('统计口径','About these metrics')}</summary>
        <p>{L('访客和课程浏览只统计同意可选分析的访问。注册及首次付费不受此设置影响。','Only visitors who allowed optional analytics are included in visitor and course-view counts. Registration and payment counts do not depend on this consent.')}</p>
      </details>
      {coverage === 'unavailable' && <p className="reportNotice" role="status">
        {L('本期没有可用的浏览数据。请检查采集开关、起始日和已核实的日期范围。', 'No browsing data is available for this period. Check collection settings, the start date and verified dates.')}
      </p>}
      {incomplete && <p className="reportNotice" role="status">
        {coverage === 'partial'
          ? L('本期仅部分日期已采集。', 'Collection covers part of this period.')
          : L('本期浏览数据尚未完整核实。','Browsing data for this period is not fully verified.')}
        {' '}{L('仅展示已采集的浏览数据，图中空缺不代表 0。','Only observed traffic is shown. Gaps do not mean zero.')}
        {periodInfo?.coverageStartDate && <> · {L('浏览采集起始日','Visitor data available from')} {periodInfo.coverageStartDate}</>}
        {periodInfo?.coverageVerifiedThrough && <> · {L('已核实至','Verified through')} {periodInfo.coverageVerifiedThrough}</>}
      </p>}
    </>}
    {disconnected ? content : report === undefined ? <p role="status">{L('加载中…','Loading…')}</p>
      : report === null ? <div role="status"><p>{unavailable}</p>{reload}</div> : content}
  </main>
}
