import { createHash } from 'node:crypto';
import { retrievalTerms } from '../../common/retrieval-terms';
import type {
  SocraticMisunderstanding,
  SocraticPackage,
} from '../../ks/contract/socratic-package';

export type PracticeQuestion =
  | { source: 'approved'; cardId: string; questionId: string }
  | {
      source: 'course';
      question: string;
      page: number;
      offset: number;
      length: number;
      hash: string;
    };

export type PracticeChoice = 'same' | 'different' | 'course' | 'end';
export type PracticeState =
  | { kind: 'question'; exercise: PracticeQuestion }
  | { kind: 'choice'; choices: PracticeChoice[] };

export type PracticePage = { id?: string; title: string; contentMd?: string };

const fingerprint = (text: string) =>
  createHash('sha256').update(text).digest('hex');
const stem = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}]+/gu, '');

const historyKey = (prefix: string, value: string) =>
  prefix + createHash('sha256').update(value).digest('base64url').slice(0, 22);

export function practiceKey(exercise: PracticeQuestion) {
  return exercise.source === 'approved'
    ? exercise.questionId
    : fingerprint(stem(exercise.question));
}

export function wasAsked(asked: string[], id: string, question: string) {
  const normalized = stem(question);
  return (
    asked.includes(id) ||
    asked.includes(historyKey('i', id)) ||
    asked.includes(historyKey('q', normalized)) ||
    asked.includes(fingerprint(normalized)) ||
    // Older traces used a less restrictive normalization for generated stems.
    asked.includes(
      fingerprint(
        question
          .normalize('NFKC')
          .toLowerCase()
          .replace(/[\s?？]+/g, ''),
      ),
    )
  );
}

export function rememberPractice(
  asked: string[],
  id: string,
  question: string,
) {
  return [
    ...new Set([
      ...asked,
      historyKey('i', id),
      historyKey('q', stem(question)),
    ]),
  ];
}

const chineseDigits = '零一二三四五六七八九';

function fractionInteger(raw: string) {
  if (/^[0-9]{1,12}$/.test(raw)) return BigInt(raw);
  const value = raw.replace(/两/g, '二').replace(/〇/g, '零');
  if (/^[零一二三四五六七八九]$/.test(value))
    return BigInt(chineseDigits.indexOf(value));
  const tens = /^([一二三四五六七八九])?十([一二三四五六七八九])?$/.exec(value);
  if (tens)
    return BigInt(
      (tens[1] ? chineseDigits.indexOf(tens[1]) : 1) * 10 +
        (tens[2] ? chineseDigits.indexOf(tens[2]) : 0),
    );
}

function parseFraction(value: string) {
  const parts = /^(\S+?)\s*(\/|分之)\s*(\S+)$/.exec(value.trim());
  if (!parts) return;
  const numerator = fractionInteger(parts[parts[2] === '分之' ? 3 : 1]);
  const denominator = fractionInteger(parts[parts[2] === '分之' ? 1 : 3]);
  if (numerator !== undefined && denominator !== undefined)
    return { numerator, denominator };
}

