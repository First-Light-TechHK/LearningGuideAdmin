import { compileSocraticPackage } from '../ks/contract/socratic-package';
import {
  exportSelection,
  planLinkedRows,
  selectedLinkedRows,
} from './teaching-misunderstandings';
import { sheetReferences, type SheetRow } from './teaching-sheet-rows';
import type { WorkbookSheet } from './teaching-import-files';

function term(id: string) {
  return {
    id,
    revision: 1,
    draft: {
      type: 'concept',
      approvedPayload: { definitionName: 'State', answerMd: id },
    },
  };
}

const question = {
  id: 'q',
  revision: 1,
  draft: {
    type: 'professor_qa',
    approvedPayload: {
      question: 'Which state?',
      answerMd: 'This one.',
      socraticOnly: true,
    },
  },
};
function saved(id: string, name: string, parentId = '') {
  return {
    id,
    revision: 3,
    draft: {
      type: 'misunderstanding',
      evidence: ['Old source'],
      approvedPayload: {
        misunderstandingName: name,
        misunderstandingDescription: 'Previous',
        answerMd: 'Correction',
        sourcePageId: 'page',
        definitionIds: ['d'],
        followUps: [{ cardId: 'q', depth: 'low' }],
        ...(parentId && { parentId }),
      },
    },
  };
}
const entries = [
  term('d'),
  question,
  saved('base', 'Basic'),
  saved('child', 'Advanced', 'base'),
];
function row(
  n: number,
  name: string,
  parent = '',
  definitions = '',
  low = '',
): SheetRow {
  return {
    row: n,
    values: [name, '', 'New correction', definitions, low, '', '', parent],
    errors: [],
  };
}
function prepare(
  rows: SheetRow[],
  existing = entries,
  targets: Record<string, string> = {},
  extra: WorkbookSheet[] = [],
) {
  return planLinkedRows(
    'c',
    existing,
    [{ kind: 'misunderstanding', name: 'Misunderstandings', rows }, ...extra],
    sheetReferences(undefined),
    new Map(),
    new Map(),
    targets,
  );
}
function picks(plan: ReturnType<typeof prepare>) {
  return new Map(
    plan.candidates.map((c) => [
      c.key,
      { id: c.target?.id, revision: c.target?.revision, binding: c.binding },
    ]),
  );
}

it('preserves omitted fields, clears only present empty cells and keeps historical sources', () => {
  const input = row(2, 'Advanced');
  input.cells = ['A2', null, 'B2', null, 'C2', null, null, null];
  const plan = prepare([input]);
  const [updated] = selectedLinkedRows(plan, picks(plan));
  expect(updated.draft).toMatchObject({
    evidence: ['Old source'],
    approvedPayload: {
      sourcePageId: 'page',
      misunderstandingDescription: 'Previous',
      answerMd: 'New correction',
      definitionIds: ['d'],
      parentId: 'base',
      followUps: [],
    },
  });
  expect(updated.removed).toBe(1);
  expect(updated.warning).toBe(true);
});

it('rejects cyclic exports and counts manually selected dependencies once', () => {
  expect(() =>
    exportSelection(
      'c',
      [...entries, saved('loop', 'Loop', 'loop')],
      new Map([['misunderstanding', new Set(['loop'])]]),
      true,
    ),
  ).toThrow('MISUNDERSTANDING_LINK_INVALID');
  const { groups } = exportSelection(
    'c',
    entries,
    new Map([
      ['misunderstanding', new Set(['base', 'child'])],
      ['concept', new Set(['d'])],
    ]),
    true,
  );
  expect(groups.find((group) => group.kind === 'concept')).toEqual({
    kind: 'concept',
    count: 1,
    manual: 1,
  });
});

