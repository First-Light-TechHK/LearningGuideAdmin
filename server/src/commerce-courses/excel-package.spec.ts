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
function newTemplateWorkbook(courseId: string): Buffer {
  const wb = XLSX.utils.book_new();
  const checklist: unknown[][] = [
    ['Course title', 'Modeling life'],
    ['Course ID', courseId],
    ['Learning language', 'English'],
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

describe('buildPackageFromRawZip (new bilingual template)', () => {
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
    workbook.Sheets.Exhibits = XLSX.utils.aoa_to_sheet([
      ['Lesson ID', 'Lesson', 'Exhibit ID', 'Media type', 'Title'],
      ...rows,
    ]);
    const zip = new JSZip();
    zip.file('course.xlsx', XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }));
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
    for (const [i, n] of [1, 10].entries()) {
      const lesson = manifest.course.lessons[i];
      expect(lesson.localized['en-GB'].video?.durationSeconds).toBe(n * 100);
      expect(lesson.exhibits).toHaveLength(1);
      const exhibit = lesson.exhibits![0];
      expect(await archive.file(exhibit.file!)!.async('string')).toBe(`image-${n}`);
      expect(await archive.file(exhibit.thumbnail!)!.async('string')).toBe(`thumb-${n}`);
    }
  });

  it('blocks another lesson from reusing the same exhibit number', async () => {
    await expect(convert([
      ['L1', 'Lesson 1', 'E01', 'Image', 'First'],
      ['L10', 'Lesson 10', 'E001', 'Image', 'Second'],
    ])).rejects.toThrow(/Exhibits.*2.*3.*L1.*L10.*E001/);
  });

  it('reports both conflicting rows instead of silently renumbering a duplicate', async () => {
    await expect(convert([
      ['L1', 'Lesson 1', 'E01', 'Image', 'First'],
      ['L1', 'Lesson 1', 'e01', 'Image', 'Second'],
    ])).rejects.toThrow(/Exhibits.*2.*3.*L1.*E01/);
  });

  it('rejects a contradictory lesson ID and label before assigning the exhibit', async () => {
    await expect(convert([['L10', 'Lesson 1', 'E01', 'Image', 'Tenth']]))
      .rejects.toThrow(/Exhibits.*2.*L10.*Lesson 1/);
  });
});

describe('legacy exhibit media ownership', () => {
  async function convert(names: string[]) {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['课程标题', 'Test']]), 'course info');
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([1, 10].flatMap(n => [
      ['Lesson ' + n], ['标题', 'Title ' + n], ['视频开始节点'], ['', '', '', 0, 'Image ' + n],
    ])), 'Lessons');
    for (const name of ['exploration-reading list', 'knowledge test', 'application test']) {
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([]), name);
    }
    const zip = new JSZip();
    zip.file('course.xlsx', XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }));
    for (const name of names) zip.file(name, name);
    const built = await buildPackageFromRawZip(await zip.generateAsync({ type: 'nodebuffer' }));
    return { manifest: await readManifest(built.bytes), archive: await JSZip.loadAsync(built.bytes) };
  }

  it('matches lesson and exhibit numbers exactly even with reversed files', async () => {
    const { manifest, archive } = await convert([
      'Lesson 1-exhibit-10.png', 'Lesson 10-exhibit-1.png', 'Lesson 1-exhibit-1.png',
      'Lesson 10-exhibit1缩略图.png', 'Lesson 1-exhibit1缩略图.png',
    ]);
    for (const [i, n] of [1, 10].entries()) {
      const exhibit = manifest.course.lessons[i].exhibits![0];
      expect(await archive.file(exhibit.file!)!.async('string')).toBe('Lesson ' + n + '-exhibit-1.png');
      expect(await archive.file(exhibit.thumbnail!)!.async('string')).toBe('Lesson ' + n + '-exhibit1缩略图.png');
    }
  });

  it('rejects an unscoped file that could belong to either lesson', async () => {
    await expect(convert(['exhibit-1.png'])).rejects.toThrow(/exhibit-1.png.*课时/);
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
async function docxWithBoldNumbered(): Promise<Buffer> {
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
});
