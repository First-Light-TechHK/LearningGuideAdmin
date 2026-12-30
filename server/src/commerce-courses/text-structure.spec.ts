import {
  exhibitCardPositions,
  matchTextPoints,
  parseTextStructure,
  previewCutoffHeading,
  stampLearningPoints,
  stripLearningPointStamps,
  previewTextThroughPoint,
  splitTextPointSegments,
} from './text-structure';
import { writeLessonFields } from './study-write';

describe('parseTextStructure', () => {
  it('preserves text across inline runs and decodes heading entities once', () => {
    const rows = parseTextStructure(
      '<h1 data-lp="T7"><b>Intro</b><i>duc</i>tion<br>研究<span>方法</span> &amp; R&#x26;D &amp;lt;</h1><p><br></p>' +
        '<h1>First <em>part</em>!&nbsp;Next</h1><p>Content.</p>',
    );
    expect(rows).toEqual([
      { code: 'T7', title: 'Introduction 研究方法 & R&D &lt;', legacyTitle: 'Intro duc tion 研究 方法 & R&#x26;D <', hasBody: false, index: 0 },
      { code: null, title: 'First part! Next', legacyTitle: 'First part ! Next', hasBody: true, index: 1 },
    ]);
  });

  it('reads the learning point code the server stamped on a heading', () => {
    const points = parseTextStructure(
      '<h1 data-lp="T3">Why it matters</h1><p>Because.</p>',
    );
    expect(points).toEqual([
      { code: 'T3', title: 'Why it matters', hasBody: true, index: 0 },
    ]);
  });

  it('also reads a stamp written with single quotes and other attributes around it', () => {
    const points = parseTextStructure(
      "<h1 class='x' data-lp='T9' id='a'>Title</h1><p>Body</p>",
    );
    expect(points[0].code).toBe('T9');
    expect(points[0].title).toBe('Title');
  });

  it('gives a heading with no stamp a null code', () => {
    expect(parseTextStructure('<h1>New</h1><p>Body</p>')[0].code).toBeNull();
  });

  it('keeps an empty heading so the caller can flag it, and still counts its position', () => {
    const points = parseTextStructure(
      '<h1>First</h1><p>a</p><h1>  </h1><p>b</p><h1><br></h1><h1>Last</h1><p>c</p>',
    );
    expect(points.map((p) => p.title)).toEqual(['First', '', '', 'Last']);
    expect(points.map((p) => p.index)).toEqual([0, 1, 2, 3]);
  });

  it('says there is no body when the next heading follows at once', () => {
    const points = parseTextStructure('<h1>A</h1><h1>B</h1><p>Text</p>');
    expect(points.map((p) => p.hasBody)).toEqual([false, true]);
  });

  it('does not count an exhibit card as text under the heading', () => {
    const card =
      '<figure data-exhibit-code="E001" class="course-exhibit-card"><div><strong>Map</strong><div>IMAGE · E001</div><div>A long description</div></div></figure><p><br/></p>';
    const onlyCard = parseTextStructure(`<h1>A</h1>${card}<h1>B</h1><p>t</p>`);
    expect(onlyCard.map((p) => p.hasBody)).toEqual([false, true]);

    const oldCard = '<figure data-exhibit-id = "saved-map"><figcaption>Map</figcaption></figure>';
    expect(parseTextStructure('<h1>A</h1>' + oldCard)[0].hasBody).toBe(false);

    const cardAndText = parseTextStructure(`<h1>A</h1>${card}<p>Words</p>`);
    expect(cardAndText[0].hasBody).toBe(true);
  });

  it('treats sub-headings as body text and ignores an h2 as a learning point', () => {
    const points = parseTextStructure('<h1>A</h1><h2>Part one</h2>');
    expect(points).toHaveLength(1);
    expect(points[0].hasBody).toBe(true);
  });

  it('returns nothing for empty or heading-less text', () => {
    expect(parseTextStructure('')).toEqual([]);
    expect(parseTextStructure('<p>Just a paragraph</p>')).toEqual([]);
  });

  it('joins inline H1 runs while keeping real spaces and breaks', () => {
    const headings = parseTextStructure(
      '<h1 data-lp="T7"><b>Intro</b>duction</h1>' +
      '<h1>中<em>文</em>标题</h1>' +
      '<h1>3.14 <span title="A > B">real</span> words<br/>A&amp;B &#x4E00;</h1>' +
      '<h1>One<!-- ignored --><script>hidden</script><style>hidden</style>Two &amp;lt;</h1>',
    );
    expect(headings.map(({ code, title }) => [code, title])).toEqual([
      ['T7', 'Introduction'],
      [null, '中文标题'],
      [null, '3.14 real words A&B 一'],
      [null, 'OneTwo &lt;'],
    ]);
  });

  it('decodes the usual entities in a title', () => {
    expect(
      parseTextStructure('<h1>Tom &amp; Jerry&nbsp;</h1><p>x</p>')[0].title,
    ).toBe('Tom & Jerry');
  });
});