it('binds stable IDs after a rename, rejects stale revisions and never imports foreign IDs', () => {
  const selection = exportSelection(
    'c',
    entries,
    new Map([['misunderstanding', new Set(['child'])]]),
    true,
  );
  expect(selection.groups).toEqual(
    expect.arrayContaining([
      { kind: 'misunderstanding', count: 2, manual: 1 },
      { kind: 'concept', count: 1, manual: 0 },
      { kind: 'professor_qa', count: 1, manual: 0 },
    ]),
  );
  const input = row(4, 'Renamed', 'Basic', 'State', 'Which state?');
  input.origin = selection.origin(entries[3]);
  const plan = prepare([input]);
  expect(plan.candidates[0]).toMatchObject({ status: 'update', id: 'child' });
  const stale = entries.map((e) =>
    e.id === 'child' ? { ...e, revision: 4 } : e,
  );
  expect(prepare([input], stale).candidates[0].status).toBe('invalid');
  input.origin = exportSelection(
    'other',
    entries,
    new Map([['misunderstanding', new Set(['child'])]]),
    false,
  ).origin(entries[3]);
  const other = prepare(
    [input],
    [term('dst'), { ...question, id: 'dst-q' }, saved('dst-base', 'Basic')],
  );
  expect(other.candidates[0]).toMatchObject({
    status: 'new',
    links: {
      definitionIds: ['dst'],
      followUps: [{ cardId: 'dst-q', depth: 'low' }],
      parentId: 'dst-base',
    },
  });
  expect(other.candidates[0].id).not.toBe('child');
});

it('orders forward references, checks the selected graph and compiles a Socratic package', () => {
  const plan = prepare([row(2, 'Later', 'Earlier'), row(3, 'Earlier')], []);
  const selected = picks(plan);
  const ordered = selectedLinkedRows(plan, selected);
  expect(ordered.map((c) => c.name)).toEqual(['Earlier', 'Later']);
  const pack = compileSocraticPackage(
    ordered.map((c) => ({
      id: c.id,
      approved: c.draft,
      reviewerId: 'author',
      approvedRevision: 1,
    })),
  );
  expect(pack?.misunderstandings[1].parentId).toBe(ordered[0].id);
  selected.delete('misunderstanding:3');
  expect(() => selectedLinkedRows(plan, selected)).toThrow();
  const swap = prepare([row(2, 'Basic', 'Advanced'), row(3, 'Advanced')]);
  expect(selectedLinkedRows(swap, picks(swap)).map((c) => c.id)).toEqual([
    'child',
    'base',
  ]);
  const cycle = prepare([row(2, 'Basic', 'Advanced')]);
  expect(cycle.candidates[0].issues).toContainEqual(
    expect.objectContaining({ code: 'parentCycle' }),
  );
});

it('requires explicit resolution of ambiguous names and rechecks referenced revisions', () => {
  const input = row(2, 'Different', '', 'State');
  const existing = [term('a'), term('b')];
  const candidate = prepare([input], existing).candidates[0];
  expect(candidate.status).toBe('invalid');
  const targets = { [candidate.choices[0].key]: 'b' };
  const plan = prepare([input], existing, targets);
  expect(plan.candidates[0].links?.definitionIds).toEqual(['b']);
  const selected = picks(plan);
  existing[1].revision++;
  expect(() =>
    selectedLinkedRows(prepare([input], existing, targets), selected),
  ).toThrow();
});

it('detects invalid, duplicate and cyclic links while keeping independent rows selectable', () => {
  const repeated = row(2, 'Double', '', '', 'Which state?');
  repeated.values[5] = 'Which state?';
  const plan = prepare([
    repeated,
    row(3, 'A', 'B'),
    row(4, 'B', 'A'),
    row(5, 'Missing', '', 'Unknown'),
    row(6, 'OK'),
  ]);
  expect(plan.candidates.map((c) => c.status)).toEqual([
    'invalid',
    'invalid',
    'invalid',
    'invalid',
    'new',
  ]);
  const selected = picks(plan);
  expect(
    selectedLinkedRows(
      plan,
      new Map([['misunderstanding:6', selected.get('misunderstanding:6')!]]),
    ),
  ).toHaveLength(1);
});

