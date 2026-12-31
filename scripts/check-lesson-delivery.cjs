// Run from Portal with both checkouts installed. No database or HTTP service required.
// node --require ./scripts/register-tsconfig-paths.cjs --import tsx ../Admin/scripts/check-lesson-delivery.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const server = path.resolve(__dirname, '../server/src/commerce-courses');
const portal = process.cwd();
const { computeCompleteness } = require(path.join(server, 'completeness.ts'));
const { snapshotToCompletenessInput, retainPublishedContentIds } = require(path.join(server, 'version-snapshot.ts'));
const { PortalProjectionService } = require(path.join(server, 'portal-projection.service.ts'));
const { EXHIBIT_COPY_LIMITS, invalidExhibitCopy } = require('../client/src/backoffice/contracts/exhibitCopy.ts');
const { LESSON_COPY_LIMITS, deliveryIssue, lessonCopyIssue } = require(path.join(portal, 'contracts/lesson-delivery.ts'));
const { toProductCourseDetail, lessonForLanguage } = require(path.join(portal, 'lib/adminCourseAdapter.ts'));
const { courseExploration } = require(path.join(portal, 'lib/lessonResources.ts'));
const { buildTextLessonPreview } = require(path.join(portal, 'services/textLessonPreview.ts'));
const { readCatalogueSnapshot, listCourses } = require(path.join(portal, 'services/adminCatalogue.ts'));

const courseId = '00000000-0000-4000-9000-000000000001';
const languages = ['en-GB', 'zh-CN'];
const lessonId = 'lesson';
function fixture() {
  const localizations = languages.map(language => ({
    language, title: 'Course', shortDescription: 'Summary', overview: 'Overview',
    whatYouLearn: ['a', 'b', 'c', 'd'], provides: ['a', 'b', 'c', 'd'].map(title => ({ title })),
  }));
  const lesson = {
    id: lessonId, code: 'L001', sortOrder: 1,
    localizations: languages.map(language => ({
      language, title: 'Lesson', description: 'Summary', videoAssetId: 'video', videoDurationSeconds: 60,
      videoSegments: [{id: 'clip', assetId: 'video', durationSeconds: 60}],
      textHtml: '<p>Prelude</p><h1 data-lp="T1">Read</h1><p>Before</p><figure data-exhibit-code="E001">Map</figure>' +
        '<p>After</p><img alt="a > b" SRC = "/api/backoffice/courses/' + courseId + '/media/word-image">' +
        '<h2>Nested</h2><h1 data-lp="T2">Practice</h1><p>Second segment</p>',
    })),
    exhibits: [{
      code: 'E001', type: 'IMAGE', mediaAssetId: 'picture', thumbnailAssetId: 'thumb', sourceText: 'Museum Archive',
      localized: { 'en-GB': { title: 'Map', description: 'Shanghai' }, 'zh-CN': { title: '地图', description: '上海' } },
    }],
    triggers: languages.map(language => ({ language, timeSeconds: 5, exhibitCode: 'E001', videoSegmentId: 'clip' })),
    learningPoints: languages.flatMap(language => [
      { language, code: 'V1', source: 'VIDEO', timeSeconds: 0, title: 'Intro', videoSegmentId: 'clip', sortOrder: 0 },
      { language, code: 'T1', source: 'TEXT', timeSeconds: null, title: 'Read', anchorHeading: 'Read', sortOrder: 1 },
      { language, code: 'T2', source: 'TEXT', timeSeconds: null, title: 'Practice', anchorHeading: 'Practice', sortOrder: 2 },
    ]),
    questions: [], readings: [{ language: 'en-GB', type: 'BOOK', title: 'Maps', author: 'Museum', whyRecommended: 'Background' }],
  };
  return {formatVersion: 2, course: {
    code: 'C001', slug: 'maps', categoryId: 'cat', coverAssetId: 'cover', learningMode: 'VIDEO_AND_TEXT',
    learningLanguages: languages, defaultContentLanguage: 'en-GB', localizations, lessons: [lesson],
  }};
}

