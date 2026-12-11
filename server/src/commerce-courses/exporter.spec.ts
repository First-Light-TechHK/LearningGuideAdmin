import JSZip from 'jszip';
import { buildCoursePackage, buildCoursePackageFromSnapshot, readExportMedia } from './exporter';

describe('buildCoursePackage — 草稿导出不携带软删除课时', () => {
  it('queries only lessons with archivedAt=null (PRD §22)', async () => {
    const findUnique = jest.fn().mockResolvedValue(null);
    const prisma = { commerceCourse: { findUnique } };
    await expect(
      buildCoursePackage(prisma as never, {} as never, 'c1', 'working'),
    ).rejects.toThrow('Course not found');
    const args = findUnique.mock.calls[0] as unknown as [
      { include: { lessons: { where: unknown; orderBy: unknown } } },
    ];
    const include = args[0].include;
    expect(include.lessons.where).toEqual({ archivedAt: null });
    expect(include.lessons.orderBy).toEqual({ sortOrder: 'asc' });
  });
});

describe('export media diagnostics', () => {
  it.each([
    [{ code: 'ENOENT' }, /media object is missing/i],
    [{ name: 'NoSuchKey' }, /media object is missing/i],
    [{ name: 'NoSuchBucket', message: 'sensitive-bucket' }, /storage unavailable/i],
    [{ name: 'AccessDenied', message: 'sensitive-bucket' }, /storage unavailable/i],
  ])('distinguishes missing files from unavailable storage without leaking internals', async (error, expected) => {
    const storage = { getMedia: jest.fn().mockRejectedValue(error) };
    await expect(readExportMedia(storage as never, 'secret-key', 'media/video.mp4')).rejects.toThrow(expected);
  });
});

describe('lesson-scoped exhibit media', () => {
  it.each(['draft', 'published'])('preserves each E01 and its thumbnail in a %s ZIP', async (source) => {
    const lessons = ['L1', 'L10'].map((code, sortOrder) => ({
      id: code, code, sortOrder, localizations: [], readings: [], questions: [],
      applicationTests: [], learningPoints: [], triggers: [],
      exhibits: [{
        id: code + '-E01', code: 'E01', type: 'IMAGE',
        mediaAssetId: code + '.png', thumbnailAssetId: code + '-thumb.png',
        media: { storageKey: code + '.png' }, thumbnail: { storageKey: code + '-thumb.png' },
      }],
    }));
    const course = {
      code: 'C1', slug: 'c1', defaultContentLanguage: 'en-GB', learningLanguages: ['en-GB'],
      localizations: [], lessons, plans: [], trialRows: [], trialEnabled: false,
    };
    const prisma = {
      commerceCourse: { findUnique: async () => course },
      courseVersion: { findUnique: async () => ({ courseId: 'c', versionLabel: '1.0', snapshotData: { course } }) },
      courseMediaAsset: { findMany: async () => lessons.flatMap(({ code }) =>
        [code + '.png', code + '-thumb.png'].map(id => ({ id, storageKey: id, extension: 'png' }))) },
    };
    const storage = { getMedia: async (key: string) => Buffer.from(key) };
    const bytes = source === 'draft'
      ? await buildCoursePackage(prisma as never, storage as never, 'c', 'working')
      : (await buildCoursePackageFromSnapshot(prisma as never, storage as never, 'c', {
          environment: 'SANDBOX', versionId: 'v',
        })).bytes;
    const zip = await JSZip.loadAsync(bytes);
    const manifest = JSON.parse(await zip.file('manifest.json')!.async('string'));
    expect(manifest.course.lessons).toHaveLength(2);
    for (const lesson of manifest.course.lessons) {
      const [exhibit] = lesson.exhibits;
      expect(await zip.file(exhibit.file)!.async('string')).toBe(lesson.code + '.png');
      expect(await zip.file(exhibit.thumbnail)!.async('string')).toBe(lesson.code + '-thumb.png');
    }
    const checksums = await zip.file('checksums.sha256')!.async('string');
    expect(new Set(checksums.split('\n').map(row => row.split('  ')[1])).size).toBe(4);
  });
});

describe('export a frozen multi-video lesson', () => {
  it('includes both files and preserves the segment binding in a v2 ZIP', async () => {
    const course = { category: { name: 'Humanities' }, plans: [], trialRows: [], trialEnabled: false };
    const snapshot = { course: {
      code: 'ERH001', slug: 'erh001', learningMode: 'VIDEO_ONLY',
      learningLanguages: ['en-GB'], defaultContentLanguage: 'en-GB',
      localizations: [{ language: 'en-GB', title: 'Course' }],
      lessons: [{
        id: 'l', code: 'L001', sortOrder: 1,
        localizations: [{
          language: 'en-GB', title: 'Lesson', videoAssetId: 'first',
          videoDurationSeconds: 30, videoSegments: [
            { id: 's1', assetId: 'first', durationSeconds: 30 },
            { id: 's2', assetId: 'second', durationSeconds: 60 },
          ],
        }],
        exhibits: [], triggers: [], readings: [], questions: [],
        learningPoints: [{
          language: 'en-GB', source: 'VIDEO', code: 'V1', title: 'Point',
          timeSeconds: 41, sortOrder: 1, videoSegmentId: 's2',
        }],
      }],
    } };
    const prisma = {
      commerceCourse: { findUnique: async () => course },
      courseVersion: { findUnique: async () => ({ courseId: 'c', versionLabel: '1.0', snapshotData: snapshot }) },
      courseMediaAsset: { findMany: async () => [
        { id: 'first', extension: 'mp4', storageKey: 'files/first' },
        { id: 'second', extension: 'mp4', storageKey: 'files/second' },
      ] },
    };
    const storage = { getMedia: async (key: string) => Buffer.from(key) };
    const exported = await buildCoursePackageFromSnapshot(prisma as never, storage as never, 'c', {
      environment: 'SANDBOX', versionId: 'v',
    });
    const zip = await JSZip.loadAsync(exported.bytes);
    const manifest = JSON.parse(await zip.file('manifest.json')!.async('string'));
    expect(manifest.formatVersion).toBe(2);
    const loc = manifest.course.lessons[0].localized['en-GB'];
    expect(loc.videoSegments.map((segment: { id: string }) => segment.id)).toEqual(['s1', 's2']);
    expect(loc.videoLearningPoints[0]).toMatchObject({ segmentId: 's2', timeSeconds: 41 });
    expect(await zip.file(loc.videoSegments[1].file)!.async('string')).toBe('files/second');
  });
});
