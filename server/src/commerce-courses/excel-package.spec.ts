import { previewTextThroughPoint } from './text-structure';
import { validateCourseContent } from './package-validate';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import {
  buildPackageFromRawZip,
  templateSeconds,
  toSeconds,
} from './excel-package';
import type { PackageManifest } from './contracts/manifest';

describe('Excel time values', () => {
  it('accepts scalar times without stringifying object cells', () => {
    expect(toSeconds('01:02:03')).toBe(3723);
    expect(toSeconds(0.5)).toBe(43200);
    for (const value of [
      null,
      undefined,
      {},
      [],
      { toString: () => '01:00' },
    ]) {
      expect(toSeconds(value)).toBeNull();
    }
  });
});

/**
 * 构造一个最小的「新版双语模板」工作簿（Checklist + Course info + Lessons）。
 * 只覆盖 buildPackageFromRawZip 判定新版模板所需的字段。
 */
function newTemplateWorkbook(courseId: string, languages = 'English'): Buffer {
  const wb = XLSX.utils.book_new();
  const checklist: unknown[][] = [
    ['Course title', 'Modeling life'],
    ['Course ID', courseId],
    ['Learning language', languages],
    ['Study mode', 'Both'],
    ['Number of lessons', 1],
  ];
  const courseInfo: unknown[][] = [
    ['Category', 'Science', '科学'],
    ['Course title', 'Modeling life', '建模人生'],
    ['Short description', 'desc', '简述'],
    ['Overview', 'overview', '概述'],
    ["What you'll learn"],
    [1, 'learn a', '学 a'],
    ['This course provides'],
    [1, 'preset', 'provide a', '提供 a'],
  ];
  const lessons: unknown[][] = [
    ['Lesson', '1'],
    ['Lesson ID', 'L001'],
    ['Lesson title (EN)', 'Lesson one'],
    ['Lesson title (中文)', '第一课'],
    ['Lesson description (EN)', 'desc'],
    [
      '#',
      'Text mode title – EN',
      'Text mode title – 中文',
      'Video mode title – EN',
      'Video mode title – 中文',
      'Video start – EN',
      'Video start – 中文',
    ],
    [1, 'text lp', '文本学习点', 'video lp', '视频学习点', '0:00', '0:00'],
  ];
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.aoa_to_sheet(checklist),
    'Checklist',
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.aoa_to_sheet(courseInfo),
    'Course info',
  );
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(lessons), 'Lessons');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

async function zipWithXlsx(xlsx: Buffer): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('Course_Content_Template_modeling_life.xlsx', xlsx);
  return zip.generateAsync({ type: 'nodebuffer' });
}

