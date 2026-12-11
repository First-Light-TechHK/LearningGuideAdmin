import {
  planLessonVideoSegments,
  readLessonVideoSegments,
  type LessonVideoSegment,
} from './lesson-video-segments';

const point = { segmentId: null, timeSeconds: 8 };

describe('lesson video segment contract', () => {
  const first: LessonVideoSegment = { id: 'one', assetId: 'a', durationSeconds: 10 };
  const second: LessonVideoSegment = { id: 'two', assetId: 'b', durationSeconds: 24 };

  it('keeps empty legacy lessons empty and gives a legacy video a scoped stable identity', () => {
    expect(readLessonVideoSegments('lesson', 'en-GB', {})).toEqual([]);
    const legacy = { videoAssetId: 'asset', videoDurationSeconds: 35 };
    const [old] = readLessonVideoSegments('lesson', 'en-GB', legacy);
    expect(old).toEqual({ id: 'legacy:lesson:en-GB', assetId: 'asset', durationSeconds: 35 });
    expect(readLessonVideoSegments('lesson', 'zh-CN', legacy)[0].id).not.toBe(old.id);
    expect(readLessonVideoSegments('lesson', 'en-GB', { ...legacy, videoSegments: [second, first] })).toEqual([second, first]);
  });

  it('retains explicit and legacy point bindings when the video list changes order', () => {
    const result = planLessonVideoSegments([first, second], [second, first], [
      point, { segmentId: second.id, timeSeconds: 20 },
    ]);
    expect(result).toEqual({ segments: [second, first], legacySegmentId: first.id });
  });

  it('rejects deleting referenced videos and shortening a clip below a referenced time', () => {
    expect(() => planLessonVideoSegments([first, second], [second], [point])).toThrow(/referenced/i);
    expect(() => planLessonVideoSegments([first], [{ ...first, durationSeconds: 5 }], [point])).toThrow(/duration/i);
    expect(() => planLessonVideoSegments([first], [{ ...first, durationSeconds: 8 }], [point])).not.toThrow();
  });

  it('retains a legacy segment with unknown duration without reinterpreting its points', () => {
    const legacy = [{ ...first, durationSeconds: null }];
    expect(readLessonVideoSegments('lesson', 'en-GB', { videoAssetId: 'a' })[0].durationSeconds).toBeNull();
    expect(() => planLessonVideoSegments(legacy, [...legacy, second], [point])).not.toThrow();
    expect(() => planLessonVideoSegments(legacy, [{ ...legacy[0], assetId: 'replacement' }], [point])).toThrow(/duration/i);
  });

  it('rejects duplicates and references that do not belong to the lesson language', () => {
    expect(() => planLessonVideoSegments([first], [first, first], [])).toThrow(/duplicate/i);
    expect(() => planLessonVideoSegments([first], [first, second], [
      { segmentId: 'foreign', timeSeconds: 0 },
    ])).toThrow(/belong/i);
  });
});