describe('learning point identity in authored HTML', () => {
  const hint = "title=\"Note data-lp='T5'\"";
  const first = '<h1 ' + hint + ' data-lp="T1">Intro</h1><p>Public</p>';
  const last = '<h1 data-lp="T5">Later</h1><p>Private</p>';

  it('does not give a stamp to a hint or to a similarly named attribute', () => {
    const html = '<h1 ' + hint + ' x-data-lp="T3">Intro</h1>';
    expect(parseTextStructure(html)[0].code).toBeNull();
    expect(stampLearningPoints(html, ['T1'])).toBe(
      '<h1 ' + hint + ' x-data-lp="T3" data-lp="T1">Intro</h1>',
    );
  });

  it('keeps both existing identities and the preview boundary on save', () => {
    const html = first + last;
    const points = [
      { id: 'one', code: 'T1', title: 'Original intro' },
      { id: 'five', code: 'T5', title: 'Later' },
    ];
    expect(matchTextPoints(parseTextStructure(html), points)).toEqual(points);
    expect(stampLearningPoints(html, ['T1', 'T5'])).toBe(html);
    expect(previewTextThroughPoint(html, 'T1', points)).toBe(first);
    expect(previewTextThroughPoint(first, 'T5', [])).toBe('');
  });

  it('handles quoted angles, case and character references without changing the title', () => {
    const attrs = "title='A > B data-lp=\"T5\"'";
    const text = 'In<em>tro</em> &amp; 研究';
    const html = '<H1 ' + attrs + " DATA-LP=' T&#49; '>" + text + '</H1>';
    expect(parseTextStructure(html)[0]).toMatchObject({
      title: 'Intro & 研究',
      code: 'T1',
    });
    expect(stampLearningPoints(html, ['T2'])).toBe(
      '<H1 ' + attrs + ' data-lp="T2">' + text + '</H1>',
    );
  });

  it('keeps data-lp text in hints and prose when computing the draft fingerprint', () => {
    const prose = "<p>Example data-lp='T1'</p>";
    const plain = '<h1 ' + hint + '>Intro</h1><p>Public</p>' + prose;
    expect(stripLearningPointStamps(first + prose)).toBe(plain);
    expect(stripLearningPointStamps(plain)).toBe(plain);
  });

  it('reads the first actual attribute and removes duplicates when restamping', () => {
    const html = '<h1 data-lp=T1 DATA-LP="T9">Intro</h1>';
    expect(parseTextStructure(html)[0].code).toBe('T1');
    expect(stampLearningPoints(html, ['T2'])).toBe(
      '<h1 data-lp="T2">Intro</h1>',
    );
  });
});

describe('stampLearningPoints', () => {
  it('writes the code on every heading, in order, and leaves the rest alone', () => {
    const html =
      '<h1>One</h1><p>a</p><h2>Sub</h2><h1 class="k">Two</h1><p>b</p>';
    expect(stampLearningPoints(html, ['T1', 'T2'])).toBe(
      '<h1 data-lp="T1">One</h1><p>a</p><h2>Sub</h2><h1 class="k" data-lp="T2">Two</h1><p>b</p>',
    );
  });

  it('replaces a stamp that is already there instead of doubling it', () => {
    expect(stampLearningPoints('<h1 data-lp="T9">One</h1>', ['T1'])).toBe(
      '<h1 data-lp="T1">One</h1>',
    );
  });

  it('removes the stamp from a heading that has no code to give', () => {
    expect(
      stampLearningPoints('<h1 data-lp="T1">A</h1><h1 data-lp="T2">B</h1>', [
        'T1',
      ]),
    ).toBe('<h1 data-lp="T1">A</h1><h1>B</h1>');
  });

  it('does not write a code that would break the attribute', () => {
    expect(stampLearningPoints('<h1>A</h1>', ['T"1><b>'])).toBe('<h1>A</h1>');
    expect(stampLearningPoints('<h1>A</h1>', ['T-1.2.3'])).toBe(
      '<h1 data-lp="T-1.2.3">A</h1>',
    );
  });

  it('is the identity on text with no heading', () => {
    const html = '<p>No headings</p>';
    expect(stampLearningPoints(html, [])).toBe(html);
  });

  it('is stable: stamping twice with the same codes changes nothing', () => {
    const once = stampLearningPoints('<h1>A</h1><h1>B</h1>', ['T1', 'T2']);
    expect(stampLearningPoints(once, ['T1', 'T2'])).toBe(once);
  });

  it('parses back what it stamped', () => {
    const stamped = stampLearningPoints(
      '<h1>A</h1><p>x</p><h1>B</h1><p>y</p>',
      ['T4', 'T5'],
    );
    expect(parseTextStructure(stamped).map((p) => p.code)).toEqual([
      'T4',
      'T5',
    ]);
  });
});

