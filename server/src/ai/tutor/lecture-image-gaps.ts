import type { RetrievedChunk } from '../../ks/contract/knowledge-client';

export type ImageWikiFocus = {
  id: string;
  names: string[];
  part: string;
};

// Only use affirmative prose next to the exact exhibit, never its link text,
// another exhibit, or headings. An unanswered question is not evidence.
function attachedProse(content: string, id: string) {
  const marker = '(refobj:' + id + ')';
  const start = content.indexOf(marker);
  if (start < 0) return '';
  return content
    .slice(start + marker.length, start + marker.length + 1600)
    .trimStart()
    .replace(/\b[ap]\.m\./giu, ' ')
    .split(/\r?\n\s*\r?\n|!?\[[^\]\n]*\]\(refobj:|^#/mu, 1)[0];
}

const placeQuestion =
  /^where (?:they were|were they|he was|was he|she was|was she) ([a-z]+ed)$/iu;
const directionQuestion =
  /^which (?:way|direction) (?:they were|were they|he was|was he|she was|was she) heading$/iu;

function supported(gap: string, prose: string) {
  const place = gap.match(placeQuestion);
  if (!place && !directionQuestion.test(gap)) return false;
  const actor = gap.match(/\b(they|he|she)\b/iu)?.[1];
  return prose.split(/(?<=[.?!])\s+|\n/u).some((sentence) => {
    if (
      /[?？]|\b(?:not|never|no|false|incorrect|alleged|rumour|rumor|denied|if|whether|unclear|unknown|perhaps|allegedly|possibly|might|could|would|may|disputed)\b/iu.test(
        sentence,
      )
    )
      return false;
    if (place) {
      const assertion = sentence.match(
        /\b(they were|he was|she was) ([a-z]+ed) (?:in |at |near )(?:in )?(?:the (?:town|city|village|port) of )?/iu,
      );
      if (
        !assertion ||
        assertion[1].toLowerCase().split(' ')[0] !== actor ||
        assertion[2].toLowerCase() !== place[1].toLowerCase()
      )
        return false;
      const location = sentence.slice(
        (assertion.index ?? 0) + assertion[0].length,
      );
      return (
        /^\p{Lu}[\p{L}’-]+/u.test(location) &&
        !/^(?:January|February|March|April|May|June|July|August|September|October|November|December|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Christmas|Easter|New Year|Spring|Summer|Autumn|Winter)\b/iu.test(
          location,
        )
      );
    }
    const movement = sentence.match(
      /\b(they|he|she) (?:(?:left|departed|set out)\b[^.!?;]{0,200},? and )?(?:headed|(?:were|was) heading) towards? (?:the )?/iu,
    );
    return (
      !!movement &&
      movement[1].toLowerCase() === actor &&
      /^\p{Lu}[\p{L}’-]+/u.test(
        sentence.slice((movement.index ?? 0) + movement[0].length),
      )
    );
  });
}

// If one of several requested facts still needs a search, reserve the same
// primary chunk that justified skipping the others.
export function imageWikiGap(
  focus: ImageWikiFocus,
  gaps: string[],
  chunks: RetrievedChunk[],
) {
  const anchor = chunks.find((chunk) =>
    chunk.content.includes('(refobj:' + focus.id + ')'),
  );
  const prose = anchor ? attachedProse(anchor.content, focus.id) : '';
  const normalize = (s: string) =>
    s
      .trim()
      .toLowerCase()
      .replace(/^the /u, '')
      .replace(/[.?!。？！]+$/u, '');
  const names = focus.names.map(normalize);
  const terms = gaps.filter(
    (gap) => gap.trim() && !names.includes(normalize(gap)),
  );
  const questions = focus.part
    .split(/\s+and\s+|[?？]\s*/iu)
    .map((q) => q.trim().replace(/^explain\s+/iu, ''))
    .filter(
      (q) =>
        placeQuestion.test(normalize(q)) ||
        directionQuestion.test(normalize(q)),
    );
  // Coverage may return the entire measurement request. The main search
  // included the image title, so the unanchored measurement is still useful.
  if (
    !terms.length &&
    /(?:\bexact (?:speed|distance|height|weight|length|duration)\b|精确(?:速度|时速|距离|高度|重量|长度|时长))/iu.test(
      focus.part,
    )
  )
    terms.push(focus.part);
  let retained: RetrievedChunk | undefined;
  let gap: string | undefined;
  for (const term of new Set([...terms, ...questions])) {
    if (supported(normalize(term), prose)) retained = anchor;
    else gap ??= term;
  }
  const name = gaps.find((term) => names.includes(normalize(term)));
  return { gap: gap ?? (anchor ? undefined : name), retained };
}
