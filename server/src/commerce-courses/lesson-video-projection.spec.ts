import { PortalProjectionService } from './portal-projection.service';
import { lessonProjection } from './lesson-projection';

const snapshot = { course: {
  slug: 'course', code: 'C001', defaultContentLanguage: 'en-GB', learningLanguages: ['en-GB', 'zh-CN'],
  localizations: [{ language: 'en-GB', title: 'Course' }],
  lessons: [{
    id: 'l1', code: 'L001', sortOrder: 1,
    localizations: [
      { language: 'en-GB', title: 'Lesson', videoAssetId: 'a', videoDurationSeconds: 20, videoSegments: [
        { id: 'first', assetId: 'a', durationSeconds: 20 },
        { id: 'second', assetId: 'b', durationSeconds: 40 },
      ] },
      { language: 'zh-CN', title: '中文', videoAssetId: 'zh-a', videoDurationSeconds: 70 },
    ],
    learningPoints: [{ language: 'en-GB', code: 'V1', title: 'Start of second clip', source: 'VIDEO', timeSeconds: 5, videoSegmentId: 'second' }],
    exhibits: [{ code: 'E01', type: 'IMAGE', mediaAssetId: 'image', localized: { 'en-GB': { title: 'Segment two map' } } }],
    triggers: [{ language: 'en-GB', videoSegmentId: 'second', timeSeconds: 10, endTimeSeconds: 18, exhibitCode: 'E01' }],
  }],
} };
function service(snapshotData: typeof snapshot = snapshot) {
  const row = {
    id: 'course', slug: 'course', liveStatus: 'ONLINE', liveVersionId: 'v1',
    trialEnabled: true, trialRows: [{ lessonId: 'l1', status: 'READY', videoCutoffByLanguage: { 'en-GB': 30, 'zh-CN': 40 } }],
    localizations: [], plans: [],
  };
  const live = { id: 'v1', courseId: 'course', snapshotData };
  const prisma = {
    commerceCourse: { findUnique: jest.fn().mockResolvedValue(row), findFirst: jest.fn().mockResolvedValue(row) },
    courseVersion: { findFirst: jest.fn().mockResolvedValue(live), findUnique: jest.fn().mockResolvedValue(live) },
    courseMediaAsset: { findFirst: jest.fn().mockResolvedValue({ storageKey: 'asset', extension: 'mp4' }) },
  };
  return new PortalProjectionService(prisma as never);
}

it('projects each published language, cumulative offsets and segment-local points', async () => {
  const result: unknown = await service().getCourseById('course');
  expect(result).toMatchObject({
    sections: [{ lessons: [{
      durationSeconds: 60,
      mediaByLanguage: {
        'en-GB': {
          durationSeconds: 60, videoCutoffSeconds: 30,
          contents: [
            { videoSegment: { id: 'first', offsetSeconds: 0 }, nodes: [] },
            { videoSegment: { id: 'second', offsetSeconds: 20 }, nodes: [{ triggerTime: 10, triggerEndTime: 18, title: 'Segment two map' }] },
            { videoSegment: { id: 'second', offsetSeconds: 20 }, startSeconds: 5, nodes: [{ title: 'Segment two map' }] },
          ],
        },
        'zh-CN': { durationSeconds: 70, videoCutoffSeconds: 40 },
      },
    }] }],
  });
});

it('preserves legacy learner bookmark IDs and keeps later segment exhibits off the legacy clip', async () => {
  const source = structuredClone(snapshot);
  const lesson = source.course.lessons[0];
  lesson.localizations[0].videoSegments = [
    { id: 'legacy:loc-en', assetId: 'a', durationSeconds: 20 },
    { id: 'second', assetId: 'b', durationSeconds: 40 },
  ];
  lesson.learningPoints = [
    { language: 'en-GB', code: 'V02', title: 'Existing chapter', source: 'VIDEO', timeSeconds: 5, videoSegmentId: 'legacy:loc-en' },
    { language: 'en-GB', code: 'V03', title: 'Second clip chapter', source: 'VIDEO', timeSeconds: 8, videoSegmentId: 'second' },
  ];
  lesson.exhibits = [
    { code: 'E01', type: 'IMAGE', mediaAssetId: 'first-image', localized: { 'en-GB': { title: 'E01' } } },
    { code: 'E02', type: 'IMAGE', mediaAssetId: 'second-image', localized: { 'en-GB': { title: 'E02' } } },
  ];
  lesson.triggers = [
    { language: 'en-GB', videoSegmentId: 'legacy:loc-en', timeSeconds: 7, endTimeSeconds: 12, exhibitCode: 'E01' },
    { language: 'en-GB', videoSegmentId: 'second', timeSeconds: 11, endTimeSeconds: 19, exhibitCode: 'E02' },
  ];
  const projection = service(source);
  const result: unknown = await projection.getCourseById('course');
  const contents = (result as { sections: Array<{ lessons: Array<{ mediaByLanguage: Record<string, { contents: Array<{ id: string; title: string; nodes: Array<{ title: string; triggerTime: number }> }> }> }> }> }).sections[0].lessons[0].mediaByLanguage['en-GB'].contents;
  expect(contents.find((item) => item.title === 'Existing chapter')?.id).toBe('L001-video-V02');
  expect(contents.find((item) => item.title === 'Existing chapter')?.nodes.map((node) => node.title)).toEqual(['E01']);
  expect(contents.find((item) => item.title === 'Second clip chapter')?.nodes.map((node) => node.title)).toEqual(['E02']);
});

it('uses the live snapshot media set and refuses draft-only same-course media', async () => {
  const projection = service();
  expect(await projection.getMediaBytes('course', 'b')).not.toBeNull();
  expect(await projection.getMediaBytes('course', 'draft-only')).toBeNull();
});


it('does not synthesize a zero-time trigger for an unconfigured legacy exhibit', async () => {
  const source = structuredClone(snapshot);
  source.course.lessons[0].localizations[0].videoSegments = [];
  source.course.lessons[0].triggers = [];
  const empty: unknown = await service(source).getCourseById('course');
  expect(empty).toMatchObject({ sections: [{ lessons: [{ mediaByLanguage: {
    'en-GB': { contents: [{ nodes: [] }] },
  } }] }] });
  source.course.lessons[0].triggers = [
    { language: 'en-GB', videoSegmentId: 'legacy:l1:en-GB', timeSeconds: 0, endTimeSeconds: 5, exhibitCode: 'E01' },
  ];
  const zero: unknown = await service(source).getCourseById('course');
  expect(zero).toMatchObject({ sections: [{ lessons: [{ mediaByLanguage: {
    'en-GB': { contents: [{ nodes: [{ triggerTime: 0, triggerEndTime: 5 }] }] },
  } }] }] });
});


it('always projects English readings for every media language and ignores translated reading lists', () => {
  const lesson = structuredClone(snapshot.course.lessons[0]) as any;
  lesson.readings = [
    { language: 'en-GB', type: 'BOOK', title: 'English book', author: null, whyRecommended: null, sortOrder: 0 },
    { language: 'zh-CN', type: 'BOOK', title: '中文书', author: null, whyRecommended: null, sortOrder: 0 },
  ];
  expect(lessonProjection.resources(lesson, 'zh-CN', 'course').readings.map(item => item.title)).toEqual(['English book']);
  lesson.readings = [
    { language: 'zh-CN', type: 'BOOK', title: '中文书', author: null, whyRecommended: null, sortOrder: 0 },
  ];
  expect(lessonProjection.resources(lesson, 'zh-CN', 'course').readings).toEqual([]);
});
