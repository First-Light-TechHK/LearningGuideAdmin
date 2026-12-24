import * as XLSX from 'xlsx';
import { readTable } from '../ks/contract/reference-table';
import { tableAnswer } from '../ai/tutor/table-answer';
import { tableRows, tableSheet } from './teaching-table-sheet';
import {
  teachingWorkbookExample,
  readTeachingWorkbookSheets,
  writeTeachingTransferWorkbook,
} from './teaching-import-files';

const sheetName = 'Table References';
const grid = {
  v: 1,
  headers: ['Period', 'Hawks', 'Notes'],
  rows: [
    ['01', 0, null],
    ['02', 3, '0'],
    ['Table end', '中文 | $x^2$', '=1+1'],
    ['\\Table end', '<img>', '01'],
  ],
};
const entry = ['L1-T03', 'Example', 'Counts', JSON.stringify(grid)];
it('round trips three independent, differently sized blocks and preserves scalar types', async () => {
  const sample = await teachingWorkbookExample(['table']);
  const { sheets } = await readTeachingWorkbookSheets(sample);
  const rows = sheets[0].rows;
  expect(rows.map((row) => row.row)).toEqual([1, 10]);
  expect(readTable(rows[1].values[3]).rows[0][1]).toEqual({
    n: 0.7,
    format: '0%',
  });
  const output = await writeTeachingTransferWorkbook([
    { kind: 'table', rows: [...rows.map((r) => r.values), entry] },
  ]);
  const blocks = (await readTeachingWorkbookSheets(output)).sheets[0].rows;
  expect(blocks.map((row) => row.issues)).toEqual([[], [], []]);
  expect(readTable(blocks[2].values[3])).toEqual(grid);
  const sheet = XLSX.read(output).Sheets[sheetName];
  expect(sheet.C26).toMatchObject({ t: 's', v: '=1+1' });
});
it.each(['end', 'header', 'extra', 'merge', 'formula', 'unknown'])(
  'locates %s without consuming the next block',
  (reason) => {
    const sheet = tableSheet([entry, ['T2', ...entry.slice(1)]], sheetName);
    if (reason === 'end') delete sheet.A10;
    if (reason === 'header') delete sheet.B5;
    if (reason === 'extra') sheet.D6 = { t: 's', v: 'x' };
    if (reason === 'merge')
      sheet['!merges'] = [XLSX.utils.decode_range('A6:B6')];
    if (reason === 'formula') sheet.B6 = { t: 'n', f: '1+1', v: 2 };
    if (reason === 'unknown') sheet.B6 = { t: 'b', v: false };
    const [a, b] = tableRows(sheet, sheetName, 500);
    expect(a.issues?.[0].cell).toMatch(/^[A-D]\d+$/);
    expect(b.values[0]).toBe('T2');
    expect(b.issues).toEqual([]);
  },
);
it('rejects oversized or malformed input', () => {
  expect(() => readTable(JSON.stringify({ ...grid, v: 2 }))).toThrow();
  expect(() => readTable(JSON.stringify({ ...grid, rows: [[1]] }))).toThrow();
  expect(() =>
    tableRows({ A10001: { t: 's', v: 'large' } }, sheetName, 500),
  ).toThrow();
});
it('uses only the supplied snapshot for row and column lookups and escapes Markdown', () => {
  const snapshot = (value: number) => ({
    cards: [
      {
        approvedPayload: {
          refObjects: [
            {
              id: 't',
              code: 'L1-T01',
              label: 'L1-T01 · Population counts',
              kind: 'table',
              requires: [],
              value: JSON.stringify({
                ...grid,
                rows: grid.rows.map((r) =>
                  r[0] === '02' ? ['02', value, '0'] : r,
                ),
              }),
            },
          ],
        },
      },
    ],
  });
  const v1 = snapshot(3),
    v2 = snapshot(9);
  for (const [pack, expected] of [
    [v1, 3],
    [v2, 9],
    [v1, 3],
  ] as const)
    expect(tableAnswer(pack, '第 02 期有多少只 Hawk？', 'zh-CN')).toContain(
      'Hawks = ' + expected,
    );
  expect(tableAnswer(v1, '第 03 期有多少只 Hawk？', 'zh-CN')).not.toMatch(/\d/);
  expect(
    tableAnswer(v1, 'L1-T99 第 02 期有多少只 Hawk？', 'zh-CN'),
  ).not.toMatch(/\d/);
  const other = snapshot(5);
  Object.assign(other.cards[0].approvedPayload.refObjects[0], {
    code: 'T-02',
    label: 'T-02 · Counts',
  });
  expect(tableAnswer(other, 'T-02 中有多少只 Hawk？', 'zh-CN')).not.toMatch(
    /\d/,
  );
  expect(tableAnswer(v1, '70%', 'zh-CN')).toBeUndefined();
  const shown = tableAnswer(v1, 'Show Population counts', 'en-GB');
  expect(shown).toContain('&#124;');
  expect(shown).not.toContain('<img>');
  expect(shown).toContain('$x^2$');
});
