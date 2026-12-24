import { isLearnerClaim } from './question-cycle';
export { isLearnerClaim };
import { retrievalTerms } from '../../common/retrieval-terms';
import {
  SOCRATIC_DEPTHS,
  type SocraticDepth,
  type SocraticMisunderstanding,
} from '../../ks/contract/socratic-package';
import { wasAsked } from './socratic-practice';

export function rankCards(
  cards: SocraticMisunderstanding[],
  learner: (string | undefined)[],
  context: (string | undefined)[],
  includeCorrections = false,
) {
  const words = (parts: (string | undefined)[]) =>
    [
      ...new Set(
        parts.flatMap((s) => (s ? retrievalTerms(s.slice(0, 3000)) : [])),
      ),
    ].filter((term) => /\p{L}/u.test(term));
  // The Chinese segmenter can split a short term into single characters that retrievalTerms drops.
  const pairs = learner.flatMap((s) =>
    Array.from(
      (s ?? '').slice(0, 300).matchAll(/(?=(\p{Script=Han}{2}))/gu),
      (match) => match[1],
    ).slice(0, 32),
  );
  const current = [...new Set([...words(learner), ...pairs])];
  const topic = words(context);
  return cards
    .map((card) => {
      const text = [
        card.name,
        card.description,
        ...card.definitions.flatMap((d) => [d.name, d.answerMd?.slice(0, 300)]),
        includeCorrections || !card.questions.length
          ? card.answerMd.slice(0, 600)
          : '',
      ]
        .join(' ')
        .normalize('NFKC')
        .toLowerCase();
      const count = (terms: string[]) =>
        terms.filter((t) => text.includes(t)).length;
      const hits = count(current);
      return { card, hits, score: 2 * hits + count(topic) };
    })
    .sort(
      (a, b) =>
        b.hits - a.hits ||
        b.score - a.score ||
        a.card.id.localeCompare(b.card.id),
    );
}

export function learnerEvidence(
  value: unknown,
  ...messages: (string | undefined)[]
) {
  if (typeof value !== 'string' || !value.trim()) return;
  const quote = value.trim();
  return messages.some((s) => s?.includes(quote))
    ? quote.slice(0, 400)
    : undefined;
}

function normalizeStatement(value: string) {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/gu, '')
    .replace(/[。.!！]+$/u, '');
}

// Keep the literal line too: a leading minus or number may be part of the maths.
export function exampleLines(description: string) {
  const lines = new Set<string>();
  for (const raw of description.split(/\r\n?|\n/u)) {
    const line = raw.trim();
    if (!line) continue;
    lines.add(line);
    const plain = line
      .replace(/^(?:[-*•]\s+|\d+[.)、](?!\d)\s*|[（(]\d+[）)]\s*)/u, '')
      .replace(/^(?:例如|比如|for example\b|e\.g\.)[\s:：,，]*/iu, '')
      .trim();
    const unquoted = plain.match(
      /^(?:「([^」]+)」|“([^”]+)”|"([^"]+)"|『([^』]+)』|'([^']+)')[。.!！]?$/u,
    );
    lines.add(unquoted?.slice(1).find(Boolean) ?? plain);
    for (const part of line.matchAll(
      /(?:例如|比如|for example\b|e\.g\.)[\s:：,，]*(?:「([^」]+)」|“([^”]+)”|"([^"]+)"|『([^』]+)』)/giu,
    )) {
      lines.add(part.slice(1).find(Boolean) ?? '');
    }
  }
  return [...lines].filter(Boolean);
}

export function publishedExampleMatch(
  cards: SocraticMisunderstanding[],
  message: string,
) {
  const statement = normalizeStatement(message);
  if (!isLearnerClaim(message) || !statement || /[?？]/u.test(statement))
    return;
  const matches = cards.filter(({ description }) =>
    exampleLines(description).some(
      (line) => normalizeStatement(line) === statement,
    ),
  );
  return matches.length === 1 ? matches[0] : undefined;
}

export function nextQuestion(
  card: SocraticMisunderstanding,
  depth: SocraticDepth,
  answered: string[],
) {
  return card.questions.find(
    (question) =>
      question.depth === depth &&
      !wasAsked(answered, question.id, question.question),
  );
}

export function firstQuestion(
  card: SocraticMisunderstanding,
  depth: SocraticDepth,
  asked: string[],
) {
  const distance = (value: SocraticDepth) =>
    Math.abs(SOCRATIC_DEPTHS.indexOf(value) - SOCRATIC_DEPTHS.indexOf(depth));
  for (const level of [...SOCRATIC_DEPTHS].sort(
    (a, b) => distance(a) - distance(b),
  )) {
    const question = nextQuestion(card, level, asked);
    if (question) return question;
  }
}
