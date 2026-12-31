import type { LectureEntries, resolveOrderedLecture } from './ordered-lecture';
import { literalMarkdown } from './lecture-references';
import { requestedExamples } from './professor-qa-coverage';

type Ordered = Awaited<ReturnType<typeof resolveOrderedLecture>>;
type Span = { start: number; end: number; owner: number };

const sentences = new Intl.Segmenter('en', { granularity: 'sentence' });
const dependsOnTitle =
  /^(?:(?:as|by|because|he|she|it|they|this|these|the former|the latter|the first|first|firstly|secondly|thirdly|in (?:two|three|several) ways|differently)\b|(?:他|她|它|这就|因为|首先|其次|第二[，、]))/iu;
const ordinal =
  /^(?:second(?:ly)?|third(?:ly)?|finally)[,:]|^(?:其次|第二|第三|最后)[，、]/iu;
const qualification =
  /^(?:but only|only if|only when|except (?:if|when|for)|unless|this (?:assumes|requires|excludes|holds only))\b|^(?:但仅|仅当|除非|前提是|条件是)/iu;

// Protect complete Markdown paragraphs and display math spanning blank lines.
function structuralBlocks(body: string) {
  const blocks: { start: number; end: number }[] = [];
  for (const match of body.matchAll(
    /(\$\$|\x60\x60\x60|~~~|\*\*|__)[\s\S]*?\1|\\\[[\s\S]*?\\\]|\$[^\n$]+\$/gu,
  )) {
    blocks.push({ start: match.index, end: match.index + match[0].length });
  }
  let start = 0;
  for (const separator of body.matchAll(/\r?\n[ \t]*\r?\n|$/gu)) {
    const end = separator.index;
    if (
      /^(?:[ \t]*(?:[-*+]|\d+[.)]|>|#{1,6})\s|\s*!\[|.*\|)/mu.test(
        body.slice(start, end),
      )
    ) {
      blocks.push({ start, end });
    }
    start = end + separator[0].length;
  }
  return blocks;
}

function locateExcerpts(
  body: string,
  owners: number[],
  { approved }: Ordered,
  incomplete: Set<number>,
) {
  const spans: Span[] = [];
  const segments = sentences.segment(body);
  const blocks = structuralBlocks(body);
  for (const owner of owners) {
    const item = approved[owner];
    for (const quote of item.excerpts ?? [item.text]) {
      const index = body.indexOf(quote);
      if (!quote.trim() || index < 0 || body.indexOf(quote, index + 1) >= 0) {
        incomplete.add(owner);
        continue;
      }
      const first = segments.containing(index);
      const last = segments.containing(index + quote.length - 1);
      let start = first?.index ?? index;
      let end = last ? last.index + last.segment.length : index + quote.length;
      if (
        start > 0 &&
        item.coverage === 'partial' &&
        /^(?:(?:he|she|they)\b|[他她]们?)/iu.test(body.slice(start).trimStart())
      ) {
        const previous = segments.containing(start - 1);
        if (
          previous &&
          !/\n/u.test(previous.segment) &&
          !blocks.some(
            (block) => previous.index < block.end && block.start < start,
          )
        )
          start = previous.index;
      }
      const next = segments.containing(end);
      if (next && qualification.test(next.segment.trimStart())) {
        end = next.index + next.segment.length;
      }
      if (ordinal.test(body.slice(start).trimStart())) {
        const before = body.slice(0, start);
        const prior = [
          ...before.matchAll(/(?:^|\s)(?:first(?:ly)?[,:]|首先|第一[，、])/giu),
        ].at(-1);
        start = prior
          ? (segments.containing(prior.index + prior[0].search(/\S/u))?.index ??
            0)
          : 0;
        if (
          /^in (?:two|three|several) ways\.\s*$/iu.test(before.slice(0, start))
        )
          start = 0;
      }
      for (const block of blocks) {
        if (start < block.end && end > block.start) {
          start = Math.min(start, block.start);
          end = Math.max(end, block.end);
        }
      }
      while (/\s/u.test(body[start] ?? '')) start++;
      while (/\s/u.test(body[end - 1] ?? '')) end--;
      spans.push({ start, end, owner });
    }
  }
  const merged: Span[] = [];
  for (const span of spans.sort((a, b) => a.start - b.start)) {
    const previous = merged.at(-1);
    if (previous && previous.end > span.start) {
      previous.end = Math.max(previous.end, span.end);
      previous.owner = Math.min(previous.owner, span.owner);
    } else {
      merged.push(span);
    }
  }
  return merged;
}

// A single sentence can enumerate several examples. Such a passage can
// support a focused explanation but cannot be delivered as the one example.
export function needsExampleSelection(item: Ordered['approved'][number]) {
  return (
    item.source === 'qa_retrieval' &&
    requestedExamples(item.question) === 1 &&
    !/\b(?:quote|verbatim)\b|原文|原话/iu.test(item.question) &&
    /,\s+[^.?!\n,]{1,150},?\s+(?:and|or)\s|、[^。？！\n]{1,80}[、和及]|(?:^|\n)\s*(?:2[.)]|[-*+]\s.+\n\s*[-*+]\s)/imu.test(
      item.text,
    )
  );
}

// The caller supplies one authorised release. Coalesce only positions from the
// same published answer. Identical text on different cards keeps both sources.
export function prepareLectureExcerpts(
  ordered: Ordered,
  references: LectureEntries['references'],
): Ordered {
  const groups = new Map<string, number[]>();
  const prepared = new Map<number, Ordered['approved'][number]>();
  const incomplete = new Set<number>();
  ordered.approved.forEach((item, index) => {
    if (item.source === 'definition') {
      prepared.set(index, item);
      return;
    }
    // 只供讲解的证据不可被同卡片的直接交付区间吸收，反之亦然。
    const group = JSON.stringify([item.cardId, !!item.supporting]);
    const owners = groups.get(group) ?? [];
    owners.push(index);
    groups.set(group, owners);
  });
  for (const owners of groups.values()) {
    const { original, title } = ordered.approved[owners[0]];
    if (owners.some((i) => ordered.approved[i].original !== original)) {
      owners.forEach((i) => incomplete.add(i));
      continue;
    }
    const full = owners.find((i) => {
      const item = ordered.approved[i];
      return item.excerpts?.includes(original) ?? item.text === original;
    });
    const spans =
      full === undefined
        ? locateExcerpts(original, owners, ordered, incomplete)
        : [{ start: 0, end: original.length, owner: owners[0] }];
    for (const owner of owners) {
      const selected = spans.filter((span) => span.owner === owner);
      if (!selected.length) continue;
      const item = ordered.approved[full ?? owner];
      const excerpts = selected.map(({ start, end }) =>
        original.slice(start, end),
      );
      const body = excerpts.join('\n\n');
      const text = dependsOnTitle.test(body.trimStart())
        ? literalMarkdown(title) + '\n\n' + body
        : body;
      prepared.set(owner, {
        ...item,
        text,
        excerpts,
        references: references(body),
        coverage: incomplete.has(owner) ? 'partial' : item.coverage,
      });
    }
  }
  return {
    ...ordered,
    approved: ordered.approved.flatMap((_, index) => prepared.get(index) ?? []),
    gaps: [
      ...new Set([
        ...ordered.gaps,
        ...[...incomplete].map((index) => ordered.approved[index].question),
      ]),
    ],
  };
}