describe('course ZIP lesson references', () => {
  async function convert(name: string, rows: unknown[][], language = 'English') {
    const workbook = XLSX.read(newTemplateWorkbook('S001'), { type: 'buffer' });
    workbook.Sheets.Checklist.B3 = { t: 's', v: language };
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), name);
    const raw = await zipWithXlsx(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer);
    const result = await buildPackageFromRawZip(raw, { courseCode: 'TEMP001' });
    const zip = await JSZip.loadAsync(result.bytes);
    const manifest = JSON.parse(await zip.file('manifest.json')!.async('string')) as PackageManifest;
    return manifest.course.lessons[0];
  }

  it('imports the customer Lesson-only layout and preserves all reading columns', async () => {
    const lesson = await convert('Reading list', [
      ['Reading list'],
      ['Lesson', 'Type', 'Title', 'Author', 'Why we recommend it'],
      ['Lesson 1', 'Book', 'A', 'B', 'C'],
      ['Lesson 1', 'Paper', 'D', 'E', 'F'],
    ]);
    expect(lesson.recommendedReading?.['en-GB']).toEqual([
      { type: 'BOOK', title: 'A', author: 'B', why: 'C' },
      { type: 'PAPER', title: 'D', author: 'E', why: 'F' },
    ]);
  });

  it('matches course and lesson independently, without shifting columns', async () => {
    const lesson = await convert('Reading list', [
      ['Course ID', 'Lesson ID', 'Lesson', 'Type', 'Title', 'Author', 'Why'],
      [' s001 ', 'l001', 'Lesson 1', 'Paper', 'Paper A', 'Author', 'Why'],
    ]);
    expect(lesson.recommendedReading?.['en-GB']).toMatchObject([{ type: 'PAPER', title: 'Paper A' }]);
  });

  it.each([
    ['E001', 'L001', 'Lesson 1', 'Valid', 'E001'],
    ['S001', 'L999', 'Lesson 1', 'Valid', 'L999'],
    ['S001', 'L001', 'Lesson 2', 'Valid', 'Lesson 2'],
    ['S001', '', '', 'Valid', 'Lesson'],
    ['S001', 'L001', 'Lesson 1', '', 'Title'],
  ])(
    'rejects an unsafe row (%s, %s, %s, %s) instead of losing it',
    async (course, id, label, title, problem) => {
      await expect(
        convert('Reading list', [
          [
            'Course ID',
            'Lesson ID',
            'Lesson',
            'Type',
            'Title',
            'Author',
            'Why',
          ],
          ['S001', 'L001', 'Lesson 1', 'Book', 'OK', 'Smith', 'Intro'],
          [],
          [course, id, label, 'Book', title, 'Jones', 'Intro'],
        ]),
      ).rejects.toThrow(new RegExp('Reading list.*4.*' + problem));
    },
  );

  it.each(['Order', 'Question order', '#', ''])(
    'keeps the shipped questions and answers when the order heading is "%s"',
    async (heading) => {
      const workbook = XLSX.readFile(
        resolve(
          __dirname,
          '../../../docs/Course_Content_Template_modeling_life.xlsx',
        ),
      );
      const sheet = workbook.Sheets['Knowledge test'];
      sheet.C3 = { t: 's', v: heading };
      const input = await zipWithXlsx(
        XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer,
      );
      const { course } = await readManifest(
        (await buildPackageFromRawZip(input)).bytes,
      );
      const source = XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1 });
      for (const lesson of course.lessons) {
        const expected = source
          .filter((row) => row[0] === lesson.code && row[3])
          .map((row) => ({
            question: row[3].trim(),
            referenceAnswer: row[4].trim(),
          }));
        expect(expected.length).toBeGreaterThan(0);
        expect(lesson.knowledgeTest?.questions).toMatchObject(expected);
      }
    },
  );

  it.each(['Knowledge test', 'Application test'])(
    'matches reordered %s columns without an order column and pairs each language with its own answer',
    async (name) => {
      const lesson = await convert(
        name,
        [
          [
            'Lesson',
            'Reference answer (中文)',
            'Question (中文)',
            'Reference answer (EN)',
            'Question (EN)',
          ],
          [
            'Lesson 1',
            '中文答案',
            '中文题',
            'English answer',
            'English question',
          ],
        ],
        'Both',
      );
      const primary =
        name === 'Knowledge test'
          ? lesson.knowledgeTest
          : lesson.applicationTest;
      expect(primary?.questions).toMatchObject([
        { question: 'English question', referenceAnswer: 'English answer' },
      ]);
      if (name === 'Application test') {
        expect(
          lesson.understandingByLanguage?.['zh-CN'].applicationTest?.questions,
        ).toMatchObject([{ question: '中文题', referenceAnswer: '中文答案' }]);
      }
    },
  );

  it.each(['', '#', 'Question order'])(
    'keeps legacy headings and ignores prefilled rows with just "%s"',
    async (heading) => {
      const lesson = await convert('Knowledge test', [
        ['Lesson ID', heading, 'Question', 'Reference answer'],
        ['L001', 1, 'What?', 'Why.'],
        ['L001', 2, '', ''],
      ]);
      expect(lesson.knowledgeTest?.questions).toMatchObject([
        { question: 'What?', referenceAnswer: 'Why.' },
      ]);
    },
  );

  it('uses the course language for unqualified application headings on a Chinese course', async () => {
    const lesson = await convert(
      'Application test',
      [
        ['Lesson', 'Assessment criteria', 'Reference answer', 'Question'],
        ['Lesson 1', '评估标准', '答案', '题目'],
      ],
      'Chinese',
    );
    expect(lesson.applicationTest).toMatchObject({
      questions: [
        {
          question: '题目',
          referenceAnswer: '答案',
          gradingPolicy: 'per-question-v1',
          assessmentCriteria: '评估标准',
        },
      ],
    });
  });

  it('binds question overrides to the resolved lesson, locale and ID in a reordered application sheet', async () => {
    const lesson = await convert(
      'Application test',
      [
        ['Application questions'],
        [
          'Question criteria (中文)',
          'Lesson',
          'Question ID',
          'Question (EN)',
          'Question (中文)',
          'Use default (EN)',
          'Question order',
          'Reference answer (EN)',
          'Reference answer (中文)',
          'Use default (中文)',
        ],
        [
          '标准乙',
          'Lesson 1',
          'b',
          'B',
          '乙',
          'Yes',
          2,
          'B answer',
          '答案乙',
          '否',
        ],
        ['', 'Lesson 1', 'a', 'A', '甲', 'Yes', 1, 'A answer', '答案甲', '是'],
      ],
      'Both',
    );
    expect(lesson.applicationTest?.questions).toEqual([
      {
        id: 'a',
        question: 'A',
        referenceAnswer: 'A answer',
        gradingPolicy: 'per-question-v1',
      },
      {
        id: 'b',
        question: 'B',
        referenceAnswer: 'B answer',
        gradingPolicy: 'per-question-v1',
      },
    ]);
    expect(
      lesson.understandingByLanguage?.['zh-CN'].applicationTest?.questions,
    ).toEqual([
      {
        id: 'a',
        question: '甲',
        referenceAnswer: '答案甲',
        gradingPolicy: 'per-question-v1',
      },
      {
        id: 'b',
        question: '乙',
        referenceAnswer: '答案乙',
        assessmentCriteria: '标准乙',
        gradingPolicy: 'per-question-v1',
      },
    ]);
  });

  it('refuses an unpaired answer on the original sheet row', async () => {
    await expect(
      convert('Knowledge test', [
        [
          'Lesson',
          'Question (EN)',
          'Reference answer (EN)',
          'Question (中文)',
          'Reference answer (中文)',
        ],
        ['Lesson 1', 'OK', 'Yes', '', ''],
        [],
        ['Lesson 1', 'Another', '', '', '孤立答案'],
      ]),
    ).rejects.toThrow(/Knowledge test.*4.*Reference answer/);
  });

  it('refuses a heading that cannot be matched to either language', async () => {
    await expect(
      convert('Application test', [
        ['Lesson', 'Question (EN)', 'Reference answer (DE)'],
        ['Lesson 1', 'English question', 'German answer'],
      ]),
    ).rejects.toThrow(/Application test.*1.*Reference answer/);
  });

  it('never fills an empty English answer with the translated answer', async () => {
    const lesson = await convert('Knowledge test', [
      [
        'Lesson',
        'Question (EN)',
        'Reference answer (EN)',
        'Question (中文)',
        'Reference answer (中文)',
      ],
      ['Lesson 1', 'Question one', '', '中文题一', '中文答案一'],
      ['Lesson 1', '', '', '中文题二', '中文答案二'],
    ]);
    expect(lesson.knowledgeTest?.questions).toEqual([
      { code: 'K-1-1', question: 'Question one' },
      { code: 'K-1-2', question: '中文题二', referenceAnswer: '中文答案二' },
    ]);
  });

  it.each([
    ['Knowledge test', 'Question (EN)', 'Question (English)'],
    ['Application test', 'Reference answer', 'Reference answer (EN)'],
    ['Application test', 'Question (中文)', 'Question (zh-CN)'],
  ])(
    'rejects ambiguous %s headers instead of shifting content',
    async (name, first, second) => {
      await expect(
        convert(name, [
          [name],
          ['Lesson', first, second],
          ['Lesson 1', 'Left', 'Right'],
        ]),
      ).rejects.toThrow(new RegExp(name + '.*2.*重复'));
    },
  );

  it.each(['Knowledge test', 'Application test'])(
    'does not drop a wrong reference on %s',
    async (name) => {
      await expect(
        convert(name, [
          ['Lesson ID', 'Lesson', 'Question (EN)', 'Reference answer (EN)'],
          ['L999', 'Lesson 1', 'Q', 'A'],
        ]),
      ).rejects.toThrow(/2.*L999/);
    },
  );
});

