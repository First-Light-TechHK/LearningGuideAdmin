// Run only against the freshly migrated, disposable database from the integration runner.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { PrismaService } = require('../dist/prisma/prisma.service');
const {
  StudySaveService,
} = require('../dist/commerce-courses/study-save.service');
const {
  CourseAuthoringService,
} = require('../dist/commerce-courses/course-authoring.service');
const { claimRevision } = require('../dist/commerce-courses/draft-revision');
const {
  lessonListVersion,
} = require('../dist/commerce-courses/lesson-list-version');

const url = process.env.STUDY_TEST_DATABASE_URL;
assert.ok(
  url && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname),
  'Requires a dedicated local STUDY_TEST_DATABASE_URL',
);
const db = new PrismaService({ datasourceUrl: url });
const other = new PrismaService({ datasourceUrl: url });
const actor = randomUUID();
const courses = [];
const run = (connection, course, command, base = 7, who = actor) =>
  new StudySaveService(connection).save(
    course.id,
    course.lessonId,
    who,
    '"r' + base + '"',
    command,
  );
const command = (patch) => ({
  requestId: randomUUID(),
  language: 'en-GB',
  patch,
});
const rejects = (status, code) => (error) =>
  error.getStatus() === status && error.getResponse().code === code;
async function fixture() {
  const id = randomUUID(),
    lessonId = randomUUID(),
    exhibitId = randomUUID(),
    videoAssetId = randomUUID();
  await db.commerceCourse.create({
    data: {
      id,
      code: id,
      slug: id,
      revision: 7,
      learningMode: 'VIDEO_AND_TEXT',
      learningLanguages: ['en-GB', 'zh-CN'],
    },
  });
  courses.push(id);
  await db.courseMediaAsset.create({
    data: {
      id: videoAssetId,
      courseId: id,
      kind: 'VIDEO',
      originalName: 'qa.mp4',
      extension: 'mp4',
      mimeType: 'video/mp4',
      size: 100,
      storageKey: videoAssetId,
    },
  });
  await db.lesson.create({
    data: {
      id: lessonId,
      courseId: id,
      code: 'L001',
      sortOrder: 1,
      localizations: {
        create: {
          language: 'en-GB',
          title: 'old',
          description: 'retain',
          videoAssetId,
          videoDurationSeconds: 30,
        },
      },
    },
  });
  await db.exhibit.create({
    data: {
      id: exhibitId,
      courseId: id,
      lessonId,
      code: 'E001',
      type: 'IMAGE',
      localized: {},
    },
  });
  return { id, lessonId, exhibitId, videoAssetId };
}
function read({ id }) {
  return db.commerceCourse.findUniqueOrThrow({
    where: { id },
    include: {
      lessons: {
        include: {
          localizations: true,
          learningPoints: true,
          readings: true,
          triggers: true,
          studyReceipts: true,
        },
      },
    },
  });
}
before(async () => {
  await Promise.all([db.$connect(), other.$connect()]);
});
after(async () => {
  try {
    // Only rows owned by this test, even if another test shares the cluster.
    await db.lesson.deleteMany({ where: { courseId: { in: courses } } });
    await db.commerceCourse.deleteMany({ where: { id: { in: courses } } });
  } finally {
    await Promise.all([db.$disconnect(), other.$disconnect()]);
  }
});
test('two independent pools: same employee, one commit, rejected edit keeps revision 8', async () => {
  const course = await fixture();
  const inputs = [command({ titleEn: 'A' }), command({ titleEn: 'B' })];
  const outcomes = await Promise.allSettled([
    run(db, course, inputs[0]),
    run(other, course, inputs[1]),
  ]);
  const winner = outcomes.findIndex((x) => x.status === 'fulfilled');
  assert.notEqual(winner, -1);
  const loser = outcomes[1 - winner];
  assert.equal(loser.status, 'rejected');
  assert.ok(rejects(412, 'COURSE_STALE')(loser.reason));
  assert.equal(loser.reason.getResponse().details.revision, 8);
  const state = await read(course);
  assert.equal(state.revision, 8);
  assert.equal(
    state.lessons[0].localizations[0].title,
    inputs[winner].patch.titleEn,
  );
  assert.equal(state.lessons[0].studyReceipts.length, 1);
});
test('last reading check rolls back text, video, trigger, author, revision and receipts; same request retries and replays after r9', async () => {
  const c = await fixture();
  const segment = 'legacy:' + c.lessonId + ':en-GB';
  const body = {
    ...command({
      titleEn: 'saved',
      descZh: '新的',
      textHtml: '<h1>marker</h1>',
      points: [{ title: 'V', videoSegmentId: segment, timeSeconds: 3 }],
      triggers: [
        { exhibitId: c.exhibitId, timeSeconds: 5, videoSegmentId: segment },
      ],
      readings: [{ type: 'Book', title: ' item ' }],
    }),
    expectedVersion: lessonListVersion(c.lessonId, []),
  };
  // A competing legacy list edit invalidates exactly the last check.
  const hold = await db.recommendedReading.create({
    data: {
      lessonId: c.lessonId,
      type: 'BOOK',
      language: 'en-GB',
      title: 'hold',
      author: '',
      whyRecommended: '',
      sortOrder: 1,
    },
  });
  const before = await read(c);
  await assert.rejects(run(db, c, body), rejects(409, 'LESSON_LIST_STALE'));
  assert.deepEqual(await read(c), before);
  await db.recommendedReading.delete({ where: { id: hold.id } });
  const [a, b] = await Promise.all([run(db, c, body), run(other, c, body)]);
  assert.deepEqual(a, b);
  assert.equal(a.revision, 8);
  assert.match(a.accepted.textHtml, /data-lp="T1"/);
  const state = await read(c);
  const lesson = state.lessons[0];
  assert.equal(lesson.learningPoints.length, 2);
  assert.equal(lesson.triggers[0].exhibitId, c.exhibitId);
  assert.equal(lesson.triggers[0].videoSegmentId, segment);
  assert.equal(
    lesson.localizations.find((x) => x.language === 'en-GB').description,
    'retain',
  );
  assert.equal(lesson.readings[0].id, a.accepted.readings[0].id);
  assert.equal(lesson.readings[0].title, 'item');
  assert.equal(lesson.studyReceipts.length, 1);
  assert.doesNotMatch(JSON.stringify(lesson.studyReceipts), /marker|item/);
  await run(db, c, command({ descEn: '', titleEn: '' }), 8);
  const latest = await read(c);
  assert.equal(
    latest.lessons[0].localizations.find((x) => x.language === 'en-GB').title,
    '',
  );
  assert.deepEqual(await run(other, c, body), a);
  await assert.rejects(
    run(other, c, { ...body, patch: { ...body.patch, titleEn: 'other' } }),
    rejects(409, 'REQUEST_ID_REUSED'),
  );
  await assert.rejects(
    run(other, c, body, 7, randomUUID()),
    rejects(412, 'COURSE_STALE'),
  );
  await assert.rejects(
    run(other, c, body, 7, null),
    (e) => e.getStatus() === 401,
  );
  assert.deepEqual(await read(c), latest);
});
test('foreign references, duplicate and out-of-scope row IDs cannot change data', async () => {
  const c = await fixture(),
    foreign = await fixture();
  const established = await run(db, c, command({ points: [{ title: 'old' }] }));
  const point = established.accepted.points[0];
  const before = await read(c);
  for (const patch of [
    { triggers: [{ exhibitId: foreign.exhibitId }] },
    {
      textHtml: '<figure data-exhibit-id="' + foreign.exhibitId + '"></figure>',
    },
    { points: [point, point] },
    { points: [{ id: randomUUID() }] },
    { points: [{ videoSegmentId: 'legacy:' + foreign.lessonId + ':en-GB' }] },
  ]) {
    await assert.rejects(
      run(db, c, command(patch), 8),
      (e) => e.getStatus() === 400,
    );
    assert.deepEqual(await read(c), before);
  }
});
test('conditional legacy writes reject stale same actor, rollback on error; unversioned writes still advance revision', async () => {
  const c = await fixture(),
    service = new CourseAuthoringService(other);
  await run(db, c, command({ titleEn: 'new' }));
  const legacy = (expected, rows = []) =>
    service.saveTriggers(c.id, c.lessonId, 'en-GB', rows, async (tx, id) => {
      await claimRevision(tx, id, actor, expected);
      return () => {};
    });
  await assert.rejects(legacy(7), rejects(409, 'COURSE_STALE'));
  await assert.rejects(
    legacy(8, [{ exhibitId: randomUUID() }]),
    rejects(400, 'EXHIBIT_NOT_IN_LESSON'),
  );
  assert.equal((await read(c)).revision, 8);
  await legacy(null);
  assert.equal((await read(c)).revision, 9);
  await assert.rejects(
    run(db, c, command({ titleEn: 'stale' }), 8),
    rejects(412, 'COURSE_STALE'),
  );
});

