import type { PrismaService } from '../prisma/prisma.service';
import {
  Document,
  HeadingLevel,
  Math as WordMath,
  MathFraction,
  MathRun,
  Packer,
  Paragraph,
} from 'docx';
import { FilesService } from '../files/files.service';
import { referenceWordMath } from './reference-card-content';
import { TeachingCardsService } from './teaching-cards.service';

const draft = {
  type: 'ref_obj',
  bilingual: {
    conceptLabel: { zh: '向量', en: 'Vector' },
    summary: { zh: '向量', en: 'Vector' },
  },
  approvedPayload: {
    code: 'L1-F01',
    refObjects: [{ kind: 'latex', value: 'x+y' }],
  },
};
function setup(files?: FilesService) {
  const tx = {
    $executeRaw: jest.fn(),
    $queryRaw: jest.fn(),
    course: { findUnique: jest.fn().mockResolvedValue({ id: 'c' }) },
    tutorTeachingCard: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn(),
      update: jest.fn(),
      create: jest.fn(),
    },
    knowledgeImageAsset: { findFirst: jest.fn().mockResolvedValue(null) },
  };
  const service = new TeachingCardsService(
    {
      $transaction: (fn: (client: typeof tx) => unknown) => fn(tx),
    } as unknown as PrismaService,
    files,
  );
  return { service, tx };
}

