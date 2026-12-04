import { DOMParser, XMLSerializer, type Element } from '@xmldom/xmldom';
import { Document, Math as WordMath, Packer, Paragraph } from 'docx';
import { latexToMath } from 'docx/math';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import {
  isolateWordMath,
  storedWordMath,
  UnsupportedWordMath,
  wordMathToLatex,
} from '../files/docx-math';
import { normalizeReferenceLatex } from '../ks/contract/teaching-references';
import type { TeachingImportIssue } from './teaching-import-issues';
import { cellKey, transferHash, type SheetRow } from './teaching-sheet-rows';
import {
  child,
  declareNamespace,
  elements,
  emptyRelationships,
  indexOf,
  office,
  readXml,
  registerPart,
  relationshipPart,
  relationships,
  sheetParts,
  spreadsheet,
  writeXml,
  xml,
} from './teaching-xlsx-package';

const math = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const drawing = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const xdr =
  'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing';
const drawing2010 = 'http://schemas.microsoft.com/office/drawing/2010/main';
const mc = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const shapePrefix = 'Teaching Entries formula for ';
const drawingPath = 'xl/drawings/teachingFormulas.xml';
const emusPerPoint = 12700;
export const formulaSourceSheet = '_TeachingFormulaSources';
export const formulaSourceVersion = 'teaching-formulas-v1';
export type FormulaSource = { key: string; value: string };

type Formula = {
  row: number;
  code: string;
  source: string;
  key: string;
  native: Element;
};

function sourceKey(latex: string, source: string) {
  // Excel makes display-math operator defaults explicit on save.
  const normalized = latex
    .replace(
      /\\(sum|prod|coprod|bigcup|bigcap|bigvee|bigwedge|bigoplus|bigotimes|bigodot|biguplus|bigsqcup)\\limits\b/g,
      '\\$1',
    )
    .replace(/\\(int|iint|iiint|oint|oiint|oiiint)\\nolimits\b/g, '\\$1');
  return transferHash(normalized + '\0' + source);
}

function convertCasesToDrawingMath(root: Element) {
  for (const matrix of Array.from(
    root.getElementsByTagNameNS(math, 'm'),
  ).reverse()) {
    const delimiter = matrix.parentElement?.parentElement;
    const props = child(delimiter, 'dPr');
    if (
      delimiter?.localName !== 'd' ||
      child(props, 'begChr')?.getAttributeNS(math, 'val') !== '{' ||
      child(props, 'endChr')?.getAttributeNS(math, 'val') !== ''
    )
      continue;
    const alignments = Array.from(matrix.getElementsByTagNameNS(math, 'mcJc'));
    if (
      !alignments.length ||
      alignments.some(
        (alignment) => alignment.getAttributeNS(math, 'val') !== 'left',
      )
    )
      continue;
    const doc = root.ownerDocument!;
    const array = doc.createElementNS(math, 'm:eqArr');
    for (const row of elements(matrix, 'mr')) {
      const expression = doc.createElementNS(math, 'm:e');
      for (const [index, cell] of elements(row, 'e').entries()) {
        if (index > 0) {
          const run = doc.createElementNS(math, 'm:r');
          const text = doc.createElementNS(math, 'm:t');
          text.textContent = '&';
          run.appendChild(text);
          expression.appendChild(run);
        }
        for (const entry of Array.from(cell.children))
          expression.appendChild(entry.cloneNode(true));
      }
      array.appendChild(expression);
    }
    // DrawingML allows aligned equation arrays without Word's column-justification nodes.
    matrix.parentNode?.replaceChild(array, matrix);
  }
}

