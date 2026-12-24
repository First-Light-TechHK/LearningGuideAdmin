export type TableCell = string | number | null | { n: number; format: string };
export type ReferenceTable = { v: 1; headers: string[]; rows: TableCell[][] };
export const tableLimits = {
  rows: 200,
  columns: 32,
  cells: 3200,
  chars: 64000,
  cell: 1000,
};
const finite = (value: unknown) =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  Math.abs(value) <= Number.MAX_SAFE_INTEGER;
export function validCell(value: unknown): value is TableCell {
  if (value === null || finite(value)) return true;
  if (typeof value === 'string')
    return (
      value.length > 0 &&
      value.length <= tableLimits.cell &&
      ![...value].some((c) => c.charCodeAt(0) < 32 && !'\t\r\n'.includes(c))
    );
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { n, format } = value as Record<string, unknown>;
  return (
    Object.keys(value).length === 2 &&
    finite(n) &&
    typeof format === 'string' &&
    /^0(?:\.0{1,8})?%?$/.test(format)
  );
}
export function readTable(value: string): ReferenceTable {
  const invalid = () => new Error('invalid reference table');
  if (value.length > tableLimits.chars) throw invalid();
  let data: Partial<ReferenceTable>;
  try {
    data = JSON.parse(value) as Partial<ReferenceTable>;
  } catch {
    throw invalid();
  }
  if (!data || data.v !== 1 || Object.keys(data).length !== 3) throw invalid();
  const { headers, rows } = data;
  if (
    !Array.isArray(headers) ||
    !headers.length ||
    headers.length > tableLimits.columns ||
    headers.some((h) => typeof h !== 'string' || !h.trim() || !validCell(h)) ||
    new Set(headers.map((h) => h.trim().normalize('NFKC').toLowerCase()))
      .size !== headers.length ||
    !Array.isArray(rows) ||
    !rows.length ||
    rows.length > tableLimits.rows ||
    rows.length * headers.length > tableLimits.cells ||
    rows.some(
      (row) =>
        !Array.isArray(row) ||
        row.length !== headers.length ||
        !row.every(validCell),
    ) ||
    !rows.some((row) => row.some((c) => c !== null))
  )
    throw invalid();
  return { v: 1, headers, rows };
}
export function cellText(cell: TableCell): string {
  if (cell === null) return '';
  if (typeof cell !== 'object') return String(cell);
  const percent = cell.format.endsWith('%');
  const places = cell.format.match(/\.0+/)?.[0].length ?? 1;
  return (
    (cell.n * (percent ? 100 : 1)).toFixed(places - 1) + (percent ? '%' : '')
  );
}