describe('buildPackageFromRawZip (new bilingual template)', () => {
  it('preserves question IDs, order and overrides and flags conflicting legacy criteria', async () => {
    const workbook = XLSX.read(newTemplateWorkbook('SCI001'), {
      type: 'buffer',
    });
    const rows = [
      [
        'Lesson ID',
        '',
        'Question',
        'Answer',
        '',
        '',
        'Assessment criteria',
        '',
        'Question ID',
        'Question order',
        'Question criteria (EN)',
      ],
      ['L001', '', 'Same', '30%', '', '', 'Shared', '', 'b', '2', 'Three'],
      ['L001', '', 'Same', '70%', '', '', 'Shared', '', 'a', '1', 'Seven'],
    ];
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.aoa_to_sheet(rows),
      'Application test',
    );
    const build = async () =>
      buildPackageFromRawZip(
        await zipWithXlsx(
          XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer,
        ),
      );
    const { course } = await readManifest((await build()).bytes);
    expect(course.lessons[0].applicationTest).not.toHaveProperty(
      'assessmentCriteria',
    );
    expect(course.lessons[0].applicationTest).toMatchObject({
      questions: [
        {
          id: 'a',
          referenceAnswer: '70%',
          assessmentCriteria: 'Seven',
          gradingPolicy: 'per-question-v1',
        },
        {
          id: 'b',
          referenceAnswer: '30%',
          assessmentCriteria: 'Three',
          gradingPolicy: 'per-question-v1',
        },
      ],
    });
    rows[2][6] = 'Conflicting';
    workbook.Sheets['Application test'] = XLSX.utils.aoa_to_sheet(rows);
    await expect(build()).rejects.toThrow('row 3');
  });

  it('resolves bilingual marking by header without treating the new ID and order columns as old criteria', async () => {
    const wb = XLSX.read(newTemplateWorkbook('SCI001', 'English & Chinese'), {
      type: 'buffer',
    });
    const rows = [
      [
        'Lesson ID',
        '',
        'Question (EN)',
        'Answer (EN)',
        'Question (ZH)',
        'Answer (ZH)',
        'Question ID',
        'Question order',
        'Marking criteria (ZH)',
        'Marking criteria (EN)',
      ],
      ['L001', '', 'First', 'A', '甲', '一', 'q1', '1', '', 'Explain\nCheck'],
      ['L001', '', 'Second', 'B', '乙', '二', 'q2', '2', '说明依据', ''],
    ];
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet(rows),
      'Application test',
    );
    const build = async () =>
      buildPackageFromRawZip(
        await zipWithXlsx(
          XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer,
        ),
      );
    const lesson = (await readManifest((await build()).bytes)).course
      .lessons[0];
    expect(lesson.applicationTest?.questions).toEqual([
      {
        id: 'q1',
        question: 'First',
        referenceAnswer: 'A',
        gradingPolicy: 'per-question-v1',
        assessmentCriteria: 'Explain\nCheck',
      },
      {
        id: 'q2',
        question: 'Second',
        referenceAnswer: 'B',
        gradingPolicy: 'per-question-v1',
      },
    ]);
    expect(
      lesson.understandingByLanguage?.['zh-CN']?.applicationTest?.questions,
    ).toEqual([
      {
        id: 'q1',
        question: '甲',
        referenceAnswer: '一',
        gradingPolicy: 'per-question-v1',
      },
      {
        id: 'q2',
        question: '乙',
        referenceAnswer: '二',
        gradingPolicy: 'per-question-v1',
        assessmentCriteria: '说明依据',
      },
    ]);
    const ambiguous = rows.map((row) => row.slice(0, 9));
    ambiguous[0][8] = 'Marking criteria';
    wb.Sheets['Application test'] = XLSX.utils.aoa_to_sheet(ambiguous);
    await expect(build()).rejects.toThrow('row 3');
    rows[2][8] = '1.';
    wb.Sheets['Application test'] = XLSX.utils.aoa_to_sheet(rows);
    await expect(build()).rejects.toThrow('row 3');
    rows[0].push('Use default (EN)');
    wb.Sheets['Application test'] = XLSX.utils.aoa_to_sheet(rows);
    await expect(build()).rejects.toThrow(
      /Application test.*1.*Do not combine Marking criteria/,
    );
  });

  it('flattens old bilingual shared cells separately for each language', async () => {
    const wb = XLSX.read(newTemplateWorkbook('SCI001', 'Both'), {
      type: 'buffer',
    });
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([
        [
          'Lesson ID',
          '',
          'Question (EN)',
          'Answer (EN)',
          'Question (ZH)',
          'Answer (ZH)',
          '',
          '',
          'Question ID',
        ],
        [
          'L001',
          '',
          'Explain',
          'A',
          '分析',
          '一',
          'Show work',
          '写出过程',
          'q1',
        ],
      ]),
      'Application test',
    );
    const built = await buildPackageFromRawZip(
      await zipWithXlsx(
        XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer,
      ),
    );
    const lesson = (await readManifest(built.bytes)).course.lessons[0];
    expect(lesson.applicationTest?.questions?.[0].assessmentCriteria).toBe(
      'Show work',
    );
    expect(
      lesson.understandingByLanguage?.['zh-CN']?.applicationTest?.questions?.[0]
        .assessmentCriteria,
    ).toBe('写出过程');
  });

  it('uses the Course ID from the Excel Checklist over the TEMP fallback', async () => {
    const bytes = await zipWithXlsx(newTemplateWorkbook('SCI001'));
    const built = await buildPackageFromRawZip(bytes, {
      courseCode: 'TEMP002',
    });
    // 回归：曾错误地用兜底编号 TEMP002 覆盖了 Excel 里的真实 Course ID SCI001。
    expect(built.courseCode).toBe('SCI001');
  });

  it('falls back to the provided code when the template has no Course ID', async () => {
    const bytes = await zipWithXlsx(newTemplateWorkbook(''));
    const built = await buildPackageFromRawZip(bytes, {
      courseCode: 'TEMP007',
    });
    expect(built.courseCode).toBe('TEMP007');
  });
});

describe('template mm:ss time columns', () => {
  it('reads Excel h:mm times and "hh:mm:00" text as mm:ss', () => {
    // Excel 把手输的 09:47 存成 09:47:00（一天的 0.4076）。
    expect(templateSeconds(9 / 24 + 47 / 1440)).toBe(9 * 60 + 47);
    expect(templateSeconds('09:47:00')).toBe(9 * 60 + 47);
    expect(templateSeconds('00:10:00')).toBe(10);
    expect(templateSeconds('20:04:00')).toBe(20 * 60 + 4);
  });

  it('keeps mm:ss text and real hh:mm:ss text as written', () => {
    expect(templateSeconds('06:52')).toBe(6 * 60 + 52);
    expect(templateSeconds('00:37')).toBe(37);
    expect(templateSeconds('01:02:03')).toBe(3723);
    expect(templateSeconds('')).toBeNull();
  });
});

