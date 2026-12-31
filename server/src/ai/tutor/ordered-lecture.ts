import { retrievalTerms } from '../../common/retrieval-terms';
import {
  asksForDefinition,
  chineseDefinitionTerm,
  englishDefinitionTerm,
  stripDefinitionCourseContext,
} from './definition-request';
import type { KnowledgeClient } from '../../ks/contract/knowledge-client';
import type { LectureReference } from './lecture-references';
import {
  isEnglishSearchText,
  type RetrievalQueries,
} from './retrieval-language';
import type {
  LectureContinuation,
  ProfessorAnswer,
  ProfessorEvidence,
  LectureRequirement,
} from './professor-qa-coverage';

interface LectureDefinition {
  cardId: string;
  name: string;
  names: readonly string[];
  text: string;
}

export interface LectureEntries {
  qa: (ProfessorAnswer & {
    similarQuestions: string[];
    legacyQuestions: string[];
  })[];
  definition?: LectureDefinition;
  definitions: LectureDefinition[];
  references: (text: string) => LectureReference[];
  wikiReferences: () => LectureReference[];
}

export interface ApprovedPart {
  cardId: string;
  question: string;
  title: string;
  source: 'qa_question' | 'qa_similar_question' | 'qa_retrieval' | 'definition';
  coverage: 'full' | 'partial';
  supporting?: boolean;
  remainingRequirements?: LectureRequirement[];
  text: string;
  original: string;
  excerpts?: string[];
  references: LectureReference[];
}

