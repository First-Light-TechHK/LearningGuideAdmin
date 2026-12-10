import { useEffect, useRef, useState } from 'react'

type Series = { label: string; values: (number | null)[]; format: (n: number) => string }
type Props = { dates: string[]; line: Series; bars?: Series; locale: string; title: string; allowEmptyPeriod?: boolean }

export function ReportingChart({ dates, line, locale, title, allowEmptyPeriod = true }: Props) {
  const [active, select] = useState<number | null>(null)
  const [width, setWidth] = useState(740)
  const figure = useRef<HTMLElement>(null)
  const defined = line.values.filter((v): v is number => v != null)
  const empty = allowEmptyPeriod && defined.length === line.values.length && defined.every(v => v === 0)
  const showPlot = defined.length > 0 && !empty
  useEffect(() => {
    const element = figure.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(entries => setWidth(Math.max(220, Math.round(entries[0].contentRect.width))))
    observer.observe(element)
    return () => observer.disconnect()
  }, [showPlot])
  const L = (zh: string, en: string) => locale === 'zh-CN' ? zh : en
  if (!defined.length) return <p role="status">{L('此数据源暂不可用', 'Data source unavailable')}</p>
  if (empty) return <p role="status">{L('所选期间暂无活动', 'No activity in this period')}</p>
  const max = Math.max(1, ...defined)
  const step = Math.max(1, Math.ceil(max / 4))
  const ceiling = step * 4
  const x = (i: number) => dates.length === 1 ? (width + 43) / 2 : 43 + i * (width - 62) / (dates.length - 1)
  const y = (v: number) => 164 - 130 * v / ceiling
  const point = (i: number) => dates[i] + ' · ' + line.label + ' ' + (line.values[i] == null ? (L('数据暂不可用', 'Data unavailable')) : line.format(line.values[i]!))
  const last = dates.length - 1
  const ticks = Math.max(1, Math.min(last, 4, Math.floor((width - 62) / 64)))
  const labels = new Set(Array.from({ length: ticks + 1 }, (_, i) => Math.round(last * i / ticks)))
  const path = line.values.map((value, i) => {
    if (value == null) return ''
    const command = line.values[i - 1] == null ? 'M' : 'L'
    return command + x(i) + ',' + y(value)
  }).join(' ')
  return <figure className="reportPlot" ref={figure}>
    <figcaption>{line.label} <span className="reportChartHint">{L('点击或使用方向键查看每日数值', 'Select a point or use arrow keys for daily values')}</span></figcaption>
    <svg viewBox={`0 0 ${width} 200`} role="group" aria-label={title}>
      {[0, 1, 2, 3, 4].map(t => <g key={t}><line x1="43" x2={width - 19} y1={y(t * step)} y2={y(t * step)} stroke="#e1e7ee"/><text x="37" y={y(t * step)+3} textAnchor="end">{line.format(t * step)}</text></g>)}
      <path d={path} fill="none" stroke="#2461b5" strokeWidth="2"/>
      {dates.map((date, i) => <g key={date}>
        {line.values[i] != null && <circle cx={x(i)} cy={y(line.values[i]!)} r={active === i ? 4 : 2.5} fill="#2461b5"/>}
        {labels.has(i) && <text x={x(i)} y="184" textAnchor={last === 0 ? 'middle' : i === 0 ? 'start' : i === dates.length - 1 ? 'end' : 'middle'}>{date.slice(5)}</text>}
        <rect x={Math.max(40, x(i)-Math.max(5, (width - 62) / 2 / dates.length))} width={Math.max(10, (width - 62) / dates.length)} y="25" height="145" fill="transparent" tabIndex={0} role="button" aria-label={point(i)} onFocus={() => select(i)} onMouseEnter={() => select(i)} onClick={() => select(i)} onKeyDown={e => { if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); const next = Math.min(dates.length-1, Math.max(0, i + (e.key === 'ArrowRight' ? 1 : -1))); (e.currentTarget.parentElement?.parentElement?.querySelectorAll('[tabindex="0"]')[next] as SVGElement | undefined)?.focus(); select(next) } }}><title>{point(i)}</title></rect>
      </g>)}
    </svg>
    <output aria-live="polite">{active !== null && dates[active] ? point(active) : '\u00a0'}</output>
  </figure>
}