describe('exhibitCardPositions', () => {
  const card = (code: string, id: string) =>
    `<figure data-exhibit-code="${code}" data-exhibit-id="${id}" class="course-exhibit-card"><div><strong>Map</strong></div></figure><p><br/></p>`;
  const exhibit = { id: 'id-1', code: 'E001' };

  it('says under which Heading 1 the card sits, counting from 1', () => {
    const html = `<h1>A</h1><p>a</p><h1>B</h1><p>b</p><h1 data-lp="T3">C</h1>${card('E001', 'id-1')}<p>c</p>`;
    expect(exhibitCardPositions(html, exhibit)).toEqual([3]);
  });

  it('gives 0 for a card before the first Heading 1', () => {
    expect(
      exhibitCardPositions(
        `${card('E001', 'id-1')}<h1>A</h1><p>a</p>`,
        exhibit,
      ),
    ).toEqual([0]);
  });

  it('lists every card of the exhibit, and none of another exhibit', () => {
    const html = `<h1>A</h1>${card('E001', 'id-1')}<h1>B</h1>${card('E002', 'id-2')}${card('E001', 'id-1')}`;
    expect(exhibitCardPositions(html, exhibit)).toEqual([1, 2]);
    expect(exhibitCardPositions(html, { id: 'id-2', code: 'E002' })).toEqual([
      2,
    ]);
  });

  it('knows a card by its id alone, or by its code alone', () => {
    expect(
      exhibitCardPositions(
        '<h1>A</h1><figure data-exhibit-id="id-1"></figure>',
        exhibit,
      ),
    ).toEqual([1]);
    expect(
      exhibitCardPositions(
        "<h1>A</h1><figure data-exhibit-code='E001'></figure>",
        exhibit,
      ),
    ).toEqual([1]);
  });

  it('reads links after quoted angle brackets and ignores references inside ordinary attributes', () => {
    const html = '<h1>First</h1>' +
      '<img alt="chart > table" data-exhibit-id="id-1">' +
      '<h1>Second</h1><span title="Example data-exhibit-id=\'id-1\'">Example</span>' +
      "<figure title='a > b' data-exhibit-code='E001'><figcaption>Caption</figcaption></figure>";
    expect(exhibitCardPositions(html, exhibit)).toEqual([1, 2]);
    expect(parseTextStructure('<h1>First</h1><figure title="a > b" data-exhibit-id="id-1">Caption</figure>')[0].hasBody).toBe(false);
  });

  it('finds nothing in empty text or text without the exhibit', () => {
    expect(exhibitCardPositions(null, exhibit)).toEqual([]);
    expect(exhibitCardPositions('<h1>A</h1><p>E001</p>', exhibit)).toEqual([]);
  });
});

describe('matchTextPoints', () => {
  const rows = [
    { id: 'r1', code: 'T1', title: 'Alpha' },
    { id: 'r2', code: 'T2', title: 'Beta' },
    { id: 'r3', code: 'T3', title: 'Beta' },
  ];
  const ids = (match: Array<{ id: string } | null>) =>
    match.map((row) => row?.id ?? null);

  it('recognises a heading by its stamp even after the title changed', () => {
    expect(
      ids(matchTextPoints([{ code: 'T2', title: 'Renamed' }], rows)),
    ).toEqual(['r2']);
  });

  it('falls back to the first unused row with the same title, in order', () => {
    expect(
      ids(
        matchTextPoints(
          [
            { code: null, title: 'Beta' },
            { code: null, title: 'Beta' },
            { code: null, title: 'Beta' },
          ],
          rows,
        ),
      ),
    ).toEqual(['r2', 'r3', null]);
  });

  it('lets a stamp win over a title that another heading would also match', () => {
    expect(
      ids(
        matchTextPoints(
          [
            { code: null, title: 'Beta' },
            { code: 'T2', title: 'Beta' },
          ],
          rows,
        ),
      ),
    ).toEqual(['r3', 'r2']);
  });

  it('uses a stamp only once', () => {
    expect(
      ids(
        matchTextPoints(
          [
            { code: 'T1', title: 'Alpha' },
            { code: 'T1', title: 'Alpha' },
          ],
          rows,
        ),
      ),
    ).toEqual(['r1', null]);
  });

  it('does not recognise a stamp that no row carries and gives a new heading nothing', () => {
    expect(
      ids(
        matchTextPoints(
          [
            { code: 'T9', title: 'Unknown' },
            { code: null, title: 'New' },
          ],
          rows,
        ),
      ),
    ).toEqual([null, null]);
  });

  it('matches an empty title to an empty row', () => {
    expect(
      ids(
        matchTextPoints(
          [{ code: null, title: '' }],
          [{ id: 'e', code: 'T5', title: '' }],
        ),
      ),
    ).toEqual(['e']);
  });

  it('keeps the codes of the headings that stayed when a new one is put first', () => {
    expect(
      ids(
        matchTextPoints(
          [
            { code: null, title: 'Brand new' },
            { code: 'T1', title: 'Alpha' },
            { code: 'T2', title: 'Beta' },
          ],
          rows,
        ),
      ),
    ).toEqual([null, 'r1', 'r2']);
  });
});


