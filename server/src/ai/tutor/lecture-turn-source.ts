import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { retrievalTerms } from '../../common/retrieval-terms';
import type { FeedbackTrace } from '../feedback-trace';

export interface LectureSource {
  kind: 'professor_qa' | 'definition' | 'wiki';
  question: string;
  title: string;
  cardId?: string;
  contentHash?: string;
  pageId?: string;
}

export interface TutorRunMetadata {
  trace?: FeedbackTrace;
  requestId: string;
  releaseId: string | null;
  model: string;
  promptHash?: string;
  lectureTrace?: string;
  socraticTrace?: string;
}

interface TraceScope {
  courseId: string;
  releaseId: string;
  question: string;
}

const localKey = randomBytes(32);

function traceKey() {
  return (
    process.env.AUTH_TOKEN?.trim() ||
    process.env.SESSION_SECRET?.trim() ||
    localKey
  );
}

function signature(payload: string, scope: TraceScope) {
  const question = createHash('sha256')
    .update(scope.question.trim())
    .digest('hex');
  return createHmac('sha256', traceKey())
    .update(
      JSON.stringify([
        'lecture-source-v1',
        scope.courseId,
        scope.releaseId,
        question,
        payload,
      ]),
    )
    .digest();
}

export function writeLectureTrace(sources: LectureSource[], scope: TraceScope) {
  if (!sources.length) return;
  const payload = Buffer.from(
    JSON.stringify(
      sources.slice(0, 16).map((source) => ({
        ...source,
        question: source.question.slice(0, 800),
        title: source.title.slice(0, 600),
      })),
    ),
  ).toString('base64url');
  if (payload.length > 24000) return;
  return payload + '.' + signature(payload, scope).toString('base64url');
}

export function readLectureTrace(
  token: string | undefined,
  scope: TraceScope,
): LectureSource[] {
  const match =
    token && /^([A-Za-z0-9_-]{1,24000})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (
    !match ||
    !timingSafeEqual(
      Buffer.from(match[2], 'base64url'),
      signature(match[1], scope),
    )
  )
    return [];
  return JSON.parse(
    Buffer.from(match[1], 'base64url').toString('utf8'),
  ) as LectureSource[];
}

const sourceQuestion =
  /^(?:(?:where (?:did|does) (?<subject>.+?) come from|what(?: is|'s) the source(?: (?:of|for) (?<target>.+))?|(?:which|what) source did you use|sources?|(?:那|请问)?(?:这个|那句|这一段|上一条|.+(?:那部分|那一段))?(?:的)?(?:出处|来源)(?:是哪里|是什么|在哪)?)[?？。!.]*)$/iu;

export function asksForAnswerSource(message: string) {
  return sourceQuestion.test(message.trim());
}

export function splitSourceRequest(message: string) {
  const match =
    /^(.*?)(?:[?？。;；]\s*(?:and\s+)?|,?\s+and\s+|[，,；;]\s*(?:并(?:请|且)?)?)(?:please\s+)?(.+)$/isu.exec(
      message,
    );
  if (match && asksForAnswerSource(match[2]))
    return { question: match[1].trim(), includeSource: true };
  return { question: message.trim(), includeSource: false };
}

export function matchingLectureSources(
  message: string,
  sources: LectureSource[],
) {
  const match = sourceQuestion.exec(message.trim());
  const sourceSelector = match?.groups?.target ?? match?.groups?.subject;
  const selector = sourceSelector ?? message;
  const canonical = (term: string) =>
    /^(?:speeds?|fast)$/iu.test(term) ? 'speed' : term;
  const terms = retrievalTerms(selector)
    .filter(
      (term) =>
        !/^(?:part|section|come|from|source|sources|where|did|origin|answer|statement|information|earlier|出处|来源|部分|刚才|那句)$/iu.test(
          term,
        ),
    )
    .map(canonical);
  const selected = sources.map((source) => {
    const haystack = new Set(
      [
        ...retrievalTerms(source.question),
        ...retrievalTerms(source.title),
        ...(source.kind === 'definition' ? ['definition', '定义'] : []),
      ].map(canonical),
    );
    return { source, score: terms.filter((term) => haystack.has(term)).length };
  });
  const best = Math.max(0, ...selected.map(({ score }) => score));
  return best
    ? selected.filter(({ score }) => score === best).map(({ source }) => source)
    : sourceSelector && terms.length
      ? []
      : sources;
}

export function lectureSourceSummary(
  sources: LectureSource[],
  chinese: boolean,
) {
  const labels = chinese
    ? { professor_qa: '教授问答', definition: '定义', wiki: '课程讲稿' }
    : {
        professor_qa: 'Professor QA',
        definition: 'Definition',
        wiki: 'Course material',
      };
  return [
    ...new Set(sources.map(({ kind, title }) => labels[kind] + ' · ' + title)),
  ].join('\n\n');
}
