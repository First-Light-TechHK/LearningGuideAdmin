import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { KnowledgeRelease } from '../../ks/contract/knowledge-client';
import type {
  LlmProvider,
  LlmStreamOptions,
} from '../providers/llm-provider.interface';
import {
  approvedBodyLocale,
  approvedGlossary,
  translateApprovedBody,
  type ApprovedLocale,
} from '../../common/approved-translation';
import type { TeachingLanguage } from './teaching-language';
import { mapTeachingReferenceLinks } from '../../ks/contract/teaching-references';
import { lectureReferenceMarkdown } from './lecture-references';
import { riskyTranslation } from './socratic-disclosure';

type Locator = [number, number, number, string];
export interface TeachingView extends TeachingLanguage {
  shown?: Locator[];
}
type Runtime = Pick<LlmStreamOptions, 'model' | 'apiKey' | 'baseUrl'>;
interface Options {
  release?: KnowledgeRelease;
  reference?: string;
  version: string;
  owner: string;
  language: TeachingLanguage;
  previous?: TeachingView;
  externalId?: string;
  signal?: AbortSignal;
  connect: () => Promise<{ provider: LlmProvider; runtime: Runtime }>;
}

const localKey = randomBytes(32);
const cache = new Map<string, { expires: number; text: string }>();
const pending = new Map<string, Promise<string | undefined>>();
const digest = (text: string) =>
  createHash('sha256').update(text).digest('base64url');
const variables = (s: string) =>
  (
    s
      .replace(/\$[^$]+\$/gu, '')
      .match(/(?<![A-Za-z])(?:[xyzXY]|[a-zA-Z]_[A-Za-z]+)(?![A-Za-z])/gu) ?? []
  ).join(',');
const negative = (s: string) =>
  /\b(?:not|never|cannot|unnecessary|isn’t|isn't|don't|doesn't)\b|不(?:是|能|会|可|必|用|需要)|无需|并非|没有/iu.test(
    s,
  );

