import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import JSZip from 'jszip';
import { Readable } from 'node:stream';
import sharp from 'sharp';
import * as XLSX from 'xlsx';
import { tableSheet, tableRows } from './teaching-table-sheet';
import type { SheetRow } from './teaching-sheet-rows';
import { referenceDocument } from './teaching-reference-document';
import { prepareKnowledgeImage } from '../files/knowledge-image';
import { referenceImageBytes } from './teaching-reference-limits';
import {
  embedTeachingImages,
  formatFormulaColumn,
  readTeachingImages,
} from './teaching-xlsx-images';
import { sheetParts } from './teaching-xlsx-package';
import {
  attachTeachingEquations,
  embedTeachingEquations,
  formulaSourceSheet,
  formulaSourceVersion,
  prepareTeachingEquations,
  type FormulaSource,
} from './teaching-xlsx-formulas';
import { cellKey } from './teaching-sheet-rows';
import { createHash } from 'node:crypto';
import {
  TeachingImportError,
  type TeachingImportIssue,
} from './teaching-import-issues';

const sheetDefinitions = {
  concept: {
    name: 'Definitions',
    zh: ['定义名称', '教材原文摘录', '定义正文'],
    en: ['Definition name', 'Textbook excerpt', 'Definition'],
  },
  professor_qa: {
    name: 'Professor Q&A',
    zh: ['学生问题', '相似问题', '教授回答'],
    en: ['Student question', 'Similar Questions', 'Professor answer'],
  },
};

export type SheetKind = keyof typeof sheetDefinitions;
export const teachingSheetKinds = Object.keys(sheetDefinitions) as SheetKind[];
const workbookDefinitions = {
  ...sheetDefinitions,
  misunderstanding: {
    name: 'Misunderstandings',
    en: [
      'Misunderstanding name',
      'Common misunderstanding',
      'Correction',
      'Related definitions',
      'Low depth questions',
      'Medium depth questions',
      'High depth questions',
      'Parent misunderstanding',
    ],
    zh: [
      '误解名称',
      '常见误解描述',
      '正确回答',
      '关联定义',
      '低深度追问',
      '中深度追问',
      '高深度追问',
      '前置误解',
    ],
  },
  image: {
    name: 'Image References',
    en: ['Course reference number', 'Name', 'Explanation', 'Image'],
    zh: ['课程引用编号', '名称', '解释', '图片'],
  },
  latex: {
    name: 'Formula References',
    en: ['Course reference number', 'Name', 'Explanation', 'Formula'],
    zh: ['课程引用编号', '名称', '解释', '公式'],
  },
  table: {
    name: 'Table References',
    en: ['Course reference number', 'Name', 'Explanation', 'Table'],
    zh: ['课程引用编号', '名称', '解释', '表格'],
  },
  book: {
    name: 'Reading List',
    en: [
      'Course reference number',
      'Book title',
      'Author',
      'Recommendation reason',
      'Source URL',
    ],
    zh: ['课程引用编号', '书名', '作者', '推荐理由', '来源链接'],
  },
};
export type WorkbookKind = keyof typeof workbookDefinitions;
export const workbookKinds = Object.keys(workbookDefinitions) as WorkbookKind[];
export const isTextSheet = (kind: WorkbookKind): kind is SheetKind =>
  kind === 'concept' || kind === 'professor_qa';
export type ReferenceSheetKind = 'image' | 'latex' | 'book' | 'table';
export const isReferenceSheet = (
  kind: WorkbookKind,
): kind is ReferenceSheetKind =>
  kind === 'image' || kind === 'latex' || kind === 'book' || kind === 'table';
const originHeader = '_TeachingEntryV1';
export const workbookRowLimit = (kind: WorkbookKind) =>
  kind === 'image' ? 300 : TEACHING_BATCH_LIMIT;
