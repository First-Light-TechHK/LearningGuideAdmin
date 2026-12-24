import sharp from 'sharp';
import { prepareKnowledgeImage } from '../files/knowledge-image';
import type { FilesService } from '../files/files.service';
import type { IndexingService } from '../knowledge/indexing.service';
import type { TeachingPackageCompiler } from '../ks/contract/teaching-package-compiler';
import type { PrismaService } from '../prisma/prisma.service';
import { applicationQuestionHash } from '../ks/contract/application-link';
import { contentOf, fileSummary, pack, unpack } from './release-package';
import { ReleasePackagesService } from './release-packages.service';

const bilingual = {
  conceptLabel: { en: 'Velocity', zh: '' },
  summary: { en: 'Velocity depends on direction.', zh: '' },
  triggers: { en: [], zh: [] },
};

describe('cross-course knowledge migration', () => {
  it.each(['knowledge-draft-v1', 'knowledge-release-v1'] as const)(
    'rejects unreadable %s cards before preview or apply',
    async (format) => {
      const service = new ReleasePackagesService(
        {} as PrismaService,
        {} as FilesService,
        {} as IndexingService,
        jest.fn(),
      );
      const card = {
        id: 'broken-card',
        revision: 1,
        createdAt: null,
        deletedAt: null,
        additionPosition: 0,
        draft: {
          type: 'misunderstanding',
          approvedPayload: {
            misunderstandingName: 'Velocity',
            answerMd: 'Velocity depends on direction.',
            definitionIds: [],
            followUps: [],
          },
        },
      };
      for (const fields of [
        {},
        { bilingual: { ...bilingual, conceptLabel: null } },
        { bilingual: { ...bilingual, summary: { en: 3 } } },
        { bilingual: { ...bilingual, triggers: { en: [], zh: 'bad' } } },
        { bilingual, approvedPayload: null },
      ]) {
        const cards = [{ ...card, draft: { ...card.draft, ...fields } }];
        const bytes = await pack(
          {
            format,
            origin: {
              courseId: 'source',
              releaseId: 'r1',
              externalId: null,
              commerceCode: null,
            },
            versionTag: 'test',
            revisionNotes: '',
            images: {},
            content: contentOf({ editor: { version: 1, pages: [], cards } }),
          },
          new Map(),
        );
        for (const apply of [false, true]) {
          await expect(service.import('target', bytes, apply)).rejects.toThrow(
            /教学条目.*broken-card/,
          );
        }
      }
    },
  );

  it.each(['target', 'source'])(
    'adds a version in %s without querying its source and re-exports the original bindings',
    async (courseId) => {
      const link = {
        courseId: 'old',
        lessonId: 'old-lesson',
        language: 'en-GB',
        questionHash: applicationQuestionHash('Why?'),
      };
      const content = contentOf({
        editor: {
          version: 1,
          pages: [
            {
              id: 'page',
              title: 'Page',
              contentMd: 'Body',
              externalId: 'old-lesson',
              sortOrder: 0,
              syncState: 'SYNCED',
            },
          ],
          cards: [
            {
              id: 'card',
              revision: 1,
              createdAt: null,
              deletedAt: null,
              additionPosition: 0,
              draft: {
                type: 'misunderstanding',
                bilingual,
                approvedPayload: {
                  misunderstandingName: 'Velocity',
                  sourcePageId: 'page',
                  applicationLinks: [link, { ...link, language: 'zh-CN' }],
                },
              },
            },
          ],
        },
      });
      const data = await pack(
        {
          format: 'knowledge-release-v1',
          origin: {
            courseId: 'source',
            releaseId: 'old-version',
            externalId: 'old',
            commerceCode: 'OLD',
          },
          versionTag: 'V1',
          revisionNotes: '',
          images: {},
          content,
        },
        new Map(),
      );
      const course = {
        externalId: 'new',
        commerceCourse: { id: 'new', code: 'NEW', liveVersionId: 'published' },
      };
      const findCourse = jest.fn().mockResolvedValue(course);
      const create = jest.fn().mockResolvedValue({});
      const release = {
        findFirst: jest.fn().mockResolvedValue(null),
        findUnique: jest.fn(),
        create,
      };
      const db = {
        course: { findUnique: findCourse, findUniqueOrThrow: findCourse },
        courseVersion: {
          findFirst: jest.fn().mockResolvedValue({
            snapshotData: {
              visibleStudyLessonIds: ['lesson'],
              course: {
                localizations: [],
                defaultContentLanguage: 'en-GB',
                learningLanguages: ['en-GB'],
                lessons: [
                  {
                    id: 'lesson',
                    code: 'L1',
                    applicationTest: {
                      enabled: true,
                      scenario: 'Why?',
                      referenceAnswer: 'Because',
                    },
                  },
                ],
              },
            },
          }),
        },
        release,
        tutorTeachingCard: { findMany: jest.fn().mockResolvedValue([]) },
        $executeRaw: jest.fn().mockResolvedValue(0),
        $transaction: jest.fn(),
      };
      db.$transaction.mockImplementation(
        (callback: (tx: typeof db) => unknown) => callback(db),
      );
      const indexRelease = jest.fn().mockResolvedValue(undefined);
      const service = new ReleasePackagesService(
        db as never,
        {} as FilesService,
        { indexRelease } as never,
        jest.fn(),
      );
      const preview = await service.import(courseId, data, false);
      expect(preview).toMatchObject({
        draft: false,
        sourceCourse: 'OLD',
        unlinkedCards: ['Velocity'],
      });
      expect(create).not.toHaveBeenCalled();
      const result = await service.import(courseId, data, true);
      expect(indexRelease).toHaveBeenCalledWith(result.id);
      const [{ data: saved }] = create.mock.calls[0] as [
        {
          data: {
            id: string;
            courseId: string;
            snapshotData: ReturnType<typeof contentOf>;
          };
        },
      ];
      expect(saved.courseId).toBe(courseId);
      const { pages, cards } = saved.snapshotData.editor;
      expect(pages[0].id).not.toBe('page');
      expect(pages[0].externalId).toBeNull();
      expect(cards[0].id).not.toBe('card');
      expect(cards[0].draft.approvedPayload).toEqual({
        misunderstandingName: 'Velocity',
        sourcePageId: pages[0].id,
        applicationLinks: [{ ...link, courseId: 'new', lessonId: 'lesson' }],
      });
      for (const [query] of findCourse.mock.calls)
        expect(query).toMatchObject({ where: { id: courseId } });
      release.findUnique.mockResolvedValue({ ...saved, course });
      const exported = await service.download(saved.id);
      expect((await unpack(exported.buffer)).manifest).toEqual(
        (await unpack(data)).manifest,
      );
      release.findFirst.mockResolvedValue({ id: saved.id });
      await expect(
        service.import(courseId, exported.buffer, true),
      ).resolves.toMatchObject({ duplicate: true, id: saved.id });
      expect(create).toHaveBeenCalledTimes(1);
    },
  );

  it('exports a legacy release as recoverable pages and accepts it in an unlinked course', async () => {
    const db = {
      course: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ commerceCourse: null, externalId: null }),
      },
      release: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'legacy',
          courseId: 'gone',
          versionTag: 'Old',
          revisionNotes: '',
          course: { externalId: 'archived', retiredSource: { code: 'OLD' } },
          snapshotData: {
            pages: [{ title: 'Chapter', contentMd: 'See [Notes](refobj:old)' }],
          },
        }),
        findFirst: jest.fn().mockResolvedValue(null),
      },
      tutorTeachingCard: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const service = new ReleasePackagesService(
      db as never,
      {} as FilesService,
      {} as IndexingService,
      jest.fn(),
    );
    const exported = await service.download('legacy');
    const { manifest } = await unpack(exported.buffer);
    expect(manifest.content.editor.pages[0].contentMd).toBe('See Notes');
    await expect(
      service.import('new', exported.buffer, false),
    ).resolves.toMatchObject({
      draft: false,
      pages: 1,
      cards: 0,
      sourceCourse: 'OLD',
    });
  });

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
              ') [ref](refobj:Ref_ID)',
            externalId: 'source-lesson',
            sortOrder: 0,
            syncState: 'SYNCED',
          },
        ],
        cards: [
          {
            id: 'Ref_ID',
            draft: {
              type: 'ref_obj',
              bilingual,
              approvedPayload: { sourcePageId: 'source-page', code: 'F1' },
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
          expect(where.id).toBe('target');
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
        findMany: jest
          .fn()
          .mockResolvedValue([
            { draft: { approvedPayload: { code: 'f1', aliases: ['F1-2'] } } },
          ]),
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
    const preview = await service.import('target', data, false, 'actor');
    expect(preview).toMatchObject({
      sourceCourse: 'C001',
      pages: 1,
      cards: 1,
      images: 1,
      draft: true,
      conflicts: ['F1 → F1-3'],
      id: null,
    });
    expect(db.$transaction).not.toHaveBeenCalled();
    await expect(
      service.import('target', data, true, 'actor'),
    ).resolves.toMatchObject({ id: '9', duplicate: false });
    await expect(
      service.import('target', data, true, 'actor'),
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
      draft: {
        approvedPayload: { sourcePageId: append.data[0].id, code: 'F1-3' },
      },
    });
    expect(db.page.createMany).toHaveBeenCalledTimes(1);
    expect(files.stageReleaseImage).toHaveBeenCalledTimes(1);
    expect(db.courseAuthoringActivity.create).toHaveBeenCalledTimes(1);
  });
});