export function gradeSimpleFraction(
  question: string,
  answer: string,
  message: string,
) {
  if (
    !/用分数表示|分数.*表示|as a fraction|what fraction/i.test(question) ||
    /为什么|原因|解释|理由|过程|说明|分别|最简|约分|带分数|why|explain|justify|simplest|show|mixed/i.test(
      question,
    ) ||
    (question.match(/[?？]/g)?.length ?? 0) > 1
  )
    return;
  const submitted = parseFraction(
    message
      .normalize('NFKC')
      .trim()
      .replace(/[。.!！]$/u, ''),
  );
  if (!submitted) return;
  const reference = answer.normalize('NFKC').replace(/[`*]/g, '').trim();
  const leading =
    /^(?:答案\s*(?:是|为|:)\s*|用\s*|the answer is\s*)?([0-9零〇一二两三四五六七八九十]+\s*(?:\/|分之)\s*[0-9零〇一二两三四五六七八九十]+)(?=\s|[。,.，;；!！]|表示|$)/i.exec(
      reference,
    );
  if (
    !leading ||
    /[0-9零〇一二两三四五六七八九十]+\s*(?:\/|分之)\s*[0-9零〇一二两三四五六七八九十]+/.test(
      reference.slice(leading[0].length),
    )
  )
    return;
  const expected = parseFraction(leading[1]);
  if (!expected?.denominator) return;
  return submitted.denominator !== 0n &&
    submitted.numerator * expected.denominator ===
      expected.numerator * submitted.denominator
    ? ('correct' as const)
    : ('incorrect' as const);
}

export function prerequisiteCards(
  pack: SocraticPackage,
  card: SocraticMisunderstanding,
) {
  const chain = new Map([[card.id, card]]);
  let parent = card.parentId;
  while (parent && !chain.has(parent)) {
    const target = pack.misunderstandings.find((entry) => entry.id === parent);
    if (!target) break;
    chain.set(parent, target);
    parent = target.parentId;
  }
  return chain;
}

export function practiceCandidates(
  pack: SocraticPackage,
  excluded: Set<string>,
  anchor: { card?: SocraticMisunderstanding; pageId?: string; topic: string },
  asked: string[],
  pages: PracticePage[],
) {
  const excludedIds = new Set<string>();
  const excludedStems = new Set<string>();
  for (const entry of pack.misunderstandings) {
    for (const question of entry.questions) {
      if (excluded.has(entry.id)) excludedIds.add(question.id);
      if (
        excluded.has(entry.id) ||
        wasAsked(asked, question.id, question.question)
      )
        excludedStems.add(stem(question.question));
    }
  }
  const definitions = anchor.card?.definitions ?? [];
  const definitionIds = new Set(definitions.map((entry) => entry.id));
  const pageIds = new Set(
    [anchor.pageId, ...definitions.map((entry) => entry.sourcePageId)].filter(
      Boolean,
    ),
  );
  const terms = retrievalTerms(anchor.topic);
  const sources = pages.filter((page) => page.contentMd?.trim());
  const seen = new Set<string>();
  return pack.misunderstandings.flatMap((entry) => {
    if (excluded.has(entry.id)) return [];
    const topic = [entry.name, ...entry.definitions.map((item) => item.name)]
      .join(' ')
      .normalize('NFKC')
      .toLowerCase();
    const related =
      entry.id === anchor.card?.id ||
      entry.definitions.some(
        (item) =>
          definitionIds.has(item.id) ||
          (item.sourcePageId && pageIds.has(item.sourcePageId)),
      );
    const inCourse = sources.some((page) => {
      const text = `${page.title}\n${page.contentMd}`
        .normalize('NFKC')
        .toLowerCase();
      return (
        [entry.name, ...entry.definitions.map((item) => item.name)].some(
          (name) => {
            const concept = name.normalize('NFKC').trim().toLowerCase();
            return concept.length >= 2 && text.includes(concept);
          },
        ) ||
        entry.definitions.some(
          (item) => item.sourcePageId && item.sourcePageId === page.id,
        )
      );
    });
    if (!related && !inCourse) return [];
    const topicMatch = inCourse && terms.some((term) => topic.includes(term));
    return entry.questions.flatMap((question) => {
      const key = stem(question.question);
      if (
        question.depth === 'high' ||
        excludedIds.has(question.id) ||
        excludedStems.has(key) ||
        wasAsked(asked, question.id, question.question) ||
        seen.has(key)
      )
        return [];
      seen.add(key);
      return [
        {
          source: 'approved' as const,
          cardId: entry.id,
          questionId: question.id,
          related: related || topicMatch,
          depth: question.depth,
        },
      ];
    });
  });
}

export function resolvePracticeQuestion(
  exercise: PracticeQuestion,
  pack: SocraticPackage,
  pages: PracticePage[],
): SocraticQuestionView | undefined {
  if (exercise.source === 'approved') {
    const card = pack.misunderstandings.find(
      (item) => item.id === exercise.cardId,
    );
    const question = card?.questions.find(
      (item) => item.id === exercise.questionId,
    );
    const page = pages.find(
      (item) =>
        item.id &&
        card?.definitions.some(
          (definition) => definition.sourcePageId === item.id,
        ),
    );
    return question && { ...question, title: page?.title };
  }
  const page = pages[exercise.page];
  const evidence = page?.contentMd?.slice(
    exercise.offset,
    exercise.offset + exercise.length,
  );
  if (!evidence || fingerprint(evidence) !== exercise.hash) return;
  return {
    question: exercise.question,
    answerMd: evidence,
    depth: 'medium',
    title: page.title,
  };
}

interface SocraticQuestionView {
  question: string;
  answerMd: string;
  depth: 'low' | 'medium' | 'high';
  title?: string;
}

export function practicePassages(
  pages: PracticePage[],
  topic: string,
  retrieved?: string[],
  onlyPage?: PracticePage,
) {
  const terms = retrievalTerms(topic);
  return pages
    .flatMap((page, pageIndex) => {
      if (onlyPage && page !== onlyPage) return [];
      const body = page.contentMd ?? '';
      const paragraphs = retrieved ?? body.split(/\r?\n\s*\r?\n/);
      return paragraphs.flatMap((raw) => {
        const text = raw.trim().slice(0, 900);
        const offset = body.indexOf(text);
        if (text.length < 24 || offset < 0) return [];
        const lookup = `${page.title} ${text}`.normalize('NFKC').toLowerCase();
        return [
          {
            page: pageIndex,
            offset,
            title: page.title,
            text,
            score: terms.filter((term) => lookup.includes(term)).length,
          },
        ];
      });
    })
    .sort((left, right) => right.score - left.score)
    .slice(0, 6);
}

export function groundedPractice(
  result: unknown,
  passages: ReturnType<typeof practicePassages>,
  asked: string[],
  excludedQuestions: string[],
): PracticeQuestion | undefined {
  if (
    !result ||
    typeof result !== 'object' ||
    !('question' in result) ||
    !('evidence' in result) ||
    !('source' in result)
  )
    return;
  const question =
    typeof result.question === 'string' ? result.question.trim() : '';
  const evidence =
    typeof result.evidence === 'string' ? result.evidence.trim() : '';
  const source =
    typeof result.source === 'number' && Number.isInteger(result.source)
      ? passages[result.source]
      : undefined;
  if (
    !source ||
    evidence.length < 10 ||
    evidence.length > 400 ||
    question.length > 400 ||
    !/^[^?？\r\n<>]+[?？]$/u.test(question)
  )
    return;
  const within = source.text.indexOf(evidence);
  const key = stem(question);
  if (
    within < 0 ||
    wasAsked(asked, fingerprint(key), question) ||
    excludedQuestions.some((previous) => stem(previous) === key)
  )
    return;
  return {
    source: 'course',
    question,
    page: source.page,
    offset: source.offset + within,
    length: evidence.length,
    hash: fingerprint(evidence),
  };
}

export function choosePractice<T extends { related: boolean }>(
  candidates: T[],
  seed: string,
  direction?: PracticeChoice,
) {
  const eligible = direction
    ? candidates.filter((item) => item.related === (direction === 'same'))
    : candidates;
  if (!eligible.length) return;
  const related = eligible.filter((item) => item.related);
  const pool = related.length ? related : eligible;
  return pool[Number.parseInt(fingerprint(seed).slice(0, 8), 16) % pool.length];
}
