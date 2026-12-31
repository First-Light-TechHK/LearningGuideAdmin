import { selectWikiExhibitEvidence } from './lecture-exhibit-evidence';
import type { LectureExhibit } from './lecture-exhibits';

function image(id: string, en: string, zh = ''): LectureExhibit {
  return {
    cardId: id,
    names: [id],
    summary: { en, zh },
    ref: { id, label: id, kind: 'image', value: id + '.png', requires: [] },
  };
}

const other = ['a', 'b', 'c', 'd', 'e'].map((id) =>
  image(id, 'A map of Europe.'),
);
const route = image('crossing', 'Map of France from Paris to Varennes');
const linked = [...other, route];
const question = 'Please pull up the route map from Paris to Varennes.';

it('uses an existing translation without changing the linked set or the budget', () => {
  const result = selectWikiExhibitEvidence(linked, [
    '请调出巴黎到瓦雷纳的路线图。',
    question,
  ]);
  expect(result.priority).toBe(route);
  expect(result.summaries).toEqual([...other.slice(0, 3), route]);
  expect(linked).toEqual([...other, route]);
  expect(selectWikiExhibitEvidence(other, [question]).priority).toBeUndefined();
});

it('keeps the original order on weak or ambiguous evidence', () => {
  const tied = [...linked, image('second', route.summary.en)];
  for (const result of [
    selectWikiExhibitEvidence(linked, ['Map of Paris']),
    selectWikiExhibitEvidence(tied, [question]),
    selectWikiExhibitEvidence(linked, []),
  ]) {
    expect(result.priority).toBeUndefined();
    expect(result.summaries).toEqual(other.slice(0, 4));
  }
});

it('does not evict formula or table evidence or repeat an existing summary', () => {
  const formula = image('formula', 'Paris to Varennes');
  formula.ref.kind = 'latex';
  const table = image('table', 'Records');
  table.ref.kind = 'table';
  const keep = [formula, other[0], other[1], table];
  const result = selectWikiExhibitEvidence([...keep, route], [question]);
  expect(result.summaries).toEqual([formula, other[0], route, table]);
  expect(
    selectWikiExhibitEvidence(result.summaries, [question]).summaries,
  ).toEqual(result.summaries);
});

it('does not count the same place twice across a bilingual query', () => {
  const item = image('crossing', 'Paris to Varennes', '巴黎到瓦雷纳');
  expect(
    selectWikiExhibitEvidence([...other, item], ['巴黎地图', 'Map of Paris'])
      .priority,
  ).toBeUndefined();
});

it('uses the approved Chinese description when the English field is empty', () => {
  const target = image('coast', '', '青岛和大连之间的航线');
  expect(
    selectWikiExhibitEvidence([...other, target], ['青岛到大连的航线'])
      .priority,
  ).toBe(target);
});
