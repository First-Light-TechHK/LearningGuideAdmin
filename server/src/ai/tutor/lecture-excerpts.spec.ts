import {
  needsExampleSelection,
  prepareLectureExcerpts,
} from './lecture-excerpts';
import type { resolveOrderedLecture } from './ordered-lecture';

type Ordered = Awaited<ReturnType<typeof resolveOrderedLecture>>;
type Part = Ordered['approved'][number];

function selection(approved: Part[]): Ordered {
  return { approved, gaps: [], clarifications: [], continuation: undefined };
}

function part(original: string, ...excerpts: string[]): Part {
  return {
    cardId: 'qa',
    title: 'What limits applied to the ruler?',
    question: 'What are the limits?',
    text: excerpts.length ? excerpts.join('\n\n') : original,
    original,
    excerpts: excerpts.length ? excerpts : undefined,
    source: 'qa_retrieval',
    references: [],
    coverage: 'full',
  };
}

function prepare(...approved: Part[]) {
  return prepareLectureExcerpts(selection(approved), () => []);
}

describe('Lecture source excerpts', () => {
  it('treats a list inside one sentence as evidence rather than the requested single example', () => {
    const item = part(
      'The council revised taxes, amended the laws and hired officials.',
    );
    item.question = '请用一项具体改革来解释。';
    expect(needsExampleSelection(item)).toBe(true);
    expect(
      needsExampleSelection({ ...item, text: 'The council revised taxes.' }),
    ).toBe(false);
    expect(needsExampleSelection({ ...item, source: 'qa_question' })).toBe(
      false,
    );
    expect(
      needsExampleSelection({
        ...item,
        question: 'Quote one example verbatim.',
      }),
    ).toBe(false);
  });
  it('keeps the adjacent subject of a supporting excerpt within its paragraph', () => {
    const sentence = 'She published the data.';
    const item = {
      ...part(
        'Earlier work. Dr Rivera conducted the study. ' +
          sentence +
          ' Further work.',
        sentence,
      ),
      coverage: 'partial' as const,
      supporting: true,
    };
    expect(prepare(item).approved[0].excerpts).toEqual([
      'Dr Rivera conducted the study. ' + sentence,
    ]);
    expect(
      prepare({ ...item, original: 'Other people.\n\n' + sentence }).approved[0]
        .excerpts,
    ).toEqual([sentence]);
  });

  it('restores the subject of a numbered explanation beginning with a short answer', () => {
    const item = part(
      'In two ways. First, the loss was immediate. Secondly, the reports spread.',
      'Secondly, the reports spread.',
    );
    expect(prepare(item).approved[0].text).toBe(
      item.title + '\n\n' + item.original,
    );
  });
  const short = 'A ruler respected the law. A despot crossed that boundary.';
  const original = 'The two cases differ. ' + short;

  it('collapses nested, overlapping and repeated excerpts', () => {
    const result = prepare(
      part(original, short, 'A despot crossed that boundary.', short),
      part(original, 'The two cases differ. A ruler respected the law.'),
    );
    expect(result.approved.map((item) => item.text)).toEqual([original]);
    expect(result.gaps).toEqual([]);
  });

  it('keeps a full answer even if a shorter match came first', () => {
    const full = { ...part(original), source: 'qa_question' as const };
    const result = prepare(part(original, short), full);
    expect(result.approved.map((item) => item.text)).toEqual([original]);
  });

  it('preserves task order and sources for identical words', () => {
    const source = 'Alpha. An unrelated example. Beta.';
    const result = prepare(
      part(source, 'Beta.'),
      { ...part('Beta.'), cardId: 'other' },
      part(source, 'Alpha.'),
    );
    expect(result.approved.map((entry) => [entry.cardId, entry.text])).toEqual([
      ['qa', 'Beta.'],
      ['other', 'Beta.'],
      ['qa', 'Alpha.'],
    ]);
  });

  it('does not assign a repeated phrase to an arbitrary position', () => {
    const source =
      'At home he could speak. On duty he could speak only if authorised.';
    const item = part(source, 'he could speak');
    const result = prepare(item);
    expect(result.approved).toHaveLength(0);
    expect(result.gaps).toEqual([item.question]);
    expect(prepare(item, part(source)).gaps).toEqual([]);
  });

  it('retains valid evidence when a second quote is absent', () => {
    const item = part(original, short, 'This has no published source.');
    const result = prepare(item);
    expect(result.approved[0]).toMatchObject({
      text: short,
      coverage: 'partial',
    });
    expect(result.gaps).toEqual([item.question]);
  });

  it('restores negation and only the chosen example', () => {
    const text =
      'First case. A student must not leave unless permitted. Last case.';
    expect(prepare(part(text, 'leave')).approved[0].text).toBe(
      'A student must not leave unless permitted.',
    );
    const zh = part('条件甲。不能据此推断平等。条件乙。', '推断');
    expect(prepare(zh).approved[0].text).toBe('不能据此推断平等。');
  });

  it('keeps a trailing condition without the unrelated next example', () => {
    const rule = 'A line is sufficient. This assumes constant speed.';
    const source = rule + ' Another example uses **acceleration**.';
    const result = prepare(part(source, 'A line is sufficient.'));
    expect(result.approved[0].text).toBe(rule);
  });

  it('rejects conflicting originals under the same card identifier', () => {
    const result = prepare(part('First version.'), part('Second version.'));
    expect(result.approved).toHaveLength(0);
    expect(result.gaps).toEqual(['What are the limits?']);
  });

  it('restores the published question on a dependent answer', () => {
    const item = part(
      'As the courage to think for oneself.\n\nHe distinguished two roles.',
    );
    item.title = 'How did the author define enlightenment?';
    expect(prepare(item).approved[0].text).toBe(
      item.title + '\n\n' + item.original,
    );
    expect(prepare(part(original)).approved[0].text).toBe(original);
  });

  it('restores the enumerated argument and the published subject', () => {
    const item = part(
      'Firstly, there was a financial loss.\n\nSecondly, the court records circulated.',
      'Secondly, the court records circulated.',
    );
    expect(prepare(item).approved[0].text).toBe(
      item.title + '\n\n' + item.original,
    );
  });

  it.each([
    ['1. First item.\n2. Second item.', 'Second'],
    ['| A | B |\n|---|---|\n| Left | Right |', 'Left'],
    ['$$\nx + y\n\n= z\n$$', 'x + y'],
    ['![Diagram](refobj:fig-1)\nFigure 1. Actual caption.', 'caption'],
  ])('does not cut a structured block: %s', (block, excerpt) => {
    const source = 'Before.\n\n' + block + '\n\nAfter.';
    const references = jest.fn(() => []);
    const result = prepareLectureExcerpts(
      selection([part(source, excerpt)]),
      references,
    );
    expect(result.approved[0].text).toBe(block);
    expect(references).toHaveBeenCalledWith(block);
  });
});
