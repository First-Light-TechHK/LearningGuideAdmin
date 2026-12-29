import type { Response } from 'express';
import { readTeachingWorkbookSheets } from './teaching-import-files';
import { DOMParser } from '@xmldom/xmldom';
import JSZip from 'jszip';
import sharp from 'sharp';
import {
  Document,
  HeadingLevel,
  Math as WordMath,
  MathRun,
  Packer,
  Paragraph,
} from 'docx';
import { FilesService } from '../files/files.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { ReleasePackagesService } from './release-packages.service';
import { ReleasesController } from './releases.controller';
import type { ReleasesService } from './releases.service';
import { TeachingCardsService } from './teaching-cards.service';
import {
  readReferenceDocument,
  referenceDocument,
  type ReferenceKind,
} from './teaching-reference-document';

it('keeps a valid Word reference after an object with a misplaced field', async () => {
  const document = await Packer.toBuffer(
    new Document({
      sections: [
        {
          children: [
            new Paragraph({ heading: HeadingLevel.HEADING_3, text: 'L3-F01' }),
            new Paragraph('Name: Broken'),
            new Paragraph('Formula: x+y'),
            new Paragraph({ heading: HeadingLevel.HEADING_3, text: 'L3-F02' }),
            new Paragraph('Name: Sum'),
            new Paragraph('Explanation:'),
            new Paragraph('First paragraph.'),
            new Paragraph('Second paragraph.'),
            new Paragraph('Formula:'),
            new Paragraph({
              children: [new WordMath({ children: [new MathRun('a+b')] })],
            }),
          ],
        },
      ],
    }),
  );
  const rows = await readReferenceDocument(
    await JSZip.loadAsync(document),
    'latex',
  );
  expect(rows).toMatchObject([
    {
      code: 'L3-F01',
      diagnostic: {
        code: 'wordFieldOrder',
        reference: 'L3-F01',
        paragraph: 3,
        expected: 'Explanation',
        field: 'Formula',
      },
    },
    {
      code: 'L3-F02',
      value: 'a+b',
      summary: { en: 'First paragraph.\nSecond paragraph.' },
    },
  ]);
  expect(rows?.[1].diagnostic).toBeUndefined();
});

it('exports a native Word matrix and fraction and keeps the original source until the equation changes', async () => {
  const matrix = '\\begin{bmatrix}\nS(t) \\\\\nT(t)\\end{bmatrix}';
  const rows = [
    ['L3-F01', matrix],
    ['L3-F02', '\\frac{1}{2}'],
  ].map(([code, value]) => ({
    code,
    value,
    kind: 'latex' as const,
    names: { en: 'State', zh: '' },
    summary: { en: 'Explanation.', zh: '' },
  }));
  const zip = await JSZip.loadAsync(await referenceDocument('latex', rows));
  const part = zip.file('word/document.xml')!;
  const xml = await part.async('string');
  expect(xml).toMatch(/<m:m[\s>]/);
  expect(xml).toMatch(/<m:f[\s>]/);
  const document = new DOMParser().parseFromString(xml, 'application/xml');
  const label = Array.from(document.getElementsByTagName('w:r')).find(
    (run) => run.textContent === 'Name:',
  );
  expect(label?.getElementsByTagName('w:b').length).toBe(1);
  const paragraphs = Array.from(document.getElementsByTagName('w:p'));
  const next = paragraphs.findIndex(
    (paragraph) => paragraph.textContent === 'L3-F02',
  );
  expect(paragraphs[next - 1]?.textContent).toBe('');
  const read = () => readReferenceDocument(zip);
  expect((await read())?.map(({ value }) => value)).toEqual([
    matrix,
    '\\frac{1}{2}',
  ]);
  const edited = xml.replace(/<m:t(?: [^>]*)?>2<\/m:t>/, (tag) =>
    tag.replace('>2<', '>3<'),
  );
  expect(edited).not.toEqual(xml);
  zip.file(part.name, edited);
  expect((await read())?.map(({ value }) => value)).toEqual([
    matrix,
    '\\frac{1}{3}',
  ]);
});

