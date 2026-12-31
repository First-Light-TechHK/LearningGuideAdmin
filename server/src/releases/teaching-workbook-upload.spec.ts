import type { CourseStorageService } from '../commerce-courses/storage.service';
import type { FilesService } from '../files/files.service';
import type { PrismaService } from '../prisma/prisma.service';
import { TeachingCardsService } from './teaching-cards.service';
import {
  readTeachingWorkbookSheets,
  teachingWorkbookSheets,
  teachingWorkbookExample,
  writeTeachingTransferWorkbook,
} from './teaching-import-files';
import {
  type Chunk,
  type UploadOwner,
  type UploadStart,
  type Upload,
  type Update,
  changed,
  type TeachingWorkbookStore,
} from './teaching-workbook.store';
import { TeachingWorkbookUploadService } from './teaching-workbook-upload.service';
import JSZip from 'jszip';
import sharp from 'sharp';
import { readXml } from './teaching-xlsx-package';
import { referenceWordMath } from './reference-card-content';

const kinds = ['concept', 'professor_qa', 'image', 'latex'] as const;

it('matches embedded images by the saved cell after rows move', async () => {
  const pictures = await Promise.all(
    ['red', 'blue'].map((background) =>
      sharp({ create: { width: 4, height: 4, channels: 3, background } })
        .png()
        .toBuffer(),
    ),
  );
  const workbook = await writeTeachingTransferWorkbook([
    {
      kind: 'image',
      rows: [
        ['L3-I01', 'Red', 'A red example', ''],
        ['L3-I02', 'Blue', 'A blue example', ''],
      ],
      images: pictures.map((bytes, row) => ({ row, bytes, extension: 'png' })),
    },
  ]);
  const zip = await JSZip.loadAsync(workbook);
  const path = 'xl/worksheets/sheet1.xml';
  const sheet = await zip.file(path)!.async('string');
  const sorted = sheet.replace(/<row r="[23]"[^>]*>[\s\S]*?<\/row>/g, (row) =>
    row.replace(
      /r="([A-D]?)([23])"/g,
      (_, column: string, line: string) =>
        'r="' + column + (line === '2' ? '3' : '2') + '"',
    ),
  );
  const reordered = sorted.replace(
    /<row r="3"[^>]*>[\s\S]*?<\/row><row r="2"[^>]*>[\s\S]*?<\/row>/g,
    (rows) =>
      rows
        .split('</row>')
        .filter(Boolean)
        .reverse()
        .map((row) => row + '</row>')
        .join(''),
  );
  expect(reordered).not.toEqual(sheet);
  zip.file(path, reordered);
  const relations = 'xl/richData/_rels/richValueRel.xml.rels';
  zip.file('/' + relations, await zip.file(relations)!.async('string'));
  zip.remove(relations);
  const result = await readTeachingWorkbookSheets(
    await zip.generateAsync({ type: 'nodebuffer' }),
    ['image'],
  );
  expect(
    result.sheets[0].rows.map((row) => [row.values[0], row.image?.bytes]),
  ).toEqual([
    ['L3-I02', pictures[1]],
    ['L3-I01', pictures[0]],
  ]);
});

it('round-trips the four-sheet example and reports only the selected and missing sheets', async () => {
  const sample = await teachingWorkbookExample(kinds);
  const zip = await JSZip.loadAsync(sample);
  const types = await readXml(zip, '[Content_Types].xml');
  const metadata = await readXml(zip, 'xl/metadata.xml');
  const links = await readXml(zip, 'xl/_rels/workbook.xml.rels');
  const drawing = await zip
    .file('xl/drawings/teachingFormulas.xml')!
    .async('string');
  const formulaSheet = await zip
    .file('xl/worksheets/sheet4.xml')!
    .async('string');
  expect(
    Array.from(types!.getElementsByTagName('Override')).filter(
      (entry) => entry.getAttribute('PartName') === '/xl/metadata.xml',
    ),
  ).toHaveLength(1);
  expect(
    Array.from(links!.getElementsByTagName('Relationship')).filter((entry) =>
      entry.getAttribute('Type')?.endsWith('/sheetMetadata'),
    ),
  ).toHaveLength(1);
  expect(
    Array.from(metadata!.getElementsByTagName('metadataType')).map((entry) =>
      entry.getAttribute('name'),
    ),
  ).toEqual(['XLDAPR', 'XLRICHVALUE']);
  expect(drawing).toContain('<a14:m><m:oMath');
  expect(drawing).toContain('<m:mr>');
  expect(drawing).toContain('<m:eqArr>');
  expect(formulaSheet).not.toContain('bmatrix');
  const result = await readTeachingWorkbookSheets(sample, kinds);
  expect(result.sheets.map(({ kind }) => kind)).toEqual(kinds);
  const image = result.sheets.find(({ kind }) => kind === 'image')?.rows[0];
  expect(image).toMatchObject({
    values: [
      'L3-I01',
      'State space',
      'A diagram of the direction of change.',
      '',
    ],
    errors: [],
    image: { extension: 'png' },
  });
  const formula = result.sheets.find(({ kind }) => kind === 'latex')?.rows[0];
  expect(formula?.values[3]).toBe(
    'x(t)=\\begin{bmatrix}\nS(t) \\\\\nT(t)\n\\end{bmatrix}',
  );
  expect(formula?.wordMath).toContain('<m:mr>');
  const selected = await readTeachingWorkbookSheets(sample, ['image', 'latex']);
  expect(selected.sheets.map(({ kind }) => kind)).toEqual(['image', 'latex']);
  expect(selected.skippedSheets).toEqual(['Definitions', 'Professor Q&A']);
  const formulaOnly = await writeTeachingTransferWorkbook([
    { kind: 'latex', rows: [] },
  ]);
  const part = (await JSZip.loadAsync(formulaOnly)).file(
    'xl/worksheets/sheet1.xml',
  );
  await expect(part?.async('string')).resolves.toMatch(
    /<col[^>]*min="4"[^>]*style="\d+"/,
  );
  const missing = await readTeachingWorkbookSheets(formulaOnly, [
    'latex',
    'image',
  ]);
  expect(missing.sheets).toMatchObject([
    { kind: 'latex', rows: [] },
    { kind: 'image', invalid: true, issues: [{ code: 'sheetMissing' }] },
  ]);
});