/** 只含 mvhd 头的假 MP4：mp4DurationSeconds 只读 timescale 与 duration。 */
function fakeMp4(seconds: number): Buffer {
  const header = Buffer.alloc(20);
  header.writeUInt32BE(1000, 12);
  header.writeUInt32BE(seconds * 1000, 16);
  return Buffer.concat([Buffer.from('mvhd'), header]);
}

function timedWorkbook(
  starts: unknown[],
  trigger: unknown,
  readingType: string,
  secondTrigger?: string,
): Buffer {
  const wb = XLSX.utils.book_new();
  const sheet = (rows: unknown[][], name: string) =>
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), name);
  sheet(
    [
      ['Course ID', 'C001'],
      ['Learning language', 'English'],
      ['Study mode', 'Video'],
    ],
    'Checklist',
  );
  sheet(
    [
      ['Category', 'Science'],
      ['Course title', 'Modeling life'],
    ],
    'Course info',
  );
  sheet(
    [
      ['Lesson', 'Lesson 1'],
      ['Lesson ID', 'L001'],
      ['Lesson title (EN)', 'Lesson one'],
      ['#', 'Text mode title – EN'],
      ...starts.map((start, i) => [
        `1.${i + 1}`,
        `lp ${i + 1}`,
        '',
        `lp ${i + 1}`,
        '',
        start,
        '',
      ]),
    ],
    'Lessons',
  );
  sheet(
    [
      ['Lesson ID', 'Lesson', 'Exhibit ID'],
      [
        'L001',
        'Lesson 1',
        'E01',
        'Image',
        'Coffee',
        '',
        'd',
        '',
        '-',
        '',
        trigger,
      ],
      ...(secondTrigger ? [['L001', 'Lesson 1', 'E02', 'Image', 'Tea', '', 'd', '', '-', '', secondTrigger]] : []),
    ],
    'Exhibits',
  );
  sheet(
    [
      ['Lesson ID', 'Lesson', 'Type', 'Title', 'Author', 'Why'],
      ['L001', 'Lesson 1', readingType, 'Lectures 9-13', 'MIT', 'intro'],
    ],
    'Reading list',
  );
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

async function readManifest(bytes: Buffer): Promise<PackageManifest> {
  const zip = await JSZip.loadAsync(bytes);
  return JSON.parse(
    await zip.file('manifest.json')!.async('string'),
  ) as PackageManifest;
}

describe('lesson and exhibit identity in raw course packages', () => {
  it('reads all four numbered exhibits from the shipped authoring workbook', async () => {
    const zip = new JSZip();
    zip.file('course.xlsx', readFileSync(resolve(__dirname, '../../../docs/Course_Content_Template_modeling_life.xlsx')));
    for (const number of [1, 2, 3, 4]) {
      const lesson = number <= 2 ? 1 : 2;
      zip.file(`lesson${lesson}-exhibit-${number}.png`, Buffer.from(String(number)));
    }
    const built = await buildPackageFromRawZip(await zip.generateAsync({ type: 'nodebuffer' }));
    const { course } = await readManifest(built.bytes);
    expect(course.lessons.map(lesson => lesson.exhibits?.map(item => item.code)))
      .toEqual([['E01', 'E02'], ['E03', 'E04']]);
  });

  async function convert(rows: string[][]) {
    const workbook = XLSX.read(timedWorkbook([], '00:37', 'Other'), { type: 'buffer' });
    workbook.Sheets.Lessons = XLSX.utils.aoa_to_sheet([
      ['Lesson', 'Lesson 1'], ['Lesson ID', 'L1'], ['Lesson title (EN)', 'First'],
      ['Lesson', 'Lesson 10'], ['Lesson ID', 'L10'], ['Lesson title (EN)', 'Tenth'],
    ]);
    workbook.Sheets['Reading list'].A2 = { t: 's', v: 'L1' };
    workbook.Sheets.Exhibits = XLSX.utils.aoa_to_sheet([
      ['Lesson ID', 'Lesson', 'Exhibit ID', 'Media type', 'Title'],
      ...rows,
    ]);
    const zip = new JSZip();
    zip.file('course.xlsx', XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer);
    for (const n of [10, 1]) {
      zip.file(`lesson${n}-exhibit-2.mp4`, fakeMp4(13));
      zip.file(`Lesson ${n}视频课件.mp4`, fakeMp4(n * 100));
      zip.file(`lesson${n}-exhibit-${n}.png`, Buffer.from(`image-${n}`));
      zip.file(`lesson${n}-exhibit-${n}-thumb.png`, Buffer.from(`thumb-${n}`));
    }
    const built = await buildPackageFromRawZip(await zip.generateAsync({ type: 'nodebuffer' }));
    return { manifest: await readManifest(built.bytes), archive: await JSZip.loadAsync(built.bytes) };
  }

  it('keeps L1 and L10 separate regardless of archive order', async () => {
    const { manifest, archive } = await convert([
      ['L1', 'Lesson 1', 'E01', 'Image', 'First image'],
      ['C001-L10-E10', 'Lesson 10', 'E10', 'Image', 'Tenth image'],
    ]);
    expect(manifest.course.lessons[0].recommendedReading?.['en-GB']).toHaveLength(1);
    for (const [i, n] of [1, 10].entries()) {
      const lesson = manifest.course.lessons[i];
      expect(lesson.localized['en-GB'].video?.durationSeconds).toBe(n * 100);
      expect(lesson.exhibits).toHaveLength(1);
      const exhibit = lesson.exhibits![0];
      expect(await archive.file(exhibit.file!)!.async('string')).toBe(
        `image-${n}`,
      );
      expect(await archive.file(exhibit.thumbnail!)!.async('string')).toBe(
        `thumb-${n}`,
      );
    }
  });

  it('blocks another lesson from reusing the same exhibit number', async () => {
    await expect(
      convert([
        ['L1', 'Lesson 1', 'E01', 'Image', 'First'],
        ['L10', 'Lesson 10', 'E001', 'Image', 'Second'],
      ]),
    ).rejects.toThrow(/Exhibits.*2.*3.*L1.*L10.*E001/);
  });

  it('reports both conflicting rows instead of silently renumbering a duplicate', async () => {
    await expect(
      convert([
        ['L1', 'Lesson 1', 'E01', 'Image', 'First'],
        ['L1', 'Lesson 1', 'e01', 'Image', 'Second'],
      ]),
    ).rejects.toThrow(/Exhibits.*2.*3.*L1.*E01/);
  });

  it('rejects a contradictory lesson ID and label before assigning the exhibit', async () => {
    await expect(
      convert([['L10', 'Lesson 1', 'E01', 'Image', 'Tenth']]),
    ).rejects.toThrow(/Exhibits.*2.*L10.*Lesson 1/);
  });
});