export function teachingContent(options: Options) {
  const { release, reference, language, previous, signal } = options;
  const prior = Array.isArray(previous?.shown)
    ? previous.shown
        .slice(-4)
        .filter(
          (item) =>
            Array.isArray(item) &&
            item.length === 4 &&
            item.slice(0, 3).every(Number.isSafeInteger) &&
            typeof item[3] === 'string',
        )
    : undefined;
  const view: TeachingView = { ...language, shown: prior };
  const outcomes: string[] = [];
  const glossary = approvedGlossary(release?.teachingPackage);
  const scope = JSON.stringify([
    release?.courseId,
    release?.id,
    options.version,
  ]);
  const rules = digest(JSON.stringify([scope, glossary, 2]));
  const sources: { body: string; question: boolean; target?: string }[] = [];
  function add(body?: string, question = false, target?: string) {
    if (body?.trim()) sources.push({ body, question, target });
  }
  for (const card of release?.socraticPackage?.misunderstandings ?? []) {
    add(card.answerMd);
    for (const item of card.questions) {
      add(item.question, true, item.answerMd);
      add(item.answerMd);
    }
    for (const item of card.definitions) add(item.answerMd);
  }
  add(reference);
  for (const page of release?.pages ?? []) add(page.contentMd);
  // Only a previously delivered range can be read back. Never put the grading key into a trace.
  function sign(index: number, start: number, size: number, body: string) {
    return createHmac(
      'sha256',
      process.env.AUTH_TOKEN?.trim() ||
        process.env.SESSION_SECRET?.trim() ||
        localKey,
    )
      .update(JSON.stringify([scope, options.owner, index, start, size, body]))
      .digest('base64url')
      .slice(0, 24);
  }
  function locate(text: string): Locator | undefined {
    if (!text.trim()) return;
    let index = sources.findIndex((s) => s.body === text);
    if (index < 0 && text.length >= 6)
      index = sources.findIndex((s) => s.body.includes(text));
    if (index < 0) return;
    const body = sources[index].body;
    const start = body.indexOf(text);
    return [index, start, text.length, sign(index, start, text.length, body)];
  }
  async function convert(
    text: string,
    locale: ApprovedLocale,
    locator?: Locator,
    force = false,
    hint = false,
  ) {
    if (
      !text.trim() ||
      !/\p{L}/u.test(text.replace(/\$[^$]+\$/gu, '')) ||
      approvedBodyLocale(text) === locale
    )
      return text;
    if (!locator && !/\p{Script=Han}|[a-z]{2,}\s+[a-z]{2,}/iu.test(text))
      return text;
    const key = digest(
      JSON.stringify([rules, locator?.slice(0, 3), text, locale, hint]),
    );
    const reusable = !!locator && !!release?.id;
    const saved = reusable && cache.get(key);
    if (!force && saved && saved.expires > Date.now()) {
      outcomes.push('cache');
      return saved.text;
    }
    const existing = reusable && pending.get(key);
    if (existing) return existing;
    async function translate() {
      const { provider, runtime } = await options.connect();
      const result = await translateApprovedBody(
        provider,
        runtime,
        text,
        locale,
        glossary,
        { signal },
      );
      if (!('body' in result)) {
        outcomes.push(result.failure);
        return;
      }
      const body = result.body;
      if (
        riskyTranslation(
          text,
          body,
          '',
          locator && sources[locator[0]]?.question
            ? [sources[locator[0]].target, reference].filter(Boolean).join('\n')
            : '',
          hint,
        ) ||
        variables(text) !== variables(body) ||
        negative(text) !== negative(body) ||
        (text.match(/[?？]/gu)?.length ?? 0) !==
          (body.match(/[?？]/gu)?.length ?? 0)
      ) {
        outcomes.push('invalid_translation');
        return;
      }
      if (reusable) {
        if (cache.size >= 256) cache.delete(cache.keys().next().value!);
        cache.set(key, { text: body, expires: Date.now() + 3600000 });
      }
      outcomes.push('translated');
      return body;
    }
    const task = translate().catch((error: unknown) => {
      if (signal?.aborted) throw error;
      outcomes.push('translation_unavailable');
      return undefined;
    });
    if (reusable) pending.set(key, task);
    try {
      return await task;
    } finally {
      if (reusable) pending.delete(key);
    }
  }
  const zh = language.locale === 'zh-CN';
  const notice = zh
    ? '暂时无法核实译文，已保留进度。请重试，或输入“查看原文”。'
    : 'I could not verify the translation. Progress is saved. Retry or ask to see the original.';
  async function recall(message: string, original: boolean) {
    const wantsQuestion = /问题|question/iu.test(message);
    const wantsAnswer = /答案|answer/iu.test(message);
    const available = (prior ?? []).filter(([index]) => sources[index]);
    const answerShown = available.some(([index]) => !sources[index].question);
    const selected = available.filter(([index]) =>
      wantsQuestion
        ? sources[index].question
        : wantsAnswer || answerShown
          ? !sources[index].question
          : true,
    );
    if (!selected.length)
      return zh
        ? '当前没有可查看的对应原文。'
        : 'No matching original has been shown yet.';
    const parts: string[] = [];
    const originals: string[] = [];
    for (const [index, start, size, hash] of selected) {
      const { body } = sources[index];
      if (sign(index, start, size, body) !== hash)
        return zh ? '无法核实这段原文。' : 'I cannot verify that source.';
      const text = body.slice(start, start + size);
      originals.push(text);
      const display = original
        ? text
        : await convert(
            text,
            language.locale,
            [index, start, size, hash],
            true,
          );
      if (!display) return notice;
      parts.push(display);
    }
    const display = parts.join('\n\n');
    if (
      !original &&
      riskyTranslation(originals.join('\n\n'), display, '', reference)
    )
      return notice;
    return display;
  }
  async function present(blocks: string[], hint = false) {
    const translated: string[] = [];
    const shown: Locator[] = [];
    for (const block of blocks) {
      const locator = locate(block);
      if (locator) shown.push(locator);
      const text = await convert(
        block,
        language.locale,
        locator,
        false,
        hint && translated.length === blocks.length - 1,
      );
      if (text === undefined) return;
      translated.push(text);
    }
    // Publish source locators only after the full reply can be delivered.
    // A failed translation must never unlock an unseen teacher explanation.
    if (
      riskyTranslation(
        blocks.join('\n\n'),
        translated.join('\n\n'),
        '',
        reference,
        hint,
      )
    )
      return;
    if (shown.length) view.shown = shown.slice(-4);
    return translated;
  }
  async function message(text: string, hint = false) {
    const blocks: string[] = [];
    let rest = text;
    // Keep a published multi-paragraph answer together. Separate a local introduction from an excerpt.
    while (rest) {
      const introduction =
        /^(?:参考答案中与这一步有关的原文是：|The relevant step in the reference is: )/u.exec(
          rest,
        );
      if (introduction) {
        rest = rest.slice(introduction[0].length);
        continue;
      }
      const whole = sources.find(
        ({ body }) => rest === body || rest.startsWith(body + '\n\n'),
      );
      const end = rest.indexOf('\n\n');
      const block = whole?.body ?? (end < 0 ? rest : rest.slice(0, end));
      blocks.push(block);
      rest = rest.slice(block.length + 2);
    }
    return (await present(blocks, hint))?.join('\n\n');
  }
  // Resolve links only after looking up the exact source, including during original-text queries.
  function render(text: string) {
    if (!release) return text;
    const { externalId } = options;
    const mapped = mapTeachingReferenceLinks(text, (link, id) => {
      const ref = release.socraticPackage?.references.find(
        (item) => item.id === id,
      );
      return ref
        ? lectureReferenceMarkdown(
            ref,
            release.courseId,
            externalId,
            release.id,
          )
        : link;
    });
    return externalId
      ? mapped.replaceAll(
          `/api/files/images/${release.courseId}/`,
          `/api/user/courses/${encodeURIComponent(externalId)}/images/`,
        )
      : mapped;
  }
  return { view, outcomes, notice, present, recall, message, render };
}
