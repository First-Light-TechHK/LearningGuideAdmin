import * as XLSX from 'xlsx';
import {
  readTable,
  tableLimits,
  validCell,
  type TableCell,
} from '../ks/contract/reference-table';
import type { SheetRow } from './teaching-sheet-rows';
import { TeachingImportError } from './teaching-import-issues';

const numberLabel = 'Course reference number';
const start = 'Table start',
  end = 'Table end';
const reserved = /^\\*(Table start|Table end|Course reference number)$/;
const physicalLimit = 10000,
  cellLimit = 50000;
function tooLarge(sheet: string, cell: string): never {
  throw new TeachingImportError([{ sheet, cell, code: 'tableLimit' }]);
}
export function tableSheet(entries: readonly string[][], name: string) {
  const data: TableCell[][] = [];
  let cells = 0;
  for (const [code, title, description, value] of entries.length
    ? entries
    : [['', '', '', '']]) {
    const table = value
      ? readTable(value)
      : { headers: ['', ''], rows: [[null, null]] };
    data.push(
      [numberLabel, code],
      ['Name', title],
      ['Explanation', description],
      [start],
    );
    for (const row of [table.headers, ...table.rows]) {
      cells += row.length;
      data.push(
        row.map((cell, i) =>
          i === 0 && typeof cell === 'string' && reserved.test(cell)
            ? '\\' + cell
            : cell,
        ),
      );
    }
    data.push([end], []);
    if (data.length - 1 > physicalLimit || cells > cellLimit)
      tooLarge(name, 'A' + data.length);
  }
  const sheet = XLSX.utils.aoa_to_sheet(
    data.map((row) =>
      row.map((cell) =>
        cell && typeof cell === 'object'
          ? { t: 'n', v: cell.n, z: cell.format }
          : cell,
      ),
    ),
  );
  sheet['!cols'] = Array.from({ length: tableLimits.columns }, (_, i) => ({
    wch: i ? 24 : 32,
  }));
  return sheet;
}

export function tableRows(
  sheet: XLSX.WorkSheet,
  name: string,
  limit: number,
): SheetRow[] {
  const result: SheetRow[] = [];
  const address = (r: number, c = 0) => XLSX.utils.encode_cell({ r, c });
  const at = (r: number, c = 0) =>
    sheet[address(r, c)] as XLSX.CellObject | undefined;
  const widths = new Map<number, number>();
  let total = 0,
    last = -1,
    used = 0;
  for (const key of Object.keys(sheet)) {
    if (key.startsWith('!')) continue;
    const { r, c } = XLSX.utils.decode_cell(key);
    const cell = at(r, c);
    if (
      !cell ||
      (!cell.f &&
        !cell.F &&
        (cell.t === 'z' || cell.v === '' || cell.v == null))
    )
      continue;
    if (
      r >= physicalLimit ||
      c >= tableLimits.columns ||
      ++used > cellLimit + limit * 8
    )
      tooLarge(name, key);
    widths.set(r, Math.max(widths.get(r) ?? 0, c + 1));
    last = Math.max(last, r);
  }
  const width = (r: number) => widths.get(r) ?? 0;
  const is = (r: number, label: string) => at(r)?.v === label;
  const boundary = (r: number, label: string) => width(r) === 1 && is(r, label);
  const begins = (r: number) =>
    is(r, numberLabel) && (is(r + 1, 'Name') || is(r + 2, 'Explanation'));
  for (let r = 0; r <= last;) {
    if (!width(r)) {
      r++;
      continue;
    }
    const first = r;
    const issues: NonNullable<SheetRow['issues']> = [];
    function issue(row: number, c = 0, code = 'tableInvalid') {
      if (issues.length < 12)
        issues.push({ column: 3, code, cell: address(row, c) });
    }
    const values = ['', '', '', ''];
    const cells = [
      address(r, 1),
      address(r + 1, 1),
      address(r + 2, 1),
      address(r + 4),
    ];
    if (!begins(r)) {
      issue(r, 0, 'tableBoundary');
      do {
        r++;
      } while (r <= last && !begins(r));
    } else {
      for (const [i, label] of [
        numberLabel,
        'Name',
        'Explanation',
        start,
      ].entries()) {
        if (!is(r, label) || at(r)?.f || at(r)?.F) issue(r, 0, 'tableBoundary');
        if (width(r) > (i === 3 ? 1 : 2)) issue(r, i === 3 ? 1 : 2);
        if (i < 3) {
          const cell = at(r, 1);
          if (cell?.f || cell?.F || (cell && cell.t !== 's' && cell.t !== 'z'))
            issue(r, 1, 'tableType');
          else values[i] = String(cell?.v ?? '');
        }
        r++;
        if (begins(r)) break;
      }
      const cols = width(r);
      const headers: string[] = [],
        rows: TableCell[][] = [];
      const top = r;
      if (!cols) issue(top);
      while (r <= last && !boundary(r, end) && !begins(r)) {
        if (boundary(r, start)) issue(r, 0, 'tableBoundary');
        if (width(r) > cols) issue(r, cols, 'tableWidth');
        if ((total += cols) > cellLimit) tooLarge(name, address(r));
        if (r - top > tableLimits.rows || (r - top) * cols > tableLimits.cells)
          issue(r, 0, 'tableLimit');
        const row: TableCell[] = [];
        for (let c = 0; c < cols; c++) {
          const cell = at(r, c);
          let value: TableCell = null;
          if (cell?.f || cell?.F) issue(r, c, 'tableType');
          else if (cell && cell.t !== 'z' && cell.v !== '' && cell.v != null) {
            if (cell.t === 's') {
              value = String(cell.v);
              if (c === 0 && value.startsWith('\\') && reserved.test(value))
                value = value.slice(1);
            } else if (cell.t === 'n' && typeof cell.v === 'number') {
              value =
                cell.z && cell.z !== 'General'
                  ? { n: cell.v, format: String(cell.z) }
                  : cell.v;
            } else issue(r, c, 'tableType');
          }
          if (!validCell(value)) issue(r, c, 'tableType');
          if (r === top) {
            if (
              typeof value !== 'string' ||
              !value.trim() ||
              headers.some(
                (h) =>
                  h.trim().normalize('NFKC').toLowerCase() ===
                  String(value).trim().normalize('NFKC').toLowerCase(),
              )
            )
              issue(r, c, 'tableHeader');
            headers.push(typeof value === 'string' ? value : '');
          } else row.push(value);
        }
        if (r !== top) rows.push(row);
        r++;
      }
      if (!boundary(r, end)) issue(Math.max(first, r - 1), 0, 'tableBoundary');
      else {
        if (at(r)?.f || at(r)?.F) issue(r, 0, 'tableType');
        r++;
      }
      if (!rows.some((row) => row.some((cell) => cell !== null)))
        issue(top + 1);
      values[3] = JSON.stringify({ v: 1, headers, rows });
      if (values[3].length > tableLimits.chars) issue(top, 0, 'tableLimit');
    }
    for (const merge of sheet['!merges'] ?? [])
      if (merge.s.r < r && merge.e.r >= first)
        issue(merge.s.r, merge.s.c, 'tableMerge');
    result.push({ row: first + 1, values, cells, issues, errors: [] });
    if (result.length > limit) tooLarge(name, address(first));
  }
  return result;
}