describe('reference document import', () => {
  it('retains the staged Word equation through save and name edits and removes it when the formula changes', async () => {
    let row: {token:string; owner:string; course:string; equation:unknown} | undefined;
    const files = new FilesService(
      {} as never,
      {
        $executeRaw: (_sql: unknown, token:string, course:string, owner:string, _assets:unknown, json:string) => {
          row = {token, course, owner, equation: (JSON.parse(json) as unknown[])[0]};
        },
        $queryRaw: () => { row = undefined; return [{assets:[]}]; },
        course: { findUniqueOrThrow: () => Promise.resolve({ id: 'c' }) },
      } as never,
    );
    const { service, tx } = setup(files);
    tx.$queryRaw.mockImplementation((_sql: unknown, _indices: string, course:string, owner:string) =>
      row && row.owner === owner && row.course === course ? [{...row, idx:0}] : []);
    const buffer = await Packer.toBuffer(
      new Document({
        sections: [
          {
            children: [
              new Paragraph({
                heading: HeadingLevel.HEADING_3,
                text: 'L1-F01',
              }),
              new Paragraph('Name: Fraction'),
              new Paragraph('Explanation: Numerator and denominator.'),
              new Paragraph('Formula:'),
              new Paragraph({
                children: [
                  new WordMath({
                    children: [
                      new MathFraction({
                        numerator: [new MathRun('1')],
                        denominator: [new MathRun('2')],
                      }),
                    ],
                  }),
                ],
              }),
            ],
          },
        ],
      }),
    );
    const preview = await files.previewReferenceDocument(
      { buffer, originalname: 'word.docx' } as Express.Multer.File,
      'c',
      'latex',
      'editor',
    );
    expect(preview.rows?.[0]).toMatchObject({
      value: '\\frac{1}{2}',
      wordMathId: 0,
    });
    const payload = {
      code: 'L1-F01',
      name: 'Fraction',
      explanation: 'Numerator and denominator.',
      kind: 'latex',
      value: '\\frac{1}{2}',
    };
    const item = {
      draft: { type: 'ref_obj', approvedPayload: payload },
      wordMath: { token: preview.token, index: 0 },
    };
    await expect(
      service.importReferences('c', [item], false, 'other-editor'),
    ).rejects.toMatchObject({
      issues: [{ code: 'wordPreviewExpired', reference: 'L1-F01' }],
    });
    await expect(
      service.importReferences(
        'c',
        [
          {
            ...item,
            draft: {
              ...item.draft,
              approvedPayload: { ...payload, value: '1/3' },
            },
          },
        ],
        false,
        'editor',
      ),
    ).rejects.toMatchObject({ issues: [{ code: 'wordPreviewExpired' }] });
    expect(tx.tutorTeachingCard.create).not.toHaveBeenCalled();
    await service.importReferences('c', [item], false, 'editor');
    const [created] = tx.tutorTeachingCard.create.mock.calls[0] as [
      { data: { draft: unknown } },
    ];
    const math = referenceWordMath(created.data.draft);
    expect(math?.xml).toContain('<m:f>');
    tx.tutorTeachingCard.findFirst.mockResolvedValue({
      id: 'existing',
      revision: 1,
      draft: created.data.draft,
    });
    const update = {
      id: 'existing',
      revision: 1,
      draft: {
        ...item.draft,
        approvedPayload: { ...payload, name: 'Updated name' },
      },
    };
    await service.importReferences('c', [update], true, 'editor');
    const [renamed] = tx.tutorTeachingCard.update.mock.calls[0] as [
      { data: { draft: unknown } },
    ];
    expect(referenceWordMath(renamed.data.draft)).toEqual(math);
    await service.importReferences(
      'c',
      [
        {
          ...update,
          draft: {
            ...update.draft,
            approvedPayload: { ...payload, value: '1/3' },
          },
        },
      ],
      true,
      'editor',
    );
    const [edited] = tx.tutorTeachingCard.update.mock.calls[1] as [
      { data: { draft: unknown } },
    ];
    expect(referenceWordMath(edited.data.draft)).toBeUndefined();
    await files.finishReferencePreview('c', preview.token!, 'editor');
    await expect(service.importReferences('c', [item], false, 'editor'))
      .rejects.toThrow('TEACHING_REFERENCE_DOCUMENT_INVALID');
  });

  it('creates up to 500 formulas using one active-reference lookup and rejects oversized batches', async () => {
    const { service, tx } = setup();
    const items = Array.from({ length: 500 }, (_, i) => ({
      draft: {
        ...draft,
        approvedPayload: { ...draft.approvedPayload, code: `L1-F${i}` },
      },
    }));
    await expect(
      service.importReferences('c', items, false, 'editor'),
    ).resolves.toEqual({ saved: 500 });
    expect(tx.tutorTeachingCard.create).toHaveBeenCalledTimes(500);
    expect(tx.tutorTeachingCard.findMany).toHaveBeenCalledTimes(2);
    await expect(
      service.importReferences('c', [...items, items[0]], false, 'editor'),
    ).rejects.toMatchObject({ status: 413 });
    const images = items.slice(0, 301).map(({ draft }) => ({
      draft: {
        ...draft,
        approvedPayload: {
          ...draft.approvedPayload,
          refObjects: [{ kind: 'image', value: 'image.png' }],
        },
      },
    }));
    await expect(
      service.importReferences('c', images, false, 'editor'),
    ).rejects.toMatchObject({ status: 413 });
    expect(tx.knowledgeImageAsset.findFirst).not.toHaveBeenCalled();
  });

  it('checks the expected revision and makes imported updates available for release', async () => {
    const { service, tx } = setup();
    tx.tutorTeachingCard.findFirst.mockResolvedValue({
      id: 'existing',
      revision: 2,
      draft,
    });
    const item = { id: 'existing', revision: 1, draft };
    await expect(
      service.importReferences('c', [item], true, 'editor'),
    ).rejects.toThrow('TEACHING_CARD_REVISION_CHANGED');
    expect(tx.tutorTeachingCard.update).not.toHaveBeenCalled();
    await expect(
      service.importReferences('c', [{ ...item, revision: 2 }], true, 'editor'),
    ).resolves.toEqual({ saved: 1 });
    const [call] = tx.tutorTeachingCard.update.mock.calls[0] as [
      { data: Record<string, unknown> },
    ];
    expect(call.data).toEqual({
      draft: call.data.approved,
      approved: expect.objectContaining({ type: 'ref_obj' }) as unknown,
      approvedRevision: 3,
      reviewerId: 'editor',
      revision: { increment: 1 },
    });
  });
  it('preserves preview order for new references sharing a transaction timestamp', async () => {
    const { service, tx } = setup();
    const second = {
      ...draft,
      approvedPayload: { ...draft.approvedPayload, code: 'L1-F02' },
    };
    await service.importReferences(
      'c',
      [{ draft }, { draft: second }],
      false,
      'editor',
    );
    const calls = tx.tutorTeachingCard.create.mock.calls as [
      { data: { additionPosition: number; createdAt: Date } },
    ][];
    expect(calls.map(([call]) => call.data.additionPosition)).toEqual([0, 1]);
    expect(calls[0][0].data.createdAt).toBeInstanceOf(Date);
    expect(calls[1][0].data.createdAt).toEqual(calls[0][0].data.createdAt);
  });

  it('requires explicit selection to recreate and disallows creating with edit permission', async () => {
    const { service, tx } = setup();
    tx.tutorTeachingCard.findMany.mockResolvedValueOnce([
      { draft, approved: null },
    ]);
    await expect(
      service.importReferences('c', [{ draft }], false, 'editor'),
    ).rejects.toThrow('TEACHING_CARD_REVISION_CHANGED');
    await expect(
      service.importReferences('c', [{ draft }], true, 'editor'),
    ).rejects.toThrow('Forbidden');
    expect(tx.tutorTeachingCard.create).not.toHaveBeenCalled();
  });
  it('rejects unrelated card types and images outside the course', async () => {
    const { service, tx } = setup();
    await expect(
      service.importReferences(
        'c',
        [{ draft: { ...draft, type: 'concept' } }],
        false,
        'editor',
      ),
    ).rejects.toThrow('INVALID_TEACHING_CARD');
    const value = '00000000-0000-0000-0000-000000000001.png';
    await expect(
      service.importReferences(
        'c',
        [
          {
            draft: {
              ...draft,
              approvedPayload: {
                code: 'E1',
                refObjects: [{ kind: 'image', value }],
              },
            },
          },
        ],
        false,
        'editor',
      ),
    ).rejects.toThrow('INVALID_TEACHING_CARD');
    expect(tx.knowledgeImageAsset.findFirst).toHaveBeenCalledWith({
      where: { courseId: 'c', storageKey: 'knowledge-pages/c/' + value },
      select: { id: true },
    });
    expect(tx.tutorTeachingCard.create).not.toHaveBeenCalled();
  });

  it('saves a reference with just the English name and summary', async () => {
    const { service, tx } = setup();
    const englishOnly = {
      ...draft,
      bilingual: {
        conceptLabel: { en: 'Vector' },
        summary: { en: 'Add components.' },
      },
    };
    await service.importReferences(
      'c',
      [{ draft: englishOnly }],
      false,
      'editor',
    );
    const [call] = tx.tutorTeachingCard.create.mock.calls[0] as [
      { data: { approved: unknown } },
    ];
    expect(call.data.approved).toMatchObject({
      bilingual: {
        conceptLabel: { en: 'Vector', zh: '' },
        summary: { en: 'Add components.', zh: '' },
      },
      approvedPayload: { refObjects: [{ label: 'L1-F01 · Vector' }] },
    });
  });

  it.each([
    {
      conceptLabel: { zh: '向量', en: 'Vector' },
      summary: { zh: '逐分量相加。', en: 'Add components.' },
      label: 'Vector',
      point: 'Add components.',
    },
    {
      conceptLabel: { zh: '向量' },
      summary: { zh: '逐分量相加。' },
      label: '向量',
      point: '逐分量相加。',
    },
  ])(
    'uses $label as the default name when saving a reference',
    async ({ conceptLabel, summary, label, point }) => {
      const { service, tx } = setup();
      await service.save(
        'c',
        undefined,
        undefined,
        {
          ...draft,
          bilingual: { conceptLabel, summary },
          approvedPayload: { ...draft.approvedPayload, code: ' Ｌ1-F01 ' },
        },
        'editor',
      );
      const [call] = tx.tutorTeachingCard.create.mock.calls[0] as [
        { data: { id: string; approved: unknown } },
      ];
      expect(call.data.approved).toMatchObject({
        canonicalPoint: point,
        bilingual: {
          conceptLabel: { ...conceptLabel, en: label },
          summary: { ...summary, en: point },
        },
        approvedPayload: {
          refObjects: [{ id: call.data.id, label: 'L1-F01 · ' + label }],
        },
      });
    },
  );

  it('requires a reference summary for individual and imported saves', async () => {
    const { service, tx } = setup();
    const withoutSummary = {
      ...draft,
      bilingual: { ...draft.bilingual, summary: { zh: '', en: ' ' } },
    };
    await expect(
      service.save('c', undefined, undefined, withoutSummary, 'editor'),
    ).rejects.toThrow('REFERENCE_SUMMARY_REQUIRED');
    await expect(
      service.importReferences(
        'c',
        [{ draft: withoutSummary }],
        false,
        'editor',
      ),
    ).rejects.toThrow('REFERENCE_SUMMARY_REQUIRED');
    expect(tx.tutorTeachingCard.create).not.toHaveBeenCalled();
  });
});