// Use the real published projection, supplying only its persistent rows in memory.
async function publishedCourse(snapshot) {
  const projection = new PortalProjectionService({
    commerceCourse: { findUnique: async () => ({
      id: courseId, liveStatus: 'ONLINE', liveVersionId: 'v1', trialEnabled: false, trialRows: [], plans: [],
    }) },
    courseVersion: { findUnique: async () => ({courseId, snapshotData: snapshot}) },
    courseCatalogueEntry: { findUnique: async () => ({name: 'Science'}) },
    courseMediaAsset: { findFirst: async () => ({storageKey: 'cover'}) },
  });
  const wire = JSON.parse(JSON.stringify(await projection.getCourseById(courseId)));
  return toProductCourseDetail(wire, '2026-12-13');
}

test('BUG-0477: a Chinese outline keeps its lesson copy when only English study text is enabled', async () => {
  const snapshot = fixture();
  snapshot.course.learningMode = 'TEXT_ONLY';
  snapshot.course.learningLanguages = ['en-GB'];
  const source = snapshot.course.lessons[0];
  source.localizations = [
    { language: 'en-GB', title: 'The Enlightenment', description: 'English summary',
      textHtml: '<h1 data-lp="T1">Read</h1><p>English study text</p>' },
    { language: 'zh-CN', title: '启蒙运动', description: '中文课时简介' },
  ];
  source.learningPoints = source.learningPoints.filter(point => point.language === 'en-GB' && point.code === 'T1');
  source.exhibits = [];
  source.triggers = [];

  const course = await publishedCourse(snapshot);
  const lesson = course.sections[0].lessons[0];
  const english = lessonForLanguage(lesson, 'en-GB', course.defaultContentLanguage);
  const outline = lessonForLanguage(lesson, 'zh-CN', course.defaultContentLanguage);
  const preview = lessonForLanguage(lesson, 'en-GB', course.defaultContentLanguage, 'zh-CN');
  assert.deepEqual(course.learningLanguages, ['en-GB']);
  assert.equal(english.title, 'The Enlightenment');
  assert.equal(english.summary, 'English summary');
  assert.ok(english.contents.some(item => item.html?.includes('English study text')));
  for (const localized of [outline, preview]) {
    assert.equal(localized.title, '启蒙运动');
    assert.equal(localized.summary, '中文课时简介');
    assert.deepEqual(localized.contents, english.contents);
  }
});

async function readPublished(snapshot, language) {
  const course = await publishedCourse(snapshot);
  const lesson = lessonForLanguage(course.sections[0].lessons[0], language);
  const { contents } = buildTextLessonPreview(lesson, course.id, true, course);
  assert.deepEqual(contents.map(content => content.type), ['video', 'video', 'text', 'text']);
  const texts = contents.filter(content => content.type === 'text');
  assert.equal(texts.length, 2);
  const [firstText, secondText] = texts;
  assert.equal(firstText.id, 'L001-text-T1');
  assert.equal(firstText.title, 'Read');
  assert.equal(secondText.id, 'L001-text-T2');
  assert.equal(secondText.title, 'Practice');
  assert.match(firstText.html, /^<p>Prelude<\/p><h1>Read<\/h1>/);
  assert.match(firstText.html, /<p>Before<\/p>.*data-exhibit-card.*<p>After<\/p>/);
  assert.match(firstText.html, /<h2>Nested<\/h2>/);
  assert.ok(firstText.html.includes('/assets/word-image?language=' + language));
  assert.equal(secondText.html, '<h1>Practice</h1><p>Second segment</p>');
  assert.deepEqual(secondText.nodes, []);
  return {
    metadata: deliveryIssue(lesson.contents),
    cards: [contents[0].nodes[0], contents[1].nodes[0], firstText.nodes[0], courseExploration(course, language).exhibits[0].node],
  };
}

