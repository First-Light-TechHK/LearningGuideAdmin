import { retrievalTerms } from '../../common/retrieval-terms';

type OpeningMismatch =
  | 'missing_object'
  | 'missing_category'
  | 'detached_question'
  | 'invalid_label'
  | 'subject_mismatch'
  | 'label_mismatch'
  | 'unsupported_subject';

export type LabelIssue =
  'not_in_request' | 'not_in_question' | 'different_terms';

const contextual =
  /背景|相关性|联系|关联|关系|\b(?:background|context|relationship|connection|relevance)\b/iu;
const generic =
  /^(?:背景|知识|联系|关系|关联|相关性?|了解|知道|不是|或者|可以|什么|事件|一下|关于|请问|background|knowledge|context|relationship|connection|relevance|between|with|from|have|would|could|like|some|help|understand|event|affair|case|historical|relate|relates|explain|include|please|know|much|little|not)$/iu;

// Separate the requested object from introductory remarks and a comparison
// target. A match on the second subject alone must not validate the opening.
function subject(text: string) {
  // A course or lesson can be the frame of the question. Extract the
  // named object after the verb, not the course name before it.
  const object = courseObject.exec(text)?.[1];
  if (object) return object;
  const request = text
    .split(
      /(?:解释|介绍|讲解|说说|谈谈)(?:一下)?|\b(?:explain|describe|include|background|context|relevance|relationship|connection)\s+(?:(?:of|to|for|between|behind|on)\s+)?/iu,
    )
    .at(-1)!;
  return request.split(
    /(?:与|和|跟|的背景|之间)|\s+(?:and|to|in relation to|relates? to)\s+/iu,
  )[0];
}

const courseObject =
  /\b(?:course|class|lesson|module)\b[^.!?\n]{0,100}?\b(?:include|cover|mention|discuss|teach|study)s?\s+([^?!.\n]{2,120})/iu;

const normalize = (text: string) =>
  text
    .normalize('NFKC')
    .replace(/[\s\p{P}]+/gu, ' ')
    .trim();

function evidence(text: string, exclude = new Set<string>()) {
  const normalized = normalize(text);
  const terms = retrievalTerms(normalized).filter(
    (term) => !exclude.has(term) && !generic.test(term) && /\p{L}/u.test(term),
  );
  // Segmenters can split a short name into single characters, which the
  // retrieval tokenizer omits. Keep the intact name for literal checks.
  if (
    !terms.length &&
    /^\p{Script=Han}{2,10}$/u.test(normalized) &&
    !generic.test(normalized)
  )
    terms.push(normalized);
  const initials = terms
    .filter((term) => /^[a-z]+$/u.test(term))
    .map((term) => term[0])
    .join('');
  const abbreviations = (normalized.match(/\b[A-Z]{2,8}\b/gu) ?? [])
    .map((s) => s.toLowerCase())
    .filter((term) => terms.includes(term));
  const words = new Set(
    normalized.toLowerCase().match(/[\p{Script=Latin}\d]+/gu),
  );
  return {
    terms,
    initials,
    abbreviations,
    words,
    text: normalized.toLowerCase(),
  };
}

type Evidence = ReturnType<typeof evidence>;

// Only bind an explicit, named object and category. A pronoun or an
// ambiguous long clause must not become a compulsory topic label.
function membership(text: string) {
  const zh = text
    .trim()
    .match(
      /(?:^|[，。；,;])\s*(?:为什么|为何|怎么)?([\p{Script=Han}]{2,12}?)(?:(?:明明|虽然|尽管|即使|看起来)[^。！？?]{1,60}?[，,](?:为什么|为何|怎么|却|但|还)?)?(?:也|还|却|仍然|仍)?(?:可以|能|会)?(?:属于|算作|算是|被视为|成为(?=.{2,14}的(?:一部分|一种|一员)))([\p{Script=Han}]{2,14}?)(?:的一部分|的一种|的一员)?(?:呢|吗)?[?？]$/u,
    );
  const en = text
    .trim()
    .match(
      /^(?:why|how) (?:is|are) (?:an? |the )?([a-z][\w-]*(?: [\w-]+){0,4}?) (?:considered |classified as )?(?:part of|a member of|a type of) (?:the )?([a-z][\w-]*(?: [\w-]+){0,4})\?$/i,
    );
  const pair = zh ?? en;
  if (
    !pair ||
    /^(?:这些|那些|这个|那个|它们|我们|你们|什么|this|that|these|those|it|they)$/i.test(
      pair[1],
    )
  )
    return;
  const object = evidence(pair[1]);
  const category = evidence(pair[2]);
  if (!object.terms.length || !category.terms.length) return;
  return { object, category };
}

