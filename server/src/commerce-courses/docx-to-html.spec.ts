import JSZip from 'jszip';
import {
  convertDocxToHtml,
  extractDocxHeadings,
  normalizeDocxHtml,
} from './docx-to-html';

const PROMOTE = { promoteBoldNumbered: true } as const;

/** A .docx with one Heading 1 paragraph and one bold numbered paragraph. */
async function docxBytes(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
      '</Types>',
  );
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      '</Relationships>',
  );
  zip.file(
    'word/_rels/document.xml.rels',
    '<?xml version="1.0" encoding="UTF-8"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      '</Relationships>',
  );
  zip.file(
    'word/styles.xml',
    '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style>' +
      '</w:styles>',
  );
  zip.file(
    'word/document.xml',
    '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Real heading</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>Body text.</w:t></w:r></w:p>' +
      '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>1.1 Bold numbered line</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>More text.</w:t></w:r></w:p>' +
      '</w:body></w:document>',
  );
  return zip.generateAsync({ type: 'nodebuffer' });
}

/** A .docx whose runs carry Word font names (w:rFonts w:ascii). */
async function docxWithFonts(body: string): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
      '</Types>',
  );
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      '</Relationships>',
  );
  zip.file(
    'word/_rels/document.xml.rels',
    '<?xml version="1.0" encoding="UTF-8"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      '</Relationships>',
  );
  zip.file(
    'word/styles.xml',
    '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style>' +
      '</w:styles>',
  );
  zip.file(
    'word/document.xml',
    '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      body +
      '</w:body></w:document>',
  );
  return zip.generateAsync({ type: 'nodebuffer' });
}

describe('convertDocxToHtml', () => {
  it('recognises a localized Heading 1 independently of its Word style ID', async () => {
    const zip = await JSZip.loadAsync(await docxBytes());
    zip.file(
      'word/styles.xml',
      '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
        '<w:style w:type="paragraph" w:styleId="1"><w:name w:val="标题 1"/></w:style>' +
        '<w:style w:type="paragraph" w:styleId="2"><w:name w:val="标题 2"/></w:style>' +
        '</w:styles>',
    );
    const paragraph = (id: string) =>
      '<w:p><w:pPr><w:pStyle w:val="' + id + '"/></w:pPr>' +
      '<w:r><w:rPr><w:b/></w:rPr><w:t>研究</w:t></w:r><w:r><w:t>方法</w:t></w:r></w:p>';
    zip.file(
      'word/document.xml',
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
        paragraph('1') + paragraph('1') + paragraph('2') +
        '</w:body></w:document>',
    );
    const result = await convertDocxToHtml(await zip.generateAsync({ type: 'nodebuffer' }));
    expect(result.headings.map((point) => point.title)).toEqual(['研究方法', '研究方法']);
    expect(result.html).toContain('<h1><strong>研究</strong>方法</h1>');
  });

  it('keeps a formatted word intact in a native or promoted heading', () => {
    const raw = '<h1><b>Intro</b>duction</h1><p><strong>2.1 Word<i>play</i></strong></p>';
    expect(extractDocxHeadings(normalizeDocxHtml(raw, PROMOTE)).map((p) => p.title)).toEqual(['Introduction', 'Wordplay']);
    expect(extractDocxHeadings(normalizeDocxHtml(raw)).map((p) => p.title)).toEqual(['Introduction']);
  });

  it('turns only the Heading 1 style into an h1 for the editor', async () => {
    const result = await convertDocxToHtml(await docxBytes());
    expect(result.html).toContain('<h1>Real heading</h1>');
    expect(result.html.match(/<h1\b/g)).toHaveLength(1);
    expect(result.html).toContain('<strong>1.1 Bold numbered line</strong>');
  });

  it('still promotes bold numbered paragraphs for the raw material import', async () => {
    const result = await convertDocxToHtml(await docxBytes(), PROMOTE);
    expect(result.html.match(/<h1\b/g)).toHaveLength(2);
    expect(result.html).toContain('<h1>Bold numbered line</h1>');
  });
});

describe('normalizeDocxHtml', () => {
  it('promotes bold numbered paragraphs to h1 when asked to', () => {
    const html =
      '<p><strong>1.1 状态变量与状态空间</strong></p>' +
      '<p><strong>1.2 Defining Vectors</strong></p>' +
      '<p>1.2 body text</p>';
    const out = normalizeDocxHtml(html, PROMOTE);
    expect(out).toBe(
      '<h1>状态变量与状态空间</h1><h1>Defining Vectors</h1><p>1.2 body text</p>',
    );
  });

  it('leaves bold numbered paragraphs alone by default', () => {
    const html = '<p><strong>1.1 Not a heading</strong></p><p>text</p>';
    expect(normalizeDocxHtml(html)).toBe(html);
  });

  it('keeps only the first heading when a number appears twice (bilingual doc)', () => {
    const html =
      '<p><strong>1.2 Defining Vectors</strong></p>' +
      '<p><strong>1.2 向量的定义</strong></p>';
    const out = normalizeDocxHtml(html, PROMOTE);
    expect(out).toBe(
      '<h1>Defining Vectors</h1><p><strong>1.2 向量的定义</strong></p>',
    );
  });

  it('does not promote bold paragraphs without a number', () => {
    const html = '<p><strong>Key Concepts</strong></p>';
    expect(normalizeDocxHtml(html)).toBe(html);
  });

  it('unwraps single-cell tables used for figure + caption', () => {
    const html = '<table><tr><td><p>caption</p></td></tr></table><p>after</p>';
    expect(normalizeDocxHtml(html)).toBe('<p>caption</p><p>after</p>');
  });

  it('drops empty paragraphs left by conversion', () => {
    expect(normalizeDocxHtml('<p>a</p><p></p><p> </p>')).toBe('<p>a</p>');
  });

  it('returns an empty paragraph for empty input', () => {
    expect(normalizeDocxHtml('')).toBe('<p></p>');
  });
});

