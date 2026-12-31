import { createHash, randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { BackofficeAccessGuard } from '../backoffice/nest/backoffice-access.guard';
import { ModuleCapabilityGuard } from '../common/guards/module-capability.guard';
import { TransformInterceptor } from '../common/interceptors/transform.interceptor';
import { PortalCoursesController } from './portal-courses.controller';
import { PortalProjectionService } from './portal-projection.service';
import { PortalPreviewService } from './portal-preview.service';
import { OperationsService } from './operations.service';
import { CourseStorageService } from './storage.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  categoryMutation, courseMutation, CourseSyncPending, initializeCourseSync, relayCourseSync,
} from './course-sync';
import { PublishingService } from './publishing.service';
import { CourseSyncRelay } from './course-sync-relay';
import { TrialService } from './trial.service';
import { captureVersionSnapshot } from './version-snapshot';

// The cutover guard persists for all writers. Use an independently migrated,
// disposable database schema, never the shared application/test schema.
const url = process.env.COURSE_SYNC_TEST_URL;
if (url && !/^course_sync_[a-z0-9_]+$/.test(new URL(url).searchParams.get('schema') ?? ''))
  throw new Error('A dedicated course_sync_* schema is required');
const describeDb = url ? describe : describe.skip;
type Wire = {
  operationId: string; source: string; phase: string;
  changes: Array<{courseId:string; previous:number; revision:number; detail?:unknown}>;
};

