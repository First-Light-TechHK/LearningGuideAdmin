import sharp from 'sharp';
import { prepareKnowledgeImage } from '../files/knowledge-image';
import type { FilesService } from '../files/files.service';
import type { IndexingService } from '../knowledge/indexing.service';
import type { TeachingPackageCompiler } from '../ks/contract/teaching-package-compiler';
import type { PrismaService } from '../prisma/prisma.service';
import { contentOf, fileSummary, pack } from './release-package';
import { ReleasePackagesService } from './release-packages.service';

describe('cross-course knowledge migration', () => {
  it('previews, remaps references, appends a draft and deduplicates the same package', async () => {
    const png = await sharp({
      create: { width: 2, height: 2, channels: 3, background: 'green' },
    })
      .png()
      .toBuffer();
    const image = await prepareKnowledgeImage(png);
    const imageName = '27d38560-e54b-4c48-ac2e-b93ddd8acce0.' + image.extension;
    const images = new Map([[imageName, image.bytes]]);
    const content = contentOf({
      editor: {
        version: 1,
        pages: [
          {
            id: 'source-page',
            title: 'Page',
            contentMd:
              '![](/api/files/images/source/' +
              imageName +
              ') [ref](refobj:ref-id)',
            externalId: 'source-lesson',
            sortOrder: 0,
            syncState: 'SYNCED',
          },
        ],
        cards: [
          {
            id: 'ref-id',
            draft: {
              type: 'ref_obj',
              approvedPayload: { sourcePageId: 'source-page' },
            },
            revision: 2,
            createdAt: null,
            deletedAt: null,
            additionPosition: 0,
          },
        ],
      },
    });
    const data = await pack(
      {
        format: 'knowledge-draft-v1',
        origin: {
          courseId: 'source',
          releaseId: 'source',
          externalId: 'legacy',
          commerceCode: 'C001',
        },
        versionTag: 'C001_draft',
        revisionNotes: '',
        content,
        images: fileSummary(images),
      },
      images,
    );

    let existing: { id: bigint } | null = null;
    const db = {
      course: {
        findUnique: jest.fn(({ where }: { where: { id: string } }) => {
          if (where.id === 'source')
            return Promise.resolve({
              externalId: 'legacy',
              commerceCourse: {
                id: 'cms-old',
                code: 'C001',
                archivedAt: new Date(),
              },
            });
          return Promise.resolve({
            commerceCourse: { id: 'cms-next', code: 'C027', archivedAt: null },
          });
        }),
        findUniqueOrThrow: jest
          .fn()
          .mockResolvedValue({ commerceCourseId: 'cms-next' }),
      },
      page: {
        aggregate: jest.fn().mockResolvedValue({ _max: { sortOrder: 3 } }),
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      tutorTeachingCard: {
        aggregate: jest
          .fn()
          .mockResolvedValue({ _max: { additionPosition: 4 } }),
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      courseAuthoringActivity: {
        findFirst: jest.fn(() => Promise.resolve(existing)),
        create: jest.fn(() => Promise.resolve((existing = { id: 9n }))),
      },
      $executeRaw: jest.fn().mockResolvedValue(0),
      $transaction: jest.fn(),
    };
    db.$transaction.mockImplementation((callback: (tx: typeof db) => unknown) =>
      callback(db),
    );
    const files = {
      stageReleaseImage: jest.fn(),
      discardReleaseImage: jest.fn(),
    };
    const service = new ReleasePackagesService(
      db as unknown as PrismaService,
      files as unknown as FilesService,
      {} as IndexingService,
      jest.fn() as TeachingPackageCompiler,
    );
    const preview = await service.migrate('target', data, false, 'actor');
    expect(preview).toMatchObject({
      sourceCourse: 'C001',
      pages: 1,
      cards: 1,
      images: 1,
      conflicts: [],
      id: null,
    });
    expect(db.$transaction).not.toHaveBeenCalled();
    await expect(
      service.migrate('target', data, true, 'actor'),
    ).resolves.toMatchObject({ id: '9', duplicate: false });
    await expect(
      service.migrate('target', data, true, 'actor'),
    ).resolves.toMatchObject({ id: '9', duplicate: true });
    const [append] = db.page.createMany.mock.calls[0] as [
      { data: { id: string; contentMd: string }[] },
    ];
    const [cards] = db.tutorTeachingCard.createMany.mock.calls[0] as [
      { data: { id: string }[] },
    ];
    expect(append.data[0]).toMatchObject({ courseId: 'target', sortOrder: 4 });
    expect(append.data[0].contentMd).toContain('/api/files/images/target/');
    expect(append.data[0].contentMd).toContain('refobj:' + cards.data[0].id);
    expect(cards.data[0]).toMatchObject({
      draft: { approvedPayload: { sourcePageId: append.data[0].id } },
    });
    expect(db.page.createMany).toHaveBeenCalledTimes(1);
    expect(files.stageReleaseImage).toHaveBeenCalledTimes(1);
    expect(db.courseAuthoringActivity.create).toHaveBeenCalledTimes(1);
  });
});
