import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';

import { AppModule } from '../src/app.module';
import { configureApp } from '../src/common/app-setup';
import { CommerceCoursesService } from '../src/commerce-courses/commerce-courses.service';
import { CourseAuthoringService } from '../src/commerce-courses/course-authoring.service';
import { captureVersionSnapshot } from '../src/commerce-courses/version-snapshot';
import { PortalProjectionService } from '../src/commerce-courses/portal-projection.service';
import { PublishingService } from '../src/commerce-courses/publishing.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { TrialService } from '../src/commerce-courses/trial.service';

describe('publication serialization against course writes (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const courseIds: string[] = [];
  const categoryIds: string[] = [];

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    for (const courseId of courseIds) {
      await prisma.commerceCourse.updateMany({
        where: { id: courseId },
        data: { liveVersionId: null },
      });
      await prisma.courseVersion.deleteMany({ where: { courseId } });
      await prisma.commerceCourse.deleteMany({ where: { id: courseId } });
    }
    await prisma.courseCatalogueEntry.deleteMany({
      where: { id: { in: categoryIds } },
    });
    await app.close();
  });

  async function completeCourse(tag: string, published = true) {
    const suffix = `${Date.now().toString(36)}-${tag}`;
    const category = await prisma.courseCatalogueEntry.create({
      data: { name: `QA lifecycle ${suffix}` },
    });
    categoryIds.push(category.id);
    const languages = ['en-GB', 'zh-CN'];
    const course = await prisma.commerceCourse.create({
      data: {
        code: `QA-LIFECYCLE-${suffix}`,
        slug: `qa-lifecycle-${suffix}`,
        categoryId: category.id,
        hasDraft: true,
        liveStatus: published ? 'ONLINE' : 'OFFLINE',
        learningMode: 'TEXT_ONLY',
        learningLanguages: ['en-GB'],
        defaultContentLanguage: 'en-GB',
        localizations: {
          create: languages.map((language) => ({
            language,
            title: 'Published title',
            shortDescription: 'Short description',
            overview: 'Course overview',
            whatYouLearn: ['A', 'B', 'C', 'D'],
            provides: ['A', 'B', 'C', 'D'],
          })),
        },
      },
    });
    courseIds.push(course.id);
    const cover = await prisma.courseMediaAsset.create({
      data: {
        courseId: course.id,
        kind: 'IMAGE',
        originalName: 'qa-cover.png',
        mimeType: 'image/png',
        extension: 'png',
        size: 8,
        storageKey: `qa-lifecycle/${suffix}/cover.png`,
      },
    });
    await prisma.commerceCourse.update({
      where: { id: course.id },
      data: { coverAssetId: cover.id },
    });
    const lesson = await prisma.lesson.create({
      data: {
        courseId: course.id,
        code: 'L001',
        sortOrder: 1,
        localizations: {
          create: languages.map((language) => ({
            language,
            title: 'Lesson',
            description: 'Lesson description',
            textHtml: '<h1 data-lp="T1">Learning point</h1><p>Body text</p>',
          })),
        },
      },
    });
    await prisma.recommendedReading.create({
      data: {
        lessonId: lesson.id,
        language: 'en-GB',
        type: 'BOOK',
        title: 'Recommended book',
        author: 'QA author',
        whyRecommended: 'Supports the lesson',
        sortOrder: 0,
      },
    });

    if (published) {
      const snapshot = await captureVersionSnapshot(prisma, course.id);
      const version = await prisma.courseVersion.create({
        data: {
          courseId: course.id,
          versionNo: 1,
          versionLabel: '1.1',
          versionSeries: 1,
          versionMinor: 1,
          contentHash: `qa-published-${suffix}`,
          snapshotData: snapshot as never,
        },
      });
      await prisma.commerceCourse.update({
        where: { id: course.id },
        data: { liveVersionId: version.id },
      });
      await prisma.courseLocalization.update({
        where: { courseId_language: { courseId: course.id, language: 'en-GB' } },
        data: { title: 'Changed draft title' },
      });
    }

    return course;
  }

  function holdFirstCompletenessCheck(publishing: PublishingService) {
    const original = publishing.completenessForDraft.bind(publishing);
    let release!: () => void;
    let reached!: () => void;
    const ready = new Promise<void>((resolve) => (reached = resolve));
    const proceed = new Promise<void>((resolve) => (release = resolve));
    let first = true;
    const spy = jest
      .spyOn(publishing, 'completenessForDraft')
      .mockImplementation(async (...args) => {
        const result = await original(...args);
        if (first) {
          first = false;
          reached();
          await proceed;
        }
        return result;
      });
    return { ready, release, spy };
  }

  it('keeps archive, offline and hidden changes made during preflight', async () => {
    const publishing = app.get(PublishingService);
    const courses = app.get(CommerceCoursesService);
    const portal = app.get(PortalProjectionService);

    const archivedCourse = await completeCourse('archive');
    const archiveGate = holdFirstCompletenessCheck(publishing);
    const archivePublish = publishing.publish(archivedCourse.id, null).then(
      () => ({ ok: true as const }),
      (error: { getResponse?: () => { code?: string } }) => ({
        ok: false as const,
        code: error.getResponse?.().code,
      }),
    );
    await archiveGate.ready;
    await courses.archiveCourse(archivedCourse.id, null);
    archiveGate.release();
    const archiveResult = await archivePublish;
    archiveGate.spy.mockRestore();

    const archivedState = await prisma.commerceCourse.findUniqueOrThrow({
      where: { id: archivedCourse.id },
      select: { archivedAt: true, liveStatus: true, liveVersionId: true },
    });
    expect(archiveResult).toEqual({ ok: false, code: 'COURSE_ARCHIVED' });
    expect(archivedState.archivedAt).not.toBeNull();
    expect(archivedState.liveStatus).toBe('OFFLINE');
    expect(await prisma.courseVersion.count({ where: { courseId: archivedCourse.id } })).toBe(1);
    expect(await portal.getCourseById(archivedCourse.id)).toBeNull();

    for (const status of ['OFFLINE', 'HIDDEN'] as const) {
      const course = await completeCourse(status.toLowerCase());
      const gate = holdFirstCompletenessCheck(publishing);
      const pending = publishing.publish(course.id, null);
      await gate.ready;
      await publishing.changeStatus(course.id, { status, reason: 'QA concurrent unlisting' }, null);
      gate.release();
      await expect(pending).resolves.toMatchObject({ versionNo: 2 });
      gate.spy.mockRestore();

      const state = await prisma.commerceCourse.findUniqueOrThrow({
        where: { id: course.id },
        select: { liveStatus: true },
      });
      expect(state.liveStatus).toBe(status);
      expect(await portal.getCourseById(course.id)).toBeNull();
    }
  });

  it('rechecks completeness under the publish lock before committing the snapshot', async () => {
    const course = await completeCourse('cover', false);
    const publishing = app.get(PublishingService);
    const authoring = app.get(CourseAuthoringService);
    const gate = holdFirstCompletenessCheck(publishing);
    const pending = publishing.publish(course.id, null).then(
      () => ({ ok: true as const }),
      (error: { getResponse?: () => { code?: string; issues?: Array<{ field: string }> } }) => ({
        ok: false as const,
        response: error.getResponse?.(),
      }),
    );
    await gate.ready;
    await authoring.deleteCover(course.id);
    const changed = await prisma.commerceCourse.findUniqueOrThrow({
      where: { id: course.id },
      select: { revision: true, coverAssetId: true },
    });
    expect(changed.revision).toBe(course.revision);
    expect(changed.coverAssetId).toBeNull();
    gate.release();
    const result = await pending;
    gate.spy.mockRestore();

    if (result.ok) throw new Error('publication should be blocked by the missing cover');
    expect(result.response?.code).toBe('PUBLISH_BLOCKED');
    expect(result.response?.issues?.some((issue) => issue.field === 'cover')).toBe(true);
    expect(await prisma.courseVersion.count({ where: { courseId: course.id } })).toBe(0);
  });
});
