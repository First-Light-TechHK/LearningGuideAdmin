import { BadRequestException, ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import {
  readLectureReferences,
  wikiTeachingReferenceIds,
  type LectureReference,
} from '../ks/contract/teaching-references';
import {
  isReferenceSheet,
  workbookKinds,
  workbookRowLimit,
  TEACHING_WORKBOOK_ROW_LIMIT,
  type WorkbookKind,
  type WorkbookSheet,
} from './teaching-import-files';
import { TeachingImportError } from './teaching-import-issues';
import {
  cellKey,
  prepareSheetRow,
  resolveSheetBody,
  splitSimilarQuestions,
  teachingCells,
  transferHash,
  type SheetRow,
  type sheetReferences,
} from './teaching-sheet-rows';

const depths = ['low', 'medium', 'high'];
type Entry = { id: string; revision: number; draft: Prisma.JsonValue };
type Links = {
  definitionIds?: string[];
  followUps?: { cardId: string; depth: string }[];
  parentId?: string;
};
type Payload = Links & {
  answerMd: string;
  misunderstandingName?: string;
  misunderstandingDescription?: string;
  socraticOnly?: boolean;
  applicationLinks?: unknown[];
};
type TextKind = 'concept' | 'professor_qa' | 'misunderstanding';
type Origin = {
  course: string;
  id: string;
  version: number;
  name: string;
  links?: [string, string][][];
  dedicated?: boolean;
  hadAssessment?: boolean;
};
type RefContext = ReturnType<typeof sheetReferences>;
const card = (entry: Entry) =>
  entry.draft as unknown as { type: string; approvedPayload: Payload };
function title(entry: Entry) {
  const { type, approvedPayload: p } = card(entry);
  return type === 'misunderstanding'
    ? (p.misunderstandingName ?? '')
    : type === 'concept' || type === 'professor_qa'
      ? (teachingCells(type, entry.draft)?.[0] ?? '')
      : '';
}
function linkIds(p: Links) {
  return [
    p.definitionIds ?? [],
    ...depths.map((depth) =>
      (p.followUps ?? []).filter((q) => q.depth === depth).map((q) => q.cardId),
    ),
    p.parentId ? [p.parentId] : [],
  ];
}
function linkedValues(p: Links, byId: Map<string, Entry>) {
  return linkIds(p).map((ids) =>
    ids.map((id): [string, string] => {
      const entry = byId.get(id);
      const name = entry && title(entry);
      if (!name) throw new BadRequestException('TEACHING_TRANSFER_UNPORTABLE');
      return [id, name.replace(/[\r\n]+/g, ' ')];
    }),
  );
}
export function misunderstandingValues(entry: Entry, byId: Map<string, Entry>) {
  const p = card(entry).approvedPayload;
  return [
    title(entry),
    p.misunderstandingDescription ?? '',
    p.answerMd,
    ...linkedValues(p, byId).map((group) =>
      group.map(([, name]) => name).join('\n'),
    ),
  ];
}
function entryOrigin(course: string, entry: Entry) {
  const { type, approvedPayload } = card(entry);
  return {
    course,
    id: entry.id,
    version: entry.revision,
    name: title(entry),
    ...(type === 'professor_qa' && {
      dedicated: !!approvedPayload.socraticOnly,
    }),
  };
}
export function questionMetadata(course: string, entries: Entry[]) {
  return {
    purposes: entries.map((e) =>
      card(e).approvedPayload.socraticOnly ? 'Yes' : 'No',
    ),
    origins: entries.map((entry) => JSON.stringify(entryOrigin(course, entry))),
  };
}
export function exportSelection(
  course: string,
  entries: Entry[],
  selected: Map<WorkbookKind, Set<string>>,
  includeRelated: boolean,
) {
  const byId = new Map(entries.map((e) => [e.id, e]));
  const visited = new Set<string>();
  const ancestors = new Set<string>();
  const manual = new Map([...selected].map(([kind, set]) => [kind, set.size]));
  function visit(id: string, expected?: WorkbookKind) {
    const entry = byId.get(id);
    if (!entry) throw new BadRequestException('TEACHING_TRANSFER_UNPORTABLE');
    const { type, approvedPayload: p } = card(entry);
    const kind = (
      type === 'ref_obj' ? readLectureReferences(p)[0]?.kind : type
    ) as WorkbookKind;
    if (!workbookKinds.includes(kind) || (expected && kind !== expected))
      throw new BadRequestException('TEACHING_TRANSFER_SELECTION');
    if (ancestors.has(id))
      throw new BadRequestException('MISUNDERSTANDING_LINK_INVALID');
    if (visited.has(id)) return;
    visited.add(id);
    if (!selected.has(kind)) selected.set(kind, new Set());
    const ids = selected.get(kind)!;
    ids.add(id);
    if (ids.size > workbookRowLimit(kind))
      throw new TeachingImportError([
        { code: 'sheetRowLimit', sheet: kind, limit: workbookRowLimit(kind) },
      ]);
    if (!includeRelated || isReferenceSheet(kind)) return;
    if (kind === 'misunderstanding') {
      ancestors.add(id);
      if (p.parentId) visit(p.parentId, kind);
      ancestors.delete(id);
      for (const key of p.definitionIds ?? []) visit(key, 'concept');
      for (const q of p.followUps ?? []) visit(q.cardId, 'professor_qa');
    }
    for (const key of wikiTeachingReferenceIds(p.answerMd ?? '')) visit(key);
  }
  for (const [kind, ids] of [...selected])
    for (const id of ids) visit(id, kind);
  if (visited.size > TEACHING_WORKBOOK_ROW_LIMIT)
    throw new TeachingImportError([
      { code: 'workbookRowLimit', limit: TEACHING_WORKBOOK_ROW_LIMIT },
    ]);
  const groups = workbookKinds
    .filter((k) => selected.has(k))
    .map((kind) => {
      const ids = selected.get(kind)!;
      return { kind, manual: manual.get(kind) ?? 0, count: ids.size };
    });
  const digest = transferHash(
    JSON.stringify([
      course,
      groups,
      [...visited].sort().map((id) => [id, byId.get(id)!.revision]),
    ]),
  );
  function origin(entry: Entry) {
    const { type, approvedPayload: p } = card(entry);
    return JSON.stringify({
      ...entryOrigin(course, entry),
      ...(type === 'misunderstanding' && {
        hadAssessment: !!p.applicationLinks?.length,
        links: linkedValues(p, byId).map((group) =>
          group.map(([id, name]) => [id, transferHash(cellKey(name))]),
        ),
      }),
    });
  }
  return { byId, origin, groups, digest };
}

function parseOrigin(value: string | undefined): Origin | undefined {
  if (!value) return;
  try {
    const data = JSON.parse(value) as Origin;
    if (
      typeof data?.course === 'string' &&
      typeof data.id === 'string' &&
      Number.isSafeInteger(data.version) &&
      typeof data.name === 'string' &&
      (data.dedicated === undefined || typeof data.dedicated === 'boolean') &&
      (data.hadAssessment === undefined ||
        typeof data.hadAssessment === 'boolean') &&
      (data.links === undefined ||
        (Array.isArray(data.links) &&
          data.links.length === 5 &&
          data.links.every(
            (group) =>
              Array.isArray(group) &&
              group.every(
                (pair) =>
                  Array.isArray(pair) &&
                  pair.length === 2 &&
                  pair.every((val) => typeof val === 'string'),
              ),
          )))
    )
      return data;
  } catch {
    return;
  }
}
// The sheets endpoint reads the workbook again on apply. Only transfer sessions
// retain the reserved row IDs used in the full dependency binding.
export function sheetBinding(
  binding: string,
  row: Pick<SheetRow, 'origin' | 'socraticOnly' | 'values'>,
) {
  return row.origin || row.socraticOnly !== undefined
    ? transferHash(
        JSON.stringify([binding, row.origin, row.socraticOnly, row.values]),
      )
    : binding;
}

function purposeConflict(
  purpose: boolean | undefined,
  origin?: Origin,
  previous?: Payload,
) {
  return (
    (origin?.dedicated !== undefined && origin.dedicated !== purpose) ||
    (purpose !== undefined && previous && !!previous.socraticOnly !== purpose)
  );
}

export function sheetQuestionPurpose(
  course: string,
  row: Pick<SheetRow, 'origin' | 'socraticOnly'>,
  target?: Entry,
) {
  const origin = parseOrigin(row.origin);
  const purpose = row.socraticOnly ?? origin?.dedicated;
  if (
    (row.origin && !origin) ||
    (origin?.course === course &&
      (!target ||
        target.id !== origin.id ||
        target.revision !== origin.version ||
        title(target) !== origin.name)) ||
    purposeConflict(purpose, origin, target && card(target).approvedPayload)
  )
    throw new ConflictException('TEACHING_SHEET_CHANGED');
  return purpose;
}

type Issue = NonNullable<SheetRow['issues']>[number];
type Choice = {
  key: string;
  label: string;
  options: { id: string; title: string }[];
  selected?: string;
};
type Candidate = {
  kind: TextKind;
  row: SheetRow;
  key: string;
  id: string;
  name: string;
  target?: Entry;
  origin?: Origin;
  status:
    'new' | 'update' | 'same' | 'choose' | 'invalid' | 'rename' | 'duplicate';
  issues: Issue[];
  requires: { key: string; code: string }[];
  choices: Choice[];
  references: LectureReference[];
  binding: string;
  sheetBinding?: string;
  values: string[];
  draft?: unknown;
  links?: Links;
  warning?: boolean;
  dedicated?: boolean;
  choosePurpose?: boolean;
  removed?: number;
};
export type Overrides = Record<string, string>;
export function linkedWorkbook(sheets: readonly WorkbookSheet[]) {
  return sheets.some(
    (s) =>
      s.kind === 'misunderstanding' ||
      s.kind === 'professor_qa' ||
      s.rows.some((row) => row.origin || row.socraticOnly !== undefined),
  );
}
function issue(c: Candidate, column: number, code: string, detail?: string) {
  c.issues.push({
    column,
    code,
    detail,
    cell:
      code === 'purposeConflict'
        ? c.row.purposeCell
        : (c.row.cells?.[column] ?? undefined),
  });
  c.status = 'invalid';
}
function requires(c: Candidate, key: string, code: string) {
  if (!c.requires.some((r) => r.key === key)) c.requires.push({ key, code });
}
function summary(e: Entry) {
  return (
    title(e) +
    ' · v' +
    e.revision +
    ' · ' +
    (card(e).approvedPayload.answerMd ?? '').slice(0, 90) +
    ' · ' +
    e.id.slice(0, 8)
  );
}
export function planLinkedRows(
  course: string,
  entries: Entry[],
  sheets: readonly WorkbookSheet[],
  refs: RefContext,
  hashes: Map<string, string>,
  refRows: Map<string, { key: string; code: string }>,
  overrides: Overrides,
) {
  const byId = new Map(entries.map((e) => [e.id, e]));
  const candidates: Candidate[] = [];
  const targetIndex = new Map<string, Candidate>();
  const originIndex = new Map<string, Candidate>();
  const names = new Map<string, Candidate>();
  const ambiguous = new Set<string>();
  const indexKey = (kind: string, name: string) => kind + ':' + cellKey(name);
  const lookup = new Map<string, Entry[]>();
  for (const e of entries) {
    const k = indexKey(card(e).type, title(e));
    if (!lookup.has(k)) lookup.set(k, []);
    lookup.get(k)!.push(e);
  }
  for (const sheet of sheets) {
    const { kind } = sheet;
    if (sheet.invalid || isReferenceSheet(kind)) continue;
    for (const row of sheet.rows) {
      const name: string = row.values[0].trim();
      const key: string = kind + ':' + row.row;
      const origin: Origin | undefined = parseOrigin(row.origin);
      const local: Origin | undefined =
        origin?.course === course ? origin : undefined;
      const matched: Entry[] = lookup.get(indexKey(kind, name)) ?? [];
      const choice: string | undefined = overrides[key];
      const target: Entry | undefined = local
        ? byId.get(local.id)
        : choice
          ? byId.get(choice)
          : matched.length === 1
            ? matched[0]
            : undefined;
      row.reservedId ??= randomUUID();
      const c: Candidate = {
        row,
        key,
        kind,
        name,
        origin,
        target,
        id: target?.id ?? row.reservedId,
        values: row.values.slice(),
        issues: [],
        requires: [],
        references: [],
        choices: [],
        binding: '',
        status: target ? 'update' : matched.length ? 'choose' : 'new',
      };
      candidates.push(c);
      if (
        (row.origin && !origin) ||
        (local &&
          (!target ||
            target.revision !== local.version ||
            title(target) !== local.name)) ||
        (target && card(target).type !== kind) ||
        (choice && target?.id !== choice) ||
        (target && matched.length && !matched.some((m) => m.id === target.id))
      )
        issue(c, 0, 'staleEntry');
      const originKey = origin
        ? JSON.stringify([origin.course, origin.id])
        : '';
      const nameKey = indexKey(kind, name);
      const named = names.get(nameKey);
      if (named) ambiguous.add(nameKey);
      // Two existing entries with the same label can still round-trip by ID.
      const distinct =
        local && named?.origin?.course === course && named.id !== c.id;
      const dup =
        targetIndex.get(c.id) ||
        (distinct ? undefined : named) ||
        (originKey ? originIndex.get(originKey) : undefined);
      if (dup) {
        dup.status = c.status = 'duplicate';
      }
      targetIndex.set(c.id, c);
      names.set(indexKey(kind, name), c);
      if (originKey) originIndex.set(originKey, c);
    }
  }
  // Excel can reorder just the visible columns and leave purpose metadata behind.
  for (const c of candidates) {
    if (
      c.kind !== 'professor_qa' ||
      !c.origin ||
      c.origin.course === course ||
      cellKey(c.origin.name) === cellKey(c.name)
    )
      continue;
    const moved = names.get(indexKey(c.kind, c.origin.name));
    if (moved && moved !== c && moved.origin?.course === c.origin.course) {
      issue(c, 0, 'staleEntry');
      if (moved.status !== 'invalid') issue(moved, 0, 'staleEntry');
    }
  }
  function resolve(
    c: Candidate,
    column: number,
    name: string,
    i: number,
    kind: TextKind,
  ) {
    const key = c.key + ':' + column + ':' + i;
    const original = c.origin?.links?.[column - 3]?.[i];
    const unchanged = original && transferHash(cellKey(name)) === original[1];
    const batch = unchanged
      ? originIndex.get(JSON.stringify([c.origin!.course, original[0]]))
      : undefined;
    const local =
      unchanged && c.origin?.course === course
        ? byId.get(original[0])
        : undefined;
    const named = ambiguous.has(indexKey(kind, name))
      ? undefined
      : names.get(indexKey(kind, name));
    const stored = lookup.get(indexKey(kind, name)) ?? [];
    const associated = batch ?? (local ? targetIndex.get(local.id) : named);
    if (
      unchanged &&
      c.origin?.course === course &&
      (!local ||
        card(local).type !== kind ||
        (transferHash(cellKey(title(local))) !== original[1] && !batch))
    ) {
      issue(c, column, 'staleEntry', name);
      return '';
    }
    if (associated) {
      if (
        associated.kind !== kind ||
        associated.status === 'choose' ||
        associated.status === 'duplicate' ||
        associated.status === 'invalid'
      ) {
        issue(c, column, 'missingEntry', name);
        return '';
      }
      return associated.id;
    }
    if (
      local &&
      card(local).type === kind &&
      cellKey(title(local)) === cellKey(name)
    )
      return local.id;
    if (stored.length === 1) return stored[0].id;
    if (stored.length > 1) {
      const selected = stored.find((e) => e.id === overrides[key]);
      c.choices.push({
        key,
        label: name,
        selected: selected?.id,
        options: stored.map((e) => ({ id: e.id, title: summary(e) })),
      });
      if (selected) return selected.id;
      issue(c, column, 'ambiguousEntry', name);
    } else issue(c, column, 'missingEntry', name);
    return '';
  }
  for (const c of candidates) {
    const { row, kind, target, values } = c;
    if (
      c.status === 'duplicate' ||
      c.status === 'invalid' ||
      c.status === 'choose'
    )
      continue;
    const previous = target && card(target).approvedPayload;
    if (kind !== 'misunderstanding') {
      const prepared = prepareSheetRow(kind, row, refs, target?.draft, hashes);
      c.references = prepared.references;
      c.binding = prepared.binding;
      c.sheetBinding = sheetBinding(prepared.binding, row);
      c.issues = prepared.issues.map((e) => ({
        ...e,
        ...(kind === 'professor_qa' && e.column === 3
          ? { code: 'purposeConflict', cell: row.purposeCell }
          : { cell: row.cells?.[e.column] ?? undefined }),
      }));
      c.draft = prepared.draft;
      if (kind === 'professor_qa') {
        const purpose = row.socraticOnly ?? c.origin?.dedicated;
        c.choosePurpose = !previous && purpose === undefined;
        c.dedicated = previous
          ? !!previous.socraticOnly
          : (purpose ?? overrides['purpose:' + row.row] === 'dedicated');
        if (purposeConflict(purpose, c.origin, previous))
          issue(c, 3, 'purposeConflict');
        if (c.dedicated)
          Object.assign(prepared.draft.approvedPayload, { socraticOnly: true });
        if (row.similarQuestionsOmitted) values[1] = prepared.cells[1];
      }
      if (c.issues.length) c.status = 'invalid';
      else if (
        target &&
        teachingCells(kind, target.draft)?.every(
          (v, i) => v === prepared.cells[i],
        )
      )
        c.status = 'same';
      else if (
        !target &&
        entries.some(
          (e) => teachingCells(kind, e.draft)?.[2] === prepared.cells[2],
        )
      )
        c.status = 'rename';
    } else {
      const before = target ? misunderstandingValues(target, byId) : [];
      if (row.cells?.[1] === null) values[1] = before[1] ?? '';
      for (const col of row.errors) issue(c, col, 'textOnly');
      for (const [col, max] of [200, 4000, 12000].entries()) {
        const v = values[col].trim();
        if (!v && col !== 1) issue(c, col, 'required');
        if (v.length > max || v.includes('\0')) issue(c, col, 'length');
      }
      const body = resolveSheetBody(
        values[2].trim(),
        row,
        refs,
        c.issues,
        hashes,
      );
      c.references = body.references;
      c.binding = body.binding;
      for (const e of c.issues) e.cell = row.cells?.[e.column] ?? undefined;
      const prior = linkIds(previous ?? {});
      const groups = prior.map((old, index) => {
        const col = index + 3;
        if (row.cells?.[col] === null) {
          values[col] = before[col] ?? '';
          return old;
        }
        const lines = splitSimilarQuestions(values[col]);
        if (lines.length > (col === 7 ? 1 : 30)) {
          issue(c, col, 'linkLimit');
          return [];
        }
        const ids = lines.map((name, i) =>
          resolve(
            c,
            col,
            name,
            i,
            col === 3
              ? 'concept'
              : col === 7
                ? 'misunderstanding'
                : 'professor_qa',
          ),
        );
        if (ids.some((id, i) => id && ids.indexOf(id) !== i))
          issue(c, col, 'duplicateLink');
        return ids.filter(Boolean);
      });
      const ids = groups.flat();
      if (new Set(ids).size !== ids.length) issue(c, 4, 'duplicateLink');
      const questions = depths.flatMap((depth, i) =>
        groups[i + 1].map((cardId) => ({ depth, cardId })),
      );
      if (questions.length > 30) issue(c, 4, 'linkLimit');
      const sameLinks = JSON.stringify(groups) === JSON.stringify(prior);
      c.links = {
        definitionIds: groups[0],
        followUps: sameLinks ? (previous?.followUps ?? []) : questions,
        parentId: groups[4][0],
      };
      c.warning =
        groups[1].length < 2 || !groups[2].length || !groups[3].length;
      c.removed = prior.reduce(
        (n, list, i) => n + list.filter((id) => !groups[i].includes(id)).length,
        0,
      );
      c.draft = {
        ...(target?.draft as Prisma.JsonObject),
        type: kind,
        approvedPayload: {
          ...previous,
          misunderstandingName: c.name,
          misunderstandingDescription: values[1].trim(),
          answerMd: body.answerMd,
          ...c.links,
        },
      };
      if (c.issues.length) c.status = 'invalid';
      else if (
        target &&
        sameLinks &&
        before[0] === c.name &&
        before[1] === values[1].trim() &&
        before[2] === body.answerMd
      )
        c.status = 'same';
      else if (
        !target &&
        entries.some(
          (e) =>
            card(e).type === kind &&
            card(e).approvedPayload.answerMd === body.answerMd,
        )
      )
        c.status = 'rename';
    }
    for (const ref of c.references) {
      const dep = refRows.get(ref.id);
      if (dep) requires(c, dep.key, dep.code);
      else if (
        (c.kind === 'misunderstanding' ||
          c.dedicated ||
          previous?.socraticOnly) &&
        !byId.has(ref.id)
      )
        issue(c, 2, 'missingReference', ref.code);
    }
  }
  for (const c of candidates) {
    const ids = linkIds(c.links ?? {}).flat();
    const seen = new Set([c.id]);
    let parent = c.links?.parentId;
    while (parent) {
      const planned = targetIndex.get(parent);
      const existing = byId.get(parent);
      if (seen.has(parent)) {
        issue(c, 7, 'parentCycle');
        break;
      }
      seen.add(parent);
      parent = planned?.links
        ? planned.links.parentId
        : existing
          ? card(existing).approvedPayload.parentId
          : undefined;
    }
    for (const id of ids) {
      const dependency = targetIndex.get(id);
      if (dependency && dependency.status !== 'same')
        requires(c, dependency.key, dependency.name);
    }
    c.binding = transferHash(
      JSON.stringify([
        c.binding,
        c.id,
        c.target?.revision,
        c.links,
        c.dedicated,
        [...ids, ...seen, ...c.references.map((r) => r.id)].map((id) => [
          id,
          byId.get(id)?.revision,
        ]),
        c.requires,
      ]),
    );
  }
  function review(kind: TextKind, mode: 'transfer' | 'sheets' = 'transfer') {
    const targets = entries
      .filter((e) => card(e).type === kind)
      .map((e) => ({
        id: e.id,
        revision: e.revision,
        title: title(e),
        values:
          kind === 'misunderstanding'
            ? misunderstandingValues(e, byId)
            : teachingCells(kind, e.draft)!,
      }));
    const rows = candidates
      .filter((c) => c.kind === kind)
      .map((c) => ({
        row: c.row.row,
        values: c.values,
        status: c.status,
        targetId: c.target?.id ?? null,
        binding: mode === 'sheets' ? (c.sheetBinding ?? '') : c.binding,
        issues: c.issues,
        references: c.references,
        requires: c.requires,
        choices: c.choices,
        warning: c.warning,
        removed: c.removed,
        fixed: c.origin?.course === course,
        socraticOnly: c.dedicated,
        choosePurpose: c.choosePurpose,
        checkAssessment:
          c.kind === 'misunderstanding' &&
          c.origin?.course !== course &&
          c.origin?.hadAssessment !== false,
        suggestedIds:
          c.status === 'rename'
            ? targets
                .filter((t) => t.values[2] === c.values[2])
                .map((t) => t.id)
            : [],
      }));
    return { rows, targets };
  }
  return { review, candidates, byId };
}

// Recheck the selected subset: an omitted parent update can reintroduce a cycle.
export function selectedLinkedRows(
  plan: ReturnType<typeof planLinkedRows>,
  picks: Map<string, { id?: string; revision?: number; binding?: string }>,
) {
  const selected = new Map<string, Candidate>();
  for (const c of plan.candidates) {
    const pick = picks.get(c.key);
    if (!pick) continue;
    if (
      !['new', 'rename', 'update'].includes(c.status) ||
      c.target?.id !== pick.id ||
      c.target?.revision !== pick.revision ||
      c.binding !== pick.binding ||
      c.requires.some((r) => !picks.has(r.key))
    )
      throw new ConflictException('TEACHING_SHEET_CHANGED');
    selected.set(c.id, c);
  }
  const order: Candidate[] = [];
  const visited = new Set<string>();
  const active = new Set<string>();
  function append(c: Candidate) {
    if (visited.has(c.id)) return;
    if (active.has(c.id)) throw new ConflictException('TEACHING_SHEET_CHANGED');
    active.add(c.id);
    let parent = c.links?.parentId;
    const seen = new Set([c.id]);
    while (parent) {
      if (seen.has(parent))
        throw new ConflictException('TEACHING_SHEET_CHANGED');
      seen.add(parent);
      const next = selected.get(parent);
      if (next) {
        append(next);
        break;
      }
      const stored = plan.byId.get(parent);
      if (!stored || card(stored).type !== 'misunderstanding')
        throw new ConflictException('TEACHING_SHEET_CHANGED');
      parent = card(stored).approvedPayload.parentId;
    }
    active.delete(c.id);
    visited.add(c.id);
    order.push(c);
  }
  for (const c of selected.values())
    if (c.kind !== 'misunderstanding') append(c);
  for (const c of selected.values()) append(c);
  return order;
}
