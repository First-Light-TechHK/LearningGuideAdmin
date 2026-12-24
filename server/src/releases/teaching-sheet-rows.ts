import type { Prisma } from '@prisma/client';
import {
  referenceContentIdentity,
  teachingReferenceCatalogue,
  wikiTeachingReferenceIds,
} from '../ks/contract/teaching-references';
import type { SheetKind } from './teaching-import-files';
import { createHash } from 'node:crypto';
import type { LectureReference } from '../ks/contract/teaching-references';

export type SheetRow = {
  row: number;
  values: string[];
  errors: number[];
  cells?: (string | null)[];
  similarQuestionsOmitted?: boolean;
  dependencies?: ReadonlyMap<string, string>;
  image?: {
    bytes?: Buffer;
    hash: string;
    extension: string;
    staged?: string;
    asset?: string;
  };
  reservedId?: string;
  origin?: string;
  socraticOnly?: boolean;
  purposeCell?: string;
  wordMath?: string;
  nativeSourceMatches?: true;
  issues?: { column: number; code: string; cell?: string; detail?: string }[];
};
export const cellKey = (value: string) =>
  value.trim().normalize('NFKC').replace(/\s+/g, ' ').toLowerCase();

function record(value: Prisma.JsonValue | undefined): Prisma.JsonObject {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value
    : {};
}
function text(value: Prisma.JsonValue | undefined) {
  return typeof value === 'string' ? value : '';
}

