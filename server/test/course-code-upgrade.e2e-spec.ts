import {
  allocateCourseCode,
  peekCourseCode,
} from '../src/commerce-courses/code-allocator';
import { CommerceCoursesService } from '../src/commerce-courses/commerce-courses.service';
import {
  draftContentHash,
  versionContentHash,
} from '../src/commerce-courses/content-hash';
import { PackageImporter } from '../src/commerce-courses/package-importer';
import { PortalProjectionService } from '../src/commerce-courses/portal-projection.service';
import { PublishingService } from '../src/commerce-courses/publishing.service';
import { TrialService } from '../src/commerce-courses/trial.service';
import { captureVersionSnapshot } from '../src/commerce-courses/version-snapshot';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  createScratchDatabase,
  type ScratchDatabase,
} from './helpers/migration-db';

jest.setTimeout(120_000);

describe('Course ID reservations across an upgrade and subsequent edits', () => {
  const migration = '20261221000100_course_code_reservations';
  let db: ScratchDatabase;
  let prisma: PrismaService;
  let publishing: PublishingService;
  let courses: CommerceCoursesService;

  beforeAll(async () => {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
    const url = new URL(process.env.DATABASE_URL);
    db = await createScratchDatabase();
    url.pathname = '/' + db.name;
    await db.applyMigrations({ before: migration });
    await db.client.query(`
      INSERT INTO "CommerceCourse" (id, code, slug, "learningMode", "learningLanguages", "updatedAt", "archivedAt")
      SELECT id, code, id, 'TEXT_ONLY', '["en-GB"]'::jsonb, now(), archived
      FROM (VALUES ('a','C016',NULL), ('b', E'\\t c017 ',now()),
                   ('c','s001',NULL), ('d',' S001 ',NULL), ('e','',NULL),
                   ('legacy','Legacy #5',NULL)) AS fixture(id, code, archived);
      INSERT INTO "CourseVersion" (id, "courseId", "versionNo", "snapshotData") VALUES
        ('history','a',1,'{"course":{"code":"old-016"}}'),
        ('another','a',2,'{"course":{"code":" OLD-016 "}}'),
        ('mixed','c',1,'{"course":{"code":"old-shared"}}'),
        ('mixed-again','d',1,'{"course":{"code":"OLD-SHARED"}}'),
        ('missing','legacy',1,'{}'), ('invalid','legacy',2,'{"course":{"code":null}}'),
        ('empty','legacy',3,'{"course":{"code":"  "}}'),
        ('numeric','legacy',4,'{"course":{"code":42}}');
      INSERT INTO "CourseVersion" (id, "courseId", "versionNo", "snapshotData")
      SELECT 'oversize', 'legacy', 5, jsonb_build_object('course', jsonb_build_object('code', string_agg(md5(i::text), '')))
        FROM generate_series(1, 300) AS i;
    `);
    await db.applyMigrations({ only: migration });
    prisma = new PrismaService({ datasourceUrl: url.toString() });
    publishing = new PublishingService(
      prisma,
      new TrialService(prisma),
      {} as never,
    );
    courses = new CommerceCoursesService(prisma, {} as never, publishing);
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    await db?.drop();
  });

  it('keeps legacy rows intact and prevents assignment of ambiguous or archived IDs', async () => {
    const rows = await prisma.commerceCourse.findMany({
      orderBy: { id: 'asc' },
    });
    expect(rows.map(({ code }) => code)).toEqual([
      'C016',
      '\t c017 ',
      's001',
      ' S001 ',
      '',
      'Legacy #5',
    ]);
    const claims = await prisma.courseCodeReservation.findMany();
    expect(claims).toEqual(
      expect.arrayContaining([
        { code: 'C017', courseId: 'b' },
        { code: 'OLD-016', courseId: 'a' },
        { code: 'S001', courseId: null },
        { code: 'OLD-SHARED', courseId: null },
      ]),
    );
    expect(claims.map(({ code }) => code).sort()).toEqual([
      'C016',
      'C017',
      'LEGACY #5',
      'OLD-016',
      'OLD-SHARED',
      'S001',
    ]);
    for (const code of ['s001', 'OLD-SHARED', 'c017', 'OLD-016']) {
      await expect(
        courses.updateInformation('legacy', { code }, null),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'COURSE_CODE_DUPLICATE', details: { field: 'code' } },
      });
    }
    expect(
      await prisma.commerceCourse.findUnique({ where: { id: 'legacy' } }),
    ).toMatchObject({ code: 'Legacy #5', revision: 0 });
  });

  it('skips a retained lowercase number and rolls back counter and claims on other validation errors', async () => {
    await expect(peekCourseCode(prisma)).resolves.toBe('C018');
    await expect(
      prisma.$transaction((tx) => allocateCourseCode(tx)),
    ).resolves.toBe('C018');
    await expect(
      courses.updateInformation(
        'a',
        { code: 'C1200', categoryId: 'missing' },
        null,
      ),
    ).rejects.toMatchObject({ response: { code: 'CATEGORY_NOT_FOUND' } });
    await expect(peekCourseCode(prisma)).resolves.toBe('C019');
    expect(
      await prisma.courseCodeReservation.findUnique({
        where: { code: 'C1200' },
      }),
    ).toBeNull();
    expect(
      await prisma.courseAuthoringActivity.count({
        where: { courseId: 'a', action: 'CHANGE_COURSE_CODE' },
      }),
    ).toBe(0);
    await courses.updateInformation('a', { code: 'c1200' }, null);
    await expect(peekCourseCode(prisma)).resolves.toBe('C1201');
    await expect(
      courses.updateInformation('a', { code: 'old-016' }, null),
    ).resolves.toMatchObject({ code: 'OLD-016', slug: 'a' });
    await expect(
      courses.updateInformation('a', { code: ' C016 ' }, null),
    ).resolves.toMatchObject({ code: 'C016', slug: 'a' });
    await expect(peekCourseCode(prisma)).resolves.toBe('C1201');
  });

  it('does not apply a live pointer owned by a different course when deleting a draft', async () => {
    const source = await courses.createCourse(
      { title: 'Independent course' },
      null,
    );
    const foreign = await courses.createCourse({ title: 'Other course' }, null);
    const snapshot = await captureVersionSnapshot(prisma, foreign.id);
    const version = await prisma.courseVersion.create({
      data: {
        courseId: foreign.id,
        versionNo: 1,
        snapshotData: snapshot as never,
      },
    });
    await prisma.commerceCourse.update({
      where: { id: source.id },
      data: { liveVersionId: version.id, hasDraft: true },
    });
    await expect(publishing.deleteDraft(source.id, null)).rejects.toMatchObject(
      { status: 404, response: { code: 'VERSION_NOT_FOUND' } },
    );
    await expect(
      prisma.commerceCourse.findUnique({ where: { id: source.id } }),
    ).resolves.toMatchObject({
      code: source.code,
      revision: 0,
      hasDraft: true,
    });
  });

  it('does not transfer a previous ID to another UUID on package creation or direct insert', async () => {
    const source = await courses.createCourse({ title: 'Source' }, null);
    await courses.updateInformation(source.id, { code: 'EDITED-ID' }, null);
    const importer = new PackageImporter(prisma, {} as never, {} as never);
    const manifest = {
      course: { code: source.code, slug: 'package', localized: {} },
    } as never;
    await expect(
      importer.importPackage(manifest, new Map(), {
        onConflict: 'ABORT',
        reassignCodes: false,
        actorEmployeeId: null,
      }),
    ).rejects.toMatchObject({ code: 'PACKAGE_CONFLICT', status: 409 });
    await expect(
      importer.importIntoExistingCourse(source.id, manifest, new Map(), null),
    ).rejects.toMatchObject({
      code: 'PACKAGE_COURSE_ID_MISMATCH',
      status: 422,
    });
    await expect(
      prisma.commerceCourse.create({
        data: {
          code: source.code.toLowerCase(),
          slug: 'other',
          learningMode: 'TEXT_ONLY',
          learningLanguages: ['en-GB'],
        },
      }),
    ).rejects.toMatchObject({ code: 'P2002', meta: { target: ['code'] } });
    await prisma.commerceCourse.delete({ where: { id: source.id } });
    expect(
      await prisma.courseCodeReservation.count({
        where: { courseId: source.id },
      }),
    ).toBe(0);
  });

  it.each(['deleteDraft', 'restore'] as const)(
    '%s restores the published code and original content hash, without changing UUID, URL or live data',
    async (action) => {
      const source = await courses.createCourse({ title: action }, null);
      const { id, code, slug } = source;
      const snapshot = await captureVersionSnapshot(prisma, id);
      const version = await prisma.courseVersion.create({
        data: { courseId: id, versionNo: 1, snapshotData: snapshot as never },
      });
      await prisma.commerceCourse.update({
        where: { id },
        data: {
          liveStatus: 'ONLINE',
          liveVersionId: version.id,
          hasDraft: false,
        },
      });
      const edited = action.toUpperCase() + '-EDIT';
      await expect(
        courses.updateInformation(id, { code: edited }, null),
      ).resolves.toMatchObject({ id, slug, code: edited, hasDraft: true });
      await expect(
        new PortalProjectionService(prisma).getCourseById(id),
      ).resolves.toMatchObject({ slug, code });
      if (action === 'deleteDraft') await publishing.deleteDraft(id, null);
      else await publishing.restore(id, version.id, null);
      await expect(courses.detail(id)).resolves.toMatchObject({
        id,
        slug,
        code,
        hasDraft: action === 'restore',
      });
      await expect(draftContentHash(prisma, id)).resolves.toBe(
        await versionContentHash(prisma, version.id),
      );
      await expect(
        courses.updateInformation('legacy', { code: edited }, null),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'COURSE_CODE_DUPLICATE' },
      });
    },
  );
});