describe('extractDocxHeadings', () => {
  it('reads code and title from h1', () => {
    const html = '<h1>1.1 State Variables</h1><p>x</p><h1>Overview</h1>';
    expect(extractDocxHeadings(html)).toEqual([
      { code: '1.1', title: 'State Variables' },
      { code: '', title: 'Overview' },
    ]);
  });
});

it('extracts bilingual Word H1 titles across inline runs without inserting spaces', () => {
  expect(extractDocxHeadings(
    '<h1>1.1 <strong>Intro</strong>duction</h1>' +
    '<h1>1.2 中<em>文</em> 标题<br/>第二行</h1>',
  )).toEqual([
    { code: '1.1', title: 'Introduction' },
    { code: '1.2', title: '中文 标题 第二行' },
  ]);
});

describe('convertDocxToHtml course fonts', () => {
  const run = (font: string, text: string, extra = '') =>
    `<w:r><w:rPr>${extra}<w:rFonts w:ascii="${font}"/></w:rPr><w:t>${text}</w:t></w:r>`;

  it('maps supported Word fonts to data-font spans and leaves other fonts on the default', async () => {
    const result = await convertDocxToHtml(await docxWithFonts(
      `<w:p>${run('Albert Sans', 'Albert text')}<w:r><w:t> plain</w:t></w:r></w:p>` +
      `<w:p>${run('Comic Sans MS', 'Unsupported text')}</w:p>` +
      `<w:p>${run('  albert sans ', 'Case insensitive')}</w:p>`,
    ));
    expect(result.html).toContain('<span data-font="albert-sans">Albert text</span> plain');
    expect(result.html).toContain('<p>Unsupported text</p>');
    expect(result.html).not.toMatch(/Comic Sans/i);
    expect(result.html).toContain('<span data-font="albert-sans">Case insensitive</span>');
  });

  it('keeps bold, italic and mixed runs when fonts are applied', async () => {
    const result = await convertDocxToHtml(await docxWithFonts(
      `<w:p>${run('Libre Baskerville', 'Bold italic Libre', '<w:b/><w:i/>')}</w:p>` +
      `<w:p>${run('Jost', 'Styled heading')}</w:p>` +
      `<w:p>${run('Castoro Titling', 'Castoro')}<w:r><w:t> and </w:t></w:r>${run('Jost', 'Jost')}</w:p>`,
    ));
    expect(result.html).toContain(
      '<span data-font="libre-baskerville"><strong><em>Bold italic Libre</em></strong></span>',
    );
    expect(result.html).toContain('<span data-font="jost">Styled heading</span>');
    expect(result.html).toContain('<span data-font="castoro-titling">Castoro</span> and <span data-font="jost">Jost</span>');
  });

  it('maps a Heading 1 run with a font to a heading containing the font span', async () => {
    const result = await convertDocxToHtml(await docxWithFonts(
      '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>' +
      run('Jost', 'Styled heading') +
      '</w:p><w:p><w:r><w:t>Body</w:t></w:r></w:p>',
    ));
    expect(result.html).toContain('<h1><span data-font="jost">Styled heading</span></h1>');
    expect(result.headings).toEqual([{ code: '', title: 'Styled heading' }]);
  });

  it('still promotes a bold numbered raw-material heading that carries a supported font', async () => {
    const body = `<w:p>${run('Jost', '1.1 Styled numbered heading', '<w:b/>')}</w:p>`;
    const editor = await convertDocxToHtml(await docxWithFonts(body));
    expect(editor.html).toBe('<p><span data-font="jost"><strong>1.1 Styled numbered heading</strong></span></p>');
    const raw = await convertDocxToHtml(await docxWithFonts(body), PROMOTE);
    expect(raw.html).toBe('<h1><span data-font="jost">Styled numbered heading</span></h1>');
  });
});

it('preserves the opt-in bold source outline when the number ends at a run boundary', () => {
  const html = '<p><strong>2.1<i>Intro</i>duction</strong></p>';
  expect(normalizeDocxHtml(html, PROMOTE)).toBe('<h1>Introduction</h1>');
  expect(normalizeDocxHtml(html)).toBe(html);
  expect(normalizeDocxHtml('<p><strong>2.1Introduction</strong></p>', PROMOTE)).not.toContain('<h1>');
});
