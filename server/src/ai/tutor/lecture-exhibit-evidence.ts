import { retrievalTerms } from '../../common/retrieval-terms';
import type { LectureExhibit } from './lecture-exhibits';

const summaryLimit = 4;
const generic = new Set(
  'image picture diagram exhibit figure illustration chart map show see display from give with where 图片 地图 展示 显示'.split(
    ' ',
  ),
);

// This ranks descriptions within the already linked set. It never chooses a
// teaching route, grants a reference or changes which exhibit has focus.
function relevantImage(items: LectureExhibit[], queries: string[]) {
  // A term and its translation must not count as two independent clues.
  const queryTerms = queries.map((query) =>
    retrievalTerms(query).filter((term) => !generic.has(term)),
  );
  if (!queryTerms.some((terms) => terms.length >= 2)) return;
  let best = 1;
  let winner: LectureExhibit | undefined;
  for (const item of items) {
    if (item.ref.kind !== 'image') continue;
    const terms = new Set(
      [...item.names, item.ref.label, ...Object.values(item.summary)].flatMap(
        retrievalTerms,
      ),
    );
    const score = Math.max(
      ...queryTerms.map(
        (query) => query.filter((term) => terms.has(term)).length,
      ),
    );
    if (score > best) {
      best = score;
      winner = item;
    } else if (score === best) winner = undefined;
  }
  return winner;
}

export function selectWikiExhibitEvidence(
  linked: LectureExhibit[],
  queries: string[],
) {
  const summaries = linked.slice(0, summaryLimit);
  const priority = relevantImage(linked, queries);
  if (priority && !summaries.includes(priority)) {
    // Only replace a lower-priority image. Preserve formula and table slots.
    const index = summaries.findLastIndex((item) => item.ref.kind === 'image');
    if (index < 0) return { summaries };
    summaries[index] = priority;
  }
  return { summaries, priority };
}
