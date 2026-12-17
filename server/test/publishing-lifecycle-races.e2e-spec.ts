import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';

import { signInAs } from './helpers/employee-session';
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

  async function completeCourse(tag: string, published = true, categoryId?: string) {
    const suffix = `${Date.now().toString(36)}-${tag}`;
    if (!categoryId) {
      const category = await prisma.courseCatalogueEntry.create({
        data: { name: `QA lifecycle ${suffix}` },
      });
      categoryIds.push(category.id);
      categoryId = category.id;
    }
    const languages = ['en-GB', 'zh-CN'];
    const course = await prisma.commerceCourse.create({
      data: {
        code: `QA-LIFECYCLE-${suffix}`,
        slug: `qa-lifecycle-${suffix}`,
        categoryId,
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

  it('serializes same-category listing, allows explicit consent and ignores unrelated edits', async () => {
    const publishing = app.get(PublishingService);
    const first = await completeCourse('first', false);
    const second = await completeCourse('second', false, first.categoryId!);
    await prisma.courseLocalization.updateMany({
      where: { courseId: second.id },
      data: { title: '  PUBLISHED   Title  ' },
    });
    const courses = [first, second];
    const versions = await Promise.all(courses.map(({ id }) => publishing.publish(id, null)));
    const online = { status: 'ONLINE', reason: 'QA listing' };
    const listed = await Promise.allSettled(courses.map(({ id }) => publishing.changeStatus(id, online, null)));
    expect(listed.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const loser = listed.findIndex((result) => result.status === 'rejected');
    const rejected = listed[loser] as PromiseRejectedResult;
    const { code, details } = rejected.reason.getResponse();
    expect(code).toBe('COURSE_TITLE_CONFLICT');
    expect(details.conflicts).toContainEqual(expect.objectContaining({
      code: courses[1 - loser].code, versionLabel: versions[1 - loser].versionLabel, language: 'en-GB',
    }));
    const id = courses[loser].id;
    await expect(publishing.changeStatus(id, { ...online, confirmDuplicateTitle: 'yes' }, null))
      .rejects.toMatchObject({ response: { code: 'COURSE_TITLE_CONFLICT' } });
    const admin = await signInAs(app);
    const url = '/api/backoffice/courses/' + id + '/live-status';
    const response = await admin.post(url).send(online).expect(409);
    expect(response.body.error).toMatchObject({ code, details });
    await admin.post(url).send({ ...online, confirmDuplicateTitle: response.body.error.details.confirmation }).expect(200);
    await prisma.courseLocalization.updateMany({ where: { courseId: id }, data: { overview: 'Edited overview' } });
    await prisma.commerceCourse.update({ where: { id }, data: { hasDraft: true } });
    await expect(publishing.publish(id, null)).resolves.toMatchObject({ versionNo: 2 });
  });

  it('checks live snapshots when publishing a rename and rejects stale confirmations', async () => {
    const publishing = app.get(PublishingService);
    const first = await completeCourse('rename-first');
    const second = await completeCourse('rename-second', true, first.categoryId!);
    await prisma.courseLocalization.updateMany({
      where: { courseId: first.id, language: 'en-GB' }, data: { title: 'Target name' },
    });
    await publishing.publish(first.id, null);
    await prisma.courseLocalization.updateMany({
      where: { courseId: first.id, language: 'en-GB' }, data: { title: 'Unpublished draft' },
    });
    await prisma.courseLocalization.updateMany({
      where: { courseId: second.id, language: 'en-GB' }, data: { title: 'Target name' },
    });
    const conflict = await publishing.publish(second.id, null).catch((err) => err.getResponse());
    expect(conflict.code).toBe('COURSE_TITLE_CONFLICT');
    expect(conflict.details.conflicts).toEqual([expect.objectContaining({
      language: 'en-GB', code: first.code, title: 'Target name',
    })]);
    await prisma.courseLocalization.updateMany({
      where: { courseId: first.id, language: 'en-GB' }, data: { title: 'Target name', overview: 'New overview' },
    });
    await prisma.commerceCourse.update({ where: { id: first.id }, data: { hasDraft: true } });
    await publishing.publish(first.id, null);
    const retry = await publishing.publish(second.id, null, { confirmDuplicateTitle: conflict.details.confirmation })
      .catch((err) => err.getResponse());
    expect(retry.code).toBe('COURSE_TITLE_CONFLICT');
    await expect(publishing.publish(second.id, null, { confirmDuplicateTitle: retry.details.confirmation }))
      .resolves.toMatchObject({ versionNo: 2 });
  });

  it('reserves an online URL across categories even if the original draft releases it', async () => {
    const publishing = app.get(PublishingService);
    const first = await completeCourse('url-first', false);
    const second = await completeCourse('url-second', false);
    await publishing.publish(first.id, null);
    await prisma.commerceCourse.update({
      where: { id: first.id }, data: { slug: first.slug + '-draft', hasDraft: true },
    });
    await prisma.commerceCourse.update({
      where: { id: second.id }, data: { slug: first.slug },
    });
    await publishing.publish(second.id, null);
    const courses = [first, second];
    const online = { status: 'ONLINE', reason: 'QA listing' };
    const results = await Promise.allSettled(courses.map(({ id }) => publishing.changeStatus(id, online, null)));
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const loser = results.findIndex((result) => result.status === 'rejected');
    const owner = courses[1 - loser];
    const conflict = {
      code: 'COURSE_SLUG_CONFLICT',
      details: { courseCode: courses[loser].code, slug: first.slug, conflictingCode: owner.code },
    };
    expect(results[loser]).toMatchObject({ reason: { response: conflict } });
    const admin = await signInAs(app);
    const url = '/api/backoffice/courses/' + courses[loser].id + '/live-status';
    const response = await admin.post(url).send({ ...online, confirmDuplicateTitle: 'allow' }).expect(409);
    expect(response.body.error).toMatchObject(conflict);
    expect(response.body.error.details.confirmation).toBeUndefined();
    await publishing.changeStatus(owner.id, { status: 'OFFLINE', reason: 'QA unlisting' }, null);
    await admin.post(url).send(online).expect(200);
  });

  it('blocks online URL changes without a title change and never creates a rejected version', async () => {
    const publishing = app.get(PublishingService);
    const owner = await completeCourse('url-owner');
    const other = await completeCourse('url-rename');
    await prisma.commerceCourse.update({
      where: { id: owner.id }, data: { slug: owner.slug + '-draft' },
    });
    await prisma.courseLocalization.updateMany({
      where: { courseId: other.id }, data: { title: 'Published title' },
    });
    await prisma.commerceCourse.update({ where: { id: other.id }, data: { slug: owner.slug } });
    await expect(publishing.publish(other.id, null, { confirmDuplicateTitle: 'allow' }))
      .rejects.toMatchObject({ response: {
        code: 'COURSE_SLUG_CONFLICT',
        details: { courseCode: other.code, slug: owner.slug, conflictingCode: owner.code, versionLabel: '1.1' },
      } });
    expect(await prisma.courseVersion.count({ where: { courseId: other.id } })).toBe(1);
    await prisma.commerceCourse.update({ where: { id: other.id }, data: { slug: other.slug } });
    await prisma.courseLocalization.updateMany({
      where: { courseId: other.id }, data: { overview: 'Independent update' },
    });
    await expect(publishing.publish(other.id, null)).resolves.toMatchObject({ versionNo: 2 });
    await publishing.changeStatus(owner.id, { status: 'HIDDEN', reason: 'QA hide' }, null);
    await prisma.commerceCourse.update({ where: { id: other.id }, data: { slug: owner.slug, hasDraft: true } });
    await expect(publishing.publish(other.id, null)).resolves.toMatchObject({ versionNo: 3 });
  });

  it('allows a different category and does not compare a title across languages', async () => {
    const publishing = app.get(PublishingService);
    const first = await completeCourse('category-one');
    const second = await completeCourse('category-two', false);
    const third = await completeCourse('other-language', false, first.categoryId!);
    await prisma.courseLocalization.updateMany({
      where: { courseId: first.id, language: 'zh-CN' }, data: { title: 'Chinese only' },
    });
    await publishing.publish(first.id, null);
    await prisma.courseLocalization.updateMany({
      where: { courseId: second.id, language: 'zh-CN' }, data: { title: 'Chinese only' },
    });
    await prisma.courseLocalization.updateMany({
      where: { courseId: third.id, language: 'en-GB' }, data: { title: 'Chinese only' },
    });
    for (const course of [second, third]) {
      await publishing.publish(course.id, null);
      await expect(publishing.changeStatus(course.id, { status: 'ONLINE', reason: 'QA' }, null))
        .resolves.toMatchObject({ to: 'ONLINE' });
    }
  });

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

  it('rejects a publication when the cover service commits a newer revision after preflight', async () => {
    const course = await completeCourse('cover-service', false);
    const publishing = app.get(PublishingService);
    const gate = holdFirstCompletenessCheck(publishing);
    const pending = publishing.publish(course.id, null);
    try {
      await gate.ready;
      await app.get(CourseAuthoringService).deleteCover(course.id);
      const changed = await prisma.commerceCourse.findUniqueOrThrow({
        where: { id: course.id },
        select: { revision: true, coverAssetId: true },
      });
      expect(changed).toEqual({ revision: course.revision + 1, coverAssetId: null });
      gate.release();
      await expect(pending).rejects.toMatchObject({ response: { code: 'COURSE_CHANGED' } });
      expect(await prisma.courseVersion.count({ where: { courseId: course.id } })).toBe(0);
    } finally {
      gate.release();
      gate.spy.mockRestore();
    }
  });

  it('rechecks completeness under the publish lock before committing the snapshot', async () => {
    const course = await completeCourse('cover', false);
    const publishing = app.get(PublishingService);
    const gate = holdFirstCompletenessCheck(publishing);
    const pending = publishing.publish(course.id, null).then(
      () => ({ ok: true as const }),
      (error: { getResponse?: () => { code?: string; issues?: Array<{ field: string }> } }) => ({
        ok: false as const,
        response: error.getResponse?.(),
      }),
    );
    await gate.ready;
    // Simulate an older writer that did not advance revision. The second
    // completeness check still protects the snapshot independently of CAS.
    await prisma.commerceCourse.update({
      where: { id: course.id },
      data: { coverAssetId: null },
    });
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
