import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { App } from 'supertest/types';
import type TestAgent from 'supertest/lib/agent';

import { AppModule } from '../src/app.module';
import { configureApp } from '../src/common/app-setup';
import { PortalProjectionService } from '../src/commerce-courses/portal-projection.service';
import {
  draftContentHash,
  snapshotContentHash,
} from '../src/commerce-courses/content-hash';
import {
  applyVersionSnapshotInTx,
  captureVersionSnapshot,
} from '../src/commerce-courses/version-snapshot';
import { PrismaService } from '../src/prisma/prisma.service';
import { CourseFixtures } from './helpers/course-fixture';
import type { ErrorResponse, SuccessResponse } from './helpers/http-response';

interface ExhibitRow {
  id: string;
  code: string;
  sortOrder: number;
}

interface Detail {
  lessons: Array<{ id: string; exhibits: ExhibitRow[] }>;
}

/**
 * Exhibit codes are allocated once for the whole course and never come back; exhibits have an
 * order that the editor can change; deleting one that is still used says where it is used.
 */
describe('Exhibits (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let fixtures: CourseFixtures;
  let agent: TestAgent;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    fixtures = new CourseFixtures(app, prisma);
    agent = await fixtures.admin();
  });

  afterAll(async () => {
    await fixtures.removeCourses();
    await app.close();
  });

  const exhibitsUrl = (courseId: string, lessonId: string) =>
    `/api/backoffice/courses/${courseId}/lessons/${lessonId}/exhibits`;

  async function course(lessonCount = 1) {
    const made = await fixtures.createCourse(agent, { title: 'Exhibits' });
    const lessons: Array<{ id: string; code: string }> = [];
    for (let index = 0; index < lessonCount; index++) {
      lessons.push(await fixtures.createLesson(agent, made.id));
    }
    return { course: made, lessons };
  }

  async function addExhibit(
    courseId: string,
    lessonId: string,
    body: Record<string, unknown> = {},
  ): Promise<ExhibitRow> {
    const response: SuccessResponse<ExhibitRow> = await agent
      .post(exhibitsUrl(courseId, lessonId))
      .send({ type: 'IMAGE', ...body })
      .expect(201);
    return response.body.data;
  }

  async function listed(courseId: string, lessonId: string) {
    const response: SuccessResponse<Detail> = await agent
      .get(`/api/backoffice/courses/${courseId}`)
      .expect(200);
    return (
      response.body.data.lessons.find((lesson) => lesson.id === lessonId)
        ?.exhibits ?? []
    );
  }

  describe('codes', () => {
    it('gives each exhibit the next E code of the course, whatever lesson it is in', async () => {
      const { course: made, lessons } = await course(2);
      const first = await addExhibit(made.id, lessons[0].id);
      const second = await addExhibit(made.id, lessons[1].id);
      const third = await addExhibit(made.id, lessons[0].id);
      expect([first.code, second.code, third.code]).toEqual([
        'E001',
        'E002',
        'E003',
      ]);
    });

    it('ignores a code the client sends', async () => {
      const { course: made, lessons } = await course();
      const created = await addExhibit(made.id, lessons[0].id, {
        code: 'E777',
      });
      expect(created.code).toBe('E001');
    });

    it('does not give out the code of a deleted exhibit again', async () => {
      const { course: made, lessons } = await course();
      await addExhibit(made.id, lessons[0].id);
      const highest = await addExhibit(made.id, lessons[0].id);
      expect(highest.code).toBe('E002');
      await agent
        .delete(`${exhibitsUrl(made.id, lessons[0].id)}/${highest.id}`)
        .expect(200);

      const next = await addExhibit(made.id, lessons[0].id);
      expect(next.code).toBe('E003');
    });

    it('skips a code that an import already put in the course', async () => {
      const { course: made, lessons } = await course();
      await prisma.exhibit.create({
        data: {
          lessonId: lessons[0].id,
          courseId: made.id,
          code: 'E001',
          type: 'IMAGE',
          localized: {},
        },
      });
      const created = await addExhibit(made.id, lessons[0].id);
      expect(created.code).toBe('E002');
    });
  });

  describe('order', () => {
    it('puts a new exhibit last', async () => {
      const { course: made, lessons } = await course();
      const first = await addExhibit(made.id, lessons[0].id);
      const second = await addExhibit(made.id, lessons[0].id);
      expect(second.sortOrder).toBeGreaterThan(first.sortOrder);
      expect(
        (await listed(made.id, lessons[0].id)).map((row) => row.code),
      ).toEqual(['E001', 'E002']);
    });

    it('keeps the order the editor sends, and the course detail returns it', async () => {
      const { course: made, lessons } = await course();
      const a = await addExhibit(made.id, lessons[0].id);
      const b = await addExhibit(made.id, lessons[0].id);
      const c = await addExhibit(made.id, lessons[0].id);

      await agent
        .put(`${exhibitsUrl(made.id, lessons[0].id)}/order`)
        .send({ exhibitIds: [c.id, a.id, b.id] })
        .expect(200);

      expect(
        (await listed(made.id, lessons[0].id)).map((row) => row.code),
      ).toEqual([c.code, a.code, b.code]);

      // a new one still goes last
      const d = await addExhibit(made.id, lessons[0].id);
      expect(
        (await listed(made.id, lessons[0].id)).map((row) => row.code),
      ).toEqual([c.code, a.code, b.code, d.code]);
    });

    it('refuses a list that does not name every exhibit of the lesson once', async () => {
      const { course: made, lessons } = await course(2);
      const a = await addExhibit(made.id, lessons[0].id);
      const b = await addExhibit(made.id, lessons[0].id);
      const other = await addExhibit(made.id, lessons[1].id);
      const url = `${exhibitsUrl(made.id, lessons[0].id)}/order`;

      const partial: ErrorResponse = await agent
        .put(url)
        .send({ exhibitIds: [b.id] });
      expect(partial.status).toBe(400);
      expect(partial.body.error.code).toBe('EXHIBIT_ORDER_INCOMPLETE');

      const repeated: ErrorResponse = await agent
        .put(url)
        .send({ exhibitIds: [a.id, a.id] });
      expect(repeated.status).toBe(400);
      expect(repeated.body.error.code).toBe('EXHIBIT_ORDER_INVALID');

      const notAList: ErrorResponse = await agent
        .put(url)
        .send({ exhibitIds: 'x' });
      expect(notAList.status).toBe(400);
      expect(notAList.body.error.code).toBe('EXHIBIT_ORDER_INVALID');

      // an exhibit of another lesson is not one of this lesson's
      const foreign: ErrorResponse = await agent
        .put(url)
        .send({ exhibitIds: [a.id, other.id] });
      expect(foreign.status).toBe(404);
      expect(foreign.body.error.code).toBe('EXHIBIT_NOT_FOUND');

      expect(
        (await listed(made.id, lessons[0].id)).map((row) => row.code),
      ).toEqual([a.code, b.code]);
    });

    it('is a content change: the course has a draft after a reorder', async () => {
      const { course: made, lessons } = await course();
      const a = await addExhibit(made.id, lessons[0].id);
      const b = await addExhibit(made.id, lessons[0].id);
      await prisma.commerceCourse.update({
        where: { id: made.id },
        data: { hasDraft: false },
      });
      await agent
        .put(`${exhibitsUrl(made.id, lessons[0].id)}/order`)
        .send({ exhibitIds: [b.id, a.id] })
        .expect(200);
      const stored = await prisma.commerceCourse.findUniqueOrThrow({
        where: { id: made.id },
      });
      expect(stored.hasDraft).toBe(true);
    });
  });

  describe('delete', () => {
    async function inLessonTwo() {
      const { course: made, lessons } = await course(2);
      const exhibit = await addExhibit(made.id, lessons[1].id);
      const other = await addExhibit(made.id, lessons[1].id);
      return { course: made, lessons, exhibit, other };
    }

    async function deleteInUse(
      courseId: string,
      lessonId: string,
      exhibitId: string,
    ) {
      const response: ErrorResponse = await agent.delete(
        `${exhibitsUrl(courseId, lessonId)}/${exhibitId}`,
      );
      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe('EXHIBIT_IN_USE');
      return response.body.error;
    }

    async function saveTriggers(
      courseId: string,
      lessonId: string,
      triggers: unknown[],
    ) {
      await agent
        .put(`/api/backoffice/courses/${courseId}/lessons/${lessonId}/triggers`)
        .send({ language: 'en-GB', triggers })
        .expect(200);
    }

    async function saveText(
      courseId: string,
      lessonId: string,
      textHtml: string,
    ) {
      await agent
        .put(`/api/backoffice/courses/${courseId}/lessons/${lessonId}`)
        .send({ language: 'en-GB', textHtml })
        .expect(200);
    }

    const card = (exhibit: ExhibitRow) =>
      `<figure data-exhibit-code="${exhibit.code}" data-exhibit-id="${exhibit.id}" class="course-exhibit-card"><div><strong>Map</strong></div></figure><p><br/></p>`;

    it.each(['restore', 'delete-draft'])(
      '%s keeps linked text editable after the exhibit was removed, including legacy snapshots',
      async (action) => {
        const { course: made, lessons } = await course(2);
        const lessonId = lessons[0].id;
        const first = await addExhibit(made.id, lessonId);
        const linked = await addExhibit(made.id, lessonId);
        const foreign = await addExhibit(made.id, lessons[1].id);
        const base = `/api/backoffice/courses/${made.id}`;
        const html = `<p><span data-exhibit-id="${linked.id}" data-exhibit-code="${linked.code}">Map</span></p><figure data-exhibit-code="${first.code}"></figure>`;
        await saveText(made.id, lessonId, html);
        await saveTriggers(made.id, lessonId, [
          { exhibitId: linked.id, timeSeconds: 10 },
        ]);
        const snapshot = await captureVersionSnapshot(prisma, made.id);
        const hash = await snapshotContentHash(prisma, snapshot, made.id);
        if (action === 'delete-draft') {
          for (const lesson of snapshot.course.lessons)
            for (const exhibit of lesson.exhibits) delete exhibit.id;
          expect(await snapshotContentHash(prisma, snapshot, made.id)).toBe(
            hash,
          );
        }
        const version = await prisma.courseVersion.create({
          data: {
            courseId: made.id,
            versionNo: 1,
            contentHash: hash,
            snapshotData: snapshot as never,
          },
        });
        await prisma.commerceCourse.update({
          where: { id: made.id },
          data: { liveVersionId: version.id, hasDraft: true },
        });
        await saveText(made.id, lessonId, '<p>Draft</p>');
        await saveTriggers(made.id, lessonId, []);
        await agent
          .delete(`${exhibitsUrl(made.id, lessonId)}/${linked.id}`)
          .expect(200);
        const replacement = await addExhibit(made.id, lessonId);
        expect(replacement.sortOrder).toBe(linked.sortOrder);
        await agent
          .post(`${base}/${action}`)
          .send({ versionId: version.id })
          .expect(200);
        expect(await listed(made.id, lessonId)).toMatchObject(
          [first, linked].map(({ id, code, sortOrder }) => ({
            id,
            code,
            sortOrder,
          })),
        );
        expect(
          await prisma.exhibitTrigger.findFirst({ where: { lessonId } }),
        ).toMatchObject({ exhibitId: linked.id });
        expect(await draftContentHash(prisma, made.id)).toBe(hash);
        const restored = await prisma.lessonLocalization.findFirstOrThrow({
          where: { lessonId, language: 'en-GB' },
        });
        expect(restored.textHtml).toBe(html);
        const { revision } = await prisma.commerceCourse.findUniqueOrThrow({
          where: { id: made.id },
        });
        const edit = (textHtml: string) =>
          agent
            .put(`${base}/lessons/${lessonId}/study`)
            .set('If-Match', `"r${revision}"`)
            .send({
              requestId: randomUUID(),
              language: 'en-GB',
              patch: { textHtml },
            });
        const denied: ErrorResponse = await edit(
          html.replace(linked.id, foreign.id),
        ).expect(400);
        expect(denied.body.error.code).toBe('EXHIBIT_NOT_IN_LESSON');
        await edit(restored.textHtml + '<p>Edited</p>').expect(200);
      },
    );

    it('rolls back conflicting lesson or course identities without granting package HTML authority over exhibit IDs', async () => {
      const { course: made, lessons } = await course(2);
      const other = await course();
      const lessonId = lessons[0].id;
      const linked = await addExhibit(made.id, lessonId);
      const wrong = await addExhibit(made.id, lessonId);
      const neighbour = await addExhibit(made.id, lessons[1].id);
      const foreign = await addExhibit(other.course.id, other.lessons[0].id);
      await saveText(made.id, lessonId, card(linked));
      const snapshot = await captureVersionSnapshot(prisma, made.id);
      for (const lesson of snapshot.course.lessons)
        for (const exhibit of lesson.exhibits) delete exhibit.id;
      const loc = snapshot.course.lessons[0].localizations[0];
      for (const [index, conflict] of [wrong, neighbour, foreign].entries()) {
        loc.textHtml = card({ ...linked, id: conflict.id });
        const version = await prisma.courseVersion.create({
          data: {
            courseId: made.id,
            versionNo: index + 1,
            snapshotData: snapshot as never,
          },
        });
        const response: ErrorResponse = await agent
          .post(`/api/backoffice/courses/${made.id}/restore`)
          .send({ versionId: version.id })
          .expect(409);
        expect(response.body.error.code).toBe('EXHIBIT_NOT_IN_LESSON');
        expect(await listed(made.id, lessonId)).toMatchObject([linked, wrong]);
      }
      const inventedId = randomUUID();
      loc.textHtml = card({ ...linked, id: inventedId });
      snapshot.course.lessons[0].exhibits[0].id = inventedId;
      await prisma.$transaction((tx) =>
        applyVersionSnapshotInTx(tx, made.id, snapshot),
      );
      expect(
        await prisma.exhibit.findUnique({ where: { id: inventedId } }),
      ).toBeNull();
    });

    it('compacts positions after each deletion and appends after the surviving image, preserving references and manual order', async () => {
      const { course: made, lessons } = await course(2);
      const lesson = lessons[0].id;
      const path = exhibitsUrl(made.id, lesson);
      const other = await addExhibit(made.id, lessons[1].id);
      const image = await prisma.courseMediaAsset.create({
        data: {
          courseId: made.id,
          kind: 'IMAGE',
          originalName: 'image-7.png',
          mimeType: 'image/png',
          extension: 'png',
          size: 10,
          storageKey: 'e2e/' + made.id + '/image-7.png',
        },
      });
      const initial: ExhibitRow[] = [];
      for (let i = 1; i <= 7; i++) {
        initial.push(
          await addExhibit(
            made.id,
            lesson,
            i === 7 ? { mediaAssetId: image.id } : {},
          ),
        );
      }
      const [one, two, three, four, five, six, seven] = initial;
      await saveText(
        made.id,
        lesson,
        '<h1>Topic</h1><p>Body</p>' + card(seven),
      );
      await saveTriggers(made.id, lesson, [
        { exhibitId: seven.id, timeSeconds: 10 },
      ]);
      const expectOrder = async (rows: ExhibitRow[]) => {
        const expected = rows.map(({ id, code }, index) => ({
          id,
          code,
          sortOrder: index + 1,
        }));
        const persisted = await prisma.exhibit.findMany({
          where: { lessonId: lesson },
          orderBy: { sortOrder: 'asc' },
          select: { id: true, code: true, sortOrder: true },
        });
        expect(persisted).toEqual(expected);
        expect(await listed(made.id, lesson)).toMatchObject(expected);
      };
      await expectOrder(initial);
      await agent.delete(path + '/' + five.id).expect(200);
      await expectOrder([one, two, three, four, six, seven]);
      await agent.delete(path + '/' + six.id).expect(200);
      await expectOrder([one, two, three, four, seven]);
      const eight = await addExhibit(made.id, lesson);
      const nine = await addExhibit(made.id, lesson);
      expect([eight.sortOrder, nine.sortOrder]).toEqual([6, 7]);
      await expectOrder([one, two, three, four, seven, eight, nine]);
      const shuffled = [seven, two, three, four, one, eight, nine];
      await agent
        .put(path + '/order')
        .send({ exhibitIds: shuffled.map((row) => row.id) })
        .expect(200);
      await agent.delete(path + '/' + one.id).expect(200);
      const ten = await addExhibit(made.id, lesson);
      await expectOrder([seven, two, three, four, eight, nine, ten]);
      expect(await listed(made.id, lessons[1].id)).toMatchObject([other]);
      const retained = await prisma.exhibit.findUniqueOrThrow({
        where: { id: seven.id },
        include: { media: true },
      });
      expect(retained).toMatchObject({
        courseId: made.id,
        lessonId: lesson,
        code: seven.code,
        mediaAssetId: image.id,
        thumbnailAssetId: image.id,
        media: { originalName: 'image-7.png', storageKey: image.storageKey },
      });
      const error = await deleteInUse(made.id, lesson, seven.id);
      expect(error.message).toContain('Video');
      expect(error.message).toContain('Text');
      await expectOrder([seven, two, three, four, eight, nine, ten]);
    });

    it('publishes surviving exhibits and stable bilingual learning points without exposing subsequent draft order', async () => {
      const { course: made, lessons } = await course(2);
      const [firstLesson, secondLesson] = lessons;
      const base = '/api/backoffice/courses/' + made.id;
      const path = exhibitsUrl(made.id, firstLesson.id);
      const asset = await prisma.courseMediaAsset.create({
        data: {
          courseId: made.id, kind: 'IMAGE', originalName: 'fixture.png',
          mimeType: 'image/png', extension: 'png', size: 10,
          storageKey: 'e2e/' + made.id + '/fixture.png',
        },
      });
      const category = await prisma.courseCatalogueEntry.create({
        data: { name: 'Text exhibits ' + made.id },
      });
      await prisma.commerceCourse.update({
        where: { id: made.id },
        data: {
          categoryId: category.id, coverAssetId: asset.id,
          learningMode: 'TEXT_ONLY', learningLanguages: ['en-GB', 'zh-CN'],
        },
      });
      await prisma.courseLocalization.update({
        where: { courseId_language: { courseId: made.id, language: 'en-GB' } },
        data: {
          shortDescription: 'Short description', overview: 'Course overview',
          whatYouLearn: ['A', 'B', 'C', 'D'], provides: ['A', 'B', 'C', 'D'],
        },
      });
      const add = (lessonId: string, label: string) =>
        addExhibit(made.id, lessonId, {
          mediaAssetId: asset.id,
          localized: {
            'en-GB': { title: label, description: 'Exhibit ' + label },
            'zh-CN': { title: '展品 ' + label, description: '样例 ' + label },
          },
        });
      const exhibits: ExhibitRow[] = [];
      for (const label of 'ABCDEFG') exhibits.push(await add(firstLesson.id, label));
      const [, , , , e, f, g] = exhibits;
      const other = await add(secondLesson.id, 'Z');

      const readPoints = async () =>
        prisma.learningPoint.findMany({
          where: { lessonId: { in: lessons.map(({ id }) => id) }, source: 'TEXT' },
          orderBy: [{ lessonId: 'asc' }, { language: 'asc' }, { code: 'asc' }],
          select: { id: true, code: true, title: true, lessonId: true, language: true },
        });
      const save = async (lessonId: string, language: string, textHtml: string) => {
        const { revision } = await prisma.commerceCourse.findUniqueOrThrow({
          where: { id: made.id }, select: { revision: true },
        });
        await agent.put(base + '/lessons/' + lessonId + '/study')
          .set('If-Match', '"r' + revision + '"')
          .send({ requestId: randomUUID(), language, patch: { textHtml } })
          .expect(200);
      };
      const ref = (caption: string) => '<p><span data-exhibit-id="' + g.id + '">' + caption + '</span></p>';
      const en = '<h1><b>Intro</b><i>duction</i></h1>' + ref('Map') +
        '<h2>Detail</h2><p>English body.</p><h1>Conclusion</h1><p>Last.</p>';
      await save(firstLesson.id, 'en-GB', en);
      await save(firstLesson.id, 'zh-CN', '<h1>引言</h1>' + ref('地图') + '<p>中文正文。</p><h1>结论</h1><p>结束。</p>');
      await save(secondLesson.id, 'en-GB', '<h1>Second lesson topic</h1><p>Second lesson body.</p>');
      await save(secondLesson.id, 'zh-CN', '<h1>第二课主题</h1><p>第二课正文。</p>');
      for (const lesson of lessons) {
        await prisma.lessonLocalization.update({
          where: { lessonId_language: { lessonId: lesson.id, language: 'en-GB' } },
          data: { description: 'Lesson description' },
        });
        await prisma.recommendedReading.create({
          data: { lessonId: lesson.id, language: 'en-GB', type: 'BOOK', title: 'Reading', author: 'Author', whyRecommended: 'Related', sortOrder: 0 },
        });
      }
      const lpBefore = await readPoints();
      expect(lpBefore).toHaveLength(6);
      const saved = await prisma.lessonLocalization.findUniqueOrThrow({
        where: { lessonId_language: { lessonId: firstLesson.id, language: 'en-GB' } },
      });
      const stored = saved.textHtml!;
      const boundary = stored.indexOf('<h1 data-lp="T2">');
      expect(boundary).toBeGreaterThan(0);
      await save(firstLesson.id, 'en-GB', stored.slice(boundary) + stored.slice(0, boundary));
      expect(await readPoints()).toEqual(lpBefore);
      const reordered = await prisma.learningPoint.findMany({
        where: { lessonId: firstLesson.id, language: 'en-GB', source: 'TEXT' },
        orderBy: { sortOrder: 'asc' },
        select: { code: true },
      });
      expect(reordered.map(({ code }) => code)).toEqual(['T2', 'T1']);
      await save(firstLesson.id, 'en-GB', stored);

      await agent.delete(path + '/' + e.id).expect(200);
      await agent.delete(path + '/' + f.id).expect(200);
      const h = await add(firstLesson.id, 'H');
      const i = await add(firstLesson.id, 'I');
      const expected = [...exhibits.slice(0, 4), g, h, i].map(({ code, id }, index) =>
        ({ id, code, sortOrder: index + 1 }));
      const rows = await prisma.$queryRaw<ExhibitRow[]>`
        SELECT id, code, "sortOrder" FROM "Exhibit"
        WHERE "lessonId" = ${firstLesson.id} ORDER BY "sortOrder"`;
      expect(rows).toEqual(expected);
      expect(await listed(made.id, secondLesson.id)).toMatchObject([other]);
      await deleteInUse(made.id, firstLesson.id, g.id);

      await agent.post(base + '/publish').send({ notifyLearners: false }).expect(200);
      const portal = app.get(PortalProjectionService);
      expect(await portal.getCourseById(made.id)).toBeNull();
      await agent.post(base + '/live-status').send({ status: 'ONLINE', reason: 'Fixture' }).expect(200);
      const live = (await portal.getCourseById(made.id))!;
      const [first, second] = live.sections[0].lessons;
      for (const [locale, title, labels] of [
        ['en-GB', 'Introduction', [...'ABCDGHI']],
        ['zh-CN', '引言', [...'ABCDGHI'].map((label) => '展品 ' + label)],
      ] as const) {
        const published = first.mediaByLanguage[locale];
        expect(published.resources.exhibits.map(({ title }) => title)).toEqual(labels);
        const point = published.contents[0] as { title: string; html: string; nodes: Array<{ id: string }> };
        expect(point.title).toBe(title);
        expect(point.nodes).toEqual([published.resources.exhibits[4]]);
        expect(point.html).toContain('data-exhibit-card="' + point.nodes[0].id + '"');
      }
      expect(second.mediaByLanguage['en-GB'].contents[0]).toMatchObject({ title: 'Second lesson topic' });
      expect(second.mediaByLanguage['en-GB'].resources.exhibits.map(({ code }) => code)).toEqual([other.code]);
      await agent.put(path + '/order').send({ exhibitIds: expected.map(({ id }) => id).reverse() }).expect(200);
      expect(await listed(made.id, firstLesson.id)).toMatchObject(expected.toReversed().map((row, index) => ({ ...row, sortOrder: index + 1 })));
      expect(await portal.getCourseById(made.id)).toEqual(live);
      expect(await readPoints()).toEqual(lpBefore);
    });


    it('publishes bilingual exhibit order and isolates competing draft reorders', async () => {
      const { course: made, lessons: [first, second] } = await course(2);
      const base = '/api/backoffice/courses/' + made.id;
      const path = exhibitsUrl(made.id, first.id);
      const asset = await prisma.courseMediaAsset.create({
        data: {
          courseId: made.id, kind: 'IMAGE', originalName: 'fixture.png',
          mimeType: 'image/png', extension: 'png', size: 10,
          storageKey: 'e2e/' + made.id + '/fixture.png',
        },
      });
      const category = await prisma.courseCatalogueEntry.create({
        data: { name: 'Text exhibits ' + made.id },
      });
      try {
        await prisma.commerceCourse.update({
          where: { id: made.id },
          data: {
            categoryId: category.id, coverAssetId: asset.id,
            learningMode: 'TEXT_ONLY', learningLanguages: ['en-GB', 'zh-CN'],
          },
        });
        await prisma.courseLocalization.update({
          where: { courseId_language: { courseId: made.id, language: 'en-GB' } },
          data: {
            shortDescription: 'Short description', overview: 'Course overview',
            whatYouLearn: ['A', 'B', 'C', 'D'], provides: ['A', 'B', 'C', 'D'],
          },
        });

        const add = (lessonId: string) => addExhibit(made.id, lessonId, {
          mediaAssetId: asset.id,
          localized: {
            'en-GB': { title: 'Map', description: 'A map' },
            'zh-CN': { title: '地图', description: '样例' },
          },
        });
        const initial: ExhibitRow[] = [];
        for (let index = 0; index < 7; index++) initial.push(await add(first.id));
        const [one, two, three, four, five, six, seven] = initial;
        const other = await add(second.id);

        for (const lesson of [first, second]) {
          for (const [language, title, body] of [
            ['en-GB', 'Introduction', 'English body.'],
            ['zh-CN', '引言', '中文正文。'],
          ]) {
            const html = '<h1>' + title + '</h1><p>' + body + '</p>'
              + (lesson.id === first.id ? '<figure data-exhibit-id="' + seven.id + '"></figure>' : '');
            await agent.put(base + '/lessons/' + lesson.id)
              .send({ language, description: body, textHtml: html })
              .expect(200);
          }
          await prisma.recommendedReading.create({
            data: { lessonId: lesson.id, language: 'en-GB', type: 'BOOK', title: 'Reading',
              author: 'Author', whyRecommended: 'Related', sortOrder: 0 },
          });
        }
        await agent.delete(path + '/' + five.id).expect(200);
        await agent.delete(path + '/' + six.id).expect(200);
        const eight = await add(first.id);
        const nine = await add(first.id);
        const expected = [one, two, three, four, seven, eight, nine];
        expect(await listed(made.id, first.id)).toMatchObject(
          expected.map(({ id, code }, index) => ({ id, code, sortOrder: index + 1 })),
        );
        await deleteInUse(made.id, first.id, seven.id);

        await agent.post(base + '/publish').send({ notifyLearners: false }).expect(200);
        await agent.post(base + '/live-status').send({ status: 'ONLINE', reason: 'Fixture' }).expect(200);
        const portal = app.get(PortalProjectionService);
        const live = (await portal.getCourseById(made.id))!;
        const [published, neighbour] = live.sections[0].lessons;
        for (const [language, title] of [['en-GB', 'Introduction'], ['zh-CN', '引言']]) {
          const { resources, contents } = published.mediaByLanguage[language];
          expect(resources.exhibits.map(({ code }) => code)).toEqual(expected.map(({ code }) => code));
          expect(contents[0]).toMatchObject({
            title,
            nodes: [resources.exhibits[4]],
            html: expect.stringContaining('data-exhibit-card="' + resources.exhibits[4].id + '"'),
          });
        }
        expect(neighbour.mediaByLanguage['en-GB'].resources.exhibits.map(({ code }) => code))
          .toEqual([other.code]);

        const unaffectedIds = [one, two, three, four, other].map(({ id }) => id);
        const versions = () => prisma.$queryRaw<Array<{ id: string; xmin: string }>>`
          SELECT id, xmin::text AS xmin FROM "Exhibit"
          WHERE id = ANY(${unaffectedIds}::text[]) ORDER BY id`;
        const unchanged = await versions();
        expect(unchanged).toHaveLength(unaffectedIds.length);
        const readRevision = () => prisma.commerceCourse.findUniqueOrThrow({
          where: { id: made.id }, select: { revision: true, liveVersionId: true },
        });
        const before = await readRevision();
        const prefix = [one, two, three, four];
        const orders = [[...prefix, nine, seven, eight], [...prefix, eight, nine, seven]];
        const results = await Promise.all(orders.map((order) =>
          agent.put(path + '/order')
            .set('If-Match', '"r' + before.revision + '"')
            .send({ exhibitIds: order.map(({ id }) => id) }),
        ));
        expect(results.map(({ status }) => status).sort()).toEqual([200, 409]);
        expect(results.find(({ status }) => status === 409)?.body.error.code).toBe('COURSE_STALE');
        const winner = orders[results.findIndex(({ status }) => status === 200)];
        expect(await prisma.exhibit.findMany({
          where: { lessonId: first.id }, orderBy: { sortOrder: 'asc' },
          select: { id: true, code: true, sortOrder: true },
        })).toEqual(winner.map(({ id, code }, index) => ({ id, code, sortOrder: index + 1 })));
        expect(await versions()).toEqual(unchanged);
        expect(await readRevision()).toEqual({ ...before, revision: before.revision + 1 });
        expect(await portal.getCourseById(made.id)).toEqual(live);
      } finally {
        await prisma.commerceCourse.update({ where: { id: made.id }, data: { categoryId: null } });
        await prisma.courseCatalogueEntry.delete({ where: { id: category.id } });
      }
    });

    it('repairs historical gaps and tied positions in detail order without replacing imported IDs', async () => {
      const { course: made, lessons } = await course();
      const lessonId = lessons[0].id;
      for (const [code, sortOrder] of [
        ['E103', 9],
        ['E0102', 5],
        ['E0101', 5],
      ] as const) {
        await prisma.exhibit.create({
          data: {
            lessonId,
            courseId: made.id,
            code,
            type: 'IMAGE',
            localized: {},
            sortOrder,
          },
        });
      }
      const original = await listed(made.id, lessonId);
      expect(original.map((row) => row.code)).toEqual([
        'E0101',
        'E0102',
        'E103',
      ]);
      const appended = await addExhibit(made.id, lessonId);
      expect(appended.sortOrder).toBe(4);
      expect(
        await prisma.exhibit.findMany({
          where: { lessonId },
          orderBy: { sortOrder: 'asc' },
          select: { id: true, code: true, sortOrder: true },
        }),
      ).toEqual(
        [...original, appended].map(({ id, code }, index) => ({
          id,
          code,
          sortOrder: index + 1,
        })),
      );
    });

    it('rejects deletion of a legacy exhibit referenced by a trigger in a different course', async () => {
      const { course: owner, lessons: [lesson] } = await course();
      const { course: unrelated, lessons: [otherLesson] } = await course();
      const entry = await addExhibit(owner.id, lesson.id);
      const trigger = await prisma.exhibitTrigger.create({
        data: { lessonId: otherLesson.id, language: 'en-GB', exhibitId: entry.id, timeSeconds: 10 },
      });
      const revisions = () => prisma.commerceCourse.findMany({
        where: { id: { in: [owner.id, unrelated.id] } },
        orderBy: { id: 'asc' },
        select: { id: true, revision: true },
      });
      const before = await revisions();
      const response: ErrorResponse = await agent
        .delete(exhibitsUrl(owner.id, lesson.id) + '/' + entry.id);
      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe('EXHIBIT_IN_USE');
      expect(JSON.stringify(response.body.error)).not.toContain(otherLesson.id);
      expect(await prisma.exhibitTrigger.findUnique({ where: { id: trigger.id } })).toEqual(trigger);
      expect(await listed(owner.id, lesson.id)).toMatchObject([entry]);
      expect(await revisions()).toEqual(before);
    });

    it('deletes an exhibit that nothing uses', async () => {
      const { course: made, lessons, exhibit } = await inLessonTwo();
      const response: SuccessResponse<{ deleted: boolean }> = await agent
        .delete(`${exhibitsUrl(made.id, lessons[1].id)}/${exhibit.id}`)
        .expect(200);
      expect(response.body.data.deleted).toBe(true);
    });

    it('says which video trigger row uses it, counting the rows by time', async () => {
      const { course: made, lessons, exhibit, other } = await inLessonTwo();
      await saveTriggers(made.id, lessons[1].id, [
        { exhibitId: exhibit.id, timeSeconds: 30 },
        { exhibitId: other.id, timeSeconds: 10 },
      ]);
      const error = await deleteInUse(made.id, lessons[1].id, exhibit.id);
      expect(error.message).toBe('Used in Video 2.2. Remove it there first.');
      expect(error.details).toEqual({
        usages: [{ kind: 'VIDEO', language: 'en-GB', position: '2.2' }],
      });
      expect(await listed(made.id, lessons[1].id)).toHaveLength(2);
    });

    it('says under which learning point of the text it is used', async () => {
      const { course: made, lessons, exhibit } = await inLessonTwo();
      await saveText(
        made.id,
        lessons[1].id,
        `<h1>One</h1><p>a</p><h1>Two</h1><p>b</p><h1>Three</h1>${card(exhibit)}<p>c</p>`,
      );
      const error = await deleteInUse(made.id, lessons[1].id, exhibit.id);
      expect(error.message).toBe('Used in Text 2.3. Remove it there first.');
      expect(error.details).toEqual({
        usages: [{ kind: 'TEXT', language: 'en-GB', position: '2.3' }],
      });
    });

    it('says only the lesson when the card is before the first heading', async () => {
      const { course: made, lessons, exhibit } = await inLessonTwo();
      await saveText(
        made.id,
        lessons[1].id,
        `${card(exhibit)}<h1>One</h1><p>a</p>`,
      );
      const error = await deleteInUse(made.id, lessons[1].id, exhibit.id);
      expect(error.message).toBe('Used in Text 2. Remove it there first.');
    });

    it('names the video and the text place together', async () => {
      const { course: made, lessons, exhibit } = await inLessonTwo();
      await saveTriggers(made.id, lessons[1].id, [
        { exhibitId: exhibit.id, timeSeconds: 5 },
      ]);
      await saveText(
        made.id,
        lessons[1].id,
        `<h1>One</h1>${card(exhibit)}<p>a</p>`,
      );
      const error = await deleteInUse(made.id, lessons[1].id, exhibit.id);
      expect(error.message).toBe(
        'Used in Video 2.1, Text 2.1. Remove it there first.',
      );
    });

    it('can be deleted once the places are cleared', async () => {
      const { course: made, lessons, exhibit } = await inLessonTwo();
      await saveTriggers(made.id, lessons[1].id, [
        { exhibitId: exhibit.id, timeSeconds: 5 },
      ]);
      await deleteInUse(made.id, lessons[1].id, exhibit.id);
      await saveTriggers(made.id, lessons[1].id, []);
      await agent
        .delete(`${exhibitsUrl(made.id, lessons[1].id)}/${exhibit.id}`)
        .expect(200);
    });
  });
});
