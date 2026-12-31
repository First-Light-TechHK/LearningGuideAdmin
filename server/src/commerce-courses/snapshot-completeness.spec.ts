import { deliveryIssue, LESSON_CONTENT_LIMITS } from './lesson-delivery';
import { lessonProjection } from './lesson-projection';
import { computeCompleteness } from './completeness';
import {
  snapshotToCompletenessInput,
  type VersionSnapshot,
} from './version-snapshot';

function snapshot(
  change: (course: VersionSnapshot['course']) => void = () => undefined,
): VersionSnapshot {
  const info = (language: string) => ({
    language,
    title: `Course ${language}`,
    shortDescription: 'Short',
    overview: 'Overview',
    whatYouLearn: ['a', 'b', 'c', 'd'],
    provides: [{ title: '1' }, { title: '2' }, { title: '3' }, { title: '4' }],
  });
  const course: VersionSnapshot['course'] = {
    code: 'C001',
    slug: 'c001',
    categoryId: 'cat',
    coverAssetId: 'cover',
    learningMode: 'VIDEO_ONLY',
    defaultContentLanguage: 'en-GB',
    learningLanguages: ['en-GB'],
    localizations: [info('en-GB'), info('zh-CN')],
    lessons: [
      {
        id: 'l1',
        code: 'L001',
        sortOrder: 1,
        localizations: [
          {
            language: 'en-GB',
            title: 'One',
            description: 'First',
            videoAssetId: 'v1',
            videoDurationSeconds: 600,
            textHtml: null,
            textLearningPoints: null,
          },
          {
            language: 'zh-CN',
            title: '一',
            description: '第一',
            videoAssetId: null,
            videoDurationSeconds: null,
            textHtml: null,
            textLearningPoints: null,
          },
        ],
        exhibits: [],
        learningPoints: [
          {
            language: 'en-GB',
            code: 'V1',
            title: 'Start',
            source: 'VIDEO',
            timeSeconds: 10,
            anchorHeading: null,
            sortOrder: 0,
          },
        ],
        triggers: [],
        readings: [
          {
            language: 'en-GB',
            type: 'BOOK',
            title: 'A book',
            author: 'An author',
            whyRecommended: 'Because',
            sortOrder: 0,
          },
        ],
        questions: [],
        applicationTest: null,
      },
    ],
  };
  change(course);
  return { formatVersion: 2, capturedAt: '2026-11-17T00:00:00.000Z', course };
}

const noTrial = { trialEnabled: false, trialRows: [] };

