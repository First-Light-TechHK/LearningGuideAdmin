import { DOMParser } from '@xmldom/xmldom';
import type JSZip from 'jszip';
import {
  child,
  elements,
  indexOf,
  office,
  packageRel,
  readXml,
  registerPart,
  relationships,
  sheetParts,
  spreadsheet,
  writeXml,
  xml,
} from './teaching-xlsx-package';
const rich = 'http://schemas.microsoft.com/office/spreadsheetml/2017/richdata';
const localLink =
  'http://schemas.microsoft.com/office/spreadsheetml/2022/richvaluerel';

const parts = [
  [
    'metadata.xml',
    office + '/sheetMetadata',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheetMetadata+xml',
  ],
  [
    'richData/richValueRel.xml',
    'http://schemas.microsoft.com/office/2022/10/relationships/richValueRel',
    'application/vnd.ms-excel.richvaluerel+xml',
  ],
  [
    'richData/rdrichvalue.xml',
    'http://schemas.microsoft.com/office/2017/06/relationships/rdRichValue',
    'application/vnd.ms-excel.rdrichvalue+xml',
  ],
  [
    'richData/rdrichvaluestructure.xml',
    'http://schemas.microsoft.com/office/2017/06/relationships/rdRichValueStructure',
    'application/vnd.ms-excel.rdrichvaluestructure+xml',
  ],
  [
    'richData/rdRichValueTypes.xml',
    'http://schemas.microsoft.com/office/2017/06/relationships/rdRichValueTypes',
    'application/vnd.ms-excel.rdrichvaluetypes+xml',
  ],
] as const;

export async function readTeachingImages(zip: JSZip, sheet: string) {
  const { links, sheets } = await sheetParts(zip);
  const part = (suffix: string) =>
    links.find((link) => link.type.endsWith('/' + suffix))?.path;
  const imageRelations = part('richValueRel');
  const [sheetDoc, meta, values, structures, relationDoc, media] =
    await Promise.all([
      readXml(zip, sheets.get(sheet)),
      readXml(zip, part('sheetMetadata')),
      readXml(zip, part('rdRichValue')),
      readXml(zip, part('rdRichValueStructure')),
      readXml(zip, imageRelations),
      imageRelations ? relationships(zip, imageRelations) : [],
    ]);
  const attributes = elements(
    child(meta?.documentElement, 'metadataTypes'),
    'metadataType',
  );
  const richType =
    attributes.findIndex(
      (attribute) => attribute.getAttribute('name') === 'XLRICHVALUE',
    ) + 1;
  const future = elements(meta?.documentElement, 'futureMetadata').find(
    (item) => item.getAttribute('name') === 'XLRICHVALUE',
  );
  const sourceValues = elements(future, 'bk').map((record) =>
    indexOf(record.getElementsByTagNameNS(rich, 'rvb')[0]?.getAttribute('i')),
  );
  const valueMetadata = elements(
    child(meta?.documentElement, 'valueMetadata'),
    'bk',
  ).map((record) => {
    const reference = elements(record, 'rc').find(
      (item) => indexOf(item.getAttribute('t')) === richType,
    );
    return richType > 0
      ? sourceValues[indexOf(reference?.getAttribute('v'))]
      : undefined;
  });
  const keys = elements(structures?.documentElement, 's').map((struct) =>
    struct.getAttribute('t') === '_localImage'
      ? elements(struct, 'k').findIndex(
          (key) => key.getAttribute('n') === '_rvRel:LocalImageIdentifier',
        )
      : -1,
  );
  const targets = new Map(
    media
      .filter(
        (link) =>
          link.type.endsWith('/image') && link.path.startsWith('xl/media/'),
      )
      .map((link) => [link.id, link.path]),
  );
  const relationTargets = elements(relationDoc?.documentElement, 'rel').map(
    (element) => targets.get(element.getAttributeNS(office, 'id') ?? ''),
  );
  const valueTargets = elements(values?.documentElement, 'rv').map((value) => {
    const index = keys[indexOf(value.getAttribute('s'))];
    if (index === undefined || index < 0) return;
    return relationTargets[indexOf(elements(value, 'v')[index]?.textContent)];
  });
  const cells = new Map<string, string | undefined>();
  for (const row of elements(
    child(sheetDoc?.documentElement, 'sheetData'),
    'row',
  )) {
    for (const cell of elements(row, 'c')) {
      const address = cell.getAttribute('r');
      if (address && cell.hasAttribute('vm'))
        cells.set(
          address,
          valueTargets[
            valueMetadata[indexOf(cell.getAttribute('vm')) - 1] ?? -1
          ],
        );
    }
  }
  return { cells, floating: !!child(sheetDoc?.documentElement, 'drawing') };
}