export async function prepareTeachingEquations(
  rows: readonly string[][],
  preserved?: ReadonlyMap<number, string>,
): Promise<Formula[]> {
  const pending: { row: number; equation: WordMath }[] = [];
  const native = new Map<number, Element>();
  for (const [row, [, , , value]] of rows.entries()) {
    const previous = storedWordMath(preserved?.get(row) ?? '');
    if (previous) {
      native.set(row, previous);
      continue;
    }
    try {
      const children = latexToMath(
        normalizeReferenceLatex(value).replace(
          /\\(?:[A-Za-z]+|[^A-Za-z])/g,
          (command) =>
            command === '\\lt' ? '<' : command === '\\gt' ? '>' : command,
        ),
      );
      if (children.length)
        pending.push({ row, equation: new WordMath({ children }) });
    } catch {
      // Legacy LaTeX outside the native converter's grammar remains text.
    }
  }
  if (pending.length) {
    const zip = await JSZip.loadAsync(
      await Packer.toBuffer(
        new Document({
          sections: [
            {
              children: pending.map(
                ({ equation }) => new Paragraph({ children: [equation] }),
              ),
            },
          ],
        }),
      ),
    );
    const doc = await readXml(zip, 'word/document.xml');
    const equations = Array.from(
      doc?.getElementsByTagNameNS(math, 'oMath') ?? [],
    );
    if (equations.length !== pending.length)
      throw new Error('Invalid equation conversion');
    for (const [i, { row }] of pending.entries()) native.set(row, equations[i]);
  }
  return rows.flatMap(([code, , , source], row) => {
    const original = native.get(row);
    if (!original) return [];
    try {
      const equation =
        original.localName === 'oMath'
          ? original
          : original.getElementsByTagNameNS(math, 'oMath')[0];
      const copy = storedWordMath(isolateWordMath(equation, true))!;
      for (const element of Array.from(copy.getElementsByTagNameNS(word, '*')))
        element.parentNode?.removeChild(element);
      convertCasesToDrawingMath(copy);
      for (const alignment of Array.from(
        copy.getElementsByTagNameNS(math, 'mcJc'),
      ))
        if (alignment.getAttributeNS(math, 'val') === 'center')
          alignment.parentNode?.removeChild(alignment);
      const restricted = new Set([
        'cGp',
        'cGpRule',
        'cSp',
        'mcJc',
        'rSp',
        'rSpRule',
      ]);
      if (
        Array.from(copy.getElementsByTagNameNS(math, '*')).some((element) =>
          restricted.has(element.localName ?? ''),
        )
      )
        return [];
      const latex = wordMathToLatex(
        copy.localName === 'oMath'
          ? copy
          : copy.getElementsByTagNameNS(math, 'oMath')[0],
      ).trim();
      if (!latex) return [];
      return [
        { row, code, source, key: sourceKey(latex, source), native: copy },
      ];
    } catch (error) {
      if (!(error instanceof UnsupportedWordMath)) throw error;
      return [];
    }
  });
}

const xmlText = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (ch) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&apos;',
      })[ch]!,
  );

function shape(
  formula: Formula,
  id: number,
  height: number,
  x: number,
  y: number,
) {
  const row = formula.row + 1;
  const name = xmlText(shapePrefix + formula.code);
  const marker = (tag: string, col: number, x: number, y: number) =>
    `<xdr:${tag}><xdr:col>${col}</xdr:col><xdr:colOff>${x}</xdr:colOff><xdr:row>${row}</xdr:row><xdr:rowOff>${y}</xdr:rowOff></xdr:${tag}>`;
  const width = 5_100_000;
  const top = 25_400;
  const left = 25_400;
  const equation = new XMLSerializer().serializeToString(formula.native);
  const body = (content: string) =>
    `<xdr:sp><xdr:nvSpPr><xdr:cNvPr id="${id}" name="${name}" descr="${name}"/><xdr:cNvSpPr txBox="1"/></xdr:nvSpPr><xdr:spPr><a:xfrm><a:off x="${x + left}" y="${y + top}"/><a:ext cx="${width - left}" cy="${height - top}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln><a:noFill/></a:ln></xdr:spPr><xdr:txBody><a:bodyPr lIns="0" tIns="0" rIns="0" bIns="0"/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1400"><a:latin typeface="Cambria Math"/></a:defRPr></a:pPr>${content}</a:p></xdr:txBody></xdr:sp>`;
  return `<xdr:twoCellAnchor editAs="twoCell">${marker('from', 3, left, top)}${marker('to', 3, width, height)}<mc:AlternateContent><mc:Choice Requires="a14">${body('<a14:m>' + equation + '</a14:m>')}</mc:Choice><mc:Fallback>${body('<a:r><a:t>' + xmlText(formula.source) + '</a:t></a:r>')}</mc:Fallback></mc:AlternateContent><xdr:clientData/></xdr:twoCellAnchor>`;
}