describe('snapshotToCompletenessInput', () => {
  it('has no issue for a complete snapshot', () => {
    const result = computeCompleteness(
      snapshotToCompletenessInput(snapshot(), noTrial),
    );
    expect(result.issues).toEqual([]);
    expect(result.canPublish).toBe(true);
  });

  it('carries the cover', () => {
    const result = computeCompleteness(
      snapshotToCompletenessInput(
        snapshot((course) => {
          course.coverAssetId = null;
        }),
        noTrial,
      ),
    );
    expect(result.issues.map((i) => i.field)).toEqual(['cover']);
  });

  it('does not require the Chinese Course Information of an English-only course', () => {
    const result = computeCompleteness(
      snapshotToCompletenessInput(
        snapshot((course) => {
          course.localizations = course.localizations.slice(0, 1);
        }),
        noTrial,
      ),
    );
    expect(
      result.issues.some((i) => i.language === 'zh-CN' && i.field === 'title'),
    ).toBe(false);
    expect(result.issues).toEqual([]);
    expect(result.canPublish).toBe(true);
  });

  it('carries learning point titles, codes and times', () => {
    const result = computeCompleteness(
      snapshotToCompletenessInput(
        snapshot((course) => {
          course.lessons[0].learningPoints[0].title = '';
          course.lessons[0].learningPoints[0].timeSeconds = 900;
        }),
        noTrial,
      ),
    );
    expect(result.issues.map((i) => `${i.field}|${i.message}`).sort()).toEqual([
      'videoLearningPoints[V1].timeSeconds|Beyond video length (10:00)',
      'videoLearningPoints[V1].title|Required',
    ]);
  });

  it('carries triggers whose exhibit or time is not chosen yet', () => {
    const result = computeCompleteness(
      snapshotToCompletenessInput(
        snapshot((course) => {
          course.lessons[0].triggers = [
            { exhibitCode: null, language: 'en-GB', timeSeconds: null },
          ];
        }),
        noTrial,
      ),
    );
    expect(result.issues.map((i) => i.field).sort()).toEqual([
      'triggers[0].exhibitId',
      'triggers[0].timeSeconds',
    ]);
  });

  it('carries exhibits with their file ids and localized text', () => {
    const result = computeCompleteness(
      snapshotToCompletenessInput(
        snapshot((course) => {
          course.lessons[0].exhibits = [
            {
              code: 'E004',
              type: 'IMAGE',
              mediaAssetId: 'm1',
              thumbnailAssetId: null,
              sourceText: null,
              localized: { 'en-GB': { title: 'Map', description: '' } },
            },
          ];
        }),
        noTrial,
      ),
    );
    expect(result.issues.map((i) => i.field).sort()).toEqual([
      'exhibits[E004].description',
      'exhibits[E004].thumbnail',
    ]);
  });

  it('carries the readings', () => {
    const result = computeCompleteness(
      snapshotToCompletenessInput(
        snapshot((course) => {
          course.lessons[0].readings[0].author = null;
        }),
        noTrial,
      ),
    );
    expect(result.issues.map((i) => i.field)).toEqual(['readings[0].author']);
  });

  it('carries the files that are known to be broken', () => {
    const result = computeCompleteness(
      snapshotToCompletenessInput(snapshot(), noTrial, {
        brokenAssetIds: new Set(['cover', 'v1']),
      }),
    );
    expect(result.issues.map((i) => `${i.code}|${i.field}`).sort()).toEqual([
      'FILE_BROKEN|cover',
      'FILE_BROKEN|video',
    ]);
  });

  it('carries the questions with their codes', () => {
    const result = computeCompleteness(
      snapshotToCompletenessInput(
        snapshot((course) => {
          course.lessons[0].questions = [
            {
              code: 'K-0101',
              question: 'Why?',
              referenceAnswer: null,
              sortOrder: 0,
              enabled: true,
            },
          ];
        }),
        noTrial,
      ),
    );
    expect(result.issues).toEqual([
      expect.objectContaining({
        part: 'UNDERSTANDING',
        field: 'knowledge[K-0101].referenceAnswer',
        message: 'Reference answer missing',
      }),
    ]);
  });
});

describe('multi-video publish validation', () => {
  it('checks the selected segment rather than the first clip or the aggregate length', () => {
    const multi = snapshot((course) => {
      const lesson = course.lessons[0];
      Object.assign(lesson.localizations[0], {
        videoSegments: [
          { id: 'one', assetId: 'v1', durationSeconds: 600 },
          { id: 'two', assetId: 'v2', durationSeconds: 20 },
        ],
      });
      Object.assign(lesson.learningPoints[0], { videoSegmentId: 'two', timeSeconds: 25 });
    });
    const result = computeCompleteness(snapshotToCompletenessInput(multi, noTrial));
    expect(result.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: 'videoLearningPoints[V1].timeSeconds', code: 'BEYOND_VIDEO_LENGTH' }),
    ]));
    expect(result.canPublish).toBe(false);
  });

  it('flags broken media beyond the first segment', () => {
    const multi = snapshot((course) => {
      Object.assign(course.lessons[0].localizations[0], {
        videoSegments: [
          { id: 'one', assetId: 'v1', durationSeconds: 600 },
          { id: 'two', assetId: 'v2', durationSeconds: 20 },
        ],
      });
    });
    const result = computeCompleteness(snapshotToCompletenessInput(multi, noTrial, {
      brokenAssetIds: new Set(['v2']),
    }));
    expect(result.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: 'videoSegments[1]', code: 'FILE_BROKEN' }),
    ]));
  });
});