test('republishing a renumbered lesson preserves both languages’ text anchors in Portal', async () => {
  const live = fixture();
  const edited = fixture();
  edited.course.lessons[0].code = 'L002';
  retainPublishedContentIds(edited, live);
  assert.equal(edited.course.lessons[0].code, 'L002');
  for (const language of languages) await readPublished(edited, language);
  assert.equal(live.course.lessons[0].code, 'L001');
});

test('Admin and Portal use matching field, image and delivery contracts', () => {
  const read = file => fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
  for (const file of ['lesson-delivery.ts', 'inline-images.ts']) {
    assert.equal(read(path.join(server, file)), read(path.join(portal, 'contracts', file)));
  }
  assert.deepEqual(EXHIBIT_COPY_LIMITS, LESSON_COPY_LIMITS);
  for (let code = 0; code < 128; code++) {
    const value = String.fromCharCode(code);
    assert.equal(invalidExhibitCopy(value), Boolean(lessonCopyIssue('title', value)));
  }
});

for (const language of languages) {
  for (const [field, limit] of Object.entries({title: 255, description: 5000, source: 2000})) {
    test(language + ' ' + field + ' boundary, rejected publication, legacy read and corrected release', async () => {
      const snapshot = fixture();
      const exhibit = snapshot.course.lessons[0].exhibits[0];
      const key = field === 'source' ? 'sourceText' : field;
      const target = field === 'source' ? exhibit : exhibit.localized[language];
      const check = () => computeCompleteness(snapshotToCompletenessInput(snapshot, {trialEnabled: false, trialRows: []}));
      const boundary = '字'.repeat(limit - 2) + '🌱';
      for (const value of [boundary, boundary + 'x', 'Corrected']) {
        target[key] = value;
        const result = check();
        const oversize = value.length > limit;
        assert.equal(result.canPublish, !oversize, JSON.stringify(result.issues));
        if (oversize) {
          assert.ok(result.publishBlockerCodes.includes('LESSON_DELIVERY_LIMIT'));
          assert.deepEqual(result.issues.map(item => [item.field, item.language, item.code]), [
            ['exhibits[E001].' + key, field === 'source' ? undefined : language, 'DELIVERY_TEXT_TOO_LONG'],
          ]);
        }
        const { metadata, cards } = await readPublished(snapshot, language);
        assert.equal(metadata, oversize ? 'metadata' : undefined);
        for (const card of cards) {
          assert.equal(card[field], oversize ? '字'.repeat(limit - 2) + '…' : value);
          assert.ok(card.url.endsWith('/assets/picture?language=' + language));
          assert.ok(card.thumbnail.endsWith('/assets/thumb?language=' + language));
        }
        assert.equal(target[key], value);
      }
    });
  }
}

const catalogueIds = Array.from({ length: 201 }, (_, i) => 'c' + String(i).padStart(3, '0'));