function matches(anchor: Evidence, other: Evidence) {
  const hits = anchor.terms.filter((term) =>
    /^[a-z\d]+$/u.test(term)
      ? other.words.has(term)
      : other.text.includes(term),
  );
  if (other.abbreviations.includes(anchor.initials)) hits.push(...anchor.terms);
  for (const abbreviation of anchor.abbreviations) {
    if (other.initials === abbreviation) hits.push(abbreviation);
  }
  return hits;
}

export function openingMismatch(
  message: string,
  question: string,
  topic: unknown,
  englishQuery?: string,
  onLabelIssue?: (reason: LabelIssue) => void,
): OpeningMismatch | undefined {
  const labelled = topic !== undefined && topic !== null && topic !== '';
  if (labelled && (typeof topic !== 'string' || !/[\p{L}\p{N}]/u.test(topic)))
    return 'invalid_label';

  // An implicit request or an analogy need not name a subject. Once a label
  // is supplied it cannot itself serve as evidence that the reply is on topic.
  const pair = membership(message);
  const explicit =
    !pair && (contextual.test(message) || courseObject.test(message));
  if (!pair && !explicit && !labelled) return;
  const focus = explicit ? subject(message) : message;
  const native = evidence(focus);
  // A translated query may reorder the comparison. Exclude Latin words
  // already present outside the original focus, such as a course title.
  const outside = evidence(message.replace(focus, ' ')).words;
  for (const word of native.words) outside.delete(word);
  const translated = evidence(
    englishQuery ? (explicit ? subject(englishQuery) : englishQuery) : '',
    outside,
  );
  // Mentioning the requested subject only to disclaim coverage is not a
  // grounded opening. Inspect that clause, not a later unrelated example.
  for (const clause of question.split(/[，,。.;；!?！？]/u)) {
    if (
      !/(?:本课|教材|课文|课程|材料|资料|知识库).{0,12}(?:没有|未|并未|不曾|不)(?:直接|明确|具体)?(?:涉及|提到|提及|涵盖|讨论|讲到|讲述|包含)|\b(?:course|lesson|text|materials?|reading|sources?)\b.{0,32}(?:not|n['’]t|never)\s+(?:directly\s+)?(?:mention|cover|discuss|include|address)\b/iu.test(
        clause,
      )
    )
      continue;
    const denied = evidence(clause);
    if (matches(native, denied).length || matches(translated, denied).length)
      return 'unsupported_subject';
  }
  const mismatch = (inRequest: boolean, inQuestion: boolean) => {
    onLabelIssue?.(
      !inRequest
        ? 'not_in_request'
        : !inQuestion
          ? 'not_in_question'
          : 'different_terms',
    );
    return 'label_mismatch' as const;
  };
  const response = evidence(question);
  if (pair) {
    const { object, category } = pair;
    const contains = (item: Evidence, inText: Evidence) =>
      new Set(matches(item, inText)).size === item.terms.length;
    if (!contains(object, response)) return 'missing_object';
    if (!contains(category, response)) return 'missing_category';
    const last = evidence(question.split(/[。！!]|[.]\s+/u).at(-1) ?? '');
    if (!contains(object, last) && !contains(category, last))
      return 'detached_question';
    if (typeof topic !== 'string' || !labelled) return;
    const label = evidence(topic);
    if (contains(object, label) || contains(category, label)) return;
    return mismatch(
      !!matches(native, label).length,
      !!matches(label, response).length,
    );
  }
  if (!native.terms.length && !translated.terms.length) {
    if (typeof topic !== 'string' || !labelled) return;
    const key = normalize(topic).toLowerCase();
    const inRequest = native.text.includes(key);
    const inQuestion = response.text.includes(key);
    return inRequest && inQuestion
      ? undefined
      : mismatch(inRequest, inQuestion);
  }
  const originalHits = matches(native, response);
  const englishHits = matches(translated, response);
  if (!originalHits.length && !englishHits.length) return 'subject_mismatch';
  if (typeof topic !== 'string' || !labelled) return;
  const label = evidence(topic);
  const originalLabel = matches(native, label);
  const englishLabel = matches(translated, label);
  if (
    originalLabel.some((term) => originalHits.includes(term)) ||
    englishLabel.some((term) => englishHits.includes(term))
  )
    return;
  // Bridge different scripts only through a translation of this request.
  const han = /\p{Script=Han}/u;
  if (
    (originalHits.some((term) => han.test(term)) && englishLabel.length) ||
    (originalLabel.some((term) => han.test(term)) && englishHits.length)
  )
    return;
  return mismatch(
    !!(originalLabel.length || englishLabel.length),
    !!matches(label, response).length,
  );
}
