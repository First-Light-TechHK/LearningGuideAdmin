import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { App } from 'supertest/types';

import { allocate, exhibitCounterKey } from '../src/commerce-courses/code-allocator';
import { CommerceCoursesService } from '../src/commerce-courses/commerce-courses.service';
import { PackageImporter } from '../src/commerce-courses/package-importer';
import type { PackageManifest } from '../src/commerce-courses/contracts/manifest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/common/app-setup';
import { PrismaService } from '../src/prisma/prisma.service';
import { CourseFixtures } from './helpers/course-fixture';
import type { SuccessResponse } from './helpers/http-response';

/**
 * Codes people see (PRD ID table): allocated once by the server, never typed, never reused.
 */
describe('Course identity (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let fixtures: CourseFixtures;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    fixtures = new CourseFixtures(app, prisma);
  });

  afterAll(async () => {
    await fixtures.removeCourses();
    await app.close();
  });

  function numberOf(code: string): number {
    return Number(code.slice(1));
  }

  it('does not recycle the numeric identity of a legacy imported lesson', async () => {
    const key = 'qa-legacy-' + Date.now().toString(36);
    const course = await prisma.commerceCourse.create({
      data: { code: key, slug: key, learningMode: 'TEXT_ONLY', learningLanguages: ['en-GB'] },
    });
    fixtures.track(course.id);
    const lesson = await prisma.lesson.create({
      data: { courseId: course.id, code: 'L1', sortOrder: 1 },
    });
    await app.get(CommerceCoursesService).createLesson(course.id, {});
    const lessons = await prisma.lesson.findMany({
      where: { courseId: course.id },
      orderBy: { sortOrder: 'asc' },
    });
    expect(lessons.map((row) => row.code)).toEqual(['L1', 'L002']);
    const imported = await prisma.exhibit.create({
      data: { courseId: course.id, lessonId: lesson.id, type: 'IMAGE', code: 'E08', localized: {} },
    });
    await prisma.exhibit.delete({ where: { id: imported.id } });
    await expect(allocate(prisma, exhibitCounterKey(course.id))).resolves.toBe(9);
  });

  it('reserves sparse package numbers through retries, rollback and concurrent authoring', async () => {
    const importer = app.get(PackageImporter);
    const courses = app.get(CommerceCoursesService);
    const high = numberOf((await courses.nextCode()).code) + 1000;
    const slug = 'qa-sparse-' + Date.now().toString(36);
    const localized = { 'en-GB': { title: 'Sparse import' } };
    const manifest: PackageManifest = {
      format: 'lg-course-package', formatVersion: 1, packageId: slug,
      source: {}, exportedAt: new Date().toISOString(), incomplete: true,
      course: {
        code: 'C' + high, slug, category: '', learningMode: 'TEXT_ONLY',
        learningLanguages: ['en-GB'], defaultContentLanguage: 'en-GB', localized,
        lessons: [{ code: 'L77', order: 1, localized,
          exhibits: [{ code: 'E119', type: 'IMAGE', localized }] }],
      },
    };
    const run = () => importer.importPackage(manifest, new Map(), {
      onConflict: 'ABORT', reassignCodes: false, actorEmployeeId: null,
    });
    const { courseId } = await run();
    fixtures.track(courseId);
    await expect(run()).rejects.toMatchObject({ code: 'PACKAGE_CONFLICT' });
    const created = await courses.createCourse({ title: 'Sparse import' }, null);
    fixtures.track(created.id);
    expect(numberOf(created.code)).toBeGreaterThan(high);
    await expect(prisma.$transaction(async (tx) => {
      await tx.lesson.create({ data: { courseId, code: 'L888', sortOrder: 2 } });
      throw new Error('abort this import');
    })).rejects.toThrow('abort this import');
    await Promise.all([courses.createLesson(courseId, {}), courses.createLesson(courseId, {})]);
    const lessons = await prisma.lesson.findMany({ where: { courseId }, orderBy: { sortOrder: 'asc' } });
    expect(lessons.map(({ code }) => code)).toEqual(['L77', 'L078', 'L079']);
    await prisma.exhibit.deleteMany({ where: { courseId } });
    await expect(allocate(prisma, exhibitCounterKey(courseId))).resolves.toBe(120);
  });

  it('gives two courses created at the same moment two different C-style codes', async () => {
    const agent = await fixtures.admin();
    const [first, second] = await Promise.all([
      fixtures.createCourse(agent, { title: 'Parallel Alpha' }),
      fixtures.createCourse(agent, { title: 'Parallel Beta' }),
    ]);
    expect(first.code).toMatch(/^C\d{3,}$/);
    expect(second.code).toMatch(/^C\d{3,}$/);
    expect(first.code).not.toBe(second.code);
    // other suites create courses at the same time, so only distinctness can be asserted
  });

  it('ignores a Course ID typed by the Operator and returns the real one', async () => {
    const agent = await fixtures.admin();
    const created = await fixtures.createCourse(agent, {
      title: 'Typed code',
      code: 'my-own-code',
    });
    expect(created.code).toMatch(/^C\d{3,}$/);
  });

  it('skips a code that a package import already took', async () => {
    const agent = await fixtures.admin();
    const peek: SuccessResponse<{ code: string }> = await agent
      .get('/api/backoffice/courses/next-code')
      .expect(200);
    const taken = peek.body.data.code;
    const imported = await prisma.commerceCourse.create({
      data: {
        code: taken,
        slug: `imported-${taken.toLowerCase()}`,
        learningMode: 'VIDEO_AND_TEXT',
        learningLanguages: ['en-GB'],
      },
    });
    fixtures.track(imported.id);

    const created = await fixtures.createCourse(agent, {
      title: 'After import',
    });
    expect(created.code).not.toBe(taken);
    expect(numberOf(created.code)).toBeGreaterThan(numberOf(taken));
  });

  it('creates two courses whose titles have no Latin letters', async () => {
    const agent = await fixtures.admin();
    const first = await fixtures.createCourse(agent, { title: '建模人生' });
    const second = await fixtures.createCourse(agent, { title: '量子世界' });
    expect(first.code).not.toBe(second.code);
    expect(first.slug).not.toBe(second.slug);
    expect(first.slug).toBe(first.code.toLowerCase());
  });

  it('creates two courses with the same title', async () => {
    const agent = await fixtures.admin();
    const first = await fixtures.createCourse(agent, { title: 'Same Title' });
    const second = await fixtures.createCourse(agent, { title: 'Same Title' });
    expect(first.slug).not.toBe(second.slug);
  });

  it('shows the code the next create will assign', async () => {
    const agent = await fixtures.admin();
    // Suites run side by side and any of them may create a course between the peek and the
    // create, so a few tries are allowed; a peek that took the code would never match.
    const seen: string[] = [];
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const peek: SuccessResponse<{ code: string }> = await agent
        .get('/api/backoffice/courses/next-code')
        .expect(200);
      const created = await fixtures.createCourse(agent, { title: 'Peeked' });
      seen.push(`${peek.body.data.code}>${created.code}`);
      if (created.code === peek.body.data.code) return;
    }
    throw new Error(
      `The peeked code was never the one assigned: ${seen.join(', ')}`,
    );
  });

  it('never repeats a code across 20 parallel creates', async () => {
    const agent = await fixtures.admin();
    const created = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        fixtures.createCourse(agent, { title: `Burst ${i}` }),
      ),
    );
    const codes = created.map((course) => course.code);
    expect(new Set(codes).size).toBe(20);
    for (const code of codes) expect(code).toMatch(/^C\d{3,}$/);
  });

  it('answers 400 for a title that is not text', async () => {
    const agent = await fixtures.admin();
    const response = await agent
      .post('/api/backoffice/courses')
      .send({ title: 12345 });
    expect(response.status).toBe(400);
  });

  it('lets a viewer read the next code but not create', async () => {
    const viewer = await fixtures.agentFor('COURSE_CREATOR');
    await viewer.get('/api/backoffice/courses/next-code').expect(200);
    await viewer
      .post('/api/backoffice/courses')
      .send({ title: 'Nope' })
      .expect(403);
  });
});
