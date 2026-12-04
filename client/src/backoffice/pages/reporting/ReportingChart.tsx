import { useState } from 'react'

type Series = { label: string; values: (number | null)[]; format: (n: number) => string }
type Props = { dates: string[]; line: Series; bars?: Series; locale: string; title: string }

function scale(values: (number | null)[]) {
  const defined = values.filter((v): v is number => v !== null)
  const high = Math.max(0, ...defined)
  const low = Math.min(0, ...defined)
  return { high, low, y: (n: number) => 154 - 124 * (n - low) / (high - low || 1) }
}

export function ReportingChart({ dates, line, bars, locale, title }: Props) {
  const [active, select] = useState<number | null>(null)
  const zh = locale === 'zh-CN'
  const x = (i: number) => 76 + ((i + 0.5) / dates.length) * 550
  const axis = scale(line.values)
  const barAxis = scale(bars?.values ?? [])
  const point = (i: number) => [dates[i], ...[bars, line].filter((s): s is Series => !!s).map(s =>
    s.label + ' ' + (s.values[i] === null ? '—' : s.format(s.values[i]!)))].join(' · ')
  let previous = false
  const path = line.values.map((value, i) => {
    if (value === null) { previous = false; return '' }
    const command = previous ? 'L' : 'M'
    previous = true
    return command + x(i) + ',' + axis.y(value)
  }).join(' ')
  const values = [...line.values, ...(bars?.values ?? [])]
  const noValues = values.every(v => v === null || v === 0)
  if (noValues) return <p role="status">{values.length > 0 && values.every(v => v === null)
    ? (zh ? '此数据源暂不可用' : 'Data source unavailable')
    : (zh ? '所选期间暂无活动' : 'No activity in this period')}</p>
  return <figure className="reportPlot">
    <figcaption>{bars && <span className="reportBarsKey">{bars.label}　</span>}{line.label}</figcaption>
    <svg viewBox="0 0 740 196" role="group" aria-label={title} onMouseLeave={() => select(null)}>
      {[0, 0.5, 1].map(t => <g key={t}>
        <line x1="76" x2="626" y1={154 - t * 124} y2={154 - t * 124} stroke="#e1e7ee"/>
        <text x="70" y={158 - t * 124} textAnchor="end">{bars ? bars.format(t * barAxis.high) : line.format(axis.low + t * (axis.high-axis.low))}</text>
        {bars && <text x="635" y={158 - t * 124}>{line.format(axis.low + t * (axis.high-axis.low))}</text>}
      </g>)}
      {bars?.values.map((n,i) => n !== null && <rect key={dates[i]} x={x(i)-85/dates.length} y={barAxis.y(n)} width={170/dates.length} height={154-barAxis.y(n)} fill="#3272c9"/>)}
      <path d={path} fill="none" stroke={bars ? '#713fa8' : '#2461b5'} strokeWidth="2.5"/>
      {dates.map((date,i) => <g key={date}>
        {line.values[i] !== null && <circle cx={x(i)} cy={axis.y(line.values[i]!)} r="3" fill={bars ? '#713fa8' : '#2461b5'}/>}
        {(i % Math.ceil(dates.length / 7) === 0 || i === dates.length-1) && <text x={x(i)} y="182" textAnchor="middle">{date.slice(5)}</text>}
        <rect x={x(i)-275/dates.length} width={550/dates.length} y="22" height="140" fill="transparent"
          tabIndex={0} role="img" aria-label={point(i)} onFocus={() => select(i)} onBlur={() => select(null)} onMouseEnter={() => select(i)}>
          <title>{point(i)}</title>
        </rect>
      </g>)}
    </svg>
    <output aria-live="polite">{active !== null && dates[active] ? point(active) : ' '}</output>
  </figure>
}