export function splitSimilarQuestions(value: string) {
  return value
    .split(/\r\n?|\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function teachingCells(kind: SheetKind, value: Prisma.JsonValue) {
  const card = record(value);
  if (card.type !== kind) return null;
  const payload = record(card.approvedPayload);
  const bilingual = record(card.bilingual);
  const labels = record(bilingual.conceptLabel);
  const summaries = record(bilingual.summary);
  const triggers = record(bilingual.triggers);
  if (kind === 'concept') {
    return [
      text(payload.definitionName) || text(labels.en) || text(labels.zh),
      '',
      text(payload.answerMd) ||
        text(card.canonicalPoint) ||
        text(summaries.en) ||
        text(summaries.zh),
    ];
  }
  return [
    text(payload.question) ||
      (Array.isArray(triggers.zh) && text(triggers.zh[0])) ||
      (Array.isArray(triggers.en) && text(triggers.en[0])) ||
      text(labels.en) ||
      text(labels.zh),
    Array.isArray(payload.similarQuestions)
      ? payload.similarQuestions.map(text).join('\n')
      : '',
    text(payload.answerMd),
  ];
}

export function sheetReferences(authored: Record<string, unknown> | undefined) {
  const ids = teachingReferenceCatalogue(authored);
  const codes = new Map<string, Set<string>>();
  function add(code: string, id: string) {
    const key = cellKey(code);
    const matches = codes.get(key) ?? new Set<string>();
    matches.add(id);
    codes.set(key, matches);
  }
  for (const ref of ids.values()) if (ref.code) add(ref.code, ref.id);
  for (const raw of Array.isArray(authored?.cards)
    ? (authored.cards as Prisma.JsonValue[])
    : []) {
    const card = record(raw);
    const aliases = record(card.approvedPayload).aliases;
    if (
      card.type !== 'ref_obj' ||
      typeof card.cardId !== 'string' ||
      !ids.has(card.cardId) ||
      !Array.isArray(aliases)
    )
      continue;
    for (const alias of aliases)
      if (typeof alias === 'string') add(alias, card.cardId);
  }
  return { ids, codes };
}

type References = ReturnType<typeof sheetReferences>;
export type RefFingerprints = ReadonlyMap<string, string>;
export const transferHash = (value: string | Buffer) =>
  createHash('sha256').update(value).digest('hex');
export async function fingerprintReference(
  ref: LectureReference,
  getImage: (name: string) => Promise<Buffer | undefined>,
) {
  const value =
    ref.kind === 'image'
      ? await getImage(ref.value)
      : referenceContentIdentity(ref);
  return value === undefined ? undefined : transferHash(value);
}

function inProse(value: string, replace: (line: string) => string) {
  let fence = '';
  return value
    .split('\n')
    .map((line) => {
      const marker = /^ {0,3}(`{3,}|~{3,})(.*)/.exec(line);
      if (fence) {
        if (
          marker &&
          marker[1][0] === fence[0] &&
          marker[1].length >= fence.length &&
          !marker[2].trim()
        )
          fence = '';
        return line;
      }
      if (marker) {
        fence = marker[1];
        return line;
      }
      if (/^(?: {4}|\t)/.test(line)) return line;
      return line
        .split(/(`+[^\x60]*`+)/)
        .map((part, i) => (i % 2 ? part : replace(part)))
        .join('');
    })
    .join('\n');
}
export function resolveSheetBody(
  body: string,
  row: SheetRow,
  refs: References,
  issues: NonNullable<SheetRow['issues']>,
  fingerprints?: RefFingerprints,
  definition = false,
) {
  const last = 2;
  const bindings = new Map<string, LectureReference>();
  const checkRef = (id: string | undefined, column: number, code: string) => {
    const ref = id ? refs.ids.get(id) : undefined;
    if (!ref) {
      issues.push({ column, code: 'missingReference', detail: code });
      return undefined;
    }
    const expected = row.dependencies?.get(cellKey(code));
    if (expected && fingerprints?.get(ref.id) !== expected)
      issues.push({ column, code: 'referenceChanged', detail: code });
    bindings.set(ref.id, ref);
    return ref;
  };
  const resolve = (value: string, column: number) =>
    inProse(value, (part) =>
      part.replace(
        /\[([^\]\n]+)\]\(refcode:([^\s)]+)\)|\{\{(?:ref|引用)\s*:\s*([^{}\r\n]+)\}\}/gi,
        (
          original: string,
          label: string | undefined,
          encoded: string | undefined,
          shorthand: string | undefined,
        ) => {
          let code: string;
          try {
            code = encoded ? decodeURIComponent(encoded) : (shorthand ?? '');
          } catch {
            issues.push({ column, code: 'missingReference', detail: encoded });
            return original;
          }
          const ids = refs.codes.get(cellKey(code));
          if (ids && ids.size > 1) {
            issues.push({ column, code: 'ambiguousReference', detail: code });
            return original;
          }
          const ref = checkRef(ids?.values().next().value, column, code);
          return ref
            ? '[' + (label ?? ref.label) + '](refobj:' + ref.id + ')'
            : original;
        },
      ),
    );
  const answerMd = resolve(body ?? '', last);
  for (const id of wikiTeachingReferenceIds(answerMd))
    if (!bindings.has(id)) checkRef(id, last, refs.ids.get(id)?.code ?? id);
  if (
    definition &&
    body &&
    !/\p{L}/u.test(
      answerMd.replace(
        /!?\[[^\]]*\]\([^)]*\)|\$\$[\s\S]*?\$\$|\$[^$\n]+\$/g,
        '',
      ),
    )
  )
    issues.push({ column: last, code: 'definitionProse' });
  if (!definition && /!\[[^\]]*\]\((?!refobj:)|<img\b/i.test(answerMd))
    issues.push({ column: last, code: 'useReference' });
  if (answerMd.length > 12000 && body && body.length <= 12000)
    issues.push({ column: last, code: 'length' });

  return {
    answerMd,
    references: [...bindings.values()],
    binding: transferHash(
      JSON.stringify([
        // Keep the position formerly occupied by the resolved Wiki page ID.
        null,
        ...[...bindings.values()].map((ref) => [
          ref.id,
          ref.value,
          fingerprints?.get(ref.id),
        ]),
      ]),
    ),
  };
}

export function prepareSheetRow(
  kind: SheetKind,
  row: SheetRow,
  refs: References,
  previous?: Prisma.JsonValue,
  fingerprints?: RefFingerprints,
) {
  const definition = kind === 'concept';
  const omittedQuestions =
    !definition && (row.similarQuestionsOmitted || row.values.length === 2);
  const values =
    row.values.length === 2 && omittedQuestions
      ? [row.values[0], '', row.values[1]]
      : row.values;
  const [name, middle, body] = values.map((value) => value.trim());
  const limits = definition ? [100, undefined, 12000] : [400, 32767, 12000];
  const issues: { column: number; code: string; detail?: string }[] =
    row.errors.map((column) => ({ column, code: 'textOnly' }));
  for (const [column, limit] of limits.entries()) {
    if (limit === undefined) continue;
    if (issues.some((issue) => issue.column === column)) continue;
    const value = values[column]?.trim();
    if (column === 1 && !value) continue;
    if (!value) issues.push({ column, code: 'required' });
    else if (value.length > limit || value.includes('\0'))
      issues.push({ column, code: 'length' });
  }
  const { answerMd, references, binding } = resolveSheetBody(
    body,
    row,
    refs,
    issues,
    fingerprints,
    definition,
  );
  const prior = record(previous);
  const priorPayload = record(prior.approvedPayload);
  const similarQuestions = omittedQuestions
    ? Array.isArray(priorPayload.similarQuestions)
      ? priorPayload.similarQuestions.map(text)
      : []
    : splitSimilarQuestions(middle ?? '');
  const draft = {
    ...prior,
    type: kind,
    ...(definition && {
      evidence: Array.isArray(prior.evidence) ? prior.evidence : [],
    }),
    approvedPayload: {
      ...priorPayload,
      ...(definition
        ? { definitionName: name }
        : { question: name, ...(!omittedQuestions && { similarQuestions }) }),
      answerMd,
    },
  };
  return {
    draft,
    issues,
    cells: [name, definition ? '' : similarQuestions.join('\n'), answerMd],
    references,
    binding,
  };
}

export function portableTeachingCells(
  kind: SheetKind,
  draft: Prisma.JsonValue,
  refs: References,
  referenced?: Set<string>,
) {
  const row = teachingCells(kind, draft);
  if (!row) return null;
  const last = row.length - 1;
  row[last] = portableSheetBody(row[last], refs, referenced);
  return row;
}
export function portableSheetBody(
  value: string,
  refs: References,
  referenced?: Set<string>,
) {
  return inProse(value, (part) =>
    part.replace(
      /\[([^\]\n]+)\]\(refobj:([a-z0-9-]+)\)/g,
      (original: string, label: string, id: string) => {
        const ref = refs.ids.get(id);
        if (!ref?.code || refs.codes.get(cellKey(ref.code))?.size !== 1)
          return original;
        referenced?.add(ref.id);
        if (ref.label === label && !/[{}\r\n]/.test(ref.code))
          return '{{ref:' + ref.code + '}}';
        return (
          '[' +
          label +
          '](refcode:' +
          encodeURIComponent(ref.code).replace(/[()]/g, (char) =>
            char === '(' ? '%28' : '%29',
          ) +
          ')'
        );
      },
    ),
  );
}
