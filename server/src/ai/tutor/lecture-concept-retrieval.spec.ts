import { buildTutorContext, passageSource } from './course-context';
import { hasConceptGap } from './lecture-concept-retrieval';
import type { RetrievedChunk } from '../../ks/contract/knowledge-client';

it('allows a current mechanism or conclusion without changing fact or follow-up routing', () => {
  const gap = {
    type: 'mechanism',
    anchor: 'hereditary rule',
    context: 'current_question',
  } as const;
  const part = { supporting: true, remainingRequirements: [gap] };
  expect(hasConceptGap([part])).toBe(true);
  expect(
    hasConceptGap([
      { ...part, remainingRequirements: [{ ...gap, type: 'conclusion' }] },
    ]),
  ).toBe(true);
  expect(hasConceptGap([])).toBe(false);
  expect(hasConceptGap([{ ...part, supporting: false }])).toBe(false);
  expect(
    hasConceptGap([
      { ...part, remainingRequirements: [{ ...gap, type: 'fact' }] },
    ]),
  ).toBe(false);
  expect(
    hasConceptGap([
      {
        ...part,
        remainingRequirements: [{ ...gap, context: 'previous_question' }],
      },
    ]),
  ).toBe(false);
  expect(hasConceptGap([{ ...part, remainingRequirements: [gap, gap] }])).toBe(
    false,
  );
});

const question =
  'What is being surrendered to the general will in Rousseau’s argument, and what does that do to the dynasty’s claim?';
const evidence =
  '**Jean-Jacques Rousseau (1712–1778):** Individuals surrender natural rights to the "general will" of a community. This separates the state from the dynastic ruler.';
const course = {
  id: 'release',
  courseId: 'course',
  versionTag: 'test',
  pages: [{ id: 'p', title: 'Study', contentMd: 'Background. '.repeat(2500) }],
};

function chunk(content: string, tokenCount = 800): RetrievedChunk {
  return {
    pageId: 'p',
    pageTitle: 'Study',
    heading: null,
    content,
    tokenCount,
    score: 0.5,
  };
}
const base = [
  'The writers included Diderot and Rousseau.',
  'There was a general reaction.',
  'A rival dynasty.',
  'His will was disputed.',
  'An unrelated example.',
].map((s) => chunk(s));

async function run(
  hits: RetrievedChunk[],
  query = question,
  release = course,
  english: string | null = query,
  topics: string[] = [],
) {
  const retrieveChunks = jest.fn(() => Promise.resolve(hits));
  const sources: ReturnType<typeof passageSource>[] = [];
  const result = await buildTutorContext(
    {
      retrieveChunks,
      lectureSearches: english ? new Map([[query, english]]) : undefined,
    },
    release === course
      ? {
          ...course,
          pages: [
            {
              ...course.pages[0],
              contentMd:
                hits.map((hit) => hit.content).join('\n') +
                '\n' +
                course.pages[0].contentMd,
            },
          ],
        }
      : release,
    query,
    topics,
    'wiki',
    sources,
    [],
    2,
  );
  return { ...result, sources, retrieveChunks };
}

it('keeps a full rank-six relation and aligns the source and reference after a prefix', async () => {
  const out = await run([...base, chunk(evidence)]);
  expect(out.passages).toEqual([
    ...base.slice(0, 4).map((c) => c.content),
    evidence,
  ]);
  expect(out.sources[4]).toEqual(passageSource('Study', null, evidence, 'p'));
  expect(out.text).toContain('"reference":"S7"');
  expect(out.text).not.toContain('"reference":"S8"');
  expect(out.retrieveChunks).toHaveBeenCalledTimes(1);
});

it('matches adjacent terms, possessives and simple inflections without dropping negation', async () => {
  const text = 'The coastal writer did not publish the pamphlet.';
  const out = await run(
    [...base, chunk(text)],
    'Which coastal writers published pamphlets?',
  );
  expect(out.passages?.at(-1)).toBe(text);
  const unrelated = await run(
    [...base, chunk('The coastal road.\nThe writers met.')],
    'Who were the coastal writers?',
  );
  expect(unrelated.passages).toEqual(base.map((c) => c.content));
});

