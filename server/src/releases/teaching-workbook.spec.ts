import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { FilesService } from '../files/files.service';
import { Test } from '@nestjs/testing';
import { request as expressRequest, type Response } from 'express';
import request from 'supertest';
import type { App } from 'supertest/types';
import * as XLSX from 'xlsx';
import { AllExceptionsFilter } from '../common/filters/all-exceptions.filter';
import { ReleasePackagesService } from './release-packages.service';
import { ReleasesController } from './releases.controller';
import { ReleasesService } from './releases.service';
import { TeachingCardsService } from './teaching-cards.service';
import { questionMetadata } from './teaching-misunderstandings';
import { prepareSheetRow, sheetReferences } from './teaching-sheet-rows';
import {
  readTeachingWorkbook,
  readTeachingWorkbookSheets,
  teachingWorkbook,
  teachingWorkbookSheets,
} from './teaching-import-files';

it('reads required misunderstanding columns by heading and distinguishes missing from blank', async () => {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    book,
    XLSX.utils.aoa_to_sheet([
      ['正确回答', '误解名称', '低深度追问'],
      ['One word can have several tokens.', 'Token', ''],
    ]),
    'Misunderstandings',
  );
  const { sheets } = await readTeachingWorkbookSheets(
    XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer,
    ['misunderstanding'],
  );
  expect(sheets[0].rows[0]).toMatchObject({
    values: [
      'Token',
      '',
      'One word can have several tokens.',
      '',
      '',
      '',
      '',
      '',
    ],
    cells: ['B2', null, 'A2', null, 'C2', null, null, null],
  });
});

it('identifies a missing correction column and flags formula cells without losing valid rows', async () => {
  const book = XLSX.utils.book_new();
  const name = 'Misunderstandings';
  XLSX.utils.book_append_sheet(
    book,
    XLSX.utils.aoa_to_sheet([['Misunderstanding name'], ['Token']]),
    name,
  );
  const read = () =>
    readTeachingWorkbookSheets(
      XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer,
    );
  expect((await read()).sheets[0]).toMatchObject({
    invalid: true,
    issues: [{ code: 'headerMissing', field: 'Correction' }],
  });
  book.Sheets[name] = XLSX.utils.aoa_to_sheet([
    ['Correction', 'Misunderstanding name'],
    [{ t: 'n', f: '1+1', v: 2 }, 'Formula'],
    ['One word may consist of several tokens.', 'Token'],
  ]);
  expect((await read()).sheets[0].rows).toMatchObject([
    { row: 2, errors: [2] },
    { row: 3, errors: [] },
  ]);
});

const definition = {
  type: 'concept',
  evidence: ['A state describes a system.'],
  approvedPayload: {
    definitionName: 'State',
    answerMd: 'The condition of a system.',
  },
};
const question = {
  type: 'professor_qa',
  approvedPayload: {
    question: 'Why model a state?',
    similarQuestions: ['Why represent a state?', '为什么对状态建模？'],
    answerMd: 'See [Flow](refobj:f1).',
  },
};

function readWorkbook(bytes: Buffer) {
  return XLSX.read(bytes, { type: 'buffer' });
}

it('returns the matching upload limit through the teaching HTTP error envelope', async () => {
  const module = await Test.createTestingModule({
    controllers: [ReleasesController],
    providers: [
      ReleasesService,
      TeachingCardsService,
      ReleasePackagesService,
      FilesService,
    ].map((provide) => ({ provide, useValue: {} })),
  }).compile();
  const app = module.createNestApplication();
  app.useLogger(false);
  app.useGlobalFilters(new AllExceptionsFilter());
  try {
    await app.init();
    const api = request(app.getHttpServer() as App);
    const mib = 1024 * 1024;
    await api
      .post('/courses/course/teaching-cards/sheets/workbook/preview')
      .attach('file', Buffer.alloc(16 * mib + 2), 'entries.xlsx')
      .expect(400)
      .expect({
        success: false,
        data: null,
        error: {
          code: 'TEACHING_SHEET_INVALID',
          message: 'TEACHING_SHEET_INVALID',
          details: { issues: [{ code: 'fileSize', limit: 16 }] },
        },
      });
    await api
      .post('/courses/course/teaching-cards/reference-documents/latex/preview')
      .expect(404);
    await api
      .post('/courses/course/teaching-cards/import/references')
      .expect(404);
  } finally {
    await app.close();
  }
});