export const TEACHING_BATCH_LIMIT = 500;
export const TEACHING_WORKBOOK_ROW_LIMIT = 1800;
export const TEACHING_SHEET_BYTES = 100 * 1024 * 1024;
const archiveParts = 2048;
const archiveMib = 256;
const dependencySheet = '_TeachingReferences';
const maximumDependencies = 1000;
const workbookFormat = 1;
const tableWorkbookFormat = 2;
const workbookColumns = [0, 2, 1] as const;
const definitionColumns = [0, 2] as const;

const optionalNotes = {
  en: 'Optional. Enter one similar question per line in this cell. Leaving it blank clears existing similar questions on update.',
  zh: '选填。在同一个单元格中每行填写一个相似问题。更新时留空会清除已有相似问题。',
};

function headingKey(value: unknown) {
  return typeof value === 'string'
    ? value
        .normalize('NFKC')
        .trim()
        .replace(/\s*\((?:optional|选填)\)$/i, '')
        .replace(/\s+/g, ' ')
        .toLowerCase()
    : '';
}

export function sheetKind(kind: unknown): SheetKind {
  if (typeof kind === 'string' && Object.hasOwn(sheetDefinitions, kind))
    return kind as SheetKind;
  throw new BadRequestException('TEACHING_SHEET_INVALID');
}

export function selectedSheetKinds(kinds: unknown): SheetKind[] {
  if (
    !Array.isArray(kinds) ||
    !kinds.length ||
    kinds.length > teachingSheetKinds.length
  )
    throw new BadRequestException('TEACHING_SHEET_INVALID');
  const selected = kinds.map(sheetKind);
  if (new Set(selected).size !== selected.length)
    throw new BadRequestException('TEACHING_SHEET_INVALID');
  return teachingSheetKinds.filter((kind) => selected.includes(kind));
}

export function selectedWorkbookKinds(kinds: unknown): WorkbookKind[] {
  if (
    !Array.isArray(kinds) ||
    !kinds.length ||
    kinds.length > workbookKinds.length ||
    !kinds.every(
      (kind: unknown) =>
        typeof kind === 'string' && Object.hasOwn(workbookDefinitions, kind),
    ) ||
    new Set(kinds).size !== kinds.length
  )
    throw new BadRequestException('TEACHING_TRANSFER_SELECTION');
  return workbookKinds.filter((kind) => kinds.includes(kind));
}

export type SheetOutput = {
  origins?: string[];
  purposes?: string[];
  kind: WorkbookKind;
  rows: readonly string[][];
  images?: readonly { row: number; bytes: Buffer; extension: string }[];
  wordMath?: ReadonlyMap<number, string>;
};

