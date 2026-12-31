import type { RetrievedChunk } from '../../ks/contract/knowledge-client';
import { buildTutorContext } from './course-context';
import { focusedLookup, mergeSocraticChunks } from './socratic-retrieval';

it('narrows an empty query without introducing unrelated subject matter', () => {
  expect(focusedLookup('我想了解蒸发的含义。蒸发需要阳光吗？')).toBe('蒸发');
  expect(
    focusedLookup('请解释《光的折射》与温度的关系。', 'previous topic'),
  ).toBe('光的折射');
  expect(focusedLookup('蒸发')).toBeUndefined();
  expect(focusedLookup('???')).toBeUndefined();
  expect(focusedLookup('我不知道', 'What is evaporation?')).toBe('evaporation');
  expect(focusedLookup('我不理解光合作用', 'What is evaporation?')).toContain(
    '光合',
  );
});

const chunk = (content: string, score = 0): RetrievedChunk => ({
  pageTitle: 'Lesson',
  heading: null,
  content,
  score,
  tokenCount: 800,
});

describe('ordinary Socratic bilingual retrieval', () => {
  const shared = Array.from({ length: 5 }, (_, i) =>
    chunk(`European Enlightenment overview ${i}`),
  );

  it('keeps both leading hits in the final prompt context', async () => {
    const event = chunk('The Diamond Necklace Affair led to a public trial.');
    const local = chunk('法国公众对王室的态度');
    const merged = mergeSocraticChunks(
      [event, ...shared],
      [local, ...shared],
      'Necklace Affair and European Enlightenment',
      '项链事件与启蒙运动有什么联系？',
      6,
    );
    expect(merged).toHaveLength(6);
    const context = await buildTutorContext(
      { retrieveChunks: () => Promise.resolve(merged) },
      {
        id: 'release',
        courseId: 'history',
        versionTag: 'v1',
        pages: [
          { id: 'p', title: 'Lesson', contentMd: 'lesson '.repeat(4000) },
        ],
      },
      '项链事件与启蒙运动有什么联系？',
      [],
      'wiki',
    );
    expect(context.passages).toHaveLength(5);
    expect(context.passages).toContain(event.content);
    expect(context.passages).toContain(local.content);
  });

  it.each([
    ['Latent heat during evaporation', 'evaporation', '蒸发'],
    ['液态水蒸发时会吸收热量', 'evaporation', '蒸发'],
  ])('promotes a distinctive non-leading hit: %s', (text, en, zh) => {
    const target = chunk(text);
    const generic = Array.from({ length: 5 }, (_, i) => chunk(`Water ${i}`));
    const merged = mergeSocraticChunks(
      [...generic, target],
      [...generic.slice(1), generic[0]],
      `Water ${en}`,
      zh,
      3,
    );
    expect(merged).toEqual(
      expect.arrayContaining([generic[0], generic[1], target]),
    );
  });

  it('deduplicates without inflating scores or mutating inputs', () => {
    const a = chunk('One', 0.1);
    const b = chunk('Two', 0.2);
    const stronger = { ...a, score: 0.7 };
    const primary = [a, b, b];
    expect(mergeSocraticChunks(primary, [stronger], '', '', 6)).toEqual([
      stronger,
      b,
    ]);
    expect(primary).toEqual([chunk('One', 0.1), b, b]);
    expect(mergeSocraticChunks(primary, [], '', '', 1)).toEqual([a]);
    expect(mergeSocraticChunks([], [b, a], '', '', 6)).toEqual([b, a]);
    expect(mergeSocraticChunks([], [], '', '', 6)).toEqual([]);
    expect(mergeSocraticChunks(primary, [b], '', '', 0)).toEqual([]);
  });
});
