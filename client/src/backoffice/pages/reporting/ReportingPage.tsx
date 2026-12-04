import { useEffect, useState } from 'react'
import { boRequest } from '../../lib/api'
import { useLocale } from '../../lib/navigation'
import { ReportingChart } from './ReportingChart'
import './reporting.css'

type Metric = number | null
type Period = { startDate: string; endDate: string; timeZone: string; coverageStartDate?: string | null }
type StudentReport = Period & {
  uniqueVisitors: Metric; newRegistrations: Metric; newPayingStudents: Metric; totalRegisteredStudents: Metric
  daily: { date: string; visitors: Metric; registrations: Metric; paying: Metric }[]
}
type CourseReport = Period & {
  totalViews: Metric; uniqueViewers: Metric; coursesViewed: Metric
  daily: { date: string; views: Metric }[]
  courses: { courseId: string; courseName: string; totalViews: number; uniqueViewers: Metric }[] | null
}
type OrderReport = Period & {
  currency: string; currencies: string[]; paidOrders: Metric; netCollectedMinor: Metric
  daily: { date: string; paidOrders: Metric; netCollectedMinor: Metric }[]
}
type Report = { tab: 'students'; data: StudentReport } | { tab: 'course-views'; data: CourseReport } | { tab: 'orders'; data: OrderReport }

async function fetchReport(tab: Report['tab'], period: number, currency: string, signal: AbortSignal): Promise<Report | null> {
  const url = '/api/reporting/' + tab + '?period=' + period + (tab === 'orders' ? '&currency=' + encodeURIComponent(currency) : '')
  if (tab === 'students') {
    const res = await boRequest<StudentReport>(url, { signal })
    return res.success ? { tab, data: res.data } : null
  }
  if (tab === 'course-views') {
    const res = await boRequest<CourseReport>(url, { signal })
    return res.success ? { tab, data: res.data } : null
  }
  const res = await boRequest<OrderReport>(url, { signal })
  return res.success ? { tab, data: res.data } : null
}