describe('published multilingual trial windows', () => {
  it('validates explicit cutoffs on their own timeline and falls back missing non-default cutoffs to the default', () => {
    const durations = { 'en-GB': [3, 6], 'zh-CN': [2, 4] };
    const course = snapshot((entry) => {
      entry.learningLanguages = Object.keys(durations);
      for (const local of entry.lessons[0].localizations) {
        const [first, second] = durations[local.language as keyof typeof durations];
        Object.assign(local, {
          videoAssetId: 'first', videoDurationSeconds: first,
          videoSegments: [
            { id: 'one', assetId: 'first', durationSeconds: first },
            { id: 'two', assetId: 'second', durationSeconds: second },
          ],
        });
      }
    });
    const cutoffs = (clips: number[]) => {
      const total = clips.reduce((sum, seconds) => sum + seconds, 0);
      return [null, 0, 1, clips[0], clips[0] + 1, total, total + 1];
    };
    for (const en of cutoffs(durations['en-GB'])) {
      for (const zh of cutoffs(durations['zh-CN'])) {
        const byLanguage = { 'en-GB': en, 'zh-CN': zh };
        const input = snapshotToCompletenessInput(course, {
          trialEnabled: true,
          trialRows: [{ lessonId: 'l1', videoCutoffByLanguage: byLanguage }],
        });
        const issues = computeCompleteness(input).issues.filter(issue => issue.code === 'TRIAL_VIDEO_CUTOFF');
        const end = (language: keyof typeof durations) => durations[language].reduce((sum, seconds) => sum + seconds, 0);
        const effectiveZh = zh ?? en;
        for (const lang of Object.keys(durations) as (keyof typeof durations)[]) {
          const cutoff = lang === 'en-GB' ? en : effectiveZh;
          const max = lang === 'zh-CN' && zh != null ? end('zh-CN') : end('en-GB');
          expect({ lang, cutoff, blocked: issues.some(issue => issue.language === lang) })
            .toEqual({ lang, cutoff, blocked: cutoff === null || cutoff <= 0 || cutoff > max });
        }
      }
    }
  });
});

it('rejects an unreadable text variant at the same check used under the publication lock', () => {
  const draft = snapshot(course => {
    course.learningMode = 'VIDEO_AND_TEXT';
    course.lessons[0].localizations[0].textHtml = '<h1>Reading</h1><p>' + 'x'.repeat(5 * 1024 * 1024 + 1) + '</p>';
  });
  const result = computeCompleteness(snapshotToCompletenessInput(draft, noTrial));
  expect(result.issues.map(issue => issue.code)).toContain('LESSON_DELIVERY_LIMIT');
  expect(result.canPublish).toBe(false);
  expect(result.publishBlockerCodes).toContain('LESSON_DELIVERY_LIMIT');
});

