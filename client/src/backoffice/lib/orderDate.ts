import type { Locale } from './i18n/config'

const zone = 'Asia/Hong_Kong'
const dates = {
  'en-GB': new Intl.DateTimeFormat('en-GB', { timeZone: zone, year: 'numeric', month: 'short', day: 'numeric' }),
  'zh-CN': new Intl.DateTimeFormat('zh-CN', { timeZone: zone, dateStyle: 'long' }),
}
const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

// A calendar day may describe a legacy service period. A clock time must
// include its offset so parsing never falls back to the operator's time zone.
function orderDate(value: string | null | undefined) {
  if (!value) return null
  const match = /^(\d{4}-\d{2}-\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2}))?$/i.exec(value)
  if (!match) return null
  const calendar = new Date(match[1])
  if (!Number.isFinite(calendar.getTime()) || calendar.toISOString().slice(0, 10) !== match[1]) return null
  const instant = new Date(value)
  return Number.isFinite(instant.getTime()) ? instant : null
}

function dateText(locale: Locale, date: Date) {
  // Some Intl releases abbreviate September as Sept. Portal uses Sep.
  return dates[locale].format(date).replace(' Sept ', ' Sep ')
}

export function formatOrderDate(locale: Locale, value?: string | null) {
  const date = orderDate(value)
  return date ? dateText(locale, date) : '—'
}

export function formatOrderDateTime(locale: Locale, value?: string | null) {
  const date = orderDate(value)
  if (!date) return '—'
  if (value?.length === 10) return dateText(locale, date)
  return dateText(locale, date) + (locale === 'zh-CN' ? ' ' : ', ') + clock.format(date)
}