export async function embedTeachingEquations(
  zip: JSZip,
  sheet: string,
  formulas: readonly Formula[],
) {
  const { sheets } = await sheetParts(zip);
  const path = sheets.get(sheet);
  if (!path) throw new Error('Missing formula worksheet');
  const relationPath = relationshipPart(path);
  const [doc, types, oldLinks] = await Promise.all([
    readXml(zip, path),
    readXml(zip, '[Content_Types].xml'),
    readXml(zip, relationPath),
  ]);
  const root = doc?.documentElement;
  const links =
    oldLinks?.documentElement ?? emptyRelationships().documentElement!;
  if (!root || !doc || !types?.documentElement || child(root, 'drawing'))
    throw new Error('Invalid formula worksheet');
  const rel = registerPart(
    types.documentElement,
    links,
    path,
    '../drawings/teachingFormulas.xml',
    office + '/drawing',
    'application/vnd.openxmlformats-officedocument.drawing+xml',
    'rIdTeachingFormulas',
  );
  const element = doc.createElementNS(spreadsheet, 'drawing');
  element.setAttributeNS(office, 'r:id', rel);
  root.insertBefore(
    element,
    Array.from(root.children).find((node) =>
      [
        'legacyDrawing',
        'legacyDrawingHF',
        'picture',
        'oleObjects',
        'controls',
        'webPublishItems',
        'tableParts',
        'extLst',
      ].includes(node.localName ?? ''),
    ) ?? null,
  );
  const rows = new Map(
    elements(child(root, 'sheetData'), 'row').map(
      (row) => [Number(row.getAttribute('r')), row] as const,
    ),
  );
  const columns = elements(child(root, 'cols'), 'col');
  const formulaLeft = [1, 2, 3].reduce((x, column) => {
    const style = columns.find(
      (col) =>
        Number(col.getAttribute('min')) <= column &&
        Number(col.getAttribute('max')) >= column,
    );
    const width = Number(style?.getAttribute('width') || '8.43');
    return x + Math.round(width * 7) * 9525;
  }, 0);
  let top = 0;
  let line = 1;
  const anchors = formulas.map((formula, index) => {
    const row = rows.get(formula.row + 2);
    if (!row) throw new Error('Unbound workbook equation');
    const lines = Math.max(
      1,
      ...Array.from(formula.native.getElementsByTagNameNS(math, 'm')).map(
        (matrix) => elements(matrix, 'mr').length,
      ),
      ...Array.from(formula.native.getElementsByTagNameNS(math, 'eqArr')).map(
        (array) => elements(array, 'e').length,
      ),
    );
    const height = Math.min(390, 34 + lines * 23);
    row.setAttribute('ht', String(height));
    row.setAttribute('customHeight', '1');
    for (; line < formula.row + 2; line++)
      top += Number(rows.get(line)?.getAttribute('ht') || '15') * emusPerPoint;
    return shape(
      formula,
      index + 1,
      (height - 3) * emusPerPoint,
      formulaLeft,
      Math.round(top),
    );
  });
  zip.file(
    drawingPath,
    xml(
      `<xdr:wsDr xmlns:xdr="${xdr}" xmlns:a="${drawing}" xmlns:mc="${mc}" xmlns:a14="${drawing2010}" mc:Ignorable="a14">${anchors.join('')}</xdr:wsDr>`,
    ),
  );
  declareNamespace(root, 'r', office);
  writeXml(zip, path, root);
  writeXml(zip, '[Content_Types].xml', types.documentElement);
  writeXml(zip, relationPath, links);
}

