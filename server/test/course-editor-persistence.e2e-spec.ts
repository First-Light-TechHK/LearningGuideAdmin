import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import type TestAgent from 'supertest/lib/agent';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import {
  COMMERCE_CONFIG,
  commerceConfig,
} from '../src/commerce-courses/commerce.config';
import { configureApp } from '../src/common/app-setup';
import { PrismaService } from '../src/prisma/prisma.service';
import { CourseFixtures } from './helpers/course-fixture';
import type { ErrorResponse, SuccessResponse } from './helpers/http-response';

// Two black H.264 frames, no audio. Keep CI independent of video tools.
// ffmpeg -f lavfi -i color=c=black:s=16x16:r=1:d=2 -an -c:v libx264
//   -preset ultrafast -bsf:v filter_units=remove_types=6 -movflags +faststart tiny.mp4
const silentMp4 = Buffer.from(
  [
    'AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAMpbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAB9AA',
    'AQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    'AAAAAAAAAAAAAgAAAlN0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAB9AAAAAAAAAAAAAAAAAAAAAAAAEA',
    'AAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAABAAAAAQAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAfQ',
    'AAAAAAABAAAAAAHLbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAABAAAAAgABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUA',
    'AAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABdm1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYA',
    'AAAAAAAAAQAAAAx1cmwgAAAAAQAAATZzdGJsAAAAtnN0c2QAAAAAAAAAAQAAAKZhdmMxAAAAAAAAAAEAAAAAAAAAAAAA',
    'AAAAAAAAABAAEABIAAAASAAAAAAAAAABFUxhdmM2Mi4yOC4xMDAgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAALGF2Y0MB',
    'QsAK/+EAFWdCwAraewEQAAADABAAAAMAIPEiagEABGjOD8gAAAAQcGFzcAAAAAEAAAABAAAAFGJ0cnQAAAAAAAAAXAAA',
    'AAAAAAAYc3R0cwAAAAAAAAABAAAAAgAAQAAAAAAUc3RzcwAAAAAAAAABAAAAAQAAABxzdHNjAAAAAAAAAAEAAAABAAAA',
    'AgAAAAEAAAAcc3RzegAAAAAAAAAAAAAAAgAAAA4AAAAJAAAAFHN0Y28AAAAAAAAAAQAAA1kAAABidWR0YQAAAFptZXRh',
    'AAAAAAAAACFoZGxyAAAAAAAAAABtZGlyYXBwbAAAAAAAAAAAAAAAAC1pbHN0AAAAJal0b28AAAAdZGF0YQAAAAEAAAAA',
    'TGF2ZjYyLjEyLjEwMAAAAAhmcmVlAAAAH21kYXQAAAAKZYiEOiYoAAkC4AAAAAVBmiAUpQ==',
  ].join(''),
  'base64',
);

type CourseRead = {
  id: string;
  slug: string;
  code: string;
  revision: number;
  localizations: { language: string; overview: string | null }[];
  completeness: { issues: { field: string; language?: string }[] };
  lessons: {
    id: string;
    localizations: {
      language: string;
      videoAssetId: string | null;
      lessonVideoDurationSeconds: number | null;
    }[];
  }[];
};
type SegmentRead = {
  videoRevision: string;
  segments: { id: string; assetId: string; durationSeconds: number }[];
};

