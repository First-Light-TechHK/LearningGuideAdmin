import { cleanProfessorQa } from '../../ks/contract/professor-qa-content';
import { ConflictException } from '@nestjs/common';
import { passageSource } from './course-context';
import { retrievalTerms } from '../../common/retrieval-terms';
import { answerSections } from '../../common/markdown-sections';
import {
  asksForCourseScript,
  asksForDefinition,
  definitionFollowUp,
  definitionGaps,
  definitionNamePattern,
  partitionDefinitionRequests,
} from './definition-request';
import type { LectureEntries } from './ordered-lecture';
import type {
  ProfessorAnswer,
  ProfessorEvidence,
} from './professor-qa-coverage';
import type { KnowledgeRelease } from '../../ks/contract/knowledge-client';
import { selectPackageContext } from './package-selector';
import { lectureLanguage } from './lecture-language';
import {
  imageKnowledgeRequest,
  isImageDisplayOnly,
} from './lecture-image-request';
import {
  exhibitEvidence,
  exhibitDisplay,
  followUpKind,
  hasExplicitFormula,
  isExhibitDependent,
  lectureExhibits,
  linkedExhibitPassage,
  matchExhibits,
} from './lecture-exhibits';
import { validatePlannerSlice, type TutorPlannerSlice } from './planner-slice';
import {
  validateReviewedTeachingPackage,
  type ReviewedTeachingCard,
} from './reviewed-package-validator';
import {
  readLectureReferences,
  type LectureReference,
} from './lecture-references';

type LectureCategory = Exclude<
  TutorPlannerSlice['turnCategory'],
  'submitted_answer'
>;

const CATEGORIES: Record<LectureCategory, string[]> = {
  factual_recall: [
    'concept',
    'source',
    'lens',
    'boundary',
    'teaching_move',
    'professor_qa',
  ],
  concept_framework: [
    'concept',
    'frame',
    'misreading',
    'distinction',
    'lens',
    'source',
    'boundary',
    'teaching_move',
    'professor_qa',
  ],
  interpretive_application: [
    'concept',
    'frame',
    'misreading',
    'distinction',
    'lens',
    'source',
    'boundary',
    'teaching_move',
    'professor_qa',
  ],
};

function normalize(text: string) {
  return text
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[?？。!！]+$/u, '')
    .replace(/\s+/g, ' ');
}

function matches(question: string, term: string): boolean {
  const normalized = normalize(term);
  if (!normalized) return false;
  if (/\p{Script=Han}/u.test(normalized)) return question.includes(normalized);
  const escaped = normalized.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(
    `(?:^|[^\\p{L}\\p{N}])${escaped}(?:$|[^\\p{L}\\p{N}])`,
    'u',
  ).test(question);
}

function triggers(card: ReviewedTeachingCard) {
  const { en, zh } = cleanProfessorQa(card).bilingual.triggers;
  return [...en, ...zh];
}

