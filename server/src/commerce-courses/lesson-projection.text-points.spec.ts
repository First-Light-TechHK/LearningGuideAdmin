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
