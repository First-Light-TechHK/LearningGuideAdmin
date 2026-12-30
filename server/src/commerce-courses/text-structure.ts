import { decodeHTML, decodeHTMLAttribute } from 'entities';

/**
 * 文本模式的结构（PRD 12.5.2）：只有 Heading 1 是学习点（LP），H1 文字即 LP 标题，
 * H2 及以下是正文里的小标题。
 *
 * 这里只放纯函数，不碰数据库：完成度规则、LP 同步和导入都用同一份解析。
 *
 * 服务端保存时在每个 H1 上盖一个 `data-lp="T3"` 章（stampLearningPoints），
 * 下次保存时按章认出"这是同一个 LP"，改标题也不会换编号。
 */

export interface TextHeading {
  /** H1 上的 data-lp 章；还没盖过章（新写的标题）时为 null。 */
  code: string | null;
  /** H1 的文字；空标题保留为空字符串，由调用方决定怎么提示。 */
  title: string;
  /** Unstamped snapshots used stripHtml for identity before inline display normalization. */
  legacyTitle?: string;
  /** 这个 H1 到下一个 H1（或文末）之间有没有文字；展品卡片里的字不算。 */
  hasBody: boolean;
  /** 在所有 H1 里的位置，从 0 起，空标题也占位。 */
  index: number;
}

