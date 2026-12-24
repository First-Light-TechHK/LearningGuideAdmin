import { PortalProjectionService } from './portal-projection.service';
import { computeCompleteness } from './completeness';
import { snapshotToCompletenessInput, type VersionSnapshot } from './version-snapshot';

function buildSnapshot(
  overrides?: Partial<VersionSnapshot['course']>,
): VersionSnapshot {
  return {
    formatVersion: 2,
    capturedAt: '2026-12-02T00:00:00.000Z',
    course: {
      code: 'C012',
      slug: 'workplace-communication',
      categoryId: 'cat-1',
      coverAssetId: 'cover-1',
      learningMode: 'VIDEO_AND_TEXT',
      defaultContentLanguage: 'en-GB',
      learningLanguages: ['en-GB', 'zh-CN'],
      localizations: [
        {
          language: 'en-GB',
          title: 'Workplace Communication',
          shortDescription: 'Build structured communication skills.',
          overview: 'Full overview',
          whatYouLearn: ['Structured expression'],
          provides: [
            'Video & text dual-mode learning',
            { type: 'EXHIBITS', title: 'Curated exhibits' },
            '   ',
          ],
        },
      ],
      lessons: [
        {
          id: 'lesson-1',
          code: 'L001',
          sortOrder: 1,
          localizations: [
            {
              language: 'en-GB',
              title: 'Lesson 1 EN',
              description: 'Summary',
              videoAssetId: 'asset-video-en',
              videoDurationSeconds: 434,
              textHtml: '<h1 data-lp="T1">Intro</h1><p>Body</p>',
              textLearningPoints: [],
            },
          ],
          exhibits: [
            {
              code: 'E001',
              sortOrder: 1,
              type: 'IMAGE',
              mediaAssetId: 'asset-img-1',
              thumbnailAssetId: 'asset-img-1',
              sourceText: null,
              localized: {
                'en-GB': {
                  title: 'Communication Pyramid',
                  description: 'Diagram',
                },
                'zh-CN': { title: '沟通金字塔', description: '图示' },
              },
            },
            {
              code: 'E002',
              sortOrder: 2,
              type: 'VIDEO',
              mediaAssetId: 'asset-vid-ex',
              thumbnailAssetId: 'asset-thumb-ex',
              sourceText: null,
              localized: {
                'en-GB': { title: 'Meeting Clip', description: 'Example' },
              },
            },
          ],
          learningPoints: [
            {
              language: 'en-GB',
              code: 'V1',
              title: 'Structured Expression',
              source: 'VIDEO',
              timeSeconds: 15,
              anchorHeading: null,
              sortOrder: 0,
            },
            {
              language: 'en-GB',
              code: 'V2',
              title: 'Active Listening',
              source: 'VIDEO',
              timeSeconds: 200,
              anchorHeading: null,
              sortOrder: 1,
            },
            {
              language: 'zh-CN',
              code: 'V1',
              title: '结构化表达',
              source: 'VIDEO',
              timeSeconds: 10,
              anchorHeading: null,
              sortOrder: 0,
            },
          ],
          triggers: [
            { exhibitCode: 'E001', language: 'en-GB', timeSeconds: 45 },
            { exhibitCode: 'E002', language: 'en-GB', timeSeconds: 240 },
          ],
          readings: [],
          questions: [],
          applicationTest: null,
        },
      ],
      ...overrides,
    },
  };
}

