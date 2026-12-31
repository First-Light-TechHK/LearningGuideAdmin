import {
  boundedChronology,
  checkChronology,
  chronologyRules,
} from './lecture-chronology';

const event = 'the fall of the Bastille';
const book = 'the Persian Letters were published';
const evidence = [
  {
    supporting: true,
    excerpts: ['The movement lasted from the 1680s to 1815.'],
  },
];

it.each([
  [event, 'The Bastille fell on 14 July 1789.', '1789'],
  ['the Bastille fell', 'The Bastille fell in 1789.', '1789'],
  [
    'the French Revolution broke out',
    'The French Revolution broke out in 1789.',
    '1789',
  ],
  ['攻占巴士底狱', '巴士底狱于1789年7月14日被攻占。', '1789'],
  [event, 'The storming of the Bastille took place in 1789.', '1789'],
  [
    book,
    'The author used _Persian Letters_ (1721) to criticise the king.',
    '1721',
  ],
  [book, 'Persian Letters was first published in 1721.', '1721'],
  ['Did the Enlightenment begin', 'The Enlightenment began in 1685.', '1685'],
  ['《波斯人信札》出版', '《波斯人信札》于1721年出版。', '1721'],
])('binds only the dated passage for %s in %s', (anchor, text, year) => {
  const result = checkChronology(
    anchor,
    ['Other evidence.', text],
    evidence,
    3,
    false,
  );
  expect(result).toMatchObject({
    status: 'supported',
    year,
    wikiReference: 5,
    professor: [{ number: 6 }],
  });
  expect(chronologyRules(result)).toContain('"professorReferences":[6]');
});

it.each([
  [event, 'The Bastille was a prison. The revolution began in 1789.'],
  [event, 'The Bastille had 1789 visitors.'],
  [event, 'The Bastille fell in 1789 or 1790.'],
  [event, 'The Bastille fell in 1789–1790.'],
  [book, 'The Persian Letters were published in 2000 copies.'],
  [book, 'The Persian Letters were published in 1721 or 1722.'],
  [event, '# The Bastille fell in 1789\nThis is only a heading.'],
  [event, 'If the Bastille fell in 1789, what follows?'],
  [event, 'The Bastille fell before 1789.'],
  [event, 'The Bastille did not fall in 1789.'],
  [event, 'The Bastille was built in 1789.'],
  [event, 'The Bastille fell in 1789. The Bastille fell in 1790.'],
  [
    book,
    'The author mentioned Persian Letters and published another book in 1721.',
  ],
  [book, 'The Persian Letters were translated in 1721.'],
  [book, 'Was Persian Letters published in 1721?'],
  ['Did the Enlightenment begin', 'The Enlightenment ended in 1815.'],
])('requires proof beyond proximity for %s in %s', (anchor, text) => {
  const result = checkChronology(anchor, [text], evidence, 0, false);
  expect(result.status).toBe('insufficient');
  expect(result.wikiReference).toBeUndefined();
});

it('distinguishes unsuccessful retrieval from missing text and preserves usable lexical evidence', () => {
  expect(
    checkChronology(
      event,
      ['The Revolution began in 1789.'],
      evidence,
      0,
      false,
    ).status,
  ).toBe('not_found');
  expect(checkChronology(event, [], evidence, 0, true).status).toBe(
    'unavailable',
  );
  expect(
    checkChronology(event, ['The Bastille fell in 1789.'], evidence, 0, true)
      .status,
  ).toBe('supported');
});

async function* chunks(...parts: string[]) {
  for (const part of parts) yield await Promise.resolve(part);
}
const unresolved = checkChronology(
  event,
  ['Other event in 1789.'],
  evidence,
  0,
  false,
);

it('keeps a grounded explanation, with a separate limitation in the learner language', async () => {
  const reply = boundedChronology(
    chunks('The period covers ', 'the 1680s to 1815 [2].'),
    unresolved,
    'en-GB',
  );
  const result = await reply.next();
  expect(result.value).toContain('The period covers the 1680s to 1815 [2].');
  expect(result.value).toContain('Bastille');
  expect(result.value).not.toContain('1789');
});

it.each([
  'No. It started in the 1680s and ended in 1815 [2].',
  'The period spans 1680s to 1815 [1].',
  'The period spans 1680s to 1815 [2]. The Bastille came later.',
  'The period spans 1680s to 1815 [2]. The events happened simultaneously [1, 2].',
  'The period spans 1680s to 1815 [2]. Both happened in the same year.',
  'The period spans 1680s to 1815 [2]. status: insufficient',
])(
  'replaces unsafe output without streaming any part of it: %s',
  async (draft) => {
    const reply = boundedChronology(
      chunks(draft.slice(0, 3), draft.slice(3)),
      unresolved,
      'zh-CN',
    );
    const result = await reply.next();
    expect(result.value).toContain(
      'The movement lasted from the 1680s to 1815. [2]',
    );
    expect(result.value).toContain('现有材料');
    expect(result.value).not.toContain(draft);
    expect((await reply.next()).done).toBe(true);
  },
);

it('propagates cancellation', async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(
    boundedChronology(
      chunks('No.'),
      unresolved,
      'en-GB',
      controller.signal,
    ).next(),
  ).rejects.toMatchObject({ name: 'AbortError' });
});
