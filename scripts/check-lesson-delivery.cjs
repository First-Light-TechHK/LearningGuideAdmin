// Run from Portal with both checkouts installed. No database or HTTP service required.
// node --require ./scripts/register-tsconfig-paths.cjs --import tsx ../Admin/scripts/check-lesson-delivery.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const server = path.resolve(__dirname, '../server/src/commerce-courses');
const portal = process.cwd();
const { computeCompleteness } = require(path.join(server, 'completeness.ts'));
const { snapshotToCompletenessInput } = require(path.join(server, 'version-snapshot.ts'));
const { PortalProjectionService } = require(path.join(server, 'portal-projection.service.ts'));
const { EXHIBIT_COPY_LIMITS, invalidExhibitCopy } = require('../client/src/backoffice/contracts/exhibitCopy.ts');
const { LESSON_COPY_LIMITS, deliveryIssue, lessonCopyIssue } = require(path.join(portal, 'contracts/lesson-delivery.ts'));
const { toProductCourseDetail, lessonForLanguage } = require(path.join(portal, 'lib/adminCourseAdapter.ts'));
const { courseExploration } = require(path.join(portal, 'lib/lessonResources.ts'));
const { buildTextLessonPreview } = require(path.join(portal, 'services/textLessonPreview.ts'));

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
      textHtml: '<h1 data-lp="T1">Read</h1><p>Before</p><figure data-exhibit-code="E001">Map</figure>' +
        '<p>After</p><img alt="a > b" SRC = "/api/backoffice/courses/' + courseId + '/media/word-image">',
    })),
    exhibits: [{
      code: 'E001', type: 'IMAGE', mediaAssetId: 'picture', thumbnailAssetId: 'thumb', sourceText: 'Museum Archive',
      localized: { 'en-GB': { title: 'Map', description: 'Shanghai' }, 'zh-CN': { title: '地图', description: '上海' } },
    }],
    triggers: languages.map(language => ({ language, timeSeconds: 5, exhibitCode: 'E001', videoSegmentId: 'clip' })),
    learningPoints: languages.map(language => ({
      language, code: 'V1', source: 'VIDEO', timeSeconds: 0, title: 'Intro', videoSegmentId: 'clip',
    })),
    questions: [], readings: [{ language: 'en-GB', type: 'BOOK', title: 'Maps', author: 'Museum', whyRecommended: 'Background' }],
  };
  return {formatVersion: 2, course: {
    code: 'C001', slug: 'maps', categoryId: 'cat', coverAssetId: 'cover', learningMode: 'VIDEO_AND_TEXT',
    learningLanguages: languages, defaultContentLanguage: 'en-GB', localizations, lessons: [lesson],
  }};
}

// Use the real published projection, supplying only its persistent rows in memory.
async function readPublished(snapshot, language) {
  const projection = new PortalProjectionService({
    commerceCourse: { findUnique: async () => ({
      id: courseId, liveStatus: 'ONLINE', liveVersionId: 'v1', trialEnabled: false, trialRows: [], plans: [],
    }) },
    courseVersion: { findUnique: async () => ({courseId, snapshotData: snapshot}) },
    courseCatalogueEntry: { findUnique: async () => ({name: 'Science'}) },
    courseMediaAsset: { findFirst: async () => ({storageKey: 'cover'}) },
  });
  const wire = JSON.parse(JSON.stringify(await projection.getCourseById(courseId)));
  const course = toProductCourseDetail(wire, '2026-12-13');
  const lesson = lessonForLanguage(course.sections[0].lessons[0], language);
  const { contents } = buildTextLessonPreview(lesson, course.id, true, course);
  assert.deepEqual(contents.map(content => content.type), ['video', 'video', 'text']);
  const text = contents[2];
  assert.match(text.html, /<p>Before<\/p>.*data-exhibit-card.*<p>After<\/p>/);
  assert.ok(text.html.includes('/assets/word-image?language=' + language));
  return {
    metadata: deliveryIssue(lesson.contents),
    cards: [contents[0].nodes[0], contents[1].nodes[0], text.nodes[0], courseExploration(course, language).exhibits[0].node],
  };
}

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
