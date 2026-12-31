import { retrievalTerms } from '../../common/retrieval-terms';
import {
  isApplicationAssessmentPage,
  type KnowledgeRelease,
  type RetrievedChunk,
} from '../../ks/contract/knowledge-client';
import { ChunkingService } from '../../knowledge/chunking.service';
import type { ApprovedPart } from './ordered-lecture';

export type FactRetrieval = {
  anchor: string;
  lookup: (query: string) => Promise<RetrievedChunk[]>;
};

// Structured chronology has two subjects. With one already supported there
// can be at most one missing subject. Never search for the relationship.
export function missingFactAnchor(
  question: string,
  selected: Pick<ApprovedPart, 'supporting' | 'remainingRequirements'>[],
) {
  for (const part of selected) {
    if (!part.supporting) continue;
    for (const gap of part.remainingRequirements ?? []) {
      const anchor = gap.anchor.trim();
      if (
        gap.type === 'fact' &&
        gap.context === 'current_question' &&
        anchor &&
        anchor !== question.trim() &&
        question.includes(anchor)
      )
        return anchor;
    }
  }
}

const chunker = new ChunkingService();
const dateHint = /(?:\b\d{3,4}s?\b|\d{3,4}年|century|世纪)/u;

// Keep the named subject for different phrasings of an event. This only
// affects retrieval priority, it never establishes that a fact is proven.
export function subjectOf(anchor: string) {
  return anchor
    .replace(
      /^the (?:fall|rise|storming|capture|publication|founding|opening|closure|discovery) of (?:the )?/iu,
      '',
    )
    .replace(/\s+(?:(?:was|were) )?published$/iu, '')
    .replace(/^the\s+/iu, '')
    .trim();
}

function matches(content: string, terms: string[]) {
  const body = content
    .normalize('NFKC')
    .toLowerCase()
    .replace(/^#{1,6}[ \t]+.*$/gm, '');
  if (!terms.every((term) => body.includes(term))) return false;
  return body.split(/[.!?。！？\n]/u).some((sentence) => {
    if (!dateHint.test(sentence)) return false;
    const words = sentence.match(/[\p{L}\p{N}]+/gu) ?? [];
    const positions = terms.map((term) =>
      words.findIndex((word) =>
        /\p{Script=Han}/u.test(term) ? word.includes(term) : word === term,
      ),
    );
    return (
      positions.every((i) => i >= 0) &&
      Math.max(...positions) - Math.min(...positions) <= terms.length + 2
    );
  });
}

function localHit(release: KnowledgeRelease, terms: string[], budget: number) {
  for (const page of release.pages) {
    if (
      !page.contentMd ||
      isApplicationAssessmentPage(page.title) ||
      !matches(page.contentMd, terms)
    )
      continue;
    const chunk = chunker
      .chunkPage(page.title, page.contentMd, 0)
      .find(
        (item) => item.tokenCount <= budget && matches(item.content, terms),
      );
    if (chunk) return { ...chunk, pageId: page.id, score: 0 };
  }
}

export async function prioritizeFact(
  release: KnowledgeRelease,
  retrieval: FactRetrieval,
  ranked: RetrievedChunk[],
  primary: RetrievedChunk | undefined,
  otherCandidates: RetrievedChunk[],
  searched: string[],
  budget: number,
  limit: number,
) {
  const chunks = ranked.filter(
    (chunk) => !isApplicationAssessmentPage(chunk.pageTitle),
  );
  const subject = subjectOf(retrieval.anchor);
  const terms = retrievalTerms(subject).filter(
    (word) =>
      !/^(?:did|had|has|have|already|when|begin|begun|start(?:ed)?|end(?:ed)?|occur|happen|出版|发表|开始|结束|是否)$/u.test(
        word,
      ),
  );
  const remaining = budget - (primary?.tokenCount ?? 0);
  if (
    !terms.length ||
    remaining <= 0 ||
    (primary && matches(primary.content, terms))
  )
    return chunks;
  const suitable = (item: RetrievedChunk) =>
    item.tokenCount <= remaining &&
    !isApplicationAssessmentPage(item.pageTitle) &&
    matches(item.content, terms);
  let hit: RetrievedChunk | undefined =
    chunks.find(suitable) ??
    otherCandidates.find(suitable) ??
    localHit(release, terms, remaining);
  if (
    !hit &&
    !searched.some((q) => [subject, retrieval.anchor].includes(q.trim()))
  ) {
    hit = (await retrieval.lookup(subject)).find(suitable);
  }
  if (!hit) return chunks;
  // Leave already-visible passages and their reference order alone.
  const visible = chunks.slice(0, limit);
  if (
    visible.includes(hit) &&
    (!primary || visible.includes(primary)) &&
    visible.reduce((sum, item) => sum + item.tokenCount, 0) <= budget
  )
    return chunks;
  const reserved = primary ? [primary, hit] : [hit];
  return [...reserved, ...chunks.filter((item) => !reserved.includes(item))];
}