function catalogueFixture(t) {
  // Deliberately store the rows out of order. Both APIs page by increasing ID.
  const rows = catalogueIds.map((id, i) => ({
    id, liveStatus: 'ONLINE', liveVersionId: 'v' + i,
    categoryId: 'cat', coverAssetId: null, archivedAt: null,
  })).reverse();
  const snapshots = new Map(rows.map(row => [row.liveVersionId, fixture()]));
  const category = { id: 'cat', name: 'Science' };
  let broken = false, withdrawn = false;
  const page = (afterId, take) => rows.filter(row =>
    (!withdrawn || row.id !== 'c199') && (!afterId || row.id > afterId))
    .sort((a, b) => a.id.localeCompare(b.id)).slice(0, take);
  const version = row => broken && row.id === 'c199' ? {} : snapshots.get(row.liveVersionId);
  const projection = new PortalProjectionService({
    // Resolve the bound cursor and page size, including Prisma SQL fragments.
    // PostgreSQL integration tests cover the SQL itself.
    $queryRaw: async (statement, ...bindings) => {
      const params = (Array.isArray(statement) ? bindings : statement.values)
        .flatMap(value => Array.isArray(value?.values) ? value.values : [value]);
      const take = params.pop();
      if (!Number.isSafeInteger(take) || take < 1 || params.length > 1 ||
          params.some(value => typeof value !== 'string')) throw new Error('Invalid catalogue page');
      return page(params[0], take).map(row => ({ ...row, snapshotData: version(row), category }));
    },
    commerceCourse: { findMany: async ({ where, take }) => page(where.id?.gt, take) },
    courseVersion: { findMany: async ({ where }) => rows.filter(row => where.id.in.includes(row.liveVersionId))
      .map(row => ({ id: row.liveVersionId, courseId: row.id, snapshotData: version(row) })) },
    courseCatalogueEntry: { findMany: async () => [category] },
    courseMediaAsset: { findMany: async () => [] },
  });
  const previous = Object.fromEntries(['PORTAL_COURSE_SOURCE', 'ADMIN_PORTAL_BASE_URL', 'ADMIN_PORTAL_API_TOKEN']
    .map(key => [key, process.env[key]]));
  Object.assign(process.env, { PORTAL_COURSE_SOURCE: 'admin', ADMIN_PORTAL_BASE_URL: 'http://catalogue.invalid',
    ADMIN_PORTAL_API_TOKEN: 'fixture' });
  t.after(() => { for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  } });
  const cursors = [];
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(String(input));
    assert.equal(url.hostname, 'catalogue.invalid');
    assert.equal(url.searchParams.get('paged'), '1');
    assert.equal(url.searchParams.get('limit'), '200');
    const afterId = url.searchParams.get('afterId') || undefined;
    cursors.push(afterId);
    try {
      const data = url.searchParams.get('snapshot') === '1'
        ? await projection.listCourseSnapshot(200, { afterId, includeHidden: url.searchParams.get('audience') === 'enrolled' })
        : await projection.listCourses(200, { afterId });
      return Response.json({ success: true, data });
    } catch { return new Response(null, { status: 503 }); }
  });
  return { cursors, breakPage: () => { broken = true; }, recover: () => { broken = false; },
    withdraw: () => { withdrawn = true; } };
}

test('snapshot pagination crosses a partial page and retains the following course', async t => {
  const fixture = catalogueFixture(t);
  fixture.breakPage();
  const result = await readCatalogueSnapshot(true);
  assert.equal(result.completeness, 'partial');
  assert.deepEqual(result.unavailableIds, ['c199']);
  assert.equal(result.courses.at(-1).id, 'c200');
  assert.deepEqual(result.courses.map(course => course.id), catalogueIds.filter(id => id !== 'c199'));
  assert.deepEqual(fixture.cursors, [undefined, 'c199']);
});

test('snapshot recovery and withdrawal produce complete authoritative scans', async t => {
  const fixture = catalogueFixture(t);
  fixture.breakPage();
  await readCatalogueSnapshot();
  fixture.recover();
  const recovered = await readCatalogueSnapshot();
  assert.equal(recovered.completeness, 'complete');
  assert.equal(recovered.courses.length, 201);
  assert.deepEqual(recovered.courses.map(course => course.id), catalogueIds);
  fixture.withdraw();
  const withdrawn = await readCatalogueSnapshot();
  assert.equal(withdrawn.completeness, 'complete');
  assert.equal(withdrawn.courses.length, 200);
  assert.equal(withdrawn.courses.some(course => course.id === 'c199'), false);
  assert.deepEqual(withdrawn.courses.map(course => course.id), catalogueIds.filter(id => id !== 'c199'));
  assert.deepEqual(fixture.cursors, [undefined, 'c199', undefined, 'c199', undefined, 'c200']);
});

test('legacy catalogue fails instead of silently omitting a broken course', async t => {
  const fixture = catalogueFixture(t);
  fixture.breakPage();
  await assert.rejects(listCourses());
  fixture.recover();
  assert.equal((await listCourses()).length, 201);
});
