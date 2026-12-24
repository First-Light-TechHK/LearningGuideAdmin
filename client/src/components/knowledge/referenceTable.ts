export type Cell = string | number | null | { n: number; format: string }
type Data = { v: 1; headers: string[]; rows: Cell[][] }
export function decodeTable(source: string): Data | undefined {
  try {
    const data: Data = JSON.parse(source)
    if (data?.v === 1 && Array.isArray(data.headers) && data.headers.every(h => typeof h === 'string')
      && Array.isArray(data.rows) && data.rows.every(r => Array.isArray(r) && r.length === data.headers.length &&
        r.every(v => v == null || typeof v === 'string' || typeof v === 'number' ||
          (typeof v.n === 'number' && /^0(?:\.0{1,8})?%?$/.test(v.format))))) return data
  } catch { return }
}
export function validTable(source: string) {
  const data = decodeTable(source)
  if (!data || source.length > 64000 || !data.headers.length || data.headers.length > 32 || data.rows.length > 200 ||
    data.headers.length * data.rows.length > 3200) return false
  const keys = data.headers.map(v => v.normalize('NFKC').trim().toLowerCase())
  return keys.every(v => v && v.length <= 1000) && keys.length === new Set(keys).size &&
    data.rows.some(row => row.some(v => v !== null)) && data.rows.every(row => row.every(v => typeof v !== 'string' || v.length <= 1000))
}
export function cellText(value: Cell) {
  if (value === null) return ''
  if (typeof value !== 'object') return String(value)
  const percent = value.format.endsWith('%')
  return (value.n * (percent ? 100 : 1)).toFixed((value.format.match(/\.0+/)?.[0].length ?? 1) - 1) + (percent ? '%' : '')
}
export function parseCell(value: string): Cell {
  if (!value) return null
  if (value.startsWith("'") && value.length > 1) return value.slice(1)
  if (!/^-?(0|[1-9]\d*)(\.\d{1,8})?%?$/.test(value)) return value
  const percent = value.endsWith('%')
  const digits = value.replace(/%$/, '')
  const n = Number(digits)
  if (Math.abs(n) > Number.MAX_SAFE_INTEGER || digits.replace(/\D/g,'').length > 15) return value
  const format = '0' + (digits.includes('.') ? '.' + '0'.repeat(digits.split('.')[1].length) : '')
  return percent ? { n: n / 100, format: format + '%' } : format === '0' ? n : { n, format }
}
export const mathParts = (value: string) => value.split(/(\$[^$\n]+\$)/g)
