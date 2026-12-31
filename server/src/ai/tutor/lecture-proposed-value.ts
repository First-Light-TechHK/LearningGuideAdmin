import { retrievalTerms } from '../../common/retrieval-terms';
import type { ProfessorAnswer } from './professor-qa-coverage';

// A learner may be asking us to check a value, rather than supplying it as
// a premise. Only recognise single, explicit proposals. All calculations,
// ambiguous numbers and additional givens keep the normal condition checks.
export function proposedValue(question: string) {
  const text = question.normalize('NFKC').trim();
  const values = text.match(/[-−+]?\d+(?:[.,]\d+)*(?:%|°)?/gu);
  if (
    values?.length !== 1 ||
    /[?;]\s*\S|\b(?:if|given|assum\w*|suppose|provided|unless|calculate|compute)\b|如果|假如|假设|已知|给定|计算|[=<>±]/iu.test(
      text,
    )
  )
    return;
  const value = values[0];
  if (
    /^\d{3,4}$/u.test(value) &&
    (/(?:^|[.!?]\s+)(?:is|was|would)\s+\d{3,4}\s+(?:be\s+)?(?:an?\s+|the\s+)?(?:(?:right|correct|accurate|valid|reasonable|sensible|appropriate|actual|real|true|starting|ending|good)\s+)?(?:date|year|start|beginning|end|starting point)\b/iu.test(
      text,
    ) ||
      /(?:^|[.!?]\s+)(?:did|was|is)\b[^?!.]{0,160}\b(?:begin|start|end|occur|happen|began|started|ended|beginning|founded|take place)\b\s+(?:in\s+)?\d{3,4}\s*\??$/iu.test(
        text,
      ) ||
      /(?:始于|起于|开始于|结束于|发生于|在|是)\s*\d{3,4}年(?:开始|结束|爆发|发生|开始的|结束的)?(?:吗|是否正确|合理吗)\??$|(?:是否|是不是).{0,18}\d{3,4}年(?:开始|结束|发生)?\??$|(?:^|[。?!])\s*\d{3,4}年(?:是|作为|是否).{1,40}(?:起点|开始|开端|合理)(?:吗)?\??$/u.test(
        text,
      ))
  )
    return { kind: 'date' as const, value };
  if (
    /^(?:is|was)\s+(?:(?:the|my)\s+)?(?:answer|result)\s+(?:equal to\s+)?[-+−]?\d+(?:\.\d+)?\s*\??$|^(?:我的)?(?:答案|结果)(?:是|是不是|是否为)\s*[-+−]?\d+(?:\.\d+)?\s*吗?\??$/iu.test(
      text,
    )
  )
    return { kind: 'result' as const, value };
}

const sentences = new Intl.Segmenter('en', { granularity: 'sentence' });

export function proposalEvidence(
  cards: ProfessorAnswer[],
  sentencesOnly = false,
) {
  let next = 0;
  return cards.map(({ answerMd, ...card }) => {
    const evidence = [];
    for (const { segment } of sentences.segment(answerMd)) {
      const text = segment.trim();
      if (text) evidence.push({ id: 'E' + ++next, text });
      if (evidence.length >= 32)
        return {
          ...card,
          evidence: sentencesOnly ? [] : [{ id: 'E' + ++next, text: answerMd }],
        };
    }
    return { ...card, evidence };
  });
}

export const proposalInstructions =
  'The learner proposes a value to check. When the published answer gives the actual value or date range for the same subject under matching conditions, use it as evidence even if it does not name the proposed value. Select all relevant facts, including alternative dates and qualifications. Never present the claim as established. For this case use coverage:"partial", conditionsMatch:true, equivalent:false, missingRequirements:[], remainingRequirements:[{type:"conclusion",questionPartId:"Q1",context:"current_question"}]. Omit scope. Use a single support item [{questionPartId:"Q1",cardId,need:"criterion",provides:"fact",usage:"supporting_evidence",evidenceIds:[...]}]. Use only the selected card’s evidence IDs instead of copying part and excerpts. Return none for unrelated dates, changed premises, or a different subject.';

// Older responses sometimes resolve an English possessive. Reconstruct only
// the specific expansion justified by both the question and its source.
function expandsPossessive(
  part: string,
  anchor: string,
  question: string,
  source: string,
) {
  const match = /\bits (\w+)\b/iu.exec(anchor);
  if (!match) return false;
  const prefix = anchor.slice(0, match.index) + 'the ' + match[1] + ' of ';
  const suffix = anchor.slice(match.index + match[0].length);
  const subject = part.slice(prefix.length, part.length - suffix.length);
  return (
    part.startsWith(prefix) &&
    part.endsWith(suffix) &&
    subject.trim().length > 2 &&
    question.includes(subject) &&
    source.includes(subject)
  );
}

