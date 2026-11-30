import { DOMParser, XMLSerializer, type Element } from '@xmldom/xmldom';
import type JSZip from 'jszip';
import { posix } from 'node:path';

export const office =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
export const packageRel =
  'http://schemas.openxmlformats.org/package/2006/relationships';
export const spreadsheet =
  'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const namespaceDeclaration = 'http://www.w3.org/2000/xmlns/';

export const xml = (value: string) =>
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + value;
export const elements = (root: Element | null | undefined, name: string) =>
  Array.from(root?.children ?? []).filter(
    (element) => element.localName === name,
  );
export const child = (root: Element | null | undefined, name: string) =>
  elements(root, name)[0];
export const indexOf = (value: string | null | undefined) =>
  /^(0|[1-9]\d{0,7})$/.test(value ?? '') ? Number(value) : -1;

export async function readXml(zip: JSZip, path: string | undefined) {
  const source = path
    ? await (zip.file(path) ?? zip.file('/' + path))?.async('string')
    : undefined;
  if (source === undefined) return;
  const document = new DOMParser().parseFromString(source, 'application/xml');
  if (!document.doctype) return document;
}

export const relationshipPart = (part: string) =>
  posix.join(posix.dirname(part), '_rels', posix.basename(part) + '.rels');

export function emptyRelationships() {
  return new DOMParser().parseFromString(
    `<Relationships xmlns="${packageRel}"/>`,
    'application/xml',
  );
}

export function writeXml(zip: JSZip, path: string, node: Element) {
  zip.file(path, xml(new XMLSerializer().serializeToString(node)));
}

export function declareNamespace(root: Element, prefix: string, uri: string) {
  root.setAttributeNS(namespaceDeclaration, 'xmlns:' + prefix, uri);
}

function resolveTarget(part: string, target: string) {
  return target.startsWith('/')
    ? posix.normalize(target.slice(1))
    : posix.normalize(posix.join(posix.dirname(part), target));
}

export async function relationships(zip: JSZip, part: string) {
  const doc = await readXml(zip, relationshipPart(part));
  return elements(doc?.documentElement, 'Relationship').flatMap((element) => {
    const id = element.getAttribute('Id');
    const type = element.getAttribute('Type');
    const target = element.getAttribute('Target');
    if (
      !id ||
      !type ||
      !target ||
      element.getAttribute('TargetMode') === 'External' ||
      /[\\:%?#]/.test(target)
    )
      return [];
    const path = resolveTarget(part, target);
    return path.startsWith('xl/') ? [{ id, type, path }] : [];
  });
}

export function registerPart(
  types: Element,
  relations: Element,
  owner: string,
  target: string,
  relation: string,
  contentType: string,
  proposedId: string,
) {
  const path = '/' + resolveTarget(owner, target);
  let type = elements(types, 'Override').find(
    (entry) => entry.getAttribute('PartName') === path,
  );
  if (!type) {
    type = types.ownerDocument!.createElementNS(types.namespaceURI, 'Override');
    types.appendChild(type);
  }
  type.setAttribute('PartName', path);
  type.setAttribute('ContentType', contentType);
  const links = elements(relations, 'Relationship');
  const existing = links.find(
    (link) =>
      link.getAttribute('Type') === relation &&
      link.getAttribute('TargetMode') !== 'External' &&
      '/' + resolveTarget(owner, link.getAttribute('Target') ?? '') === path,
  );
  if (existing?.getAttribute('Id')) return existing.getAttribute('Id')!;
  const ids = new Set(links.map((link) => link.getAttribute('Id')));
  let id = proposedId;
  for (let suffix = 2; ids.has(id); suffix++) id = proposedId + '_' + suffix;
  const link = relations.ownerDocument!.createElementNS(
    packageRel,
    'Relationship',
  );
  link.setAttribute('Id', id);
  link.setAttribute('Type', relation);
  link.setAttribute('Target', target);
  relations.appendChild(link);
  return id;
}

export async function sheetParts(zip: JSZip) {
  const [book, links] = await Promise.all([
    readXml(zip, 'xl/workbook.xml'),
    relationships(zip, 'xl/workbook.xml'),
  ]);
  const byId = new Map(
    links
      .filter((link) => link.type.endsWith('/worksheet'))
      .map((link) => [link.id, link.path]),
  );
  const sheets = new Map<string, string>();
  for (const item of elements(
    child(book?.documentElement, 'sheets'),
    'sheet',
  )) {
    const name = item.getAttribute('name');
    const path = byId.get(item.getAttributeNS(office, 'id') ?? '');
    if (name && path?.startsWith('xl/worksheets/')) sheets.set(name, path);
  }
  return { links, sheets };
}
