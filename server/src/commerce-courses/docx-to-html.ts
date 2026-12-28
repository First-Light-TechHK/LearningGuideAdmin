import mammoth from 'mammoth';
import { headingText, sectionPrefix, stripHtml } from './text-structure';

/**
 * 原始素材 ZIP 里的文本课件 DOCX → 正文 HTML。
 *
 * 为什么不用 markitdown：MarkItDown 产出的是 Markdown，而旧的 mdToHtml 只认
 * `#` 标题，`**粗体**`、`![](data:image/png;base64...)`、表格等都会被当成普通
 * 文本转义，正文里于是出现 `**1.1 …**`、`![](data:image...)` 这类原始标记。
 * 这里改用 mammoth（与编辑器「Import .docx」同一条转换链路）直接产出 HTML，
 * 保留粗体、斜体、列表、表格与图片。
 *
 * 另一个关键点：内容团队交来的 DOCX 里，学习点标题常常只是「加粗段落」而不是
 * Word 的「标题 1」样式（如 `1.1 状态变量与状态空间`）。PRD 规定正文中的 H1
 * 即 Learning Point，因此原始素材导入（`promoteBoldNumbered: true`）把「整段加粗
 * 且以编号开头」的段落提升为 `<h1>`，并按编号去重（同一编号的中英文两行只把第一行
 * 升级为标题）。编辑器里的「Import .docx」不开这个选项：只有 Word 的「标题 1」样式
 * 变成 `<h1>`，加粗的编号段落保持普通段落（PRD 12.5.2：只有 Heading 1 是学习点）。
 */

export interface DocxHeading {
  /** 标题前的编号（1.1、2.3…）；没有编号时为空字符串。 */
  code: string;
  /** 去掉编号后的标题文本。 */
  title: string;
}

export interface DocxHtmlResult {
  html: string;
  headings: DocxHeading[];
  /** 原始素材校验使用的完整标题。升格时去掉的编号不参与投影或学习点 ID。 */
  sourceHeadingTitles?: string[];
  /** Only for comparing a complete legacy spreadsheet, never a display title. */
  legacySourceHeadingTitles?: string[];
  warnings: string[];
  imageFailed?: boolean;
}

const EMPTY_PARAGRAPH = /<p>\s*<\/p>/gi;
const SINGLE_CELL_TABLE =
  /<table>\s*<tr>\s*<td[^>]*>([\s\S]*?)<\/td>\s*<\/tr>\s*<\/table>/gi;
const HEADING_OR_BOLD_PARAGRAPH =
  /<h1\b[^>]*>([\s\S]*?)<\/h1>|<p>\s*(?:<span data-font="([^"]+)">\s*)?<strong>([\s\S]*?)<\/strong>\s*(?:<\/span>\s*)?<\/p>/gi;

/**
 * Word 字体名 → 课程正文字体 id（与 Portal/Admin 的 data-font 白名单一致）。
 * 不支持的字体不写 data-font，阅读时自然回落默认字体。
 */
const COURSE_FONT_BY_NAME = new Map<string, string>([
  ['albert sans', 'albert-sans'],
  ['jost', 'jost'],
  ['castoro titling', 'castoro-titling'],
  ['libre baskerville', 'libre-baskerville'],
]);

const COURSE_FONT_IDS = new Set(COURSE_FONT_BY_NAME.values());

/** mammoth 1.13 的 html path 支持 span[data-font='…']，把合成样式名映射成 span。 */
const COURSE_STYLE_MAP = [
  "p[style-name='标题 1'] => h1:fresh",
  "r[style-name='course-font:albert-sans'] => span[data-font='albert-sans']",
  "r[style-name='course-font:jost'] => span[data-font='jost']",
  "r[style-name='course-font:castoro-titling'] => span[data-font='castoro-titling']",
  "r[style-name='course-font:libre-baskerville'] => span[data-font='libre-baskerville']",
];

function courseFontId(font: string): string | null {
  const key = font.trim().replace(/\s+/g, ' ').toLowerCase();
  return COURSE_FONT_BY_NAME.get(key) ?? null;
}

type MammothNode = {
  type?: string;
  children?: unknown[];
  font?: string | null;
  styleName?: string | null;
  isBold?: boolean;
};

/**
 * mammoth 的 run.font 只读 w:rFonts/@w:ascii（hAnsi / eastAsia 不读取）。
 * 命中文名单的 run 设一个合成 styleName，交给 styleMap 输出 span[data-font]；
 * 已有其他字符样式（Strong 除外）的 run 保持原样，避免改变现有 Word 样式行为。
 */
