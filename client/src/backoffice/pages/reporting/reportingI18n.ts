import type { Locale } from '../../lib/i18n/config'
import { getMessages, t, type Messages } from '../../lib/i18n/messages'

type ParametersByKey = {
  observed: { label: string }
  datedSubtotal: { label: string }
  perViewer: { value: string }
  viewAll: { count: number }
  chartPoint: { date: string; label: string; value: string }
  comparison: { views: string; total: string; viewers: string; unique: string }
}

// Only presentation belongs here. Eligibility, coverage and Hong Kong day
// boundaries are report facts, and must not depend on the display language.
export function reportingI18n(locale: Locale) {
  const copy = getMessages(locale).reporting
  const message = <K extends keyof ParametersByKey & keyof Messages['reporting']>(
    key: K, vars: ParametersByKey[K],
  ) => t(locale, `reporting.${key}`, vars)
  const number = new Intl.NumberFormat(locale)
  const decimal = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 })
  const percentage = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 })
  const fixed = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  return {
    copy,
    number: number.format,
    metric: (value: number | null | undefined) => value == null ? copy.unavailable : number.format(value),
    average: decimal.format,
    percentage: percentage.format,
    currency: (value: number, currency: string) => new Intl.NumberFormat(locale, { style: 'currency', currency }).format(value),
    // Keep the cents exact even at the upper end of the safe integer range.
    usdMinor: (cents: number) => new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD' })
      .formatToParts(Math.trunc(cents / 100))
      .map(part => part.type === 'fraction' ? String(Math.abs(cents % 100)).padStart(2, '0') : part.value).join(''),
    observed: (label: string) => message('observed', { label }),
    datedSubtotal: (label: string) => message('datedSubtotal', { label }),
    perViewer: (ratio: number) => message('perViewer', { value: fixed.format(ratio) }),
    viewAll: (count: number) => message('viewAll', { count }),
    chartPoint: (date: string, label: string, value: string) => message('chartPoint', { date, label, value }),
    comparison: (total: number, unique: number | null) => message('comparison', {
      views: copy.views, total: number.format(total), viewers: copy.viewers,
      unique: unique == null ? copy.unavailable : number.format(unique),
    }),
  }
}