it('reports length errors at the physical cells of a reordered workbook', () => {
  const input = row(5, 'A'.repeat(201));
  input.values[2] = 'B'.repeat(12001);
  input.cells = ['B5', null, 'A5', null, null, null, null, null];
  const plan = prepare([input], []);
  expect(plan.candidates[0].issues).toMatchObject([
    { code: 'length', cell: 'B5' },
    { code: 'length', cell: 'A5' },
  ]);
  expect(() => selectedLinkedRows(plan, picks(plan))).toThrow(
    'TEACHING_SHEET_CHANGED',
  );
});

it('retains a linked and an unlinked card in reversed order without inferring an assessment', () => {
  const link = {
    courseId: 'course',
    lessonId: 'l1',
    language: 'en',
    questionHash: 'x',
  };
  const connected = saved('linked', 'Linked');
  Object.assign(connected.draft.approvedPayload, { applicationLinks: [link] });
  const savedEntries = [...entries, connected, saved('plain', 'Unlinked')];
  const selection = exportSelection('c', savedEntries, new Map(), false);
  const inputs = savedEntries
    .slice(-2)
    .reverse()
    .map((entry, i) => ({
      ...row(i + 2, i ? 'Linked' : 'Unlinked', '', '', 'Which state?'),
      origin: selection.origin(entry),
    }));
  const mapped = prepare(inputs, savedEntries).candidates;
  expect(mapped[0].draft).toHaveProperty('approvedPayload');
  expect(mapped[0].draft).not.toHaveProperty(
    'approvedPayload.applicationLinks',
  );
  expect(mapped[1].draft).toMatchObject({
    approvedPayload: { applicationLinks: [link] },
  });
  const foreign = inputs.map((input) => ({
    ...input,
    origin: input.origin.replace('"course":"c"', '"course":"other"'),
  }));
  expect(
    prepare(foreign)
      .review('misunderstanding')
      .rows.map((r) => r.checkAssessment),
  ).toEqual([false, true]);
});
it('preserves purpose by stable identity and detects hidden column conflicts', () => {
  const origin = exportSelection('c', entries, new Map(), false).origin(
    question,
  );
  const entry = {
    row: 9,
    values: ['Which state?', '', 'Changed'],
    errors: [],
    origin,
  };
  const qa: WorkbookSheet = {
    kind: 'professor_qa',
    name: 'Professor Q&A',
    rows: [entry],
  };
  expect(prepare([], entries, {}, [qa]).candidates[0].dedicated).toBe(true);
  qa.rows = [{ ...entry, socraticOnly: false, purposeCell: 'D9' }];
  expect(prepare([], entries, {}, [qa]).candidates[0].issues).toContainEqual(
    expect.objectContaining({ cell: 'D9', code: 'purposeConflict' }),
  );
  qa.rows = [entry, { ...entry, row: 2 }];
  expect(
    prepare([], entries, {}, [qa]).candidates.map((c) => c.status),
  ).toEqual(['duplicate', 'duplicate']);
  qa.rows = [{ ...entry, origin: undefined }];
  expect(prepare([], [], {}, [qa]).candidates[0].dedicated).toBe(false);
  expect(
    prepare([], [], { 'purpose:9': 'dedicated' }, [qa]).candidates[0].dedicated,
  ).toBe(true);
});

it('keeps a dedicated question out of Lecture and rejects conflicting uses', () => {
  const qa: WorkbookSheet = {
    kind: 'professor_qa',
    name: 'Professor Q&A',
    rows: [
      {
        row: 2,
        values: ['Which state?', '', 'This one.'],
        errors: [],
        socraticOnly: true,
      },
    ],
  };
  const plan = prepare([row(2, 'First', '', '', 'Which state?')], [], {}, [qa]);
  const [q, issue] = selectedLinkedRows(plan, picks(plan));
  expect(q.draft).toMatchObject({ approvedPayload: { socraticOnly: true } });
  expect(issue.links?.followUps?.[0].cardId).toBe(q.id);
  qa.rows[0].socraticOnly = false;
  expect(prepare([], entries, {}, [qa]).candidates[0].issues[0].code).toBe(
    'purposeConflict',
  );
});
