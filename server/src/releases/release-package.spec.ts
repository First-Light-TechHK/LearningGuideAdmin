import JSZip from 'jszip';
import {
  compileTeachingPackage,
  compileTeachingPublication,
} from '../ai/tutor/teaching-package-publication';
import { qaParts } from '../knowledge/professor-qa-parts';
import { KsInternalController } from '../ks/ks-internal.controller';
import type { PrismaKnowledgeClient } from '../ks/prisma-knowledge.client';
import type { Prisma } from '@prisma/client';
import { expandReferenceCard } from './reference-card-content';
import { mergeApprovedCards } from './teaching-card-publication';
import {
  bindPackageContent,
  contentOf,
  restorePackageBindings,
  makeMapping,
  pack,
  rebuild,
  translate,
  unpack,
  type Manifest,
} from './release-package';

const origin = {
  courseId: 'source',
  releaseId: 'r1',
  externalId: null,
  commerceCode: null,
};
function content(markdown: string) {
  return contentOf({
    editor: {
      version: 1,
      cards: [],
      pages: [
        {
          id: 'p1',
          title: 'Lesson',
          sortOrder: 1,
          syncState: 'SYNCED',
          contentMd: markdown,
        },
      ],
    },
  });
}

it('never guesses an ambiguous link or moves an existing link to a different lesson', () => {
  const link = {
    courseId: 'c',
    lessonId: 'l',
    language: 'en-GB',
    questionHash: 'a'.repeat(64),
  };
  const a = { ...link, assessmentId: 'a' };
  const b = { ...link, assessmentId: 'b' };
  for (const [source, targets, sameCourse, matched] of [
    [link, [a, b], true, false],
    [b, [a, b], true, true],
    [b, [a], true, false],
    [link, [{ ...link, lessonId: 'other' }], true, false],
    [b, [a, b], false, false],
  ] as const) {
    const data = contentOf({
      editor: {
        version: 1,
        pages: [],
        cards: [
          {
            id: 'card',
            revision: 1,
            createdAt: null,
            deletedAt: null,
            additionPosition: 0,
            draft: {
              type: 'misunderstanding',
              approvedPayload: { applicationLinks: [source] },
            },
          },
        ],
      },
    });
    const transfer = { origin, mapping: { pages: {}, cards: {}, images: {} } };
    const unlinked = bindPackageContent(
      data,
      transfer,
      [...targets],
      sameCourse,
    );
    expect(unlinked).toEqual(matched ? [] : ['card']);
    const payload = data.editor.cards[0].draft.approvedPayload;
    if (matched) expect(payload).toMatchObject({ applicationLinks: [b] });
    else expect(payload).not.toHaveProperty('applicationLinks');
    restorePackageBindings(data, transfer);
    expect(payload).toMatchObject({ applicationLinks: [source] });
  }
});

it('keeps Word math metadata in the editor only when publishing and rebuilding a release', () => {
  const formula = {
    type: 'ref_obj',
    approvedPayload: {
      kind: 'latex',
      code: 'L1-F01',
      name: 'Square',
      explanation: 'Square of x.',
      value: 'x^2',
    },
    referenceWordMath: { value: 'x^2', xml: '<m:oMath>...</m:oMath>' },
  };
  const row = {
    id: 'formula-1',
    draft: formula,
    approved: formula,
    revision: 1,
    approvedRevision: 1,
    reviewerId: 'editor',
    deletedAt: null,
    createdAt: null,
    additionPosition: 0,
  };
  const authored = mergeApprovedCards(undefined, [row]) as Prisma.JsonObject;
  const base = content('[Square](refobj:formula-1)');
  const input = { ...origin, snapshot: { pages: base.editor.pages }, authored };
  expect(compileTeachingPackage(input).cards[0].approvedPayload).toMatchObject({
    refObjects: [{ kind: 'latex', value: 'x^2' }],
  });
  expect(row.approved.referenceWordMath.xml).toContain('<m:oMath>');

  const expanded = expandReferenceCard(formula, row.id);
  const cards = [{ ...row, draft: expanded, approved: expanded }];
  const restored = rebuild(
    {
      ...base,
      editor: { ...base.editor, cards },
      teachingPackageInput: authored,
    },
    origin.courseId,
    origin.releaseId,
    compileTeachingPublication,
  );
  expect(restored.editor.cards[0].approved).toHaveProperty(
    'wordMathFingerprint',
  );
  expect(restored.teachingPackage).toMatchObject({
    cards: [{ cardId: row.id }],
  });

  const approved = { ...expanded, unexpected: true };
  expect(() =>
    compileTeachingPackage({
      ...input,
      authored: mergeApprovedCards(undefined, [{ ...row, approved }])!,
    }),
  ).toThrow('INVALID_CARD');
});