describe('PortalProjectionService provides and video learning points (BUG-0403, BUG-0401)', () => {
  it('projects each trial media variant by content language and keeps the default fields for older Portal clients', async () => {
    const snapshot = buildSnapshot();
    snapshot.course.lessons[0].localizations[0].textHtml =
      '<h1 data-lp="T1">Intro</h1><p>Public EN</p><h1 data-lp="T2">Outro</h1><p>Paid EN</p>';
    snapshot.course.lessons[0].questions = [{ code: 'K-0101', question: 'What is a model?', referenceAnswer: 'A representation.', sortOrder: 0, enabled: true }];
    snapshot.course.lessons[0].understandingByLanguage = {
      'zh-CN': {
        questions: [{ code: 'K-0102', question: '什么是模型？', referenceAnswer: '简化表示。', sortOrder: 0, enabled: true }],
        applicationTest: { scenario: '比较降雨模型。', referenceAnswer: '说明你的选择。', enabled: true },
      },
    };
    snapshot.course.localizations.push({ language: 'zh-CN', title: '职场沟通', shortDescription: '提升结构化沟通能力。', overview: '中文课程介绍', whatYouLearn: [], provides: [] });
    snapshot.course.lessons[0].learningPoints.push(
      { language: 'en-GB', code: 'T1', title: 'First', source: 'TEXT', timeSeconds: null, anchorHeading: null, sortOrder: 0 },
      { language: 'zh-CN', code: 'T2-ZH', title: '第二节', source: 'TEXT', timeSeconds: null, anchorHeading: null, sortOrder: 1 },
    );
    snapshot.course.lessons[0].localizations.push({
      language: 'zh-CN',
      title: '第 1 课',
      description: '中文简介',
      videoAssetId: 'asset-video-zh',
      videoDurationSeconds: 390,
      textHtml: '<h1 data-lp="T1-ZH">第一节</h1><p>中文一</p><h1 data-lp="T2-ZH">第二节</h1><p>中文二</p><h1 data-lp="T3-ZH">第三节</h1><p>付费内容</p>',
      textLearningPoints: [],
    });
    const prisma = {
      commerceCourse: { findUnique: jest.fn().mockResolvedValue({
        id: 'course-uuid-1', slug: 'workplace-communication', code: 'C012', subtitle: null,
        level: null, tags: [], referencePrice: 0, discount: 0, liveStatus: 'ONLINE',
        archivedAt: null, liveVersionId: 'ver-1', category: null, cover: null,
        localizations: snapshot.course.localizations, trialEnabled: true,
        lessons: [{ id: 'lesson-1', learningPoints: [{ id: 'lp-zh', language: 'zh-CN', code: 'T2-ZH' }] }],
        trialRows: [{ lessonId: 'lesson-1', status: 'READY', videoCutoffSeconds: 4,
          textCutoffLearningPointId: 'lp-en', confirmedTextCutoffCode: 'T1',
          videoCutoffByLanguage: { 'en-GB': 4, 'zh-CN': 3 },
          textCutoffByLanguage: { 'en-GB': 'lp-en', 'zh-CN': 'lp-zh' } }], plans: [],
      }) },
      courseVersion: { findUnique: jest.fn().mockResolvedValue({ courseId: 'course-uuid-1', snapshotData: snapshot }) },
      courseCatalogueEntry: { findUnique: jest.fn().mockResolvedValue(null) },
      courseMediaAsset: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    const service = new PortalProjectionService(prisma as never);
    const detail = await service.getCourseById('course-uuid-1');
    expect(detail!.sections[0].lessons[0].assessmentByLanguage).toEqual({
      'en-GB': { knowledge: [{ id: 'K-0101', prompt: 'What is a model?', referenceAnswer: 'A representation.' }], application: null },
      'zh-CN': {
        knowledge: [{ id: 'K-0102', prompt: '什么是模型？', referenceAnswer: '简化表示。' }],
        application: {
          id: 'L001',
          revision: expect.stringMatching(/^[a-f0-9]{64}$/) as string,
          paragraphs: ['比较降雨模型。'],
          reference: ['说明你的选择。'],
        },
      },
    });
    const lesson = detail!.sections[0].lessons[0] as any;
    expect(detail).toMatchObject({ title: 'Workplace Communication', titlesByLanguage: { 'en-GB': 'Workplace Communication', 'zh-CN': '职场沟通' } });
    expect(lesson).toMatchObject({ title: 'Lesson 1 EN', titlesByLanguage: { 'en-GB': 'Lesson 1 EN', 'zh-CN': '第 1 课' } });
    expect(lesson.contents[0].url).toContain('asset-video-en');
    expect(lesson.trial.videoCutoffSeconds).toBe(4);
    expect(lesson.mediaByLanguage['en-GB']).toMatchObject({
      durationSeconds: 434, videoCutoffSeconds: 4, textCutoffLearningPointId: 'lp-en',
    });
    expect(lesson.mediaByLanguage['en-GB'].contents[0].url).toContain('asset-video-en');
    expect(lesson.mediaByLanguage['zh-CN']).toMatchObject({
      durationSeconds: 390, videoCutoffSeconds: 3, textCutoffLearningPointId: 'lp-zh',
    });
    expect(lesson.mediaByLanguage['zh-CN'].contents[0].url).toContain('asset-video-zh');
    const englishText = lesson.mediaByLanguage['en-GB'].contents.find((item: { type: string }) => item.type === 'text');
    const chineseText = lesson.mediaByLanguage['zh-CN'].contents.find((item: { type: string }) => item.type === 'text');
    expect(englishText.html).toContain('Paid EN');
    expect(englishText.previewHtml).toBe('<h1 data-lp="T1">Intro</h1><p>Public EN</p>');
    expect(chineseText.html).toContain('付费内容');
    expect(chineseText.previewHtml).toBe('<h1 data-lp="T1-ZH">第一节</h1><p>中文一</p><h1 data-lp="T2-ZH">第二节</h1><p>中文二</p>');
    snapshot.course.learningLanguages = ['en-GB'];
    const singleLanguageDetail = await service.getCourseById('course-uuid-1');
    expect((singleLanguageDetail!.sections[0].lessons[0] as any).mediaByLanguage).not.toHaveProperty('zh-CN');
  });

  it('projects localized course information only from the published version, including custom item removals', async () => {
    const first = buildSnapshot();
    first.course.localizations[0].licensor = 'School A';
    Object.assign(first.course.localizations[0], { professorName: 'Professor A' });
    first.course.localizations[0].provides = ['Dual mode', 'Custom credit'];
    first.course.localizations.push({
      language: 'zh-CN', title: '中文课程', shortDescription: '中文简介',
      overview: '中文完整概览', whatYouLearn: ['目标'], provides: [{ text: '双模式' }, { title: '自定义署名' }],
    });
    const next = structuredClone(first);
    next.course.localizations[0].licensor = null;
    Object.assign(next.course.localizations[0], { professorName: '  ' });
    Object.assign(next.course.localizations[1], { professorName: ' 刘教授 ' });
    next.course.localizations[1].licensor = '学院乙';
    next.course.localizations[0].provides = ['Dual mode'];
    next.course.localizations[1].provides = [{ text: '双模式' }];
    const row = { id: 'course', slug: 'course', code: 'C014', liveStatus: 'ONLINE', liveVersionId: 'first',
      localizations: next.course.localizations, trialRows: [], plans: [] };
    const versions: Record<string, VersionSnapshot> = { first, next };
    const service = new PortalProjectionService({
      commerceCourse: { findUnique: async () => row },
      courseVersion: { findUnique: async ({ where }: { where: { id: string } }) =>
        ({ courseId: row.id, snapshotData: versions[where.id] }) },
      courseCatalogueEntry: { findUnique: async () => null },
      courseMediaAsset: { findFirst: async () => null },
    } as never);
    expect(await service.getCourseById(row.id)).toMatchObject({
      provides: [{ title: 'Dual mode' }, { title: 'Custom credit' }],
      detailByLanguage: {
        'en-GB': { licensor: 'School A', professorName: 'Professor A' },
        'zh-CN': { shortDescription: '中文简介', overview: '中文完整概览', whatYouLearn: ['目标'],
          provides: [{ title: '双模式' }, { title: '自定义署名' }] },
      },
    });
    row.liveVersionId = 'next';
    const updated = await service.getCourseById(row.id);
    expect(updated?.detailByLanguage['en-GB']).not.toHaveProperty('licensor');
    expect(updated?.detailByLanguage['en-GB']).not.toHaveProperty('professorName');
    expect(updated?.detailByLanguage['zh-CN']).toHaveProperty('professorName', '刘教授');
    expect(updated?.detailByLanguage['zh-CN'].licensor).toBe('学院乙');
    expect(updated).toMatchObject({
      provides: [{ title: 'Dual mode' }],
      detailByLanguage: { 'en-GB': { provides: [{ title: 'Dual mode' }] }, 'zh-CN': { provides: [{ title: '双模式' }] } },
    });
  });

  it('normalizes string and object provides and projects video learning points with startSeconds and unique localized nodes', async () => {
    const snapshot = buildSnapshot();
    const prisma = {
      commerceCourse: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'course-uuid-1',
          slug: 'workplace-communication',
          code: 'C012',
          subtitle: null,
          level: null,
          tags: [],
          referencePrice: 0,
          discount: 0,
          liveStatus: 'ONLINE',
          archivedAt: null,
          liveVersionId: 'ver-1',
          category: { name: 'Science', localized: {} },
          cover: { storageKey: 'cover.png' },
          localizations: snapshot.course.localizations,
          trialEnabled: false,
          trialRows: [],
          plans: [],
        }),
      },
      courseVersion: {
        findUnique: jest.fn().mockResolvedValue({
          courseId: 'course-uuid-1',
          snapshotData: snapshot,
        }),
      },
      courseCatalogueEntry: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'cat-1',
          name: 'Science',
          localized: {},
        }),
      },
      courseMediaAsset: {
        findFirst: jest.fn().mockResolvedValue({
          storageKey: 'cover.png',
          extension: 'png',
          size: 12,
        }),
      },
    };

    const service = new PortalProjectionService(prisma as never);
    const detail = await service.getCourseById('course-uuid-1');
    expect(detail).not.toBeNull();
    expect(detail?.provides).toEqual([
      { title: 'Video & text dual-mode learning' },
      { type: 'EXHIBITS', title: 'Curated exhibits' },
    ]);

    const contents = detail!.sections[0].lessons[0].contents as Array<{
      id: string;
      title: string;
      type: string;
      startSeconds?: number;
      url?: string;
      nodes: Array<{ id: string; title: string; triggerTime: number }>;
    }>;

    const videos = contents.filter((item) => item.type === 'video');
    expect(videos).toHaveLength(2);
    expect(videos[0]).toMatchObject({
      id: 'L001-video-V1',
      title: 'Structured Expression',
      startSeconds: 15,
      url: '/api/portal/v1/media/course-uuid-1/assets/asset-video-en',
    });
    expect(videos[0].nodes).toEqual([
      expect.objectContaining({
        id: 'E001',
        title: 'Communication Pyramid',
        triggerTime: 45,
      }),
    ]);

    expect(videos[1]).toMatchObject({
      id: 'L001-video-V2',
      title: 'Active Listening',
      startSeconds: 200,
    });
    expect(videos[1].nodes).toEqual([
      expect.objectContaining({
        id: 'E002',
        title: 'Meeting Clip',
        triggerTime: 240,
      }),
    ]);

    // Every content ID and node ID across the lesson must be unique (Portal validation contract).
    const allIds = [
      ...contents.map((c) => c.id),
      ...contents.flatMap((c) => c.nodes.map((n) => n.id)),
    ];
    expect(new Set(allIds).size).toBe(allIds.length);
  });

  it('falls back to a single video content item titled with the lesson title when no video learning points exist', async () => {
    const snapshot = buildSnapshot();
    snapshot.course.lessons[0].learningPoints = [];
    const prisma = {
      commerceCourse: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'course-uuid-1',
          slug: 'workplace-communication',
          code: 'C012',
          subtitle: null,
          level: null,
          tags: [],
          referencePrice: 0,
          discount: 0,
          liveStatus: 'ONLINE',
          archivedAt: null,
          liveVersionId: 'ver-1',
          category: null,
          cover: null,
          localizations: snapshot.course.localizations,
          trialEnabled: false,
          trialRows: [],
          plans: [],
        }),
      },
      courseVersion: {
        findUnique: jest.fn().mockResolvedValue({
          courseId: 'course-uuid-1',
          snapshotData: snapshot,
        }),
      },
      courseCatalogueEntry: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'cat-1',
          name: 'Science',
          localized: {},
        }),
      },
      courseMediaAsset: {
        findFirst: jest.fn().mockResolvedValue({
          storageKey: 'cover.png',
          extension: 'png',
          size: 12,
        }),
      },
    };

    const service = new PortalProjectionService(prisma as never);
    const detail = await service.getCourseById('course-uuid-1');
    const videos = (
      detail!.sections[0].lessons[0].contents as Array<{
        id: string;
        title: string;
        type: string;
        nodes: Array<{ id: string }>;
      }>
    ).filter((item) => item.type === 'video');

    expect(videos).toHaveLength(1);
    expect(videos[0].id).toBe('L001-video');
    expect(videos[0].title).toBe('Lesson 1 EN');
    expect(videos[0].nodes.map((n) => n.id)).toEqual(['E001', 'E002']);
  });
});

