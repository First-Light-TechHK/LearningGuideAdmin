import { createHash } from 'node:crypto';
import { answerSections } from '../common/markdown-sections';

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
export const qaGeneration = (model: string) => 'teaching-v6:' + model;

// Older generations remain searchable while new releases use their authored text.
export const qaGenerations = (model: string) =>
  [
    qaGeneration(model),
    'teaching-v5:' + model,
    'teaching-v4:' + model,
    'teaching-v3:' + model,
  ] as const;

export function qaTerms(text: string): string[] {
  const words = Array.from(segmenter.segment(text.normalize('NFKC')))
    .filter((word) => word.isWordLike)
    .flatMap(({ segment }) => {
      const normalized = segment.toLowerCase();
      return normalized === segment
        ? [normalized]
        : [normalized, 'case' + Buffer.from(segment).toString('hex')];
    });
  return [...new Set(words)];
}

interface SourceCard {
  cardId: string;
  type: string;
  approvedPayload?: {
    question?: string;
    similarQuestions?: string[];
    answerMd?: string;
    definitionName?: string;
    code?: string;
  };
  bilingual?: {
    conceptLabel: { en: string };
    summary: { en: string };
    triggers: { en: string[] };
  };
  canonicalPoint?: string;
}

export interface QaPart {
  cardId: string;
  part: number;
  text: string;
  questionTerms: string;
  answerTerms: string;
  hash: string;
}

function similarQuestions(card: SourceCard['approvedPayload']) {
  return Array.isArray(card?.similarQuestions)
    ? card.similarQuestions.filter(
        (text) => typeof text === 'string' && !!text.trim(),
      )
    : [];
}

export function definitionSearchKey(label: string) {
  const normalized = label
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/\.$/u, '');
  return 'enlabel' + Buffer.from(normalized).toString('hex');
}

export function qaParts(cards: SourceCard[]): QaPart[] {
  const rows: QaPart[] = [];
  for (const {
    cardId,
    type,
    approvedPayload,
    bilingual,
    canonicalPoint,
  } of cards) {
    const { definitionName, question, answerMd } = approvedPayload ?? {};
    if (type === 'concept' && definitionName?.trim() && answerMd?.trim()) {
      const title = definitionName;
      const englishLabel = bilingual?.conceptLabel.en.trim();
      const titleTerms = [
        ...qaTerms(title),
        ...(englishLabel && englishLabel !== title
          ? [...qaTerms(englishLabel), definitionSearchKey(englishLabel)]
          : []),
      ].join(' ');
      for (const [index, section] of answerSections(answerMd).entries()) {
        const text = title + '\n' + section;
        rows.push({
          cardId,
          // Positive teaching parts distinguish full definitions from older teaching rows.
          part: index + 1,
          text,
          hash: createHash('sha256').update(text).digest('hex'),
          questionTerms: titleTerms,
          answerTerms: qaTerms(section).join(' '),
        });
      }
      continue;
    }
    if (bilingual && ['concept', 'misreading', 'ref_obj'].includes(type)) {
      const title = [
        approvedPayload?.code,
        bilingual.conceptLabel.en,
        ...bilingual.triggers.en,
      ]
        .filter(Boolean)
        .join('\n');
      const text = [
        ...new Set(
          [title, bilingual.summary.en, canonicalPoint].filter(Boolean),
        ),
      ].join('\n');
      if (text)
        rows.push({
          cardId,
          part: 0,
          text,
          hash: createHash('sha256').update(text).digest('hex'),
          questionTerms: qaTerms(title).join(' '),
          answerTerms: qaTerms(bilingual.summary.en).join(' '),
        });
      continue;
    }
    if (type !== 'professor_qa' || !question?.trim() || !answerMd?.trim())
      continue;
    const title = question;
    const aliases = similarQuestions(approvedPayload);
    const sections = answerSections(answerMd);
    const inputs = [
      title,
      ...sections.map((section) => title + '\n' + section),
    ];
    for (const [part, text] of inputs.entries()) {
      rows.push({
        cardId,
        part,
        text,
        hash: createHash('sha256').update(text).digest('hex'),
        questionTerms:
          part === 0 ? qaTerms([title, ...aliases].join('\n')).join(' ') : '',
        answerTerms:
          part === 0
            ? qaTerms([answerMd, ...sections].join('\n')).join(' ')
            : '',
      });
    }
  }
  return rows;
}