it('preserves table data, cell order and rebinds wiki links across a release ZIP round trip', async () => {
  const value = JSON.stringify({
    v: 1,
    headers: ['Period', 'Hawks'],
    rows: [
      ['02', 3],
      ['01', null],
      ['[x](refobj:book-1)', 0],
    ],
  });
  const draft = {
    type: 'ref_obj',
    approvedPayload: {
      code: 'T1',
      name: 'Population',
      explanation: 'Birds',
      kind: 'table',
      value,
    },
  };
  const cards = [
    {
      id: 'table-1',
      draft,
      approved: draft,
      revision: 1,
      approvedRevision: 1,
      reviewerId: 'editor',
      deletedAt: null,
      createdAt: null,
      additionPosition: 0,
    },
  ];
  const base = content('[Population](refobj:table-1)');
  const original = {
    ...base,
    editor: { ...base.editor, cards },
    teachingPackageInput: mergeApprovedCards(
      undefined,
      cards,
    ) as Prisma.JsonObject,
  };
  const { manifest } = await unpack(
    await pack(
      {
        format: 'knowledge-release-v1',
        origin,
        versionTag: 'V1',
        revisionNotes: '',
        content: original,
        images: {},
      },
      new Map(),
    ),
  );
  const ids = makeMapping(manifest.content, origin, 'target');
  const restored = rebuild(
    translate(manifest.content, origin.courseId, 'target', ids, new Set()),
    'target',
    'r2',
    compileTeachingPublication,
  );
  expect(restored.pages[0].contentMd).toContain(
    'refobj:' + ids.cards['table-1'],
  );
  expect(restored.teachingPackage).toMatchObject({
    cards: [
      {
        approvedPayload: {
          refObjects: [{ id: ids.cards['table-1'], kind: 'table', value }],
        },
      },
    ],
  });
});

it('remaps linked books on restore while preserving the recommendation and URL', () => {
  const reason =
    'First paragraph.\n\nThe second paragraph includes [a literal marker](refobj:book-1).';
  const draft = {
    type: 'ref_obj',
    approvedPayload: {
      kind: 'book',
      code: 'BK-1',
      name: 'Course Reader',
      author: 'A. Author',
      explanation: reason,
      value: reason,
      sourceUrl: 'https://example.com/reader',
    },
  };
  const cards = [
    {
      id: 'book-1',
      draft,
      approved: draft,
      revision: 1,
      approvedRevision: 1,
      reviewerId: 'editor',
      deletedAt: null,
      createdAt: null,
      additionPosition: 0,
    },
  ];
  const base = content('Read [Course Reader](refobj:book-1) for more.');
  const original = {
    ...base,
    editor: { ...base.editor, cards },
    teachingPackageInput: mergeApprovedCards(
      undefined,
      cards,
    ) as Prisma.JsonObject,
  };
  const ids = makeMapping(original, origin, 'target');
  const restored = rebuild(
    translate(original, origin.courseId, 'target', ids, new Set()),
    'target',
    'r2',
    compileTeachingPublication,
  );
  expect(restored.pages[0].contentMd).toContain(
    '(refobj:' + ids.cards['book-1'] + ')',
  );
  expect(restored.teachingPackage).toMatchObject({
    cards: [
      {
        cardId: ids.cards['book-1'],
        approvedPayload: {
          refObjects: [
            {
              id: ids.cards['book-1'],
              value: reason,
              sourceUrl: 'https://example.com/reader',
            },
          ],
        },
      },
    ],
  });
});