describe('previewTextThroughPoint', () => {
  const opening = '<h1 data-lp="T1">Opening</h1><p>Public body</p><h2>Nested topic</h2><p>More public text</p>';
  const middle = '<h1 data-lp="T2">Middle</h1><p>Second body</p>';
  const ending = '<h1 data-lp="T3">Ending</h1><p>Private body</p>';

  it('includes the complete cutoff point without the following heading or body', () => {
    expect(previewTextThroughPoint(opening + middle + ending, 'T1', [])).toBe(opening);
    expect(previewTextThroughPoint(opening + middle + ending, 'T2', [])).toBe(opening + middle);
    expect(previewTextThroughPoint(opening + middle + ending, 'T3', [])).toBe(opening + middle + ending);
  });

  it('uses a unique historical heading title when its stored stamp is absent', () => {
    const legacy = '<h1>Opening</h1><p>Old public body</p>';
    expect(previewTextThroughPoint(legacy + ending, 'T1', [{ code: 'T1', title: 'Opening' }])).toBe(legacy);
  });

  it('returns no preview when the configured point cannot be located unambiguously', () => {
    expect(previewTextThroughPoint(opening + ending, 'missing', [])).toBe('');
    expect(previewTextThroughPoint(opening + opening + ending, 'T1', [])).toBe('');
    expect(previewTextThroughPoint(opening + ending, null, [])).toBe('');
  });
});

describe('splitTextPointSegments', () => {
  it('splits at each H1 and merges the prelude into the first segment', () => {
    const html =
      '<p>Prelude</p><h1 data-lp="T1">One</h1><p>a</p><h2>Sub</h2><h1>Two</h1><p>b</p>';
    expect(splitTextPointSegments(html)).toEqual([
      '<p>Prelude</p><h1 data-lp="T1">One</h1><p>a</p><h2>Sub</h2>',
      '<h1>Two</h1><p>b</p>',
    ]);
  });

  it('returns nothing when there is no H1', () => {
    expect(splitTextPointSegments('<p>No headings</p><h2>Sub</h2>')).toEqual(
      [],
    );
    expect(splitTextPointSegments('')).toEqual([]);
  });
});

describe('previewCutoffHeading', () => {
  it('prefers a unique stamp and falls back to a unique unstamped title', () => {
    const headings = parseTextStructure(
      '<h1 data-lp="T1">A</h1><h1>Unique</h1><h1>B</h1>',
    );
    expect(previewCutoffHeading(headings, 'T1', [])).toBe(0);
    expect(
      previewCutoffHeading(headings, 'T2', [
        { code: 'T2', title: 'Unique' },
      ]),
    ).toBe(1);
    expect(previewCutoffHeading(headings, null, [])).toBeNull();
    expect(previewCutoffHeading(headings, 'missing', [])).toBeNull();
  });

  it('refuses duplicate stamps and duplicate title matches', () => {
    expect(
      previewCutoffHeading(
        parseTextStructure('<h1 data-lp="T1">A</h1><h1 data-lp="T1">B</h1>'),
        'T1',
        [],
      ),
    ).toBeNull();
    expect(
      previewCutoffHeading(
        parseTextStructure('<h1>Same</h1><h1>Same</h1>'),
        'T1',
        [{ code: 'T1', title: 'Same' }],
      ),
    ).toBeNull();
  });
});