it('matches case-insensitive legacy headers and skips the old excerpt column', async () => {
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([
    [' DEFINITION   NAME ', 'TEXTBOOK EXCERPT (Optional)', 'definition'],
    ['State', 'Quoted passage.', 'The state represents a condition.'],
  ]);
  const header = sheet.B1 as XLSX.CellObject;
  header.c = [{ a: 'Editor', t: 'Formatting and notes are presentation.' }];
  XLSX.utils.book_append_sheet(book, sheet, 'DEFINITIONS');
  const bytes = XLSX.write(book, {
    type: 'buffer',
    bookType: 'xlsx',
  }) as Buffer;
  const result = await readTeachingWorkbookSheets(bytes);
  expect(result.sheets[0]).toMatchObject({
    kind: 'concept',
    rows: [
      {
        values: ['State', '', 'The state represents a condition.'],
      },
    ],
  });
});

it('preserves existing questions for legacy headers and clears them for an empty new cell', async () => {
  const book = readWorkbook(teachingWorkbook('professor_qa', [], false));
  book.Sheets['Professor Q&A'] = XLSX.utils.aoa_to_sheet([
    ['Student question', 'Professor answer'],
    ['Why model a state?', 'Answer.'],
  ]);
  const legacy = XLSX.write(book, {
    type: 'buffer',
    bookType: 'xlsx',
  }) as Buffer;
  const updated = teachingWorkbook(
    'professor_qa',
    [['Why model a state?', '', 'Answer.']],
    false,
  );
  for (const [buffer, expected] of [
    [legacy, ['Why represent a state?', '为什么对状态建模？']],
    [updated, []],
  ] as const) {
    const [row] = await readTeachingWorkbook('professor_qa', buffer);
    const { draft } = prepareSheetRow(
      'professor_qa',
      row,
      sheetReferences(undefined),
      question,
    );
    if (!('question' in draft.approvedPayload))
      throw new Error('Expected a professor Q&A draft');
    expect(draft.approvedPayload.similarQuestions).toEqual(expected);
  }
});

it('writes English headers and only the requested sheets from the teaching workspace', async () => {
  const entries = [
    { id: 'concept', draft: definition },
    { id: 'professor_qa', revision: 1, draft: question },
  ];
  const tx = {
    course: {
      findUniqueOrThrow: jest.fn().mockResolvedValue({ title: 'Course' }),
      findUnique: jest.fn().mockResolvedValue({ editingReleaseId: null }),
    },
    tutorTeachingCard: {
      findMany: jest.fn(({ where }: { where: { id?: { in: string[] } } }) =>
        where.id
          ? entries.filter(({ id }) => where.id?.in.includes(id))
          : [
              {
                id: 'f1',
                reviewerId: 'editor',
                deletedAt: null,
                approved: {
                  type: 'ref_obj',
                  conceptId: 'reference',
                  bilingual: { conceptLabel: { en: 'Flow', zh: '' } },
                  approvedPayload: {
                    code: 'L1-F01',
                    refObjects: [
                      {
                        id: 'f1',
                        code: 'L1-F01',
                        kind: 'latex',
                        label: 'Flow',
                        value: 'x+y',
                        requires: [],
                      },
                    ],
                  },
                },
              },
            ],
      ),
    },
  };
  const controller = new ReleasesController(
    {} as ReleasesService,
    new TeachingCardsService({
      $transaction: (run: (client: typeof tx) => unknown) => run(tx),
    } as unknown as PrismaService),
    {} as ReleasePackagesService,
    {} as FilesService,
  );
  for (const selection of ['concept', 'professor_qa', 'professor_qa,concept']) {
    const send = jest.fn<void, [Buffer]>();
    const response = {
      setHeader: jest.fn(),
      type: jest.fn().mockReturnValue({ send }),
    };
    await controller.downloadCurrentTeaching(
      'course',
      'workbook',
      'zh-CN',
      undefined,
      selection.split(',').map((kind) => ({ kind, ids: [kind] })),
      response as unknown as Response,
    );
    const bytes = send.mock.calls[0][0];
    const { sheets } = await readTeachingWorkbookSheets(bytes);
    expect(sheets.map(({ kind }) => kind)).toEqual(
      ['concept', 'professor_qa'].filter((kind) => selection.includes(kind)),
    );
    const book = readWorkbook(bytes);
    if (selection.includes('concept')) {
      expect(
        XLSX.utils.sheet_to_json(book.Sheets.Definitions, { header: 1 }),
      ).toEqual([
        ['Definition name', 'Definition'],
        ['State', 'The condition of a system.'],
      ]);
    }
    if (selection.includes('professor_qa')) {
      const sheet = XLSX.read(bytes, { cellStyles: true }).Sheets[
        'Professor Q&A'
      ];
      expect(sheet['!cols']?.slice(3).map((c) => c.hidden)).toEqual([
        true,
        true,
      ]);
      expect((sheet.D2 as XLSX.CellObject).v).toBe('No');
      expect((sheet.E2 as XLSX.CellObject).v).toContain('professor_qa');
      const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
        header: 1,
        skipHidden: true,
      });
      expect(rows.map((row) => row[0])).toEqual([
        'Student question',
        'Why model a state?',
      ]);
      expect(rows[0]).toEqual([
        'Student question',
        'Professor answer',
        'Similar Questions (optional)',
      ]);
      expect(rows[1][2]).toBe('Why represent a state?\n为什么对状态建模？');
      expect(rows[1][1]).toBe('See {{ref:L1-F01}}.');
      expect(
        sheets
          .find((sheet) => sheet.kind === 'professor_qa')
          ?.rows[0].dependencies?.get('l1-f01'),
      ).toMatch(/^[a-f0-9]{64}$/);
    } else {
      expect(book.SheetNames).not.toContain('_TeachingReferences');
    }
  }
});