it('imports a newly inserted native equation independently of the workbook writer', async () => {
  const zip = await JSZip.loadAsync(
    teachingWorkbookSheets([
      { kind: 'latex', rows: [['L3-F02', 'Quotient', 'Ratio.', '']] },
    ]),
  );
  const path = 'xl/worksheets/sheet1.xml';
  const drawingNs = 'http://schemas.openxmlformats.org/drawingml/2006/main';
  const office = 'http://schemas.openxmlformats.org/officeDocument/2006';
  zip.file(
    path,
    (await zip.file(path)!.async('string')).replace(
      '</worksheet>',
      '<drawing r:id="rId1"/></worksheet>',
    ),
  );
  zip.file(
    'xl/worksheets/_rels/sheet1.xml.rels',
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${office}/relationships/drawing" Target="/xl/drawings/drawing1.xml"/></Relationships>`,
  );
  zip.file(
    'xl/drawings/drawing1.xml',
    `<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="${drawingNs}" xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main" xmlns:m="${office}/math" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><xdr:oneCellAnchor><xdr:from><xdr:col>3</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>1</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="1100000" cy="500000"/><mc:AlternateContent><mc:Choice Requires="a14"><xdr:sp><xdr:nvSpPr><xdr:cNvPr id="7" name="Equation 1"/><xdr:cNvSpPr txBox="1"/></xdr:nvSpPr><xdr:spPr/><xdr:txBody><a:bodyPr/><a:p><a14:m><m:oMathPara><m:oMath><m:f><m:num><m:r><a:rPr><a:latin typeface="Cambria Math"/></a:rPr><m:t>1</m:t></m:r></m:num><m:den><m:r><m:t>x</m:t></m:r></m:den></m:f></m:oMath></m:oMathPara></a14:m></a:p></xdr:txBody></xdr:sp></mc:Choice><mc:Fallback/></mc:AlternateContent><xdr:clientData/></xdr:oneCellAnchor></xdr:wsDr>`,
  );
  const { sheets } = await readTeachingWorkbookSheets(
    await zip.generateAsync({ type: 'nodebuffer' }),
    ['latex'],
  );
  const [row] = sheets[0].rows;
  expect(row.values[3]).toBe('\\frac{1}{x}');
  expect(row.wordMath).toContain('typeface="Cambria Math"');
  const reexport = await writeTeachingTransferWorkbook([
    {
      kind: 'latex',
      rows: [row.values],
      wordMath: new Map([[0, row.wordMath!]]),
    },
  ]);
  const restored = await readTeachingWorkbookSheets(reexport, ['latex']);
  expect(restored.sheets[0].rows[0].wordMath).toBe(row.wordMath);
});

