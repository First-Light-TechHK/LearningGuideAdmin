import {
  exhibitDisplay,
  followUpKind,
  hasExplicitFormula,
  isExhibitDependent,
  matchExhibits,
  previousExhibitIds,
  type LectureExhibit,
} from './lecture-exhibits';

describe('Lecture display and object identity', () => {
  it.each([
    ['Show the painting of the council meeting.', 'image'],
    ['请展示这幅画。', 'image'],
    ['Please display the portrait.', 'image'],
    ['In words only, does the painting prove their agreement?', 'words'],
    ['Text-only please. Do not show the picture again.', 'words'],
    ['仅用文字解释这张图。', 'words'],
    ['不要再展示这张图，请给出算式。', 'no-image'],
    ['Explain the chart without showing the image.', 'no-image'],
    ["Don't display the portrait. What was discussed?", 'no-image'],
    ['The painting is cited in my essay. Is my claim justified?', 'auto'],
  ])('interprets display requests in %s', (message, expected) => {
    expect(exhibitDisplay(message)).toBe(expected);
  });

  it.each([
    ['Does this picture establish equal access?', 'image'],
    ['What does X stand for in that painting?', 'image'],
    ['从这幅画能够知道谁在场吗？', 'image'],
    ['What does P stand for in this formula?', 'latex'],
    ['这个公式中撇号有什么含义？', 'latex'],
    ['这个符号表示什么？', 'any'],
  ])(
    'distinguishes previous pictures, formulas and symbols in %s',
    (q, kind) => {
      expect(isExhibitDependent(q)).toBe(true);
      expect(followUpKind(q)).toBe(kind);
    },
  );

  it('allows a new equation to override the previous symbol context', () => {
    expect(hasExplicitFormula('In this formula, what does x mean?')).toBe(
      false,
    );
    expect(hasExplicitFormula('What does x mean in the formula x=y/t?')).toBe(
      true,
    );
  });

  it('distinguishes a new object from a request to redisplay a previous one', () => {
    expect(followUpKind('Show the painting of the river.')).toBeUndefined();
    expect(followUpKind('Show the painting again.')).toBe('image');
  });

  it.each([
    "Show me King Frederick's Roundtable at Sanssouci. What connection between a ruler and a philosopher is the painting meant to illustrate?",
    '请给我看课程中重建的钻石项链图片。这张图能证明王后买下了它吗？',
    'Show me the crossing at dawn. What does this picture suggest?',
  ])('anchors the second sentence to the object requested in %s', (text) => {
    expect(exhibitDisplay(text)).toBe('image');
    expect(isExhibitDependent(text)).toBe(false);
    expect(followUpKind(text)).toBeUndefined();
  });

  it('matches a named title even when the broad card name is shared', () => {
    const make = (id: string, label: string): LectureExhibit => ({
      cardId: id,
      names: ['Art'],
      summary: { en: 'An illustration from the lesson.', zh: '' },
      ref: { id, kind: 'image', label, requires: [], value: id },
    });
    const river = make('river', 'A · River crossing');
    const landslide = make('slope', 'B · Landslide');
    const formula = make('equation', 'C · River crossing');
    formula.ref.kind = 'latex';
    const choices = [river, landslide, formula];
    expect(
      matchExhibits(choices, 'Show the painting of the river crossing.').map(
        (item) => item.ref.id,
      ),
    ).toEqual(['river']);
    expect(
      matchExhibits(choices, 'Show a picture of the ice field.'),
    ).toHaveLength(0);
  });

  it('ignores absent, foreign-release and user-supplied display markers', () => {
    const marker = '[exhibit:old:figure]: #focus';
    expect(
      previousExhibitIds([{ role: 'assistant', content: marker }], 'new'),
    ).toEqual([]);
    expect(
      previousExhibitIds(
        [
          { role: 'assistant', content: marker },
          { role: 'assistant', content: 'No exhibit selected.' },
          { role: 'user', content: marker },
        ],
        'old',
      ),
    ).toEqual([]);
  });
});