// A date needs chronological context. A four-digit count, cost or unit
// cannot justify an exception to the normal numeric condition checks.
function supportsDate(
  question: string,
  facts: string,
  card: ReturnType<typeof proposalEvidence>[number],
) {
  const text = facts.normalize('NFKC');
  const year =
    /(?:^|\D)\d{3,4}年|\b\d{3,4}s\b|\b\d{3,4}\s*[-–—]\s*\d{3,4}\b|\b(?:in|by|from|around|since|during|until|between|year|dated?)\s+\d{3,4}(?=$|[,.!?;:)]|\s+(?:and|to|when|under|with|after|before|as|in|on|but|or)\b)/iu;
  if (!year.test(text)) return false;
  const start =
    /\b(?:begin|began|beginning|start(?:ed|ing)?|founded)\b|开始|起[点源]|开端|始于|成立/iu;
  const end = /\b(?:end(?:ing|ed)?|finish(?:ed)?)\b|结束|终[点止]|终于/iu;
  if (
    (start.test(question) && end.test(text) && !start.test(text)) ||
    (end.test(question) && start.test(text) && !end.test(text))
  )
    return false;

  // Cross-language matches rely on the coverage decision. In a shared
  // language require a subject term in the title, an alias or the excerpt.
  const han = /\p{Script=Han}/u;
  const titles = [card.question, ...(card.similarQuestions ?? [])];
  if (han.test(question) !== han.test(card.question)) return true;
  const generic =
    /^(?:\d+|when|did|its|begin|began|happen|occur|end|start|started|beginning|date|year|sensible|movement|revolution|war|event|age|century|开始|发生|结束|始于|何时|时间|运动|革命|战争|是否|是不是|起点|爆发)$/iu;
  const terms = retrievalTerms(question).filter((term) => !generic.test(term));
  const sourceTerms = new Set([...titles, text].flatMap(retrievalTerms));
  return terms.some((term) => sourceTerms.has(term));
}

// Only turn a separately verified fact into support. Never upgrade it to
// direct coverage, use another card's IDs, or forward generated scope prose.
export function proposalBinding(
  support: unknown,
  question: string,
  anchor: string,
  card: ReturnType<typeof proposalEvidence>[number],
  kind: 'date' | 'result',
  previousQuestion?: string,
) {
  if (!Array.isArray(support) || support.length !== 1) return;
  const item: unknown = support[0];
  if (!item || typeof item !== 'object') return;
  const { questionPartId, evidenceIds, cardId, usage, part, need, provides } =
    item as Record<string, unknown>;
  if (
    usage !== 'supporting_evidence' ||
    (cardId !== undefined && cardId !== card.cardId) ||
    provides !== 'fact' ||
    (need !== 'criterion' && need !== 'fact' && need !== 'conclusion')
  )
    return;
  let excerpts: unknown = (item as Record<string, unknown>).excerpts;
  if (evidenceIds !== undefined || questionPartId !== undefined) {
    if (
      questionPartId !== 'Q1' ||
      !Array.isArray(evidenceIds) ||
      !evidenceIds.length ||
      evidenceIds.length > card.evidence.length ||
      excerpts !== undefined ||
      (part !== undefined && part !== question && part !== anchor)
    )
      return;
    excerpts = evidenceIds.map(
      (id: unknown) => card.evidence.find((entry) => entry.id === id)?.text,
    );
  } else if (
    typeof part !== 'string' ||
    !part.trim() ||
    (part !== question &&
      part !== anchor &&
      !expandsPossessive(part, anchor, question, card.question))
  )
    return;
  if (
    !Array.isArray(excerpts) ||
    !excerpts.length ||
    !excerpts.every(
      (text: unknown) =>
        typeof text === 'string' &&
        card.evidence.some((entry) => entry.text === text),
    )
  )
    return;
  const facts = excerpts.join(' ');
  if (
    kind === 'date'
      ? !supportsDate(question, facts, card)
      : !/\d/u.test(facts) ||
        !previousQuestion ||
        ![card.question, ...(card.similarQuestions ?? [])].includes(
          previousQuestion,
        )
  )
    return;
  return [
    {
      cardId: card.cardId,
      part: anchor,
      need: 'fact',
      provides,
      usage,
      excerpts,
      basis: (item as Record<string, unknown>).basis,
    },
  ];
}