function exactWording(text: string) {
  return text
    .normalize('NFC')
    .trim()
    .replace(/[?？!！。]+$/u, '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/^[A-Z](?=[a-z]+\s)/u, (initial) => initial.toLowerCase());
}

function exactQa(question: string, entries: LectureEntries) {
  const key = exactWording(question);
  return entries.qa.flatMap((card) => {
    const source =
      exactWording(card.question) === key ||
      card.legacyQuestions.some((wording) => exactWording(wording) === key)
        ? ('qa_question' as const)
        : card.similarQuestions.some((wording) => exactWording(wording) === key)
          ? ('qa_similar_question' as const)
          : undefined;
    return source ? [{ card, source }] : [];
  });
}

function requestParts(question: string) {
  // A trailing condition or a dependent follow-up stays with its question.
  const next =
    '(?:what (?!about\\b|if\\b)|why\\s+\\S|how\\s+\\S|can\\s+\\S|could\\s+\\S|which\\s+\\S|does\\s+\\S|give\\s+(?:an?\\s+)?example\\s+of\\b|explain\\s+\\S|define\\s+\\S|compare\\s+\\S|什么是|什么叫|为什么|如何|怎么|能(?:否|从|看|用|判断)|是否|定义|解释|比较|举例说明|¿?(?:qué|cómo|por qué|cuál|puede|puedo|define)\\s|(?:qu[’\x27]est-ce que|comment|pourquoi)\\s)';
  const boundary = new RegExp(
    '(?:[?？；;。！!\\n]+\\s*(?:and\\s+|y\\s+|et\\s+|以及\\s*|并且?\\s*)?|,?\\s+(?:and|y|et)\\s+|[，,]\\s*(?:以及|并且?)?\\s*)(?=' +
      next +
      ')',
    'giu',
  );
  // Split only after a request. A premise or a shared comparison frame is
  // needed by the following question even when separated by punctuation.
  const parts: string[] = [];
  let start = 0;
  for (const match of question.matchAll(boundary)) {
    const lead = question.slice(start, match.index).trim();
    if (
      !/^(?:please\s+)?(?:what|why|how|can|could|does|do|is|are|which|when|where|would|define|explain|give|compare|describe|calculate)\b|什么|为何|为什么|是否|能否|怎么|如何|请问|定义|解释|比较|举例|吗$|[¿?？]/iu.test(
        lead + match[0][0],
      ) ||
      /^(?:if|given|assuming|provided|when|unless|suppose|under|with)\b|^(?:如果|假如|假设|已知|给定|当|在.+条件下)/iu.test(
        lead,
      ) ||
      /\b(?:compare|contrast)\b|比较|对比/iu.test(lead) ||
      /^(?:how|why|what|does|can|could)\b.{0,32}\b(?:each|these|those|the same|that|this)\b/iu.test(
        question.slice(match.index + match[0].length),
      )
    )
      continue;
    parts.push(lead);
    start = match.index + match[0].length;
  }
  parts.push(question.slice(start).trim());
  return parts.length <= 4 && parts.every(Boolean) ? parts : [question];
}

const dependent =
  /\bits\s+[\p{L}-]+|\b(?:does|can|did|could|would|explain)\s+(?:it|they)\b|(?:它的?|该(?:概念|轨迹|公式))/iu;

function resolvePart(part: string, concept?: string) {
  if (!concept) return part;
  return part
    .replace(/\bits\s+([\p{L}-]+)/giu, 'the $1 of ' + concept)
    .replace(/\b(does|can|did|could|would|explain)\s+it\b/giu, '$1 ' + concept)
    .replace(/它的/g, concept + '的')
    .replace(/它/g, concept);
}

// Reuse the same authorised window and recall call. The previous topic
// can break ties, but a new candidate must also match the current request.
export function contextualCandidates(
  query: string,
  previous: string,
  cards: ProfessorAnswer[],
) {
  const current = retrievalTerms(query);
  const prior = retrievalTerms(previous);
  if (!current.length) return [];
  return cards
    .map(({ cardId, question, answerMd }) => {
      const text = (question + '\n' + answerMd.slice(0, 4096))
        .normalize('NFKC')
        .toLowerCase();
      const hits = current.filter((term) => text.includes(term)).length;
      const shared = prior.filter((term) => text.includes(term)).length;
      return { cardId, score: hits ? hits * 2 + Math.min(shared, 3) : 0 };
    })
    .filter(({ score }) => score >= 3)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map(({ cardId }) => cardId);
}

function similarCandidates(question: string, entries: LectureEntries) {
  const terms = new Set(retrievalTerms(question));
  return entries.qa
    .map((card) => ({
      card,
      score: Math.max(
        0,
        ...card.similarQuestions.map((wording) => {
          const words = retrievalTerms(wording);
          const overlap = words.filter((word) => terms.has(word)).length;
          return overlap >= 2 &&
            overlap * 2 >= Math.max(words.length, terms.size)
            ? overlap
            : 0;
        }),
      ),
    }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 2)
    .map(({ card }) => card.cardId);
}

export async function resolveOrderedLecture(
  question: string,
  whole: LectureEntries,
  entriesFor: (part: string) => LectureEntries,
  recall: NonNullable<KnowledgeClient['retrieveProfessorQa']> | undefined,
  decide: (
    part: string,
    qa: ProfessorAnswer[],
    definitionRequest: boolean,
    wholeQuestion: string,
    onContinuation: (intent: LectureContinuation) => void,
  ) => Promise<ProfessorEvidence | undefined>,
  courseId: string,
  releaseId: string,
  signal?: AbortSignal,
  queries?: RetrievalQueries,
  context?: {
    previousQuestion: string;
    previousAnswer?: string;
    cardIds: string[];
  },
) {
  const identifyDefinition = async (
    part: string,
    english: string,
    entries: LectureEntries,
  ) => {
    const matchedDefinition = (query: string) => {
      const definition =
        query === part ? entries.definition : entriesFor(query).definition;
      return definition &&
        entries.definitions.some(({ cardId }) => cardId === definition.cardId)
        ? definition
        : undefined;
    };
    const term = chineseDefinitionTerm(part);
    let definition = entries.definition ?? matchedDefinition(english);
    const label = !definition && englishDefinitionTerm(english);
    if (label && recall) {
      const translatedIds = entries.definitions
        .filter(({ names }) =>
          names.some((name) => /\p{Script=Han}/u.test(name)),
        )
        .map(({ cardId }) => cardId);
      if (translatedIds.length) {
        const projected = await recall(
          courseId,
          releaseId,
          label,
          [],
          translatedIds,
        ).catch(() => undefined);
        signal?.throwIfAborted();
        const ids = projected?.exactTeachingCardIds ?? [];
        if (ids.length === 1)
          definition = entries.definitions.find(
            ({ cardId }) => cardId === ids[0],
          );
      }
    }
    if (
      !definition &&
      entries.definitions.length &&
      /^(?:please\s+)?(?:what (?:is|are|does)|define|how .{1,25}define)\b/i.test(
        english,
      )
    ) {
      const native = await queries?.fallback(part, english);
      if (native) {
        queries?.usedFallback(native);
        definition = matchedDefinition(native);
      }
    }
    return definition && term
      ? { ...definition, names: [...definition.names, term] }
      : definition;
  };
  const approved: ApprovedPart[] = [];
  const gaps: string[] = [];
  const clarifications: string[] = [];
  const add = (
    entries: LectureEntries,
    cardId: string,
    source: ApprovedPart['source'],
    text: string,
    question: string,
    title: string,
    coverage: ApprovedPart['coverage'] = 'full',
    excerpts?: string[],
    evidence?: ProfessorEvidence,
  ) => {
    approved.push({
      cardId,
      question,
      title,
      source,
      text,
      coverage,
      ...(excerpts ? { excerpts } : {}),
      ...(evidence?.supporting
        ? {
            supporting: true,
            remainingRequirements: evidence.remainingRequirements,
          }
        : {}),
      original:
        entries.qa.find((card) => card.cardId === cardId)?.answerMd ?? text,
      references: entries.references(text),
    });
  };

  const wholeMatches = exactQa(question, whole);
  const parts =
    wholeMatches.length || whole.definition
      ? [question]
      : requestParts(stripDefinitionCourseContext(question));
  const concepts = new Set<string>();
  let continuation: LectureContinuation | undefined;
  for (const [i, original] of parts.entries()) {
    signal?.throwIfAborted();
    let part = original;
    if (i > 0 && dependent.test(part)) {
      const concept = concepts.size === 1 ? [...concepts][0] : undefined;
      part = resolvePart(part, concept);
      if (!concept || dependent.test(part)) {
        clarifications.push(original);
        continue;
      }
    }
    const entries = part === question ? whole : entriesFor(part);
    const exact = part === question ? wholeMatches : exactQa(part, entries);
    const authored = exact.length === 1 ? exact[0] : undefined;
    // A unique authored definition already identifies the concept in a bilingual question.
    const namedDefinition =
      !authored && /\p{Script=Han}/u.test(part) && entries.definition;
    const englishName = namedDefinition
      ? [namedDefinition.name, ...namedDefinition.names].find((name) =>
          isEnglishSearchText('What is ' + name + '?'),
        )
      : undefined;
    const searchQuestion = englishName ? 'What is ' + englishName + '?' : part;
    const english = (await queries?.english(searchQuestion)) ?? searchQuestion;
    signal?.throwIfAborted();
    const englishMatch = english === part ? exact : exactQa(english, entries);
    if (
      authored &&
      englishMatch.some(({ card }) => card.cardId === authored.card.cardId)
    ) {
      const { card, source } = authored;
      add(entries, card.cardId, source, card.answerMd, part, card.question);
      continue;
    }

    const definition = await identifyDefinition(part, english, entries);
    if (definition) concepts.add(definition.name);
    // A semantic match must ask for the definition itself before it can override a published definition.
    const requestedTerm =
      !definition && entries.definitions.length
        ? (chineseDefinitionTerm(part) ?? englishDefinitionTerm(english))
        : undefined;
    const definitionNames =
      definition?.names ?? (requestedTerm ? [requestedTerm] : undefined);
    const matchingQa = definitionNames
      ? entries.qa.filter((card) =>
          [
            card.question,
            ...card.similarQuestions,
            ...card.legacyQuestions,
          ].some((wording) =>
            definitionNames.some((name) => asksForDefinition(wording, name)),
          ),
        )
      : entries.qa;
    if (
      exact.length < 2 &&
      matchingQa.length &&
      part.length <= 8000 &&
      question.length <= 8000
    ) {
      const ids = matchingQa.map((card) => card.cardId);
      const byId = new Map(matchingQa.map((card) => [card.cardId, card]));
      const tried = new Set<string>();
      let relation: LectureContinuation | undefined;
      const evaluate = async (query: string) => {
        const recalled = await recall?.(courseId, releaseId, query, ids).catch(
          () => undefined,
        );
        signal?.throwIfAborted();
        const prior = new Set(context?.cardIds);
        const current = recalled?.cardIds ?? [];
        const anchor =
          current.find((id) => prior.has(id) && byId.has(id)) ??
          context?.cardIds.find((id) => byId.has(id));
        const related = context
          ? contextualCandidates(query, context.previousQuestion, matchingQa)
          : [];
        const candidates = [
          ...new Set([
            ...exactQa(query, entries).map(({ card }) => card.cardId),
            ...(context ? current.slice(0, 1) : []),
            ...(anchor ? [anchor] : []),
            ...related.slice(0, 1),
            ...similarCandidates(query, entries),
            ...current,
            ...related.slice(1),
          ]),
        ]
          .filter(
            (id) =>
              byId.has(id) &&
              !tried.has(id) &&
              (!prior.has(id) || id === anchor),
          )
          .slice(0, 5)
          .map((id) => byId.get(id)!);
        candidates.forEach(({ cardId }) => tried.add(cardId));
        return candidates.length
          ? decide(part, candidates, !!definitionNames, question, (intent) => {
              relation = intent;
            })
          : undefined;
      };
      let evidence = await evaluate(english);
      if (
        evidence?.coverage !== 'full' &&
        !authored &&
        relation !== 'clarify'
      ) {
        const originalRelation = relation;
        const local = await queries?.fallback(part, english);
        if (local) queries?.usedFallback(local);
        const localized = local ? await evaluate(local) : undefined;
        if (localized?.coverage === 'full' || !evidence) evidence = localized;
        else relation = originalRelation;
      }
      signal?.throwIfAborted();
      if (relation) continuation = relation;
      if (relation === 'clarify') {
        clarifications.push(original);
        continue;
      }
      if (evidence?.coverage !== 'full' && authored) {
        const { card, source } = authored;
        queries?.usedFallback(part);
        add(entries, card.cardId, source, card.answerMd, part, card.question);
        continue;
      }
      if (
        evidence &&
        byId.has(evidence.cardId) &&
        evidence.selections?.every(({ cardId }) => byId.has(cardId)) !== false
      ) {
        for (const binding of evidence.selections ?? [evidence]) {
          const card = byId.get(binding.cardId)!;
          const text = evidence.equivalent
            ? card.answerMd
            : binding.excerpts.join('\n\n');
          add(
            entries,
            card.cardId,
            'qa_retrieval',
            text,
            evidence.scope,
            card.question,
            evidence.coverage,
            evidence.equivalent ? undefined : binding.excerpts,
            evidence,
          );
        }
        if (evidence.supporting) {
          gaps.push(part);
          continue;
        }
        for (const missing of evidence.missingRequirements) {
          const selection = entriesFor(missing);
          const missingDefinition = await identifyDefinition(
            missing,
            // 英文整问中的指代短语不应脱离原问单独翻译。
            isEnglishSearchText(part) || !selection.definitions.length
              ? missing
              : ((await queries?.english(missing)) ?? missing),
            selection,
          );
          if (missingDefinition) {
            const { cardId, name, text } = missingDefinition;
            add(selection, cardId, 'definition', text, missing, name);
          } else {
            gaps.push(missing);
          }
        }
        continue;
      }
    }

    if (authored) {
      const { card, source } = authored;
      queries?.usedFallback(part);
      add(entries, card.cardId, source, card.answerMd, part, card.question);
    } else if (definition) {
      add(
        entries,
        definition.cardId,
        'definition',
        definition.text,
        part,
        definition.name,
      );
    } else {
      gaps.push(part);
    }
  }
  return { approved, gaps: [...new Set(gaps)], clarifications, continuation };
}
