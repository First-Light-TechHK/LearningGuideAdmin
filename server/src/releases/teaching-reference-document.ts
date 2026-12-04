import { BadRequestException } from '@nestjs/common';
import { DOMParser, XMLSerializer, type Element } from '@xmldom/xmldom';
import {
  Document,
  HeadingLevel,
  ImageRun,
  Math as WordMath,
  MathRun,
  Packer,
  Paragraph,
  TextRun,
} from 'docx';
import { latexToMath } from 'docx/math';
import JSZip from 'jszip';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import {
  isolateWordMath,
  storedWordMath,
  UnsupportedWordMath,
  wordMathToLatex,
} from '../files/docx-math';
import {
  TeachingImportError,
  type TeachingImportIssue,
} from './teaching-import-issues';
import {
  referenceImageBytes,
  referenceTransferLimits,
  type ReferenceKind,
} from './teaching-reference-limits';

export type { ReferenceKind } from './teaching-reference-limits';
export type ReferenceDocumentRow = {
  code: string;
  names: { en: string; zh: string };
  summary: { en: string; zh: string };
  displayName?: string;
  aliases?: string[];
  kind: ReferenceKind;
  value: string;
  bytes?: Buffer;
  wordMath?: string;
  warning?: TeachingImportIssue;
  issue?: 'multipleAssets' | 'invalidFormula';
  diagnostic?: TeachingImportIssue;
  paragraph?: number;
  assetParagraph?: number;
};
const base = 'http://schemas.openxmlformats.org/';
const word = base + 'wordprocessingml/2006/main';
const drawing = base + 'drawingml/2006/main';
const wordDrawing = base + 'drawingml/2006/wordprocessingDrawing';
const math = base + 'officeDocument/2006/math';
const relation = base + 'officeDocument/2006/relationships';
const rels = base + 'package/2006/relationships';
const docStyle = 'TeachingReferenceFile';
const currentDocStyle = 'TeachingReferenceFileV2';
const fieldStyle = 'TeachingReferenceField';
const sourceStyle = 'TeachingReferenceLatexSource';
const fieldLabels = /^(Name|Explanation|Formula|Image)[ \t]*[:：][ \t]*/i;
type CurrentField = 'Name' | 'Explanation' | 'Formula' | 'Image';
function labelOf(value: string) {
  const match = fieldLabels.exec(value);
  if (match)
    return {
      field: (match[1][0].toUpperCase() +
        match[1].slice(1).toLowerCase()) as CurrentField,
      value: value.slice(match[0].length),
    };
}
const originalPath = 'customXml/teaching-images.xml';
const formulaPath = 'customXml/teaching-formulas.xml';
const digest = (bytes: Buffer) =>
  createHash('sha256').update(bytes).digest('hex');
const fields = [
  'English name',
  'Chinese name',
  'English summary',
  'Chinese summary',
  'Display name',
  'Aliases',
  'LaTeX',
] as const;
function invalid(): never {
  throw new BadRequestException('TEACHING_REFERENCE_DOCUMENT_INVALID');
}

function formulaKey(code: string, equation: Element) {
  const structure = (node: Element): unknown => [
    node.localName,
    Array.from(node.attributes)
      .filter((attribute) => attribute.namespaceURI === math)
      .map((attribute) => [attribute.localName, attribute.value])
      .sort(),
    node.localName === 't'
      ? node.textContent
      : Array.from(node.children)
          .filter((child) => child.namespaceURI === math)
          .map(structure),
  ];
  return digest(
    Buffer.from(JSON.stringify([code.trim(), structure(equation)])),
  );
}

function semanticFormulaKey(code: string, value: string) {
  return digest(Buffer.from(JSON.stringify([code.trim(), value])));
}

function nativeFormula(value: string) {
  try {
    const children = latexToMath(value);
    return children.length ? new WordMath({ children }) : undefined;
  } catch {
    return undefined;
  }
}

function formulaSource(value: string) {
  return new Paragraph({
    style: sourceStyle,
    children: value
      .split(/\r\n?|\n/)
      .map(
        (text, index) =>
          new TextRun({ text, break: index > 0 ? 1 : undefined }),
      ),
  });
}

