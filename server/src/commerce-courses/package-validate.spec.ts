import { validateCourseContent } from './package-validate';
import type { PackageCourse } from './contracts/manifest';

/** 一个结构完整的 VIDEO_ONLY 课程，可注入视频时长与学习点时间。 */
function course(
  durationSeconds: number | undefined,
  timeSeconds: number,
): PackageCourse {
  return {
    code: 'C1',
    slug: 'c1',
    category: 'Science',
    learningMode: 'VIDEO_ONLY',
    learningLanguages: ['en-GB'],
    defaultContentLanguage: 'en-GB',
    cover: 'cover.png',
    localized: {
      'en-GB': {
        title: 'Course',
        shortDescription: 'Short',
        overview: 'Overview',
        whatYouLearn: ['One'],
      },
    },
    lessons: [
      {
        code: 'L1',
        order: 1,
        localized: {
          'en-GB': {
            title: 'Lesson 1',
            video: {
              file: 'videos/l1.mp4',
              ...(durationSeconds === undefined ? {} : { durationSeconds }),
              learningPoints: [{ code: 'LP1', timeSeconds, title: 'Point' }],
            },
          },
        },
      },
    ],
    trial: { enabled: false, lessons: [] },
    pricing: [],
  };
}

it('blocks oversized imported overviews in either locale, even outside the learning languages', () => {
  const data = course(100, 90);
  data.localized['en-GB'].overview = 'a'.repeat(999) + '🌏';
  data.localized['zh-CN'] = { title: '标题', overview: '中'.repeat(1001) };
  const { errors } = validateCourseContent(data);
  expect(errors).toMatchObject([
    {
      code: 'COURSE_OVERVIEW_TOO_LONG',
      path: 'course.localized.zh-CN.overview',
    },
  ]);
  expect(errors[0].message).toContain('1001');
  expect(validateCourseContent(data, { forAction: 'export' }).errors).toEqual(
    [],
  );
  data.localized['zh-CN'].overview = '中'.repeat(1000);
  expect(validateCourseContent(data).errors).toEqual([]);
});

it('rejects a non-text imported overview as a field error, not a trim exception', () => {
  const data = course(100, 90);
  data.localized['en-GB'].overview = 7 as never;
  expect(validateCourseContent(data).errors).toContainEqual(
    expect.objectContaining({
      code: 'COURSE_OVERVIEW_INVALID',
      path: 'course.localized.en-GB.overview',
    }),
  );
});

describe('validateCourseContent — 学习点时间与视频时长（Design §17.4 #14）', () => {
  it('Import 阶段就把「超过视频时长」定为阻断错误', () => {
    const report = validateCourseContent(course(100, 120));
    expect(report.errors.map((issue) => issue.code)).toContain(
      'LEARNING_POINT_TIME_BEYOND_VIDEO',
    );
  });

  it('学习点在时长内不报错；没有声明时长时无法判定，不臆造', () => {
    expect(
      validateCourseContent(course(100, 90)).errors.map((issue) => issue.code),
    ).not.toContain('LEARNING_POINT_TIME_BEYOND_VIDEO');
    expect(
      validateCourseContent(course(undefined, 9999)).errors.map(
        (issue) => issue.code,
      ),
    ).not.toContain('LEARNING_POINT_TIME_BEYOND_VIDEO');
  });
});

describe('course-wide import identity', () => {
  it('reports both owners of the same exhibit number before writing media', () => {
    const payload = course(100, 1);
    const first = payload.lessons[0];
    first.exhibits = [{ code: 'E01', type: 'IMAGE', localized: { 'en-GB': { title: 'Original' } } }];
    payload.lessons.push({ ...first, code: 'L10', order: 2 });
    expect(validateCourseContent(payload).errors).toContainEqual(expect.objectContaining({
      code: 'EXHIBIT_DUPLICATE', message: expect.stringMatching(/E01.*L1.*L10/),
    }));
  });

  it('rejects L1 and L001 because both would generate A-0101', () => {
    const payload = course(100, 1);
    payload.lessons.push({ ...payload.lessons[0], code: 'L001', order: 2 });
    expect(validateCourseContent(payload).errors).toContainEqual(expect.objectContaining({
      code: 'LESSON_NUMBER_DUPLICATE', message: expect.stringMatching(/L1.*L001/),
    }));
  });
});

describe('v2 multi-video package content', () => {
  it('uses the referenced segment length and rejects foreign segment ids', () => {
    const payload = course(100, 1);
    const loc = payload.lessons[0].localized['en-GB'];
    delete loc.video;
    loc.videoSegments = [
      { id: 'first', file: 'media/a.mp4', durationSeconds: 100 },
      { id: 'second', file: 'media/b.mp4', durationSeconds: 20 },
    ];
    loc.videoLearningPoints = [
      { code: 'V1', title: 'Too late', segmentId: 'second', timeSeconds: 21 },
      { code: 'V2', title: 'Foreign segment', segmentId: 'other-lesson', timeSeconds: 2 },
    ];
    const codes = validateCourseContent(payload).errors.map((issue) => issue.code);
    expect(codes).toContain('LEARNING_POINT_TIME_BEYOND_VIDEO');
    expect(codes).toContain('VIDEO_SEGMENT_NOT_IN_LESSON');
    expect(codes).not.toContain('LESSON_VIDEO_MISSING');
  });
});