describe('course preview policy in the live projection', () => {
  it.each([
    [false, 'READY', false],
    [true, 'NEEDS_CONFIRMATION', false],
    [true, 'READY', true],
  ] as const)(
    'requires both the switch (%s) and a ready lesson (%s)',
    async (trialEnabled, status, allowed) => {
      const snapshot = buildSnapshot();
      const prisma = {
        commerceCourse: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'course-uuid-1',
            liveStatus: 'ONLINE',
            liveVersionId: 'ver-1',
            localizations: snapshot.course.localizations,
            trialEnabled,
            trialRows: [
              { lessonId: 'lesson-1', status, videoCutoffSeconds: 9 },
            ],
            plans: [],
          }),
        },
        courseVersion: {
          findUnique: jest.fn().mockResolvedValue({
            courseId: 'course-uuid-1',
            snapshotData: snapshot,
          }),
        },
        courseCatalogueEntry: { findUnique: jest.fn().mockResolvedValue(null) },
        courseMediaAsset: { findFirst: jest.fn().mockResolvedValue(null) },
      };
      const service = new PortalProjectionService(prisma as never);
      const detail = await service.getCourseById('course-uuid-1');
      expect(detail?.trial).toEqual({
        enabled: trialEnabled,
        lessonIds: allowed ? ['lesson-1'] : [],
      });
      const lesson = detail!.sections[0].lessons[0];
      expect(lesson.isPublic).toBe(allowed);
      expect(lesson.trial?.videoCutoffSeconds ?? null).toBe(allowed ? 9 : null);
      expect(lesson.mediaByLanguage['en-GB'].videoCutoffSeconds).toBe(
        allowed ? 9 : null,
      );
    },
  );
});

