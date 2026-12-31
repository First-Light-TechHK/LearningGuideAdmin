import { PublishingService } from './publishing.service';
import { bindImportedHeadings } from './text-structure';
import { lessonProjection } from './lesson-projection';
import { PortalProjectionService } from './portal-projection.service';
import type { VersionSnapshot } from './version-snapshot';

type SnapshotLesson = VersionSnapshot['course']['lessons'][number];
type LearningPoint = SnapshotLesson['learningPoints'][number];

function textPoint(
  code: string,
  title: string,
  sortOrder: number,
  extra: Partial<LearningPoint> = {},
): LearningPoint {
  return {
    language: 'en-GB',
    code,
    title,
    source: 'TEXT',
    timeSeconds: null,
    anchorHeading: title,
    sortOrder,
    ...extra,
  };
}

function makeSnapshot(options: {
  textHtml: string;
  learningPoints?: LearningPoint[];
  title?: string;
  learningLanguages?: string[];
}): { snapshot: VersionSnapshot; lesson: SnapshotLesson } {
  const lesson: SnapshotLesson = {
    id: 'lesson-1',
    code: 'L001',
    sortOrder: 1,
    localizations: [
      {
        language: 'en-GB',
        title: options.title ?? 'Lesson title',
        description: null,
        videoAssetId: null,
        videoDurationSeconds: null,
        textHtml: options.textHtml,
        textLearningPoints: [],
      },
    ],
    exhibits: [],
    learningPoints: options.learningPoints ?? [],
    triggers: [],
    readings: [],
    questions: [],
    applicationTest: null,
  };
  const snapshot: VersionSnapshot = {
    formatVersion: 2,
    capturedAt: '2026-12-24T00:00:00.000Z',
    course: {
      code: 'C001',
      slug: 'text-points',
      categoryId: 'cat-1',
      coverAssetId: null,
      learningMode: 'TEXT_ONLY',
      defaultContentLanguage: 'en-GB',
      learningLanguages: options.learningLanguages ?? ['en-GB'],
      localizations: [
        {
          language: 'en-GB',
          title: 'Course',
          shortDescription: null,
          overview: null,
          whatYouLearn: [],
          provides: [],
        },
      ],
      lessons: [lesson],
    },
  };
  return { snapshot, lesson };
}

type ProjectedContent = {
  id: string;
  title: string;
  type: string;
  mode: string;
  html?: string;
  previewHtml?: string;
  nodes: unknown[];
};

function project(
  options: Parameters<typeof makeSnapshot>[0],
  cutoff?: string | null,
): ProjectedContent[] {
  const { snapshot, lesson } = makeSnapshot(options);
  return lessonProjection.rebuildContents(
    lesson,
    snapshot,
    'course-1',
    'en-GB',
    cutoff,
  ) as ProjectedContent[];
}

const segmentOne =
  '<p>Prelude</p><h1 data-lp="T1">First heading</h1><p>Body one</p><h2>Sub one</h2><h3>Deep one</h3>';
const segmentTwo = '<h1 data-lp="T2">Second heading</h1><p>Body two</p>';
const segmentThree = '<h1 data-lp="T3">Third heading</h1><p>Body three</p>';
const segmentFour = '<h1 data-lp="T4">Fourth heading</h1><p>Body four</p>';
const segmentFive = '<h1 data-lp="T5">Fifth heading</h1><p>Body five</p>';
const fiveHtml = segmentOne + segmentTwo + segmentThree + segmentFour + segmentFive;
const fivePoints = [
  textPoint('T4', 'Point four', 3),
  textPoint('T1', 'Point one', 0),
  textPoint('T2', '', 1),
  textPoint('T5', 'Point five', 4),
  textPoint('T3', 'Renamed third', 2),
];