export type TeachingXlsxImage = {
  cell: string;
  bytes: Buffer;
  extension: string;
};

export async function formatFormulaColumn(zip: JSZip, sheet: string) {
  const { sheets } = await sheetParts(zip);
  const path = sheets.get(sheet);
  const doc = await readXml(zip, path);
  const column = elements(child(doc?.documentElement, 'cols'), 'col').find(
    (col) => col.getAttribute('min') === '4' && col.getAttribute('max') === '4',
  );
  const value = elements(child(doc?.documentElement, 'sheetData'), 'row')
    .flatMap((row) => elements(row, 'c'))
    .find((cell) => cell.getAttribute('r') === 'D2');
  const style = value?.getAttribute('s');
  if (column && style && doc && path) {
    column.setAttribute('style', style);
    writeXml(zip, path, doc.documentElement!);
  }
}

export async function embedTeachingImages(
  zip: JSZip,
  sheet: string,
  images: readonly TeachingXlsxImage[],
) {
  const { links, sheets } = await sheetParts(zip);
  const path = sheets.get(sheet);
  const metadataPart =
    links.find(({ type }) => type === office + '/sheetMetadata')?.path ??
    'xl/metadata.xml';
  const [doc, types, bookRels, existingMeta] = await Promise.all([
    readXml(zip, path),
    readXml(zip, '[Content_Types].xml'),
    readXml(zip, 'xl/_rels/workbook.xml.rels'),
    readXml(zip, metadataPart),
  ]);
  if (
    !doc?.documentElement ||
    !path ||
    !types?.documentElement ||
    !bookRels?.documentElement
  )
    throw new Error('Invalid workbook image package');
  const metadata =
    existingMeta?.documentElement ??
    new DOMParser().parseFromString(
      `<metadata xmlns="${spreadsheet}"><metadataTypes count="0"/></metadata>`,
      'application/xml',
    ).documentElement!;
  const metadataTypes = child(metadata, 'metadataTypes');
  const existingValues = child(metadata, 'valueMetadata');
  const valueOffset = elements(existingValues, 'bk').length;
  const byAddress = new Map(
    images.map((image, i) => [image.cell, valueOffset + i + 1]),
  );
  let written = 0;
  for (const row of elements(child(doc.documentElement, 'sheetData'), 'row')) {
    for (const cell of elements(row, 'c')) {
      const vm = byAddress.get(cell.getAttribute('r') ?? '');
      if (!vm) continue;
      while (cell.firstChild) cell.removeChild(cell.firstChild);
      cell.setAttribute('t', 'e');
      cell.setAttribute('vm', String(vm));
      const value = doc.createElementNS(spreadsheet, 'v');
      value.appendChild(doc.createTextNode('#VALUE!'));
      cell.appendChild(value);
      const height = Number(row.getAttribute('ht') || 0);
      if (height < 72) {
        row.setAttribute('ht', '72');
        row.setAttribute('customHeight', '1');
      }
      written++;
    }
  }
  if (written !== images.length) throw new Error('Unbound workbook image');

  const count = images.length;
  const sequence = (render: (i: number) => string) =>
    images.map((_, i) => render(i)).join('');
  const typeIndex = elements(metadataTypes, 'metadataType').length + 1;
  const addition = new DOMParser().parseFromString(
    `<metadata xmlns="${spreadsheet}" xmlns:xlrd="${rich}"><metadataType name="XLRICHVALUE" minSupportedVersion="120000" copy="1" pasteAll="1" pasteValues="1" merge="1" splitFirst="1" rowColShift="1" clearFormats="1" clearComments="1" assign="1" coerce="1"/><futureMetadata name="XLRICHVALUE" count="${count}">${sequence((i) => `<bk><extLst><ext uri="{3e2802c4-a4d2-4d8b-9148-e3be6c30e623}"><xlrd:rvb i="${i}"/></ext></extLst></bk>`)}</futureMetadata><valueMetadata count="${count}">${sequence((i) => `<bk><rc t="${typeIndex}" v="${i}"/></bk>`)}</valueMetadata></metadata>`,
    'application/xml',
  ).documentElement!;
  const ownerDocument = metadata.ownerDocument!;
  metadataTypes.appendChild(
    ownerDocument.importNode(child(addition, 'metadataType'), true),
  );
  metadataTypes.setAttribute('count', String(typeIndex));
  metadata.insertBefore(
    ownerDocument.importNode(child(addition, 'futureMetadata'), true),
    child(metadata, 'cellMetadata') ??
      existingValues ??
      child(metadata, 'extLst') ??
      null,
  );
  const valueMetadata =
    existingValues ??
    metadata.insertBefore(
      ownerDocument.createElementNS(spreadsheet, 'valueMetadata'),
      child(metadata, 'extLst') ?? null,
    );
  for (const entry of elements(child(addition, 'valueMetadata'), 'bk'))
    valueMetadata.appendChild(ownerDocument.importNode(entry, true));
  valueMetadata.setAttribute('count', String(valueOffset + count));
  writeXml(zip, metadataPart, metadata);
  zip.file(
    'xl/richData/rdrichvalue.xml',
    xml(
      `<rvData xmlns="${rich}" count="${count}">${sequence((i) => `<rv s="0"><v>${i}</v><v>5</v></rv>`)}</rvData>`,
    ),
  );
  zip.file(
    'xl/richData/rdrichvaluestructure.xml',
    xml(
      `<rvStructures xmlns="${rich}" count="1"><s t="_localImage"><k n="_rvRel:LocalImageIdentifier" t="i"/><k n="CalcOrigin" t="i"/></s></rvStructures>`,
    ),
  );
  zip.file(
    'xl/richData/rdRichValueTypes.xml',
    xml(
      '<rvTypesInfo xmlns="http://schemas.microsoft.com/office/spreadsheetml/2017/richdata2" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="x" xmlns:x="' +
        spreadsheet +
        '"><global><keyFlags><key name="_Self"><flag name="ExcludeFromFile" value="1"/><flag name="ExcludeFromCalcComparison" value="1"/></key></keyFlags></global></rvTypesInfo>',
    ),
  );
  zip.file(
    'xl/richData/richValueRel.xml',
    xml(
      `<richValueRels xmlns="${localLink}" xmlns:r="${office}">${sequence((i) => `<rel r:id="rId${i + 1}"/>`)}</richValueRels>`,
    ),
  );
  zip.file(
    'xl/richData/_rels/richValueRel.xml.rels',
    xml(
      `<Relationships xmlns="${packageRel}">${sequence((i) => `<Relationship Id="rId${i + 1}" Type="${office}/image" Target="../media/teaching${i + 1}.${images[i].extension}"/>`)}</Relationships>`,
    ),
  );
  const contentNs = types.documentElement.namespaceURI;
  for (const [index, image] of images.entries()) {
    const extension = image.extension;
    if (!['png', 'jpg', 'gif', 'webp'].includes(extension))
      throw new Error('Unsupported workbook image');
    zip.file(`xl/media/teaching${index + 1}.${extension}`, image.bytes, {
      compression: 'STORE',
    });
    if (
      elements(types.documentElement, 'Default').some(
        (entry) => entry.getAttribute('Extension') === extension,
      )
    )
      continue;
    const type = types.createElementNS(contentNs, 'Default');
    type.setAttribute('Extension', extension);
    type.setAttribute(
      'ContentType',
      'image/' + (extension === 'jpg' ? 'jpeg' : extension),
    );
    types.documentElement.appendChild(type);
  }
  for (const [index, [part, relation, contentType]] of parts.entries()) {
    registerPart(
      types.documentElement,
      bookRels.documentElement,
      'xl/workbook.xml',
      index === 0 ? metadataPart.slice(3) : part,
      relation,
      contentType,
      'rIdTeachingImage' + (index + 1),
    );
  }
  writeXml(zip, path, doc.documentElement);
  writeXml(zip, '[Content_Types].xml', types.documentElement);
  writeXml(zip, 'xl/_rels/workbook.xml.rels', bookRels.documentElement);
}
