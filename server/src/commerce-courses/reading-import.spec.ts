import { BadRequestException } from '@nestjs/common';
import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import { CourseAuthoringService } from './course-authoring.service';
import {
  checkReadingRows,
  missingReadingColumns,
  parseReadingList,
} from './reading-import';
import { readSheetTable } from './sheet-table';

describe('parseReadingList', () => {
  it('reads the rows and upper-cases the type', () => {
    expect(
      parseReadingList([
        {
          id: ' r1 ',
          type: 'book',
          title: ' T ',
          author: 'A',
          whyRecommended: 'W',
        },
        { type: 'Other' },
      ]),
    ).toEqual([
      { id: 'r1', type: 'BOOK', title: 'T', author: 'A', whyRecommended: 'W' },
      {
        id: undefined,
        type: 'OTHER',
        title: '',
        author: '',
        whyRecommended: '',
      },
    ]);
  });

  it('treats a missing list as an empty one', () => {
    expect(parseReadingList(undefined)).toEqual([]);
    expect(parseReadingList(null)).toEqual([]);
  });

  /** What a refused input answers with: the code and details of the 400. */
  function refusal(input: unknown): unknown {
    try {
      parseReadingList(input);
    } catch (error) {
      return error instanceof BadRequestException ? error.getResponse() : error;
    }
    return null;
  }

  it('refuses a type outside the four and says which row', () => {
    expect(refusal([{ type: 'Book' }, { type: 'Podcast' }])).toMatchObject({
      code: 'READING_TYPE_INVALID',
      details: { field: 'readings[1].type', row: 2 },
    });
    expect(refusal([{ title: 'No type' }])).toMatchObject({
      code: 'READING_TYPE_INVALID',
      details: { row: 1 },
    });
  });

  it('refuses input that is not shaped like a list of readings', () => {
    expect(() => parseReadingList('x')).toThrow();
    expect(() => parseReadingList(['x'])).toThrow();
    expect(() => parseReadingList([{ type: 'Book', title: 5 }])).toThrow();
  });
});

const row = (fields: Record<string, string>) => ({
  'Lesson ID': 'L001',
  Type: 'Book',
  Title: 'A title',
  Author: 'An author',
  'Why we recommend it': 'A reason',
  ...fields,
});

describe('missingReadingColumns', () => {
  it('accepts the template columns, in any case, with the short names for the last one', () => {
    expect(
      missingReadingColumns([
        'Course ID',
        'lesson id',
        'Lesson title',
        'TYPE',
        'Title',
        'Author',
        'Why we recommend it',
      ]),
    ).toEqual([]);
    expect(
      missingReadingColumns(['Lesson ID', 'Type', 'Title', 'Author', 'Why']),
    ).toEqual([]);
  });

  it('names every required column that is not there', () => {
    expect(missingReadingColumns(['Lesson ID', 'Type', 'Question'])).toEqual([
      'Title',
      'Author',
      'Why we recommend it',
    ]);
    expect(missingReadingColumns([])).toHaveLength(5);
  });
});

