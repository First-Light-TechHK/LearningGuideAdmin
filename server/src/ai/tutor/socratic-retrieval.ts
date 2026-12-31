import { retrievalTerms } from '../../common/retrieval-terms';
import type {
  KnowledgeClient,
  KnowledgeRelease,
  RetrievedChunk,
} from '../../ks/contract/knowledge-client';
import { buildTutorContext, type passageSource } from './course-context';
import { shortRequest } from './question-cycle';

// This is a search key only. The original question and constraints always
// remain intact in the teaching prompt. Never guess an answer or a synonym.
export function focusedLookup(message: string, pendingGoal?: string) {
  const text = message.trim();
  const base = pendingGoal && shortRequest(text) ? pendingGoal : text;
  const named = base.match(/[“「《"]([^”」》"\r\n]{2,80})[”」》"]/u)?.[1];
  const clauses = base
    .split(/[。！？；，,;?\n]/u)
    .map((s) => s.trim())
    .filter(Boolean);
  const terms = retrievalTerms(base).filter(
    (word) =>
      !/^(?:想要|希望|理解|明白|弄明白|请问|了解|请教|是否|是不是|能否|怎么|含义|定义|一个|如果|那么|还有|可以|只要|为什么|怎么理解|老师|学生)$/u.test(
        word,
      ),
  );
  const repeated = terms.filter(
    (word) =>
      clauses.filter((part) => part.toLowerCase().includes(word)).length > 1,
  );
  const keys = (repeated.length ? repeated : terms).slice(0, 5);
  const focus =
    named ??
    (keys.length && base.toLowerCase().includes(keys.join(''))
      ? keys.join('')
      : keys.join(' '));
  return focus && focus !== text && /\p{L}/u.test(focus) ? focus : undefined;
}

type Candidate = {
  chunk: RetrievedChunk;
  first: boolean;
  rank: number;
};

/** Keep both leading results before the context builder applies its budget. */
export function mergeSocraticChunks(
  primary: RetrievedChunk[],
  extra: RetrievedChunk[],
  english: string,
  original: string,
  topK: number,
): RetrievedChunk[] {
  if (topK <= 0) return [];
  const candidates = new Map<string, Candidate>();
  for (const chunks of [primary, extra]) {
    const seen = new Set<string>();
    chunks.forEach((chunk, index) => {
      const key = JSON.stringify([
        chunk.pageTitle,
        chunk.heading,
        chunk.content,
      ]);
      if (seen.has(key)) return;
      seen.add(key);
      const item = candidates.get(key) ?? { chunk, first: false, rank: 0 };
      if (chunk.score > item.chunk.score) item.chunk = chunk;
      item.first ||= index === 0;
      // RRF with the same offset as KS, scaled to one point for first place.
      item.rank += 61 / (61 + index);
      candidates.set(key, item);
    });
  }
  const items = [...candidates.values()];
  if (primary.length && extra.length) {
    // A shared course title gives no evidence about which passage is relevant.
    // Reward distinctive terms once per passage, regardless of repetition.
    const terms = new Set([english, original].flatMap(retrievalTerms));
    const texts = items.map(({ chunk }) =>
      [chunk.heading, chunk.content].join('\n').normalize('NFKC').toLowerCase(),
    );
    for (const term of terms) {
      const hits = items.filter((_, i) => texts[i].includes(term));
      const weight = Math.log2((items.length + 1) / (hits.length + 1));
      for (const hit of hits) hit.rank += weight;
    }
  }
  return items
    .sort((a, b) => Number(b.first) - Number(a.first) || b.rank - a.rank)
    .slice(0, topK)
    .map(({ chunk }) => chunk);
}

// A repair can promote an unused passage, but only from this turn's search.
// Reuse the same filtering, ordering constraints and context budget.
export function socraticContext(
  retrieve: KnowledgeClient['retrieveChunks'],
  release: KnowledgeRelease,
  query: string,
  topics: string[],
  leading: Set<string>,
) {
  const candidates = new Map<string, RetrievedChunk[]>();
  const retrieveChunks: KnowledgeClient['retrieveChunks'] = async (
    id,
    text,
    limit,
  ) => {
    const hits = await retrieve(id, text, limit);
    candidates.set(text, hits);
    return hits;
  };
  const alternate = async (passages: string[]) => {
    if (!passages.length || !candidates.size) return;
    const sources: ReturnType<typeof passageSource>[] = [];
    const retry = await buildTutorContext(
      {
        retrieveChunks: (_id, text) => {
          const hits = candidates.get(text) ?? [];
          const next = hits.find((hit) => !passages.includes(hit.content));
          if (!next) return Promise.resolve(hits);
          const reordered = hits.filter((hit) => hit !== next);
          reordered.splice(2, 0, next);
          return Promise.resolve(reordered);
        },
      },
      release,
      query,
      topics,
      'wiki',
      sources,
    );
    if (
      !retry.text ||
      !retry.passages?.some((p) => !passages.includes(p)) ||
      [...leading].some(
        (p) => passages.includes(p) && !retry.passages?.includes(p),
      )
    )
      return;
    return { text: retry.text, sources };
  };
  return { retrieveChunks, alternate };
}