it('tracks native edits and reports moved, duplicated and unsupported formulas by cell', async () => {
  const workbook = await writeTeachingTransferWorkbook([
    {
      kind: 'latex',
      rows: [
        ['F1', 'First', 'Example one.', 'x=1'],
        ['F2', 'Second', 'Example two.', 'x=2'],
      ],
    },
  ]);
  const zip = await JSZip.loadAsync(workbook);
  const path = 'xl/drawings/teachingFormulas.xml';
  const original = await zip.file(path)!.async('string');
  const inspect = async (drawing: string) => {
    zip.file(path, drawing);
    const { sheets } = await readTeachingWorkbookSheets(
      await zip.generateAsync({ type: 'nodebuffer' }),
      ['latex'],
    );
    return sheets[0];
  };
  const edited = await inspect(
    original.replace('<m:t>x=1</m:t>', '<m:t>x=9</m:t>'),
  );
  expect(edited.rows.map((row) => row.values[3])).toEqual(['x=9', 'x=2']);
  expect(edited.rows[0].nativeSourceMatches).toBeUndefined();
  const resaved = await inspect(
    original.replace('<m:t>x=1</m:t>', '<m:t>𝑥=1</m:t>'),
  );
  expect(resaved.rows[0]).toMatchObject({
    values: ['F1', 'First', 'Example one.', 'x=1'],
    nativeSourceMatches: true,
  });
  const moved = await inspect(
    original.replaceAll('<xdr:row>1</xdr:row>', '<xdr:row>2</xdr:row>'),
  );
  expect(moved.rows.map((row) => row.issues?.[0])).toMatchObject([
    { code: 'formulaPosition', cell: 'D2' },
    { code: 'formulaPosition', cell: 'D3' },
  ]);
  const anchor = original.match(
    /<xdr:twoCellAnchor[\s\S]*?<\/xdr:twoCellAnchor>/,
  )![0];
  const copied = await inspect(
    original.replace('</xdr:wsDr>', anchor + '</xdr:wsDr>'),
  );
  expect(copied.rows[0].issues?.[0]).toMatchObject({
    code: 'formulaMultiple',
    cell: 'D2',
  });
  const unsupported = await inspect(
    original.replace(/<m:oMath\b[^>]*>/, '$&<m:unhandled/>'),
  );
  expect(unsupported.rows[0].issues?.[0]).toMatchObject({
    code: 'formulaUnsupported',
    cell: 'D2',
    detail: 'unhandled',
  });
  expect(unsupported.rows[1].values[3]).toBe('x=2');
});

it('keeps legacy formulas importable and exports piecewise functions as native equation arrays', async () => {
  const rows = [
    [
      'F1',
      'Piecewise',
      'Two branches.',
      '\\begin{cases}1 & x\\geq 0\\\\0 & x\\lt 0\\end{cases}',
    ],
    [
      'F2',
      'Array',
      'Different column alignment.',
      '\\begin{array}{rl}x&=y\\end{array}',
    ],
  ];
  const current = await writeTeachingTransferWorkbook([
    { kind: 'latex', rows },
  ]);
  const { sheets } = await readTeachingWorkbookSheets(current, ['latex']);
  expect(sheets[0].rows.map((row) => row.values)).toEqual(rows);
  expect(sheets[0].rows[0].wordMath).toContain('<m:eqArr>');
  expect(sheets[0].rows[1].wordMath).toBeUndefined();
  const legacy = teachingWorkbookSheets([{ kind: 'latex', rows }]);
  const old = await readTeachingWorkbookSheets(legacy, ['latex']);
  expect(old.sheets[0].rows.map((row) => row.values)).toEqual(rows);
  expect(old.sheets[0].rows.every((row) => !row.wordMath)).toBe(true);
});

it('rebuilds an invalid formula before saving, rejects a stale revision and drops stale native data', async () => {
  const { uploads, committed } = workbookFixture();
  const bytes = await writeTeachingTransferWorkbook([
    { kind: 'latex', rows: [['F1', 'One', 'Summary', '$$x^2$$']] },
  ]);
  const { id } = await uploads.start(
    'course',
    'author',
    'edit.xlsx',
    bytes.length,
    ['latex'],
  );
  try {
    await uploads.append('course', 'author', id, 0, bytes);

    await uploads.finish('course', 'author', id);
    for (
      let n = 0;
      n < 80 &&
      (await uploads.status('course', 'author', id)).state === 'reading';
      n++
    )
      await new Promise((resolve) => setTimeout(resolve, 25));
    const initial = (await uploads.status('course', 'author', id)).review!;
    expect(initial.sheets[0].rows[0].status).toBe('invalid');
    const change = {
      kind: 'latex',
      row: 2,
      code: 'F1',
      digest: initial.formulas[0].digest,
      value: 'x^2',
    };
    await expect(
      uploads.review('course', 'other', id, {}, 0, change),
    ).rejects.toThrow();
    const updated = await uploads.review('course', 'author', id, {}, 0, change);
    expect(updated.sheets[0].rows[0].values[3]).toBe('x^2');
    expect(updated.formulas[0].original).toBe('$$x^2$$');
    await expect(
      uploads.review('course', 'author', id, {}, 0, change),
    ).rejects.toThrow();
    const picks = [{ kind: 'latex', row: 2 }];
    await expect(
      uploads.apply('course', 'author', id, picks, false, 0),
    ).rejects.toThrow();
    expect(committed).toHaveLength(0);
    await uploads.apply('course', 'author', id, picks, false, updated.version);
    expect(committed[0].draft.approvedPayload).toMatchObject({ value: 'x^2' });
  } finally {
    await uploads.onModuleDestroy();
  }
});

