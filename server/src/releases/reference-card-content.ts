import type { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import {
  bookReferenceLabel,
  readLectureReferences,
} from '../ks/contract/teaching-references';

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function hasReferenceContent(value: unknown) {
  const card = record(value);
  const payload = record(card.approvedPayload);
  return (
    card.type === 'ref_obj' &&
    ['code', 'name', 'explanation', 'kind', 'value'].every((key) =>
      Object.hasOwn(payload, key),
    )
  );
}

export function referenceWordMath(value: unknown) {
  const card = record(value);
  const payload = record(card.approvedPayload);
  const native = record(card.referenceWordMath);
  if (
    card.type === 'ref_obj' &&
    payload.kind === 'latex' &&
    native.value === payload.value &&
    typeof native.value === 'string' &&
    typeof native.xml === 'string'
  )
    return { value: native.value, xml: native.xml };
}

/** Project workspace content onto the existing editor and reviewed-package contract. */
export function expandReferenceCard<T>(value: T, id: string): T {
  if (!hasReferenceContent(value)) return value;
  const card = record(value);
  const {
    code,
    name,
    explanation,
    kind,
    value: asset,
    aliases,
    author,
    sourceUrl,
  } = record(card.approvedPayload);
  const wordMath = referenceWordMath(value);
  return {
    type: 'ref_obj',
    topic: '*',
    conceptId: id,
    canonicalPoint: explanation,
    bilingual: {
      conceptLabel: { en: name, zh: '' },
      summary: { en: explanation, zh: '' },
      triggers: { en: [], zh: [] },
    },
    approvedPayload: {
      code,
      displayName: '',
      aliases: card.referenceAliases ?? aliases ?? [],
      refObjects: [
        {
          id,
          code,
          kind,
          value: asset,
          label:
            kind === 'book' && typeof name === 'string'
              ? bookReferenceLabel(name, String(code))
              : [code, name].join(' · '),
          requires: [],
          ...(kind === 'book' && {
            title: name,
            author,
            ...(sourceUrl !== undefined && { sourceUrl }),
          }),
        },
      ],
    },
    evidence: [],
    useWhen: ['*'],
    priority: 10,
    links: [],
    doNotUseWhen: [],
    ...(wordMath && {
      wordMathFingerprint: createHash('sha256')
        .update(wordMath.xml)
        .digest('hex'),
    }),
  } as T;
}

export function storeReferenceContent(
  card: Prisma.InputJsonObject,
  wordMath?: string,
): Prisma.InputJsonObject {
  const payload = card.approvedPayload as Prisma.InputJsonObject;
  const bilingual = card.bilingual as Prisma.InputJsonObject;
  const name = (bilingual.conceptLabel as Prisma.InputJsonObject).en;
  const explanation = (bilingual.summary as Prisma.InputJsonObject).en;
  const [ref] = payload.refObjects as Prisma.InputJsonObject[];
  const aliases = payload.aliases as string[];
  return {
    type: 'ref_obj',
    approvedPayload: {
      code: payload.code,
      name,
      explanation,
      kind: ref.kind,
      value: ref.value,
      ...(ref.kind === 'book' && {
        author: ref.author,
        ...(ref.sourceUrl && { sourceUrl: ref.sourceUrl }),
      }),
    },
    ...(aliases.length && { referenceAliases: aliases }),
    ...(wordMath &&
      ref.kind === 'latex' && {
        referenceWordMath: { value: ref.value, xml: wordMath },
      }),
  };
}

export function migrateReferenceContent(card: unknown, id: string) {
  const original = record(card);
  if (original.type !== 'ref_obj' || hasReferenceContent(card))
    return undefined;
  const payload = record(original.approvedPayload);
  const bilingual = record(original.bilingual);
  const primary = (pair: unknown) => {
    const { en, zh } = record(pair);
    return (
      (typeof en === 'string' && en.trim()) ||
      (typeof zh === 'string' && zh.trim()) ||
      ''
    );
  };
  const name = primary(bilingual.conceptLabel);
  const explanation = primary(bilingual.summary);
  const refs = readLectureReferences(payload);
  const { code } = payload;
  const aliases = payload.aliases ?? [];
  if (
    refs.length !== 1 ||
    refs[0].id !== id ||
    refs[0].requires.length ||
    typeof code !== 'string' ||
    !code.trim() ||
    code.length > 80 ||
    /[\r\n]/.test(code) ||
    !name ||
    name.length > 100 ||
    !explanation ||
    explanation.length > 2000 ||
    !Array.isArray(aliases) ||
    !aliases.every((code: unknown) => typeof code === 'string')
  ) {
    throw new Error('Invalid legacy reference content');
  }
  const compact: Prisma.InputJsonObject = {
    type: 'ref_obj',
    approvedPayload: {
      code,
      name,
      explanation,
      kind: refs[0].kind,
      value: refs[0].value,
      ...(refs[0].kind === 'book' && {
        author: refs[0].author,
        ...(refs[0].sourceUrl && { sourceUrl: refs[0].sourceUrl }),
      }),
    },
    ...(aliases.length && { referenceAliases: aliases }),
  };
  readLectureReferences(
    record(record(expandReferenceCard(compact, id)).approvedPayload),
  );
  return compact;
}
