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
type Tab = 'students' | 'course-views' | 'orders'
type Report = { tab: 'students'; data: StudentReport } | { tab: 'course-views'; data: CourseReport }

async function fetchReport(tab: Exclude<Tab, 'orders'>, period: number, signal: AbortSignal): Promise<Report | null> {
  const url = '/api/reporting/' + tab + '?period=' + period
  if (tab === 'students') {
    const res = await boRequest<StudentReport>(url, { signal })
    return res.success ? { tab, data: res.data } : null
  }
  const res = await boRequest<CourseReport>(url, { signal })
  return res.success ? { tab, data: res.data } : null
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
  const key = [tab, period, attempt].join('/')
  useEffect(() => {
    const controller = new AbortController()
    if (tab === 'orders') return () => controller.abort()
    void fetchReport(tab, period, controller.signal).then(report => {
      if (!controller.signal.aborted) setResponse({ key, report })
    })
    return () => controller.abort()
  }, [tab, period, key])
  const report = response?.key === key ? response.report : undefined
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
    content = <>
      <dl className="reportKpis">{kpi(L('独立访客', 'Unique visitors'), valueText(d.uniqueVisitors))}{kpi(L('新增注册', 'New registrations'), valueText(d.newRegistrations))}{kpi(L('新增付费学员', 'New paying students'), valueText(d.newPayingStudents))}</dl>
      {d.newPayingStudents == null && <details className="reportNote"><summary>{L('数据说明', 'Data notes')}</summary><p>{L('新增付费学员数据待接入。', 'New paying student data is not connected yet.')}</p></details>}
      <p>{L('截至期末注册学员总数', 'Total registered students at period end')} · {valueText(d.totalRegisteredStudents)}</p>
      <section><h2>{L('每日用户活动', 'Daily user activity')}</h2><div className="reportControls">
        {(Object.keys(activities) as (keyof typeof activities)[]).map(s => <button key={s} type="button" aria-pressed={series === s} onClick={() => setSeries(s)}>{activities[s]}</button>)}
      </div>{stats(d.daily.map(p => ({ date: p.date, value: p[series] })))}<ReportingChart dates={d.daily.map(p => p.date)} line={{ label: activities[series], values: d.daily.map(p => p[series]), format }} title={activities[series]} locale={locale}/></section>
      {[d.uniqueVisitors,d.newRegistrations,d.totalRegisteredStudents].includes(null) && reload}
    </>
  } else if (report?.tab === 'course-views') {
    const d = report.data
    const views = L('总浏览量', 'Total views')
    const viewers = L('独立访客', 'Unique viewers')
    content = <><dl className="reportKpis">{kpi(views,valueText(d.totalViews))}{kpi(viewers,valueText(d.uniqueViewers))}{kpi(L('被浏览课程数','Courses viewed'),valueText(d.coursesViewed))}</dl>
      <div className="reportCourseGrid"><section><h2>{L('每日课程浏览量','Daily course views')}</h2>{stats(d.daily.map(p => ({ date: p.date, value: p.views })))}<ReportingChart dates={d.daily.map(p=>p.date)} line={{ label: views, values: d.daily.map(p=>p.views), format }} title={views} locale={locale}/></section>
      <section><h2>{L('课程浏览排行','Course ranking')}</h2>{!d.courses?.length ? <p>{d.courses == null || d.totalViews == null ? unavailable : L('此期间没有课程浏览记录','No courses viewed in this period')}</p> :
        <><p className="reportHint">{L('按总浏览量排序。各课程独立访客不可相加。','Ranked by total views. Unique viewers across courses cannot be added together.')}</p>
        {d.totalViews != null && d.totalViews > 0 && <p className="reportInsight">{L('排名第一课程的浏览量占总浏览量','Top course share of total views')} · <strong>{(d.courses[0].totalViews / d.totalViews * 100).toLocaleString(locale, { maximumFractionDigits: 1 })}%</strong></p>}
        <div className="reportRankingHead"><span>{L('课程','Course')}</span><span>{L('浏览量 / 独立访客','Views / viewers')}</span><span>{L('平均次数','Avg. views')}</span></div>
        <ol className="reportRanking">{(expanded ? d.courses : d.courses.slice(0,5)).map((row, i) => <li key={row.courseId}>
          <div className="reportRankTitle"><span className="reportRankNumber">{i + 1}</span><strong>{row.courseName || row.courseId}</strong></div>
          <div className="reportCompare" aria-label={views + ': ' + format(row.totalViews) + ', ' + viewers + ': ' + valueText(row.uniqueViewers)}><div className="reportCompareTrack"><div className="reportViewsBar" style={{ width: `${d.courses![0].totalViews ? row.totalViews / d.courses![0].totalViews * 100 : 0}%` }}/>{row.uniqueViewers != null && <div className="reportViewersBar" style={{ width: `${d.courses![0].totalViews ? row.uniqueViewers / d.courses![0].totalViews * 100 : 0}%` }}/>}</div><span>{views}: {format(row.totalViews)} · {viewers}: {valueText(row.uniqueViewers)}</span></div>
          <div className="reportRatio"><span className="reportMobileLabel">{L('平均每位访客浏览次数','Average views per viewer')}</span>{row.uniqueViewers == null ? unavailable : row.uniqueViewers === 0 ? '—' : (row.totalViews / row.uniqueViewers).toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + L(' 次 / 位访客',' views / viewer')}</div>
        </li>)}</ol>
        {d.courses.length > 5 && <button type="button" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>{expanded ? L('显示前五','Show top 5') : L('查看全部','View all') + ' ('+d.courses.length+')'}</button>}</>}</section>
      </div>{(d.totalViews == null || d.uniqueViewers == null || d.coursesViewed == null || d.courses == null) && reload}</>
  }
  if (tab === 'orders') content = <section className="reportPending"><h2>{L('购买概览','Purchase overview')}</h2><p>{L('订单数据待接入。','Order data is not connected yet.')}</p></section>

  return <main className="reportPage"><h1>{L('报表','Reporting')}</h1><div className="reportFilters">
    <nav aria-label={L('选择报表','Choose report')}>{(Object.keys(tabs) as Tab[]).map(t=><button key={t} type="button" aria-pressed={t===tab} onClick={()=>setTab(t)}>{tabs[t]}</button>)}</nav>
    <label>{L('统计周期','Period')} <select value={period} onChange={e=>{setPeriod(Number(e.target.value));setExpanded(false)}}>{[[1,L('昨天','Yesterday')],[7,L('最近 7 天','Last 7 days')],[30,L('最近 30 天','Last 30 days')]].map(([v,label])=><option key={v} value={v}>{label}</option>)}</select></label>
    </div>{tab !== 'orders' && <details className="reportScope"><summary>{L('统计口径','About these metrics')}</summary><p>{L('访客和课程浏览统计仅包含同意可选分析的访客，不包括拒绝采集的访问；注册及付费学员统计不受此同意设置影响。', 'Only visitors who allowed optional analytics are included in visitor and course-view counts; registration and payment counts do not depend on this consent.')}</p></details>}{report && <p>{report.data.startDate} – {report.data.endDate} · {report.data.timeZone}{report.data.coverageStartDate && <> · {L('访客数据起始日','Visitor data available from')} {report.data.coverageStartDate}</>}</p>}
    {tab === 'orders' ? content : report === undefined ? <p role="status">{L('加载中…','Loading…')}</p> : report === null ? <div role="status"><p>{unavailable}</p>{reload}</div> : content}</main>
}