describe('legacy exhibit media ownership', () => {
  async function convert(names: string[]) {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.aoa_to_sheet([['课程标题', 'Test']]),
      'course info',
    );
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.aoa_to_sheet(
        [1, 10].flatMap((n) => [
          ['Lesson ' + n],
          ['标题', 'Title ' + n],
          ['视频开始节点'],
          ['', '', '', 0, 'Image ' + n],
        ]),
      ),
      'Lessons',
    );
    for (const name of [
      'exploration-reading list',
      'knowledge test',
      'application test',
    ]) {
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([]), name);
    }
    const zip = new JSZip();
    zip.file(
      'course.xlsx',
      XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer,
    );
    for (const name of names) zip.file(name, name);
    const built = await buildPackageFromRawZip(
      await zip.generateAsync({ type: 'nodebuffer' }),
    );
    return {
      manifest: await readManifest(built.bytes),
      archive: await JSZip.loadAsync(built.bytes),
    };
  }

  it('matches lesson and exhibit numbers exactly even with reversed files', async () => {
    const { manifest, archive } = await convert([
      'Lesson 1-exhibit-10.png',
      'Lesson 10-exhibit-1.png',
      'Lesson 1-exhibit-1.png',
      'Lesson 10-exhibit1缩略图.png',
      'Lesson 1-exhibit1缩略图.png',
    ]);
    for (const [i, n] of [1, 10].entries()) {
      const exhibit = manifest.course.lessons[i].exhibits![0];
      expect(await archive.file(exhibit.file!)!.async('string')).toBe(
        'Lesson ' + n + '-exhibit-1.png',
      );
      expect(await archive.file(exhibit.thumbnail!)!.async('string')).toBe(
        'Lesson ' + n + '-exhibit1缩略图.png',
      );
    }
  });

  it('rejects an unscoped file that could belong to either lesson', async () => {
    await expect(convert(['exhibit-1.png'])).rejects.toThrow(
      /exhibit-1.png.*课时/,
    );
  });
});

describe('buildPackageFromRawZip video times (Modeling life)', () => {
  async function build(
    starts: unknown[],
    trigger: unknown,
    readingType = 'Other',
    secondTrigger?: string,
  ) {
    const zip = new JSZip();
    zip.file(
      'Course_Content_Template_modeling_life.xlsx',
      timedWorkbook(starts, trigger, readingType, secondTrigger),
    );
    zip.file('Lesson 1视频课件.mp4', fakeMp4(1469));
    zip.file('lesson1-exhibit-1.png', Buffer.from('png'));
    if (secondTrigger) zip.file('lesson1-exhibit-2.png', Buffer.from('png-2'));
    const built = await buildPackageFromRawZip(
      await zip.generateAsync({ type: 'nodebuffer' }),
    );
    return { built, manifest: await readManifest(built.bytes) };
  }

  it('reads Excel times as mm:ss so they stay inside the 24:29 video', async () => {
    // 回归：Modeling life 的 09:47 / 02:40 被读成 9 小时 47 分 / 2 小时 40 分。
    const { built, manifest } = await build(
      ['00:10', 9 / 24 + 47 / 1440, '19:35:00'],
      2 / 24 + 40 / 1440,
    );
    const video = manifest.course.lessons[0].localized['en-GB'].video;
    expect(video?.durationSeconds).toBe(1469);
    expect(video?.learningPoints.map((lp) => lp.timeSeconds)).toEqual([
      10,
      9 * 60 + 47,
      19 * 60 + 35,
    ]);
    expect(video?.exhibitTriggers).toEqual([
      { timeSeconds: 160, endTimeSeconds: null, exhibitRef: 'E01' },
    ]);
    expect(built.warnings.join('\n')).not.toContain('超出视频时长');
  });

  it('preserves explicit exhibit windows and legacy point times in the video template', async () => {
    const { manifest } = await build(['00:10'], '02:40–03:05, 05:00');
    expect(manifest.course.lessons[0].localized['en-GB'].video?.exhibitTriggers).toEqual([
      { timeSeconds: 160, endTimeSeconds: 185, exhibitRef: 'E01' },
      { timeSeconds: 300, endTimeSeconds: null, exhibitRef: 'E01' },
    ]);
  });

  it('reports the exact cell of a malformed range and accepts a legacy dash', async () => {
    await expect(build(['00:01'], '00:03, 00:10–bad')).rejects.toThrow(/Exhibits K2/);
    await expect(build(['00:01'], '00:10–00:12–00:15')).rejects.toThrow(/Exhibits K2/);
    const { manifest } = await build(['00:01'], '-');
    expect(manifest.course.lessons[0].localized['en-GB'].video?.exhibitTriggers ?? []).toEqual([]);
  });

  it('rejects two overlapping new default windows created by an Excel import', async () => {
    const { manifest } = await build(['00:01'], '00:10', 'Other', '00:20');
    const triggers = manifest.course.lessons[0].localized['en-GB'].video?.exhibitTriggers;
    expect(triggers).toEqual([
      { timeSeconds: 10, endTimeSeconds: null, exhibitRef: 'E01' },
      { timeSeconds: 20, endTimeSeconds: null, exhibitRef: 'E02' },
    ]);
    expect(validateCourseContent(manifest.course).errors).toContainEqual(
      expect.objectContaining({ code: 'OVERLAPPING_TRIGGER_WINDOWS' }),
    );
  });

  it('flags learning points and triggers beyond the video length', async () => {
    const { built, manifest } = await build(['00:10', '30:00'], '25:00');
    expect(built.warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining('「lp 2」时间 30:00 超出视频时长 24:29'),
        expect.stringContaining('E01 触发时间 25:00 超出视频时长 24:29'),
      ]),
    );
    expect(manifest.incomplete).toBe(true);
  });

  it('keeps reading type Other instead of turning it into Article', async () => {
    const { manifest } = await build(['00:10'], '00:37');
    const readings = manifest.course.lessons[0].recommendedReading ?? {};
    expect(readings['en-GB']?.[0]?.type).toBe('OTHER');
  });
});

