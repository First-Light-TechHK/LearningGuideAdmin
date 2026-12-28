import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { CommerceCoursesService } from './commerce-courses.service';
import { draftRevision } from './draft-revision';
import { PublishingService } from './publishing.service';
import { TrialService } from './trial.service';

const url = process.env.DATABASE_URL;
if (!url && process.env.CI === 'true')
  throw new Error('DATABASE_URL is required');

const describeDb = url ? describe : describe.skip;

describeDb('M29 course identity, localizations and list projections', () => {
  const sql: Prisma.QueryEvent[] = [];
  const db = new PrismaService({
    datasourceUrl: url,
    log: [{ emit: 'event', level: 'query' }],
  });
  const independent = new PrismaService({ datasourceUrl: url });
  const makeService = (client: PrismaService) => new CommerceCoursesService(
    client,
    {} as never,
    new PublishingService(client, new TrialService(client), {} as never),
  );
  const a = makeService(db);
  const b = makeService(independent);

  beforeAll(() => {
    (db as unknown as {
      $on(event: 'query', listener: (entry: Prisma.QueryEvent) => void): void;
    }).$on('query', (entry) => sql.push(entry));
  });

  afterAll(async () => {
    await Promise.all([db.$disconnect(), independent.$disconnect()]);
  });

  it('allocates unique courses concurrently and leaves UUID, slug and historical references intact during a code conflict', async () => {
    const counterBefore = await db.courseCodeCounter.findUnique({ where: { key: 'course' } });
    const previews = await Promise.all([a.nextCode(), b.nextCode()]);
    expect(previews[0]).toEqual(previews[1]);
    expect(await db.courseCodeCounter.findUnique({ where: { key: 'course' } }))
      .toEqual(counterBefore);

    const title = 'M29 simultaneous course ' + randomUUID();
    const created = await Promise.all([
      a.createCourse({ title }, null),
      b.createCourse({ title }, null),
    ]);
    for (const field of ['id', 'code', 'slug'] as const)
      expect(new Set(created.map((row) => row[field])).size).toBe(2);
    expect(created.map(({ code }) => code)).toContain(previews[0].code);

    const snapshots = await Promise.all(created.map((course) =>
      db.courseVersion.create({
        data: {
          courseId: course.id,
          versionNo: 1,
          snapshotData: { course: { id: course.id, code: course.code, slug: course.slug } },
        },
      }),
    ));
    const contested = 'M29-' + randomUUID().toUpperCase();
    const edits = await Promise.allSettled([
      a.updateInformation(created[0].id, { code: contested }, null),
      b.updateInformation(created[1].id, { code: ' ' + contested.toLowerCase() + ' ' }, null),
    ]);
    expect(edits.map((entry) => entry.status).sort()).toEqual(['fulfilled', 'rejected']);
    const winner = edits.findIndex((entry) => entry.status === 'fulfilled');
    const denied = edits[1 - winner];
    expect(denied).toMatchObject({
      reason: { response: { code: 'COURSE_CODE_DUPLICATE' } },
    });
    for (const [index, course] of created.entries()) {
      const actual = await independent.commerceCourse.findUniqueOrThrow({
        where: { id: course.id },
      });
      expect(actual).toMatchObject({
        id: course.id,
        slug: course.slug,
        code: index === winner ? contested : course.code,
        revision: index === winner ? 1 : 0,
      });
      expect(await independent.courseVersion.findUnique({
        where: { id: snapshots[index].id },
      })).toEqual(snapshots[index]);
      expect(await independent.courseCodeReservation.findUnique({
        where: { code: course.code },
      })).toEqual({ code: course.code, courseId: course.id });
    }
    const reserved = created[winner].code;
    await expect(b.updateInformation(created[1 - winner].id, { code: reserved }, null))
      .rejects.toMatchObject({ response: { code: 'COURSE_CODE_DUPLICATE' } });
  });

  it('saves just the requested overview and keeps other fields and the second language', async () => {
    const course = await a.createCourse({
      titles: { 'en-GB': 'English title', 'zh-CN': '中文标题' },
      learningLanguages: ['en-GB', 'zh-CN'],
    }, null);
    const localizations = (client: PrismaService) => client.courseLocalization.findMany({
      where: { courseId: course.id }, orderBy: { language: 'asc' },
    });
    for (const language of ['en-GB', 'zh-CN']) {
      await db.courseLocalization.update({
        where: { courseId_language: { courseId: course.id, language } },
        data: {
          overview: language + ' original',
          shortDescription: language + ' subtitle',
          licensor: 'fixture credit',
          professorName: 'fixture author',
          whatYouLearn: ['item'],
          provides: ['resource'],
        },
      });
    }
    const before = await localizations(independent);
    const overview = 'Revised overview 🌏';
    await a.updateInformation(
      course.id, { localizations: { 'en-GB': { overview } } }, null,
      draftRevision(null, 0),
    );
    expect(await localizations(independent)).toEqual(before.map((row) =>
      row.language === 'en-GB' ? { ...row, overview } : row,
    ));
    await expect(b.updateInformation(
      course.id, { localizations: { 'zh-CN': { overview: 'stale write' } } }, null,
      draftRevision(null, 0),
    )).rejects.toMatchObject({ status: 409 });
    expect(await localizations(independent)).toEqual(before.map((row) =>
      row.language === 'en-GB' ? { ...row, overview } : row,
    ));
  });

  async function seed(
    label: string,
    data: Partial<Prisma.CommerceCourseUncheckedCreateInput> = {},
  ) {
    const id = randomUUID();
    return db.commerceCourse.create({
      data: {
        id, code: 'M29-' + id, slug: 'm29-' + id, learningMode: 'TEXT_ONLY',
        defaultContentLanguage: 'en-GB', learningLanguages: ['en-GB', 'zh-CN'],
        ...data,
        localizations: {
          create: [
            { language: 'en-GB', title: label, shortDescription: 'List subtitle', overview: 'large '.repeat(3000) },
            { language: 'zh-CN', title: '', provides: ['long resource '.repeat(2000)] },
          ],
        },
      },
    });
  }

  it('pages with a stable tie-break and reads only list columns and page metadata', async () => {
    const tag = 'M29 page ' + randomUUID();
    const timestamp = new Date('2026-12-01T09:30:00.000Z');
    const suffix = randomUUID();
    const category = await db.courseCatalogueEntry.create({
      data: {
        name: tag,
        localized: { 'zh-CN': { name: '类别' } },
        description: 'excluded text '.repeat(2000),
      },
    });
    const second = await seed(tag + ' second', { id: 'z-' + suffix, categoryId: category.id, updatedAt: timestamp });
    const first = await seed(tag + ' first', {
      id: 'a-' + suffix, categoryId: category.id, updatedAt: timestamp,
      liveStatus: 'ONLINE', hasDraft: true,
    });
    await seed(tag + ' archived', { categoryId: category.id, archivedAt: timestamp });
    const version = await db.courseVersion.create({
      data: {
        courseId: first.id,
        versionNo: 1,
        versionLabel: 'v3.2',
        snapshotData: { irrelevant: 'snapshot '.repeat(30000) },
        createdAt: timestamp,
      },
    });
    await db.commerceCourse.update({
      where: { id: first.id }, data: { liveVersionId: version.id, updatedAt: timestamp },
    });
    await db.lesson.create({ data: {
      courseId: first.id, code: 'L001', sortOrder: 0,
    } });
    await db.lesson.create({ data: {
      courseId: first.id, code: 'L002', sortOrder: 1, archivedAt: timestamp,
    } });
    const all = await independent.commerceCourse.findMany({
      where: { archivedAt: null },
      select: { hasDraft: true, liveVersionId: true, liveStatus: true },
    });
    const published = all.filter((row) => row.liveVersionId !== null).length;
    const expected = {
      total: all.length,
      draft: all.filter((row) => row.hasDraft).length,
      published,
      notPublished: all.length - published,
      online: all.filter((row) => row.liveStatus === 'ONLINE').length,
      hidden: all.filter((row) => row.liveStatus === 'HIDDEN').length,
      offline: all.filter((row) => row.liveStatus === 'OFFLINE').length,
    };
    sql.length = 0;
    const firstPage = await a.list({ search: tag, categoryId: category.id, pageSize: 1 });
    const queries = sql.map(({ query }) => query);
    // Assert the actual database projection, not just omitted HTTP properties.
    expect(queries.join('\n')).not.toMatch(/"(overview|whatYouLearn|provides|snapshotData|legacyAuthorIds|description)"/);
    const aggregates = queries.filter((query) =>
      /COUNT\(/i.test(query) && query.includes('"CommerceCourse"') && !query.includes('"Lesson"'),
    );
    expect(aggregates.length).toBeLessThanOrEqual(2);
    const lessonQueries = sql.filter(({ query }) => query.includes('"Lesson"'));
    expect(lessonQueries).toHaveLength(1);
    expect(JSON.parse(lessonQueries[0].params)).toContain(first.id);
    expect(JSON.parse(lessonQueries[0].params)).not.toContain(second.id);
    expect(firstPage).toMatchObject({
      total: 2, page: 1, pages: 2, counts: expected,
      courses: [{
        id: first.id, title: tag + ' first', subtitle: 'List subtitle',
        category: { id: category.id, name: tag, localized: { 'zh-CN': { name: '类别' } } },
        liveVersionLabel: 'v3.2', liveVersionWentLiveAt: timestamp.toISOString(),
        lessonCount: 1, published: true,
      }],
    });
    expect(await a.list({ search: tag, categoryId: category.id, page: 2, pageSize: 1 }))
      .toMatchObject({ page: 2, total: 2, courses: [{ id: second.id, liveVersionLabel: null }] });
    expect(await a.list({ search: tag, liveStatus: 'ONLINE' })).toMatchObject({
      total: 1, page: 1, pages: 1, counts: expected, courses: [{ id: first.id }],
    });
    sql.length = 0;
    expect(await a.list({ search: tag, page: 3, pageSize: 1 }))
      .toMatchObject({ total: 2, page: 3, pages: 2, counts: expected, courses: [] });
    expect(sql.some(({ query }) => /"(Lesson|CourseVersion)"/.test(query))).toBe(false);
  });

  it('reads only metadata owned by the displayed course, even when the owner is also on the page', async () => {
    const tag = 'M29 ownership ' + randomUUID();
    const page = await seed(tag + ' pointer');
    const owner = await seed(tag + ' owner');
    const unrelated = await seed('M29 unrelated ' + randomUUID());
    const trueVersion = await db.courseVersion.create({
      data: { courseId: owner.id, versionNo: 1, versionLabel: 'owner-label', snapshotData: {} },
    });
    const unrelatedVersion = await db.courseVersion.create({
      data: { courseId: unrelated.id, versionNo: 1, versionLabel: 'unrelated-label', snapshotData: {} },
    });
    const read = () => a.list({ search: tag, pageSize: 10 });
    await db.commerceCourse.update({
      where: { id: page.id }, data: { liveVersionId: unrelatedVersion.id },
    });
    const first = await read();
    expect(first.courses.find(({ id }) => id === page.id)).toMatchObject({
      liveVersionId: unrelatedVersion.id, published: true, liveVersionLabel: null,
      liveVersionWentLiveAt: null,
    });
    await db.commerceCourse.update({
      where: { id: owner.id }, data: { liveVersionId: trueVersion.id },
    });
    await db.commerceCourse.update({
      where: { id: page.id }, data: { liveVersionId: trueVersion.id },
    });
    const second = await read();
    expect(second.courses.find(({ id }) => id === page.id)).toMatchObject({
      liveVersionLabel: null, liveVersionWentLiveAt: null,
    });
    expect(second.courses.find(({ id }) => id === owner.id)).toMatchObject({
      liveVersionLabel: 'owner-label',
    });
  });
});