it('reads handwritten field labels, multiline explanations and both formula representations', async () => {
  const paragraphs = [
    new Paragraph({ heading: HeadingLevel.HEADING_3, text: 'L3-F01' }),
    new Paragraph('Name: State vector'),
    new Paragraph('Explanation:'),
    new Paragraph('See Formula: below.'),
    new Paragraph(''),
    new Paragraph('The ordering matters.'),
    new Paragraph('Formula:'),
    new Paragraph('\\begin{matrix}a \\\\'),
    new Paragraph('b\\end{matrix}'),
    new Paragraph(''),
    new Paragraph({ heading: HeadingLevel.HEADING_3, text: 'L3-F02' }),
    new Paragraph('Name: Sum'),
    new Paragraph('Explanation: Add the two values.'),
    new Paragraph('Formula:'),
    new Paragraph({
      children: [new WordMath({ children: [new MathRun('a+b')] })],
    }),
  ];
  const doc = await Packer.toBuffer(
    new Document({ sections: [{ children: paragraphs }] }),
  );
  expect(
    await readReferenceDocument(await JSZip.loadAsync(doc), 'latex'),
  ).toMatchObject([
    {
      code: 'L3-F01',
      names: { en: 'State vector' },
      summary: { en: 'See Formula: below.\n\nThe ordering matters.' },
      value: '\\begin{matrix}a \\\\\nb\\end{matrix}',
    },
    { code: 'L3-F02', value: 'a+b' },
  ]);
});

it('keeps paragraph-start labels in styled explanations and reads legacy Word exports', async () => {
  const explanation =
    'First paragraph.\nFormula: this line is explanatory prose.';
  const modern = await referenceDocument('latex', [
    {
      kind: 'latex',
      code: 'L3-F01',
      names: { en: 'State', zh: '' },
      summary: { en: explanation, zh: '' },
      value: 'x+y',
    },
  ]);
  expect(
    await readReferenceDocument(await JSZip.loadAsync(modern)),
  ).toMatchObject([{ summary: { en: explanation }, value: 'x+y' }]);
  const legacy = await Packer.toBuffer(
    new Document({
      sections: [
        {
          children: [
            new Paragraph({
              style: 'TeachingReferenceFile',
              text: 'Formula references',
            }),
            new Paragraph({ heading: HeadingLevel.HEADING_3, text: 'L3-F01' }),
            new Paragraph('English name: State'),
            new Paragraph('Chinese name: 状态'),
            new Paragraph('English summary: A legacy explanation.'),
            new Paragraph('LaTeX: x+y'),
          ],
        },
      ],
    }),
  );
  expect(
    await readReferenceDocument(await JSZip.loadAsync(legacy)),
  ).toMatchObject([
    {
      code: 'L3-F01',
      names: { en: 'State', zh: '状态' },
      summary: { en: 'A legacy explanation.' },
      value: 'x+y',
    },
  ]);
});

it('reads Word-native summation, function limits, bars and aligned equations after labels lose their style', async () => {
  const source = await referenceDocument('latex', [
    savedFormula('L3-F01'),
    savedFormula('L3-F02'),
    savedFormula('L3-F03'),
  ]);
  const zip = await JSZip.loadAsync(source);
  const part = zip.file('word/document.xml')!;
  const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
  const math = (markup: string) =>
    `<m:oMathPara><m:oMathParaPr><m:jc m:val="centerGroup"/></m:oMathParaPr><m:oMath>${markup}</m:oMath></m:oMathPara>`;
  const replacements = [
    math(
      `<m:nary><m:naryPr><m:chr m:val="∑"/><m:limLoc m:val="undOvr"/></m:naryPr><m:sub>${run('i=1')}</m:sub><m:sup>${run('N')}</m:sup><m:e><m:acc><m:accPr><m:chr m:val="&#x0305;"/></m:accPr><m:e>${run('x')}</m:e></m:acc></m:e></m:nary>`,
    ),
    math(
      `<m:func><m:fName><m:limLow><m:e>${run('lim')}</m:e><m:lim>${run('x→0')}</m:lim></m:limLow></m:fName><m:e><m:func><m:fName>${run('sin')}</m:fName><m:e>${run('x')}</m:e></m:func></m:e></m:func>`,
    ),
    math(
      `<m:eqArr><m:e>${run('a')}${run('&amp;=b')}</m:e><m:e>${run('c&amp;=d')}</m:e></m:eqArr>`,
    ),
  ];
  let index = 0;
  const body = (await part.async('string'))
    .replace(/<m:oMath>.*?<\/m:oMath>/g, () => replacements[index++])
    .replace(/<w:p(?: [^>]*)?>[\s\S]*?<\/w:p>/g, (paragraph) =>
      paragraph.includes('>Formula:</w:t>')
        ? paragraph.replace(
            '<w:pPr><w:pStyle w:val="TeachingReferenceField"/></w:pPr>',
            '',
          )
        : paragraph,
    );
  expect(index).toBe(3);
  expect(body.match(/w:val="TeachingReferenceField"/g)).toHaveLength(6);
  zip.file(part.name, body);
  const imported = await readReferenceDocument(zip, 'latex');
  expect(imported?.map((row) => [row.value, row.diagnostic])).toEqual([
    ['\\sum\\limits_{i=1}^{N} \\overline{x}', undefined],
    ['\\lim\\limits_{x\\to 0} \\sin x', undefined],
    ['\\begin{aligned}a&=b \\\\ c&=d\\end{aligned}', undefined],
  ]);
  expect(imported?.every((row) => row.wordMath?.includes('centerGroup'))).toBe(
    true,
  );
  const output = await JSZip.loadAsync(
    await referenceDocument('latex', imported!),
  );
  expect(
    (await readReferenceDocument(output, 'latex'))?.map((row) => [
      row.value,
      row.wordMath,
    ]),
  ).toEqual(imported?.map((row) => [row.value, row.wordMath]));
});