/** 一个 .docx：Word 的「标题 1」段落一个，加粗的编号段落一个。 */
async function docxWithBoldNumbered(extraRuns = ''): Promise<Buffer> {
  const zip = new JSZip();
  const xml = '<?xml version="1.0" encoding="UTF-8"?>';
  const rels =
    'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  zip.file(
    '[Content_Types].xml',
    `${xml}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
      '</Types>',
  );
  zip.file(
    '_rels/.rels',
    `${xml}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="${rels}/officeDocument" Target="word/document.xml"/></Relationships>`,
  );
  zip.file(
    'word/_rels/document.xml.rels',
    `${xml}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="${rels}/styles" Target="styles.xml"/></Relationships>`,
  );
  zip.file(
    'word/styles.xml',
    `${xml}<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
      '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style></w:styles>',
  );
  zip.file(
    'word/document.xml',
    `${xml}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>` +
      '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Real heading</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>Body text.</w:t></w:r></w:p>' +
      '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>1.1 Bold numbered line</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>More text.</w:t></w:r></w:p>' +
      extraRuns +
      '</w:body></w:document>',
  );
  return zip.generateAsync({ type: 'nodebuffer' });
}

/** 旧版模板：只有 course info / Lessons 和三张必需的空表。 */
function legacyWorkbook(): Buffer {
  const wb = XLSX.utils.book_new();
  const sheet = (rows: unknown[][], name: string) =>
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), name);
  sheet([['课程标题', 'Modeling life']], 'course info');
  sheet([['Lesson 1'], ['标题', 'Lesson one']], 'Lessons');
  sheet([['Lesson', 'Title']], 'exploration-reading list');
  sheet([['Lesson', 'Question']], 'knowledge test');
  sheet([['Lesson', 'Question']], 'application test');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

describe('buildPackageFromRawZip text courseware (.docx)', () => {
  it.each([
    [['', 'Question ID'], ['Old rubric', 'a'], 'Old rubric'],
    [['Question ID', 'Marking criteria'], ['a', 'New rubric'], 'New rubric'],
    [['Question ID', 'Question order'], ['a', '1'], undefined],
  ] as Array<[string[], string[], string | undefined]>)(
    'recognises the legacy single-language layout and named marking columns %j',
    async (columns, values, expected) => {
      const wb = XLSX.read(legacyWorkbook(), { type: 'buffer' });
      wb.Sheets['application test'] = XLSX.utils.aoa_to_sheet([
        ['Lesson', 'Question', 'Answer', ...columns],
        ['Lesson 1', 'Explain', 'Method', ...values],
      ]);
      const built = await buildPackageFromRawZip(
        await zipWithXlsx(
          XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer,
        ),
      );
      const app = (await readManifest(built.bytes)).course.lessons[0]
        .applicationTest;
      expect(app).not.toHaveProperty('assessmentCriteria');
      expect(app?.questions).toEqual([
        {
          id: 'a',
          question: 'Explain',
          referenceAnswer: 'Method',
          gradingPolicy: 'per-question-v1',
          ...(expected && { assessmentCriteria: expected }),
        },
      ]);
    },
  );

  it('still turns the bold numbered paragraph into a heading (new template)', async () => {
    const zip = new JSZip();
    zip.file(
      'Course_Content_Template_modeling_life.xlsx',
      timedWorkbook(['00:10'], '00:37', 'Other'),
    );
    zip.file('lesson 1.docx', await docxWithBoldNumbered());
    const built = await buildPackageFromRawZip(
      await zip.generateAsync({ type: 'nodebuffer' }),
    );
    const html =
      (await readManifest(built.bytes)).course.lessons[0].localized['en-GB']
        .text?.html ?? '';
    expect(html.match(/<h1\b/g)).toHaveLength(2);
    expect(html).toContain('<h1>Bold numbered line</h1>');
  });

  it('still turns the bold numbered paragraph into a heading (old template)', async () => {
    const zip = new JSZip();
    zip.file('Legacy.xlsx', legacyWorkbook());
    zip.file('Lesson 1文本课件.docx', await docxWithBoldNumbered());
    const built = await buildPackageFromRawZip(
      await zip.generateAsync({ type: 'nodebuffer' }),
    );
    const html =
      (await readManifest(built.bytes)).course.lessons[0].localized['en-GB']
        .text?.html ?? '';
    expect(html.match(/<h1\b/g)).toHaveLength(2);
    expect(html).toContain('<h1>Bold numbered line</h1>');
  });

  it('keeps supported Word font styles on raw-material courseware import', async () => {
    const zip = new JSZip();
    zip.file('Legacy.xlsx', legacyWorkbook());
    zip.file('Lesson 1文本课件.docx', await docxWithBoldNumbered(
      '<w:p><w:r><w:rPr><w:rFonts w:ascii="Albert Sans"/></w:rPr><w:t>Styled raw line</w:t></w:r>' +
      '<w:r><w:rPr><w:rFonts w:ascii="Comic Sans MS"/></w:rPr><w:t> unsupported</w:t></w:r></w:p>',
    ));
    const built = await buildPackageFromRawZip(
      await zip.generateAsync({ type: 'nodebuffer' }),
    );
    const html =
      (await readManifest(built.bytes)).course.lessons[0].localized['en-GB']
        .text?.html ?? '';
    expect(html).toContain('<span data-font="albert-sans">Styled raw line</span> unsupported');
    expect(html).not.toMatch(/Comic Sans/i);
  });
});