describe('text learning point projection (BUG-0471)', () => {
  it('projects each data-lp H1 as its own text content in document order', () => {
    const contents = project(
      { textHtml: fiveHtml, learningPoints: fivePoints },
      'T3',
    );
    expect(contents.map((item) => item.id)).toEqual([
      'L001-text-T1',
      'L001-text-T2',
      'L001-text-T3',
      'L001-text-T4',
      'L001-text-T5',
    ]);
    expect(new Set(contents.map((item) => item.id)).size).toBe(5);
    expect(contents.map((item) => item.title)).toEqual([
      'Point one',
      'Second heading',
      'Renamed third',
      'Point four',
      'Point five',
    ]);
    expect(contents.map((item) => [item.type, item.mode])).toEqual(
      Array.from({ length: 5 }, () => ['text', 'lecture']),
    );
    expect(contents.map((item) => item.html)).toEqual([
      segmentOne,
      segmentTwo,
      segmentThree,
      segmentFour,
      segmentFive,
    ]);
    expect(contents[0].html).toContain('<p>Prelude</p>');
    expect(contents[0].html).toContain('<h2>Sub one</h2>');
    expect(contents[0].html).toContain('<h3>Deep one</h3>');
    expect(contents[0].html).not.toContain('Body two');
    expect(contents[1].html).not.toContain('Body one');
    expect(contents[1].html).not.toContain('Body three');
    expect(contents.every((item) => item.nodes.length === 0)).toBe(true);
    expect(contents.map((item) => item.previewHtml)).toEqual([
      segmentOne,
      segmentTwo,
      segmentThree,
      '',
      '',
    ]);
    const previews = contents.map((item) => item.previewHtml ?? '').join('');
    expect(previews).not.toContain('Body four');
    expect(previews).not.toContain('Body five');
    expect(previews).not.toContain('data-lp="T4"');
  });

  it('serves the five text contents through the published portal projection with per-point previews', async () => {
    const { snapshot } = makeSnapshot({
      textHtml: fiveHtml,
      learningPoints: fivePoints,
    });
    const row = {
      id: 'course-1',
      slug: 'text-points',
      code: 'C001',
      subtitle: null,
      level: null,
      tags: [],
      referencePrice: 0,
      discount: 0,
      liveStatus: 'ONLINE',
      archivedAt: null,
      liveVersionId: 'v1',
      category: null,
      cover: null,
      trialEnabled: true,
      lessons: [
        {
          id: 'lesson-1',
          learningPoints: [
            { id: 'lp-t3', language: 'en-GB', code: 'T3' },
          ],
        },
      ],
      trialRows: [
        {
          lessonId: 'lesson-1',
          status: 'READY',
          cutoffs: { 'en-GB': { textLpCode: 'T3' } },
        },
      ],
      plans: [],
    };
    const service = new PortalProjectionService({
      commerceCourse: { findUnique: async () => row },
      courseVersion: {
        findUnique: async () => ({ courseId: 'course-1', snapshotData: snapshot }),
      },
      courseCatalogueEntry: { findUnique: async () => null },
      courseMediaAsset: {
        findFirst: async () => null,
        findMany: async () => [],
      },
    } as never);
    const detail = await service.getCourseById('course-1');
    const lesson = detail!.sections[0].lessons[0] as any;
    const expected = [
      { id: 'L001-text-T1', title: 'Point one', html: segmentOne, previewHtml: segmentOne },
      { id: 'L001-text-T2', title: 'Second heading', html: segmentTwo, previewHtml: segmentTwo },
      { id: 'L001-text-T3', title: 'Renamed third', html: segmentThree, previewHtml: segmentThree },
      { id: 'L001-text-T4', title: 'Point four', html: segmentFour, previewHtml: '' },
      { id: 'L001-text-T5', title: 'Point five', html: segmentFive, previewHtml: '' },
    ];
    expect(lesson.mediaByLanguage['en-GB'].contents).toEqual(
      expected.map((item) => ({
        ...item,
        type: 'text',
        mode: 'lecture',
        nodes: [],
      })),
    );
    expect(
      lesson.mediaByLanguage['en-GB'].contents.map((item: { id: string }) => item.id),
    ).toEqual(expected.map((item) => item.id));
    expect(lesson.trial?.textCutoffCode).toBe('T3');
    expect(lesson.contents).toEqual(
      expected.map((item) => ({
        ...item,
        type: 'text',
        mode: 'lecture',
        nodes: [],
      })),
    );
  });

  it('does not split on H2/H3, matches unstamped headings by title and pairs duplicate titles in sortOrder', () => {
    const intro =
      '<h1>Intro</h1><h2>Part one</h2><p>Alpha</p><h3>Detail</h3><p>More</p>';
    const firstRepeat = '<h1>Repeat</h1><p>Beta</p>';
    const secondRepeat = '<h1>Repeat</h1><p>Gamma</p>';
    const contents = project({
      textHtml: intro + firstRepeat + secondRepeat,
      learningPoints: [
        textPoint('T4', 'Repeat', 2),
        textPoint('T2', 'Intro', 0),
        textPoint('T3', 'Repeat', 1),
      ],
    });
    expect(contents.map((item) => item.id)).toEqual([
      'L001-text-T2',
      'L001-text-T3',
      'L001-text-T4',
    ]);
    expect(contents.map((item) => item.title)).toEqual([
      'Intro',
      'Repeat',
      'Repeat',
    ]);
    expect(contents.map((item) => item.html)).toEqual([
      intro,
      firstRepeat,
      secondRepeat,
    ]);
    expect(contents[0].html).toContain('<h2>Part one</h2>');
    expect(contents[0].html).toContain('<h3>Detail</h3>');
  });

  it('keeps code-based ids stable when headings are renamed or reordered', () => {
    const reordered = project({
      textHtml:
        '<h1 data-lp="T2">Second</h1><p>b</p><h1 data-lp="T1">First</h1><p>a</p>',
      learningPoints: [
        textPoint('T1', 'Renamed first', 0),
        textPoint('T2', 'Second', 1),
      ],
    });
    expect(reordered.map((item) => item.id)).toEqual([
      'L001-text-T2',
      'L001-text-T1',
    ]);
    expect(reordered.map((item) => item.title)).toEqual([
      'Second',
      'Renamed first',
    ]);
    expect(reordered.map((item) => item.html)).toEqual([
      '<h1 data-lp="T2">Second</h1><p>b</p>',
      '<h1 data-lp="T1">First</h1><p>a</p>',
    ]);
  });

  it('ignores other languages and video points, and suffixes clashing code ids so they stay unique', () => {
    const contents = project({
      textHtml: '<h1>Same</h1><p>one</p><h1>Same</h1><p>two</p>',
      learningPoints: [
        textPoint('T1', 'Same', 1),
        textPoint('T1', 'Same', 0),
        textPoint('T2', 'Same', 2, { source: 'VIDEO' }),
        textPoint('T9', 'Same', 3, { language: 'zh-CN' }),
      ],
    });
    expect(contents.map((item) => item.id)).toEqual([
      'L001-text-T1',
      'L001-text-T1-2',
    ]);
    expect(contents.map((item) => item.title)).toEqual(['Same', 'Same']);
    expect(new Set(contents.map((item) => item.id)).size).toBe(2);
  });

  it.each([
    ['T1', [segmentOne, '', '', '', '']],
    ['T2', [segmentOne, segmentTwo, '', '', '']],
    [null, ['', '', '', '', '']],
    ['missing', ['', '', '', '', '']],
  ] as const)(
    'sets previewHtml only through the cutoff point %s',
    (cutoff, previews) => {
      const contents = project(
        { textHtml: fiveHtml, learningPoints: fivePoints },
        cutoff,
      );
      expect(contents.map((item) => item.previewHtml)).toEqual(previews);
      const html = contents.map((item) => item.previewHtml ?? '').join('');
      expect(html).not.toContain('Body four');
      expect(html).not.toContain('Body five');
    },
  );

  it('omits previewHtml entirely when the trial cutoff is undefined', () => {
    const contents = project({
      textHtml: fiveHtml,
      learningPoints: fivePoints,
    });
    expect(contents).toHaveLength(5);
    expect(contents.every((item) => !('previewHtml' in item))).toBe(true);
  });

  it('matches a legacy cutoff by unique heading title and refuses ambiguous titles or stamps', () => {
    const unique = project(
      {
        textHtml:
          '<h1>Opening</h1><p>Public body</p><h1>Middle</h1><p>Second body</p>',
        learningPoints: [
          textPoint('T1', 'Opening', 0),
          textPoint('T2', 'Middle', 1),
        ],
      },
      'T1',
    );
    expect(unique.map((item) => item.previewHtml)).toEqual([
      '<h1>Opening</h1><p>Public body</p>',
      '',
    ]);
    const duplicateTitles = project(
      {
        textHtml: '<h1>Same</h1><p>one</p><h1>Same</h1><p>two</p>',
        learningPoints: [
          textPoint('T1', 'Same', 0),
          textPoint('T2', 'Same', 1),
        ],
      },
      'T1',
    );
    expect(duplicateTitles.map((item) => item.previewHtml)).toEqual(['', '']);
    const duplicateStamps = project(
      {
        textHtml:
          '<h1 data-lp="T1">A</h1><p>one</p><h1 data-lp="T1">B</h1><p>two</p>',
        learningPoints: [textPoint('T1', 'A', 0)],
      },
      'T1',
    );
    expect(duplicateStamps.map((item) => item.previewHtml)).toEqual(['', '']);
  });

  it.each([
    'alt="a > b" data-exhibit-id="saved-g"',
    'data-exhibit-code="E007" alt="a > b"',
    "alt='a > b' DATA-EXHIBIT-ID = 'saved-g'",
  ])('preserves the linked image and its caption in full text and trial: %s', (attrs) => {
    const src = '/api/backoffice/courses/course-1/media/diagram';
    const ordinary = `<img alt="example data-exhibit-id='saved-g' > end" src="${src}">`;
    const { snapshot, lesson } = makeSnapshot({
      textHtml: `<h1 data-lp="T1">Map</h1><p><img ${attrs} src="${src}"/></p>` +
        `<h1 data-lp="T2">Next</h1>${ordinary}`,
      learningPoints: [textPoint('T1', 'Map', 0), textPoint('T2', 'Next', 1)],
    });
    lesson.exhibits = [{
      id: 'saved-g', code: 'E007', type: 'IMAGE', mediaAssetId: 'asset-g',
      thumbnailAssetId: null, sourceText: null, localized: {},
    }];
    const { exhibits: [expected] } = lessonProjection.resources(lesson, 'en-GB', 'course-1');
    const [first, second] = lessonProjection.rebuildContents(
      lesson, snapshot, 'course-1', 'en-GB', 'T1',
    ) as ProjectedContent[];
    expect(first.html).toContain(`data-exhibit-card="${expected.id}"`);
    expect(first.html).toMatch(/alt=(["'])a > b\1/);
    expect(first.html).toContain(`src="${src}"`);
    expect(first.nodes).toContainEqual(expected);
    expect(first.previewHtml).toBe(first.html);
    expect(second.html).toContain(ordinary);
    expect(second.nodes).not.toContainEqual(expected);
    expect(second.previewHtml).toBe('');
  });

  it('resolves text links and figure cards by the exhibit row ID captured in this lesson', () => {
    const first = '<h1 data-lp="T1">Introduction</h1>' +
      '<p><span data-exhibit-id="saved-g">Map</span></p>' +
      "<figure data-exhibit-id = 'saved-g'><figcaption>Map</figcaption></figure>" +
      '<p><span data-exhibit-code="E007">Map by code</span></p>' +
      '<p><span data-exhibit-id="other-lesson">Foreign</span></p>' +
      '<p><span data-exhibit-code="E999" data-exhibit-id="saved-g">Wrong code</span></p>';
    const second = '<h1 data-lp="T2">Next</h1><p>After the cutoff</p>';
    const { snapshot, lesson } = makeSnapshot({
      textHtml: first + second,
      learningPoints: [textPoint('T1', 'Introduction', 0), textPoint('T2', 'Next', 1)],
    });
    lesson.exhibits = [{
      id: 'saved-g', code: 'E007', type: 'IMAGE', mediaAssetId: 'asset-g',
      thumbnailAssetId: null, sourceText: null, localized: {},
    }];
    const { exhibits: [expected] } = lessonProjection.resources(lesson, 'en-GB', 'course-1');
    const contents = lessonProjection.rebuildContents(
      lesson, snapshot, 'course-1', 'en-GB', 'T1',
    ) as ProjectedContent[];

    expect(contents[0].nodes).toEqual([expected]);
    expect(contents[0].html?.split(`data-exhibit-card="${expected.id}"`)).toHaveLength(4);
    expect(contents[0].html).toContain(`<div data-exhibit-card="${expected.id}"></div>`);
    expect(contents[0].html).toContain('<span>Foreign</span>');
    expect(contents[0].html).toContain('<span>Wrong code</span>');
    expect(contents[0].previewHtml).toBe(contents[0].html);
    expect(contents[1].previewHtml).toBe('');
  });

  it('keeps published IDs and the HTML of unmatched figures in old snapshots without row IDs', () => {
    const { snapshot, lesson } = makeSnapshot({ textHtml: '<h1>First</h1>' });
    lesson.exhibits = [{
      code: 'E007', type: 'IMAGE', mediaAssetId: 'asset-g',
      thumbnailAssetId: null, sourceText: null, localized: {},
    }];
    const { exhibits: [exhibit] } = lessonProjection.resources(lesson, 'en-GB', 'course-1');
    lesson.localizations[0].textHtml +=
      '<figure data-exhibit-code="E999"><span data-exhibit-id="' + exhibit.id + '">Legacy map</span></figure>';
    const [point] = lessonProjection.rebuildContents(lesson, snapshot, 'course-1') as ProjectedContent[];
    expect(point.nodes).toEqual([exhibit]);
    expect(point.html).toContain('<figure data-exhibit-code="E999"><span data-exhibit-card="' + exhibit.id + '">Legacy map</span></figure>');
  });


  it('projects same-lesson row IDs and preserves code links for exhibits with the same title', () => {
    const first = '<h1 data-lp="T1">Introduction</h1>' +
      '<p><span data-exhibit-id="saved-g">Saved ID</span></p>' +
      "<figure data-exhibit-id = 'saved-g'><figcaption>Map card</figcaption></figure>" +
      '<p><span data-exhibit-code="E007">Legacy code</span></p>' +
      '<p><span data-exhibit-id="other-lesson">Foreign</span></p>' +
      '<p><span data-exhibit-code="E999" data-exhibit-id="saved-g">Wrong code</span></p>';
    const second = '<h1 data-lp="T2">Next</h1><p>After the cutoff</p>';
    const { snapshot, lesson } = makeSnapshot({
      textHtml: first + second,
      learningPoints: [textPoint('T1', 'Introduction', 0), textPoint('T2', 'Next', 1)],
    });
    const map = {
      id: 'saved-g', code: 'E007', type: 'IMAGE', mediaAssetId: 'asset-g',
      thumbnailAssetId: null, sourceText: null, localized: { 'en-GB': { title: 'Map' } },
    };
    lesson.exhibits = [map, { ...map, id: 'same-name', code: 'E008', mediaAssetId: 'asset-h' }];
    snapshot.course.lessons.push({
      ...lesson, id: 'lesson-2', code: 'L002',
      exhibits: [{ ...map, id: 'other-lesson', code: 'E009', mediaAssetId: 'asset-z' }],
    });
    const { exhibits: [expected] } = lessonProjection.resources(lesson, 'en-GB', 'course-1');
    const [opening, following] = lessonProjection.rebuildContents(
      lesson, snapshot, 'course-1', 'en-GB', 'T1',
    ) as ProjectedContent[];

    const card = 'data-exhibit-card="' + expected.id + '"';
    expect(opening.nodes).toEqual([expected]);
    expect(opening.html).toContain('<span ' + card + '>Saved ID</span>');
    expect(opening.html).toContain('<div ' + card + '></div>');
    expect(opening.html).toContain('<span ' + card + '>Legacy code</span>');
    expect(opening.html).toContain('<span>Foreign</span>');
    expect(opening.html).toContain('<span>Wrong code</span>');
    expect(opening.previewHtml).toBe(opening.html);
    expect(following.previewHtml).toBe('');
  });

  it('keeps the published node ID in old snapshots without exhibit row IDs', () => {
    const { snapshot, lesson } = makeSnapshot({ textHtml: '<h1>First</h1>' });
    lesson.exhibits = [{
      code: 'E007', type: 'IMAGE', mediaAssetId: 'asset-g',
      thumbnailAssetId: null, sourceText: null, localized: {},
    }];
    const { exhibits: [exhibit] } = lessonProjection.resources(lesson, 'en-GB', 'course-1');
    lesson.localizations[0].textHtml +=
      '<figure data-exhibit-code="E999"><span data-exhibit-id="' + exhibit.id + '">Legacy map</span></figure>';
    const [point] = lessonProjection.rebuildContents(lesson, snapshot, 'course-1') as ProjectedContent[];
    expect(point.nodes).toEqual([exhibit]);
    expect(point.html).toContain('<figure data-exhibit-code="E999"><span data-exhibit-card="' + exhibit.id + '">Legacy map</span></figure>');
  });

  it('falls back to one text content when textHtml has no H1', () => {
    const html = '<p>Only paragraph</p><h2>Subheading</h2>';
    const contents = project({
      textHtml: html,
      learningPoints: [textPoint('T1', 'Heading', 0)],
      title: 'Lesson title',
    });
    expect(contents).toEqual([
      {
        id: 'L001-text',
        title: 'Lesson title',
        type: 'text',
        mode: 'lecture',
        html,
        nodes: [],
      },
    ]);
    const withCutoff = project(
      {
        textHtml: html,
        learningPoints: [textPoint('T1', 'Heading', 0)],
        title: 'Lesson title',
      },
      'T1',
    );
    expect(withCutoff).toEqual([
      {
        id: 'L001-text',
        title: 'Lesson title',
        type: 'text',
        mode: 'lecture',
        html,
        previewHtml: '',
        nodes: [],
      },
    ]);
  });

  it('still splits H1 headings from an old snapshot that has no TEXT learning points', () => {
    const html =
      '<h1 data-lp="T1">Old one</h1><p>Body A</p><h1 data-lp="T2">Old two</h1><p>Body B</p>';
    const contents = project({ textHtml: html }, 'T2');
    expect(contents).toEqual([
      {
        id: 'L001-text-1',
        title: 'Old one',
        type: 'text',
        mode: 'lecture',
        html: '<h1 data-lp="T1">Old one</h1><p>Body A</p>',
        previewHtml: '<h1 data-lp="T1">Old one</h1><p>Body A</p>',
        nodes: [],
      },
      {
        id: 'L001-text-2',
        title: 'Old two',
        type: 'text',
        mode: 'lecture',
        html: '<h1 data-lp="T2">Old two</h1><p>Body B</p>',
        previewHtml: '<h1 data-lp="T2">Old two</h1><p>Body B</p>',
        nodes: [],
      },
    ]);
    const withoutCutoff = project({ textHtml: html });
    expect(withoutCutoff.every((item) => !('previewHtml' in item))).toBe(true);
  });
});

describe('published lesson identity across renumbering', () => {
  async function publish(previous: VersionSnapshot, lessons: SnapshotLesson[]) {
    const row = {
      liveVersionId: 'previous',
      hasDraft: true,
      revision: 2,
      liveStatus: 'OFFLINE',
    };
    let captured!: VersionSnapshot;
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([row]),
      commerceCourse: {
        findUnique: jest.fn().mockResolvedValue({
          ...previous.course,
          ...row,
          lessons: lessons.map((lesson) => ({
            ...lesson,
            applicationTests: [],
          })),
        }),
        update: jest.fn(),
      },
      courseVersion: {
        findUnique: jest.fn().mockResolvedValue({
          courseId: 'course-1',
          contentHash: 'previous-hash',
          snapshotData: previous,
        }),
        findFirst: jest.fn(),
        create: ({ data }: { data: { snapshotData: VersionSnapshot } }) => {
          captured = data.snapshotData;
          return Promise.resolve({ id: 'next', versionNo: 2 });
        },
      },
      courseMediaAsset: { findMany: jest.fn().mockResolvedValue([]) },
      courseAuthoringActivity: { create: jest.fn() },
    };
    const service = new PublishingService(
      {
        ...tx,
        $transaction: (run: (client: typeof tx) => unknown) => run(tx),
      } as never,
      {} as never,
      {} as never,
    );
    jest.spyOn(service, 'completenessForDraft').mockResolvedValue({
      canPublish: true,
      steps: {
        content: {
          lessons: lessons.map(({ id }) => ({
            lessonId: id,
            studyComplete: true,
          })),
        },
      },
    } as never);
    await service.publish('course-1', null, {}, () =>
      Promise.resolve(() => undefined),
    );
    expect(tx.courseVersion.findUnique).toHaveBeenCalledTimes(1);
    return captured;
  }

  const ids = (snapshot: VersionSnapshot) =>
    snapshot.course.lessons.map((lesson) =>
      (
        lessonProjection.rebuildContents(
          lesson,
          snapshot,
          'course-1',
        ) as ProjectedContent[]
      ).map((item) => item.id),
    );

  it('does not recycle content IDs after a lesson has been absent for a full release', async () => {
    const { snapshot, lesson } = makeSnapshot({
      textHtml: fiveHtml,
      learningPoints: fivePoints,
    });
    const other = { ...lesson, id: 'lesson-2', code: 'L002', sortOrder: 2 };
    snapshot.course.lessons.push(other);
    const [first, second] = ids(snapshot);
    const shortened = await publish(snapshot, [other]);
    const replaced = await publish(shortened, [
      { ...lesson, id: 'new-after-removal' },
      other,
    ]);
    expect(ids(replaced)[1]).toEqual(second);
    expect(ids(replaced)[0].some((id) => first.includes(id))).toBe(false);
  });

  it('keeps the same content IDs by lesson row through swaps, later changes and a reused display number', async () => {
    const { snapshot, lesson } = makeSnapshot({
      textHtml: fiveHtml,
      learningPoints: fivePoints,
    });
    lesson.localizations[0].videoAssetId = 'video-1';
    const other = structuredClone(lesson);
    Object.assign(other, { id: 'lesson-2', code: 'L002', sortOrder: 2 });
    other.localizations[0].videoSegments = [
      { id: 'legacy:loc-en', assetId: 'video-2', durationSeconds: 20 },
    ];
    other.learningPoints.push(
      textPoint('V1', 'Clip', 0, {
        source: 'VIDEO',
        timeSeconds: 5,
        videoSegmentId: 'legacy:loc-en',
      }),
    );
    snapshot.course.lessons.push(other);
    const original = structuredClone(snapshot);
    const [first, second] = ids(snapshot);
    expect(first[0]).toBe('L001-video');
    expect(second.slice(0, 2)).toEqual(['L002-video', 'L002-video-V1']);
    const swapped = await publish(snapshot, [
      { ...other, code: 'L001', sortOrder: 1 },
      { ...lesson, code: 'L002', sortOrder: 2 },
    ]);
    expect(ids(swapped)).toEqual([second, first]);
    expect(swapped.course.lessons.map((row) => row.code)).toEqual([
      'L001',
      'L002',
    ]);
    expect(snapshot).toEqual(original);
    const restored = await publish(swapped, [lesson, other]);
    expect(ids(restored)).toEqual([first, second]);
    const renamed = await publish(swapped, [
      { ...lesson, id: 'new', code: 'L001' },
      { ...other, code: 'S123-L03' },
      { ...lesson, code: 'S123-L07', sortOrder: 7 },
    ]);
    const [added, b, a] = ids(renamed);
    expect([a, b]).toEqual([first, second]);
    expect(added.some((id) => first.includes(id) || second.includes(id))).toBe(
      false,
    );
    const preview = lessonProjection.rebuildContents(
      renamed.course.lessons[2],
      renamed,
      'course-1',
      'en-GB',
      'T1',
    ) as ProjectedContent[];
    expect(
      preview
        .filter((item) => item.type === 'text')
        .map((item) => item.previewHtml),
    ).toEqual([segmentOne, '', '', '', '']);
  });
});

describe('numbered Word headings without data-lp stamps', () => {
  it('keeps the historical ordinal key of a published unstamped numbered heading', () => {
    const html = '<h1>1.1 Intro</h1><p>Original</p>';
    const items = project(
      { textHtml: html, learningPoints: [textPoint('T-1.1', 'Intro', 0)] },
      'T-1.1',
    );
    expect(items[0].previewHtml).toEqual(html);
    expect(items[0].id).toEqual('L001-text-1');
  });

  it('keeps the imported LP IDs and unlocks only through the configured bilingual heading', () => {
    const one = '<h1><span>1.1 Cafe\u0301</span>&nbsp;&amp; tea</h1><p>A</p>';
    const two = '<h1>2、 第二节</h1><p>B</p>';
    const late = '<h1>3. Next</h1><p>Private text</p>';
    const learningPoints = [
      textPoint('T-A', 'Café & tea', 0),
      textPoint('T-B', '第二节', 1),
      textPoint('T-C', 'Next', 2),
    ];
    const textHtml = bindImportedHeadings(
      one + two + late,
      learningPoints.map(({ code, title }) => ({ code, heading: title })),
    );
    const legacy = project({ textHtml: one + two + late, learningPoints }, 'T-B');
    expect(legacy.map((item) => item.previewHtml)).toEqual([one, two, '']);
    const contents = project({ textHtml, learningPoints }, 'T-B');
    expect(contents.map((item) => item.previewHtml)).toEqual([
      one.replace('<h1>', '<h1 data-lp="T-A">'),
      two.replace('<h1>', '<h1 data-lp="T-B">'),
      '',
    ]);
    expect(contents.map((item) => item.id)).toEqual([
      'L001-text-T-A',
      'L001-text-T-B',
      'L001-text-T-C',
    ]);
  });

  it('keeps the stored key and cutoff of a legacy inline title while showing its H1 text', () => {
    const textHtml = '<h1><b>Intro</b>duction</h1><p>Body</p>' +
      '<h1>中<em>文</em>标题</h1><p>Private</p>';
    const contents = project({
      textHtml,
      learningPoints: [
        textPoint('T7', 'Intro duction', 0),
        textPoint('T9', '中 文 标题', 1),
      ],
    }, 'T7');
    expect(contents.map(({ id, title, previewHtml }) => [id, title, previewHtml])).toEqual([
      ['L001-text-T7', 'Introduction', '<h1><b>Intro</b>duction</h1><p>Body</p>'],
      ['L001-text-T9', '中文标题', ''],
    ]);
  });

  it('retains distinct exact numbered titles used by older packages', () => {
    const first = '<h1>1. Intro</h1><p>One</p>';
    const second = '<h1>2. Intro</h1><p>Two</p>';
    const contents = project(
      {
        textHtml: first + second,
        learningPoints: [
          textPoint('T-A', '1. Intro', 0),
          textPoint('T-B', '2. Intro', 1),
        ],
      },
      'T-A',
    );
    expect(contents.map((item) => item.previewHtml)).toEqual([first, '']);
  });

  it.each([
    [
      'duplicate stripped title',
      '<h1>1. Same</h1><h1>2. Same</h1>',
      'Same',
      'Same',
    ],
    [
      'one unnumbered duplicate',
      '<h1>1. Same</h1><h1>Same</h1>',
      'Same',
      'Same',
    ],
    ['different number', '<h1>1. One</h1><h1>2. Two</h1>', '2. One', 'Two'],
    ['wrong order', '<h1>2. Two</h1><h1>1. One</h1>', 'One', 'Two'],
    ['mismatched sibling', '<h1>1. One</h1><h1>2. Other</h1>', 'One', 'Two'],
    [
      'contradictory stamp',
      '<h1 data-lp="T-B">1. One</h1><h1>2. Two</h1>',
      'One',
      'Two',
    ],
  ])(
    'keeps an uncertain boundary closed for %s',
    (_, textHtml, first, second) => {
      const contents = project(
        {
          textHtml,
          learningPoints: [
            textPoint('T-A', first, 0),
            textPoint('T-B', second, 1),
          ],
        },
        'T-A',
      );
      expect(contents.map((item) => item.previewHtml)).toEqual(['', '']);
    },
  );
});

describe('legacy unstamped and newly bound preview surfaces', () => {
  const old = ['Now here', 'Now h ere'];
  const one = '<h1>Now<b>here</b></h1><p>Public</p>';
  const two = '<h1>Now h<b>ere</b></h1><p>Private</p>';
  const points = (titles: string[]) => titles.map((title, i) => textPoint('T' + (7 + i), title, i));
  it.each([
    [one, two, old, true],
    ['<h1>H<sub>2</sub>O</h1><p>Public</p>', two, ['H 2 O', old[1]], true],
    ['<h1>&amp;lt;</h1><p>Public</p>', '<h1>&lt;</h1><p>Private</p>', ['<', '<'], false],
  ] as const)('preserves the original key and read permission of %s', (first, second, titles, readable) => {
    const textHtml = first + second;
    const body = project({ textHtml, learningPoints: points([...titles]) }, 'T7');
    expect(body.map(c => c.id)).toEqual(['L001-text-T7', 'L001-text-T8']);
    expect(body.map(c => c.previewHtml)).toEqual([readable ? first : '', '']);
    expect(body.map(c => c.html)).toEqual([first, second]);
  });
  it('binds canonical titles at import and never exposes the next section', () => {
    const learningPoints = points(['Nowhere', 'Now here']);
    const textHtml = bindImportedHeadings(one + two, learningPoints.map(p => ({ code: p.code, heading: p.title })));
    const body = project({ textHtml, learningPoints }, 'T7');
    expect(body.map(c => c.id)).toEqual(['L001-text-T7', 'L001-text-T8']);
    expect(body[0].previewHtml).toContain('Public');
    expect(body[1].previewHtml).toBe('');
  });
});
