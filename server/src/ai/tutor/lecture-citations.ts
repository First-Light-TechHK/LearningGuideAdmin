interface CitationPage {
  pageId?: string | null;
  pageTitle: string;
  heading: string | null;
}

type Entry = { key: string; title: string };

function label(text: string) {
  return text
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/\[(\d+)\]/gu, '［$1］');
}

// Per turn (one release). Keep the model's evidence references for follow-ups;
// the visible numbers identify sources, not passages, and are assigned on use.
export class LectureCitations {
  private readonly entries = new Map<number, Entry>();
  private readonly visible = new Map<
    string,
    { number: number; title: string }
  >();
  readonly cited = new Set<number>();
  attempted = false;
  private adjacent = new Set<number>();

  constructor(private readonly chinese: boolean) {}

  addPage(number: number, page: CitationPage) {
    const heading = label(page.heading ?? '');
    // Legacy chunks can lack page identity. A title alone cannot prove equality.
    const key = JSON.stringify(['wiki', page.pageId || number, heading]);
    const title = [label(page.pageTitle), heading].filter(Boolean).join(' — ');
    if (title) this.entries.set(number, { key, title });
  }

  addProfessor(number: number, cardId: string, question: string) {
    this.entries.set(number, {
      key: 'qa:' + cardId,
      title:
        (this.chinese ? '教授问答' : 'Professor Q&A') + ' — ' + label(question),
    });
  }

  get numbers() {
    return new Set(this.entries.keys());
  }

  get instructions() {
    if (!this.entries.size)
      return 'This turn has no numbered sources. Do not add citation numbers or a Sources section.';
    return [
      'Use only the citation numbers supplied in this turn. Cite the specific supporting passages inline as [n]. The application rebuilds the final Sources list from those citations. Use the Professor Q&A number for facts from its verified excerpts.',
      ...Array.from(this.entries, ([n, entry]) => '[' + n + '] ' + entry.title),
    ].join('\n');
  }

  separate() {
    this.adjacent.clear();
  }

  inline(numbers: string[]) {
    const result: number[] = [];
    for (const token of numbers) {
      const n = Number(token.replace(/^s/i, ''));
      const entry = this.entries.get(n);
      if (!entry) continue;
      this.cited.add(n);
      let item = this.visible.get(entry.key);
      if (!item) {
        item = { number: this.visible.size + 1, title: entry.title };
        this.visible.set(entry.key, item);
      }
      if (!this.adjacent.has(item.number)) result.push(item.number);
      this.adjacent.add(item.number);
    }
    return result.length ? '[' + result.join(', ') + ']' : '';
  }

  footer(answer: string) {
    if (!this.visible.size) return '';
    return (
      (answer.endsWith('\n\n') ? '' : answer.endsWith('\n') ? '\n' : '\n\n') +
      (this.chinese ? '来源' : 'Sources') +
      '\n' +
      Array.from(
        this.visible.values(),
        ({ number, title }) => '[' + number + '] ' + title,
      ).join('\n')
    );
  }
}

// Hold only a possible footer heading. A model
// bibliography cannot introduce new citations, even when split across deltas.
export async function* lectureBody(
  stream: AsyncIterable<string>,
  citations: LectureCitations,
) {
  let prefix = '';
  let lineStart = true;
  let footer = false;
  let fence = '';
  const heading =
    /^(?:#{1,6}\s*)?(?:\*\*)?(?:Sources|来源|参考来源)(?:\*\*)?\s*[:：]?\s*(?:\*\*)?$/iu;
  const possible = (text: string) => {
    const word = text
      .toLowerCase()
      .replace(/^#{0,6}\s*\**|\**\s*[:：]?\s*\**$/gu, '');
    return ['sources', '来源', '参考来源'].some((title) =>
      title.startsWith(word),
    );
  };
  for await (const chunk of stream) {
    let output = '';
    for (const piece of chunk.split(/(?<=\n)/u)) {
      if (!piece) continue;
      const end = piece.endsWith('\n');
      const text = prefix + (end ? piece.slice(0, -1) : piece);
      prefix = '';
      if (lineStart) {
        const trimmed = text.trim();
        if (
          !end &&
          trimmed.length < 96 &&
          (possible(trimmed) ||
            /^(`{1,2}|~{1,2})$/.test(trimmed) ||
            (footer && /^(?:[-*]\s*)?\**\[?S?\d*$/iu.test(trimmed)))
        ) {
          prefix = text;
          continue;
        }
        if (/^(`{3}|~{3})/.test(trimmed)) {
          const marker = trimmed.slice(0, 3);
          fence = fence === marker ? '' : fence || marker;
        }
        if (
          !fence &&
          (heading.test(trimmed) ||
            heading.test(trimmed.split('[', 1)[0].trim()))
        ) {
          citations.attempted = true;
          footer = true;
          lineStart = end;
          continue;
        }
        if (
          footer &&
          (!trimmed || /^(?:[-*]\s*)?\**\[S?\d+\]/iu.test(trimmed))
        ) {
          lineStart = end;
          continue;
        }
        footer = false;
      }
      if (!footer) {
        output += text + (end ? '\n' : '');
      }
      lineStart = end;
    }
    if (output) yield output;
  }
  if (prefix && !footer && (fence || !heading.test(prefix.trim())))
    yield prefix;
}