export function ReportingPage() {
  const locale = useLocale()
  const tr = (zh: string, en: string) => locale === 'zh-CN' ? zh : en
  const tabs = { students: tr('访客与学员', 'Visitors & Students'), 'course-views': tr('课程浏览', 'Course Views'), orders: tr('订单', 'Orders') }
  const activities = { visitors: tr('访客', 'Visitors'), registrations: tr('注册', 'Registrations'), paying: tr('首次付费', 'Paying') }
  const [tab, setTab] = useState<Report['tab']>('students')
  const [period, setPeriod] = useState(7)
  const [currency, setCurrency] = useState('USD')
  const [series, setSeries] = useState<keyof typeof activities>('visitors')
  const [expanded, setExpanded] = useState(false)
  const [attempt, retry] = useState(0)
  const [response, setResponse] = useState<{ key: string; report: Report | null }>()
  const key = [tab, period, currency, attempt].join('/')
  useEffect(() => {
    const controller = new AbortController()
    void fetchReport(tab, period, currency, controller.signal).then(report => {
      if (!controller.signal.aborted) setResponse({ key, report })
    })
    return () => controller.abort()
  }, [tab, period, currency, key])
  const report = response?.key === key ? response.report : undefined
  const unavailable = tr('数据暂不可用', 'Data unavailable')
  const format = (value: number) => value.toLocaleString(locale)
  const valueText = (value: Metric) => value == null ? unavailable : format(value)
  const kpi = (label: string, value: string) => <div className="reportKpi" key={label}><dt>{label}</dt><dd>{value}</dd></div>
  const reload = <button type="button" onClick={() => retry(attempt + 1)}>{tr('重试', 'Retry')}</button>
  let content
  if (report?.tab === 'students') {
    const d = report.data
    content = <>
      <dl className="reportKpis">{kpi(tr('独立访客', 'Unique visitors'), valueText(d.uniqueVisitors))}{kpi(tr('新增注册', 'New registrations'), valueText(d.newRegistrations))}{kpi(tr('新增付费学员', 'New paying students'), valueText(d.newPayingStudents))}</dl>
      <p>{tr('访客统计覆盖同意访问统计的浏览器。','Visitor counts cover browsers that consented to analytics.')}</p>
      <p>{tr('截至期末注册学员总数', 'Total registered students at period end')} · {valueText(d.totalRegisteredStudents)}</p>
      <section><h2>{tr('每日用户活动', 'Daily user activity')}</h2><div className="reportControls">
        {(Object.keys(activities) as (keyof typeof activities)[]).map(s => <button key={s} type="button" aria-pressed={series === s} onClick={() => setSeries(s)}>{activities[s]}</button>)}
      </div><ReportingChart dates={d.daily.map(p => p.date)} line={{ label: activities[series], values: d.daily.map(p => p[series]), format }} title={activities[series]} locale={locale}/></section>
      {[d.uniqueVisitors,d.newRegistrations,d.newPayingStudents,d.totalRegisteredStudents].includes(null) && reload}
    </>
  } else if (report?.tab === 'course-views') {
    const d = report.data
    const views = tr('总浏览量', 'Total views')
    const viewers = tr('独立访客', 'Unique viewers')
    content = <><dl className="reportKpis">{kpi(views,valueText(d.totalViews))}{kpi(viewers,valueText(d.uniqueViewers))}{kpi(tr('被浏览课程数','Courses viewed'),valueText(d.coursesViewed))}</dl>
      <section><h2>{tr('每日课程浏览量','Daily course views')}</h2><ReportingChart dates={d.daily.map(p=>p.date)} line={{ label: views, values: d.daily.map(p=>p.views), format }} title={views} locale={locale}/></section>
      <section><h2>{tr('课程浏览排行','Course ranking')}</h2>{!d.courses?.length ? <p>{d.totalViews == null ? unavailable : tr('此期间没有课程浏览记录','No courses viewed in this period')}</p> :
        <><table><thead><tr><th>{tr('课程','Course')}</th><th>{views}</th><th>{viewers}</th></tr></thead><tbody>{(expanded ? d.courses : d.courses.slice(0,5)).map(row=><tr key={row.courseId}><td>{row.courseName || row.courseId}</td><td>{format(row.totalViews)}</td><td>{valueText(row.uniqueViewers)}</td></tr>)}</tbody></table>
        {d.courses.length > 5 && <button type="button" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>{expanded ? tr('显示前五','Show top 5') : tr('查看全部','View all') + ' ('+d.courses.length+')'}</button>}</>}</section>
      {d.totalViews == null && reload}</>
  } else if (report?.tab === 'orders') {
    const d = report.data
    const orderLabel = tr('已支付订单','Paid orders')
    const netLabel = tr('净收款','Net collected')+' ('+d.currency+')'
    const formatter = new Intl.NumberFormat(locale,{ style:'currency',currency:d.currency,currencyDisplay:'code' })
    const money = (n: number) => formatter.format(n / 10 ** (formatter.resolvedOptions().maximumFractionDigits ?? 2))
    content = <><h2>{tr('购买概览','Purchase overview')}</h2><label>{tr('交易币种','Currency')} <select value={d.currency} onChange={e=>setCurrency(e.target.value)}>{d.currencies.map(c=><option key={c}>{c}</option>)}</select></label>
      <dl className="reportKpis">{kpi(orderLabel,valueText(d.paidOrders))}{kpi(netLabel,d.netCollectedMinor == null ? unavailable : money(d.netCollectedMinor))}</dl>
      <section><h2>{tr('每日购买情况','Daily purchases')}</h2><ReportingChart dates={d.daily.map(p=>p.date)} bars={{ label:orderLabel, values:d.daily.map(p=>p.paidOrders),format }} line={{ label:netLabel,values:d.daily.map(p=>p.netCollectedMinor),format:money }} title={tr('订单与净收款','Orders and net collected')} locale={locale}/></section></>
  }
  return <main className="reportPage"><h1>{tr('报表','Reporting')}</h1><div className="reportFilters">
    <nav aria-label={tr('选择报表','Choose report')}>{(Object.keys(tabs) as Report['tab'][]).map(t=><button key={t} type="button" aria-pressed={t===tab} onClick={()=>setTab(t)}>{tabs[t]}</button>)}</nav>
    <label>{tr('统计周期','Period')} <select value={period} onChange={e=>{setPeriod(Number(e.target.value));setExpanded(false)}}>{[[1,tr('昨天','Yesterday')],[7,tr('最近 7 天','Last 7 days')],[30,tr('最近 30 天','Last 30 days')]].map(([v,label])=><option key={v} value={v}>{label}</option>)}</select></label>
    </div>{tab !== 'orders' && <p className="reportScope">{tr('访客和课程浏览统计仅包含同意可选分析的访客，不包括拒绝采集的访问；注册及付费学员统计不受此同意设置影响。', 'Only visitors who allowed optional analytics are included in visitor and course-view counts; registration and payment counts do not depend on this consent.')}</p>}{report && <p>{report.data.startDate} – {report.data.endDate} · {report.data.timeZone}{report.data.coverageStartDate && <> · {tr('访客数据起始日','Visitor data available from')} {report.data.coverageStartDate}</>}</p>}
    {report === undefined ? <p role="status">{tr('加载中…','Loading…')}</p> : report === null ? <div role="status"><p>{unavailable}</p>{reload}</div> : content}</main>
}