describe('raw DOCX heading runs', () => {
  async function convert(runs: [string, string][], titles?: string[], legacy = false) {
    const zip = new JSZip();
    const doc = await JSZip.loadAsync(await docxWithBoldNumbered());
    const xml = await doc.file('word/document.xml')!.async('string');
    const body = runs.map(([first, last], index) =>
      '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>' +
      '<w:r><w:rPr><w:b/></w:rPr><w:t>' + first + '</w:t></w:r>' +
      '<w:r><w:t>' + last + '</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>Body ' + index + '</w:t></w:r></w:p>',
    ).join('');
    doc.file('word/document.xml', xml.replace(/<w:body>[\s\S]*?<\/w:body>/, '<w:body>' + body + '</w:body>'));
    if (legacy) {
      zip.file('Legacy.xlsx', legacyWorkbook());
    } else {
      const wb = XLSX.read(newTemplateWorkbook('S001'), { type: 'buffer' });
      wb.Sheets.Checklist.B4.v = 'Text';
      XLSX.utils.sheet_add_aoa(wb.Sheets.Lessons, (titles ?? runs.map(r => r.join(''))).map((t, i) => [i + 1, t]), { origin: 'A7' });
      zip.file('course.xlsx', XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
    }
    zip.file(legacy ? 'Lesson 1文本课件.docx' : 'Lesson 1 English.docx', await doc.generateAsync({ type: 'nodebuffer' }));
    const built = await buildPackageFromRawZip(await zip.generateAsync({ type: 'nodebuffer' }));
    const { course } = await readManifest(built.bytes);
    const problems = validateCourseContent(course).errors;
    // The text-only legacy fixture has no video.
    expect(legacy ? problems.filter(p => p.code !== 'LESSON_VIDEO_MISSING') : problems).toEqual([]);
    return course.lessons[0].localized['en-GB'].text!;
  }

  it.each([false, true])('keeps two equal H1s with distinct identities (legacy %s)', async legacy => {
    const text = await convert([['研究', '方法'], ['研究', '方法']], undefined, legacy);
    expect(text.learningPoints.map(p => p.heading)).toEqual(['研究方法', '研究方法']);
    expect(text.learningPoints[0].code).not.toBe(text.learningPoints[1].code);
    expect(text.html).toContain('Body 0');
    expect(text.html).toContain('Body 1');
  });

  it('does not treat the two halves of an explicit section number as another valid number', async () => {
    const runs: [string, string][] = [['1', '2 Intro'], ['Com', 'pletion']];
    await expect(convert(runs, ['1 2 Intro', 'Com pletion'])).rejects.toThrow(/Lesson 1 en-GB/);
    const text = await convert(runs, ['12 Intro', 'Completion']);
    expect(text.learningPoints[0]).toMatchObject({ code: 'T-12', heading: 'Intro' });
  });

  it.each([
    ['1', '2.Intro', '3', '4.Ending'],
    ['1', '2、研究方法', '3', '4、结语'],
    ['1.', '2.Intro', '1.', '3.Ending'],
    ['1.', '2、研究', '1.', '3、结语'],
  ])('rejects a conflicting legacy break in %s + %s, preserving the unspaced document', async (a, b, c, d) => {
    const runs: [string, string][] = [[a, b], [c, d]];
    await expect(convert(runs, [a + ' ' + b, c + ' ' + d])).rejects.toThrow(/Lesson 1 en-GB/);
    const text = await convert(runs, [a + b, c + d]);
    expect(text.learningPoints.map(p => [p.code, p.heading])).toEqual([
      ['T-1', a + b], ['T-2', c + d],
    ]);
  });

  it('keeps a natural unit whole across formatting boundaries', async () => {
    const text = await convert([['3', 'D printing'], ['5', 'G devices']]);
    expect(text.learningPoints.map(p => p.heading)).toEqual(['3D printing', '5G devices']);
  });

  it.each([false, true])('retains legacy references without changing a split heading or opening the next section (legacy %s)', async legacy => {
    const text = await convert([['2', 'D printing'], ['1', 'G devices']], undefined, legacy);
    const prefix = legacy ? 'T-1.' : 'T-';
    const rows = text.learningPoints.map(p => ({ code: p.code, title: p.heading }));
    const preview = previewTextThroughPoint(text.html, prefix + '2', rows);
    expect(preview).toContain('Body 0');
    expect(preview).not.toContain('Body 1');
    expect(rows).toEqual([
      { code: prefix + '2', title: '2D printing' },
      { code: prefix + '1', title: '1G devices' },
    ]);
  });

  it('reserves an earlier split title identity alongside a real explicit number', async () => {
    const text = await convert([['3', '维图形'], ['1 结语', '']]);
    expect(text.learningPoints.map(p => [p.code, p.heading])).toEqual([
      ['T-3', '3维图形'], ['T-1', '结语'],
    ]);
  });

  it('discards a conflicting legacy allocation without changing explicit article numbers', async () => {
    const text = await convert([['3', 'D printing'], ['3 Intro', '']]);
    expect(text.learningPoints.map(p => [p.code, p.heading])).toEqual([
      ['T-1', '3D printing'], ['T-3', 'Intro'],
    ]);
  });

  it.each([
    ['12.', 'Intro', '1 End', '', '12', '1'],
    ['12、', '研究', '1 结果', '', '12', '1'],
    ['2.', 'Intro', '1.', 'End', '2', '1'],
    ['1.4.', 'Intro', '1.3.', 'End', '1.4', '1.3'],
    ['1.4、', '引言', '2 结果', '', '1.4', '2'],
    ['12.Intro', '', 'Ending', '', '1', '2'],
    ['12.', 'Intro', '12 End', '', '1', '12'],
  ])('preserves a distinct old identity across punctuation in %s + %s and %s + %s', async (a, b, c, d, first, last) => {
    const text = await convert([[a, b], [c, d]]);
    const rows = text.learningPoints.map(p => ({ code: p.code, title: p.heading }));
    expect(rows.map(p => p.code)).toEqual(['T-' + first, 'T-' + last]);
    expect(rows[0].title).toBe(a + b);
    const preview = previewTextThroughPoint(text.html, 'T-' + first, rows);
    expect(preview).toContain('Body 0');
    expect(preview).not.toContain('Body 1');
  });

  it('retains an ordinal identity when a promoted paragraph consumed its printed number', async () => {
    const doc = await docxWithBoldNumbered(
      '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>12.</w:t></w:r>' +
      '<w:r><w:rPr><w:b/><w:i/></w:rPr><w:t>Intro</w:t></w:r></w:p>',
    );
    const zip = new JSZip();
    zip.file('Legacy.xlsx', legacyWorkbook());
    zip.file('Lesson 1文本课件.docx', doc);
    const built = await buildPackageFromRawZip(await zip.generateAsync({ type: 'nodebuffer' }));
    const text = (await readManifest(built.bytes)).course.lessons[0].localized['en-GB'].text!;
    expect(text.learningPoints[2]).toMatchObject({ code: 'T-1.3', heading: 'Intro' });
  });

  it('does not accept a different explicit number just because punctuation ends a run', async () => {
    await expect(convert([['12.', 'Intro'], ['3 End', '']], ['1. Intro', '3 End'])).rejects.toThrow(/Lesson 1 en-GB/);
  });

  it('accepts a whole legacy workbook without treating differently formatted cells as interchangeable', async () => {
    const runs: [string, string][] = [['Inter', 'action'], ['Com', 'pletion']];
    for (const titles of [['Inter action', 'Com pletion'], ['Interaction', 'Completion']]) {
      const text = await convert(runs, titles);
      expect(text.learningPoints.map(p => p.heading)).toEqual(['Interaction', 'Completion']);
    }
    await expect(convert(runs, ['Inter action', 'Completion'])).rejects.toThrow(/Lesson 1 en-GB/);
    await expect(convert(runs, ['Interaction', 'Com pletion'])).rejects.toThrow(/Lesson 1 en-GB/);
    await expect(convert(runs, ['Completion', 'Interaction'])).rejects.toThrow(/Lesson 1 en-GB/);
  });
});

describe('localized DOCX lesson text in the bilingual workbook', () => {
  async function build(
    language: string,
    english: boolean,
    chinese: boolean,
    firstZh = '标题甲',
    wordZh = '标题甲',
    secondZh = '标题乙',
  ) {
    const workbook = XLSX.read(newTemplateWorkbook('C001'), { type: 'buffer' });
    workbook.Sheets.Checklist.B3.v = language;
    workbook.Sheets.Checklist.B4.v = 'Text';
    XLSX.utils.sheet_add_aoa(workbook.Sheets.Lessons, [
      ['1.1', '1.1 Real heading', firstZh],
      ['1.2', 'Bold numbered line', secondZh],
    ], { origin: 'A7' });
    const archive = new JSZip();
    archive.file('course.xlsx', XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }));
    if (english) archive.file('Lesson 1 English.docx', await docxWithBoldNumbered());
    if (chinese) {
      const doc = await JSZip.loadAsync(await docxWithBoldNumbered());
      const xml = await doc.file('word/document.xml')!.async('string');
      doc.file('word/document.xml', xml.replace('Real heading', wordZh).replace('Body text.', '中文正文').replace('Bold numbered line', '标题乙'));
      archive.file('Lesson 1 中文.docx', await doc.generateAsync({ type: 'nodebuffer' }));
    }
    const raw = await archive.generateAsync({ type: 'nodebuffer' });
    const result = await buildPackageFromRawZip(raw);
    const { course } = await readManifest(result.bytes);
    expect(validateCourseContent(course).errors).toEqual([]);
    return course.lessons[0].localized;
  }

  it('leaves Chinese text absent for English fallback when only an English document exists', async () => {
    const loc = await build('English & Chinese', true, false);
    expect(loc['en-GB'].text?.html).toContain('Body text.');
    expect(loc['zh-CN'].text).toBeNull();
  });

  it('converts both documents independently, including the Chinese heading list', async () => {
    const loc = await build('English & Chinese', true, true);
    expect(loc['en-GB'].text?.html).toContain('Body text.');
    expect(loc['zh-CN'].text?.html).toContain('中文正文');
    expect(loc['zh-CN'].text?.html).not.toContain('Body text.');
    expect(loc['zh-CN'].text?.learningPoints.map((p) => p.heading)).toEqual(['标题甲', '标题乙']);
    expect(loc['en-GB'].text?.learningPoints.map((p) => p.heading)).toEqual(['Real heading', 'Bold numbered line']);
  });

  it('does not silently replace a supplied Chinese checklist with unrelated Word headings', async () => {
    await expect(build('English & Chinese', true, true, '不同标题')).rejects.toThrow(
      /Lesson 1.*zh-CN.*1.*不同标题.*标题甲/,
    );
  });

  it('checks the original number of a bold paragraph promoted after a native heading', async () => {
    await expect(
      build('English & Chinese', true, true, '标题甲', '标题甲', '1.2 标题乙'),
    ).rejects.toThrow(/Lesson 1 zh-CN 第 2.*1\.2 标题乙.*1\.1 标题乙/);
  });

  it.each(['标题乙', '1.1 标题乙', '1、标题乙'])(
    'keeps the promoted heading HTML and point ID with checklist title "%s"',
    async (title) => {
      const loc = await build('Chinese', false, true, '标题甲', '标题甲', title);
      const text = loc['zh-CN'].text;
      expect(text?.html).toContain('<h1>标题乙</h1>');
      expect(text?.learningPoints[1]).toEqual({
        code: 'T-2',
        heading: '标题乙',
        level: 1,
      });
    },
  );

  it.each([
    ['1.1 标题甲', '2.1 标题甲'],
    ['1.1 标题甲', '1.2 标题甲'],
    ['1.1 标题甲', '3、 标题甲'],
    ['1、 标题甲', '2.1 标题甲'],
  ])('rejects conflicting explicit section numbers in Excel "%s" and Word "%s"', async (excel, word) => {
    await expect(build('English & Chinese', true, true, excel, word)).rejects.toThrow(
      `Lesson 1 zh-CN 第 1 个文本学习点不一致：Excel「${excel}」，DOCX「${word}」`,
    );
  });

  it.each([
    ['标题甲', '1.1 标题甲', 'T-1.1'],
    ['1.1 标题甲', '1、 标题甲', 'T-1'],
    ['1、 标题甲', '1.1 标题甲', 'T-1.1'],
    ['1.1 标题甲', '1.1 标题甲', 'T-1.1'],
  ])('preserves the Word point when Excel "%s" agrees with Word "%s"', async (excel, word, code) => {
    const loc = await build('Chinese', false, true, excel, word);
    expect(loc['zh-CN'].text?.learningPoints[0]).toMatchObject({ code, heading: '标题甲' });
  });

  it('reads the Chinese document on a Chinese-only course', async () => {
    const loc = await build('Chinese', false, true);
    expect(loc['zh-CN'].text?.html).toContain('中文正文');
    expect(loc['en-GB']).toBeUndefined();
  });
});