test('a study commit between publish preflight and the row lock prevents an obsolete publication', async () => {
  const source = require('../../client/tests/fixtures/course-completeness-low3.detail.json');
  const {
    PublishingService,
  } = require('../dist/commerce-courses/publishing.service');
  const { TrialService } = require('../dist/commerce-courses/trial.service');
  const { id, lessonId, exhibitId } = await fixture();
  const categoryId = randomUUID();
  const coverAssetId = randomUUID();
  const original = source.lessons[0];
  await db.courseCatalogueEntry.create({
    data: { id: categoryId, name: categoryId },
  });
  try {
    await db.courseMediaAsset.create({
      data: {
        id: coverAssetId,
        courseId: id,
        kind: 'IMAGE',
        originalName: 'cover.png',
        extension: 'png',
        mimeType: 'image/png',
        size: 100,
        storageKey: coverAssetId,
      },
    });
    await db.commerceCourse.update({
      where: { id },
      data: {
        categoryId,
        coverAssetId,
        hasDraft: true,
        learningMode: source.learningMode,
        learningLanguages: source.learningLanguages,
        localizations: {
          create: source.localizations.map(
            ({
              language,
              title,
              shortDescription,
              overview,
              whatYouLearn,
              provides,
            }) => ({
              language,
              title,
              shortDescription,
              overview,
              whatYouLearn,
              provides,
            }),
          ),
        },
      },
    });
    await db.exhibit.delete({ where: { id: exhibitId } });
    await db.lessonLocalization.deleteMany({ where: { lessonId } });
    await db.lesson.update({
      where: { id: lessonId },
      data: {
        localizations: {
          create: original.localizations.map(
            ({
              language,
              title,
              description,
              textHtml,
              textLearningPoints,
            }) => ({
              language,
              title,
              description,
              textHtml,
              textLearningPoints,
            }),
          ),
        },
        readings: {
          create: original.readings.map(({ id, lessonId, ...row }) => row),
        },
        learningPoints: {
          create: original.learningPoints.map(
            ({ id, lessonId, ...row }) => row,
          ),
        },
      },
    });
    const publisher = new PublishingService(db, new TrialService(db), {});
    // Keep both production reads and all validations, interposing a second
    // connection solely at the boundary between preflight and FOR UPDATE.
    const preflight = publisher.completenessForDraft.bind(publisher);
    let checked = false;
    publisher.completenessForDraft = async (...args) => {
      const actual = await preflight(...args);
      assert.equal(
        actual.canPublish,
        true,
        JSON.stringify(actual.publishBlockerCodes),
      );
      assert.equal(checked, false);
      checked = true;
      await run(
        other,
        { id, lessonId },
        command({ titleEn: 'changed', descZh: 'changed' }),
      );
      return actual;
    };
    await assert.rejects(
      publisher.publish(id, null, { notifyLearners: false }),
      rejects(409, 'COURSE_CHANGED'),
    );
    assert.equal(checked, true);
    const course = await read({ id });
    assert.equal(course.revision, 8);
    assert.equal(course.liveVersionId, null);
    assert.equal(await db.courseVersion.count({ where: { courseId: id } }), 0);
    const rows = course.lessons[0].localizations;
    assert.equal(rows.find((x) => x.language === 'en-GB').title, 'changed');
    assert.equal(
      rows.find((x) => x.language === 'zh-CN').description,
      'changed',
    );
  } finally {
    await db.commerceCourse.update({
      where: { id },
      data: { categoryId: null, coverAssetId: null },
    });
    await db.courseCatalogueEntry.delete({ where: { id: categoryId } });
  }
});
