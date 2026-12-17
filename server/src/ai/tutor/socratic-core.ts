import { needsHelp, isTechnicalFeedback } from './question-cycle';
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
  const current = words(learner);
  const topic = words(context);
  return cards
    .map((card) => {
      const text = [
        card.name,
        card.description,
        ...card.definitions.map((d) => d.name),
        includeCorrections || !card.questions.length
          ? card.answerMd.slice(0, 600)
          : '',
      ]
        .join(' ')
        .normalize('NFKC')
        .toLowerCase();
      const count = (terms: string[]) =>
        terms.filter((t) => text.includes(t)).length;
      return { card, score: 2 * count(current) + count(topic) };
    })
    .sort((a, b) => b.score - a.score || a.card.id.localeCompare(b.card.id));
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

export function isLearnerClaim(message: string) {
  const text = message.trim();
  if (
    !text ||
    needsHelp(text) ||
    isTechnicalFeedback(text) ||
    /^(?:我不同意|我不认为|并不是|并非|i disagree\b|i (?:do not|don['’]t) (?:think|believe|agree)\b)|(?:这个说法是错的|这种说法不成立|\bis (?:false|not true))\s*[.!。！]*$/iu.test(
      text,
    ) ||
    /^(?:我?(?:不知道|不确定|不清楚|不会(?:[。.!！\s]|$))|(?:请)?(?:给我|给个|提示|直接告诉)|有人说|听说|同学说|老师说|[“「『"]|(?:i (?:do not|don['’]t) know|i['’]m not sure|someone (?:said|says)|hint|tell me|give me)\b)/iu.test(
      text,
    )
  )
    return false;
  return (
    !/[?？]$/u.test(text) ||
    /^(?:我认为|我觉得|我的答案|我选|i (?:think|believe)|my answer)/iu.test(
      text,
    )
  );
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
