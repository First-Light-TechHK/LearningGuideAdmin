import { BadRequestException } from '@nestjs/common';
import { DOMParser, XMLSerializer, type Element } from '@xmldom/xmldom';
import { randomUUID } from 'node:crypto';
import type JSZip from 'jszip';

const mathNs = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const wordNs = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const drawingNs = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const xmlNs = 'http://www.w3.org/XML/1998/namespace';
const maxStoredMath = 96 * 1024;
const wordMathRunProperties = new Set(
  'rPr rFonts b bCs i iCs color sz szCs spacing position kern vertAlign lang rtl cs'.split(
    ' ',
  ),
);
const drawingMathRunProperties = new Set(
  'rPr solidFill srgbClr schemeClr tint shade alpha latin ea cs sym'.split(' '),
);

export class UnsupportedWordMath extends BadRequestException {
  constructor(readonly structure: string) {
    super(`DOCX 包含暂不支持的 Word 公式结构（${structure}）`);
  }
}

function unsupported(kind: string): never {
  throw new UnsupportedWordMath(kind);
}

function mathText(value: string): string {
  const symbols: Record<string, string> = {
    '\\': '\\backslash ',
    '^': '\\textasciicircum{}',
    '~': '\\sim ',
    '|': '\\vert ',
    '<': '\\lt ',
    '>': '\\gt ',
    β: '\\beta ',
    '≈': '\\approx ',
    '≤': '\\le ',
    '≥': '\\ge ',
    '≠': '\\ne ',
    '→': '\\to ',
    '∞': '\\infty ',
    '−': '-',
    '…': '\\ldots ',
    '\u00a0': ' ',
  };
  // Excel can save default equation glyphs as mathematical Unicode characters.
  const plainMath = value.replace(
    /[ℎ\u{1D434}-\u{1D467}\u{1D6A8}-\u{1D7CB}]/gu,
    (glyph) => glyph.normalize('NFKC'),
  );
  return plainMath.replace(
    /[\\^~|<>β≈≤≥≠→∞−…\u00a0{}$&#%_]/gu,
    (ch) => symbols[ch] ?? '\\' + ch,
  );
}

function delimiter(value: string): string {
  if (['(', ')', '[', ']'].includes(value)) return value;
  const delimiters: Record<string, string> = {
    '': '.',
    '{': '\\{',
    '}': '\\}',
    '|': '\\vert ',
    '‖': '\\Vert ',
    '⟨': '\\langle ',
    '⟩': '\\rangle ',
  };
  return delimiters[value] ?? unsupported(value);
}

const operators: Record<string, string> = {
  '∑': '\\sum',
  '∏': '\\prod',
  '∐': '\\coprod',
  '∫': '\\int',
  '∬': '\\iint',
  '∭': '\\iiint',
  '∮': '\\oint',
  '∯': '\\oiint',
  '∰': '\\oiiint',
  '⋃': '\\bigcup',
  '⋂': '\\bigcap',
  '⋁': '\\bigvee',
  '⋀': '\\bigwedge',
  '⨁': '\\bigoplus',
  '⨂': '\\bigotimes',
  '⨀': '\\bigodot',
  '⨄': '\\biguplus',
  '⨆': '\\bigsqcup',
};
const namedFunctions = new Set(
  'sin cos tan cot sec csc arcsin arccos arctan sinh cosh tanh coth log ln lg exp lim limsup liminf min max inf sup det gcd Pr arg dim ker deg hom'.split(
    ' ',
  ),
);

function mathChildren(node: Element | undefined) {
  return Array.from(node?.children ?? []).filter(
    (child) => child.namespaceURI === mathNs,
  );
}

export function wordMathToLatex(node: Element): string {
  const children = mathChildren(node);
  const fields = (tag: string) => children.filter((c) => c.localName === tag);
  const field = (tag: string) => fields(tag).map(wordMathToLatex).join('');
  const property = (tag: string, fallback: string) =>
    Array.from(fields(node.localName + 'Pr')[0]?.children ?? [])
      .find((c) => c.localName === tag)
      ?.getAttributeNS(mathNs, 'val') ?? fallback;
  const enabled = (tag: string) =>
    /^(?:1|on|true)$/i.test(property(tag, '0')) ||
    mathChildren(fields(node.localName + 'Pr')[0]).some(
      (child) =>
        child.localName === tag && !child.hasAttributeNS(mathNs, 'val'),
    );
  switch (node.localName) {
    case 't':
      return mathText(node.textContent ?? '');
    case 'r': {
      const text = field('t');
      if (enabled('nor')) return `\\text{${text}}`;
      const script = property('scr', 'roman');
      const style = property('sty', 'i');
      const font = (
        {
          'double-struck': 'mathbb',
          script: 'mathcal',
          fraktur: 'mathfrak',
          'sans-serif': 'mathsf',
          monospace: 'mathtt',
        } as Record<string, string>
      )[script];
      if (!font && script !== 'roman') return unsupported('r/scr');
      const styled = font ? `\\${font}{${text}}` : text;
      if (style === 'b') return `\\mathbf{${styled}}`;
      if (style === 'bi') return `\\boldsymbol{${styled}}`;
      if (style === 'p' && !font) return `\\mathrm{${styled}}`;
      return styled;
    }
    case 'oMath':
    case 'e':
    case 'num':
    case 'den':
    case 'sup':
    case 'sub':
    case 'deg':
    case 'lim':
      return children.map(wordMathToLatex).join('');
    case 'f': {
      const type = property('type', 'bar');
      const num = field('num'),
        den = field('den');
      if (type === 'bar') return `\\frac{${num}}{${den}}`;
      if (type === 'noBar') return `\\genfrac{}{}{0pt}{}{${num}}{${den}}`;
      if (type === 'lin') return `{${num}}/{${den}}`;
      return unsupported('f/' + type);
    }
    case 'sSub':
    case 'sSup':
    case 'sSubSup': {
      const sub = field('sub');
      const sup = field('sup').replace(/^('+)$|^(′+)$/u, (marks) =>
        '\\prime '.repeat(marks.length),
      );
      return (
        '{' +
        field('e') +
        '}' +
        (sub ? `_{${sub}}` : '') +
        (sup ? `^{${sup.trim()}}` : '')
      );
    }
    case 'sPre':
      return `{}_{${field('sub')}}^{${field('sup')}}{${field('e')}}`;
    case 'rad': {
      const degree = enabled('degHide') ? '' : field('deg');
      return `\\sqrt${degree ? '[' + degree + ']' : ''}{${field('e')}}`;
    }
    case 'nary': {
      const chr = property('chr', '∫');
      const op = operators[chr] ?? unsupported('nary/' + chr);
      const location = property('limLoc', '');
      if (location && location !== 'undOvr' && location !== 'subSup')
        return unsupported('nary/limLoc');
      const lower = enabled('subHide') ? '' : field('sub');
      const upper = enabled('supHide') ? '' : field('sup');
      const placement =
        location === 'undOvr'
          ? '\\limits'
          : location === 'subSup'
            ? '\\nolimits'
            : '';
      return (
        op +
        placement +
        (lower ? `_{${lower}}` : '') +
        (upper ? `^{${upper}}` : '') +
        ' ' +
        field('e')
      );
    }
    case 'func':
      return field('fName') + ' ' + field('e');
    case 'fName': {
      const text = node.textContent?.trim() ?? '';
      return children.every((child) => child.localName === 'r')
        ? namedFunctions.has(text)
          ? '\\' + text
          : `\\operatorname{${mathText(text)}}`
        : children.map(wordMathToLatex).join('');
    }
    case 'limLow':
    case 'limUpp': {
      const text = fields('e')[0]?.textContent?.trim() ?? '';
      const name = {
        lim: 'lim',
        'lim inf': 'liminf',
        'lim sup': 'limsup',
        min: 'min',
        max: 'max',
      }[text];
      const below = node.localName === 'limLow';
      if (
        name &&
        mathChildren(fields('e')[0]).every((child) => child.localName === 'r')
      )
        return `\\${name}\\limits${below ? '_' : '^'}{${field('lim')}}`;
      return `${below ? '\\underset' : '\\overset'}{${field('lim')}}{${field('e')}}`;
    }
    case 'bar': {
      const where = property('pos', 'top');
      if (where !== 'top' && where !== 'bot')
        return unsupported('bar/' + where);
      return `\\${where === 'bot' ? 'underline' : 'overline'}{${field('e')}}`;
    }
    case 'groupChr': {
      const chr = property('chr', '⏟');
      const where = property('pos', 'bot');
      if (chr === '⏞' && where === 'top') return `\\overbrace{${field('e')}}`;
      if (chr === '⏟' && where === 'bot') return `\\underbrace{${field('e')}}`;
      return unsupported('groupChr/' + chr);
    }
    case 'acc': {
      const accents: Record<string, string> = {
        '⃗': 'vec',
        '⃑': 'overrightharpoon',
        '̂': 'hat',
        '̇': 'dot',
        '̈': 'ddot',
        '̄': 'bar',
        '̅': 'overline',
        '̃': 'tilde',
        '̌': 'check',
        '́': 'acute',
        '̀': 'grave',
        '̆': 'breve',
      };
      const symbol = property('chr', '̂');
      return `\\${accents[symbol] ?? unsupported('acc/' + symbol)}{${field('e')}}`;
    }
    case 'd':
      return (
        '\\left' +
        delimiter(property('begChr', '(')) +
        fields('e')
          .map(wordMathToLatex)
          .join(mathText(property('sepChr', '|'))) +
        '\\right' +
        delimiter(property('endChr', ')'))
      );
    case 'm': {
      const properties = fields('mPr')[0]?.getElementsByTagNameNS(mathNs, 'mc');
      const alignments = Array.from(properties ?? [], (column) => {
        const props = column.getElementsByTagNameNS(mathNs, 'mcPr')[0];
        const count = Number(
          props
            ?.getElementsByTagNameNS(mathNs, 'count')[0]
            ?.getAttributeNS(mathNs, 'val') ?? 1,
        );
        const align =
          props
            ?.getElementsByTagNameNS(mathNs, 'mcJc')[0]
            ?.getAttributeNS(mathNs, 'val') ?? 'center';
        const code = (
          { left: 'l', center: 'c', right: 'r' } as Record<string, string>
        )[align];
        if (!code || !Number.isSafeInteger(count) || count < 1 || count > 64)
          return unsupported('m/mc');
        return code.repeat(count);
      }).join('');
      const array = /[lr]/.test(alignments);
      const env = array ? 'array' : 'matrix';
      return (
        `\\begin{${env}}${array ? '{' + alignments + '}' : ''}` +
        fields('mr').map(wordMathToLatex).join(' \\\\ ') +
        `\\end{${env}}`
      );
    }
    case 'mr':
      return fields('e')
        .map((cell) => '{' + wordMathToLatex(cell) + '}')
        .join(' & ');
    case 'eqArr': {
      let aligned = false;
      const rows = fields('e').map((row) =>
        mathChildren(row)
          .map((part) => {
            if (
              part.localName !== 'r' ||
              part.getElementsByTagNameNS(mathNs, 'nor').length
            )
              return wordMathToLatex(part);
            const text = part.textContent ?? '';
            if (text.includes('#')) return unsupported('eqArr/number');
            if (!text.includes('&')) return wordMathToLatex(part);
            aligned = true;
            return text.split('&').map(mathText).join('&');
          })
          .join(''),
      );
      const env = aligned ? 'aligned' : 'gathered';
      return `\\begin{${env}}` + rows.join(' \\\\ ') + `\\end{${env}}`;
    }
    case 'borderBox': {
      const hide = ['hideTop', 'hideBot', 'hideLeft', 'hideRight'].map(enabled);
      const strikes = ['strikeBLTR', 'strikeTLBR', 'strikeH', 'strikeV'].map(
        enabled,
      );
      const body = field('e');
      if (hide.every((value) => !value) && strikes.every((value) => !value))
        return `\\boxed{${body}}`;
      if (hide.every(Boolean) && !strikes[2] && !strikes[3]) {
        if (strikes[0] && strikes[1]) return `\\xcancel{${body}}`;
        if (strikes[0]) return `\\cancel{${body}}`;
        if (strikes[1]) return `\\bcancel{${body}}`;
      }
      return unsupported('borderBox/properties');
    }
    default:
      return unsupported(node.localName ?? node.tagName);
  }
}

export function isolateWordMath(equation: Element, preserveDrawing = false) {
  const parent = equation.parentElement;
  const root =
    parent?.namespaceURI === mathNs && parent.localName === 'oMathPara'
      ? parent
      : equation;
  const doc = new DOMParser().parseFromString(
    `<m:${root.localName} xmlns:m="${mathNs}" xmlns:w="${wordNs}"/>`,
    'application/xml',
  );
  const result = doc.documentElement!;
  let remaining = 4096;
  const copy = (source: Element, target: Element, depth: number) => {
    if (depth > 64 || --remaining < 0) unsupported('equation size');
    for (const attr of Array.from(source.attributes)) {
      const namespace = attr.namespaceURI;
      if (
        namespace === mathNs ||
        namespace === wordNs ||
        (preserveDrawing && source.namespaceURI === drawingNs && !namespace) ||
        (namespace === xmlNs && attr.localName === 'space')
      ) {
        if (!namespace) {
          target.setAttribute(attr.name, attr.value);
          continue;
        }
        const prefix =
          namespace === mathNs ? 'm' : namespace === wordNs ? 'w' : 'xml';
        target.setAttributeNS(
          namespace,
          `${prefix}:${attr.localName}`,
          attr.value,
        );
      }
    }
    if (source.namespaceURI === mathNs && source.localName === 't') {
      target.appendChild(doc.createTextNode(source.textContent ?? ''));
      return;
    }
    for (const child of Array.from(source.children)) {
      const { namespaceURI: ns, localName } = child;
      if (
        !localName ||
        (ns !== mathNs &&
          (ns !== wordNs || !wordMathRunProperties.has(localName)) &&
          (!preserveDrawing ||
            ns !== drawingNs ||
            !drawingMathRunProperties.has(localName)))
      )
        continue;
      const node = doc.createElementNS(
        ns,
        `${ns === mathNs ? 'm' : ns === drawingNs ? 'a' : 'w'}:${localName}`,
      );
      copy(child, node, depth + 1);
      target.appendChild(node);
    }
  };
  copy(root, result, 0);
  const xml = new XMLSerializer().serializeToString(result);
  if (Buffer.byteLength(xml) > maxStoredMath) unsupported('equation size');
  return xml;
}

export function storedWordMath(xml: string): Element | undefined {
  if (!xml || Buffer.byteLength(xml) > maxStoredMath) return;
  try {
    const doc = new DOMParser({
      onError: () => {
        unsupported('XML');
      },
    }).parseFromString(xml, 'application/xml');
    const root = doc.documentElement;
    if (
      doc.doctype ||
      root?.namespaceURI !== mathNs ||
      !['oMath', 'oMathPara'].includes(root.localName ?? '')
    )
      return;
    const equations = root.getElementsByTagNameNS(mathNs, 'oMath');
    const equation =
      root.localName === 'oMath'
        ? equations.length === 0
          ? root
          : undefined
        : equations.length === 1 && equations[0].parentNode === root
          ? equations[0]
          : undefined;
    if (equation && isolateWordMath(equation, true) === xml) return root;
  } catch {
    return;
  }
}

/** 使用普通文本占位，避免 DOCX → HTML → Markdown 的中间步骤吞掉公式或转义 LaTeX。 */
export async function prepareDocxMath(zip: JSZip, original: Buffer) {
  const prefix = 'WordMath' + randomUUID().replaceAll('-', '') + 'N';
  const formulas: { body: string; display: boolean }[] = [];
  const part = zip.file('word/document.xml');
  if (part) {
    const xml = await part.async('string');
    if (xml.includes(mathNs) && /<(?:[\w.-]+:)?oMath[\s/>]/.test(xml)) {
      const doc = new DOMParser().parseFromString(xml, 'application/xml');
      const equations = Array.from(doc.getElementsByTagNameNS(mathNs, 'oMath'));
      const paragraphs = Array.from(
        doc.getElementsByTagNameNS(mathNs, 'oMathPara'),
      );
      for (const equation of equations) {
        const body = wordMathToLatex(equation).trim();
        if (!body) unsupported('空公式');
        const parent = equation.parentElement;
        const display =
          parent?.localName === 'oMathPara' ||
          (parent?.localName === 'p' &&
            Array.from(parent.children).every(
              (child) =>
                child === equation ||
                (child.namespaceURI === wordNs && child.localName === 'pPr'),
            ));
        const index = formulas.push({ body, display }) - 1;
        const run = doc.createElementNS(wordNs, 'w:r');
        const text = doc.createElementNS(wordNs, 'w:t');
        text.appendChild(doc.createTextNode(prefix + index + 'End'));
        run.appendChild(text);
        equation.parentNode!.replaceChild(run, equation);
      }
      for (const paragraph of paragraphs) {
        const parent = paragraph.parentNode!;
        for (const run of Array.from(paragraph.children)) {
          if (run.namespaceURI === wordNs) parent.insertBefore(run, paragraph);
        }
        parent.removeChild(paragraph);
      }
      if (equations.length)
        zip.file(part.name, new XMLSerializer().serializeToString(doc));
    }
  }
  return {
    buffer: formulas.length
      ? await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
      : original,
    restore(markdown: string) {
      if (!formulas.length) return markdown;
      const seen = new Set<number>();
      let tableDepth = 0;
      const result = markdown.replace(
        new RegExp('<table\\b[^>]*>|</table>|' + prefix + '(\\d+)End', 'gi'),
        (match: string, id: string | undefined, offset: number) => {
          if (id === undefined) {
            tableDepth += match.startsWith('</') ? -1 : 1;
            return match;
          }
          const index = Number(id);
          const { body, display } = formulas[index];
          seen.add(index);
          if (tableDepth > 0) {
            const escaped = body
              .replaceAll('&', '&amp;')
              .replaceAll('<', '&lt;')
              .replaceAll('>', '&gt;');
            return `<code class="language-math math-${display ? 'display' : 'inline'}">${escaped}</code>`;
          }
          if (
            display &&
            !markdown
              .slice(markdown.lastIndexOf('\n', offset - 1) + 1, offset)
              .trim()
          )
            return '\n\n$$\n' + body + '\n$$\n\n';
          const next = markdown[offset + match.length] ?? '';
          return '$' + body + '$' + (/[A-Za-z0-9]/.test(next) ? ' ' : '');
        },
      );
      if (seen.size !== formulas.length)
        throw new BadRequestException(
          `DOCX 公式导入不完整（${seen.size}/${formulas.length}），请检查原文`,
        );
      return result.trim();
    },
  };
}