it('saves table blocks, question purpose and dependencies and downloads the real selection', async () => {
  const { cards, uploads, committed } = workbookFixture();
  try {
    const bytes = await writeTeachingTransferWorkbook([
      {
        kind: 'table',
        rows: [
          [
            'T1',
            'Counts',
            'Birds',
            JSON.stringify({
              v: 1,
              headers: ['Period', 'Hawks'],
              rows: [
                ['01', 0],
                ['02', 3],
              ],
            }),
          ],
        ],
      },
      {
        kind: 'professor_qa',
        rows: [['How many?', '', 'See {{ref:T1}}']],
        purposes: ['Yes'],
      },
      {
        kind: 'misunderstanding',
        rows: [
          ['Wrong count', '', 'Check {{ref:T1}}', '', 'How many?', '', '', ''],
        ],
      },
    ]);
    const { id } = await uploads.start(
      'course',
      'author',
      'table.xlsx',
      bytes.length,
      ['table', 'professor_qa', 'misunderstanding'],
    );
    await uploads.append('course', 'author', id, 0, bytes);

    await uploads.finish('course', 'author', id);
    for (
      let n = 0;
      n < 80 &&
      (await uploads.status('course', 'author', id)).state === 'reading';
      n++
    )
      await new Promise((resolve) => setTimeout(resolve, 25));
    const review = (await uploads.status('course', 'author', id)).review!;
    const picks = review.sheets.flatMap((s) =>
      s.rows.map((r) => ({
        kind: s.kind,
        row: r.row,
        ...('binding' in r && { binding: r.binding }),
      })),
    );
    expect(picks).toHaveLength(3);
    await expect(
      uploads.apply('course', 'author', id, picks, false, 0),
    ).resolves.toEqual({ saved: 3 });
    const [table, qa, issue] = committed;
    expect(qa.draft.approvedPayload.answerMd).toContain('refobj:' + table.id);
    const single = await cards.downloadTeachingWorkbook('course', [
      { kind: 'professor_qa', ids: [qa.id] },
    ]);
    const row = (await readTeachingWorkbookSheets(single.buffer)).sheets[0]
      .rows[0];
    expect(row.socraticOnly).toBe(true);
    expect(row.origin).toContain('dedicated');
    const group = [{ kind: 'misunderstanding', ids: [issue.id] }];
    const plan = await cards.previewDownload('course', group);
    const workbook = await cards.downloadTeachingWorkbook(
      'course',
      group,
      true,
      plan.digest,
    );
    const { sheets } = await readTeachingWorkbookSheets(workbook.buffer);
    expect(sheets.find((s) => s.kind === 'table')?.rows[0].values[3]).toContain(
      '["02",3]',
    );
    const after = await cards.previewTeachingWorkbook('other', sheets, {});
    expect(
      after.sheets.find((s) => s.kind === 'professor_qa')?.rows[0],
    ).toMatchObject({ socraticOnly: true });
  } finally {
    await uploads.onModuleDestroy();
  }
});