it('round-trips book rows, assigns distinct IDs, and updates sources by column presence', async () => {
  type Card = {
    id: string;
    revision: number;
    draft: Prisma.JsonObject;
    approved: Prisma.JsonObject;
    reviewerId: string;
    deletedAt: null;
  };
  const cards: Card[] = [];
  const course = {
    title: 'Models',
    updatedAt: new Date('2026-12-01T00:00:00Z'),
  };
  const tx = {
    $executeRaw: jest.fn(),
    course: {
      findUnique: () => Promise.resolve(course),
      findUniqueOrThrow: () => Promise.resolve(course),
    },
    tutorTeachingCard: {
      findMany: ({
        where,
      }: {
        where: { id?: { in: string[] }; deletedAt?: { not: null } };
      }) =>
        Promise.resolve(
          where.deletedAt?.not === null
            ? []
            : cards.filter(({ id }) => !where.id || where.id.in.includes(id)),
        ),
      findFirst: ({ where }: { where: { id: string } }) =>
        Promise.resolve(cards.find(({ id }) => id === where.id)),
      create: ({ data }: { data: Card }) => {
        const card = { ...data, revision: 1, deletedAt: null };
        cards.push(card);
        return Promise.resolve(card);
      },
      update: ({
        where,
        data,
      }: {
        where: { id: string };
        data: Pick<Card, 'draft' | 'approved'>;
      }) => {
        const card = cards.find(({ id }) => id === where.id)!;
        return Promise.resolve(
          Object.assign(card, data, { revision: card.revision + 1 }),
        );
      },
    },
  };
  const service = new TeachingCardsService({
    $transaction: (run: (db: typeof tx) => unknown) => run(tx),
  } as unknown as PrismaService);
  const reason = 'First paragraph.\n\nFull second paragraph.';
  const link = 'https://example.com/books/modeling';
  const parse = async (rows: string[][]) => {
    const input = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      input,
      XLSX.utils.aoa_to_sheet(rows),
      'Reading List',
    );
    return (
      await readTeachingWorkbookSheets(
        XLSX.write(input, { type: 'buffer', bookType: 'xlsx' }) as Buffer,
        ['book'],
      )
    ).sheets;
  };
  const { sheets } = await readTeachingWorkbookSheets(
    teachingWorkbookSheets([
      {
        kind: 'book',
        rows: [
          ['', 'Modeling [Part I]', 'A. Author', reason, link],
          ['', 'Modeling Methods', 'B. Author', reason, ''],
          ['BK-INVALID', 'Invalid source', 'A. Author', reason, 'file:///book'],
          ['BK-MISSING', 'Missing author', ' ', reason, ''],
        ],
      },
    ]),
  );
  const preview = await service.previewTeachingWorkbook('course', sheets);
  const [first, second, invalidSource, missingAuthor] = preview.sheets[0].rows;
  expect([first.status, second.status]).toEqual(['new', 'new']);
  expect(first.values[0]).toMatch(/^BK-/);
  expect(first.values[0]).not.toBe(second.values[0]);
  expect(invalidSource.issues).toContainEqual({
    column: 4,
    code: 'bookSourceUrl',
    cell: 'E4',
  });
  expect(missingAuthor.issues).toContainEqual({
    column: 2,
    code: 'required',
    cell: 'C5',
  });
  await expect(
    service.applyTransferWorkbook(
      'course',
      sheets,
      [
        { kind: 'book', row: first.row },
        { kind: 'book', row: second.row },
      ],
      false,
      'editor',
      preview.stamp,
    ),
  ).resolves.toMatchObject({ saved: 2 });
  const [original] = cards;
  const code = first.values[0];
  const exported = await service.downloadTeachingWorkbook('course', [
    { kind: 'book', ids: [original.id] },
  ]);
  const book = readWorkbook(exported.buffer);
  const [headings, row] = XLSX.utils.sheet_to_json<string[]>(
    book.Sheets['Reading List'],
    { header: 1 },
  );
  expect(headings).toEqual([
    'Course reference number',
    'Book title',
    'Author',
    'Recommendation reason',
    'Source URL',
  ]);
  expect(row).toEqual([code, 'Modeling [Part I]', 'A. Author', reason, link]);
  expect(original.id).toBe(code.slice(3));

  const revised = await parse([
    headings.slice(0, 4),
    [code, row[1], row[2], reason + '\n\nAdded detail.'],
  ]);
  const reviewed = await service.previewTeachingWorkbook('course', revised);
  expect(reviewed.sheets[0].rows[0]).toMatchObject({
    status: 'update',
    targetId: original.id,
  });
  expect(reviewed.sheets[0].rows[0].values[4]).toBe(link);
  const update = {
    kind: 'book' as const,
    row: 2,
    id: original.id,
    revision: 1,
  };
  await service.applyTransferWorkbook(
    'course',
    revised,
    [update],
    true,
    'editor',
    reviewed.stamp,
  );
  expect(original.approved).toMatchObject({
    approvedPayload: { sourceUrl: link, value: reason + '\n\nAdded detail.' },
  });

  const cleared = await parse([
    headings,
    [code, row[1], row[2], reason + '\n\nAdded detail.', ''],
  ]);
  const clearReview = await service.previewTeachingWorkbook('course', cleared);
  expect(clearReview.sheets[0].rows[0]).toMatchObject({
    status: 'update',
    targetId: original.id,
  });
  await expect(
    service.applyTransferWorkbook(
      'course',
      cleared,
      [update],
      true,
      'editor',
      clearReview.stamp,
    ),
  ).rejects.toThrow('TEACHING_SHEET_CHANGED');
  await service.applyTransferWorkbook(
    'course',
    cleared,
    [{ ...update, revision: 2 }],
    true,
    'editor',
    clearReview.stamp,
  );
  expect(original.approved.approvedPayload).not.toHaveProperty('sourceUrl');
  expect(cards).toHaveLength(2);
});