it('rebuilds the approved Socratic package after remapping Release ZIP links', () => {
  const label = { en: 'Trajectory', zh: '' };
  const entry = (
    id: string,
    type: string,
    approvedPayload: Prisma.JsonObject,
  ) => {
    const approved = {
      type,
      approvedPayload,
      conceptId: id,
      topic: '*',
      canonicalPoint: 'A trajectory is a curve.',
      bilingual: {
        conceptLabel: label,
        summary: label,
        triggers: { en: [], zh: [] },
      },
      evidence: [],
      useWhen: ['*'],
      doNotUseWhen: [],
      links: [],
      priority: 10,
    };
    return {
      id,
      draft: approved,
      approved,
      revision: 1,
      approvedRevision: 1,
      reviewerId: 'editor',
      deletedAt: null,
      createdAt: null,
      additionPosition: 0,
    };
  };
  const issue = (id: string, parentId?: string) =>
    entry(id, 'misunderstanding', {
      misunderstandingName: id,
      misunderstandingDescription: 'Shape determines speed.',
      answerMd: '**Shape alone is insufficient.**',
      definitionIds: ['definition'],
      followUps: [{ cardId: 'question', depth: 'low' }],
      ...(parentId ? { parentId } : {}),
    });
  const cards = [
    entry('definition', 'concept', {
      definitionName: 'Trajectory',
      answerMd: 'A trajectory is a curve.',
    }),
    entry('question', 'professor_qa', {
      question: 'What else do we measure?',
      answerMd: 'Record elapsed time.',
      socraticOnly: true,
    }),
    issue('child', 'parent'),
    issue('parent'),
  ];
  const base = content('Course text.');
  const original = {
    ...base,
    editor: { ...base.editor, cards },
    teachingPackageInput: mergeApprovedCards(
      undefined,
      cards,
    ) as Prisma.JsonObject,
  };
  const ids = makeMapping(original, origin, 'target');
  const restored = rebuild(
    translate(original, origin.courseId, 'target', ids, new Set()),
    'target',
    'r2',
    compileTeachingPublication,
  );
  expect(restored.socraticPackage?.misunderstandings[0]).toMatchObject({
    id: ids.cards.child,
    parentId: ids.cards.parent,
    answerMd: '**Shape alone is insufficient.**',
    definitions: [{ id: ids.cards.definition }],
    questions: [
      {
        id: ids.cards.question,
        depth: 'low',
        question: 'What else do we measure?',
        answerMd: 'Record elapsed time.',
      },
    ],
  });
  expect(restored.teachingPackage).toMatchObject({
    cards: [{ cardId: ids.cards.definition }],
  });
});

