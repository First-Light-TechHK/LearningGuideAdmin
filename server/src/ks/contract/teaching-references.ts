import { readTable } from './reference-table';

export interface LectureReference {
  id: string;
  code?: string;
  label: string;
  requires: string[];
  kind: 'image' | 'latex' | 'book' | 'table';
  value: string;
  title?: string;
  author?: string;
  sourceUrl?: string;
}

export function isBookSource(value: unknown): boolean {
  if (
    typeof value !== 'string' ||
    !/^https?:\/\//i.test(value) ||
    value.length > 2048 ||
    /[\s<>]/u.test(value)
  )
    return false;
  try {
    const url = new URL(value);
    return !!url.hostname && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function bookReferenceLabel(title: string, code: string): string {
  return title.replace(/[[\]\\]/g, ' ').trim() || code;
}

export function referenceContentIdentity(ref: LectureReference) {
  return ref.kind === 'book'
    ? JSON.stringify([ref.title, ref.author, ref.value, ref.sourceUrl ?? ''])
    : ref.value;
}

export function normalizeReferenceLatex(value: string) {
  // Older formula cards can have one trailing slash between simple population-vector rows.
  return value.replace(
    /\\begin\{([bp]?matrix)\}[\s\S]*?\\end\{\1\}/g,
    (matrix) =>
      matrix.replace(
        /(\b[A-Za-z]\(t\)[ \t]*)\\(?=[ \t]*\r?\n[ \t]*[A-Za-z]\(t\))/g,
        '$1\\\\',
      ),
  );
}

export function readLectureReferences(
  payload: Record<string, unknown>,
): LectureReference[] {
  if (payload.refObjects === undefined) return [];
  if (!Array.isArray(payload.refObjects) || payload.refObjects.length > 12)
    throw new Error('invalid refObjects');
  const ids = new Set<string>();
  return (payload.refObjects as unknown[]).map((raw) => {
    const object = raw as Partial<LectureReference> | null;
    if (
      !object ||
      typeof object.id !== 'string' ||
      !/^[a-z0-9][a-z0-9-]{0,79}$/.test(object.id) ||
      ids.has(object.id) ||
      typeof object.label !== 'string' ||
      !object.label.trim() ||
      /[[\]\r\n\\]/.test(object.label) ||
      !Array.isArray(object.requires) ||
      object.requires.some(
        (value) => typeof value !== 'string' || !value.trim(),
      ) ||
      typeof object.value !== 'string' ||
      !object.value.trim() ||
      (object.kind !== 'image' &&
        object.kind !== 'latex' &&
        object.kind !== 'table' &&
        object.kind !== 'book') ||
      (object.kind === 'book' &&
        (typeof object.title !== 'string' ||
          !object.title.trim() ||
          object.title.length > 100 ||
          /[\r\n]/.test(object.title) ||
          typeof object.author !== 'string' ||
          !object.author.trim() ||
          object.author.length > 200 ||
          /[\r\n]/.test(object.author) ||
          object.value.length > 2000 ||
          (object.sourceUrl !== undefined &&
            !isBookSource(object.sourceUrl)))) ||
      (object.kind === 'image' &&
        !/^[a-f0-9-]{36}\.(png|jpg|gif|webp)$/i.test(object.value)) ||
      (object.kind === 'latex' &&
        (object.value.length > 2000 || /[$<>]/.test(object.value)))
    )
      throw new Error('invalid lecture reference');
    ids.add(object.id);
    if (object.kind === 'table')
      return {
        ...object,
        value: JSON.stringify(readTable(object.value)),
      } as LectureReference;
    if (object.kind === 'latex') {
      return {
        ...object,
        value: normalizeReferenceLatex(object.value),
      } as LectureReference;
    }
    return object as LectureReference;
  });
}

export function teachingReferenceCatalogue(authored?: Record<string, unknown>) {
  const objects = new Map<string, LectureReference>();
  for (const value of Array.isArray(authored?.cards)
    ? (authored.cards as unknown[])
    : []) {
    if (!value || typeof value !== 'object') continue;
    const payload = (value as { approvedPayload?: unknown }).approvedPayload;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload))
      continue;
    for (const object of readLectureReferences(
      payload as Record<string, unknown>,
    )) {
      const existing = objects.get(object.id);
      if (
        existing &&
        (existing.kind !== object.kind ||
          referenceContentIdentity(existing) !==
            referenceContentIdentity(object) ||
          existing.label !== object.label ||
          JSON.stringify(existing.requires) !== JSON.stringify(object.requires))
      )
        throw new Error(`conflicting reference: ${object.id}`);
      objects.set(object.id, object);
    }
  }
  return objects;
}

export function wikiTeachingReferenceIds(markdown: string): string[] {
  const ids = new Set<string>();
  mapTeachingReferenceLinks(markdown, (link, id) => {
    ids.add(id);
    return link;
  });
  return [...ids];
}

export function mapTeachingReferenceLinks(
  markdown: string,
  replace: (link: string, id: string) => string,
): string {
  let fence: string | undefined;
  return markdown
    .split(/(\r?\n)/)
    .map((line) => {
      const mark = /^ {0,3}(`{3,}|~{3,})(.*)/.exec(line);
      if (fence) {
        if (
          mark &&
          mark[1][0] === fence[0] &&
          mark[1].length >= fence.length &&
          !mark[2].trim()
        )
          fence = undefined;
        return line;
      }
      if (mark) {
        fence = mark[1];
        return line;
      }
      if (/^(?: {4}|\t)/.test(line)) return line;
      return line.replace(
        /(`+)[^`]*\1|(?<![\\!])!?\[[^\]\n]*\]\(refobj:([^\s)]+)\)/g,
        (link, _code: string | undefined, id: string | undefined) =>
          id ? replace(link, id) : link,
      );
    })
    .join('');
}