describe('published Study & Exploration visibility', () => {
  function legacyProjectionFixture() {
    const snapshot = buildSnapshot({ learningMode: 'VIDEO_ONLY' });
    snapshot.course.localizations = ['en-GB', 'zh-CN'].map((language) => ({
      language,
      title: 'Course title',
      shortDescription: 'Summary',
      overview: 'Overview',
      whatYouLearn: ['One', 'Two', 'Three', 'Four'],
      provides: ['One', 'Two', 'Three', 'Four'],
    }));
    const complete = snapshot.course.lessons[0];
    complete.localizations = ['en-GB', 'zh-CN'].map((language) => ({
      language,
      title: 'Complete lesson',
      description: 'Summary',
      videoAssetId: 'complete-' + language,
      videoDurationSeconds: 120,
      textHtml: null,
      textLearningPoints: [],
    }));
    complete.learningPoints = complete.localizations.map(({ language }) => ({
      language,
      code: 'V1',
      title: 'Start here',
      source: 'VIDEO',
      timeSeconds: 0,
      anchorHeading: null,
      sortOrder: 0,
    }));
    complete.exhibits = [];
    complete.triggers = [];
    complete.readings = [{
      language: 'en-GB', type: 'BOOK', title: 'A book', author: 'An author',
      whyRecommended: 'Further reading', sortOrder: 0,
    }];
    const incomplete = structuredClone(complete);
    incomplete.id = 'lesson-2';
    incomplete.code = 'L002';
    incomplete.sortOrder = 0;
    incomplete.localizations[0].videoAssetId = null;
    incomplete.localizations[1].videoAssetId = 'incomplete-zh';
    snapshot.course.lessons.push(incomplete);
    const row = {
      id: 'course', slug: 'course', code: 'C012', categoryId: 'cat-1', coverAssetId: 'cover-1',
      liveStatus: 'ONLINE', liveVersionId: 'version', trialRows: [], plans: [],
    };
    const version = { id: 'version', courseId: 'course', snapshotData: snapshot, versionLabel: '1.1' };
    const service = new PortalProjectionService({
      commerceCourse: { findMany: async () => [row], findUnique: async () => row },
      courseVersion: {
        findMany: async () => [version],
        findUnique: async () => version,
        findFirst: async () => version,
      },
      courseCatalogueEntry: { findMany: async () => [{ id: 'cat-1', name: 'Category', localized: {} }], findUnique: async () => null },
      courseMediaAsset: {
        findMany: async () => [],
        findFirst: async () => ({ storageKey: 'file.mp4', extension: 'mp4', size: 42 }),
      },
    } as never);

    return { service, row, snapshot, version, complete, incomplete };
  }

  it('excludes an incomplete bilingual lesson and its media from an otherwise publishable legacy snapshot', async () => {
    const { service, row, version, complete, incomplete } = legacyProjectionFixture();
    expect(await service.listCourses()).toMatchObject([{ lessonCount: 1, totalDurationSeconds: 120 }]);
    const detail = await service.getCourseById(row.id);
    expect(detail?.sections[0].lessons.map((lesson) => lesson.id)).toEqual([complete.id]);
    expect(await service.getMediaBytes(row.id, 'incomplete-zh')).toBeNull();
    expect(await service.getMediaBytes(row.id, 'complete-en-GB')).not.toBeNull();
    const preview = await service.getPreviewCourse(row.id, version.id);
    expect(preview?.sections[0].lessons.map((lesson) => lesson.id)).toEqual([incomplete.id, complete.id]);
  });

  it.each([
    'long lesson title',
    'long exhibit source',
    'invalid copy in the incomplete lesson',
    'too many learning points',
  ])('keeps legacy Study visibility despite a new publish blocker for %s', async (problem) => {
    const { service, row, snapshot, complete, incomplete } = legacyProjectionFixture();
    if (problem === 'long lesson title') {
      complete.localizations[0].title = 'a'.repeat(256);
    } else if (problem === 'long exhibit source') {
      const exhibit = buildSnapshot().course.lessons[0].exhibits[0];
      complete.exhibits.push({ ...exhibit, sourceText: 's'.repeat(2001) });
    } else if (problem === 'invalid copy in the incomplete lesson') {
      incomplete.learningPoints[0].title = 'Unfinished\u0007';
    } else {
      for (let i = 1; i <= 100; i++) {
        complete.learningPoints.push({
          ...complete.learningPoints[0], code: 'V' + (i + 1), timeSeconds: i, sortOrder: i,
        });
      }
    }
    const publish = computeCompleteness(snapshotToCompletenessInput(snapshot, {
      trialEnabled: false, trialRows: [],
    }));
    expect(publish.canPublish).toBe(false);
    expect(publish.publishBlockerCodes).toContain('LESSON_DELIVERY_LIMIT');

    const detail = await service.getCourseById(row.id);
    expect(detail?.sections[0].lessons.map((lesson) => lesson.id)).toEqual([complete.id]);
    expect(await service.listCourses()).toMatchObject([{ lessonCount: 1, totalDurationSeconds: 120 }]);
    expect(await service.getMediaBytes(row.id, 'incomplete-zh')).toBeNull();
    expect(await service.getMediaBytes(row.id, 'complete-en-GB')).not.toBeNull();
  });

  it('honours an explicit empty visibility list even when legacy inference would include a lesson', async () => {
    const { service, row, snapshot, complete } = legacyProjectionFixture();
    complete.localizations[0].title = 'a'.repeat(256);
    snapshot.visibleStudyLessonIds = [];
    expect((await service.getCourseById(row.id))?.sections[0].lessons).toEqual([]);
    expect(await service.getMediaBytes(row.id, 'complete-en-GB')).toBeNull();
  });

  it('keeps old exhibit controls out of learner video, text and resources without changing the source or allowing republication', async () => {
    const { service, row, snapshot, complete } = legacyProjectionFixture();
    snapshot.visibleStudyLessonIds = [complete.id];
    snapshot.course.learningMode = 'VIDEO_AND_TEXT';
    for (const loc of complete.localizations) {
      loc.textHtml = '<h1 data-lp="T1">Read</h1><p>Intro</p><figure data-exhibit-code="E001">Map</figure>';
    }
    complete.exhibits.push({
      ...buildSnapshot().course.lessons[0].exhibits[0],
      sourceText: 'Museum\u000bArchive',
      localized: {
        'en-GB': { title: 'City\u000cMap', description: 'Shanghai\u0007city\n1890\tmap' },
        'zh-CN': { title: '地图', description: '上海' },
      },
    });
    complete.triggers.push({ exhibitCode: 'E001', language: 'en-GB', timeSeconds: 0 });
    const original = structuredClone(snapshot);
    const detail = await service.getCourseById(row.id);
    const lesson = detail?.sections[0].lessons[0];
    const node = { title: 'City Map', description: 'Shanghai city\n1890\tmap', source: 'Museum Archive' };
    const contents = [{ type: 'video', nodes: [node] }, { type: 'text', nodes: [node] }];
    expect(lesson?.contents).toMatchObject(contents);
    expect(lesson?.mediaByLanguage['en-GB']).toMatchObject({ contents, resources: { exhibits: [node] } });
    expect(lesson?.mediaByLanguage['zh-CN'].resources.exhibits[0]).toMatchObject({
      title: '地图', description: '上海', source: 'Museum Archive',
    });
    expect(snapshot).toEqual(original);
    const publish = computeCompleteness(snapshotToCompletenessInput(snapshot, { trialEnabled: false, trialRows: [] }));
    expect(publish.canPublish).toBe(false);
    expect(publish.issues.filter(issue => issue.code === 'DELIVERY_TEXT_INVALID')).toHaveLength(3);
  });
});