it('migrates a release with 2,000 entries and sends the entire QA and teaching candidate sets to retrieval', async () => {
  const label = { en: 'State', zh: '' };
  const cards = Array.from({ length: 2000 }, (_, i) => ({
    cardId: `card-${i}`,
    type: i < 500 ? 'concept' : 'professor_qa',
    conceptId: 'state',
    topic: '*',
    canonicalPoint: 'The condition of a system.',
    bilingual: {
      conceptLabel: label,
      summary: label,
      triggers: { en: [], zh: [] },
    },
    approvedPayload:
      i < 500
        ? {
            definitionName: `State ${i}`,
            answerMd: 'The condition of a system.',
          }
        : {
            question: `What is state ${i}?`,
            answerMd: 'The condition of a system.',
          },
    evidence: [],
    useWhen: ['*'],
    doNotUseWhen: [],
    links: [],
    priority: 10,
    reviewerId: 'editor',
  }));
  const authored = {
    cards,
    glossary: [{ conceptId: 'state', label, aliases: { en: [], zh: [] } }],
  };
  const version = {
    ...content('Course text.'),
    teachingPackageBase: authored,
    teachingPackageInput: authored,
  };
  const archive = await pack(
    {
      format: 'knowledge-release-v1',
      origin,
      versionTag: 'Large version',
      revisionNotes: '',
      content: version,
      images: {},
    },
    new Map(),
  );
  const { manifest } = await unpack(archive);
  const target = translate(
    manifest.content,
    origin.courseId,
    'target',
    makeMapping(manifest.content, origin, 'target'),
    new Set(),
  );
  const release = rebuild(
    target,
    'target',
    'restored',
    compileTeachingPublication,
  );
  const publication = compileTeachingPackage({
    courseId: 'target',
    releaseId: 'restored',
    snapshot: { pages: release.pages },
    authored: target.teachingPackageInput!,
  });
  const indexed = qaParts(publication.cards as Parameters<typeof qaParts>[0]);
  const allowed = publication.cards
    .filter((card) => card.type === 'professor_qa')
    .map((card) => card.cardId);
  const teaching = publication.cards
    .filter((card) => card.type === 'concept')
    .map((card) => card.cardId);
  expect(allowed).toHaveLength(1500);
  expect(teaching).toHaveLength(500);
  expect(indexed).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ cardId: allowed.at(-1), part: 0 }),
      expect.objectContaining({ cardId: teaching.at(-1), part: 1 }),
    ]),
  );
  const retrieveProfessorQa = jest
    .fn()
    .mockReturnValue({ status: 'ready', cardIds: [allowed.at(-1)] });
  const ks = new KsInternalController({
    retrieveProfessorQa,
  } as unknown as PrismaKnowledgeClient);
  expect(
    ks.retrieveProfessorQa('restored', {
      courseId: 'target',
      query: 'What is state 1999?',
      allowedIds: allowed,
      teachingIds: teaching,
    }),
  ).toEqual({ status: 'ready', cardIds: [allowed.at(-1)] });
  expect(retrieveProfessorQa).toHaveBeenCalledWith(
    'target',
    'restored',
    'What is state 1999?',
    allowed,
    teaching,
  );
});

it('distinguishes a genuinely empty version from missing editor history', () => {
  expect(() => contentOf({ pages: [] })).toThrow('编辑快照');
  expect(
    contentOf({ editor: { version: 1, cards: [], pages: [] } }).editor.cards,
  ).toEqual([]);
});

it('only rewrites course resources in Markdown prose, preserving code examples and external sources', () => {
  const asset = '11111111-1111-4111-8111-111111111111.png';
  const image = '![figure](/api/files/images/source/' + asset + ')';
  const lines = [
    image,
    '`' + image + '`',
    '    ' + image,
    '~~~~md',
    image,
    '~~~~',
    '[source](https://example.com/lesson)',
  ];
  const version = content(lines.join('\r\n'));
  const map = makeMapping(version, origin, 'target');
  const assets = new Set<string>();
  const result = translate(version, 'source', 'target', map, assets);
  expect(result.editor.pages[0].contentMd.split('\r\n')).toEqual([
    image.replace('/source/', '/target/'),
    ...lines.slice(1),
  ]);
  expect([...assets]).toEqual([asset]);
});

it('identifies the page and object for a broken Wiki reference', () => {
  expect(() =>
    rebuild(
      content('See [Figure](refobj:missing)'),
      'course',
      'r2',
      compileTeachingPublication,
    ),
  ).toThrow(/Lesson.*missing/);
});

it('rejects an altered manifest and a reading export before importing', async () => {
  const manifest: Manifest = {
    format: 'knowledge-release-v1',
    origin,
    versionTag: 'V1',
    revisionNotes: 'Notes',
    content: content('Text'),
    images: {},
  };
  const zip = await JSZip.loadAsync(await pack(manifest, new Map()));
  zip.file(
    'manifest.json',
    JSON.stringify({ ...manifest, versionTag: 'Changed' }),
  );
  await expect(
    unpack(await zip.generateAsync({ type: 'nodebuffer' })),
  ).rejects.toThrow('摘要');
  await expect(
    unpack(
      await new JSZip()
        .file('Lesson.md', 'Text')
        .generateAsync({ type: 'nodebuffer' }),
    ),
  ).rejects.toThrow('可迁移版本');
});
