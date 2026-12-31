import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/common/app-setup';
import { PrismaService } from '../src/prisma/prisma.service';
import { signInAs } from './helpers/employee-session';

const isolated = process.env.COURSEWARE_PG_TEST === '1' ? test : test.skip;

isolated(
  'courseware draft, upload, live references, archived versions and snapshot restore',
  async () => {
    const db = new URL(process.env.DATABASE_URL!);
    if (
      !['127.0.0.1', 'localhost'].includes(db.hostname) ||
      db.port !== '55432'
    )
      throw new Error('Use the isolated PostgreSQL instance.');
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const app: INestApplication<App> = module.createNestApplication();
    configureApp(app);
    await app.init();
    try {
      const prisma = app.get(PrismaService);
      const employee = await signInAs(app);
      const category = await prisma.courseCatalogueEntry.create({
        data: { name: `Category ${randomUUID()}` },
      });
      const summary = ['States', 'Trajectories', 'Rates', 'Equilibria'];
      const course = await prisma.commerceCourse.create({
        data: {
          code: randomUUID(),
          slug: `courseware-${randomUUID()}`,
          learningMode: 'TEXT_ONLY',
          learningLanguages: ['en-GB'],
          categoryId: category.id,
          localizations: {
            create: ['en-GB', 'zh-CN'].map((language) => ({
              language,
              title: 'Modelling life',
              shortDescription: 'State spaces',
              overview: 'State spaces and trajectories',
              whatYouLearn: summary,
              provides: summary,
            })),
          },
        },
      });
      const lesson = await prisma.lesson.create({
        data: {
          courseId: course.id,
          code: 'L001',
          sortOrder: 1,
          localizations: {
            create: ['en-GB', 'zh-CN'].map((language) => ({
              language,
              title: 'Population models',
              description: 'Explore the model.',
              textHtml:
                '<h1>Populations</h1><p>Compare the two trajectories.</p>',
            })),
          },
        },
      });
      const cover = await prisma.courseMediaAsset.create({
        data: {
          courseId: course.id,
          kind: 'IMAGE',
          originalName: 'cover.png',
          mimeType: 'image/png',
          extension: 'png',
          size: 1,
          storageKey: `test/${course.id}/cover.png`,
        },
      });
      await prisma.recommendedReading.create({
        data: {
          lessonId: lesson.id,
          language: 'en-GB',
          type: 'BOOK',
          title: 'Population Dynamics',
          author: 'Teaching team',
          whyRecommended: 'Background on trajectories',
          sortOrder: 1,
        },
      });
      await prisma.commerceCourse.update({
        where: { id: course.id },
        data: { coverAssetId: cover.id },
      });
      const key = `st-slider-${randomUUID()}`;
      const project = `/api/portal/v1/courseware/${course.slug}/modeling-life-lesson-1`;
      const list = () =>
        request(app.getHttpServer())
          .get(project)
          .set('X-API-Key', process.env.AUTH_TOKEN ?? '');
      const draftUrl = `/api/backoffice/courses/${course.id}/lessons/${lesson.id}/courseware`;
      const courseUrl = `/api/backoffice/courses/${course.id}`;
      const html = Buffer.from('<!doctype html><p>Sharks and tuna</p>');
      const manifest = {
        title: 'Sharks and tuna',
        entry: 'index.html',
        protocol: 1,
        inputs: {
          initialSharks: {
            type: 'number',
            min: 5,
            max: 90,
            label: 'Initial sharks',
            meaning: 'Shark population at time zero',
          },
        },
      };
      const uploadRequest = (label: string, coursewareId: string) =>
        employee
          .post('/api/courseware')
          .field('coursewareId', coursewareId)
          .field('label', label)
          .field('manifest', JSON.stringify(manifest))
          .attach('file', html, 'test-courseware.html');
      const upload = async (label: string, coursewareId = key) => {
        const result = await uploadRequest(label, coursewareId).expect(201);
        expect(result.body).toMatchObject({ data: { coursewareId: key } });
        return (result.body as { data: { id: string } }).data.id;
      };
      const setLesson = (versionId: string) =>
        employee.put(draftUrl).send({
          portalLessonId: 'modeling-life-lesson-1',
          items: [
            {
              versionId,
              scope: 'lesson',
              recommend: true,
              guide: 'Compare two initial states.',
              inputs: { initialSharks: 60 },
            },
          ],
        });
      const versionInList = async (id: string) => {
        const response = await employee.get('/api/courseware').expect(200);
        const rows = (response.body as { data: { id: string }[] }).data;
        return rows.find((row) => row.id === id);
      };
      expect(
        (await uploadRequest('v1', 'invalid id').expect(400)).body,
      ).toMatchObject({
        error: {
          code: 'COURSEWARE_INVALID',
          message:
            'Use letters and digits in the courseware ID, with hyphens between words.',
        },
      });
      const v1 = await upload('v1', key.toUpperCase());
      expect((await uploadRequest('v1', key).expect(409)).body).toMatchObject({
        error: { code: 'COURSEWARE_VERSION_EXISTS' },
      });
      const preview = await employee
        .get(`/api/courseware/${v1}/preview-link`)
        .expect(200);
      const frame = (preview.body as { data: { url: string } }).data.url;
      await request(app.getHttpServer()).get(frame).expect(200);
      await request(app.getHttpServer())
        .get(frame.replace('/index.html', '/missing.js'))
        .expect(404);
      await request(app.getHttpServer())
        .get(frame.replace('/index.html', 'bad/index.html'))
        .expect(401);
      await setLesson(v1).expect(400);
      await employee.post(`/api/courseware/${v1}/publish`).expect(201);
      await setLesson(v1).expect(200);
      expect(
        (await employee.delete(`/api/courseware/${v1}`).expect(409)).body,
      ).toMatchObject({
        error: {
          code: 'COURSEWARE_IN_USE',
          details: { drafts: [{ id: lesson.id }], live: [] },
        },
      });
      await employee.post(`${courseUrl}/publish`).send({}).expect(200);

      const release = await prisma.courseVersion.findFirstOrThrow({
        where: { courseId: course.id, versionNo: 1 },
      });
      expect((await list().expect(200)).body).toMatchObject({
        success: true,
        data: [],
      });
      await employee
        .post(`${courseUrl}/live-status`)
        .send({ status: 'ONLINE', reason: 'E2E publishing' })
        .expect(200);
      const projected = await list().expect(200);
      const refs = (
        projected.body as {
          data: { id: string; versionId: string; inputs: unknown }[];
        }
      ).data;
      expect(refs).toEqual([
        expect.objectContaining({
          versionId: v1,
          inputs: { initialSharks: 60 },
        }),
      ]);
      const load = `${project}/${release.id}/${refs[0].id}/files/index.html`;
      const availability = load.replace('/files/index.html', '/availability');
      const portalAvailability = () =>
        request(app.getHttpServer())
          .get(availability)
          .set('X-API-Key', process.env.AUTH_TOKEN ?? '');
      await request(app.getHttpServer())
        .get(load)
        .set('X-API-Key', 'invalid')
        .expect(401);
      await request(app.getHttpServer())
        .get(load)
        .set('X-API-Key', process.env.AUTH_TOKEN ?? '')
        .expect(200)
        .expect('Content-Security-Policy', /sandbox allow-scripts/);
      await employee.post(`/api/courseware/${v1}/archive`).expect(201);
      await setLesson(v1).expect(400);
      await portalAvailability().expect(200);
      await employee.post(`/api/courseware/${v1}/unarchive`).expect(201);
      expect(await versionInList(v1)).toMatchObject({
        status: 'PUBLISHED',
        archivedAt: null,
      });
      await employee.post(`/api/courseware/${v1}/withdraw`).expect(409);
      const v2 = await upload('v2');
      await employee.post(`/api/courseware/${v2}/publish`).expect(201);
      await employee.post(`/api/courseware/${v2}/withdraw`).expect(201);
      await setLesson(v2).expect(400);
      await employee.post(`/api/courseware/${v2}/archive`).expect(201);
      await employee.post(`/api/courseware/${v2}/unarchive`).expect(201);
      expect(await versionInList(v2)).toMatchObject({
        status: 'WITHDRAWN',
        archivedAt: null,
      });
      await employee.post(`/api/courseware/${v2}/publish`).expect(201);
      await setLesson(v2).expect(200);
      await employee.delete(`/api/courseware/${v1}`).expect(409);
      await employee
        .post(`${courseUrl}/live-status`)
        .send({ status: 'OFFLINE', reason: 'Test offline references' })
        .expect(200);
      expect(
        (await employee.delete(`/api/courseware/${v1}`).expect(409)).body,
      ).toMatchObject({
        error: {
          code: 'COURSEWARE_IN_USE',
          details: {
            drafts: [],
            live: [{ id: lesson.id, liveStatus: 'OFFLINE' }],
          },
        },
      });
      await employee.post(`/api/courseware/${v1}/withdraw`).expect(201);
      await employee
        .post(`${courseUrl}/live-status`)
        .send({ status: 'ONLINE', reason: 'Test withdrawn reference' })
        .expect(409);
      await employee.post(`/api/courseware/${v1}/publish`).expect(201);
      await employee
        .post(`${courseUrl}/live-status`)
        .send({ status: 'ONLINE', reason: 'Test active references' })
        .expect(200);
      expect((await list()).body).toMatchObject({ data: [{ versionId: v1 }] });
      await employee.post(`${courseUrl}/publish`).send({}).expect(200);
      expect((await list()).body).toMatchObject({ data: [{ versionId: v2 }] });
      await request(app.getHttpServer())
        .get(load)
        .set('X-API-Key', process.env.AUTH_TOKEN ?? '')
        .expect(200);
      await employee
        .post(`${courseUrl}/restore`)
        .send({ versionId: release.id })
        .expect(200);
      expect((await employee.get(draftUrl).expect(200)).body).toMatchObject({
        data: { items: [{ versionId: v1 }] },
      });
      await employee.post(`${courseUrl}/publish`).send({}).expect(200);
      expect((await list()).body).toMatchObject({ data: [{ versionId: v1 }] });
      expect(
        (await employee.get(`/api/courseware/${v1}/usages`).expect(200)).body,
      ).toMatchObject({
        data: { drafts: [{ id: lesson.id }], live: [{ id: lesson.id }] },
      });
      await setLesson(v2).expect(200);
      await employee.post(`${courseUrl}/publish`).send({}).expect(200);
      await employee.post(`/api/courseware/${v1}/withdraw`).expect(201);
      expect((await portalAvailability().expect(410)).body).toMatchObject({
        error: { code: 'COURSEWARE_WITHDRAWN' },
      });
      await employee.delete(`/api/courseware/${v1}`).expect(200);
      expect(await versionInList(v1)).toBeUndefined();
      expect((await portalAvailability().expect(410)).body).toMatchObject({
        error: { code: 'COURSEWARE_DELETED' },
      });
      await request(app.getHttpServer())
        .get(load)
        .set('X-API-Key', process.env.AUTH_TOKEN ?? '')
        .expect(410);
      await employee
        .post(`${courseUrl}/restore`)
        .send({ versionId: release.id })
        .expect(200);
      expect((await employee.get(draftUrl).expect(200)).body).toMatchObject({
        data: { versions: [{ id: v1, status: 'DELETED' }] },
      });
      expect(
        (await employee.post(`${courseUrl}/publish`).send({}).expect(409)).body,
      ).toMatchObject({
        error: {
          code: 'COURSEWARE_REFERENCE_UNAVAILABLE',
          details: { references: [{ lessonId: lesson.id, versionId: v1 }] },
        },
      });
      await employee
        .put(draftUrl)
        .send({ portalLessonId: 'modeling-life-lesson-1', items: [] })
        .expect(200);
      await employee.post(`${courseUrl}/publish`).send({}).expect(200);

      const racingVersion = await upload('v3');
      await employee
        .post(`/api/courseware/${racingVersion}/publish`)
        .expect(201);
      const [save, remove] = await Promise.all([
        setLesson(racingVersion),
        employee.delete(`/api/courseware/${racingVersion}`),
      ]);
      expect([
        [200, 409],
        [400, 200],
      ]).toContainEqual([save.status, remove.status]);
    } finally {
      await app.close();
    }
  },
  15000,
);