function savedFormula(code: string, value = 'x+y') {
  return {
    kind: 'latex' as const,
    code,
    value,
    names: { en: 'Formula', zh: '' },
    summary: { en: 'Explanation for the formula.', zh: '' },
  };
}

it('retains the original LaTeX across equivalent Word run changes and preserves an exact fallback source', async () => {
  const source = ['  \\frac{x+y}{2}  ', '\\tag{4}x + 1\n  + z  '];
  const zip = await JSZip.loadAsync(
    await referenceDocument(
      'latex',
      source.map((value, index) => savedFormula(`L3-F0${index + 1}`, value)),
    ),
  );
  const part = zip.file('word/document.xml')!;
  const body = await part.async('string');
  const resaved = body.replace(
    /<m:t(?: [^>]*)?>x\+y<\/m:t>/,
    '<m:t>x</m:t></m:r><m:r><m:t>+y</m:t>',
  );
  expect(resaved).not.toBe(body);
  expect(resaved).toContain('TeachingReferenceLatexSource');
  zip.file(part.name, resaved);
  expect(
    (await readReferenceDocument(zip, 'latex'))?.map((row) => row.value),
  ).toEqual(source);
});

it('offers a valid PNG when the original WebP is missing and keeps a second image available', async () => {
  const image = sharp({
    create: { width: 4, height: 4, channels: 3, background: 'red' },
  });
  const [webp, png] = await Promise.all([
    image.clone().webp().toBuffer(),
    image.clone().png().toBuffer(),
  ]);
  const original = await referenceDocument('image', [
    { ...savedFormula('L3-I01', 'drawing.webp'), kind: 'image', bytes: webp },
    { ...savedFormula('L3-I02', 'drawing.png'), kind: 'image', bytes: png },
  ]);
  const zip = await JSZip.loadAsync(original);
  expect(
    (await readReferenceDocument(zip, 'image'))?.map((row) => row.bytes),
  ).toEqual([webp, png]);
  zip.remove('customXml/teaching-images.xml');
  const staged = new Map<string, Buffer>();
  const files = new FilesService(
    {
      putMedia: (key: string, bytes: Buffer) =>
        Promise.resolve(staged.set(key, bytes)),
    } as never,
    {
      course: { findUniqueOrThrow: () => Promise.resolve({ id: 'course' }) },
      $executeRaw: () => Promise.resolve(1),
      $transaction: (run: (tx: unknown) => Promise<unknown>) => run({
        knowledgeImageAsset: { create: () => Promise.resolve({}) },
        $executeRaw: () => Promise.resolve(1),
      }),
    } as never,
  );
  const buffer = await zip.generateAsync({ type: 'nodebuffer' });
  const result = await files.previewReferenceDocument(
    { buffer, originalname: 'images.docx' } as Express.Multer.File,
    'course',
    'image',
    'editor',
  );
  expect(result.rows).toMatchObject([
    {
      code: 'L3-I01',
      warning: { code: 'wordOriginalImageMissing', paragraph: 6 },
      value: expect.stringMatching(/\.png$/) as unknown,
    },
    { code: 'L3-I02', value: expect.stringMatching(/\.png$/) as unknown },
  ]);
  expect(staged.size).toBe(2);
});