it('F04 F05 F07 rechecks a formula concurrently and updates only the formula linked to a test card', async () => {
  const { cards, committed, uploads } = workbookFixture();
  try {
    const bytes = await writeTeachingTransferWorkbook([
      { kind: 'latex', rows: [['F1', 'Square', 'Power', 'x^2']] },
      { kind: 'professor_qa', rows: [['What power?', '', 'Check {{ref:F1}}']] },
      {
        kind: 'misunderstanding',
        rows: [
          ['Wrong power', '', 'See {{ref:F1}}', '', 'What power?', '', '', ''],
        ],
      },
    ]);
    const { sheets } = await readTeachingWorkbookSheets(bytes);
    const initial = await cards.previewTeachingWorkbook('course', sheets);
    const picks = initial.sheets.flatMap((sheet) =>
      sheet.rows.map((row) => ({
        kind: sheet.kind,
        row: row.row,
        binding: 'binding' in row ? row.binding : undefined,
      })),
    );
    await cards.applyTransferWorkbook(
      'course',
      sheets,
      picks,
      false,
      'author',
      initial.stamp,
    );
    const [formula, , issue] = committed;
    Object.assign(issue.draft.approvedPayload, {
      applicationLinks: [
        {
          courseId: 'course',
          lessonId: 'lesson',
          language: 'en',
          questionHash: 'a'.repeat(64),
        },
      ],
    });
    const frozen = structuredClone(committed);
    const upload = await cards.downloadTeachingWorkbook('course', [
      { kind: 'latex', ids: [formula.id] },
    ]);
    const { id } = await uploads.start(
      'course',
      'author',
      'recheck.xlsx',
      upload.buffer.length,
      ['latex'],
    );
    await uploads.append('course', 'author', id, 0, upload.buffer);

    await uploads.finish('course', 'author', id);
    for (
      let i = 0;
      i < 80 &&
      (await uploads.status('course', 'author', id)).state === 'reading';
      i++
    )
      await new Promise((resolve) => setTimeout(resolve, 25));
    const current = (await uploads.status('course', 'author', id)).review!;
    const source = current.formulas[0];
    const patch = {
      kind: 'latex',
      row: source.row,
      code: source.code,
      digest: source.digest,
      value: 'x^3',
    };
    const race = await Promise.allSettled([
      uploads.review('course', 'author', id, {}, 0, patch),
      uploads.review('course', 'author', id, {}, 0, patch),
    ]);
    expect(race.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const review = (await uploads.status('course', 'author', id)).review!;
    expect(review.sheets[0].targets[0].values[3]).toBe('x^2');
    expect(review.sheets[0].rows[0].values[3]).toBe('x^3');
    await uploads.apply(
      'course',
      'author',
      id,
      [{ kind: 'latex', row: 2, id: formula.id, revision: formula.revision }],
      true,
      review.version,
    );
    expect(committed.slice(1)).toEqual(frozen.slice(1));
    expect(frozen[0].draft.approvedPayload).toMatchObject({ value: 'x^2' });
    expect(committed[0].draft.approvedPayload).toMatchObject({ value: 'x^3' });
    expect(referenceWordMath(committed[0].draft)).toBeUndefined();
    const output = await cards.downloadTeachingWorkbook('course', [
      { kind: 'latex', ids: [formula.id] },
    ]);
    expect(
      (await readTeachingWorkbookSheets(output.buffer)).sheets[0].rows[0]
        .values[3],
    ).toBe('x^3');
  } finally {
    await uploads.onModuleDestroy();
  }
});

function workbookFixture(
  onCreate?: (kind: string) => void,
  afterCommit?: () => void,
) {
  const stored = new Map<string, Buffer>();
  const assets = new Map<string, Buffer>();
  const storage = {
    stagingKey: (prefix: string, file: string) => prefix + '/' + file,
    putStaging: (name: string, bytes: Buffer) =>
      Promise.resolve(void stored.set(name, bytes)),
    getStaging: (name: string) => Promise.resolve(stored.get(name)!),
    removeStaging: (name: string) => Promise.resolve(void stored.delete(name)),
    clearStagingPrefix: (prefix: string) =>
      Promise.resolve(
        void [...stored.keys()]
          .filter((name) => name.startsWith(prefix + '/'))
          .forEach((name) => stored.delete(name)),
      ),
  } as unknown as CourseStorageService;
  const files = {
    getImage: (_: string, asset: string) =>
      Promise.resolve(
        assets.has(asset) ? { bytes: assets.get(asset)! } : undefined,
      ),
    stageReleaseImage: (_: string, asset: string, bytes: Buffer) =>
      Promise.resolve(void assets.set(asset, bytes)),
    discardReleaseImage: (_: string, asset: string) =>
      Promise.resolve(void assets.delete(asset)),
  } as unknown as FilesService;
  const stamp = new Date('2026-11-28T02:00:00Z');
  type Card = {
    id: string;
    revision?: number;
    draft: { type: string; approvedPayload: { answerMd?: string } };
    approved: unknown;
  };
  const committed: Card[] = [];
  const transaction = jest.fn(
    async (work: (tx: unknown) => Promise<unknown>) => {
      const data: Card[] = [...committed];
      const tx = {
        $executeRaw: jest.fn(),
        $queryRaw: jest.fn(),
        course: {
          findUnique: () => Promise.resolve({ updatedAt: stamp }),
          findUniqueOrThrow: () =>
            Promise.resolve({ updatedAt: stamp, title: 'Course' }),
        },
        tutorTeachingCard: {
          findMany: ({
            where,
          }: {
            where: {
              deletedAt?: { not: null } | null;
              draft?: unknown;
              id?: { in: string[] };
            };
          }) =>
            Promise.resolve(
              where.deletedAt?.not === null
                ? []
                : where.draft
                  ? data.filter((entry) => entry.draft.type === 'ref_obj')
                  : data.filter(
                      ({ id }) => !where.id || where.id.in.includes(id),
                    ),
            ),
          create: ({ data: entry }: { data: Card }) => {
            onCreate?.(entry.draft.type);
            return Promise.resolve(data.push({ ...entry, revision: 1 }));
          },
          findFirst: ({ where }: { where: { id: string } }) =>
            Promise.resolve(data.find((item) => item.id === where.id)),
          update: ({
            where,
            data: patch,
          }: {
            where: { id: string };
            data: Partial<Card>;
          }) => {
            const index = data.findIndex((item) => item.id === where.id);
            data[index] = {
              ...data[index],
              ...patch,
              revision: data[index].revision! + 1,
            };
            return Promise.resolve(data[index]);
          },
        },
      };
      const result = await work(tx);
      committed.splice(0, committed.length, ...data);
      if (data.length) afterCommit?.();
      return result;
    },
  );
  const cards = new TeachingCardsService(
    { $transaction: transaction } as unknown as PrismaService,
    files,
  );
  // Fixture-only persistence for parser/selection unit cases. Multi-client races
  // and the actual transaction callback are checked against PostgreSQL separately.
  let state: Upload | undefined;
  const parts: Chunk[] = [];
  const ledger = {
    async create(input: UploadStart) {
      state = {
        ...input,
        revision: 0,
        state: 'uploading',
        readAttempts: 0,
        document: null,
        digest: null,
        saved: null,
        signature: null,
        unconfirmed: false,
        issues: null,
      };
    },
    async get(owner: UploadOwner) {
      if (
        !state ||
        state.employeeId !== owner.employeeId ||
        state.courseId !== owner.courseId ||
        state.id !== owner.id
      )
        throw new Error('not found');
      return { ...state };
    },
    async change(s: Upload, u: Update) {
      if (state?.revision !== s.revision) throw changed();
      const next = { ...s, ...u, revision: s.revision + 1 };
      // An indeterminate callback cannot be inferred from the in-memory card mock.
      if (!(u.state === 'saved' && afterCommit)) state = next;
      return next;
    },
    async assertReading() {},
    async claim() {
      if (state?.state !== 'waiting') return;
      state = { ...state, revision: state.revision + 1, state: 'reading' };
      return { ...state };
    },
    async parts() {
      return parts;
    },
    async reserve() {},
    async settle(_s: Upload, c: Chunk, ok: boolean) {
      if (ok) parts.push(c);
    },
    async expired() {
      return [];
    },
  } as unknown as TeachingWorkbookStore;
  const uploads = new TeachingWorkbookUploadService(
    storage,
    files,
    cards,
    ledger,
  );
  return { cards, uploads, committed, stored, assets };
}

it('rechecks session targets, rolls back the last row and can retry a linked workbook', async () => {
  let fail = true;
  const { cards, uploads, committed, stored } = workbookFixture((kind) => {
    if (fail && kind === 'misunderstanding')
      throw new Error('last write failed');
  });
  try {
    const bytes = await writeTeachingTransferWorkbook([
      {
        kind: 'misunderstanding',
        rows: [
          [
            'One token',
            '',
            'See {{ref:F1}}',
            '',
            'What is a token?',
            '',
            '',
            '',
          ],
        ],
      },
      {
        kind: 'professor_qa',
        rows: [['What is a token?', '', 'One unit']],
        purposes: ['Yes'],
      },
      { kind: 'latex', rows: [['F1', 'One', 'A small example', 'x=1']] },
    ]);
    const { id } = await uploads.start(
      'course',
      'author',
      'linked.xlsx',
      bytes.length,
      ['misunderstanding', 'professor_qa', 'latex'],
    );
    await uploads.append('course', 'author', id, 0, bytes);

    await uploads.finish('course', 'author', id);
    for (
      let i = 0;
      i < 60 &&
      (await uploads.status('course', 'author', id)).state === 'reading';
      i++
    )
      await new Promise((resolve) => setTimeout(resolve, 25));
    await expect(uploads.review('course', 'other', id, {})).rejects.toThrow();
    const review = await uploads.review('course', 'author', id, {});
    const picks = review.sheets.flatMap((sheet) =>
      sheet.rows.map((row) => ({
        kind: sheet.kind,
        row: row.row,
        ...('binding' in row && { binding: row.binding }),
      })),
    );
    expect(picks).toHaveLength(3);
    await expect(
      uploads.apply(
        'course',
        'author',
        id,
        picks.filter((p) => p.kind !== 'latex'),
        false,
      ),
    ).rejects.toMatchObject({
      issues: [{ code: 'workbookReferenceSelection' }],
    });
    await expect(
      uploads.apply('course', 'author', id, picks, false),
    ).rejects.toMatchObject({ issues: [{ code: 'workbookSaveFailed' }] });
    expect(committed).toHaveLength(0);
    fail = false;
    await expect(
      uploads.apply('course', 'author', id, picks, false),
    ).resolves.toEqual({ saved: 3 });
    await expect(
      uploads.apply('course', 'author', id, picks, false),
    ).resolves.toEqual({ saved: 3 });
    expect(committed).toHaveLength(3);
    const [formula, question, issue] = committed;
    expect(issue.draft.approvedPayload.answerMd).toContain(
      'refobj:' + formula.id,
    );
    expect(question.draft.approvedPayload).toMatchObject({
      socraticOnly: true,
    });
    const groups = [{ kind: 'misunderstanding', ids: [issue.id] }];
    const plan = await cards.previewDownload('course', groups);
    const downloaded = await cards.downloadTeachingWorkbook(
      'course',
      groups,
      true,
      plan.digest,
    );
    const { sheets } = await readTeachingWorkbookSheets(downloaded.buffer);
    expect(
      sheets.find((s) => s.kind === 'misunderstanding')!.rows[0].values[2],
    ).toContain('{{ref:F1}}');
    expect(
      sheets.find((s) => s.kind === 'professor_qa')!.rows[0].socraticOnly,
    ).toBe(true);
    expect(stored.size).toBe(0);
  } finally {
    await uploads.onModuleDestroy();
  }
});

it('saves both forward links and round-trips a reviewed misunderstanding workbook', async () => {
  const { cards, uploads, committed } = workbookFixture();
  try {
    const sample = await teachingWorkbookExample([
      'misunderstanding',
      'concept',
      'professor_qa',
    ]);
    const { sheets } = await readTeachingWorkbookSheets(sample);
    const linkedReview = await cards.previewTeachingWorkbook('course', sheets);
    const issue = linkedReview.sheets.find(
      (sheet) => sheet.kind === 'misunderstanding',
    )!.rows[0];
    expect(issue).toMatchObject({
      status: 'new',
      requires: [
        { key: 'concept:2', code: 'State' },
        { key: 'professor_qa:2', code: 'How can a state be described?' },
      ],
    });
    const batch = linkedReview.sheets.flatMap((sheet) =>
      sheet.rows.map((r) => ({
        kind: sheet.kind,
        row: r.row,
        binding: 'binding' in r ? r.binding : undefined,
      })),
    );
    await cards.applyTransferWorkbook(
      'course',
      sheets,
      batch,
      false,
      'author',
      linkedReview.stamp,
    );
    expect(committed).toHaveLength(3);
    const savedIssue = committed.find(
      (c) => c.draft.type === 'misunderstanding',
    )!;
    expect(savedIssue.approved).toMatchObject({
      approvedPayload: {
        definitionIds: [committed.find((c) => c.draft.type === 'concept')!.id],
        followUps: [
          {
            cardId: committed.find((c) => c.draft.type === 'professor_qa')!.id,
            depth: 'low',
          },
        ],
      },
    });
    const groups = [{ kind: 'misunderstanding', ids: [savedIssue.id] }];
    const { digest } = await cards.previewDownload('course', groups);
    const full = await cards.downloadTeachingWorkbook(
      'course',
      groups,
      true,
      digest,
    );
    const restored = await readTeachingWorkbookSheets(full.buffer);
    const roundTrip = await cards.previewTeachingWorkbook(
      'course',
      restored.sheets,
    );
    expect(roundTrip.sheets.map((s) => s.rows[0].status)).toEqual([
      'same',
      'same',
      'same',
    ]);
    const renamed = restored.sheets.find((s) => s.kind === 'misunderstanding')!;
    renamed.rows[0].values[0] = 'Renamed state';
    const changed = await cards.previewTeachingWorkbook(
      'course',
      restored.sheets,
    );
    expect(
      changed.sheets.find((s) => s.kind === 'misunderstanding')?.rows[0],
    ).toMatchObject({
      status: 'update',
      targetId: savedIssue.id,
    });
    const update = changed.sheets.find((s) => s.kind === 'misunderstanding')!
      .rows[0];
    await cards.applyTransferWorkbook(
      'course',
      restored.sheets,
      [
        {
          kind: 'misunderstanding',
          row: update.row,
          id: savedIssue.id,
          revision: 1,
          binding: 'binding' in update ? update.binding : undefined,
        },
      ],
      true,
      'author',
      changed.stamp,
    );
    expect(committed.find((c) => c.id === savedIssue.id)).toMatchObject({
      revision: 2,
      draft: { approvedPayload: { misunderstandingName: 'Renamed state' } },
    });
    expect(committed).toHaveLength(3);
    await expect(
      cards.downloadTeachingWorkbook('course', groups, true, digest),
    ).rejects.toThrow('TEACHING_SHEET_CHANGED');
  } finally {
    await uploads.onModuleDestroy();
  }
});

it('previews a mixed workbook, requires the referenced row, and saves in one transaction without resending bytes', async () => {
  const { cards, uploads, committed, stored, assets } = workbookFixture();
  try {
    const bytes = await teachingWorkbookExample([
      'professor_qa',
      'image',
      'latex',
      'book',
    ]);
    expect(() =>
      uploads.start('course', 'author', 'old.docx', 10, ['image']),
    ).toThrow();
    expect(() =>
      uploads.start('course', 'author', 'old.md', 10, ['latex']),
    ).toThrow();
    const upload = await uploads.start(
      'course',
      'author',
      'terms.xlsx',
      bytes.length,
      ['professor_qa', 'image', 'latex', 'book'],
    );
    await uploads.append('course', 'author', upload.id, 0, bytes);
    await expect(
      uploads.append('course', 'author', upload.id, 0, bytes),
    ).resolves.toEqual({ received: 1 });

    await uploads.finish('course', 'author', upload.id);
    for (
      let attempt = 0;
      attempt < 30 &&
      (await uploads.status('course', 'author', upload.id)).state === 'reading';
      attempt++
    )
      await new Promise((resolve) => setTimeout(resolve, 30));
    const status = await uploads.status('course', 'author', upload.id);
    expect(status.state).toBe('ready');
    await expect(
      uploads.status('course', 'other', upload.id),
    ).rejects.toThrow();
    const qa = status.review?.sheets.find(
      (sheet) => sheet.kind === 'professor_qa',
    )?.rows[0];
    expect(qa).toMatchObject({
      status: 'new',
      requires: [
        { key: 'latex:2', code: 'L3-F01' },
        { key: 'image:2', code: 'L3-I01' },
        { key: 'book:2', code: 'BK-01' },
      ],
    });
    const question = {
      kind: 'professor_qa',
      row: 2,
      binding: qa && 'binding' in qa ? qa.binding : undefined,
    };
    const selection = [
      question,
      { kind: 'image', row: 2 },
      { kind: 'latex', row: 2 },
      { kind: 'book', row: 2 },
    ];
    await expect(
      uploads.apply('course', 'author', upload.id, [question], false),
    ).rejects.toMatchObject({
      issues: [{ code: 'workbookReferenceSelection' }],
    });
    await expect(
      uploads.apply('course', 'author', upload.id, selection, true),
    ).rejects.toThrow();
    expect(committed).toHaveLength(0);
    await expect(
      uploads.apply('course', 'author', upload.id, selection, false),
    ).resolves.toEqual({ saved: 4 });
    await expect(
      uploads.apply('course', 'author', upload.id, selection, false),
    ).resolves.toEqual({ saved: 4 });
    const reorderedKeys = selection.map((pick) =>
      Object.fromEntries(Object.entries(pick).reverse()),
    );
    await expect(
      uploads.apply('course', 'author', upload.id, reorderedKeys, false),
    ).resolves.toEqual({ saved: 4 });
    await expect(
      uploads.apply('course', 'author', upload.id, reorderedKeys, true),
    ).rejects.toThrow('TEACHING_SHEET_CHANGED');
    expect(committed.map((row) => row.draft.type)).toEqual([
      'ref_obj',
      'ref_obj',
      'ref_obj',
      'professor_qa',
    ]);
    expect(
      committed.map((row) => referenceWordMath(row.draft)?.xml).filter(Boolean),
    ).toEqual([expect.stringContaining('<m:mr>')]);
    const [image, formula, book, answer] = committed;
    for (const reference of [image, formula, book]) {
      expect(answer.draft.approvedPayload.answerMd).toContain(
        'refobj:' + reference.id,
      );
    }
    expect(book.approved).toMatchObject({
      approvedPayload: {
        code: 'BK-01',
        kind: 'book',
        author: 'Example author',
        value:
          'Start with the chapter on state variables.\n\nThen compare its examples of model assumptions.',
        sourceUrl: 'https://example.com/books/modeling',
      },
    });
    expect(assets.size).toBe(1);
    expect(stored.size).toBe(0);

    const exported = await cards.downloadTeachingWorkbook('course', [
      { kind: 'professor_qa', ids: [answer.id] },
      { kind: 'book', ids: [book.id] },
    ]);
    const reimport = await readTeachingWorkbookSheets(exported.buffer, [
      'professor_qa',
      'book',
    ]);
    const exportedQuestion = reimport.sheets.find(
      (sheet) => sheet.kind === 'professor_qa',
    )!.rows[0];
    expect(exportedQuestion.values[2]).toContain('{{ref:BK-01}}');
    expect(exportedQuestion.dependencies?.get('bk-01')).toMatch(
      /^[a-f0-9]{64}$/,
    );
    const review = await cards.previewTeachingWorkbook(
      'course',
      reimport.sheets,
    );
    expect(review.sheets.map((sheet) => sheet.rows[0].status)).toEqual([
      'same',
      'same',
    ]);
  } finally {
    await uploads.onModuleDestroy();
  }
});

it('keeps committed workbook images when the database acknowledgement is lost and the selection is retried', async () => {
  const { cards, uploads, committed, assets } = workbookFixture(
    undefined,
    () => {
      throw new Error('commit acknowledgement lost');
    },
  );
  try {
    const bytes = await teachingWorkbookExample(['image']);
    const { id } = await uploads.start(
      'course',
      'author',
      'one.xlsx',
      bytes.length,
      ['image'],
    );
    const session = ['course', 'author', id] as const;
    await uploads.append(...session, 0, bytes);

    await uploads.finish(...session);
    for (
      let i = 0;
      i < 60 && (await uploads.status(...session)).state === 'reading';
      i++
    )
      await new Promise((resolve) => setTimeout(resolve, 25));
    expect((await uploads.status(...session)).state).toBe('ready');
    const apply = () =>
      uploads.apply(...session, [{ kind: 'image', row: 2 }], false);
    const first = await apply().catch((error: unknown) => error);
    expect(committed).toHaveLength(1);
    const payload = committed[0].draft.approvedPayload as { value: string };
    const original = assets.get(payload.value);
    expect(original?.length).toBeGreaterThan(0);
    expect(first).toMatchObject({
      issues: [{ code: 'workbookSaveUnconfirmed' }],
    });
    expect((await uploads.status(...session)).saveUnconfirmed).toBe(true);
    expect((await uploads.status(...session)).saved).toBeUndefined();
    jest
      .spyOn(cards, 'applyTransferWorkbook')
      .mockRejectedValueOnce(new Error('retry unavailable'));
    await expect(apply()).rejects.toMatchObject({
      issues: [{ code: 'workbookSaveUnconfirmed' }],
    });
    jest
      .spyOn(cards, 'applyTransferWorkbook')
      .mockRejectedValueOnce(new Error('retry unavailable'));
    await expect(
      uploads.apply(...session, [{ row: 2, kind: 'image' }], false),
    ).rejects.toMatchObject({
      issues: [{ code: 'workbookSaveUnconfirmed' }],
    });
    await expect(apply()).rejects.toThrow('TEACHING_SHEET_CHANGED');
    expect(committed).toHaveLength(1);
    expect(assets.get(payload.value)).toEqual(original);
  } finally {
    await uploads.onModuleDestroy();
  }
});