const HEADING = /<h1(?=[\t\n\f\r >])((?:[^<>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/h1\s*>/gi;
// Consume quoted values whole so title="Note data-lp='T5'" cannot claim
// another point. The editor reads the first real attribute via getAttribute.
const STAMP_OR_QUOTED =
  /"[^"]*"|'[^']*'|([\t\n\f\r ]data-lp)(?=[\t\n\f\r =>/]|$)(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"([^"]*)"|'([^']*)'|([^\t\n\f\r >]+)))?/gi;

function readStamp(attributes: string): string | null {
  for (const [, name, double, single, bare] of attributes.matchAll(STAMP_OR_QUOTED)) {
    if (name) return decodeHTMLAttribute(double ?? single ?? bare ?? '').trim() || null;
  }
  return null;
}

function withoutStamps(attributes: string): string {
  return attributes.replace(STAMP_OR_QUOTED, (text, name) => name ? '' : text);
}

const SAFE_CODE = /^[\w.-]+$/;

export function stripHtml(value: string): string {
  return value
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

const HEADING_NON_TEXT =
  /<!--[\s\S]*?-->|<(script|style)\b(?:[^<>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/\1\s*>/gi;
const HTML_TAG = /<\/?([a-z][\w:-]*)(?:[^<>"']|"[^"]*"|'[^']*')*>/gi;

// Inline formatting may split a single word across runs. Only a line
// break separates their text; decode escaped text exactly once.
export function headingText(html: string): string {
  const source = html.replace(HEADING_NON_TEXT, '');
  let start = 0;
  let title = '';
  for (const tag of source.matchAll(HTML_TAG)) {
    title += decodeHTML(source.slice(start, tag.index));
    if (tag[1].toLowerCase() === 'br') title += ' ';
    start = tag.index! + tag[0].length;
  }
  return (title + decodeHTML(source.slice(start)))
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseTextStructure(
  html: string | null | undefined,
): TextHeading[] {
  if (!html) return [];
  const matches = [...html.matchAll(HEADING)];
  return matches.map((match, index) => {
    const start = (match.index ?? 0) + match[0].length;
    const end =
      index + 1 < matches.length
        ? (matches[index + 1].index ?? html.length)
        : html.length;
    const body = stripHtml(mapExhibitFigures(html.slice(start, end), () => ' '));
    const title = headingText(match[2] ?? '');
    const legacyTitle = stripHtml(match[2] ?? '');
    return {
      code: readStamp(match[1]),
      title,
      ...(legacyTitle !== title ? { legacyTitle } : {}),
      hasBody: body.length > 0,
      index,
    };
  });
}

/**
 * 按 H1 把正文切成学习点段落（PRD 12.5.2）：每段从该 H1 起（含）到下一个 H1 起之前，
 * 最后一段到文末；第一个 H1 之前的内容（导语）并入第一段。没有 H1 时返回空数组，
 * 段落数与 parseTextStructure 解析出的 H1 一一对应。
 */
export function splitTextPointSegments(html: string): string[] {
  const matches = [...html.matchAll(HEADING)];
  return matches.map((match, index) => {
    const start = index === 0 ? 0 : (match.index ?? 0);
    const end =
      index + 1 < matches.length
        ? (matches[index + 1].index ?? html.length)
        : html.length;
    return html.slice(start, end);
  });
}

// A title change cannot move a bookmark ID or the last public section.
// Apply the old comparison to the entire document, including its ambiguities.
type HeadingKey = Pick<TextHeading, 'code' | 'title' | 'legacyTitle'>;
function identityHeading<T extends HeadingKey>(heading: T): T {
  return heading.legacyTitle === undefined ? heading : { ...heading, title: heading.legacyTitle };
}

const SECTION_NUMBER = /^(\d+(?:\.\d+)*)(?:[.、](?!\d)\s*|\s+)(?=\S)/;

// Compare every explicit section number, including "12.Intro" and "12、研究".
// Only whitespace-separated prefixes historically generated DOCX point IDs.
export function sectionPrefix(title: string) {
  const prefix = SECTION_NUMBER.exec(title);
  return prefix && {
    number: prefix[1],
    title: title.slice(prefix[0].length),
    docxCode: prefix[0].endsWith(' ') ? prefix[1] : undefined,
  };
}

function headingParts(value: string) {
  const title = value.normalize('NFC').trim().replace(/\s+/g, ' ');
  return sectionPrefix(title) ?? { number: undefined, title };
}

/** Word can retain a section number in the H1 but omit it in the LP row.
 * Two different explicit numbers are never interchangeable. */
export function sameTextHeading(title: string, expected: string): boolean {
  const actual = headingParts(title);
  if (!actual.title) return false;
  return [expected, stripHtml(expected)].some((candidate) => {
    const other = headingParts(candidate);
    return (
      actual.title === other.title &&
      (!actual.number || !other.number || actual.number === other.number)
    );
  });
}

/**
 * Only use the importer's relaxed comparison for a fully aligned document.
 * Require a unique title on both sides, no conflicting stamp or number and
 * no duplicate LP codes. An isolated resemblance is not a preview boundary.
 */
function alignedTextRows<Row extends { code: string; title: string }>(
  headings: ReadonlyArray<Pick<TextHeading, 'code' | 'title'>>,
  rows: ReadonlyArray<Row>,
): Array<Row | null> {
  if (headings.length !== rows.length) return [];
  const codes = new Set<string>();
  const titles = new Set<string>();
  const duplicates = new Set<string>();
  const names: string[] = [];
  for (const [index, heading] of headings.entries()) {
    const row = rows[index];
    if (typeof row?.code !== 'string' || typeof row.title !== 'string')
      return [];
    const code = row.code.trim().toLowerCase();
    if (!code || codes.has(code) || (heading.code && heading.code !== row.code))
      return [];
    codes.add(code);
    if (!sameTextHeading(heading.title, row.title)) return [];
    const name = headingParts(heading.title).title;
    if (titles.has(name)) duplicates.add(name);
    titles.add(name);
    names.push(name);
  }
  return rows.map((row, index) => (duplicates.has(names[index]) ? null : row));
}

// Validate and bind against exactly the same document. An unstampable
// display-only match is unsafe: it could claim a later legacy heading.
export function importedHeadingCodes(
  headings: ReadonlyArray<TextHeading>,
  points: ReadonlyArray<{ code: string; heading: string }>,
): Array<string | null> {
  const rows = points.map(point => ({ code: point?.code, title: point?.heading }));
  const current = alignedTextRows(headings, rows);
  const aligned = current.length
    ? current
    : alignedTextRows(headings.map(identityHeading), rows);
  return headings.map((heading, index) => {
    const row = aligned[index];
    if (heading.code || !row || row.title === identityHeading(heading).title || !SAFE_CODE.test(row.code))
      return heading.code;
    return row.code;
  });
}

/** Bind a validated import's numbered headings at write time. Historical
 * snapshots are read-only and keep their original ordinal content IDs. */
export function bindImportedHeadings(
  html: string,
  points: ReadonlyArray<{ code: string; heading: string }>,
): string {
  const headings = parseTextStructure(html);
  const codes = importedHeadingCodes(headings, points);
  return codes.some((code, i) => code !== headings[i].code)
    ? stampLearningPoints(html, codes)
    : html;
}

/**
 * 试看截止点所在的 H1 位置（从 0 起，与 parseTextStructure 的 index 一致）。
 * 带 data-lp 章的 H1 优先且必须唯一；否则按学习点标题唯一匹配无章 H1。
 * 没有截止点、匹配不到或有歧义时返回 null——绝不把整篇文章当作试看。
 */
export function previewCutoffHeading(
  source: ReadonlyArray<HeadingKey & Pick<TextHeading, 'index'>>,
  code: string | null | undefined,
  points: ReadonlyArray<{ code: string; title: string }>,
): number | null {
  if (!code) return null;
  const headings = source.map(identityHeading);
  const stamped = headings.filter((heading) => heading.code === code);
  if (stamped.length > 1) return null;
  if (stamped.length === 1) return stamped[0].index;
  const candidates = points.filter((row) => row.code === code);
  if (candidates.length !== 1 || typeof candidates[0].title !== 'string')
    return null;
  const point = candidates[0];
  const named = headings.filter(
    (heading) => !heading.code && sameTextHeading(heading.title, point.title),
  );
  if (named.length !== 1) return null;
  const target = named[0];
  if (target.title === point.title) return target.index;
  const position = headings.indexOf(target);
  return alignedTextRows(headings, points)[position] === point
    ? target.index
    : null;
}

/**
 * Text up to and including a configured learning point. Stamps take precedence
 * over historical titles. An ambiguous boundary never grants the whole article.
 */
export function previewTextThroughPoint(
  html: string,
  code: string | null,
  points: ReadonlyArray<{ code: string; title: string }>,
): string {
  if (!code) return '';
  const matches = [...html.matchAll(HEADING)];
  const cutoff = previewCutoffHeading(parseTextStructure(html), code, points);
  if (cutoff === null) return '';
  return html.slice(0, matches[cutoff + 1]?.index ?? html.length);
}

type ExhibitReference = { id: string; code: string };

// As with data-lp, consume complete quoted values. Text such as
// alt="a > b data-exhibit-id='example'" is part of the caption, not a link.
const EXHIBIT_OR_QUOTED =
  /"[^"]*"|'[^']*'|[\t\n\f\r ]data-exhibit-(id|code)\s*=\s*(?:"([^"]*)"|'([^']*)')?/gi;

function exhibitTag(tag: string) {
  if (!/data-exhibit-(?:code|id)/i.test(tag)) return null;
  let id: string | undefined;
  let code: string | undefined;
  let found = false;
  const markup = tag.replace(EXHIBIT_OR_QUOTED, (text, field, double, single) => {
    if (!field) return text;
    found = true;
    const value = double ?? single;
    // Leave malformed references visible to save validation, never resolve them.
    if (value === undefined) return text;
    if (field.toLowerCase() === 'id') id ??= value.trim();
    else code ??= value.trim();
    return '';
  });
  return found ? { id: id ?? '', code: code ?? '', markup } : null;
}

function mapExhibitFigures(
  html: string,
  render: (ref: ExhibitReference) => string | undefined,
) {
  return html.replace(
    /(<figure\b(?:[^<>"']|"[^"]*"|'[^']*')*>)[\s\S]*?<\/figure>/gi,
    (figure, tag: string) => {
      const ref = exhibitTag(tag);
      return ref ? render(ref) ?? figure : figure;
    },
  );
}

export function projectTextExhibits(
  html: string,
  resolve: (ref: ExhibitReference) => string | undefined,
) {
  const cards = mapExhibitFigures(html, (ref) => {
    const id = resolve(ref);
    return id ? `<div data-exhibit-card="${id}"></div>` : undefined;
  });
  return cards.replace(HTML_TAG, (tag, name: string) => {
    if (tag[1] === '/' || name.toLowerCase() === 'figure') return tag;
    const ref = exhibitTag(tag);
    if (!ref) return tag;
    const id = resolve(ref);
    return id
      ? ref.markup.replace(/\s*(\/?)>$/, ` data-exhibit-card="${id}"$1>`)
      : ref.markup;
  });
}

/**
 * 正文里这个展品的每张卡片在第几个 H1 之下（从 1 起；在第一个 H1 之前是 0），按出现顺序，
 * 同一展品出现几次就有几项。卡片按它的 `data-exhibit-id` 或 `data-exhibit-code` 认。
 * 删除展品时据此告诉用户"在哪一课的哪个学习点里用着"。
 */
export function exhibitCardPositions(
  html: string | null | undefined,
  exhibit: { id: string; code: string },
): number[] {
  return exhibitCards(html)
    .filter((card) => card.id === exhibit.id || card.code === exhibit.code)
    .map((card) => card.position);
}

export function exhibitCards(html: string | null | undefined) {
  if (!html) return [];
  const cards: Array<{ id: string; code: string; position: number }> = [];
  let headings = 0;
  for (const [tag, name] of html.matchAll(HTML_TAG)) {
    if (tag[1] === '/') continue;
    if (name.toLowerCase() === 'h1') {
      headings += 1;
      continue;
    }
    const ref = exhibitTag(tag);
    if (ref) cards.push({ id: ref.id, code: ref.code, position: headings });
  }
  return cards;
}

/**
 * 把这次保存的每个 H1 对到库里已有的 TEXT 学习点行（D2 的认人顺序）：
 * 1) 先按章：H1 带着某一行的 code 就是那一行，改了标题也一样；一行只认一次；
 * 2) 没有章的 H1 再按标题：从前往后认第一条还没被认走、标题相同的行（标题重复也能一一对上）；
 * 3) 导入的标题只差编号或格式时，整篇顺序一致且匹配唯一才复用；其余得到 null。
 * 带了章但这一章已被别的 H1 用掉（复制粘贴出来的标题）或库里没有这一行的，按新标题处理，
 * 不去按标题抢别人的行。返回值与 headings 一一对应。
 */
export function matchTextPoints<
  Row extends { id: string; code: string; title: string },
>(
  source: ReadonlyArray<HeadingKey>,
  rows: ReadonlyArray<Row>,
): Array<Row | null> {
  const headings = source.map(identityHeading);
  const byCode = new Map(rows.map((row) => [row.code, row]));
  const used = new Set<string>();
  const result: Array<Row | null> = headings.map(() => null);

  for (const [position, heading] of headings.entries()) {
    if (!heading.code) continue;
    const row = byCode.get(heading.code);
    if (row && !used.has(row.id)) {
      used.add(row.id);
      result[position] = row;
    }
  }
  for (const [position, heading] of headings.entries()) {
    if (heading.code) continue;
    const row = rows.find(
      (candidate) =>
        !used.has(candidate.id) && candidate.title === heading.title,
    );
    if (row) {
      used.add(row.id);
      result[position] = row;
    }
  }
  if (result.some((row, index) => !row && !headings[index].code)) {
    for (const [index, row] of alignedTextRows(headings, rows).entries()) {
      if (!row || result[index] || headings[index].code || used.has(row.id))
        continue;
      result[index] = row;
      used.add(row.id);
    }
  }
  return result;
}

/** 去掉所有学习点章：内容指纹不看章，只盖章不会让草稿变成"有改动"。 */
export function stripLearningPointStamps(html: string): string {
  return html.replace(HTML_TAG, withoutStamps);
}

/**
 * 按顺序给每个 H1 盖上学习点编号；已有的章先去掉再写，所以重复盖章结果不变。
 * codes 比 H1 少时，多出来的 H1 不带章；带引号、尖括号等写进属性会破坏 HTML 的编号也不盖章
 * （导入的编号可以是任意文字），这样的 H1 下次保存时按标题认人。
 */
export function stampLearningPoints(
  html: string,
  codes: ReadonlyArray<string | null | undefined>,
): string {
  let position = 0;
  return html.replace(HEADING, (whole: string, attributes: string) => {
    const code = codes[position++];
    const kept = withoutStamps(attributes).trim();
    const stamp = code && SAFE_CODE.test(code) ? `data-lp="${code}"` : '';
    const joined = [kept, stamp].filter(Boolean).join(' ');
    return whole.slice(0, 3) + (joined ? ' ' + joined : '') + whole.slice(3 + attributes.length);
  });
}