describe('student handoff', () => {
  const exhibit = () => ({
    code: 'E001',
    type: 'IMAGE',
    mediaAssetId: 'picture',
    thumbnailAssetId: 'thumb',
    sourceText: 'Museum Archive',
    localized: {
      'en-GB': { title: 'Compass', description: 'A compass' },
      'zh-CN': { title: '指南针', description: '古代指南针' },
    },
  });

  it.each(['en-GB', 'zh-CN'] as const)(
    'checks published exhibit text by field and language (%s)',
    (language) => {
      const draft = snapshot((course) => {
        course.learningLanguages = ['en-GB', 'zh-CN'];
        course.learningMode = 'TEXT_ONLY';
        for (const loc of course.lessons[0].localizations) {
          loc.textHtml =
            '<h1>Topic</h1><p>Body</p><figure data-exhibit-code="E001">Map</figure>';
        }
      });
      const item = exhibit();
      draft.course.lessons[0].exhibits = [item];
      const check = () =>
        computeCompleteness(snapshotToCompletenessInput(draft, noTrial));
      for (const [field, maximum] of [
        ['title', 255],
        ['description', 5000],
        ['sourceText', 2000],
      ] as const) {
        const set = (value: string) => {
          if (field === 'sourceText') item.sourceText = value;
          else item.localized[language][field] = value;
        };
        const valid = '文'.repeat(maximum - 2) + '🌱';
        set(valid);
        expect(check().canPublish).toBe(true);
        for (const bad of [valid + 'x', 'ab\u0001c']) {
          set(bad);
          const result = check();
          expect(result.canPublish).toBe(false);
          expect(result.publishBlockerCodes).toContain('LESSON_DELIVERY_LIMIT');
          const problems = result.issues.filter(
            (issue) => issue.field === 'exhibits[E001].' + field,
          );
          expect(problems).toHaveLength(1);
          expect(problems[0].rowKey).toBe('E001');
          expect(problems[0].language).toBe(
            field === 'sourceText' ? undefined : language,
          );
          expect(problems[0].code).toBe(
            bad.length > maximum
              ? 'DELIVERY_TEXT_TOO_LONG'
              : 'DELIVERY_TEXT_INVALID',
          );
          expect(
            result.issues.filter((issue) => issue.field === 'text'),
          ).toEqual([]);
        }
        set(valid);
      }
    },
  );

  it('reports the actual lesson and point titles that exceed learner limits', () => {
    const draft = snapshot((course) => {
      const lesson = course.lessons[0];
      lesson.localizations[0].title = 'T'.repeat(256);
      lesson.learningPoints[0].title = 'V'.repeat(256);
    });
    const result = computeCompleteness(
      snapshotToCompletenessInput(draft, noTrial),
    );
    expect(result.publishBlockerCodes).toContain('LESSON_DELIVERY_LIMIT');
    expect(result.issues.map((issue) => issue.field)).toEqual([
      'title',
      'videoLearningPoints[V1].title',
    ]);
  });

  it.each([true, false])(
    'keeps source, localized description and thumbnail for video and reading (segmented %s)',
    (segmented) => {
      const draft = snapshot();
      const lesson = draft.course.lessons[0];
      const loc = lesson.localizations[1];
      loc.videoAssetId = 'video';
      if (segmented)
        loc.videoSegments = [
          { id: 's1', assetId: 'video', durationSeconds: 30 },
        ];
      loc.textHtml = '<p>Body</p><figure data-exhibit-code="E001">Map</figure>';
      lesson.exhibits = [exhibit()];
      lesson.triggers = [
        { language: 'zh-CN', timeSeconds: 3, exhibitCode: 'E001' },
      ];
      const contents = lessonProjection.rebuildContents(
        lesson,
        draft,
        'course',
        'zh-CN',
      ) as { nodes: unknown[] }[];
      expect(contents).toHaveLength(2);
      const resources = lessonProjection.resources(lesson, 'zh-CN', 'course');
      for (const node of [
        resources.exhibits[0],
        ...contents.map((row) => row.nodes[0]),
      ]) {
        expect(node).toMatchObject({
          title: '指南针',
          description: '古代指南针',
          source: 'Museum Archive',
          thumbnail: '/api/portal/v1/media/course/assets/thumb',
        });
      }
    },
  );

  it('keeps an independent valid lesson from hiding an oversized publication', () => {
    const draft = snapshot(course => {
      const bad = structuredClone(course.lessons[0]);
      bad.id = 'l2';
      bad.code = 'L002';
      bad.sortOrder = 1;
      bad.localizations[0].textHtml = 'x'.repeat(LESSON_CONTENT_LIMITS.htmlCharacters + 1);
      course.lessons.push(bad);
    });
    const result = computeCompleteness(snapshotToCompletenessInput(draft, noTrial));
    expect(result.steps.content.lessons[0].studyComplete).toBe(true);
    expect(result.canPublish).toBe(false);
    expect(result.publishBlockerCodes).toContain('LESSON_DELIVERY_LIMIT');
  });

  it('counts the UTF-8 bytes of the entire delivery including the trial and nodes', () => {
    const html = '字'.repeat(3_000_000);
    expect(deliveryIssue([{html}])).toBeUndefined();
    expect(deliveryIssue([{html, previewHtml:html}])).toBe('bytes');
    expect(deliveryIssue([{html:'x'.repeat(LESSON_CONTENT_LIMITS.htmlCharacters)}])).toBeUndefined();
    expect(deliveryIssue([{html:'<img src="data:image/png;base64,YQ==">'}])).toBe('inline');
  });

  it('uses the lesson scope to resolve E001, Word pictures and the single shared reading list', () => {
    const draft = snapshot(course => {
      const lesson = course.lessons[0];
      lesson.exhibits.push({code:'E001', type:'IMAGE', mediaAssetId:'diagram',
        thumbnailAssetId:null,sourceText:null,localized:{'zh-CN':{title:'运动图'}}});
      lesson.localizations[1].textHtml = '<figure data-exhibit-code="E001">E001</figure>' +
        '<img src="/api/backoffice/courses/owner/media/picture">' +
        '<img src="/api/backoffice/courses/foreign/media/other">';
    });
    const lesson = draft.course.lessons[0];
    const resources = lessonProjection.resources(lesson,'zh-CN','owner');
    expect(resources.readings.map(item => item.title)).toEqual(['A book']);
    expect(resources.exhibits.map(item => item.title)).toEqual(['运动图']);
    const [text] = lessonProjection.rebuildContents(lesson,draft,'owner','zh-CN') as {html:string;nodes:{url:string}[]}[];
    expect(text.html).toContain('data-exhibit-card="' + resources.exhibits[0].id + '"');
    expect(text.nodes.map(n => n.url)).toEqual(['/api/portal/v1/media/owner/assets/diagram','/api/portal/v1/media/owner/assets/picture']);
    const other = {...lesson, id:'different'};
    expect(lessonProjection.resources(other,'zh-CN','owner').exhibits[0].id).not.toBe(resources.exhibits[0].id);
  });
  it('projects repeated text and image links without adding standalone cards', () => {
    const draft = snapshot(course => {
      const lesson = course.lessons[0];
      lesson.exhibits.push({code:'E001', type:'IMAGE', mediaAssetId:'diagram',
        thumbnailAssetId:null,sourceText:null,localized:{'en-GB':{title:'Diagram'}}});
      lesson.localizations[0].textHtml = '<p><span data-exhibit-id="admin-id" data-exhibit-code="E001">Read</span>' +
        '<img src="/api/backoffice/courses/owner/media/picture" data-exhibit-id="admin-id" data-exhibit-code="E001">' +
        '<span data-exhibit-code="missing">Missing</span></p>';
    });
    const lesson = draft.course.lessons[0];
    const text = (lessonProjection.rebuildContents(lesson,draft,'owner','en-GB') as {type:string;html:string;nodes:{id:string}[]}[]).find(item => item.type === 'text')!;
    const id = lessonProjection.resources(lesson,'en-GB','owner').exhibits[0].id;
    expect(text.html.match(new RegExp('data-exhibit-card="' + id + '"', 'g'))).toHaveLength(2);
    expect(text.html).not.toContain('data-exhibit-id');
    expect(text.html).not.toContain('data-exhibit-code');
    expect(text.html).toContain('>Missing</span>');
    expect(text.nodes.filter(node => node.id === id)).toHaveLength(1);
  });

});