describe('course fonts in saved text and preview slices', () => {
  it('reads a learning point title from an H1 that contains font spans', () => {
    const points = parseTextStructure(
      '<h1 data-lp="T3"><span data-font="albert-sans">Why it matters</span></h1>' +
        '<p><span data-font="jost">Because.</span></p>',
    );
    expect(points).toEqual([
      { code: 'T3', title: 'Why it matters', hasBody: true, index: 0 },
    ]);
  });

  it('stamps the H1 without disturbing nested font spans', () => {
    const html =
      '<h1><span data-font="jost">Opening</span></h1>' +
      '<p data-font="libre-baskerville">Body <span data-font="default">reset</span></p>';
    expect(stampLearningPoints(html, ['T1'])).toBe(
      '<h1 data-lp="T1"><span data-font="jost">Opening</span></h1>' +
        '<p data-font="libre-baskerville">Body <span data-font="default">reset</span></p>',
    );
  });

  it('keeps font attributes in a trial preview slice whose cutoff heading has inline fonts', () => {
    const opening =
      '<h1 data-lp="T1"><span data-font="albert-sans">Opening</span></h1>' +
      '<p data-font="jost">Public <span data-font="default">body</span></p>';
    const ending = '<h1 data-lp="T2">Ending</h1><p>Private</p>';
    expect(previewTextThroughPoint(opening + ending, 'T1', [])).toBe(opening);
  });

  it('saves font attributes verbatim while stamping the H1 and keeping its title text', async () => {
    const html =
      '<h1><span data-font="albert-sans">Opening</span></h1>' +
      '<p data-font="jost">Body <span data-font="default">reset</span></p>';
    const stamped =
      '<h1 data-lp="T1"><span data-font="albert-sans">Opening</span></h1>' +
      '<p data-font="jost">Body <span data-font="default">reset</span></p>';
    const upsert = jest.fn().mockResolvedValue({});
    const update = jest.fn().mockResolvedValue({});
    const create = jest.fn().mockResolvedValue({});
    const deleteMany = jest.fn().mockResolvedValue({ count: 0 });
    const findMany = jest.fn().mockResolvedValue([
      { id: 'lp-1', code: 'T1', title: 'Opening', source: 'TEXT', anchorHeading: 'Opening', sortOrder: 0 },
    ]);
    const tx = {
      lessonLocalization: { upsert, update },
      learningPoint: { findMany, create, deleteMany },
      $queryRaw: jest.fn().mockResolvedValue([{ n: 1 }]),
    };
    await expect(writeLessonFields(tx as never, 'lesson-1', 'en-GB', { textHtml: html }))
      .resolves.toBe(stamped);
    const text = {
      textHtml: stamped,
      textLearningPoints: [{ code: 'T1', heading: 'Opening', level: 1 }],
    };
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(upsert).toHaveBeenCalledWith({
      where: { lessonId_language: { lessonId: 'lesson-1', language: 'en-GB' } },
      create: { lessonId: 'lesson-1', language: 'en-GB', title: '', description: null, ...text },
      update: text,
    });
    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });
});

describe('boundaries on previously published text', () => {
  const points = [
    { id: 'a', code: 'T7', title: 'Now here' },
    { id: 'b', code: 'T8', title: 'Now h ere' },
  ];
  const one = '<h1>Now<b>here</b></h1><p>Public</p>';
  const two = '<h1>Now h<b>ere</b></h1><p>Private</p>';
  it('keeps unstamped identity for preview, save and future renames', () => {
    const headings = parseTextStructure(one + two);
    expect(headings.map(h => h.title)).toEqual(['Nowhere', 'Now here']);
    expect(matchTextPoints(headings, points)).toEqual(points);
    expect(previewTextThroughPoint(one + two, 'T7', points)).toBe(one);
    expect(previewTextThroughPoint(one + two, 'T8', points)).toBe(one + two);
  });
  it('does not use a newly unique display title to resolve a legacy ambiguity', () => {
    const html = '<h1>&amp;lt;</h1><p>A</p><h1>&lt;</h1><p>B</p>';
    const rows = points.map(row => ({ ...row, title: '<' }));
    expect(previewTextThroughPoint(html, 'T7', rows)).toBe('');
    expect(previewTextThroughPoint(html, 'T8', rows)).toBe('');
  });
  it('decodes each text run without joining entities through an inline boundary', () => {
    const html = '<h1>R&cop<b>y;</b> &amp;lt; &lt; &#x4<i>1;</i></h1>';
    expect(parseTextStructure(html)[0].title).toBe('R&copy; &lt; < ' + String.fromCharCode(4) + '1;');
  });
});