it('uses the existing translation and an explicit entry on an already retrieved page', async () => {
  const page = {
    ...course.pages[0],
    contentMd: evidence + '\n\n' + course.pages[0].contentMd,
  };
  const out = await run(
    base,
    '为什么这个理论削弱世袭王权？',
    { ...course, pages: [page] },
    "Why would Rousseau's theory weaken the legitimacy of hereditary monarchy?",
  );
  expect(out.passages?.at(-1)).toContain(evidence);
  expect(out.sources[4].pageId).toBe('p');
  expect(out.retrieveChunks).toHaveBeenCalledTimes(1);
});

it('prefers a named entry over an unrelated phrase and excludes numbered exercises', async () => {
  const entry = '**Immanuel Kant:** He argued for independent thought.';
  const mixed = entry + '\nQ1: Hidden question\n**Kant:** Hidden solution.';
  const hits = [...base, chunk(mixed)];
  const out = await run(hits, 'Who was Kant?');
  expect(out.passages?.at(-1)).toBe(
    [...base.map((hit) => hit.content), entry].join('\n'),
  );
  expect(out.text).not.toContain('Hidden');
  const questionPage = {
    ...course.pages[0],
    contentMd: course.pages[0].contentMd + '\nQ1: Hidden question\n' + entry,
  };
  const result = await run([...base, chunk(entry)], 'Who was Kant?', {
    ...course,
    pages: [questionPage],
  });
  expect(result.text).not.toContain(entry);
  const other = [chunk('A school of independent thought.'), ...base.slice(1)];
  const relevant = await run(
    other,
    'What did Kant say about independent thought?',
    {
      ...course,
      pages: [
        {
          ...course.pages[0],
          contentMd: entry + '\n' + course.pages[0].contentMd,
        },
      ],
    },
  );
  expect(relevant.passages?.at(-1)).toContain(entry);
});

it.each([
  { id: 'other' },
  { title: 'Application Assessment' },
  { contentMd: 'Q1: Hidden question\n' + evidence },
  { contentMd: evidence + 'x'.repeat(128001) },
])('does not expand to excluded material %#', async (override) => {
  const page = { ...course.pages[0], contentMd: evidence, ...override };
  const out = await run(base, question, {
    ...course,
    pages: [page, { ...course.pages[0], id: 'filler' }],
  });
  expect(out.passages).toEqual(base.map((c) => c.content));
});

it('respects stable ties, duplicates, the token budget and the primary hit', async () => {
  const hits = [
    base[0],
    chunk(evidence),
    ...base.slice(1),
    chunk(evidence + ' Another example.'),
  ];
  expect((await run(hits)).passages).toEqual(
    hits.slice(0, 5).map((c) => c.content),
  );
  const limited = [chunk('Primary', 7000), chunk('Secondary'), chunk(evidence)];
  expect((await run(limited)).passages).toEqual(['Primary', evidence]);
  expect(
    (await run([chunk('Primary', 7500), chunk(evidence)])).passages,
  ).toEqual(['Primary']);
  expect((await run([...base, base[0]])).passages).toEqual(
    base.map((c) => c.content),
  );
});

it('leaves opt-out, summary, empty results and small snapshots alone', async () => {
  const hits = [...base, chunk(evidence)];
  expect((await run(hits, question, course, null)).passages).toEqual(
    base.map((c) => c.content),
  );
  expect(
    (await run(hits, question, course, question, ['topic'])).passages,
  ).not.toContain(evidence);
  expect((await run([])).text).toBeNull();
  const small = await run(hits, question, {
    ...course,
    pages: [{ ...course.pages[0], contentMd: evidence }],
  });
  expect(small.strategy).toBe('snapshot');
  expect(small.retrieveChunks).not.toHaveBeenCalled();
});