function labelled(label: CurrentField, value = '') {
  const [first, ...rest] = value.split('\n');
  return new Paragraph({
    style: fieldStyle,
    children: [
      new TextRun({ text: label + ':', bold: true }),
      new TextRun(' ' + first),
      ...rest.map((text) => new TextRun({ text, break: 1 })),
    ],
  });
}

export async function referenceDocument(
  kind: ReferenceKind,
  rows: ReferenceDocumentRow[],
) {
  const originals = new Map<string, { preview: string; data: Buffer }>();
  const formulas: { code: string; value: string; native?: Element }[] = [];
  const children: Paragraph[] = [
    new Paragraph({
      style: currentDocStyle,
      text: kind === 'latex' ? 'Formula references' : 'Image references',
    }),
  ];
  for (const [index, row] of rows.entries()) {
    if (index > 0) children.push(new Paragraph(''));
    children.push(
      new Paragraph({ heading: HeadingLevel.HEADING_3, text: row.code }),
      labelled('Name', row.names.en || row.names.zh),
      labelled('Explanation', row.summary.en || row.summary.zh),
    );
    if (kind === 'latex') {
      const preserved = row.wordMath ? storedWordMath(row.wordMath) : undefined;
      const equation = preserved
        ? new WordMath({ children: [new MathRun('0')] })
        : nativeFormula(row.value);
      children.push(labelled('Formula'));
      if (equation) {
        formulas.push({ code: row.code, value: row.value, native: preserved });
        children.push(
          new Paragraph({
            children: [equation],
          }),
        );
      } else children.push(formulaSource(row.value));
      continue;
    }
    const bytes = row.bytes;
    if (!bytes) invalid();
    const extension = row.value.split('.').at(-1)?.toLowerCase();
    const metadata = await sharp(bytes).metadata();
    const type =
      extension === 'jpg' ? 'jpg' : extension === 'gif' ? 'gif' : 'png';
    const preview =
      extension === 'webp'
        ? await sharp(bytes)
            .resize({
              width: 800,
              height: 800,
              fit: 'inside',
              withoutEnlargement: true,
            })
            .png()
            .toBuffer()
        : bytes;
    const originalHash = extension === 'webp' ? digest(bytes) : undefined;
    const previewHash = originalHash ? digest(preview) : undefined;
    if (originalHash && previewHash)
      originals.set(originalHash, { preview: previewHash, data: bytes });
    const ratio = Math.min(
      1,
      420 / Math.max(metadata.width, 1),
      320 / Math.max(metadata.height, 1),
    );
    children.push(
      labelled('Image'),
      new Paragraph({
        children: [
          new ImageRun({
            type,
            data: preview,
            altText: {
              name: row.code,
              description: originalHash
                ? 'TeachingOriginal:' + originalHash + ':' + previewHash
                : row.names.en,
            },
            transformation: {
              width: Math.max(1, Math.round(metadata.width * ratio)),
              height: Math.max(1, Math.round(metadata.height * ratio)),
            },
          }),
        ],
      }),
    );
  }
  const bytes = await Packer.toBuffer(
    new Document({
      styles: {
        paragraphStyles: [
          {
            id: currentDocStyle,
            name: 'Teaching reference file',
            basedOn: 'Normal',
            run: { bold: true },
          },
          {
            id: fieldStyle,
            name: 'Teaching reference field',
            basedOn: 'Normal',
          },
          {
            id: sourceStyle,
            name: 'LaTeX source (Word equation unavailable)',
            basedOn: 'Normal',
          },
        ],
      },
      sections: [{ children }],
    }),
  );
  if (!originals.size && !formulas.length) return bytes;
  const zip = await JSZip.loadAsync(bytes);
  if (formulas.length) {
    const path = 'word/document.xml';
    const document = new DOMParser().parseFromString(
      await zip.file(path)!.async('string'),
      'application/xml',
    );
    const equations = Array.from(
      document.getElementsByTagNameNS(math, 'oMath'),
    );
    if (equations.length !== formulas.length) invalid();
    let rewritten = false;
    const manifest = formulas.flatMap(({ code, value, native }, i) => {
      let equation = equations[i];
      if (native) {
        equation.parentNode!.replaceChild(
          document.importNode(native, true),
          equation,
        );
        equation =
          native.localName === 'oMath'
            ? native
            : native.getElementsByTagNameNS(math, 'oMath')[0];
        rewritten = true;
      } else {
        try {
          if (!wordMathToLatex(equation).trim()) invalid();
        } catch (error) {
          if (!(error instanceof BadRequestException)) throw error;
          const paragraph = equation.parentNode!;
          paragraph.removeChild(equation);
          const properties = document.createElementNS(word, 'w:pPr');
          const style = document.createElementNS(word, 'w:pStyle');
          style.setAttributeNS(word, 'w:val', sourceStyle);
          properties.appendChild(style);
          paragraph.insertBefore(properties, paragraph.firstChild);
          const run = document.createElementNS(word, 'w:r');
          for (const [index, line] of value.split(/\r\n?|\n/).entries()) {
            if (index) run.appendChild(document.createElementNS(word, 'w:br'));
            const text = document.createElementNS(word, 'w:t');
            text.setAttributeNS(
              'http://www.w3.org/XML/1998/namespace',
              'xml:space',
              'preserve',
            );
            text.appendChild(document.createTextNode(line));
            run.appendChild(text);
          }
          paragraph.appendChild(run);
          rewritten = true;
          return [];
        }
      }
      const appearance = digest(Buffer.from(isolateWordMath(equation)));
      let semantic = '';
      try {
        semantic = semanticFormulaKey(code, wordMathToLatex(equation).trim());
      } catch (error) {
        if (!(error instanceof UnsupportedWordMath)) throw error;
      }
      return [
        `<formula key="${formulaKey(code, equation)}" semantic="${semantic}" appearance="${appearance}"${native ? ' native="1"' : ''}>${Buffer.from(value).toString('base64')}</formula>`,
      ];
    });
    if (rewritten)
      zip.file(path, new XMLSerializer().serializeToString(document));
    if (!manifest.length)
      return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    zip.file(
      formulaPath,
      '<teachingFormulas>' + manifest.join('') + '</teachingFormulas>',
    );
  } else {
    zip.file(
      originalPath,
      '<?xml version="1.0" encoding="UTF-8"?><teachingImages>' +
        [...originals]
          .map(
            ([hash, { preview, data }]) =>
              '<image preview="' +
              preview +
              '" original="' +
              hash +
              '">' +
              data.toString('base64') +
              '</image>',
          )
          .join('') +
        '</teachingImages>',
    );
  }
  const part = formulas.length ? formulaPath : originalPath;
  const relPath = 'word/_rels/document.xml.rels';
  const xml = await zip.file(relPath)!.async('string');
  zip.file(
    relPath,
    xml.replace(
      '</Relationships>',
      '<Relationship Id="rIdTeachingOriginals" Type="' +
        relation +
        '/customXml" Target="../' +
        part +
        '"/></Relationships>',
    ),
  );
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

export async function readReferenceDocument(
  zip: JSZip,
  expectedKind?: ReferenceKind,
): Promise<ReferenceDocumentRow[] | null> {
  const body = await zip.file('word/document.xml')?.async('string');
  if (!body)
    throw new TeachingImportError(
      [{ code: 'wordUnreadable' }],
      'TEACHING_REFERENCE_DOCUMENT_INVALID',
    );
  const parser = new DOMParser();
  const root = parser.parseFromString(body, 'application/xml');
  const paras = Array.from(root.getElementsByTagNameNS(word, 'p'));
  const style = (p: (typeof paras)[number]) =>
    p
      .getElementsByTagNameNS(word, 'pStyle')
      .item(0)
      ?.getAttributeNS(word, 'val');
  const content = (p: (typeof paras)[number]) =>
    Array.from(p.getElementsByTagNameNS(word, '*'))
      .map((el) =>
        el.localName === 't'
          ? (el.textContent ?? '')
          : el.localName === 'br'
            ? '\n'
            : el.localName === 'tab'
              ? '\t'
              : '',
      )
      .join('');
  const paragraphStyles = new Set(['Heading3']);
  const stylesXml = await zip.file('word/styles.xml')?.async('string');
  if (stylesXml) {
    const styles = parser
      .parseFromString(stylesXml, 'application/xml')
      .getElementsByTagNameNS(word, 'style');
    for (const entry of Array.from(styles)) {
      const id = entry.getAttributeNS(word, 'styleId');
      if (
        id &&
        entry
          .getElementsByTagNameNS(word, 'outlineLvl')[0]
          ?.getAttributeNS(word, 'val') === '2'
      )
        paragraphStyles.add(id);
    }
  }
  const headings = paras.map(
    (p) =>
      paragraphStyles.has(style(p) ?? '') ||
      p
        .getElementsByTagNameNS(word, 'outlineLvl')[0]
        ?.getAttributeNS(word, 'val') === '2',
  );
  const paragraphs = paras.map((p) => ({
    style: style(p),
    text: content(p),
    images: Array.from(p.getElementsByTagNameNS(drawing, 'blip')),
    equations: Array.from(p.getElementsByTagNameNS(math, 'oMath')),
  }));
  const first = paras[0];
  if (!first)
    throw new TeachingImportError(
      [{ code: 'wordNoHeadings' }],
      'TEACHING_REFERENCE_DOCUMENT_INVALID',
    );
  const title = content(first);
  const marker = style(first);
  const structured = marker === currentDocStyle || marker === docStyle;
  const titled = /^(Formula|Image) references$/.test(title);
  const labels = new Set(
    paragraphs.map((p) => labelOf(p.text)?.field).filter(Boolean),
  );
  const handwritten =
    !structured &&
    !!expectedKind &&
    (titled ||
      (headings.some(Boolean) &&
        (labels.has('Explanation') || labels.size >= 2)));
  if (!structured && !handwritten) return null;
  const current = marker === currentDocStyle || handwritten;
  const kind =
    title === 'Formula references'
      ? 'latex'
      : title === 'Image references'
        ? 'image'
        : handwritten && expectedKind
          ? expectedKind
          : undefined;
  if (!kind)
    throw new TeachingImportError(
      [{ code: 'wordTitle', paragraph: 1 }],
      'TEACHING_REFERENCE_DOCUMENT_INVALID',
    );
  if (expectedKind && kind !== expectedKind) {
    throw new TeachingImportError(
      [{ code: 'wordWrongKind', actual: title }],
      'TEACHING_REFERENCE_WRONG_KIND',
    );
  }
  const relationXml = await zip
    .file('word/_rels/document.xml.rels')
    ?.async('string');
  const targets = new Map<string, string>();
  const externalImages = new Set<string>();
  if (relationXml)
    for (const rel of Array.from(
      parser
        .parseFromString(relationXml, 'application/xml')
        .getElementsByTagNameNS(rels, 'Relationship'),
    )) {
      const target = rel.getAttribute('Target')?.replace(/^\/word\//, '');
      const id = rel.getAttribute('Id');
      if (
        id &&
        rel.getAttribute('Type') === relation + '/image' &&
        rel.getAttribute('TargetMode') === 'External'
      )
        externalImages.add(id);
      if (
        id &&
        target &&
        /^media\/[^/\\]+$/.test(target) &&
        rel.getAttribute('Type') === relation + '/image' &&
        rel.getAttribute('TargetMode') !== 'External'
      )
        targets.set(id, target);
    }
  const originals = new Map<string, { preview: string; bytes: Buffer }>();
  type FormulaSource = {
    value: string;
    appearance: string | null;
    native: boolean;
  };
  const formulaSources = new Map<string, FormulaSource>();
  const semanticSources = new Map<string, FormulaSource>();
  const formulaXml = current && (await zip.file(formulaPath)?.async('string'));
  if (formulaXml) {
    for (const entry of Array.from(
      parser
        .parseFromString(formulaXml, 'application/xml')
        .getElementsByTagName('formula'),
    )) {
      const key = entry.getAttribute('key') ?? '';
      const value = Buffer.from(entry.textContent ?? '', 'base64').toString(
        'utf8',
      );
      if (
        /^[a-f0-9]{64}$/.test(key) &&
        value.trim() &&
        value.length <= 2000 &&
        !/[$<>]/.test(value)
      ) {
        const source = {
          value,
          appearance: entry.getAttribute('appearance'),
          native: entry.getAttribute('native') === '1',
        };
        formulaSources.set(key, source);
        const semantic = entry.getAttribute('semantic') ?? '';
        if (/^[a-f0-9]{64}$/.test(semantic))
          semanticSources.set(semantic, source);
      }
    }
  }
  const originalXml = await zip.file(originalPath)?.async('string');
  let originalEntries: Element[] = [];
  if (originalXml) {
    try {
      originalEntries = Array.from(
        parser
          .parseFromString(originalXml, 'application/xml')
          .getElementsByTagName('image'),
      );
    } catch {
      // The corresponding row can still offer the embedded preview image.
    }
  }
  for (const entry of originalEntries) {
    const bytes = Buffer.from(entry.textContent ?? '', 'base64');
    const preview = entry.getAttribute('preview');
    const original = entry.getAttribute('original');
    if (
      !preview ||
      !/^[a-f0-9]{64}$/.test(preview) ||
      bytes.length > referenceImageBytes ||
      bytes.toString('ascii', 8, 12) !== 'WEBP' ||
      digest(bytes) !== original ||
      originals.has(original)
    )
      continue;
    originals.set(original, { preview, bytes });
  }
  const rows: ReferenceDocumentRow[] = [];
  let row: ReferenceDocumentRow | undefined;
  const seen = new Set<string>();
  let field: CurrentField | undefined;
  let values = new Map<CurrentField, string[]>();
  const assetField = kind === 'latex' ? 'Formula' : 'Image';
  const order: CurrentField[] = ['Name', 'Explanation', assetField];
  const start = structured || titled ? 1 : 0;
  let paragraph = start;
  let sourceText: string | undefined;
  let assetParagraph: number | undefined;
  let formulaProblem: string | undefined;
  let chosenLabels = new Set<number>();
  let ambiguousLabels = new Set<number>();
  const recognizeLabels = (first: number) => {
    chosenLabels = new Set();
    ambiguousLabels = new Set();
    const matches = new Map<CurrentField, number[]>();
    let end = first;
    while (end < paragraphs.length && !headings[end]) {
      const label = labelOf(paragraphs[end].text);
      if (label) {
        const positions = matches.get(label.field);
        if (positions) positions.push(end);
        else matches.set(label.field, [end]);
      }
      end++;
    }
    const hasAsset = (index: number) => {
      for (let i = index; i < end; i++) {
        const item = paragraphs[i];
        if (i !== index && labelOf(item.text)) return false;
        if (
          item.images.length ||
          item.equations.length ||
          item.style === sourceStyle
        )
          return true;
        if (i !== index && item.text.trim()) return false;
      }
      return false;
    };
    for (const [key, indexes] of matches) {
      const styled = indexes.filter(
        (index) => paragraphs[index].style === fieldStyle,
      );
      if (styled.length) {
        styled.forEach((index) => chosenLabels.add(index));
      } else if (indexes.length === 1) {
        chosenLabels.add(indexes[0]);
      } else {
        const native = key === assetField ? indexes.filter(hasAsset) : [];
        if (native.length === 1) chosenLabels.add(native[0]);
        else ambiguousLabels.add(indexes[0]);
      }
    }
  };
  const report = (code: string, detail: Partial<TeachingImportIssue> = {}) => {
    const issue = {
      code,
      paragraph,
      ...detail,
      ...(row?.code && { reference: row.code }),
    };
    if (!row)
      throw new TeachingImportError(
        [issue],
        'TEACHING_REFERENCE_DOCUMENT_INVALID',
      );
    row.diagnostic ??= issue;
  };
  const finalize = () => {
    if (!row || row.diagnostic) return;
    const value = (key: CurrentField) =>
      values.get(key)?.join('\n').trim() ?? '';
    if (current) {
      row.names.en = value('Name');
      row.summary.en = value('Explanation');
      const formula = sourceText ?? value('Formula');
      if (row.value && formula) row.issue = 'multipleAssets';
      else if (formula) row.value = formula;
      if (value('Image')) report('wordAssetField', { field: 'Image' });
    }
    const missing =
      !row.names.en.trim() && !row.names.zh.trim()
        ? 'Name'
        : !row.summary.en.trim() && !row.summary.zh.trim()
          ? 'Explanation'
          : !row.issue && (kind === 'latex' ? !row.value.trim() : !row.bytes)
            ? assetField
            : undefined;
    if (missing)
      report('wordFieldMissing', { field: missing, paragraph: row.paragraph });
    else if (row.issue)
      report(
        row.issue === 'invalidFormula'
          ? 'wordFormulaInvalid'
          : 'wordMultipleFormulas',
        {
          field: 'Formula',
          paragraph: assetParagraph ?? row.paragraph,
          actual: formulaProblem,
        },
      );
  };
  for (let index = start; index < paragraphs.length; index++) {
    const p = paras[index];
    const { text: line, images: pictures, equations } = paragraphs[index];
    if (headings[index]) {
      finalize();
      paragraph = index + 1;
      row = {
        code: line.trim(),
        paragraph,
        names: { en: '', zh: '' },
        summary: { en: '', zh: '' },
        kind,
        value: '',
      };
      rows.push(row);
      seen.clear();
      field = undefined;
      values = new Map();
      sourceText = undefined;
      assetParagraph = undefined;
      formulaProblem = undefined;
      if (current) recognizeLabels(index + 1);
      if (!row.code) report('wordNumberMissing');
      continue;
    }
    paragraph = index + 1;
    if (row?.diagnostic) continue;
    const label = current ? labelOf(line) : undefined;
    if (label && ambiguousLabels.has(index)) {
      report('wordFieldAmbiguous', { field: label.field });
      continue;
    }
    const heading = label && (chosenLabels.has(index) || !row);
    if (heading) {
      const next = label.field;
      if (!row) report('wordNoHeadings');
      if (order[values.size] !== next) {
        report(values.has(next) ? 'wordFieldDuplicate' : 'wordFieldOrder', {
          field: next,
          expected: order[values.size],
        });
        continue;
      }
      field = next;
      values.set(field, [label.value]);
    }
    if (pictures.length) {
      if (!row || kind !== 'image' || (current && field !== 'Image')) {
        report('wordAssetField', { field: 'Image' });
        continue;
      }
      if (row.bytes || pictures.length !== 1) {
        report('wordMultipleImages', { field: 'Image' });
        continue;
      }
      const id = pictures[0].getAttributeNS(relation, 'embed') ?? '';
      if (
        (!id && pictures[0].getAttributeNS(relation, 'link')) ||
        externalImages.has(id)
      ) {
        report('wordImageLinked', { field: 'Image' });
        continue;
      }
      const target = targets.get(id);
      const data = target && zip.file('word/' + target);
      if (!data) {
        report('wordImageMissing', { field: 'Image' });
        continue;
      }
      const preview = await data.async('nodebuffer');
      assetParagraph = paragraph;
      row.assetParagraph = paragraph;
      if (preview.length > referenceImageBytes) {
        report('wordImageSize', {
          field: 'Image',
          limit: referenceImageBytes / (1024 * 1024),
        });
        continue;
      }
      const description =
        p
          .getElementsByTagNameNS(wordDrawing, 'docPr')
          .item(0)
          ?.getAttribute('descr') ?? '';
      const marker = /^TeachingOriginal:([a-f0-9]{64}):([a-f0-9]{64})$/.exec(
        description,
      );
      row.bytes = preview;
      if (marker) {
        const original = originals.get(marker[1]);
        if (!original || original.preview !== marker[2]) {
          row.warning = {
            code: 'wordOriginalImageMissing',
            reference: row.code,
            field: 'Image',
            paragraph,
          };
        } else if (digest(preview) === marker[2]) row.bytes = original.bytes;
      }
    }
    if (equations.length) {
      if (!row || kind !== 'latex' || (current && field !== 'Formula')) {
        report('wordAssetField', { field: 'Formula' });
        continue;
      }
      assetParagraph = paragraph;
      row.assetParagraph = paragraph;
      if (seen.has('LaTeX') || equations.length > 1) {
        row.issue = 'multipleAssets';
        continue;
      }
      seen.add('LaTeX');
      try {
        const xml = isolateWordMath(equations[0]);
        const original = formulaSources.get(formulaKey(row.code, equations[0]));
        let converted: string | undefined;
        try {
          converted = wordMathToLatex(equations[0]).trim();
        } catch (error) {
          if (!original || !(error instanceof UnsupportedWordMath)) throw error;
        }
        const cached =
          original ??
          (converted
            ? semanticSources.get(semanticFormulaKey(row.code, converted))
            : undefined);
        const value = cached?.value ?? converted ?? '';
        if (!value || value.length > 2000 || /[$<>]/.test(value))
          throw new UnsupportedWordMath('LaTeX output');
        row.value = value;
        if (
          !cached ||
          cached.native ||
          (cached.appearance && cached.appearance !== digest(Buffer.from(xml)))
        )
          row.wordMath = xml;
      } catch (error) {
        if (!(error instanceof UnsupportedWordMath)) throw error;
        row.issue = 'invalidFormula';
        formulaProblem = error.structure.slice(0, 60);
      }
    }
    if (current) {
      if (heading) continue;
      if (field === 'Formula' && paragraphs[index].style === sourceStyle) {
        if (sourceText !== undefined) row!.issue = 'multipleAssets';
        sourceText = line;
        assetParagraph = paragraph;
        continue;
      }
      if (field) values.get(field)?.push(line);
      else if (line.trim()) report(row ? 'wordFieldUnknown' : 'wordNoHeadings');
      continue;
    }
    if (!line.trim()) continue;
    if (!row) {
      report('wordNoHeadings');
      continue;
    }
    const legacyField = fields.find((key) => line.startsWith(key + ': '));
    if (!legacyField || seen.has(legacyField)) {
      report(legacyField ? 'wordFieldDuplicate' : 'wordFieldUnknown', {
        field: legacyField,
      });
      continue;
    }
    seen.add(legacyField);
    const value = line.slice(legacyField.length + 2);
    switch (legacyField) {
      case 'English name':
        row.names.en = value;
        break;
      case 'Chinese name':
        row.names.zh = value;
        break;
      case 'English summary':
        row.summary.en = value;
        break;
      case 'Chinese summary':
        row.summary.zh = value;
        break;
      case 'Display name':
        row.displayName = value;
        break;
      case 'Aliases': {
        let aliases: unknown;
        try {
          aliases = JSON.parse(value);
        } catch {
          report('wordFieldValue', { field: 'Aliases' });
          break;
        }
        if (
          !Array.isArray(aliases) ||
          aliases.length > 80 ||
          !aliases.every(
            (item: unknown) =>
              typeof item === 'string' && item.length <= 80 && item.trim(),
          )
        ) {
          report('wordFieldValue', { field: 'Aliases' });
          break;
        }
        row.aliases = aliases;
        break;
      }
      case 'LaTeX':
        if (kind !== 'latex') {
          report('wordAssetField', { field: 'Formula' });
          break;
        }
        row.value = value;
        break;
    }
  }
  finalize();
  if (!rows.length)
    throw new TeachingImportError(
      [{ code: 'wordNoHeadings' }],
      'TEACHING_REFERENCE_DOCUMENT_INVALID',
    );
  if (rows.length > referenceTransferLimits[kind].rows)
    throw new TeachingImportError(
      [{ code: 'wordRowLimit', limit: referenceTransferLimits[kind].rows }],
      'TEACHING_REFERENCE_DOCUMENT_INVALID',
    );
  return rows;
}
