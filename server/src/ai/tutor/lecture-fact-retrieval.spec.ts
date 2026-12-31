import { buildTutorContext, type passageSource } from './course-context';
import { missingFactAnchor } from './lecture-fact-retrieval';
import type { RetrievedChunk } from '../../ks/contract/knowledge-client';

const question = 'Did the Age of Reason begin with the fall of the Bastille?';
const anchor = 'the fall of the Bastille';
const course = {
  id: 'release',
  courseId: 'course',
  versionTag: 'test',
  pages: [{ id: 'p', title: 'Study', contentMd: 'Background. '.repeat(2500) }],
};

function chunk(
  content: string,
  tokenCount = 100,
  pageTitle = 'Study',
): RetrievedChunk {
  return {
    pageTitle,
    pageId: 'p',
    heading: null,
    content,
    score: 0.5,
    tokenCount,
  };
}

const primary = chunk('A movement beginning in the 1680s.');
const event = chunk('The Bastille fell in 1789.');
const assessment = chunk(
  'The Bastille in 1789, exam answer.',
  100,
  ' Application Assessment\t',
);

function run(
  hits: RetrievedChunk[],
  extra: RetrievedChunk[] = [],
  release = course,
  topics: string[] = [],
) {
  const lookup = jest.fn(() => Promise.resolve(extra));
  const retrieveChunks = jest.fn((_id: string, query: string) =>
    Promise.resolve(
      query === question ? hits : [chunk('First summary.'), event],
    ),
  );
  const sources: ReturnType<typeof passageSource>[] = [];
  const result = buildTutorContext(
    { retrieveChunks },
    release,
    question,
    topics,
    'wiki',
    sources,
    [],
    2,
    { anchor, lookup },
  );
  return { result, lookup, retrieveChunks, sources };
}

it('ignores history, conclusions, non-supporting material and foreign or full-query anchors', () => {
  const fact = { type: 'fact', anchor, context: 'current_question' } as const;
  expect(
    missingFactAnchor(question, [
      { supporting: false, remainingRequirements: [fact] },
      {
        supporting: true,
        remainingRequirements: [
          { ...fact, context: 'previous_question' },
          { ...fact, type: 'conclusion' },
          { ...fact, anchor: 'a different event' },
          { ...fact, anchor: question },
        ],
      },
    ]),
  ).toBeUndefined();
  expect(
    missingFactAnchor(question, [
      { supporting: true, remainingRequirements: [fact] },
    ]),
  ).toBe(anchor);
});

it('checks all summary candidates before making an additional request', async () => {
  const { result, lookup } = run([primary], [], course, ['Timeline']);
  expect((await result).passages).toEqual([
    primary.content,
    event.content,
    'First summary.',
  ]);
  expect(lookup).not.toHaveBeenCalled();
});

it('uses complete local release chunks, excluding assessment pages, preserving IDs and reference offsets', async () => {
  const { result, lookup, sources } = run([assessment, primary], [], {
    ...course,
    pages: [
      ...course.pages,
      { id: 'a', title: assessment.pageTitle, contentMd: assessment.content },
      { id: 'b', title: 'Events', contentMd: '# Timeline\n' + event.content },
    ],
  });
  const context = await result;
  expect(context.passages).toEqual([
    primary.content,
    '# Timeline\n' + event.content,
  ]);
  expect(context.text).toContain('"reference":"S4"');
  expect(sources.map((s) => s.pageId)).toEqual(['p', 'b']);
  expect(lookup).not.toHaveBeenCalled();
});

it('only looks up the missing subject once and excludes title-only, unrelated, oversized and restricted hits', async () => {
  const { result, lookup } = run(
    [primary, chunk('The Bastille is discussed. The year was 1789.')],
    [
      assessment,
      chunk('A different event in 1789.', 100, 'Bastille'),
      chunk('# Bastille in 1789\nOther details.'),
      chunk('Bastille in 1789.', 7901),
      event,
      event,
    ],
  );
  expect((await result).passages).toEqual([
    primary.content,
    event.content,
    'The Bastille is discussed. The year was 1789.',
  ]);
  expect(lookup.mock.calls).toEqual([['Bastille']]);
});

it('does not replace existing passages with unrelated results or infer a match from a year', async () => {
  const hits = [primary, chunk('Revolution in 1789.')];
  const { result, lookup } = run(hits, [
    chunk('Another event in 1789.'),
    assessment,
  ]);
  expect((await result).passages).toEqual(hits.map((h) => h.content));
  expect(lookup).toHaveBeenCalledTimes(1);
});

it('keeps the original order if evidence already fits, and reserves budget when it would be squeezed out', async () => {
  const small = [primary, chunk('Background.'), event];
  const first = run(small);
  expect((await first.result).passages).toEqual(small.map((h) => h.content));
  expect(first.lookup).not.toHaveBeenCalled();
  const second = run([primary, chunk('Large.', 7900), event, event]);
  expect((await second.result).passages).toEqual([
    primary.content,
    event.content,
  ]);
  expect(second.lookup).not.toHaveBeenCalled();
});

it('does not request an extra search for a small snapshot or when the main passage uses all 8000 tokens', async () => {
  const small = run([], [], {
    ...course,
    pages: [{ id: 'p', title: 'Study', contentMd: 'Short.' }],
  });
  expect((await small.result).strategy).toBe('snapshot');
  expect(small.lookup).not.toHaveBeenCalled();
  expect(small.retrieveChunks).not.toHaveBeenCalled();
  const full = run([chunk('Primary.', 8000)]);
  expect((await full.result).passages).toEqual(['Primary.']);
  expect(full.lookup).not.toHaveBeenCalled();
});