it('uses sheet names independently of position and reads the old single-sheet format', async () => {
  const deps = new Map([['l1-f01', 'a'.repeat(64)]]);
  const bytes = teachingWorkbookSheets(
    [
      { kind: 'professor_qa', rows: [['Question?', 'See {{ref:L1-F01}}.']] },
      { kind: 'concept', rows: [] },
    ],
    deps,
  );
  const book = readWorkbook(bytes);
  expect(
    book.Workbook?.Sheets?.find((sheet) => sheet.name === '_TeachingReferences')
      ?.Hidden,
  ).toBe(1);
  expect(
    XLSX.utils.sheet_to_json(book.Sheets.Definitions, { header: 1 }),
  ).toEqual([['Definition name', 'Definition']]);
  XLSX.utils.book_append_sheet(
    book,
    XLSX.utils.aoa_to_sheet([['Notes']]),
    'Draft notes',
  );
  XLSX.utils.sheet_add_aoa(book.Sheets.Definitions, [['Wrong heading']], {
    origin: 'A1',
  });
  const review = await readTeachingWorkbookSheets(
    XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer,
  );
  expect(review.skippedSheets).toEqual(['Draft notes']);
  expect(review.sheets[0]).toMatchObject({
    kind: 'professor_qa',
    rows: [
      {
        row: 2,
        values: ['Question?', '', 'See {{ref:L1-F01}}.'],
        dependencies: deps,
      },
    ],
  });
  expect(review.sheets[1]).toMatchObject({
    kind: 'concept',
    invalid: true,
    rows: [],
    issues: [
      {
        code: 'headerUnknown',
        sheet: 'Definitions',
        cell: 'A1',
        actual: 'Wrong heading',
      },
      { code: 'headerMissing', sheet: 'Definitions', field: 'Definition name' },
    ],
  });
  XLSX.utils.book_set_sheet_visibility(book, 'Definitions', 1);
  const hidden = await readTeachingWorkbookSheets(
    XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer,
  );
  expect(hidden.skippedSheets).toEqual(['Definitions', 'Draft notes']);
  expect(hidden.sheets.map((sheet) => sheet.kind)).toEqual(['professor_qa']);

  const legacy = teachingWorkbook('concept', [['State', '', 'Meaning.']], true);
  expect((await readTeachingWorkbookSheets(legacy)).sheets[0].rows).toEqual(
    await readTeachingWorkbook('concept', legacy),
  );
});

