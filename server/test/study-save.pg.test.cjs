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
function read({ id }, connection = db) {
  return connection.commerceCourse.findUniqueOrThrow({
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
test('lost response after commit replays the exact receipt after another editor saves', async () => {
  const c = await fixture();
  const foreign = await fixture();
  const unrelatedBefore = await read(foreign, other);
  const editorB = randomUUID();
  const first = {
    ...command({
      titleEn: 'first editor',
      textHtml: '<h1>recovered heading</h1>',
      readings: [{ type: 'Book', title: 'recovered reading' }],
    }),
    expectedVersion: lessonListVersion(c.lessonId, []),
  };
  const lostResponse = new Error('response lost after PostgreSQL commit');
  let committed;
  const disconnectAfterCommit = {
    async $transaction(write, options) {
      committed = await db.$transaction(write, options);
      throw lostResponse;
    },
  };
  await assert.rejects(run(disconnectAfterCommit, c, first), (error) => error === lostResponse);
  const afterCommit = await read(c, other);
  const committedLesson = afterCommit.lessons[0];
  assert.equal(afterCommit.revision, 8);
  assert.equal(afterCommit.revisionBy, actor);
  assert.equal(afterCommit.hasDraft, true);
  assert.equal(committedLesson.studyReceipts.length, 1);
  assert.equal(committedLesson.studyReceipts[0].requestId, first.requestId);
  assert.equal(committedLesson.readings[0].id, committed.accepted.readings[0].id);

  const next = await run(other, c, command({ descEn: 'second editor' }), 8, editorB);
  assert.equal(next.revision, 9);
  const latest = await read(c, other);
  assert.equal(latest.revisionBy, editorB);
  const latestLesson = latest.lessons[0];
  assert.equal(latestLesson.localizations[0].description, 'second editor');
  assert.equal(latestLesson.localizations[0].title, 'first editor');
  assert.equal(latestLesson.localizations[0].textHtml, committed.accepted.textHtml);
  assert.deepEqual(latestLesson.readings, committedLesson.readings);

  await assert.rejects(run(other, c, first, 7, editorB), rejects(412, 'COURSE_STALE'));
  await assert.rejects(
    run(other, c, { ...first, patch: { ...first.patch, titleEn: 'altered retry' } }),
    rejects(409, 'REQUEST_ID_REUSED'),
  );
  await assert.rejects(
    run(other, { id: c.id, lessonId: foreign.lessonId }, first, 9),
    rejects(404, 'LESSON_NOT_FOUND'),
  );
  assert.deepEqual(await run(other, c, first), committed);
  assert.deepEqual(await read(c, other), latest);
  assert.deepEqual(await read(foreign, other), unrelatedBefore);
});

test('title-only save reads no exhibit or video relations', async () => {
  const c = await fixture();
  const traced = new PrismaService({
    datasourceUrl: url,
    log: [{ level: 'query', emit: 'event' }],
  });
  const queries = [];
  traced.$on('query', ({ query }) => queries.push(query));
  try {
    const result = await run(traced, c, command({ titleEn: 'patched title' }));
    assert.equal(result.revision, 8);
    const saved = await read(c, other);
    const location = saved.lessons[0].localizations[0];
    assert.equal(location.title, 'patched title');
    assert.equal(location.description, 'retain');
    assert.equal(location.videoAssetId, c.videoAssetId);
    assert.ok(queries.some((query) => query.includes('"LessonStudyReceipt"')));
    const exhibitReads = queries.filter((query) => /\b(?:FROM|JOIN)\s+"public"\."Exhibit"/i.test(query));
    const videoReads = queries.filter((query) => /\b(?:FROM|JOIN)\s+"public"\."(?:LessonVideoSegment|CourseMediaAsset)"/i.test(query));
    assert.deepEqual(
      [exhibitReads.length, videoReads.length],
      [0, 0],
      'title-only patch touched exhibit/video relations',
    );
  } finally {
    await traced.$disconnect();
  }
});

test('reading patch retains unchanged row version and advances the persisted list token', async () => {
  const c = await fixture();
  for (const [sortOrder, title] of ['retain', 'edit'].entries()) {
    await db.recommendedReading.create({
      data: {
        lessonId: c.lessonId,
        language: 'en-GB',
        type: 'BOOK',
        title,
        author: '',
        whyRecommended: '',
        sortOrder,
      },
    });
  }
  const readList = () => other.recommendedReading.findMany({
    where: { lessonId: c.lessonId },
    orderBy: { sortOrder: 'asc' },
  });
  const rowVersion = async (id) => {
    const [row] = await other.$queryRaw
      `SELECT xmin::text AS version FROM "RecommendedReading" WHERE id = ${id}`;
    return row.version;
  };
  const before = await readList();
  const retainedVersion = await rowVersion(before[0].id);
  const editedVersion = await rowVersion(before[1].id);
  const expectedVersion = lessonListVersion(c.lessonId, before);
  const request = {
    ...command({
      readings: before.map(({ id, title }, i) => ({
        id,
        type: 'Book',
        title: i === 1 ? 'edited' : title,
      })),
    }),
    expectedVersion,
  };
  const result = await run(db, c, request);
  const after = await readList();
  assert.equal(result.revision, 8);
  assert.equal(result.readingVersion, lessonListVersion(c.lessonId, after));
  assert.notEqual(result.readingVersion, expectedVersion);
  assert.deepEqual(after.map(({ id }) => id), before.map(({ id }) => id));
  assert.deepEqual(after[0], before[0]);
  assert.equal(after[1].title, 'edited');
  assert.notEqual(await rowVersion(before[1].id), editedVersion);
  assert.deepEqual(await run(other, c, request), result);
  assert.equal(await rowVersion(before[0].id), retainedVersion, 'unchanged reading was rewritten');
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
    await withEditor(async (agent, app) => {
      const path = '/api/backoffice/courses/' + id;
      await agent
        .post(path + '/publish')
        .set('If-Match', '"r7"')
        .send({})
        .expect(409);
      const { observed, response } = await duringWrite(
        app,
        { id },
        agent
          .post(path + '/publish')
          .set('If-Match', '"r8"')
          .send({}),
        false,
      );
      assert.deepEqual(observed, [8, 'changed']);
      assert.equal(response.status, 200);
      assert.equal(response.headers.etag, '"r9"');
      const published = await read({ id });
      assert.equal(published.revision, 9);
      assert.equal(published.liveVersionId, response.body.data.versionId);
      assert.equal(published.hasDraft, false);
    });
  } finally {
    await db.commerceCourse.update({
      where: { id },
      data: { categoryId: null, coverAssetId: null },
    });
    await db.courseCatalogueEntry.delete({ where: { id: categoryId } });
  }
});

// Real Nest guards, session, parameter decorators, response headers, detail,
// snapshot application and Study command. The only instrumentation pauses a
// transaction after its actual writes and before PostgreSQL sees COMMIT.
async function withEditor(check) {
  assert.ok(
    !require('node:fs').existsSync('.env'),
    'Run from a clean test checkout',
  );
  Object.assign(process.env, {
    DATABASE_URL: url,
    APP_ENV: 'LOCAL',
    NODE_ENV: 'test',
    ADMIN_CAPABILITIES: 'accounts,course',
    SESSION_SECRET: randomUUID(),
  });
  const { NestFactory } = require('@nestjs/core');
  const { createAppModule } = require('../dist/app.module');
  const { configureApp } = require('../dist/common/app-setup');
  const {
    hashPassword,
  } = require('../dist/backoffice/modules/user-authentication/services/password');
  const request = require('supertest');
  const app = await NestFactory.create(createAppModule(['admin']), {
    logger: false,
    abortOnError: false,
  });
  const email = randomUUID() + '@example.invalid';
  const password = 'Test!' + randomUUID();
  try {
    configureApp(app);
    await app.listen(0, '127.0.0.1');
    await db.$executeRaw`
      INSERT INTO employees (login_email, role, account_status, email_verification, email_verified_at, password_hash)
      VALUES (${email}, 'ADMIN', 'ACTIVE', 'VERIFIED', now(), ${await hashPassword(password)})`;
    const agent = request.agent(app.getHttpServer());
    await agent.post('/api/auth/sign-in').send({ email, password }).expect(200);
    await check(agent, app);
  } finally {
    await app.close();
    await db.$executeRaw`DELETE FROM employees WHERE login_email = ${email}`;
  }
}

async function snapshotFixture() {
  const {
    captureVersionSnapshot,
  } = require('../dist/commerce-courses/version-snapshot');
  const c = await fixture();
  const snapshotData = await captureVersionSnapshot(db, c.id);
  snapshotData.course.lessons[0].localizations[0].title = 'restored';
  const version = await db.courseVersion.create({
    data: { courseId: c.id, versionNo: 1, versionLabel: 'V1', snapshotData },
  });
  await db.commerceCourse.update({
    where: { id: c.id },
    data: { liveVersionId: version.id, hasDraft: true },
  });
  return { ...c, versionId: version.id };
}

function pair(detail) {
  const title = detail.lessons[0].localizations.find(
    (row) => row.language === 'en-GB',
  ).title;
  return [detail.revision, title];
}

async function duringWrite(app, c, request, fail) {
  const {
    CommerceCoursesService,
  } = require('../dist/commerce-courses/commerce-courses.service');
  const {
    PublishingService,
  } = require('../dist/commerce-courses/publishing.service');
  const { TrialService } = require('../dist/commerce-courses/trial.service');
  const reader = new CommerceCoursesService(
    other,
    null,
    new PublishingService(other, new TrialService(other), {}),
  );
  const writer = app.get(PrismaService);
  const transaction = writer.$transaction;
  let observed;
  writer.$transaction = (write, options) =>
    transaction.call(
      writer,
      async (tx) => {
        const result = await write(tx);
        observed = pair(await reader.detail(c.id));
        if (fail) throw new Error('rollback before commit');
        return result;
      },
      options,
    );
  try {
    const response = await request;
    assert.ok(observed, 'the real write transaction must run');
    return { observed, response };
  } finally {
    writer.$transaction = transaction;
  }
}

test('restored draft rejects a stale edit and replays an old receipt without rewriting it', async () => {
  const { PublishingService } = require('../dist/commerce-courses/publishing.service');
  const { TrialService } = require('../dist/commerce-courses/trial.service');
  const { draftRevision } = require('../dist/commerce-courses/draft-revision');
  const c = await snapshotFixture();
  const first = command({ titleEn: 'old working draft' });
  const accepted = await run(db, c, first);
  const editorB = randomUUID();
  const beforeRestore = await read(c, other);
  assert.deepEqual(pair(beforeRestore), [8, 'old working draft']);
  const uncommitted = new Error('restore interrupted before commit');
  let visibleDuringRestore;
  const failRestore = {
    courseVersion: db.courseVersion,
    $transaction(write, options) {
      return db.$transaction(async (tx) => {
        await write(tx);
        visibleDuringRestore = pair(await read(c, other));
        throw uncommitted;
      }, options);
    },
  };
  const writeHistory = () => other.courseAuthoringActivity.count({ where: { courseId: c.id } });
  const beforeHistory = await writeHistory();
  const original = new PublishingService(failRestore, new TrialService(db), {});
  await assert.rejects(
    original.restore(c.id, c.versionId, editorB, draftRevision(editorB, 8)),
    (error) => error === uncommitted,
  );
  assert.deepEqual(visibleDuringRestore, [8, 'old working draft']);
  assert.deepEqual(await read(c, other), beforeRestore);
  assert.equal(await writeHistory(), beforeHistory);

  const publisher = new PublishingService(db, new TrialService(db), {});
  let revision;
  const result = await publisher.restore(
    c.id, c.versionId, editorB, draftRevision(editorB, 8, (committed) => { revision = committed; }),
  );
  assert.deepEqual(result, { restoredFrom: 'V1', hasDraft: true });
  assert.equal(revision, 9);
  const restored = await read(c, other);
  assert.deepEqual(pair(restored), [9, 'restored']);
  assert.equal(restored.revisionBy, editorB);
  assert.equal(restored.liveVersionId, c.versionId);
  assert.equal(await writeHistory(), beforeHistory + 1);
  await assert.rejects(
    run(other, c, command({ titleEn: 'stale after restore' }), 8),
    rejects(412, 'COURSE_STALE'),
  );
  assert.deepEqual(await run(other, c, first), accepted);
  assert.deepEqual(await read(c, other), restored);
});

test('a detail read during restore cannot authorize stale Study content against the restored version', async () => {
  await withEditor(async (agent, app) => {
    const c = await snapshotFixture();
    const path = '/api/backoffice/courses/' + c.id;
    const before = await agent.get(path).expect(200);
    assert.deepEqual(pair(before.body.data), [7, 'old']);
    assert.equal(before.headers.etag, '"r7"');
    const { observed, response } = await duringWrite(
      app,
      c,
      agent
        .post(path + '/restore')
        .set('If-Match', before.headers.etag)
        .send({ versionId: c.versionId }),
      false,
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.etag, '"r8"');
    assert.deepEqual(pair((await agent.get(path).expect(200)).body.data), [
      8,
      'restored',
    ]);
    const stale = await agent
      .put(path + '/lessons/' + c.lessonId + '/study')
      .set('If-Match', '"r' + observed[0] + '"')
      .send(command({ titleEn: 'from old draft' }));
    const saved = await read(c);
    assert.deepEqual(
      { observed, status: stale.status, final: pair(saved) },
      {
        observed: [7, 'old'],
        status: 412,
        final: [8, 'restored'],
      },
    );
    assert.equal(saved.lessons[0].studyReceipts.length, 0);
    await agent
      .put(path + '/lessons/' + c.lessonId)
      .set('If-Match', '"r7"')
      .send({ description: 'stale after restore' })
      .expect(409);
    await agent
      .post(path + '/restore')
      .set('If-Match', '"r7"')
      .send({ versionId: c.versionId })
      .expect(409);
    await agent
      .post(path + '/delete-draft')
      .set('If-Match', '"r7"')
      .send({})
      .expect(409);
    assert.deepEqual(pair(await read(c)), [8, 'restored']);
  });
});

test('failed restore and delete-draft expose no provisional ETag, content, revision or history', async () => {
  await withEditor(async (agent, app) => {
    for (const action of ['restore', 'delete-draft']) {
      const c = await snapshotFixture();
      const path = '/api/backoffice/courses/' + c.id;
      const { observed, response } = await duringWrite(
        app,
        c,
        agent
          .post(path + '/' + action)
          .set('If-Match', '"r7"')
          .send({ versionId: c.versionId }),
        true,
      );
      assert.equal(response.status, 500);
      assert.deepEqual(observed, [7, 'old']);
      assert.notEqual(response.headers.etag, '"r8"');
      const saved = await read(c);
      assert.deepEqual(pair(saved), [7, 'old']);
      assert.equal(saved.revisionBy, null);
      assert.equal(saved.hasDraft, true);
      assert.equal(
        await db.courseAuthoringActivity.count({ where: { courseId: c.id } }),
        0,
      );
      const retry = await agent
        .post(path + '/' + action)
        .send({ versionId: c.versionId })
        .expect(200);
      assert.equal(retry.headers.etag, '"r8"');
      assert.deepEqual(pair(await read(c)), [8, 'restored']);
    }
  });
});

test('detail sees one snapshot if Study commits between the course and completeness reads', async () => {
  const {
    CommerceCoursesService,
  } = require('../dist/commerce-courses/commerce-courses.service');
  const {
    PublishingService,
  } = require('../dist/commerce-courses/publishing.service');
  const { TrialService } = require('../dist/commerce-courses/trial.service');
  const c = await fixture();
  const publisher = new PublishingService(db, new TrialService(db), {});
  const complete = publisher.completenessForDraft.bind(publisher);
  const service = new CommerceCoursesService(db, null, publisher);
  let secondRead;
  publisher.completenessForDraft = async (id, tx = db) => {
    await run(other, c, command({ titleEn: 'new' }));
    secondRead = pair(
      await tx.commerceCourse.findUniqueOrThrow({
        where: { id },
        include: { lessons: { include: { localizations: true } } },
      }),
    );
    return complete(id, tx);
  };
  const result = await service.detail(c.id);
  assert.deepEqual(pair(result), [7, 'old']);
  assert.deepEqual(secondRead, [7, 'old']);
  assert.deepEqual(pair(await read(c)), [8, 'new']);
});

test('only proven disjoint legacy fields may share the immediately preceding ETag', async () => {
  await withEditor(async (agent) => {
    const c = await fixture();
    const path = '/api/backoffice/courses/' + c.id;
    const lesson = path + '/lessons/' + c.lessonId;
    const save = (base, body) =>
      agent
        .put(lesson)
        .set('If-Match', '"r' + base + '"')
        .send(body);
    const results = await Promise.all([
      save(7, { title: 'first' }),
      save(7, { description: 'second' }),
    ]);
    for (const response of results) {
      assert.equal(response.status, 200);
      assert.equal(
        response.headers.etag,
        '"r' + response.body.data.revision + '"',
      );
      assert.ok(!('legacyWrite' in response.body.data.lessons[0]));
    }
    const current = await read(c);
    assert.deepEqual(pair(current), [9, 'first']);
    assert.equal(current.lessons[0].localizations[0].description, 'second');
    const marker = await db.lessonLegacyWrite.findUniqueOrThrow({
      where: { lessonId: c.lessonId },
    });
    assert.equal(marker.revision, 9);
    assert.equal(marker.fields.length, 1);
    await save(8, { [marker.fields[0]]: 'overlap' }).expect(409);
    await save(7, { textHtml: null }).expect(409);
    await save(8, { language: 'zh-CN', textHtml: null }).expect(409);
    await save(8, {}).expect(409);
    await save(10, { textHtml: null }).expect(409);
    await db.lessonLegacyWrite.delete({ where: { lessonId: c.lessonId } });
    await save(8, { textHtml: null }).expect(409);
    await save(9, { title: 'legacy' }).expect(200);
    await agent
      .put(lesson + '/study')
      .set('If-Match', '"r10"')
      .send(command({ titleEn: 'study' }))
      .expect(200);
    await save(10, { description: 'stale after study' }).expect(409);
    const final = await read(c);
    assert.deepEqual(pair(final), [11, 'study']);
    assert.equal(final.lessons[0].localizations[0].description, 'second');
  });
});

test('legacy imports commit one ETag with the rows and reject stale re-imports', async () => {
  await withEditor(async (agent, app) => {
    const c = await fixture();
    const path = '/api/backoffice/courses/' + c.id;
    const payload = Buffer.from(
      'Lesson ID,Type,Title,Author,Why\nL001,Book,One,Author,Why',
    );
    const send = () =>
      agent
        .post(path + '/readings/import')
        .set('If-Match', '"r7"')
        .attach('file', payload, 'readings.csv');
    const { observed, response } = await duringWrite(app, c, send(), false);
    assert.deepEqual(observed, [7, 'old']);
    assert.equal(response.status, 201);
    assert.equal(response.headers.etag, '"r8"');
    assert.equal(response.body.data.added, 1);
    await send().expect(409);
    const final = await agent.get(path).expect(200);
    assert.equal(final.headers.etag, '"r8"');
    assert.equal(final.body.data.lessons[0].readings.length, 1);
    assert.equal(final.body.data.lessons[0].readings[0].title, 'One');
  });
});