function payload(card: ReviewedTeachingCard | undefined) {
  const value = card?.approvedPayload;
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function wikiReferences(cards: ReviewedTeachingCard[]) {
  return cards
    .filter((card) => card.type === 'ref_obj')
    .flatMap((card) => readLectureReferences(payload(card)));
}

export function prepareReviewedLecture(
  release: KnowledgeRelease,
  message: string,
  previousQuestion?: string,
  classifiedTopic?: string,
  previousObjectIds: string[] = [],
  locale?: string | null,
  semantic?: {
    professorEvidence?: ProfessorEvidence;
    rankedCards?: string[];
    exhibitQuery?: string;
    rankedParts?: ReadonlyMap<string, number>;
    ignoreProfessorQa?: boolean;
    collectOrdered?: (entries: LectureEntries) => void;
    collect?: (
      cards: ProfessorAnswer[],
      language: string,
      teachingIds: string[],
    ) => void;
  },
) {
  const pages = release.pages.map((page) => ({
    id: page.id ?? '',
    title: page.title,
    contentMd: page.contentMd ?? '',
    ...(page.sectionTags === undefined
      ? {}
      : { sectionTags: page.sectionTags }),
  }));
  const checked = validateReviewedTeachingPackage({
    courseId: release.courseId,
    releaseId: release.id,
    snapshot: { pages },
    candidate: release.teachingPackage,
  });
  if (!checked.valid)
    throw new ConflictException(`LECTURE_TEACHING_PACKAGE_${checked.reason}`);

  const question = normalize(message);
  const previous =
    previousQuestion &&
    /^(?:and\b|what about\b|why\b|how\b|can you elaborate\b|(?:please )?quote\b|那|那么|为什么|怎么|还有|举个例子|继续|(?:请)?(?:给我|引用|展示)(?:讲稿|老师的?)?(?:原文|原话))/u.test(
      question,
    )
      ? normalize(previousQuestion)
      : '';
  const language = lectureLanguage(message, previousQuestion, locale);
  const turnCategory: LectureCategory =
    /\b(why|apply|interpret|compare|mean here|comparar|comparación)\b|por qué|为什么|应用|如何理解|比较/u.test(
      question,
    )
      ? 'interpretive_application'
      : /\b(when|who|name|formula|how many)\b|哪年|是谁|公式/u.test(question)
        ? 'factual_recall'
        : 'concept_framework';
  const topicScores = new Map<string, number>();
  const compatible = checked.value.cards.filter(
    (card) =>
      CATEGORIES[turnCategory].includes(card.type) &&
      (card.useWhen.includes(turnCategory) || card.useWhen.includes('*')) &&
      !card.doNotUseWhen.some(
        (condition) =>
          condition === turnCategory || matches(question, condition),
      ),
  );
  const definitions = new Map(
    compatible.flatMap((card) => {
      const name = payload(card).definitionName;
      return card.type === 'concept' && typeof name === 'string'
        ? [[card.cardId, name] as const]
        : [];
    }),
  );
  const definitionTerms = new Map(
    compatible.flatMap((card) => {
      const name = definitions.get(card.cardId);
      if (!name) return [];
      const aliases = checked.value.glossary.find(
        (entry) => entry.conceptId === card.conceptId,
      )?.aliases;
      return [
        [
          card.cardId,
          [
            ...new Set(
              [
                name,
                card.bilingual.conceptLabel.en,
                card.bilingual.conceptLabel.zh,
                ...(aliases?.en ?? []),
                ...(aliases?.zh ?? []),
              ].filter(Boolean),
            ),
          ],
        ] as const,
      ];
    }),
  );
  if (semantic?.collectOrdered) {
    const qa = compatible.flatMap((card) => {
      if (card.type !== 'professor_qa') return [];
      const { question, answerMd, similarQuestions } = payload(card);
      const legacyQuestions =
        typeof question === 'string' ? [] : triggers(card);
      return (typeof question === 'string' || legacyQuestions.length) &&
        typeof answerMd === 'string' &&
        answerMd.trim()
        ? [
            {
              cardId: card.cardId,
              question:
                typeof question === 'string' ? question : legacyQuestions[0],
              legacyQuestions,
              answerMd,
              similarQuestions: Array.isArray(similarQuestions)
                ? similarQuestions.filter(
                    (item): item is string =>
                      typeof item === 'string' && !!item.trim(),
                  )
                : [],
            },
          ]
        : [];
    });
    const availableDefinitions = compatible.flatMap((card) => {
      const { answerMd } = payload(card);
      const name = definitions.get(card.cardId);
      const names = definitionTerms.get(card.cardId);
      return name && names && typeof answerMd === 'string' && answerMd.trim()
        ? [{ cardId: card.cardId, name, names, text: answerMd }]
        : [];
    });
    const matchingDefinitions = availableDefinitions.filter(({ names }) =>
      names.some((name) => asksForDefinition(message, name)),
    );
    semantic.collectOrdered({
      qa,
      definitions: availableDefinitions,
      definition:
        matchingDefinitions.length === 1 ? matchingDefinitions[0] : undefined,
      wikiReferences: () => wikiReferences(checked.value.cards),
      references: (text) => {
        const ids = new Set(
          [...text.matchAll(/\]\(refobj:([a-z0-9-]+)\)/g)].map(
            (match) => match[1],
          ),
        );
        return ids.size
          ? checked.value.cards
              .flatMap((card) => readLectureReferences(payload(card)))
              .filter(
                (ref) =>
                  ids.has(ref.id) &&
                  ref.requires.every((term) => matches(question, term)),
              )
          : [];
      },
    });
  }
  const mentionedDefinitions = (text: string) => {
    const mentions = [...definitionTerms].flatMap(([id, names]) =>
      names.flatMap((name) => {
        const term = definitionNamePattern(name);
        const pattern = /\p{Script=Han}/u.test(name)
          ? term
          : `(?:(?<=\\p{Script=Han})|(?<![\\p{L}\\p{N}]))${term}(?:(?=\\p{Script=Han})|(?![\\p{L}\\p{N}]))`;
        return [...text.matchAll(new RegExp(pattern, 'gu'))].map((match) => ({
          id,
          start: match.index,
          end: match.index + match[0].length,
        }));
      }),
    );
    return new Set(
      mentions
        .filter(
          (mention) =>
            !mentions.some(
              (other) =>
                other.start <= mention.start &&
                other.end >= mention.end &&
                (other.start < mention.start || other.end > mention.end),
            ),
        )
        .map(({ id }) => id),
    );
  };
  const explicitDefinitions = mentionedDefinitions(question);
  const definitionContinuation =
    !explicitDefinitions.size && !previousObjectIds.length && previousQuestion
      ? definitionFollowUp(message)
      : undefined;
  const inheritedDefinitions =
    definitionContinuation && previousQuestion
      ? mentionedDefinitions(normalize(previousQuestion))
      : new Set<string>();
  const activeDefinitions =
    inheritedDefinitions.size === 1
      ? inheritedDefinitions
      : explicitDefinitions;
  const semanticDefinition = semantic?.rankedCards?.find((id) =>
    definitions.has(id),
  );
  const quotedSources = new Set(
    checked.value.sources
      .filter((source) => matches(question, source.content))
      .map((source) => source.anchor.id),
  );
  const fromPassage = (card: ReviewedTeachingCard) =>
    card.type === 'concept' &&
    typeof payload(card).definitionName === 'string' &&
    card.sourceSupport.some((id) => quotedSources.has(id));
  const score = (card: ReviewedTeachingCard) => {
    const entry = checked.value.glossary.find(
      (item) => item.conceptId === card.conceptId,
    );
    const cardTriggers = triggers(card);
    if (card.type === 'professor_qa')
      return (
        semantic?.professorEvidence
          ? card.cardId === semantic.professorEvidence.cardId
          : cardTriggers.some((term) => normalize(term) === question)
      )
        ? 10000
        : 0;
    if (fromPassage(card)) return 9000;
    if (definitions.has(card.cardId) && activeDefinitions.size)
      return activeDefinitions.has(card.cardId)
        ? 1000 + normalize(definitions.get(card.cardId)!).length
        : 0;
    if (
      definitions.has(card.cardId) &&
      semanticDefinition &&
      card.cardId !== semanticDefinition
    )
      return 0;
    const terms =
      card.type === 'concept' || card.type === 'distinction'
        ? [
            ...cardTriggers,
            ...(entry?.aliases.en ?? []),
            ...(entry?.aliases.zh ?? []),
            card.bilingual.conceptLabel.en,
            card.bilingual.conceptLabel.zh,
          ]
        : cardTriggers;
    const rank = semantic?.rankedCards?.indexOf(card.cardId) ?? -1;
    return Math.max(
      rank < 0 ? 0 : 100 - rank,
      ...terms.map((term) => {
        if (matches(question, term)) return 1000 + normalize(term).length;
        return previous &&
          (card.type === 'concept' || card.type === 'distinction') &&
          matches(previous, term)
          ? normalize(term).length
          : 0;
      }),
    );
  };
  for (const card of compatible) {
    const value = score(card);
    if (value && card.topic !== '*')
      topicScores.set(
        card.topic,
        Math.max(value, topicScores.get(card.topic) ?? 0),
      );
  }
  const highest = Math.max(0, ...topicScores.values());
  const topics = [...topicScores].filter(([, value]) => value === highest);
  const hints = new Map<string, Set<string>>();
  for (const card of compatible) {
    if (card.topic === '*' || card.type !== 'concept') continue;
    const concepts = hints.get(card.topic) ?? new Set<string>();
    concepts.add(card.bilingual.conceptLabel.en);
    if (card.bilingual.conceptLabel.zh)
      concepts.add(card.bilingual.conceptLabel.zh);
    hints.set(card.topic, concepts);
  }
  const topicHints = Array.from(hints, ([id, concepts]) => ({
    id,
    concepts: [...concepts].slice(0, 12),
  })).slice(0, 40);
  const inferred =
    classifiedTopic && topicHints.some((hint) => hint.id === classifiedTopic)
      ? classifiedTopic
      : null;
  const topic = inferred ?? (topics.length === 1 ? topics[0][0] : null);
  let scoped = compatible.filter(
    (card) => card.topic === '*' || card.topic === topic,
  );
  const matchesQa = compatible.filter(
    (card) =>
      !semantic?.ignoreProfessorQa &&
      card.type === 'professor_qa' &&
      score(card),
  );
  const qa = matchesQa.length === 1 && !inferred ? matchesQa[0] : undefined;
  scoped = scoped.filter((card) => card.type !== 'professor_qa' || card === qa);
  const applicable = (card: ReviewedTeachingCard) =>
    score(card) > 0 || (inferred === card.topic && card.type === 'concept');
  const matched = scoped.filter(applicable);
  const byPriority = (a: ReviewedTeachingCard, b: ReviewedTeachingCard) =>
    a.priority - b.priority ||
    (a.cardId < b.cardId ? -1 : a.cardId > b.cardId ? 1 : 0);
  const move = scoped
    .filter((card) => card.type === 'teaching_move')
    .sort(byPriority)[0];
  const lens = scoped
    .filter(
      (card) =>
        card.type === 'lens' &&
        (score(card) || payload(card).defaultForTopic === true),
    )
    .sort(byPriority)[0];
  const isStudentQuestion =
    /[?？]\s*$/u.test(message) ||
    /^(?:is|are|does|do|can|could|what|why|how)\b|^(?:是不是|是否|什么|如何|为什么)/u.test(
      question,
    );
  const detectedFrame =
    matched.find((card) => card.type === 'frame')?.cardId ?? null;
  const likelyIssue = isStudentQuestion
    ? null
    : (matched.find((card) => card.type === 'misreading')?.cardId ?? null);
  if (isStudentQuestion) {
    const possibleMisreadings = new Set(
      scoped
        .filter((card) => card.type === 'misreading')
        .map((card) => card.cardId),
    );
    scoped = scoped
      .filter((card) => card.type !== 'misreading')
      .map((card) => ({
        ...card,
        links: card.links.filter((id) => !possibleMisreadings.has(id)),
      }));
  }
  const decision = {
    turnCategory,
    detectedFrame,
    likelyIssue,
    interpretiveLensId: lens?.cardId ?? null,
    teachingMove: move?.cardId ?? 'explain',
    currentTurnContract: {
      speechAct: detectedFrame ? 'reframe' : 'explain',
      responseLanguage: language,
      requiredTerms: [],
      closeAfterResponse: true,
    },
  };
  const display = exhibitDisplay(message);
  const trace = {
    exhibitDisplay: display,
    exhibitCandidateIds: [] as string[],
    packageHash: checked.packageHash,
    topic,
    turnCategory,
    qaId: semantic?.professorEvidence ? qa?.cardId : undefined,
    selectedCardIds: [] as string[],
    sourceIds: [] as string[],
    excluded: [] as Array<{ cardId: string; reason: string }>,
    objectIds: [] as string[],
    outcome: 'no_applicable_evidence',
  };
  if (matchesQa.length > 1 || topics.length > 1)
    trace.outcome = 'ambiguous_match';
  const clarify = () => ({
    kind: 'clarify' as const,
    trace,
    searchCourse:
      definitions.size > 0 &&
      isStudentQuestion &&
      retrievalTerms(question).length > 1,
    topicHints: matchesQa.length > 1 || inferred ? [] : topicHints,
    directAnswer:
      language === 'zh-CN'
        ? '我还无法确定哪一部分课程材料适用。你可以告诉我具体的概念，或贴出你正在看的段落吗？'
        : 'Which course concept or passage are you referring to? That will help me use the right course material.',
  });
  const ambiguousDefinition =
    [...explicitDefinitions].filter((id) =>
      definitionTerms.get(id)?.some((name) => asksForDefinition(message, name)),
    ).length > 1;
  if (inheritedDefinitions.size > 1 || ambiguousDefinition) {
    trace.outcome = ambiguousDefinition
      ? 'ambiguous_definition_request'
      : 'ambiguous_definition_follow_up';
    return {
      ...clarify(),
      searchCourse: false,
      topicHints: [],
      directAnswer:
        language === 'zh-CN'
          ? '你想进一步了解哪个概念？'
          : 'Which concept would you like me to explain further?',
    };
  }
  const primary =
    qa ??
    matched
      .filter((card) =>
        ['concept', 'distinction', 'frame', 'source'].includes(card.type),
      )
      .sort((a, b) =>
        fromPassage(a) ||
        fromPassage(b) ||
        semantic?.rankedCards?.length ||
        activeDefinitions.has(a.cardId) ||
        activeDefinitions.has(b.cardId)
          ? score(b) - score(a) || byPriority(a, b)
          : byPriority(a, b),
      )[0] ??
    (likelyIssue && semantic?.rankedCards?.includes(likelyIssue)
      ? scoped.find(
          (card) =>
            card.type === 'concept' &&
            card.conceptId ===
              matched.find((issue) => issue.cardId === likelyIssue)?.conceptId,
        )
      : undefined);
  const approvedAnswer = payload(qa);
  const bodyInCard = approvedAnswer.answerMd;
  const evidence = semantic?.professorEvidence;
  if (qa && evidence && typeof bodyInCard === 'string') {
    const { coverage, excerpts } = evidence;
    const body = excerpts.join('\n\n');
    const referenced = new Set(
      [...body.matchAll(/\]\(refobj:([a-z0-9-]+)\)/g)].map((match) => match[1]),
    );
    const references = checked.value.cards
      .flatMap((card) => readLectureReferences(payload(card)))
      .filter(
        (ref) =>
          referenced.has(ref.id) &&
          ref.requires.every((term) => matches(question, term)),
      );
    return {
      kind: 'reviewed' as const,
      planner: decision,
      exhibits: [],
      focus: undefined,
      followUp: false,
      directAnswer: undefined,
      knowledge: JSON.stringify({
        approvedAnswer: body,
        coveredQuestion: evidence.scope,
        ...(coverage === 'partial'
          ? { remainingQuestionParts: evidence.missingRequirements }
          : {}),
        keyPassages: excerpts,
      }),
      outputContract: [
        'Answer the current question in the requested language. Use the professor evidence for the covered question. Preserve every relevant conclusion, explanation, condition, unit and exception. Adapt examples and length to the student.',
        coverage === 'partial'
          ? 'For the remaining parts use only supplied course material. If support is missing, say which part cannot be established.'
          : 'Quote the original wording when the student explicitly asks for it.',
      ].join(' '),
      references,
      trace: {
        ...trace,
        outcome: 'selected',
        qaCoverage: coverage,
        qaEvidenceRanges: excerpts.map((quote) => ({
          start: bodyInCard.indexOf(quote),
          length: quote.length,
        })),
        selectedCardIds: [qa.cardId],
        sourceIds: qa.sourceSupport,
      },
    };
  }
  const exhibits = lectureExhibits(checked.value.cards).filter(
    ({ ref }) =>
      display === 'auto' ||
      (display === 'image' && ref.kind === 'image') ||
      (display === 'no-image' && ref.kind === 'latex'),
  );
  const explicitFormula = hasExplicitFormula(message);
  const dependent = !explicitFormula && isExhibitDependent(message);
  const referent =
    !explicitFormula &&
    (previousObjectIds.length || dependent) &&
    display !== 'words'
      ? followUpKind(message)
      : undefined;
  const objectNoun =
    referent === 'latex'
      ? '哪个公式'
      : referent === 'image'
        ? '哪张图'
        : '哪个图或公式';
  let candidates = matchExhibits(exhibits, question, previousQuestion);
  if (
    !candidates.length &&
    display === 'image' &&
    semantic?.exhibitQuery &&
    !dependent
  ) {
    // Reuse the same search translation. Only published images that match
    // the translated request can become the focus of this turn.
    candidates = matchExhibits(exhibits, semantic.exhibitQuery);
  }
  if (
    !candidates.length &&
    !dependent &&
    !/\d/u.test(question) &&
    display !== 'words'
  ) {
    candidates = exhibits.filter(
      (item) =>
        item.cardId === semantic?.rankedCards?.[0] &&
        item.ref.requires.every((term) => matches(question, term)),
    );
  }
  const mentionedFormulas = exhibits.filter(
    (item) =>
      item.ref.kind === 'latex' &&
      item.names.some((name) => name && matches(question, name)),
  );
  if (mentionedFormulas.length > 1) candidates = mentionedFormulas;
  trace.exhibitCandidateIds = candidates.map((item) => item.ref.id);
  let followUp = false;
  let imageRequest: ReturnType<typeof imageKnowledgeRequest>;
  if (!qa && matchesQa.length === 0) {
    const formulaQuestion = question.replace(/\.+$/u, '').trimEnd();
    const displayTarget = formulaQuestion.replace(
      /^(?:(?:please\s+)?(?:(?:can|could) you\s+)?(?:show(?: me)?|display|view|write(?: out)?)\s+|(?:请|帮我)*(?:展示|显示|给我看|看看|写出)\s*)/iu,
      '',
    );
    const target = displayTarget
      .replace(/^what (?:is|are)\s+/iu, '')
      .replace(/^the\s+/iu, '');
    const formulaName = target
      .replace(/(?:\s+(?:formula|equation)|(?:的)?(?:公式|算式|等式))$/iu, '')
      .trim();
    const formulaByName = new Map(
      displayTarget !== formulaQuestion || formulaName !== target
        ? checked.value.cards.flatMap((card) => {
            const items = exhibits.filter(
              (item) => item.cardId === card.cardId,
            );
            if (items.length !== 1) return [];
            const [item] = items;
            if (
              item.ref.kind !== 'latex' ||
              !item.ref.requires.every((term) => matches(question, term))
            )
              return [];
            const meta = payload(card);
            const aliases: unknown[] = Array.isArray(meta.aliases)
              ? meta.aliases
              : [];
            const names = [...item.names, meta.displayName, ...aliases];
            return names.some(
              (name) =>
                typeof name === 'string' &&
                !!normalize(name) &&
                [target, formulaName].includes(normalize(name)),
            )
              ? [[card.cardId, item.ref.id] as const]
              : [];
          })
        : [],
    );
    const named = checked.value.cards.filter((card) => {
      if (formulaByName.has(card.cardId)) return true;
      if (!exhibits.some((item) => item.cardId === card.cardId)) return false;
      const meta = payload(card);
      return [
        meta.code,
        ...(Array.isArray(meta.aliases) ? (meta.aliases as unknown[]) : []),
      ].some(
        (code) =>
          typeof code === 'string' &&
          matches(
            question.replace(
              /(\p{Script=Han})(?=[a-z0-9])|([a-z0-9])(?=\p{Script=Han})/gu,
              '$1$2 ',
            ),
            code,
          ),
      );
    });
    if (named.length === 1) {
      const card = named[0];
      const references = readLectureReferences(payload(card));
      const ref =
        references.find((item) => item.id === formulaByName.get(card.cardId)) ??
        references[0];
      const summary =
        card.bilingual.summary[language === 'zh-CN' ? 'zh' : 'en'] ||
        card.bilingual.summary.en;
      const legacyShowOnly =
        /^(?:(?:请|帮我|用中文|用英文|please\s+)*(?:展示|显示|看看|show\b|display\b|view\b))/i.test(
          question,
        ) &&
        !/[?？]|为什么|为何|如何|怎么|解释|说明|读出|解读|\b(why|how|explain|read|interpret)\b/i.test(
          question,
        );
      const numberOnly = question
        .replace(/^(?:请)?(?:解释|explain\s+)/i, '')
        .trim();
      const codes = [
        ref?.code,
        ...(Array.isArray(payload(card).aliases)
          ? (payload(card).aliases as string[])
          : []),
      ].filter(
        (code): code is string => typeof code === 'string' && !!code.trim(),
      );
      const showOnly =
        ref?.kind === 'image'
          ? isImageDisplayOnly(message, codes, [
              ref.label,
              ...Object.values(card.bilingual.conceptLabel),
              ...Object.values(card.bilingual.summary),
            ])
          : legacyShowOnly;
      if (
        ref &&
        (formulaByName.has(card.cardId) ||
          (summary &&
            (showOnly ||
              codes.some((code) => code && normalize(code) === numberOnly))))
      )
        return {
          kind: 'reference' as const,
          trace: {
            ...trace,
            outcome: 'named_reference',
            selectedCardIds: [card.cardId],
          },
          directAnswer: [summary, '[' + ref.label + '](refobj:' + ref.id + ')']
            .filter(Boolean)
            .join('\n\n'),
          references,
        };
      if (ref) candidates = exhibits.filter((item) => item.ref.id === ref.id);
      if (ref?.kind === 'image' && candidates.length === 1)
        imageRequest = imageKnowledgeRequest(
          message,
          codes,
          candidates[0].names,
        );
    } else if (
      referent &&
      (referent !== 'any' || previousObjectIds.length) &&
      !candidates.some((item) =>
        item.names.some((name) => question.includes(normalize(name))),
      )
    ) {
      const sameKind = candidates.filter(
        (item) => referent === 'any' || item.ref.kind === referent,
      );
      candidates = exhibits.filter(
        (item) =>
          (referent === 'any' || item.ref.kind === referent) &&
          previousObjectIds.includes(item.ref.id),
      );
      if (!candidates.length) candidates = sameKind;
      if (
        !candidates.length &&
        exhibits.length &&
        dependent &&
        display === 'auto' &&
        !/[。；;]|[.!?]\s/.test(message)
      )
        return {
          ...clarify(),
          searchCourse: false,
          topicHints: [],
          exhibitClarification: true,
          directAnswer:
            language === 'zh-CN'
              ? `你指的是${objectNoun}？可以告诉我名称或课程内编号。`
              : 'Which exhibit do you mean? Please give its name or course number.',
        };
    }
    followUp =
      !!referent &&
      candidates.length === 1 &&
      previousObjectIds.includes(candidates[0].ref.id) &&
      !/(?:展示|显示|看看)|\bshow\b/i.test(message);
    trace.exhibitCandidateIds = candidates.map((item) => item.ref.id);
    if (
      candidates.length > 1 &&
      (display === 'image' || (dependent && referent && display === 'auto'))
    ) {
      return {
        ...clarify(),
        topicHints: [],
        exhibitClarification: true,
        directAnswer:
          (language === 'zh-CN'
            ? '你想了解其中哪一项？'
            : 'Which exhibit do you mean? ') +
          candidates
            .slice(0, 2)
            .map((item) => item.ref.label)
            .join(' / '),
      };
    }
  }
  if (semantic?.collect && !matchesQa.length && !dependent && !referent) {
    const answers = compatible.flatMap((card): ProfessorAnswer[] => {
      const { question, answerMd } = payload(card);
      return card.type === 'professor_qa' &&
        typeof question === 'string' &&
        typeof answerMd === 'string'
        ? [{ cardId: card.cardId, question, answerMd }]
        : [];
    });
    const teachingIds = compatible
      .filter(
        (card) =>
          card.type === 'concept' ||
          (!isStudentQuestion && card.type === 'misreading'),
      )
      .map((card) => card.cardId);
    if (display !== 'words')
      teachingIds.push(...exhibits.map((item) => item.cardId));
    semantic.collect(
      display === 'image' ? [] : answers,
      language,
      candidates.length ? [] : teachingIds,
    );
  }
  const focus =
    matchesQa.length === 0 && candidates.length === 1
      ? candidates[0]
      : undefined;
  if (!primary || qa) {
    if (
      qa ||
      (!matchesQa.length &&
        (focus ||
          checked.value.cards.every(
            (card) =>
              card.type === 'ref_obj' ||
              (card.type === 'professor_qa' && payload(card).question),
          )))
    )
      return {
        kind: 'wiki' as const,
        trace,
        directCandidate:
          qa && typeof bodyInCard === 'string' && bodyInCard.trim()
            ? {
                cardId: qa.cardId,
                question:
                  typeof approvedAnswer.question === 'string'
                    ? approvedAnswer.question
                    : message,
                answerMd: bodyInCard,
              }
            : undefined,
        exhibits,
        focus,
        imageRequest,
        followUp,
        mentionedFormulas,
        wikiReferences: wikiReferences(checked.value.cards),
      };
    return clarify();
  }
  const queryTerms = retrievalTerms(question);
  const teachingPackage = {
    ...checked.value,
    cards: scoped.map((card) => {
      const data = payload(card);
      if (
        !applicable(card) ||
        !definitions.has(card.cardId) ||
        typeof data.answerMd !== 'string' ||
        data.answerMd.length <= 2400
      )
        return card;
      const [opening, ...rest] = answerSections(data.answerMd);
      const rank = (text: string) =>
        queryTerms.filter((term) => text.toLowerCase().includes(term)).length;
      const indexedPart = semantic?.rankedParts?.get(card.cardId);
      const best =
        (indexedPart ? [opening, ...rest][indexedPart - 1] : undefined) ??
        rest.reduce(
          (selected, section) =>
            rank(section) > rank(selected) ? section : selected,
          opening,
        );
      const lead = opening.split(/\n\n|(?<=[。！？])|(?<=[.!?])\s+/u)[0];
      return {
        ...card,
        approvedPayload: {
          ...data,
          answerMd:
            best === opening || lead.length > 450 ? best : lead + '\n\n' + best,
        },
      };
    }),
  };
  const planner = validatePlannerSlice({
    candidate: decision,
    action: 'study_question',
    teachingPackage,
    defaultTeachingMove: 'explain',
  });
  if (!planner.valid) {
    trace.outcome = planner.reason;
    return clarify();
  }
  const selected = selectPackageContext({
    teachingPackage,
    planner: planner.value,
    candidateScores: scoped
      .filter((card) => applicable(card) || card.type === 'boundary')
      .map((card) => ({
        cardId: card.cardId,
        score: Math.min(1, score(card) / 10000),
      })),
    requiredCardIds: [primary.cardId],
    defaultTeachingMove: 'explain',
    minCards: 1,
    maxCards: 12,
    maxTokens: 3000,
  });
  if (!selected.valid) {
    trace.outcome = selected.reason;
    return clarify();
  }
  trace.selectedCardIds = selected.selectedCardIds;
  trace.sourceIds = selected.selectedSources.map((source) => source.anchor.id);
  trace.excluded = selected.excluded;
  trace.outcome = inferred
    ? 'selected_after_topic_classification'
    : matchesQa.length > 1
      ? 'selected_after_qa_conflict'
      : 'selected';
  const references = new Map<string, LectureReference>();
  const catalogue = new Map(
    checked.value.cards.flatMap((card) =>
      readLectureReferences(payload(card)).map(
        (item) => [item.id, item] as const,
      ),
    ),
  );
  const attach = (ref: LectureReference) => {
    if (ref.requires.every((term) => matches(question, term)))
      references.set(ref.id, ref);
  };
  const markdown = [
    ...selected.selectedCards.map((card) => payload(card).answerMd),
    ...selected.selectedSources.map((source) => source.content),
  ];
  for (const body of markdown) {
    if (typeof body !== 'string') continue;
    for (const [, id] of body.matchAll(/\]\(refobj:([a-z0-9-]+)\)/g)) {
      const ref = catalogue.get(id);
      if (ref) attach(ref);
    }
  }
  for (const card of selected.selectedCards) {
    for (const ref of readLectureReferences(payload(card)))
      if (ref.requires.length) attach(ref);
  }
  if (focus) {
    if (followUp) references.delete(focus.ref.id);
    else attach(focus.ref);
  }
  const descriptions = exhibits.filter(
    (item) =>
      item === focus ||
      references.has(item.ref.id) ||
      mentionedFormulas.includes(item),
  );
  let linkedSource: ReturnType<typeof passageSource> | undefined;
  const linkedText =
    focus &&
    linkedExhibitPassage(pages, focus.ref.id, (title, body) => {
      linkedSource = passageSource(title, null, body);
    });
  const definitionNames = selected.selectedCardIds.flatMap((id) => {
    const name = definitions.get(id);
    return name ? [name] : [];
  });
  const definitionCards = selected.selectedCards.filter((card) =>
    definitions.has(card.cardId),
  );
  const definitionIds = definitionCards.map((card) => card.cardId);
  const names = definitionIds.flatMap((id) => definitionTerms.get(id) ?? []);
  const requests = partitionDefinitionRequests(
    message,
    definitionIds.map((id) => definitionTerms.get(id) ?? []),
  );
  const hasScript = definitionCards.every(
    (card) => card.sourceSupport.length > 0,
  );
  const inherited =
    inheritedDefinitions.size === 1 &&
    definitionIds.some((id) => inheritedDefinitions.has(id))
      ? definitionContinuation
      : undefined;
  const definition = definitionNames.length
    ? {
        names: definitionNames,
        cardIds: definitionIds,
        requests,
        uniqueDefinition:
          explicitDefinitions.size === 1 &&
          requests.covered.length === 1 &&
          !requests.remaining.length,
        inherited,
        gaps:
          inherited && (inherited !== 'quotation' || !hasScript)
            ? [message]
            : requests.covered.length
              ? requests.remaining.filter(
                  (part) => !hasScript || !asksForCourseScript(part),
                )
              : definitionGaps(message, names, hasScript),
      }
    : undefined;
  return {
    kind: 'reviewed' as const,
    linkedSource,
    citationPages: selected.selectedSources.map(({ pageTitle, anchor }) => ({
      pageTitle,
      pageId: anchor.pageId,
      heading: anchor.headingPath.join(' — '),
    })),
    exhibits,
    focus,
    followUp,
    trace,
    directAnswer: undefined,
    planner: planner.value,
    definition,
    knowledge: [
      selected.knowledgeText,
      exhibitEvidence(descriptions),
      linkedText,
    ]
      .filter(Boolean)
      .join('\n\n'),
    references: [...references.values()],
    outputContract: definition
      ? 'Use the supplementary definition for the concept. State what it means first and then explain it intuitively when supported. For a follow-up, expand the inherited concept with the requested process or example. Attribute lecture quotations only to actual supplied script passages. If the requested wording is unavailable, say so. For requested reasons, examples or comparisons use supporting evidence and say when it is missing.'
      : 'Use the approved evidence for course-specific claims.',
  };
}