function writeWorkbook(
  sheets: readonly SheetOutput[],
  chinese: boolean,
  dependencies?: ReadonlyMap<string, string>,
  format?: number,
  equations: Awaited<ReturnType<typeof prepareTeachingEquations>> = [],
) {
  const book = XLSX.utils.book_new();
  const nativeRows = new Set(equations.map(({ row }) => row));
  if (format !== undefined)
    book.Custprops = {
      TeachingWorkbookFormat: sheets.some((s) => s.kind === 'table')
        ? tableWorkbookFormat
        : format,
    };
  for (const { kind, rows, origins, purposes } of sheets) {
    const definition = workbookDefinitions[kind];
    if (kind === 'table') {
      XLSX.utils.book_append_sheet(
        book,
        tableSheet(rows, definition.name),
        definition.name,
      );
      continue;
    }
    const language = chinese ? 'zh' : 'en';
    const columns =
      kind === 'concept'
        ? definitionColumns
        : kind === 'professor_qa'
          ? workbookColumns
          : definition[language].map((_, column) => column);
    const header = columns.map(
      (column) =>
        definition[language][column] +
        (kind === 'professor_qa' && column === 1
          ? chinese
            ? '（选填）'
            : ' (optional)'
          : ''),
    );
    const purpose = kind === 'professor_qa' && !!purposes;
    if (purpose) header.push('Socratic only');
    if (origins) header.push(originHeader);
    const sheet = XLSX.utils.aoa_to_sheet([
      header,
      ...rows.map((row, index) => [
        ...(row.length === 2
          ? row
          : columns.map((column) =>
              kind === 'latex' && column === 3 && nativeRows.has(index)
                ? ''
                : row[column],
            )),
        ...(purpose ? [purposes?.[index] ?? ''] : []),
        ...(origins ? [origins[index]] : []),
      ]),
    ]);
    if (kind === 'professor_qa') {
      const optional = sheet['C1'] as XLSX.CellObject;
      optional.c = [{ a: 'Teaching Entries', t: optionalNotes[language] }];
      optional.c.hidden = true;
    }
    sheet['!cols'] = Array.from({ length: header.length }, (_, i) => ({
      wch: i === 0 ? 35 : kind === 'latex' && i === 3 ? 85 : 65,
    }));
    if (purpose) sheet['!cols'][columns.length].hidden = true;
    if (origins || purpose) {
      sheet['!cols'][header.length - 1].hidden = true;
      sheet['!autofilter'] = {
        ref: XLSX.utils.encode_range(
          { r: 0, c: 0 },
          { r: rows.length, c: header.length - 1 },
        ),
      };
    }
    if (kind === 'latex') {
      if (!rows.length) {
        sheet.D2 = { t: 's', v: '', z: '@' };
        sheet['!ref'] = 'A1:D2';
      }
      for (let index = 0; index < rows.length; index++) {
        const cell = sheet['D' + (index + 2)] as XLSX.CellObject | undefined;
        if (cell) cell.z = '@';
      }
    }
    XLSX.utils.book_append_sheet(book, sheet, definition.name);
  }
  if (dependencies?.size) {
    if (dependencies.size > maximumDependencies)
      throw new PayloadTooLargeException('TEACHING_TRANSFER_TOO_LARGE');
    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.aoa_to_sheet([['teaching-references-v1'], ...dependencies]),
      dependencySheet,
    );
    XLSX.utils.book_set_sheet_visibility(book, dependencySheet, 1);
  }
  if (equations.length) {
    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.aoa_to_sheet([
        [formulaSourceVersion],
        ...equations.map(({ code, key, source }) => [
          cellKey(code),
          key,
          source,
        ]),
      ]),
      formulaSourceSheet,
    );
    XLSX.utils.book_set_sheet_visibility(book, formulaSourceSheet, 2);
  }
  return XLSX.write(book, {
    type: 'buffer',
    bookType: 'xlsx',
    compression: true,
  }) as Buffer;
}

export function teachingWorkbook(
  kind: SheetKind,
  rows: readonly string[][],
  chinese: boolean,
  dependencies?: ReadonlyMap<string, string>,
  metadata?: Pick<SheetOutput, 'origins' | 'purposes'>,
) {
  return writeWorkbook([{ kind, rows, ...metadata }], chinese, dependencies);
}

export function teachingWorkbookSheets(
  sheets: readonly SheetOutput[],
  dependencies?: ReadonlyMap<string, string>,
) {
  return writeWorkbook(sheets, false, dependencies, workbookFormat);
}