it('does not misclassify a new workbook with only an unsupported sheet as a legacy file', async () => {
  const template = readWorkbook(
    teachingWorkbookSheets([{ kind: 'concept', rows: [] }]),
  );
  const future = XLSX.utils.book_new();
  future.Custprops = template.Custprops;
  XLSX.utils.book_append_sheet(
    future,
    template.Sheets.Definitions,
    'Future content',
  );
  await expect(
    readTeachingWorkbookSheets(
      XLSX.write(future, { type: 'buffer', bookType: 'xlsx' }) as Buffer,
    ),
  ).rejects.toMatchObject({
    issues: [{ code: 'noTeachingSheets', actual: 'Future content' }],
  });
});

it('reports unreadable and oversized workbooks with a file-level reason', async () => {
  await expect(
    readTeachingWorkbookSheets(Buffer.from('invalid')),
  ).rejects.toMatchObject({
    issues: [{ code: 'workbookUnreadable' }],
  });
  await expect(
    readTeachingWorkbookSheets(Buffer.alloc(100 * 1024 * 1024 + 1)),
  ).rejects.toMatchObject({
    issues: [{ code: 'fileSize', limit: 100 }],
  });
});

it('writes selections in a single transaction and rolls back the first sheet if the second fails', async () => {
  const stamp = new Date('2026-11-28T02:00:00Z');
  const committed: string[] = [];
  const created: unknown[] = [];
  const transaction = jest.fn(
    async (work: (tx: unknown) => Promise<unknown>) => {
      const staged: string[] = [];
      const tx = {
        $executeRaw: jest.fn(),
        $queryRaw: jest.fn(),
        course: {
          findUnique: jest.fn().mockResolvedValue({ updatedAt: stamp }),
          findUniqueOrThrow: jest.fn().mockResolvedValue({ updatedAt: stamp }),
        },
        page: { findMany: jest.fn().mockResolvedValue([]) },
        tutorTeachingCard: {
          findMany: jest.fn().mockResolvedValue([]),
          create: ({ data }: { data: { draft: { type: string } } }) => {
            created.push(data.draft);
            return Promise.resolve(staged.push(data.draft.type));
          },
        },
      };
      const result = await work(tx);
      committed.push(...staged);
      return result;
    },
  );
  const service = new TeachingCardsService({
    $transaction: transaction,
  } as unknown as PrismaService);
  const controller = new ReleasesController(
    {} as ReleasesService,
    service,
    {} as ReleasePackagesService,
    {} as FilesService,
  );
  const file = {
    originalname: 'Teaching Entries.xlsx',
    buffer: teachingWorkbookSheets([
      { kind: 'concept', rows: [['State', '', 'A condition.']] },
      {
        kind: 'professor_qa',
        rows: [['Why model a state?', 'To describe how a system evolves.']],
      },
    ]),
  } as Express.Multer.File;
  const review = await controller.previewTeachingSheet(
    'course',
    'workbook',
    file,
  );
  expect(review.stamp).toBe(stamp.toISOString());
  expect(review).toMatchObject({
    sheets: [
      { kind: 'concept', rows: [{ row: 2, status: 'new' }] },
      { kind: 'professor_qa', rows: [{ row: 2, status: 'new' }] },
    ],
  });
  transaction.mockClear();
  const request = Object.assign(
    Object.create(expressRequest) as typeof expressRequest,
    {
      employee: { employeeId: 'employee' },
      headers: { 'x-workspace-stamp': review.stamp },
    },
  );
  if (!('sheets' in review)) throw new Error('Expected workbook preview');
  const [definition, question] = review.sheets.map(({ kind, rows }) => {
    const row = rows[0];
    if (!('binding' in row) || !row.binding) throw new Error('Missing binding');
    return { kind, row: row.row, binding: row.binding };
  });
  await expect(
    controller.applyTeachingSheet(
      'course',
      'workbook',
      JSON.stringify([definition, { ...question, id: 'changed', revision: 1 }]),
      request,
      file,
    ),
  ).rejects.toThrow('TEACHING_SHEET_CHANGED');
  expect(transaction).toHaveBeenCalledTimes(1);
  expect(committed).toEqual([]);
  await expect(
    controller.applyTeachingSheet(
      'course',
      'workbook',
      JSON.stringify([definition, question]),
      request,
      file,
    ),
  ).resolves.toEqual({ saved: 2 });
  expect(transaction).toHaveBeenCalledTimes(2);
  expect(committed).toEqual(['concept', 'professor_qa']);

  const questions = [
    ['Why?', '', 'Because.'],
    ['How?', '', 'By comparison.'],
  ];
  const metadata = questionMetadata(
    'source',
    questions.map(([question, , answerMd], i) => ({
      id: 'q' + i,
      revision: 1,
      draft: {
        type: 'professor_qa',
        approvedPayload: { question, answerMd, socraticOnly: i === 0 },
      },
    })),
  );
  const upload = (rows: string[][]) => ({
    ...file,
    buffer: teachingWorkbook('professor_qa', rows, false, undefined, metadata),
  });
  const single = upload(questions);
  const preview = await controller.previewTeachingSheet(
    'course',
    'professor_qa',
    single,
  );
  if (!('rows' in preview)) throw new Error('Expected single sheet preview');
  const row = preview.rows[0];
  if (!('binding' in row) || !row.binding) throw new Error('Missing binding');
  const apply = (binding: string, input = single) =>
    controller.applyTeachingSheet(
      'course',
      'professor_qa',
      JSON.stringify([{ row: row.row, binding }]),
      request,
      input,
    );
  await expect(apply(row.binding + 'x')).rejects.toThrow(
    'TEACHING_SHEET_CHANGED',
  );
  await expect(
    apply(row.binding, upload([...questions].reverse())),
  ).rejects.toThrow('TEACHING_SHEET_CHANGED');
  expect(committed).toEqual(['concept', 'professor_qa']);
  await expect(apply(row.binding)).resolves.toEqual({ saved: 1 });
  expect(created.at(-1)).toMatchObject({
    approvedPayload: { socraticOnly: true },
  });
  expect(committed).toEqual(['concept', 'professor_qa', 'professor_qa']);

  const fullWorkbook = {
    ...file,
    buffer: teachingWorkbookSheets([
      {
        kind: 'concept',
        rows: Array.from({ length: 500 }, (_, index) => [
          `Definition ${index}`,
          '',
          'A condition.',
        ]),
      },
      {
        kind: 'professor_qa',
        rows: Array.from({ length: 500 }, (_, index) => [
          `Question ${index}?`,
          'An answer.',
        ]),
      },
    ]),
  };
  const fullReview = await controller.previewTeachingSheet(
    'course',
    'workbook',
    fullWorkbook,
  );
  if (!('sheets' in fullReview)) throw new Error('Expected a workbook review');
  expect(fullReview.sheets.map(({ rows }) => rows.length)).toEqual([500, 500]);
  const selection = fullReview.sheets.flatMap(({ kind, rows }) =>
    rows.map(({ row }) => ({ kind, row })),
  );
  await expect(
    controller.applyTeachingSheet(
      'course',
      'workbook',
      JSON.stringify(selection),
      request,
      fullWorkbook,
    ),
  ).resolves.toEqual({ saved: 1000 });
  expect(committed).toHaveLength(1003);

  const tooMany = await readTeachingWorkbookSheets(
    teachingWorkbookSheets([
      {
        kind: 'concept',
        rows: Array.from({ length: 501 }, (_, index) => [
          `Definition ${index}`,
          '',
          'A condition.',
        ]),
      },
    ]),
  );
  expect(tooMany.sheets[0]).toMatchObject({ invalid: true, rows: [] });
});
