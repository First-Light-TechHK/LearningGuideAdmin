import * as XLSX from 'xlsx';
import type { Prisma } from '@prisma/client';
import {
  readTeachingWorkbookSheets,
  teachingWorkbookExample,
  teachingWorkbookSheets,
  type WorkbookSheet,
} from './teaching-import-files';
import {
  exportSelection,
  misunderstandingValues,
  planLinkedRows,
  questionMetadata,
} from './teaching-misunderstandings';
import { sheetReferences } from './teaching-sheet-rows';
import { mergeApprovedCards } from './teaching-card-publication';

const kind = 'professor_qa';
const sheet = 'Professor Q&A';
const questions = ['general', 'dedicated', 'shared'].map((id) => ({
  id,
  revision: 3,
  draft: {
    type: kind,
    approvedPayload: {
      question: id + '?',
      answerMd: 'Answer for ' + id,
      socraticOnly: id === 'dedicated',
    },
  },
}));
const issue = {
  id: 'm',
  revision: 1,
  draft: {
    type: 'misunderstanding',
    approvedPayload: {
      misunderstandingName: 'Wrong ratio',
      answerMd: 'Check the denominator.',
      followUps: [
        { cardId: 'dedicated', depth: 'low' },
        { cardId: 'shared', depth: 'high' },
      ],
    },
  },
};
const entries = [...questions, issue];

function plan(sheets: WorkbookSheet[], sameCourse: boolean) {
  return planLinkedRows(
    sameCourse ? 'source' : 'target',
    sameCourse ? entries : [],
    sheets,
    sheetReferences(undefined),
    new Map(),
    new Map(),
    {},
  );
}

function visibleHeaders(bytes: Buffer) {
  const book = XLSX.read(bytes, { cellStyles: true });
  return XLSX.utils.sheet_to_json<string[]>(book.Sheets[sheet], {
    header: 1,
    skipHidden: true,
  })[0];
}

it('X01–X03 keeps the visible schema and resolves sorted rows by identity on both courses', async () => {
  const selection = exportSelection('source', entries, new Map(), false);
  const workbook = teachingWorkbookSheets([
    {
      kind,
      rows: questions.map(({ draft: { approvedPayload: p } }) => [
        p.question,
        '',
        p.answerMd,
      ]),
      ...questionMetadata('source', questions),
    },
    {
      kind: 'misunderstanding',
      rows: [misunderstandingValues(issue, selection.byId)],
      origins: [selection.origin(issue)],
    },
  ]);
  for (const bytes of [
    teachingWorkbookSheets([{ kind, rows: [] }]),
    await teachingWorkbookExample([kind]),
    workbook,
  ]) {
    expect(visibleHeaders(bytes)).toEqual([
      'Student question',
      'Professor answer',
      'Similar Questions (optional)',
    ]);
  }

  const book = XLSX.read(workbook, { cellStyles: true });
  const qa = book.Sheets[sheet];
  expect(qa['!autofilter']?.ref).toBe('A1:E4');
  for (const col of 'ABCDE') {
    const a = col + '2';
    const b = col + '3';
    [qa[a], qa[b]] = [qa[b] as XLSX.CellObject, qa[a] as XLSX.CellObject];
  }
  const sorted = XLSX.write(book, {
    type: 'buffer',
    bookType: 'xlsx',
  }) as Buffer;
  const { sheets } = await readTeachingWorkbookSheets(sorted);
  const broken = structuredClone(sheets);
  const rows = broken.find((s) => s.kind === kind)!.rows;
  [rows[0].values, rows[1].values] = [rows[1].values, rows[0].values];
  for (const candidate of plan(broken, false).review(kind).rows.slice(0, 2))
    expect(candidate.issues).toContainEqual(
      expect.objectContaining({ code: 'staleEntry' }),
    );
  const local = plan(sheets, true);
  expect(local.review(kind).rows.map((row) => row.targetId)).toEqual([
    'dedicated',
    'general',
    'shared',
  ]);
  expect(local.candidates.every((item) => item.status === 'same')).toBe(true);

  const foreign = plan(sheets, false);
  const [dedicated, general, shared, misconception] = foreign.candidates;
  expect(foreign.candidates.every((item) => item.status === 'new')).toBe(true);
  expect(misconception.links?.followUps).toEqual([
    { cardId: dedicated.id, depth: 'low' },
    { cardId: shared.id, depth: 'high' },
  ]);
  expect(dedicated.id).not.toBe('dedicated');
  const approved = [dedicated, general, shared].map(({ id, draft }) => ({
    id,
    reviewerId: 'editor',
    approved: {
      ...(draft as Prisma.JsonObject),
      conceptId: id,
      bilingual: { conceptLabel: { en: id, zh: '' } },
    },
  }));
  expect(mergeApprovedCards(undefined, approved)).toMatchObject({
    cards: [{ cardId: general.id }, { cardId: shared.id }],
  });
});

it.each([
  ['Student question', 'Professor answer', 'Socratic only', 'Yes', 'No'],
  ['学生问题', '教授回答', '仅用于苏格拉底追问', '是', '否'],
])(
  'X04 reads a legacy purpose column placed first under %s',
  async (q, a, header, yes, no) => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.aoa_to_sheet([
        [header, a, q],
        [yes, 'Correct purpose', 'dedicated?'],
        [no, 'Correct purpose', 'general?'],
        [yes, 'Conflicting purpose', 'shared?'],
      ]),
      sheet,
    );
    const bytes = XLSX.write(book, {
      type: 'buffer',
      bookType: 'xlsx',
    }) as Buffer;
    const { sheets } = await readTeachingWorkbookSheets(bytes);
    const rows = plan(sheets, true).review(kind).rows;
    expect(rows[0]).toMatchObject({ status: 'update', socraticOnly: true });
    expect(rows[1]).toMatchObject({ status: 'update', socraticOnly: false });
    expect(rows[2]).toMatchObject({
      status: 'invalid',
      issues: [{ code: 'purposeConflict', cell: 'A4' }],
    });
  },
);