describe('content fallback in the live projection', () => {
  function serviceFor(
    snapshot: VersionSnapshot,
    trialRows: Array<Record<string, unknown>> = [],
    lessonRows: Array<Record<string, unknown>> = [],
  ) {
    const row = {
      id: 'course', slug: 'course', code: 'C012', subtitle: null, level: null, tags: [],
      referencePrice: 0, discount: 0, liveStatus: 'ONLINE', archivedAt: null, liveVersionId: 'v1',
      category: null, cover: null, localizations: snapshot.course.localizations,
      trialEnabled: trialRows.length > 0, trialRows, plans: [], lessons: lessonRows,
    };
    return new PortalProjectionService({
      commerceCourse: { findUnique: jest.fn().mockResolvedValue(row) },
      courseVersion: {
        findUnique: jest.fn().mockResolvedValue({ courseId: 'course', snapshotData: snapshot }),
      },
      courseCatalogueEntry: { findUnique: jest.fn().mockResolvedValue(null) },
      courseMediaAsset: { findFirst: jest.fn().mockResolvedValue(null) },
    } as never);
  }

  it('always includes the default content language variant even when learningLanguages omits it', async () => {
    const snapshot = buildSnapshot({ learningLanguages: ['zh-CN'] });
    snapshot.course.lessons[0].localizations.push({
      language: 'zh-CN', title: '第 1 课', description: '中文简介',
      videoAssetId: 'asset-video-zh', videoDurationSeconds: 100,
      textHtml: null, textLearningPoints: [],
    });
    const detail = await serviceFor(snapshot).getCourseById('course');
    const media = (detail!.sections[0].lessons[0] as any).mediaByLanguage;
    expect(media['en-GB']).toBeDefined();
    expect(media['en-GB'].contents[0].url).toContain('asset-video-en');
    expect(media['zh-CN']).toBeDefined();
    expect(media['zh-CN'].contents[0].url).toContain('asset-video-zh');
  });

  it('maps missing or null non-default trial cutoffs into the target language LP space', async () => {
    const snapshot = buildSnapshot();
    snapshot.course.lessons[0].learningPoints = [
      { language: 'en-GB', code: 'T1', title: 'Intro', source: 'TEXT', timeSeconds: null, anchorHeading: null, sortOrder: 0 },
      { language: 'en-GB', code: 'T2', title: 'Next', source: 'TEXT', timeSeconds: null, anchorHeading: null, sortOrder: 1 },
      { language: 'zh-CN', code: 'T1-ZH', title: '第一节', source: 'TEXT', timeSeconds: null, anchorHeading: null, sortOrder: 0 },
      { language: 'zh-CN', code: 'T2-ZH', title: '第二节', source: 'TEXT', timeSeconds: null, anchorHeading: null, sortOrder: 1 },
      { language: 'zh-CN', code: 'T3-ZH', title: '第三节', source: 'TEXT', timeSeconds: null, anchorHeading: null, sortOrder: 2 },
    ];
    snapshot.course.lessons[0].localizations[0].textHtml =
      '<h1 data-lp="T1">Intro</h1><p>English one</p><h1 data-lp="T2">Next</h1><p>English two</p><h1 data-lp="T3">Last</h1><p>English three</p>';
    snapshot.course.lessons[0].localizations.push({
      language: 'zh-CN', title: '第 1 课', description: '中文简介',
      videoAssetId: null, videoDurationSeconds: null,
      textHtml: '<h1 data-lp="T1-ZH">第一节</h1><p>中文一</p><h1 data-lp="T2-ZH">第二节</h1><p>中文二</p><h1 data-lp="T3-ZH">第三节</h1><p>中文三</p>',
      textLearningPoints: [],
    });
    const lessonRow = {
      id: 'lesson-1',
      learningPoints: [
        { id: 'lp-en', language: 'en-GB', code: 'T1' },
        { id: 'lp-en-t2', language: 'en-GB', code: 'T2' },
        { id: 'lp-zh-t2', language: 'zh-CN', code: 'T2-ZH' },
      ],
    };
    for (const zhCutoff of [undefined, null] as const) {
      const trialRow = {
        lessonId: 'lesson-1', status: 'READY', confirmedTextCutoffCode: 'T2',
        videoCutoffByLanguage: { 'en-GB': 30 },
        textCutoffByLanguage: zhCutoff === undefined
          ? { 'en-GB': 'lp-en-t2' }
          : { 'en-GB': 'lp-en-t2', 'zh-CN': zhCutoff },
      };
      const detail = await serviceFor(snapshot, [trialRow], [lessonRow]).getCourseById('course');
      const lesson = detail!.sections[0].lessons[0] as any;
      expect(lesson.trial).toMatchObject({
        videoCutoffSeconds: 30,
        textCutoffLearningPointId: 'lp-en-t2',
        textCutoffCode: 'T2',
      });
      expect(lesson.mediaByLanguage['en-GB']).toMatchObject({
        videoCutoffSeconds: 30, textCutoffLearningPointId: 'lp-en-t2', textCutoffCode: 'T2',
      });
      expect(lesson.mediaByLanguage['zh-CN']).toMatchObject({
        videoCutoffSeconds: 30, textCutoffLearningPointId: 'lp-zh-t2', textCutoffCode: 'T2-ZH',
      });
      const chineseText = lesson.mediaByLanguage['zh-CN'].contents.find((item: { type: string }) => item.type === 'text');
      expect(chineseText.previewHtml).toContain('第一节');
      expect(chineseText.previewHtml).toContain('第二节');
      expect(chineseText.previewHtml).not.toContain('中文三');
    }

    const noTextSnapshot = buildSnapshot();
    noTextSnapshot.course.lessons[0].learningPoints.push({
      language: 'en-GB', code: 'T1', title: 'Intro', source: 'TEXT',
      timeSeconds: null, anchorHeading: null, sortOrder: 2,
    });
    noTextSnapshot.course.lessons[0].localizations.push({
      language: 'zh-CN', title: '第 1 课', description: '中文简介',
      videoAssetId: null, videoDurationSeconds: null, textHtml: null, textLearningPoints: [],
    });
    const noTextTrial = {
      lessonId: 'lesson-1', status: 'READY', confirmedTextCutoffCode: 'T1',
      videoCutoffByLanguage: { 'en-GB': 30 },
      textCutoffByLanguage: { 'en-GB': 'lp-en' },
    };
    const noText = await serviceFor(noTextSnapshot, [noTextTrial], [lessonRow]).getCourseById('course');
    const noTextLesson = noText!.sections[0].lessons[0] as any;
    expect(noTextLesson.trial).toMatchObject({
      videoCutoffSeconds: 30,
      textCutoffLearningPointId: 'lp-en',
      textCutoffCode: 'T1',
    });
    expect(noTextLesson.mediaByLanguage['en-GB']).toMatchObject({
      videoCutoffSeconds: 30, textCutoffLearningPointId: 'lp-en', textCutoffCode: 'T1',
    });
    // A language with no text content cannot reuse the default language's LP identity.
    expect(noTextLesson.mediaByLanguage['zh-CN']).toMatchObject({
      videoCutoffSeconds: 30, textCutoffLearningPointId: null, textCutoffCode: null,
    });

    Object.assign(noTextTrial, {
      videoCutoffByLanguage: { 'en-GB': null },
      textCutoffByLanguage: { 'en-GB': null },
    });
    const cleared = await serviceFor(noTextSnapshot, [noTextTrial], [lessonRow]).getCourseById('course');
    const clearedLesson = cleared!.sections[0].lessons[0] as any;
    expect(clearedLesson.trial?.videoCutoffSeconds ?? null).toBeNull();
    expect(clearedLesson.mediaByLanguage['zh-CN'].videoCutoffSeconds).toBeNull();
    expect(clearedLesson.mediaByLanguage['zh-CN'].textCutoffLearningPointId).toBeNull();
  });

  it('falls back missing or invalid assessment subpackages to the default definition independently', async () => {
    const snapshot = buildSnapshot();
    snapshot.course.lessons[0].questions = [
      { code: 'K-EN', question: 'English question?', referenceAnswer: 'English answer.', sortOrder: 0, enabled: true },
    ];
    snapshot.course.lessons[0].applicationTest = {
      scenario: 'English scenario', referenceAnswer: 'English scenario answer', enabled: true,
    };
    snapshot.course.lessons[0].understandingByLanguage = {
      'zh-CN': {
        questions: [{ code: 'K-ZH', question: '中文问题？', referenceAnswer: '中文答案。', sortOrder: 0, enabled: true }],
        applicationTest: { scenario: '', referenceAnswer: '', enabled: true },
      },
    };
    const detail = await serviceFor(snapshot).getCourseById('course');
    const assessments = (detail!.sections[0].lessons[0] as any).assessmentByLanguage;
    expect(assessments['en-GB'].knowledge.map((item: any) => item.id)).toEqual(['K-EN']);
    expect(assessments['en-GB'].application).toMatchObject({
      paragraphs: ['English scenario'], reference: ['English scenario answer'],
    });
    expect(assessments['zh-CN'].knowledge.map((item: any) => item.id)).toEqual(['K-ZH']);
    expect(assessments['zh-CN'].application).toMatchObject({
      paragraphs: ['English scenario'], reference: ['English scenario answer'],
    });
    expect(assessments['zh-CN'].application.revision).toBe(assessments['en-GB'].application.revision);

    snapshot.course.lessons[0].understandingByLanguage!['zh-CN'] = {
      questions: [],
      applicationTest: { scenario: '中文情境', referenceAnswer: '中文答案', enabled: true },
    };
    const second = await serviceFor(snapshot).getCourseById('course');
    const secondAssessments = (second!.sections[0].lessons[0] as any).assessmentByLanguage;
    expect(secondAssessments['zh-CN'].knowledge.map((item: any) => item.id)).toEqual(['K-EN']);
    expect(secondAssessments['zh-CN'].application).toMatchObject({
      paragraphs: ['中文情境'], reference: ['中文答案'],
    });
    expect(secondAssessments['zh-CN'].application.revision).not.toBe(
      secondAssessments['en-GB'].application.revision,
    );

    snapshot.course.lessons[0].questions = [];
    snapshot.course.lessons[0].applicationTest = null;
    snapshot.course.lessons[0].understandingByLanguage = {};
    const none = await serviceFor(snapshot).getCourseById('course');
    expect((none!.sections[0].lessons[0] as any).assessmentByLanguage).toBeUndefined();
  });

  it('still surfaces a fallback across requested languages when only one language authored the assessment', async () => {
    const snapshot = buildSnapshot();
    snapshot.course.lessons[0].questions = [];
    snapshot.course.lessons[0].applicationTest = null;
    snapshot.course.lessons[0].understandingByLanguage = {
      'zh-CN': {
        questions: [{ code: 'K-ZH', question: '中文问题？', referenceAnswer: '中文答案。', sortOrder: 0, enabled: true }],
        applicationTest: { scenario: '中文情境', referenceAnswer: '中文答案', enabled: true },
      },
    };
    const detail = await serviceFor(snapshot).getCourseById('course');
    const assessments = (detail!.sections[0].lessons[0] as any).assessmentByLanguage;
    expect(assessments['en-GB'].knowledge.map((item: any) => item.id)).toEqual(['K-ZH']);
    expect(assessments['en-GB'].application).toMatchObject({ paragraphs: ['中文情境'] });
  });
});
