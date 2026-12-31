import { retrievalTerms } from '../../common/retrieval-terms';
import { ChunkingService } from '../../knowledge/chunking.service';
import {
  isApplicationAssessmentPage,
  type KnowledgeRelease,
  type RetrievedChunk,
} from '../../ks/contract/knowledge-client';
import { beforePublishedQuestions } from './lecture-question-reference';
import type { ApprovedPart } from './ordered-lecture';

export function hasConceptGap(
  parts: Pick<ApprovedPart, 'supporting' | 'remainingRequirements'>[] = [],
) {
  return (
    parts.length > 0 &&
    parts.every(
      (part) =>
        part.supporting &&
        part.remainingRequirements?.length === 1 &&
        part.remainingRequirements[0].context === 'current_question' &&
        (part.remainingRequirements[0].type === 'mechanism' ||
          part.remainingRequirements[0].type === 'conclusion'),
    )
  );
}

const noise = new Set(
  'according being did say says think should would their these those everyone people who when where which there have has had from with into your give some'.split(
    ' ',
  ),
);

function stem(word: string) {
  if (word.length > 5 && /(?:sh|ch|nd|er|ct|ss)ed$/.test(word)) {
    return word.slice(0, -2);
  }
  return word.length > 4 && /[^siu]s$/.test(word) ? word.slice(0, -1) : word;
}

function words(text: string) {
  return (text.toLowerCase().match(/\p{L}+/gu) ?? []).map(stem);
}

// 仅决定哪一段值得读，不据此判断命题真伪。名单中的人名不等同于专门解释该人物的条目。
function passageScorer(query: string) {
  const text = query.normalize('NFKC').replace(/['’]s\b/gi, '');
  const terms = new Set(
    retrievalTerms(text)
      .filter((word) => word.length >= 3 && !noise.has(word))
      .map(stem),
  );
  const names = new Set(
    (text.match(/\b[A-Z][a-z]{3,}\b/g) ?? [])
      .map((name) => stem(name.toLowerCase()))
      .filter((name) => terms.has(name)),
  );
  if (terms.size < 2 && !names.size) return;
  const pairs = new Set<string>();
  for (const clause of text.split(/[.,?!:;]/)) {
    const tokens = words(clause);
    tokens.forEach((word, i) => {
      if (terms.has(word) && terms.has(tokens[i + 1])) {
        pairs.add(word + ' ' + tokens[i + 1]);
      }
    });
  }
  return (chunk: RetrievedChunk) => {
    if (isApplicationAssessmentPage(chunk.pageTitle)) return 0;
    let best = 0;
    for (const line of beforePublishedQuestions(chunk.content).split('\n')) {
      const label =
        /^\s*(?:[-*] |\d+\. )?\*\*([^*]{1,100}?)(?::\*\*|\*\*:)\s*\S/.exec(
          line,
        );
      const named = label && words(label[1]).some((word) => names.has(word));
      const tokens = words(line);
      const hits = new Set(tokens.filter((word) => terms.has(word)));
      if (names.size && !tokens.some((word) => names.has(word))) continue;
      const phrase = tokens.some((word, i) =>
        pairs.has(word + ' ' + tokens[i + 1]),
      );
      if (named || phrase || hits.size >= 3) {
        best = Math.max(best, hits.size + (phrase ? 2 : 0) + (named ? 2 : 0));
      }
    }
    return best;
  };
}

export function retainConcept(
  release: KnowledgeRelease,
  query: string,
  ranked: RetrievedChunk[],
  selected: RetrievedChunk[],
  budget: number,
  limit: number,
) {
  const primary = selected[0];
  if (!primary || limit < 2) return;
  const score = passageScorer(query);
  if (!score) return;
  let best = Math.max(...selected.map(score));
  let candidate: RetrievedChunk | undefined;
  const consider = (chunk: RetrievedChunk) => {
    if (primary.tokenCount + chunk.tokenCount > budget) return;
    const value = score(chunk);
    if (value > best) {
      best = value;
      candidate = chunk;
    }
  };
  const bodies = new Map<string, { title: string; body: string }>();
  let remaining = 128_000;
  const pages = new Set(ranked.map((chunk) => chunk.pageId).filter(Boolean));
  for (const page of release.pages) {
    if (
      !page.id ||
      !pages.has(page.id) ||
      !page.contentMd ||
      page.contentMd.length > remaining ||
      isApplicationAssessmentPage(page.title)
    )
      continue;
    remaining -= page.contentMd.length;
    bodies.set(page.id, {
      title: page.title,
      body: beforePublishedQuestions(page.contentMd),
    });
  }
  // 跨越题目边界的窗口不能整块提升，题后窗口也不能单独提升。
  for (const chunk of ranked) {
    if (
      !selected.includes(chunk) &&
      chunk.pageId &&
      bodies.get(chunk.pageId)?.body.includes(chunk.content)
    ) {
      consider(chunk);
    }
  }
  // 仅在原候选均缺少直接线索时，回看同一 Release 已命中页面的正文，不发起新检索。
  if (!best) {
    const chunker = new ChunkingService();
    for (const [pageId, { title, body }] of bodies) {
      for (const chunk of chunker.chunkPage(title, body, 0)) {
        consider({ ...chunk, pageId, score: 0 });
      }
    }
  }
  if (!candidate) return;
  // 保留首条及其余原排名，最多替换最后一条。不拆分或改写证据。
  const replace =
    selected.length === limit ||
    selected.reduce((sum, chunk) => sum + chunk.tokenCount, 0) +
      candidate.tokenCount >
      budget;
  const kept = replace ? selected.slice(0, -1) : selected;
  const used = kept.reduce((sum, chunk) => sum + chunk.tokenCount, 0);
  if (used + candidate.tokenCount <= budget) {
    if (replace) selected.pop();
    selected.push(candidate);
  }
}