describeDb('course publication and recovery across two PostgreSQL clients', () => {
  const source = 'isolation35';
  const db = new PrismaService({ datasourceUrl: url });
  const other = new PrismaService({ datasourceUrl: url });
  const projection = new PortalProjectionService(other);
  const head = async () => (await projection.deliveryHeads(source)).heads.find(h => h.courseId === id)!;
  const digest = (wire: Wire) => createHash('sha256').update(JSON.stringify(wire)).digest('hex');
  const trial = new TrialService(db);
  const publishing = new PublishingService(db, trial, {} as never);
  const realFetch = global.fetch;
  const saved = process.env;
  let rejectPhase = '';
  let expireRestriction = false;
  let loseNoticeReply = false;
  let loseReadyReply = false;
  let categoryId: string;
  let id: string;
  let sibling: string;
  const calls: Wire[] = [];
  const notices: string[] = [];
  const applied = () => calls.filter(m => m.phase === 'apply').at(-1)?.changes;
  const change = (status: string) => publishing.changeStatus(id, {status,reason:'Synthetic QA'}, null);
  const dueNow = () => db.$executeRaw`UPDATE "CourseSyncOperation" SET due=now() WHERE state IN ('apply','notify','cancel')`;
  const status = async () => (await other.commerceCourse.findUniqueOrThrow({ where: {id} })).liveStatus;

  async function createCourse(liveStatus: 'ONLINE' | 'OFFLINE') {
    const code = randomUUID();
    const course = await db.commerceCourse.create({ data: {
      code, slug: code, categoryId, learningMode:'TEXT_ONLY', learningLanguages:['en-GB'],
      liveStatus, localizations: {create: {language:'en-GB', title: code}},
    }});
    const snapshot = await captureVersionSnapshot(db, course.id);
    const version = await db.courseVersion.create({ data: {
      courseId:course.id, versionNo:1, snapshotData:snapshot as never,
    }});
    await db.commerceCourse.update({where:{id:course.id},data:{liveVersionId:version.id}});
    return course.id;
  }

  beforeAll(async () => {
    process.env = { ...saved, COURSE_SYNC_SOURCE: source,
      PORTAL_STUDENTS_BASE_URL:'http://127.0.0.1', PORTAL_STUDENTS_TOKEN:'synthetic',
      PORTAL_NOTIFICATIONS_BASE_URL:'http://127.0.0.1', PORTAL_NOTIFICATIONS_TOKEN:'events' };
    global.fetch = async (path, init) => {
      const headers = new Headers(init?.headers);
      const raw = String(init?.body);
      if (String(path).endsWith('/notifications/events')) {
        expect(headers.get('x-notifications-token')).toBe('events');
        notices.push((JSON.parse(raw) as {eventKey:string}).eventKey);
        if (loseNoticeReply) {
          loseNoticeReply = false;
          throw new Error('lost notification reply');
        }
        return Response.json({ok:true});
      }
      expect(String(path)).toBe('http://127.0.0.1/api/integration/course-sync');
      expect(headers.get('authorization')).toBe('Bearer synthetic');
      const digest = createHash('sha256').update(raw).digest('hex');
      expect(headers.get('x-lg-sync-digest')).toBe(digest);
      const wire = JSON.parse(raw) as Wire;
      calls.push(wire);
      if (wire.phase === 'ready' && loseReadyReply) {
        loseReadyReply = false;
        throw new Error('lost ready reply');
      }
      if (wire.phase !== 'ready') {
        // No business transaction may be waiting on a network callback.
        await other.$queryRaw`SELECT id FROM "CourseSyncOperation" WHERE id=${wire.operationId}::uuid FOR UPDATE NOWAIT`;
      }
      if (wire.phase === 'restrict' && expireRestriction) {
        expireRestriction=false;
        expect((await head()).pending).toEqual({state:'preparing',operationId:wire.operationId,digest:null});
        await other.$executeRaw`UPDATE "CourseSyncOperation" SET due=now() WHERE id=${wire.operationId}::uuid`;
        await relayCourseSync(other,source);
      }
      return Response.json({
        source:wire.source, operationId:wire.operationId, phase:wire.phase,
        digest:rejectPhase === wire.phase ? 'wrong receipt' : digest,
      });
    };
    expect(await db.commerceCourse.count()).toBe(0);
    categoryId = (await db.courseCatalogueEntry.create({data:{name:'Science'}})).id;
    id = await createCourse('OFFLINE');
    sibling = await createCourse('ONLINE');
    await Promise.all([initializeCourseSync(db,source),initializeCourseSync(other,source)]);
  });

  afterAll(async () => {
    global.fetch = realFetch;
    process.env = saved;
    await Promise.all([db.$disconnect(),other.$disconnect()]);
  });

  it('uses the Portal service guard and returns only enrolled heads through the normal Nest envelope', async () => {
    const auth: Record<string, string> = { AUTH_ENABLED: 'true', AUTH_TOKEN: randomUUID(), COURSE_SYNC_SOURCE: source };
    const m = await Test.createTestingModule({
      controllers: [PortalCoursesController],
      providers: [
        { provide: PortalProjectionService, useValue: projection },
        ...[OperationsService, PortalPreviewService, CourseStorageService].map(provide => ({ provide, useValue: {} })),
        { provide: ConfigService, useValue: { get: (k: string) => auth[k] } },
        { provide: APP_GUARD, useClass: ModuleCapabilityGuard },
        { provide: APP_GUARD, useClass: BackofficeAccessGuard },
        { provide: APP_INTERCEPTOR, useClass: TransformInterceptor },
      ],
    }).compile();
    const app = m.createNestApplication({ logger: false });
    app.setGlobalPrefix('api');
    try {
      await app.listen(0, '127.0.0.1');
      const endpoint = await app.getUrl() + '/api/portal/v1/course-delivery-heads';
      const read = (token?: string) => realFetch(endpoint, {
        headers: token ? { 'X-API-Key': token } : {}, redirect: 'error',
      });
      expect((await read()).status).toBe(401);
      expect((await read('wrong')).status).toBe(401);
      const response = await read(auth.AUTH_TOKEN);
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toContain('no-store');
      const data = (await response.json()).data;
      expect(data).toEqual({
        source, bootstrap: expect.any(String), ready: false, readyPending: false, heads: [id, sibling].sort().map(courseId => ({
          courseId, revision: 0, operationId: null, digest: null, pending: null,
        })),
      });
      auth.COURSE_SYNC_SOURCE = 'foreign';
      expect((await read(auth.AUTH_TOKEN)).status).toBe(503);
      auth.COURSE_SYNC_SOURCE = '';
      expect((await read(auth.AUTH_TOKEN)).status).toBe(503);
      auth.COURSE_SYNC_SOURCE = source;
      auth.AUTH_ENABLED = 'false';
      expect((await read(auth.AUTH_TOKEN)).status).toBe(503);
    } finally {
      await app.close();
    }
  });

  it('seeds every course before ready, including offline tombstones', async () => {
    await expect(initializeCourseSync(other,'another')).rejects.toThrow(/mismatch/);
    expect(await relayCourseSync(db,source,()=>false)).toBe(false);
    expect(calls).toEqual([]);
    delete process.env.COURSE_SYNC_SOURCE;
    await expect(new CourseSyncRelay(other).onModuleInit()).rejects.toThrow(/required/);
    process.env.COURSE_SYNC_SOURCE=source;
    await relayCourseSync(other,source);
    expect((await projection.deliveryHeads(source)).readyPending).toBe(false);
    await relayCourseSync(other,source);
    loseReadyReply = true;
    await expect(relayCourseSync(db,source)).rejects.toThrow();
    expect(calls.map(c=>c.phase)).toEqual(['restrict','apply','restrict','apply','ready']);
    const seeded = calls.filter(c=>c.phase==='apply').flatMap(c=>c.changes);
    expect(seeded.find(c=>c.courseId===id)).toEqual({courseId:id,previous:0,revision:1,detail:null});
    expect(seeded.find(c=>c.courseId===sibling)?.detail).toMatchObject({id:sibling,category:'Science'});
    const heads = await projection.deliveryHeads(source);
    expect(heads).toMatchObject({ready:false,readyPending:true,bootstrap:calls.at(-1)!.operationId});
    for (const h of heads.heads) {
      const wire = calls.find(c => c.phase === 'apply' && c.changes[0].courseId === h.courseId)!;
      expect(h).toEqual({courseId:h.courseId,revision:1,operationId:wire.operationId,digest:digest(wire),pending:null});
    }
    expect(notices).toEqual([]);
  });

  it('defers visible writes until the same bootstrap is acknowledged after losing its first reply', async () => {
    const ready = calls.at(-1)!;
    expect(ready.phase).toBe('ready');
    const initial = await projection.deliveryHeads(source);
    const operations = () => db.$queryRaw<Array<{id:string}>>`SELECT id FROM "CourseSyncOperation" ORDER BY id`;
    const before = await operations();
    await expect(change('ONLINE')).rejects.toMatchObject({status:503});
    await expect(trial.save(sibling,{enabled:true,rows:[]})).rejects.toMatchObject({status:503});
    await expect(categoryMutation(db,categoryId,async () => true)).rejects.toMatchObject({status:503});
    expect(await operations()).toEqual(before);
    expect(await projection.deliveryHeads(source)).toEqual(initial);
    expect(await status()).toBe('OFFLINE');
    expect(calls.at(-1)).toBe(ready);
    await relayCourseSync(other,source);
    expect(calls.at(-1)).toEqual(ready);
    expect(await projection.deliveryHeads(source)).toMatchObject({
      ready:true,readyPending:false,bootstrap:ready.operationId,
    });
  });

  it('rejects a false restriction receipt and an uncoordinated live writer', async () => {
    rejectPhase='restrict';
    await expect(change('ONLINE')).rejects.toThrow();
    rejectPhase='';
    expect(calls.slice(-2).map(c=>c.phase)).toEqual(['restrict','cancel']);
    expect(await status()).toBe('OFFLINE');
    await expect(other.commerceCourse.update({where:{id:sibling},data:{liveStatus:'OFFLINE'}})).rejects.toThrow();
    await expect(other.courseCatalogueEntry.update({where:{id:categoryId},data:{name:'BYPASS'}})).rejects.toThrow();
  });

  it('keeps the exact committed bytes, waits for a valid apply receipt and emits launch once', async () => {
    const before = await head();
    rejectPhase='apply';
    await expect(change('ONLINE')).rejects.toBeInstanceOf(CourseSyncPending);
    const first = calls.at(-1);
    expect(first?.phase).toBe('apply');
    expect(await head()).toEqual({ ...before, pending: {
      state:'apply',operationId:first!.operationId,digest:digest(first!),
    }});
    expect(await status()).toBe('ONLINE');
    expect(notices).toEqual([]);
    await expect(change('OFFLINE')).rejects.toThrow(/awaiting confirmation/);
    rejectPhase='';
    await dueNow();
    await Promise.all([relayCourseSync(other,source),relayCourseSync(db,source)]);
    expect(calls.at(-1)).toEqual(first);
    expect(await head()).toEqual({
      courseId:id,revision:2,operationId:first!.operationId,digest:digest(first!),pending:null,
    });
    await relayCourseSync(other,source);
    const version = await db.commerceCourse.findUniqueOrThrow({where:{id}});
    expect(notices).toEqual(['course:'+id+':'+version.liveVersionId]);
    expect(await db.courseAuthoringActivity.count({where:{courseId:id}})).toBe(1);
    expect(await db.courseVersion.count({where:{courseId:id}})).toBe(1);
  });

  it('rechecks trial, policy and visibility without a second publication', async () => {
    await trial.save(id,{enabled:true,rows:[]});
    expect(applied()?.[0].detail).toMatchObject({trial:{enabled:true}});
    await trial.save(id,{enabled:false});
    expect(applied()?.[0].detail).toMatchObject({trial:{enabled:false}});
    await categoryMutation(db,categoryId,tx=>tx.courseCatalogueEntry.update({
      where:{id:categoryId},data:{name:'Mathematics'},
    }));
    expect(applied()?.map(c=>c.courseId)).toEqual([id,sibling].sort());
    for (const c of applied() ?? []) expect(c.detail).toMatchObject({category:'Mathematics'});
    for (const c of applied() ?? []) expect(c.detail).not.toHaveProperty('plans');
    await change('HIDDEN');
    expect(applied()?.[0].detail).toMatchObject({liveStatus:'HIDDEN'});
    await change('OFFLINE');
    expect(applied()?.[0].detail).toBeNull();
    await change('ONLINE');
    await relayCourseSync(other,source);
    expect(notices).toHaveLength(1);
  });

  it('rolls back a failed write, releases only its own fence and survives lost cancellation', async () => {
    const before = await head();
    rejectPhase='cancel';
    await expect(courseMutation(db,id,async tx=>{
      await tx.commerceCourse.update({where:{id},data:{liveStatus:'OFFLINE'}});
      throw new Error('abort fixture');
    })).rejects.toThrow('abort fixture');
    const aborted = calls.at(-1);
    expect(aborted?.phase).toBe('cancel');
    expect(await head()).toEqual({ ...before, pending: {
      state:'cancel',operationId:aborted!.operationId,digest:null,
    }});
    expect(await status()).toBe('ONLINE');
    await expect(change('OFFLINE')).rejects.toThrow(/awaiting confirmation/);
    rejectPhase='';
    await dueNow();
    await relayCourseSync(other,source);
    expect(calls.at(-1)).toEqual(aborted);
    expect(await head()).toEqual(before);
    await change('OFFLINE');
    expect(await status()).toBe('OFFLINE');
  });

  it('loses an abandoned intent to a second worker and ignores its late restriction reply', async () => {
    expireRestriction = true;
    await expect(change('ONLINE')).rejects.toBeInstanceOf(CourseSyncPending);
    expect(calls.slice(-2).map(c=>c.phase)).toEqual(['restrict','cancel']);
    expect(await status()).toBe('OFFLINE');
    expect(notices).toHaveLength(1);
    const [state] = await other.$queryRaw<{pending: string | null}[]>
      `SELECT pending FROM "CourseSyncHead" WHERE course=${id}`;
    expect(state.pending).toBeNull();
  });

  it('publishes the first complete draft offline and retries the first notification with its stable key', async () => {
    const code = randomUUID();
    const course = await db.commerceCourse.create({data:{
      code,slug:code,categoryId,learningMode:'TEXT_ONLY',learningLanguages:['en-GB'],hasDraft:true,
      localizations:{create:{language:'en-GB',title:code,shortDescription:'Summary',overview:'Overview',
        whatYouLearn:['Study','Practice','Assessment','Review'],provides:['A','B','C','D']}},
      lessons:{create:{code:'L001',sortOrder:1,localizations:{create:{
        language:'en-GB',title:'Lesson',description:'Lesson description',
        textHtml:'<h1 data-lp="T1">Heading</h1><p>Paragraph</p>',
      }},readings:{create:{type:'BOOK',language:'en-GB',title:'Source',author:'Writer',whyRecommended:'Further study',sortOrder:1}},
        learningPoints:{create:{language:'en-GB',source:'TEXT',code:'T1',title:'Heading',sortOrder:1}}}},
    }});
    const cover = await db.courseMediaAsset.create({data:{
      courseId:course.id,kind:'IMAGE',originalName:'cover.png',mimeType:'image/png',
      extension:'png',storageKey:code,size:20,checksum:code,
    }});
    await db.commerceCourse.update({where:{id:course.id},data:{coverAssetId:cover.id}});
    const before = calls.length;
    const created = await publishing.publish(course.id,null);
    expect(await other.commerceCourse.findUnique({where:{id:course.id}})).toMatchObject({
      liveStatus:'OFFLINE',liveVersionId:created.versionId,
    });
    expect(calls).toHaveLength(before);
    expect(notices).toHaveLength(1);
    await publishing.changeStatus(course.id,{status:'ONLINE',reason:'Open'},null);
    expect(applied()?.[0].detail).toMatchObject({id:course.id,publishedVersionId:created.versionId,lessonCount:1});
    expect(notices).toHaveLength(1);
    loseNoticeReply=true;
    await expect(relayCourseSync(other,source)).rejects.toThrow();
    await dueNow();
    await relayCourseSync(db,source);
    const key='course:'+course.id+':'+created.versionId;
    expect(notices.slice(1)).toEqual([key,key]);
    expect(await db.courseVersion.count({where:{courseId:course.id}})).toBe(1);
  });
});