describe('checkReadingRows', () => {
  const lessons = ['L001', 'L002'];

  it('keeps the good rows and says which row is bad and why', () => {
    const check = checkReadingRows(
      [
        row({}),
        row({ Type: 'Podcast' }),
        row({ 'Lesson ID': 'L010' }),
        row({ 'Lesson ID': 'L002', Type: 'paper' }),
      ],
      lessons,
    );
    expect(check.rowsRead).toBe(4);
    expect(
      check.valid.map((item) => [item.row, item.lessonCode, item.type]),
    ).toEqual([
      [2, 'L001', 'BOOK'],
      [5, 'L002', 'PAPER'],
    ]);
    expect(check.errors).toEqual([
      { row: 3, message: 'Row 3 · Type must be Book, Article, Paper or Other' },
      { row: 4, message: "Row 4 · Lesson ID L010 doesn't exist" },
    ]);
  });

  it('reports an empty Lesson ID and a missing type', () => {
    const check = checkReadingRows(
      [row({ 'Lesson ID': '' }), row({ Type: '' })],
      lessons,
    );
    expect(check.errors.map((error) => error.message)).toEqual([
      "Row 2 · Lesson ID (empty) doesn't exist",
      'Row 3 · Type must be Book, Article, Paper or Other',
    ]);
  });

  it('imports a row whose title, author or reason is blank', () => {
    const check = checkReadingRows(
      [row({ Author: '', 'Why we recommend it': '' })],
      lessons,
    );
    expect(check.errors).toEqual([]);
    expect(check.valid[0]).toMatchObject({
      title: 'A title',
      author: '',
      whyRecommended: '',
    });
  });

  it('skips a template row nobody filled in, and does not count it', () => {
    const check = checkReadingRows(
      [
        row({ Type: '', Title: '', Author: '', 'Why we recommend it': '' }),
        row({}),
      ],
      lessons,
    );
    expect(check.rowsRead).toBe(1);
    expect(check.errors).toEqual([]);
    expect(check.valid.map((item) => item.row)).toEqual([3]);
  });

  it('knows a lesson by its code in any case and gives back the course spelling', () => {
    const check = checkReadingRows([row({ 'Lesson ID': 'l002' })], lessons);
    expect(check.valid[0].lessonCode).toBe('L002');
  });
});

describe('reading template workbook', () => {
  it('exports the four supported Type options as a dropdown over clean import rows', async () => {
    const service = new CourseAuthoringService({
      commerceCourse: { findUnique: async () => ({ code: '=C012' }) },
      lesson: { findMany: async () => [{ code: 'L001' }, { code: 'L002' }] },
    } as never, undefined as never, undefined as never);
    const bytes = await service.downloadReadingTemplate('course');
    const zip = await JSZip.loadAsync(bytes);
    const worksheet = await zip.file('xl/worksheets/sheet1.xml')?.async('string');
    expect(worksheet).toMatch(/<dataValidation [^>]*type="list"[^>]*sqref="C2:C1048576"/);
    expect(worksheet).toMatch(/<formula1>(?:"|&quot;)Book,Article,Paper,Other(?:"|&quot;)<\/formula1>/);
    const table = readSheetTable(bytes);
    expect(table.rows).toEqual([
      { 'Course ID': '=C012', 'Lesson ID': 'L001', 'Type': '', 'Title': '', 'Author': '', 'Why we recommend it': '' },
      { 'Course ID': '=C012', 'Lesson ID': 'L002', 'Type': '', 'Title': '', 'Author': '', 'Why we recommend it': '' },
    ]);
    expect(checkReadingRows(table.rows, ['L001', 'L002'])).toEqual({ rowsRead: 0, valid: [], errors: [] });
    expect(XLSX.read(bytes).Sheets.Readings.A2?.f).toBeUndefined();
  });
});

describe('legacy reading file compatibility', () => {
  const header = 'Course ID,Lesson ID,Type,Title,Author,Why we recommend it';
  const lessons = ['L001', 'L002'];
  const check = (file: Buffer) => {
    const table = readSheetTable(file);
    expect(missingReadingColumns(table.headers)).toEqual([]);
    return checkReadingRows(table.rows, lessons);
  };
  const csv = (...lines: string[]) => Buffer.from(lines.join('\r\n'));

  it('keeps CSV and XLSX lesson titles in old files separate from reading titles', () => {
    const old = header.replace('Lesson ID,', 'Lesson ID,Lesson title,');
    const rows = [
      ['C014', 'L001', '', 'Book', 'First', 'A, B', 'Why'],
      ['C014', 'L002', 'Old lesson title', 'Paper', 'Second', 'C', 'Why'],
    ];
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.aoa_to_sheet([old.split(','), ...rows]),
      'Readings',
    );
    const files = [
      csv(
        old,
        'C014,L001,,Book,First,"A, B",Why',
        'C014,L002,Old lesson title,Paper,Second,C,Why',
      ),
      XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer,
    ];
    for (const file of files) {
      const result = check(file);
      expect(result.errors).toEqual([]);
      expect(
        result.valid.map((item) => [item.lessonCode, item.title, item.author]),
      ).toEqual([
        ['L001', 'First', 'A, B'],
        ['L002', 'Second', 'C'],
      ]);
    }
  });
});