describe('Course editor persistence (HTTP and PostgreSQL)', () => {
  let app: INestApplication<App>;
  let fixtures: CourseFixtures;
  let agent: TestAgent;
  let root: string;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'course-editor-'));
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(COMMERCE_CONFIG)
      .useFactory({
        inject: [ConfigService],
        factory: (config: ConfigService) => ({
          ...commerceConfig(config),
          mediaBucket: undefined,
          stagingBucket: undefined,
          mediaRoot: join(root, 'media'),
          packageStagingRoot: join(root, 'staging'),
        }),
      })
      .compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
    fixtures = new CourseFixtures(app, app.get(PrismaService));
    agent = await fixtures.admin();
  });

  afterAll(async () => {
    try {
      await fixtures?.removeCourses();
    } finally {
      await app?.close();
      if (root) await rm(root, { recursive: true, force: true });
    }
  });

  async function createCourse() {
    const { id } = await fixtures.createCourse(agent, {
      titles: { 'en-GB': 'Modelling life', 'zh-CN': '生命建模' },
      learningMode: 'VIDEO_AND_TEXT',
      learningLanguages: ['en-GB', 'zh-CN'],
      defaultContentLanguage: 'en-GB',
    });
    return { id, path: '/api/backoffice/courses/' + id };
  }

  it('lets only one editor claim a Course ID, rolls the loser back and keeps earlier IDs with their owner', async () => {
    const courses = [await createCourse(), await createCourse()];
    const read = async (index: number) => {
      const res: SuccessResponse<CourseRead> = await agent
        .get(courses[index].path)
        .expect(200);
      return res.body.data;
    };
    const before = [await read(0), await read(1)];
    const rename = (index: number, code: string, revision = 0) =>
      agent
        .put(courses[index].path + '/information')
        .set('If-Match', `"r${revision}"`)
        .send({
          code,
          localizations: { 'en-GB': { overview: 'Updated with ID' } },
        });
    const shared = 'SCI-' + before[0].id.toUpperCase();
    const results = await Promise.all([
      rename(0, shared),
      rename(1, ' ' + shared.toLowerCase() + ' '),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const winner = results.findIndex((r) => r.status === 200);
    const loser = 1 - winner;
    expect((results[loser].body as ErrorResponse['body']).error).toMatchObject({
      code: 'COURSE_CODE_DUPLICATE',
      details: { field: 'code' },
    });
    expect(await read(loser)).toMatchObject({
      code: before[loser].code,
      revision: 0,
      localizations: before[loser].localizations,
    });
    expect(await read(winner)).toMatchObject({
      id: before[winner].id,
      code: shared,
      slug: before[winner].slug,
      revision: 1,
    });
    const activity = await app
      .get(PrismaService)
      .courseAuthoringActivity.findMany({
        where: {
          courseId: { in: before.map((c) => c.id) },
          action: 'CHANGE_COURSE_CODE',
        },
      });
    expect(activity).toMatchObject([
      {
        courseId: before[winner].id,
        detail: { from: before[winner].code, to: shared },
      },
    ]);
    await rename(loser, before[winner].code).expect(409);
    await rename(loser, '  ').expect(400);
    await rename(winner, 'STALE-ID').expect(409);
    await rename(winner, before[winner].code, 1).expect(200);
    expect(await read(winner)).toMatchObject({
      code: before[winner].code,
      revision: 2,
    });
    await rename(loser, shared).expect(409);
  });

  it('round-trips both overviews, then rejects an over-limit language without changing the other', async () => {
    const { path } = await createCourse();
    const save = (en: string, zh: string) =>
      agent.put(path + '/information').send({
        localizations: { 'en-GB': { overview: en }, 'zh-CN': { overview: zh } },
      });
    const readBack = async (en: string, zh: string) => {
      const read: SuccessResponse<CourseRead> = await agent
        .get(path)
        .expect(200);
      expect(read.body.data.localizations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ language: 'en-GB', overview: en }),
          expect.objectContaining({ language: 'zh-CN', overview: zh }),
        ]),
      );
      expect(
        read.body.data.completeness.issues.filter(
          (issue) => issue.field === 'overview',
        ),
      ).toEqual([]);
    };
    await save('a'.repeat(727), '文'.repeat(218)).expect(200);
    await readBack('a'.repeat(727), '文'.repeat(218));
    const english = 'a'.repeat(999) + '🌍';
    const chinese = '文'.repeat(1000);
    await save(english, chinese).expect(200);
    await readBack(english, chinese);
    for (const language of ['en-GB', 'zh-CN']) {
      const failure: ErrorResponse = await save(
        language === 'en-GB' ? english + 'x' : 'changed',
        language === 'zh-CN' ? chinese + '文' : '已更改',
      ).expect(400);
      expect(failure.body.error).toMatchObject({
        code: 'COURSE_OVERVIEW_TOO_LONG',
        details: {
          field: 'localizations.' + language + '.overview',
          language,
          actual: 1001,
          limit: 1000,
          excess: 1,
        },
      });
      expect(failure.get('x-request-id')).toMatch(/^[a-f0-9-]{36}$/i);
      await readBack(english, chinese);
    }
  });

  it('rejects a stale first lesson from the same user after saving course information, then creates exactly one with the fresh revision', async () => {
    const { id } = await fixtures.createCourse(agent, {
      title: 'First text lesson',
      learningMode: 'TEXT_ONLY',
      learningLanguages: ['en-GB'],
      defaultContentLanguage: 'en-GB',
    });
    const path = '/api/backoffice/courses/' + id;
    const session: SuccessResponse<{ employee: { employeeId: string } }> =
      await agent.get('/api/session').expect(200);
    const initial: SuccessResponse<CourseRead> = await agent
      .get(path)
      .expect(200);
    expect(initial.get('etag')).toBe('"r0"');
    expect(initial.body.data.lessons).toEqual([]);
    const saved: SuccessResponse<CourseRead> = await agent
      .put(path + '/information')
      .set('If-Match', '"r0"')
      .send({
        localizations: {
          'en-GB': { overview: 'Saved before adding the first lesson' },
        },
      })
      .expect(200);
    expect(saved.get('etag')).toBe('"r1"');
    expect(saved.body.data.revision).toBe(1);
    const create = (etag: string) =>
      agent
        .post(path + '/lessons')
        .set('If-Match', etag)
        .send({ title: 'Introduction' });
    const stale: ErrorResponse = await create('"r0"').expect(409);
    expect(stale.body.error).toMatchObject({
      code: 'COURSE_STALE',
      details: {
        revision: 1,
        updatedBy: session.body.data.employee.employeeId,
        updatedByName: 'e2e-admin',
      },
    });
    expect(stale.get('x-request-id')).toMatch(/^[a-f0-9-]{36}$/i);
    const refreshed: SuccessResponse<CourseRead> = await agent
      .get(path)
      .expect(200);
    expect(refreshed.get('etag')).toBe('"r1"');
    expect(refreshed.body.data.lessons).toEqual([]);
    const created: SuccessResponse<CourseRead> =
      await create('"r1"').expect(201);
    expect(created.get('etag')).toBe('"r2"');
    expect(created.body.data.lessons).toHaveLength(1);
    const final: SuccessResponse<CourseRead> = await agent
      .get(path)
      .expect(200);
    expect(final.body.data.revision).toBe(2);
    expect(final.body.data.lessons).toEqual([
      expect.objectContaining({
        id: created.body.data.lessons[0].id,
        code: 'L001',
      }),
    ]);
  });

  it('keeps live credits across status changes and removes only explicitly cleared credits on republish', async () => {
    const { id } = await fixtures.createCourse(agent, {
      titles: { 'en-GB': 'Course credits', 'zh-CN': '课程署名' },
      learningMode: 'TEXT_ONLY',
      learningLanguages: ['en-GB', 'zh-CN'],
    });
    const path = '/api/backoffice/courses/' + id;
    const portal = '/api/portal/v1/courses/' + id;
    const publish = async () => {
      const response: SuccessResponse<{ versionId: string }> = await agent
        .post(path + '/publish')
        .send({ notifyLearners: false })
        .expect(200);
      return response.body.data.versionId;
    };
    const setStatus = (status: 'ONLINE' | 'OFFLINE') =>
      agent
        .post(path + '/live-status')
        .send({ status, reason: 'Verify credits' })
        .expect(200);
    const readLive = async (versionId: string) => {
      const response: SuccessResponse<{
        publishedVersionId: string;
        detailByLanguage: Record<
          string,
          { licensor?: string; professorName?: string }
        >;
      }> = await agent.get(portal).expect(200);
      expect(response.body.data.publishedVersionId).toBe(versionId);
      return response.body.data.detailByLanguage;
    };
    const checkList = async (versionId: string) => {
      const response: SuccessResponse<{
        courses: { id: string; publishedVersionId: string }[];
      }> = await agent
        .get('/api/portal/v1/courses?snapshot=1&limit=200')
        .expect(200);
      expect(response.body.data.courses).toContainEqual(
        expect.objectContaining({ id, publishedVersionId: versionId }),
      );
    };

    // No waiver of publication rules. Fill an actual bilingual, text-only course.
    const category = await app
      .get(PrismaService)
      .courseCatalogueEntry.findFirstOrThrow({
        where: { name: 'Science', status: 'ACTIVE' },
      });
    const items = ['1', '2', '3', '4'];
    const info = {
      shortDescription: 'Short',
      overview: 'Overview',
      whatYouLearn: items,
      provides: items,
    };
    const en = { licensor: 'Institute', professorName: 'Dr Jones' };
    const zh = { licensor: '研究所', professorName: '张老师' };
    await agent
      .put(path + '/information')
      .send({
        categoryId: category.id,
        localizations: {
          'en-GB': { ...info, ...en },
          'zh-CN': { ...info, ...zh },
        },
      })
      .expect(200);
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+sKXYAAAAASUVORK5CYII=',
      'base64',
    );
    await agent
      .post(path + '/cover')
      .attach('file', png, 'cover.png')
      .expect(201);
    const lesson = await fixtures.createLesson(agent, id);
    const lessonPath = path + '/lessons/' + lesson.id;
    for (const language of ['en-GB', 'zh-CN']) {
      await agent
        .put(lessonPath)
        .send({
          language,
          title: language,
          description: language,
          textHtml: '<h1>Topic</h1><p>Content</p>',
        })
        .expect(200);
    }
    await agent
      .put(lessonPath + '/readings')
      .send({
        language: 'en-GB',
        readings: [
          {
            type: 'BOOK',
            title: 'Book',
            author: 'Writer',
            whyRecommended: 'More context',
          },
        ],
      })
      .expect(200);
    const first = await publish();
    await setStatus('ONLINE');
    await checkList(first);
    const original = await readLive(first);
    expect(original['en-GB']).toMatchObject(en);
    expect(original['zh-CN']).toMatchObject(zh);

    await agent
      .put(path + '/information')
      .send({
        localizations: {
          'en-GB': { licensor: null },
          'zh-CN': { professorName: '' },
        },
      })
      .expect(200);
    const draft: SuccessResponse<CourseRead> = await agent
      .get(path)
      .expect(200);
    expect(draft.body.data.localizations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          language: 'en-GB',
          licensor: null,
          professorName: en.professorName,
        }),
        expect.objectContaining({
          language: 'zh-CN',
          licensor: zh.licensor,
          professorName: null,
        }),
      ]),
    );
    expect(await readLive(first)).toEqual(original);
    await setStatus('OFFLINE');
    await agent.get(portal).expect(404);
    await setStatus('ONLINE');
    expect(await readLive(first)).toEqual(original);

    const second = await publish();
    expect(second).not.toBe(first);
    await checkList(second);
    const latest = await readLive(second);
    expect(latest['en-GB']).not.toHaveProperty('licensor');
    expect(latest['en-GB']).toHaveProperty('professorName', en.professorName);
    expect(latest['zh-CN']).not.toHaveProperty('professorName');
    expect(latest['zh-CN']).toHaveProperty('licensor', zh.licensor);
    await setStatus('OFFLINE');
    await setStatus('ONLINE');
    expect(await readLive(second)).toEqual(latest);
  });

  it('pauses only upload sessions, drains existing handles and never confirms an unknown cancellation', async () => {
    const { path } = await createCourse();
    const input = { fileName: 'session.mp4', bytesTotal: silentMp4.length };
    const create = () => agent.post(path + '/media/session').send(input);
    const previous = process.env.ADMIN_MEDIA_UPLOAD_MODE;
    try {
      delete process.env.ADMIN_MEDIA_UPLOAD_MODE;
      const initial: SuccessResponse<{ sessionId: string }> =
        await create().expect(200);
      const url = path + '/media/sessions/' + initial.body.data.sessionId;
      const put = () =>
        agent
          .put(url + '/chunk?index=0')
          .attach('chunk', silentMp4, 'chunk.bin');
      process.env.ADMIN_MEDIA_UPLOAD_MODE = 'maintenance';
      for (const request of [
        create,
        () => agent.get(url),
        put,
        () => agent.post(url + '/complete'),
        () => agent.delete(url),
      ]) {
        const res: ErrorResponse = await request().expect(503);
        expect(res.body.error.code).toBe('UPLOAD_MAINTENANCE');
      }
      await agent.get(path).expect(200);
      process.env.ADMIN_MEDIA_UPLOAD_MODE = 'invalid';
      await create().expect(503);
      process.env.ADMIN_MEDIA_UPLOAD_MODE = 'drain';
      await create().expect(503);
      const unchanged: SuccessResponse<{ bytesReceived: number }> = await agent
        .get(url)
        .expect(200);
      expect(unchanged.body.data.bytesReceived).toBe(0);
      await put().expect(200);
      await agent.post(url + '/complete').expect(200);
      const completed: SuccessResponse<{ cancelled: boolean }> = await agent
        .delete(url)
        .expect(200);
      expect(completed.body.data).toEqual({
        cancelled: false,
        cleanupConfirmed: false,
      });
      const missing: SuccessResponse<{ cancelled: boolean }> = await agent
        .delete(url + '-unknown')
        .expect(200);
      expect(missing.body.data).toEqual({
        cancelled: false,
        cleanupConfirmed: false,
      });
      process.env.ADMIN_MEDIA_UPLOAD_MODE = 'open';
      const next: SuccessResponse<{ sessionId: string }> =
        await create().expect(200);
      process.env.ADMIN_MEDIA_UPLOAD_MODE = 'drain';
      for (let i = 0; i < 2; i++) {
        const cancelled: SuccessResponse<{ cancelled: boolean }> = await agent
          .delete(path + '/media/sessions/' + next.body.data.sessionId)
          .expect(200);
        expect(cancelled.body.data).toEqual({
          cancelled: true,
          cleanupConfirmed: true,
        });
      }
    } finally {
      if (previous === undefined) delete process.env.ADMIN_MEDIA_UPLOAD_MODE;
      else process.env.ADMIN_MEDIA_UPLOAD_MODE = previous;
    }
  });

  it('recovers missing chunks, acknowledges a repeated completion and persists only the linked lesson language', async () => {
    const { path, id } = await createCourse();
    const lesson = await fixtures.createLesson(agent, id);
    const listPath = path + '/lessons/' + lesson.id + '/video-segments';
    const readSegments = async (language: string) => {
      const result: SuccessResponse<SegmentRead> = await agent
        .get(listPath)
        .query({ language })
        .expect(200);
      return result.body.data;
    };
    const initial = await readSegments('en-GB');
    expect(initial.segments).toEqual([]);
    // A legal free box makes this small movie cross the 5 MiB chunk boundary.
    const padding = Buffer.alloc(5 * 1024 * 1024);
    padding.writeUInt32BE(padding.length, 0);
    padding.write('free', 4);
    const file = Buffer.concat([silentMp4, padding]);
    const session: SuccessResponse<{ sessionId: string; chunkSize: number }> =
      await agent
        .post(path + '/media/session')
        .send({ fileName: 'Lesson1视频课件.mp4', bytesTotal: file.length })
        .expect(200);
    const { sessionId, chunkSize } = session.body.data;
    const url = path + '/media/sessions/' + sessionId;
    const sendChunk = (n: number) =>
      agent
        .put(url + '/chunk')
        .query({ index: n })
        .attach(
          'chunk',
          file.subarray(n * chunkSize, (n + 1) * chunkSize),
          'chunk.bin',
        );
    await sendChunk(0).expect(200);
    const incomplete: ErrorResponse = await agent
      .post(url + '/complete')
      .expect(400);
    expect(incomplete.body.error.code).toBe('UPLOAD_INCOMPLETE');
    expect(incomplete.get('x-request-id')).toMatch(/^[a-f0-9-]{36}$/i);
    for (let i = 1; i * chunkSize < file.length; i++)
      await sendChunk(i).expect(200);
    const complete = async () => {
      const result: SuccessResponse<{
        id: string;
        originalName: string;
        durationSeconds: number;
      }> = await agent.post(url + '/complete').expect(200);
      return result.body.data;
    };
    const asset = await complete();
    expect(asset).toMatchObject({
      originalName: 'Lesson1视频课件.mp4',
      durationSeconds: 2,
    });
    expect(await complete()).toEqual(asset);
    expect(
      await app
        .get(PrismaService)
        .courseMediaAsset.count({ where: { courseId: id } }),
    ).toBe(1);
    expect(await readSegments('en-GB')).toEqual(initial);
    const receipt: SuccessResponse<{ courseId: string; revision: number }> =
      await agent
        .put(listPath)
        .send({
          language: 'en-GB',
          expectedVideoRevision: initial.videoRevision,
          segments: [{ assetId: asset.id }],
        })
        .expect(200);
    const linked = await readSegments('en-GB');
    expect(linked.segments).toEqual([
      expect.objectContaining({ assetId: asset.id, durationSeconds: 2 }),
    ]);
    expect((await readSegments('zh-CN')).segments).toEqual([]);
    const detail: SuccessResponse<CourseRead> = await agent
      .get(path)
      .expect(200);
    expect(receipt.body.data).toMatchObject({
      courseId: id,
      revision: detail.body.data.revision,
    });
    expect(detail.body.data.lessons[0].localizations).toContainEqual(
      expect.objectContaining({
        language: 'en-GB',
        videoAssetId: asset.id,
        lessonVideoDurationSeconds: 2,
      }),
    );
  });
});