it('locates linked and oversized images by object while keeping embedded images available', async () => {
  const images = await Promise.all(
    ['red', 'blue', 'gold'].map((background) =>
      sharp({
        create: { width: 4, height: 4, channels: 3, background },
      })
        .png()
        .toBuffer(),
    ),
  );
  const zip = await JSZip.loadAsync(
    await referenceDocument(
      'image',
      images.map((bytes, index) => ({
        ...savedFormula('L3-I0' + (index + 1), 'image.png'),
        kind: 'image',
        bytes,
      })),
    ),
  );
  const part = zip.file('word/document.xml')!;
  const xml = await part.async('string');
  const ids = [...xml.matchAll(/r:embed="([^"]+)"/g)].map(([, id]) => id);
  expect(ids).toHaveLength(3);
  zip.file(part.name, xml.replace(`r:embed="${ids[0]}"`, `r:link="${ids[0]}"`));
  const rel = new DOMParser().parseFromString(
    await zip.file('word/_rels/document.xml.rels')!.async('string'),
    'application/xml',
  );
  const all = Array.from(rel.getElementsByTagName('Relationship'));
  const oversized = all
    .find((item) => item.getAttribute('Id') === ids[1])
    ?.getAttribute('Target');
  expect(oversized).toMatch(/^media\//);
  zip.file('word/' + oversized, Buffer.alloc(8 * 1024 * 1024 + 1));
  const result = await readReferenceDocument(zip, 'image');
  expect(result).toMatchObject([
    { code: 'L3-I01', diagnostic: { code: 'wordImageLinked', paragraph: 6 } },
    { code: 'L3-I02', diagnostic: { code: 'wordImageSize', limit: 8 } },
    { code: 'L3-I03', bytes: images[2] },
  ]);
});

function savedCard(kind: ReferenceKind, code: string, value: string) {
  return {
    id: code,
    draft: {
      type: 'ref_obj',
      approvedPayload: {
        code,
        refObjects: [{ id: code, kind, label: code, value, requires: [] }],
      },
      bilingual: {
        conceptLabel: { en: code, zh: '' },
        summary: { en: 'Teaching reference', zh: '' },
      },
    },
  };
}

it('exports the selected workspace references and keeps image bytes on re-import', async () => {
  const asset = '94b987df-f70c-4595-aa41-c47b17d3f395.png';
  const bytes = await sharp({
    create: { width: 2, height: 2, channels: 3, background: 'red' },
  })
    .png()
    .toBuffer();
  const getImage = jest.fn().mockResolvedValue({ bytes });
  const files = {
    getImage,
    fitsReferenceDocument: jest.fn().mockResolvedValue(true),
  } as unknown as FilesService;
  const formulas = Array.from({ length: 500 }, (_, i) =>
    savedCard('latex', 'f' + i, 'x+y'),
  );
  const entries = [...formulas, savedCard('image', 'i01', asset)];
  const findMany = jest.fn(({ where }: { where: { id?: { in: string[] } } }) =>
    where.id ? entries.filter(({ id }) => where.id?.in.includes(id)) : [],
  );
  const tx = {
    course: {
      findUnique: jest.fn().mockResolvedValue({ editingReleaseId: null }),
      findUniqueOrThrow: jest.fn().mockResolvedValue({ title: 'Course' }),
    },
    tutorTeachingCard: { findMany },
  };
  const service = new TeachingCardsService(
    {
      $transaction: (run: (client: typeof tx) => unknown) => run(tx),
    } as unknown as PrismaService,
    files,
  );
  const controller = new ReleasesController(
    {} as ReleasesService,
    service,
    {} as ReleasePackagesService,
    files,
  );

  const setHeader = jest.fn();
  const send = jest.fn<void, [Buffer]>();
  const type = jest.fn().mockReturnValue({ send });
  await controller.downloadCurrentTeaching(
    'course',
    'workbook',
    'zh-CN',
    undefined,
    [
      { kind: 'image', ids: ['i01'] },
      { kind: 'latex', ids: formulas.map(({ id }) => id) },
    ],
    { setHeader, type } as unknown as Response,
  );
  expect(setHeader).toHaveBeenCalledWith(
    'Content-Disposition',
    "attachment; filename*=UTF-8''" +
      encodeURIComponent('Course_Teaching Entries.xlsx'),
  );
  expect(type).toHaveBeenCalledWith(
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  );
  const { sheets } = await readTeachingWorkbookSheets(send.mock.calls[0][0]);
  const formulasOut = sheets.find((sheet) => sheet.kind === 'latex')?.rows;
  expect(formulasOut).toHaveLength(500);
  expect(formulasOut?.at(-1)?.values).toEqual([
    'f499',
    'f499',
    'Teaching reference',
    'x+y',
  ]);
  const imagesOut = sheets.find((sheet) => sheet.kind === 'image')?.rows;
  expect(
    imagesOut?.map(({ values, image }) => [values[0], image?.bytes]),
  ).toEqual([['i01', bytes]]);
  expect(getImage).toHaveBeenCalledTimes(1);
  expect(getImage).toHaveBeenCalledWith('course', asset);
  await expect(
    service.download(
      'course',
      'image',
      Array.from({ length: 301 }, (_, i) => 'i' + i),
      false,
    ),
  ).rejects.toMatchObject({ status: 413 });
  expect(findMany).toHaveBeenCalledTimes(2);
});