export async function attachTeachingEquations(
  zip: JSZip,
  sheet: string,
  rows: SheetRow[],
  sources: ReadonlyMap<string, FormulaSource>,
): Promise<TeachingImportIssue[]> {
  const { sheets } = await sheetParts(zip);
  const path = sheets.get(sheet);
  if (!path) return [];
  const doc = await readXml(zip, path);
  const relation = child(doc?.documentElement, 'drawing')?.getAttributeNS(
    office,
    'id',
  );
  if (!relation) return [];
  const link = (await relationships(zip, path)).find(
    ({ id, type }) => id === relation && type === office + '/drawing',
  );
  const part = await readXml(zip, link?.path).catch(() => undefined);
  if (part?.documentElement?.namespaceURI !== xdr)
    return [{ code: 'formulaDrawing', sheet }];

  const byCell = new Map(rows.map((row) => [row.cells?.[3], row] as const));
  const nextRow = new Map(
    rows.map((row, index) => [row, rows[index + 1]?.row]),
  );
  const sheetRows = elements(child(doc?.documentElement, 'sheetData'), 'row');
  const defaultHeight =
    Number(
      child(doc?.documentElement, 'sheetFormatPr')?.getAttribute(
        'defaultRowHeight',
      ),
    ) || 15;
  const rowHeights = sheetRows.map(
    (row) =>
      [
        Number(row.getAttribute('r')),
        row.hasAttribute('ht') ? Number(row.getAttribute('ht')) : defaultHeight,
      ] as const,
  );
  const byCode = new Map<string, SheetRow[]>();
  for (const row of rows) {
    const code = cellKey(row.values[0]);
    const matches = byCode.get(code) ?? [];
    matches.push(row);
    byCode.set(code, matches);
  }
  const sheetIssues: TeachingImportIssue[] = [];
  const issue = (
    code: string,
    row?: SheetRow,
    cell?: string,
    reference?: string,
    detail?: string,
  ) => {
    if (!row)
      sheetIssues.push({ code, sheet, cell, reference, actual: detail });
    else (row.issues ??= []).push({ column: 3, code, cell, detail });
  };
  const matched = new Set<SheetRow>();
  for (const anchor of Array.from(part.documentElement.children)) {
    if (anchor.namespaceURI !== xdr) continue;
    const containers = Array.from(
      anchor.getElementsByTagNameNS(drawing2010, 'm'),
    );
    if (!containers.length) continue;
    const from = child(anchor, 'from');
    const r = indexOf(child(from, 'row')?.textContent);
    const c = indexOf(child(from, 'col')?.textContent);
    const cell =
      r >= 0 && r < 1_048_576 && c >= 0 && c < 16_384
        ? XLSX.utils.encode_cell({ r, c })
        : undefined;
    const positioned = cell && byCell.get(cell);
    const shape = Array.from(anchor.getElementsByTagNameNS(xdr, 'sp')).find(
      (candidate) => candidate.getElementsByTagNameNS(drawing2010, 'm').length,
    );
    const properties = child(child(shape, 'nvSpPr'), 'cNvPr');
    const marked = [
      properties?.getAttribute('descr'),
      properties?.getAttribute('name'),
    ]
      .find((value) => value?.startsWith(shapePrefix))
      ?.slice(shapePrefix.length);
    const codeRows = marked ? (byCode.get(cellKey(marked)) ?? []) : [];
    if (
      !positioned ||
      (marked !== undefined &&
        (codeRows.length !== 1 || codeRows[0] !== positioned))
    ) {
      issue('formulaPosition', positioned || undefined, cell, marked, marked);
      for (const row of codeRows)
        if (row !== positioned)
          issue(
            'formulaPosition',
            row,
            row.cells?.[3] ?? undefined,
            marked,
            marked,
          );
      continue;
    }
    if (containers.length !== 1 || matched.has(positioned)) {
      issue('formulaMultiple', positioned, cell);
      continue;
    }
    matched.add(positioned);
    const next = nextRow.get(positioned);
    if (!marked && next !== undefined) {
      const to = child(anchor, 'to');
      const end = indexOf(child(to, 'row')?.textContent) + 1;
      const extent = Number(child(anchor, 'ext')?.getAttribute('cy'));
      const startOffset = Number(child(from, 'rowOff')?.textContent) || 0;
      const distance =
        rowHeights.reduce(
          (height, [row, points]) =>
            row > r && row < next ? height + points - defaultHeight : height,
          (next - positioned.row) * defaultHeight,
        ) * emusPerPoint;
      if (
        end > next ||
        (end === next && indexOf(child(to, 'rowOff')?.textContent) > 0) ||
        extent + startOffset > distance
      ) {
        issue('formulaPosition', positioned, cell);
        continue;
      }
    }
    try {
      const container = containers[0];
      const equations = container.getElementsByTagNameNS(math, 'oMath');
      if (equations.length !== 1) throw new UnsupportedWordMath('oMath');
      const wordMath = isolateWordMath(equations[0], true);
      const latex = wordMathToLatex(equations[0]).trim();
      if (!latex) throw new UnsupportedWordMath('oMath');
      const imported =
        marked === undefined ? undefined : sources.get(cellKey(marked));
      const source =
        imported?.key === sourceKey(latex, imported?.value ?? '')
          ? imported.value
          : undefined;
      const text = positioned.values[3].trim();
      if (
        positioned.errors.includes(3) ||
        (text && text !== (source ?? latex))
      ) {
        issue('formulaConflict', positioned, cell);
        continue;
      }
      positioned.values[3] = source ?? latex;
      positioned.wordMath = wordMath;
      if (source !== undefined) positioned.nativeSourceMatches = true;
    } catch (error) {
      if (!(error instanceof UnsupportedWordMath)) throw error;
      issue(
        'formulaUnsupported',
        positioned,
        cell,
        marked,
        error.structure.slice(0, 60),
      );
    }
  }
  return sheetIssues;
}