it('accepts overlapping legacy points while rejecting explicitly authored overlapping windows', () => {
  const payload = course(100, 1);
  const lesson = payload.lessons[0];
  lesson.exhibits = ['E01', 'E02'].map(code => ({ code, type: 'IMAGE', localized: { 'en-GB': { title: code } } }));
  const video = lesson.localized['en-GB'].video!;
  video.exhibitTriggers = [{ exhibitRef: 'E01', timeSeconds: 10 }, { exhibitRef: 'E02', timeSeconds: 20 }];
  expect(validateCourseContent(payload).errors.map(e => e.code)).not.toContain('OVERLAPPING_TRIGGER_WINDOWS');
  video.exhibitTriggers[0].endTimeSeconds = 25;
  expect(validateCourseContent(payload).errors.map(e => e.code)).toContain('OVERLAPPING_TRIGGER_WINDOWS');
});

it('reports malformed localized variants and invalid application question IDs', () => {
  const payload = course(100, 30);
  payload.lessons[0].understandingByLanguage = { 'zh-CN': null } as never;
  expect(validateCourseContent(payload).errors.map(issue => issue.code)).toContain('UNDERSTANDING_INVALID');
  for (const id of ['', ' padded', 'padded ', 'x'.repeat(101)]) {
    payload.lessons[0].understandingByLanguage = undefined;
    payload.lessons[0].applicationTest = { enabled: true, scenario: 'Q', referenceAnswer: 'A',
      questions: [{ id, question: 'Q', referenceAnswer: 'A' }] };
    expect(validateCourseContent(payload).errors.map(issue => issue.code)).toContain('UNDERSTANDING_INVALID');
  }
});

it('rejects a non-text professor in a course package while accepting legacy data', () => {
  const fixture = course(80, 4);
  expect(validateCourseContent(fixture).errors).not.toContainEqual(expect.objectContaining({ code: 'COURSE_PROFESSOR_INVALID' }));
  Object.assign(fixture.localized['en-GB'], { professorName: ['bad'] });
  expect(validateCourseContent(fixture).errors).toContainEqual(expect.objectContaining({
    code: 'COURSE_PROFESSOR_INVALID', path: 'course.localized.en-GB.professorName',
  }));
});

describe('default content language gates', () => {
  it('allows incomplete non-default localizations to fall back instead of blocking approval', () => {
    const payload = course(100, 30);
    payload.learningLanguages = ['en-GB', 'zh-CN'];
    payload.localized['zh-CN'] = { title: '', overview: '概览', whatYouLearn: ['一'] };
    payload.lessons[0].localized['zh-CN'] = { title: '' };
    const approved = validateCourseContent(payload, { forAction: 'approve' });
    expect(approved.errors).toEqual([]);
    expect(approved.warnings.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(['COURSE_TITLE_MISSING', 'LESSON_TITLE_MISSING', 'LESSON_VIDEO_MISSING']),
    );
    expect(validateCourseContent(payload).errors).toEqual([]);
  });

  it('still blocks missing default metadata and study content', () => {
    const payload = course(100, 30);
    payload.learningLanguages = ['en-GB', 'zh-CN'];
    payload.localized['en-GB'].title = '';
    delete payload.lessons[0].localized['en-GB'].video;
    const approved = validateCourseContent(payload, { forAction: 'approve' });
    expect(approved.errors.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(['COURSE_TITLE_MISSING', 'LESSON_VIDEO_MISSING']),
    );
    const imported = validateCourseContent(payload);
    expect(imported.errors).toEqual([]);
    expect(imported.warnings.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(['COURSE_TITLE_MISSING', 'LESSON_VIDEO_MISSING']),
    );
  });

  it('still blocks malformed study content a non-default language has filled in', () => {
    const payload = course(100, 30);
    payload.learningLanguages = ['en-GB', 'zh-CN'];
    const localized = payload.lessons[0].localized as Record<string, PackageCourse['lessons'][number]['localized'][string]>;
    localized['zh-CN'] = {
      title: '第一课',
      videoSegments: [{ id: 'one', file: 'videos/zh.mp4', durationSeconds: 20 }],
      videoLearningPoints: [{ code: 'V1', title: '点', segmentId: 'foreign', timeSeconds: 2 }],
    };
    const report = validateCourseContent(payload, { forAction: 'approve' });
    expect(report.errors.map((issue) => issue.code)).toContain('VIDEO_SEGMENT_NOT_IN_LESSON');
  });
});