export async function writeTeachingTransferWorkbook(
  sheets: readonly SheetOutput[],
  dependencies?: ReadonlyMap<string, string>,
) {
  const images = sheets.find((sheet) => sheet.kind === 'image')?.images;
  const formulas = sheets.find((sheet) => sheet.kind === 'latex');
  const equations = formulas
    ? await prepareTeachingEquations(formulas.rows, formulas.wordMath)
    : [];
  const bytes = writeWorkbook(
    sheets,
    false,
    dependencies,
    workbookFormat,
    equations,
  );
  if (!images?.length && !formulas) return bytes;
  const zip = await JSZip.loadAsync(bytes);
  if (formulas) await formatFormulaColumn(zip, workbookDefinitions.latex.name);
  if (images?.length)
    await embedTeachingImages(
      zip,
      workbookDefinitions.image.name,
      images.map(({ row, ...image }) => ({ ...image, cell: 'D' + (row + 2) })),
    );
  if (equations.length)
    await embedTeachingEquations(
      zip,
      workbookDefinitions.latex.name,
      equations,
    );
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

async function openTeachingWorkbook(
  bytes: Buffer,
  selected?: readonly WorkbookKind[],
) {
  if (bytes.length > TEACHING_SHEET_BYTES)
    throw new TeachingImportError([
      { code: 'fileSize', limit: TEACHING_SHEET_BYTES / (1024 * 1024) },
    ]);
  const zip = await JSZip.loadAsync(bytes);
  if (!zip.file('xl/workbook.xml'))
    throw new TeachingImportError([{ code: 'workbookUnreadable' }]);
  if (Object.keys(zip.files).length > archiveParts)
    throw new TeachingImportError([
      { code: 'archiveEntries', limit: archiveParts },
    ]);
  let total = 0;
  for (const entry of Object.values(zip.files)) {
    if (entry.dir) continue;
    if (entry.name !== entry.unsafeOriginalName) throw new Error();
    for await (const chunk of new Readable().wrap(entry.nodeStream())) {
      total += (chunk as Buffer).length;
      if (total > archiveMib * 1024 * 1024)
        throw new TeachingImportError([
          { code: 'archiveSize', limit: archiveMib },
        ]);
    }
  }
  const sheetNames = selected
    ? [...(await sheetParts(zip)).sheets.keys()]
    : undefined;
  const recognized = selected?.map((kind) =>
    workbookDefinitions[kind].name.toLowerCase(),
  );
  const includes =
    sheetNames && recognized
      ? sheetNames.filter(
          (name) =>
            name === dependencySheet ||
            (name === formulaSourceSheet && selected?.includes('latex')) ||
            recognized.includes(name.trim().toLowerCase()) ||
            (sheetNames.length === 1 &&
              !workbookKinds.some(
                (kind) =>
                  workbookDefinitions[kind].name.toLowerCase() ===
                  name.trim().toLowerCase(),
              )),
        )
      : undefined;
  const book = XLSX.read(bytes, {
    ...(includes && { sheets: includes }),
    type: 'buffer',
    dense: false,
    cellNF: true,
    sheetStubs: true,
  });
  const dependencies = new Map<string, string>();
  if (book.Sheets[dependencySheet]) {
    const [header, ...entries] = XLSX.utils.sheet_to_json<unknown[]>(
      book.Sheets[dependencySheet],
      { header: 1, blankrows: false },
    );
    if (
      header?.[0] !== 'teaching-references-v1' ||
      entries.length > maximumDependencies
    )
      throw new TeachingImportError([
        { code: 'referenceManifest', sheet: dependencySheet, cell: 'A1' },
      ]);
    for (const [code, hash] of entries) {
      if (
        typeof code !== 'string' ||
        code.length > 80 ||
        !code ||
        typeof hash !== 'string' ||
        !/^[a-f0-9]{64}$/.test(hash) ||
        dependencies.has(code)
      )
        throw new TeachingImportError([
          { code: 'referenceManifest', sheet: dependencySheet },
        ]);
      dependencies.set(code, hash);
    }
  }
  const sources = new Map<string, FormulaSource>();
  const sourceSheet = book.Sheets[formulaSourceSheet];
  if (sourceSheet) {
    const [header, ...entries] = XLSX.utils.sheet_to_json<unknown[]>(
      sourceSheet,
      {
        header: 1,
        blankrows: false,
      },
    );
    if (
      header?.[0] === formulaSourceVersion &&
      entries.length <= TEACHING_BATCH_LIMIT
    ) {
      for (const [code, hash, value] of entries)
        if (
          typeof code === 'string' &&
          code.length <= 80 &&
          typeof hash === 'string' &&
          /^[a-f0-9]{64}$/.test(hash) &&
          typeof value === 'string' &&
          value.length <= 2000
        )
          sources.set(code, { key: hash, value });
    }
  }
  return { book, dependencies, zip, sources };
}

function readTeachingSheet(
  kind: WorkbookKind,
  name: string,
  sheet: XLSX.WorkSheet,
  dependencies: Map<string, string>,
) {
  if (kind === 'table') return tableRows(sheet, name, workbookRowLimit(kind));
  const cellAt = (r: number, c: number) =>
    sheet[XLSX.utils.encode_cell({ r, c })] as XLSX.CellObject | undefined;
  const keys = Object.keys(sheet)
    .filter((key) => !key.startsWith('!'))
    .map((key) => XLSX.utils.decode_cell(key));
  const definition = workbookDefinitions[kind];
  const en = [...definition.en],
    zh = [...definition.zh];
  const purposeColumn = kind === 'professor_qa' ? en.length : -1;
  if (kind === 'professor_qa') {
    en.push('Socratic only');
    zh.push('仅用于苏格拉底追问');
  }
  const originColumn = en.length;
  if (!isReferenceSheet(kind)) {
    en.push(originHeader);
    zh.push(originHeader);
  }
  const headingColumns = keys
    .filter(({ r, c }) => r === 0 && cellAt(r, c)?.t !== 'z')
    .map(({ c }) => c);
  const columns = new Map<number, number>();
  const issues: TeachingImportIssue[] = [];
  for (const c of headingColumns) {
    const cell = cellAt(0, c);
    const key = headingKey(cell?.v);
    const column = en.findIndex(
      (name, i) => headingKey(name) === key || headingKey(zh[i]) === key,
    );
    const location = { sheet: name, cell: XLSX.utils.encode_cell({ r: 0, c }) };
    if (cell?.f || cell?.F) issues.push({ ...location, code: 'headerText' });
    else if (column < 0)
      issues.push({
        ...location,
        code: 'headerUnknown',
        actual: typeof cell?.v === 'string' ? cell.v.slice(0, 120) : '',
      });
    else if (columns.has(column))
      issues.push({ ...location, code: 'headerDuplicate', field: en[column] });
    else columns.set(column, c);
  }
  const requiredColumns = !isReferenceSheet(kind)
    ? [0, 2]
    : kind === 'book'
      ? [1, 2, 3]
      : [0, 1, 2, 3];
  for (const column of requiredColumns) {
    if (!columns.has(column))
      issues.push({ code: 'headerMissing', sheet: name, field: en[column] });
  }
  const physicalColumns = new Set(columns.values());
  if (!issues.length) {
    const orphan = keys.find(
      ({ r, c }) => !physicalColumns.has(c) && cellAt(r, c)?.t !== 'z',
    );
    if (orphan)
      issues.push({
        code: 'valueWithoutHeader',
        sheet: name,
        cell: XLSX.utils.encode_cell(orphan),
      });
  }
  if (issues.length) throw new TeachingImportError(issues);
  const minimal = !columns.has(1);
  const rows = [...new Set(keys.map(({ r }) => r).filter((r) => r > 0))]
    .sort((a, b) => a - b)
    .map((r) => {
      const cells = en.map((_, column) => {
        if (kind === 'concept' && column === 1) return undefined;
        const c = columns.get(column);
        return c === undefined ? undefined : cellAt(r, c);
      });
      const errors = cells.flatMap((cell, c) =>
        cell &&
        (cell.f ||
          cell.F ||
          (cell.t !== 'z' &&
            cell.v !== undefined &&
            typeof cell.v !== 'string'))
          ? [c]
          : [],
      );
      const values = cells.map((cell) =>
        typeof cell?.v === 'string' ? cell.v : '',
      );
      const origin = values[originColumn];
      const purpose = values[purposeColumn]?.trim().toLowerCase();
      if (purpose && !['yes', 'no', '是', '否'].includes(purpose))
        errors.push(purposeColumn);
      values.length = definition.en.length;
      return {
        row: r + 1,
        values,
        errors,
        ...(origin && { origin }),
        ...(kind === 'professor_qa' &&
          columns.has(purposeColumn) && {
            purposeCell: XLSX.utils.encode_cell({
              r,
              c: columns.get(purposeColumn)!,
            }),
          }),
        ...(purpose && { socraticOnly: purpose === 'yes' || purpose === '是' }),
        cells: definition.en.map((_, column) => {
          const c = columns.get(column);
          return c === undefined ? null : XLSX.utils.encode_cell({ r, c });
        }),
        ...(kind === 'professor_qa' &&
          minimal && { similarQuestionsOmitted: true }),
        ...(dependencies.size ? { dependencies } : {}),
      };
    })
    .filter(
      (row) => row.errors.length || row.values.some((value) => value.trim()),
    );
  if (rows.length > workbookRowLimit(kind))
    throw new TeachingImportError([
      { code: 'sheetRowLimit', sheet: name, limit: workbookRowLimit(kind) },
    ]);
  return rows;
}

export async function readTeachingWorkbook(kind: SheetKind, bytes: Buffer) {
  try {
    const { book, dependencies } = await openTeachingWorkbook(bytes);
    if (
      book.SheetNames.length !== 1 &&
      (book.SheetNames.length !== 2 || book.SheetNames[1] !== dependencySheet)
    )
      throw new TeachingImportError([
        { code: 'unexpectedSheets', expected: sheetDefinitions[kind].name },
      ]);
    return readTeachingSheet(
      kind,
      book.SheetNames[0],
      book.Sheets[book.SheetNames[0]],
      dependencies,
    );
  } catch (error) {
    if (error instanceof TeachingImportError) throw error;
    throw new TeachingImportError([{ code: 'workbookUnreadable' }]);
  }
}

export type WorkbookSheet = {
  kind: WorkbookKind;
  name: string;
  rows: SheetRow[];
  invalid?: true;
  issues?: TeachingImportIssue[];
};

export async function readTeachingWorkbookSheets(
  bytes: Buffer,
  selected?: readonly WorkbookKind[],
  validateImages = true,
) {
  try {
    const { book, dependencies, zip, sources } = await openTeachingWorkbook(
      bytes,
      selected,
    );
    const format = (
      book.Custprops as { TeachingWorkbookFormat?: unknown } | undefined
    )?.TeachingWorkbookFormat;
    if (
      format !== undefined &&
      format !== workbookFormat &&
      format !== tableWorkbookFormat
    )
      throw new TeachingImportError([{ code: 'workbookVersion' }]);
    const names = book.SheetNames.filter(
      (name) => name !== dependencySheet && name !== formulaSourceSheet,
    );
    const sheets: WorkbookSheet[] = [];
    const skippedSheets: string[] = [];
    for (const name of names) {
      if (
        book.Workbook?.Sheets?.some(
          (sheet) => sheet.name === name && sheet.Hidden,
        )
      ) {
        skippedSheets.push(name);
        continue;
      }
      const kind = workbookKinds.find(
        (key) =>
          workbookDefinitions[key].name.toLowerCase() ===
          name.trim().toLowerCase(),
      );
      if (kind && selected && !selected.includes(kind)) {
        skippedSheets.push(name);
        continue;
      }
      const sheet = book.Sheets[name];
      if (kind) {
        const duplicate = sheets.find((entry) => entry.kind === kind);
        if (duplicate) {
          duplicate.invalid = true;
          duplicate.rows = [];
          duplicate.issues = [
            ...(duplicate.issues ?? []),
            { code: 'sheetDuplicate', sheet: name, expected: duplicate.name },
          ];
          continue;
        }
        try {
          const rows = readTeachingSheet(kind, name, sheet, dependencies);
          if (kind === 'image' && validateImages && rows.length)
            await attachImages(zip, name, sheet, rows);
          const issues =
            kind === 'latex'
              ? await attachTeachingEquations(zip, name, rows, sources)
              : [];
          sheets.push({
            kind,
            name,
            rows,
            ...(issues.length && { issues }),
          });
        } catch (error) {
          if (!(error instanceof TeachingImportError)) throw error;
          sheets.push({
            kind,
            name,
            rows: [],
            invalid: true,
            issues: error.issues,
          });
        }
      } else if (format === undefined && names.length === 1) {
        // Older one-sheet uploads accept arbitrary names when the headings identify the type.
        for (const candidate of teachingSheetKinds) {
          if (selected && !selected.includes(candidate)) continue;
          try {
            sheets.push({
              kind: candidate,
              name,
              rows: readTeachingSheet(candidate, name, sheet, dependencies),
            });
            break;
          } catch (error) {
            if (!(error instanceof TeachingImportError)) throw error;
            /* Try the next legacy heading layout. */
          }
        }
      } else {
        skippedSheets.push(name);
      }
    }
    if (selected)
      for (const kind of selected) {
        const name = workbookDefinitions[kind].name;
        if (!sheets.some((sheet) => sheet.kind === kind))
          sheets.push({
            kind,
            name,
            rows: [],
            invalid: true,
            issues: [{ code: 'sheetMissing', sheet: name }],
          });
      }
    if (!sheets.length)
      throw new TeachingImportError([
        { code: 'noTeachingSheets', actual: names.join(', ').slice(0, 160) },
      ]);
    if (
      sheets.reduce((total, sheet) => total + sheet.rows.length, 0) >
      TEACHING_WORKBOOK_ROW_LIMIT
    )
      throw new TeachingImportError([
        { code: 'workbookRowLimit', limit: TEACHING_WORKBOOK_ROW_LIMIT },
      ]);
    return { sheets, skippedSheets };
  } catch (error) {
    if (error instanceof TeachingImportError) throw error;
    throw new TeachingImportError([{ code: 'workbookUnreadable' }]);
  }
}

async function attachImages(
  zip: JSZip,
  name: string,
  sheet: XLSX.WorkSheet,
  rows: SheetRow[],
) {
  const { cells, floating } = await readTeachingImages(zip, name);
  const decoded = new Map<string, SheetRow['image']>();
  for (const row of rows) {
    const cell = row.cells?.[3];
    if (!cell) continue;
    const path = cells.get(cell);
    const file = zip.file(path ?? '');
    const source = sheet[cell] as XLSX.CellObject | undefined;
    row.errors = row.errors.filter((index) => index !== 3);
    let issue = !file
      ? source?.f
        ? 'imageLink'
        : cells.has(cell)
          ? 'imageInvalid'
          : floating
            ? 'imageFloating'
            : 'imageRequired'
      : undefined;
    if (file && path) {
      if (!decoded.has(path)) {
        const bytes = await file.async('nodebuffer');
        if (bytes.length > referenceImageBytes) issue = 'imageSize';
        else {
          try {
            const image = await prepareKnowledgeImage(bytes);
            if (image.bytes.equals(bytes))
              decoded.set(path, {
                bytes,
                extension: image.extension,
                hash: createHash('sha256').update(bytes).digest('hex'),
              });
          } catch (error) {
            if (!(error instanceof BadRequestException)) throw error;
          }
        }
      }
      row.image = decoded.get(path);
      if (!row.image) issue ??= 'imageInvalid';
    }
    if (issue)
      row.issues = [
        {
          column: 3,
          code: issue,
          cell,
          detail: issue === 'imageSize' ? '8' : undefined,
        },
      ];
  }
}

export async function teachingWorkbookExample(kinds: readonly WorkbookKind[]) {
  const formula = [
    'L3-F01',
    'State vector',
    'The two variables at the same time.',
    'x(t)=\\begin{bmatrix}\nS(t) \\\\\nT(t)\n\\end{bmatrix}',
  ];
  const book = [
    'BK-01',
    'Modeling a system',
    'Example author',
    'Start with the chapter on state variables.\n\nThen compare its examples of model assumptions.',
    'https://example.com/books/modeling',
  ];
  const sheets: SheetOutput[] = [];
  for (const kind of kinds) {
    if (kind === 'image') {
      const bytes = await sharp(
        Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg" width="250" height="110"><rect width="250" height="110" fill="#f4f7fb"/><path d="M28 16v73h196 M44 76l55-20 55 6 59-39" fill="none" stroke="#335a88" stroke-width="3"/></svg>',
        ),
      )
        .png()
        .toBuffer();
      sheets.push({
        kind,
        rows: [
          [
            'L3-I01',
            'State space',
            'A diagram of the direction of change.',
            '',
          ],
        ],
        images: [{ row: 0, bytes, extension: 'png' }],
      });
    } else if (kind === 'table') {
      sheets.push({
        kind,
        rows: [
          [
            'L1-T01',
            'Population counts',
            'Counts in each observation period',
            JSON.stringify({
              v: 1,
              headers: ['Period', 'Hawks', 'Doves', 'Total'],
              rows: [
                ['01', 7, 3, 10],
                ['02', 3, 7, 10],
              ],
            }),
          ],
          [
            'L1-T02',
            'Strategy shares',
            'Shares for period 01',
            JSON.stringify({
              v: 1,
              headers: ['Strategy', 'Share'],
              rows: [
                ['Hawk', { n: 0.7, format: '0%' }],
                ['Dove', { n: 0.3, format: '0%' }],
              ],
            }),
          ],
        ],
      });
    } else if (kind === 'latex') {
      sheets.push({
        kind,
        rows: [
          formula,
          [
            'L3-F02',
            'Coupled state variables',
            'Two equations aligned within one formula object.',
            '\\begin{aligned}x(t)&=S(t)+T(t)\\\\y(t)&=S(t)-T(t)\\end{aligned}',
          ],
        ],
      });
    } else if (kind === 'misunderstanding') {
      sheets.push({
        kind,
        rows: [
          [
            'State is a description of every detail',
            '',
            'A state describes the variables chosen for a model.',
            kinds.includes('concept') ? 'State' : '',
            kinds.includes('professor_qa')
              ? 'How can a state be described?'
              : '',
            '',
            '',
            '',
          ],
        ],
      });
    } else if (kind === 'book') {
      sheets.push({ kind, rows: [book] });
    } else if (kind === 'concept')
      sheets.push({
        kind,
        rows: [['State', 'The condition of a system at a given time.']],
      });
    else {
      const examples = [
        kinds.includes('latex') && '{{ref:L3-F01}}',
        kinds.includes('table') && '{{ref:L1-T01}}',
        kinds.includes('image') && '{{ref:L3-I01}}',
        kinds.includes('book') && '{{ref:' + book[0] + '}}',
      ].filter(Boolean);
      sheets.push({
        kind,
        rows: [
          [
            'How can a state be described?',
            'How do we describe a system state?',
            ['Use one value for each variable.', ...examples].join('\n\n'),
          ],
        ],
      });
    }
  }
  return writeTeachingTransferWorkbook(sheets);
}

export async function referenceWordTemplate(kind: 'latex' | 'image') {
  const formula = kind === 'latex';
  return referenceDocument(kind, [
    {
      code: formula ? 'L3-F01' : 'Exhibit 3.1',
      names: { en: formula ? 'General dynamic system' : 'State space', zh: '' },
      summary: {
        en: formula
          ? 'Describes how the system state changes over time.'
          : 'Shows how to read the direction of change in a state-space diagram.',
        zh: '',
      },
      kind,
      value: formula ? '\\frac{dx}{dt}=F(x,t)' : 'state-space.png',
      bytes: formula
        ? undefined
        : await sharp(
            Buffer.from(
              '<svg xmlns="http://www.w3.org/2000/svg" width="250" height="110"><rect width="250" height="110" fill="#f4f7fb"/><path d="M28 16v73h196 M44 76l55-20 55 6 59-39" fill="none" stroke="#335a88" stroke-width="3"/></svg>',
            ),
          )
            .png()
            .toBuffer(),
    },
  ]);
}