function transformCourseFonts(element: unknown): unknown {
  if (!element || typeof element !== 'object') return element;
  const node = element as MammothNode;
  let next = node;
  if (Array.isArray(node.children)) {
    const source = node.children;
    const children = source.map(transformCourseFonts);
    if (children.some((child, index) => child !== source[index])) {
      next = { ...next, children };
    }
  }
  if (next.type === 'run' && typeof next.font === 'string') {
    const id = courseFontId(next.font);
    if (id && (!next.styleName || next.styleName === 'Strong')) {
      next = {
        ...next,
        styleName: `course-font:${id}`,
        ...(next.styleName === 'Strong' ? { isBold: true } : {}),
      };
    }
  }
  return next;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export interface DocxConvertOptions {
  /**
   * 把「整段加粗且以编号开头」的段落提升为 `<h1>`。默认 false：编辑器导入只认 Word 的
   * 「标题 1」样式；原始素材导入传 true。
   */
  promoteBoldNumbered?: boolean;
  saveImage?: (bytes: Buffer, contentType: string) => Promise<string>;
}

/**
 * 规范 mammoth 输出的 HTML：
 * 1) 单行单格表格（DOCX 里放图片+图注的容器）拆成普通段落，避免编辑器里出现表格；
 * 2) 选项 `promoteBoldNumbered` 打开时，整段加粗且以编号开头的段落提升为 `<h1>`
 *    （同一编号只提升第一处）；
 * 3) 去掉转换后遗留的空段落。
 */
export function normalizeDocxHtml(
  html: string,
  options: DocxConvertOptions = {},
): string {
  return normalizeDocxContent(html, options).html;
}

function normalizeDocxContent(html: string, options: DocxConvertOptions) {
  let out = html.replace(SINGLE_CELL_TABLE, '$1');
  const sourceHeadingTitles: string[] = [];
  const legacySourceHeadingTitles: string[] = [];
  function rememberTitle(title: string, legacy: string) {
    sourceHeadingTitles.push(title);
    // A formatting boundary inside "12" used to produce "1 2". An empty
    // alternative rules out that entire legacy column, never a new LP code.
    const currentNo = title !== legacy && sectionPrefix(title)?.number;
    const legacyNo = currentNo && sectionPrefix(legacy)?.number;
    legacySourceHeadingTitles.push(legacyNo && currentNo !== legacyNo ? '' : legacy);
  }

  if (options.promoteBoldNumbered) {
    const seenNumbers = new Set<string>();
    // Collect in document order, even when native and promoted H1s share a title.
    out = out.replace(HEADING_OR_BOLD_PARAGRAPH, (full, heading: string | undefined, fontId: string | undefined, inner: string) => {
      if (heading !== undefined) {
        rememberTitle(headingText(heading), stripHtml(heading));
        return full;
      }
      const text = headingText(inner);
      const legacy = stripHtml(inner);
      const current = sectionPrefix(text);
      // A formatting boundary can supply a missing space, but cannot change
      // an explicit section number or trigger a second promotion of that ID.
      const code = current?.docxCode ?? sectionPrefix(legacy)?.docxCode;
      if (!code || (current && current.number !== code) || !text.startsWith(code) || seenNumbers.has(code)) return full;
      const title = current?.title ?? text.slice(code.length).replace(/^[.、]/, '').trim();
      if (!title) return full;
      seenNumbers.add(code);
      rememberTitle(current ? text : `${code} ${title}`, legacy);
      const escaped = escapeHtml(title);
      return fontId && COURSE_FONT_IDS.has(fontId)
        ? `<h1><span data-font="${fontId}">${escaped}</span></h1>`
        : `<h1>${escaped}</h1>`;
    });
  }

  out = out.replace(EMPTY_PARAGRAPH, '').trim();
  return {
    html: out || '<p></p>',
    ...(options.promoteBoldNumbered ? { sourceHeadingTitles } : {}),
    ...(legacySourceHeadingTitles.some((t, i) => t !== sourceHeadingTitles[i])
      ? { legacySourceHeadingTitles }
      : {}),
  };
}

/** 从正文 HTML 提取 H1（正文 H1 即 Learning Point，见 PRD 12.5.2）。 */
export function extractDocxHeadings(html: string): DocxHeading[] {
  const headings: DocxHeading[] = [];
  for (const match of html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)) {
    const text = headingText(match[1] ?? '');
    if (!text) continue;
    const numbered = sectionPrefix(text);
    headings.push(
      numbered?.docxCode
        ? { code: numbered.docxCode, title: numbered.title }
        : { code: '', title: text },
    );
  }
  return headings;
}

export async function convertDocxToHtml(
  bytes: Buffer,
  options: DocxConvertOptions = {},
): Promise<DocxHtmlResult> {
  let content: ReturnType<typeof normalizeDocxContent>;
  const warnings: string[] = [];
  let imageFailed = false;
  try {
    const save = options.saveImage;
    const convertImage = save && mammoth.images.imgElement(async image => {
      try {
        return { src: await save(await image.readAsBuffer(), image.contentType) };
      } catch (error) {
        imageFailed = true;
        throw error;
      }
    });
    const result = await mammoth.convertToHtml(
      { buffer: bytes },
      {
        styleMap: COURSE_STYLE_MAP,
        transformDocument: transformCourseFonts,
        ...(convertImage ? { convertImage } : {}),
      },
    );
    // Mammoth reports callback errors in messages and can still return partial HTML.
    if (imageFailed || result.messages.some(message => message.type === 'error')) {
      throw new Error('Word document conversion failed.');
    }
    content = normalizeDocxContent(result.value, options);
    for (const message of result.messages) {
      if (message.type === 'warning') warnings.push(message.message);
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      html: '',
      ...(imageFailed ? { imageFailed } : {}),
      headings: [],
      warnings: [`文本课件 DOCX 解析失败：${detail}`],
    };
  }
  return { ...content, headings: extractDocxHeadings(content.html), warnings };
}
