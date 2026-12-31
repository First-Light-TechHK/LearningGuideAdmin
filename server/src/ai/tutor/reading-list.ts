import { retrievalTerms } from '../../common/retrieval-terms';
import { teachingReferenceCatalogue } from '../../ks/contract/teaching-references';
import { lectureReferenceMarkdown } from './lecture-references';

const readingRequest =
  /书单|推荐书目|延伸阅读|课外阅读|继续读什么|(?:推荐|什么|哪些|哪几本)[^。！？?!\n]{0,24}(?:书|阅读)|(?:书|阅读)[^。！？?!\n]{0,16}(?:推荐|值得读|可以读)|\b(?:reading list|recommended reading|further reading|book recommendations?)\b|\b(?:recommend|suggest)\b[^.?!\n]{0,60}\b(?:books?|reading)\b|\b(?:what|which|any)\b[^.?!\n]{0,30}\bbooks?\b[^.?!\n]{0,40}\b(?:recommend|suggest|read)\b/i;
const bookDetails =
  /推荐理由|为什么推荐|书的作者|作者是谁|哪里(?:读|买|能看)|\b(?:author|who wrote|why (?:do you )?recommend|where (?:can i )?(?:read|buy))\b/i;

function comparable(text: string) {
  return text.normalize('NFKC').toLowerCase().trim();
}

export function readingListAnswer(
  teachingPackage: unknown,
  question: string,
  locale: string,
  titlesOnly = false,
): string | undefined {
  const recommends = readingRequest.test(question);
  if (!recommends && !bookDetails.test(question)) return;
  const books = [
    ...teachingReferenceCatalogue(
      teachingPackage && typeof teachingPackage === 'object'
        ? (teachingPackage as Record<string, unknown>)
        : undefined,
    ).values(),
  ].filter((ref) => ref.kind === 'book');
  const query = comparable(question);
  const named = books.filter((ref) =>
    [ref.title, ref.author, ref.code].some((name) => {
      const value = comparable(name ?? '');
      return value.length > 1 && query.includes(value);
    }),
  );
  if (!recommends && !named.length) return;
  const topic =
    /(?:关于|有关)\s*([^，。！？?!\n]+?)(?=方面|相关|的(?:课外)?(?:书|阅读)|[，。！？?!]|$)/u.exec(
      question,
    )?.[1] ??
    /\b(?:about|on|for learning|for studying)\s+([^?.!\n]+)/i.exec(
      question,
    )?.[1];
  const terms = retrievalTerms(topic ?? '');
  const selected = named.length
    ? named
    : terms.length
      ? books.filter((ref) => {
          const words = comparable(
            [ref.title, ref.author, ref.value].join(' '),
          );
          return terms.some((term) => words.includes(term));
        })
      : books;
  const chinese = locale === 'zh-CN';
  if (!titlesOnly && recommends && teachingPackage && !books.length)
    return chinese
      ? '当前发布版本没有可核实的课程书单，暂时无法据此推荐读物。'
      : 'The current published version has no course reading list I can verify, so I cannot recommend an item from it.';
  if (!selected.length)
    return chinese
      ? '当前课程书单暂无相关推荐。'
      : 'The course reading list has no matching recommendations.';
  return [
    chinese ? '这门课的推荐书目' : 'Recommended reading for this course',
    ...selected
      .slice(0, 3)
      .map((ref) =>
        titlesOnly
          ? lectureReferenceMarkdown(ref, '').split('\n')[0]
          : lectureReferenceMarkdown(ref, ''),
      ),
  ].join('\n\n');
}
