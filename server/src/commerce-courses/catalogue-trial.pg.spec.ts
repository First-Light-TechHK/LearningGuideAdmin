import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { PortalProjectionService } from './portal-projection.service';
import { PublishingService } from './publishing.service';
import { TrialService } from './trial.service';
import { captureVersionSnapshot } from './version-snapshot';

const url = process.env.DATABASE_URL;
if (!url && process.env.CI === 'true')
  throw new Error('DATABASE_URL is required');
const describeDb = url ? describe : describe.skip;

describeDb(
  'published bilingual trial across draft operations (PostgreSQL)',
  () => {
    const prisma = new PrismaService({ datasourceUrl: url });
    const projection = new PortalProjectionService(prisma);
    const trial = new TrialService(prisma);
    const publishing = new PublishingService(prisma, trial, {} as never);
    const courseIds: string[] = [];
    const categoryIds: string[] = [];

    afterAll(async () => {
      for (const id of courseIds) {
        await prisma.commerceCourse.updateMany({
          where: { id },
          data: { liveVersionId: null },
        });
        await prisma.courseVersion.deleteMany({ where: { courseId: id } });
        await prisma.commerceCourse.deleteMany({ where: { id } });
      }
      await prisma.courseCatalogueEntry.deleteMany({
        where: { id: { in: categoryIds } },
      });
      await prisma.$disconnect();
    });

    it.each([
      ['restore', false],
      ['deleteDraft', false],
      ['restore', true],
      ['deleteDraft', true],
    ] as const)(
      '%s preserves language-specific cutoffs (legacy=%s)',
      async (action, legacy) => {
        const suffix = randomUUID();
        const languages = ['en-GB', 'zh-CN'];
        const category = await prisma.courseCatalogueEntry.create({
          data: { name: 'QA ' + suffix },
        });
        categoryIds.push(category.id);
        const course = await prisma.commerceCourse.create({
          data: {
            code: 'QA-' + suffix,
            slug: 'qa-' + suffix,
            categoryId: category.id,
            learningMode: 'TEXT_ONLY',
            defaultContentLanguage: 'en-GB',
            learningLanguages: languages,
            liveStatus: 'ONLINE',
            hasDraft: true,
            localizations: {
              create: languages.map((language) => ({
                language,
                title: 'Course',
              })),
            },
          },
        });
        courseIds.push(course.id);
        const lesson = await prisma.lesson.create({
          data: {
            courseId: course.id,
            code: 'L001',
            sortOrder: 1,
            localizations: {
              create: languages.map((language, index) => ({
                language,
                title: 'Lesson',
                textHtml:
                  '<h1 data-lp="T' +
                  index +
                  '">Public</h1><p>Public</p><h1 data-lp="P' +
                  index +
                  '">Private</h1><p>Private</p>',
              })),
            },
            learningPoints: {
              create: languages.flatMap((language, index) => [
                {
                  language,
                  code: 'T' + index,
                  title: 'Public',
                  source: 'TEXT',
                  sortOrder: 1,
                },
                {
                  language,
                  code: 'P' + index,
                  title: 'Private',
                  source: 'TEXT',
                  sortOrder: 2,
                },
              ]),
            },
          },
          include: { learningPoints: true },
        });
        const snapshot = await captureVersionSnapshot(prisma, course.id);
        const version = await prisma.courseVersion.create({
          data: {
            courseId: course.id,
            versionNo: 1,
            versionLabel: '1.1',
            versionSeries: 1,
            versionMinor: 1,
            contentHash: suffix,
            snapshotData: snapshot as never,
          },
        });
        await prisma.commerceCourse.update({
          where: { id: course.id },
          data: { liveVersionId: version.id },
        });
        const cutoffs = Object.fromEntries(
          lesson.learningPoints
            .filter((point) => point.code.startsWith('T'))
            .map((point) => [point.language, point.id]),
        );
        await trial.save(course.id, {
          enabled: true,
          rows: [{ lessonId: lesson.id, textCutoffByLanguage: cutoffs }],
        });
        if (legacy)
          await prisma.trialSetting.updateMany({
            where: { courseId: course.id },
            data: {
              cutoffs: {},
              textCutoffLearningPointId: lesson.learningPoints.find(
                (point) => point.code === 'P0',
              )!.id,
              textCutoffByLanguage: {
                ...cutoffs,
                'en-GB': lesson.learningPoints.find(
                  (point) => point.code === 'P0',
                )!.id,
              },
              confirmedTextCutoffCode: 'T0',
            },
          });
        const readCodes = async () => {
          const detail = await projection.getCourseById(course.id);
          return languages.map(
            (language) =>
              detail!.sections[0].lessons[0].mediaByLanguage[language]
                .textCutoffCode,
          );
        };
        expect(await readCodes()).toEqual(['T0', 'T1']);
        const revision = () => Promise.resolve(() => {});
        if (action === 'restore')
          await publishing.restore(course.id, version.id, null, revision);
        else await publishing.deleteDraft(course.id, null, revision);
        expect(await readCodes()).toEqual(['T0', 'T1']);
        const settings = await trial.get(course.id);
        expect(settings.rows[0].status).toBe('READY');
        await trial.save(course.id, {
          enabled: true,
          rows: [
            {
              lessonId: lesson.id,
              textCutoffByLanguage: settings.rows[0].textCutoffByLanguage ?? {},
            },
          ],
        });
        const detail = await projection.getCourseById(course.id);
        for (const language of languages) {
          const preview = detail!.sections[0].lessons[0].mediaByLanguage[
            language
          ].contents.find(
            (content): content is { type: 'text'; previewHtml: string } =>
              typeof content === 'object' &&
              content !== null &&
              'type' in content &&
              content.type === 'text' &&
              'previewHtml' in content &&
              typeof content.previewHtml === 'string',
          );
          expect(preview).toBeDefined();
          expect(preview?.previewHtml).toContain('Public');
          expect(preview?.previewHtml).not.toContain('Private');
        }
        expect(await readCodes()).toEqual(['T0', 'T1']);
      },
    );
  },
);
