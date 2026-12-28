import { PreconditionFailedException } from '@nestjs/common';
import { PortalProjectionService } from './portal-projection.service';

describe('published media version', () => {
  function fixture() {
    const course = { liveStatus: 'ONLINE', archivedAt: null, liveVersionId: 'v2', coverAssetId: 'cover' };
    const snapshot = { course: { coverAssetId: 'cover', localizations: [], lessons: [] } };
    const findVersion = jest.fn().mockResolvedValue({ snapshotData: snapshot });
    const findAsset = jest.fn().mockResolvedValue({ storageKey: 'cover.png', extension: 'png', size: 45 });
    const projection = new PortalProjectionService({
      commerceCourse: { findUnique: jest.fn().mockResolvedValue(course) },
      courseVersion: { findFirst: findVersion },
      courseMediaAsset: { findFirst: findAsset },
    } as never);
    return { projection, course, snapshot, findVersion, findAsset };
  }

  it('rejects a stale expected version before looking up a cover or lesson asset', async () => {
    const { projection, findVersion, findAsset } = fixture();
    await expect(projection.getCoverBytes('course', false, 'v1'))
      .rejects.toBeInstanceOf(PreconditionFailedException);
    await expect(projection.getMediaBytes('course', 'asset', false, 'v1'))
      .rejects.toBeInstanceOf(PreconditionFailedException);
    expect(findVersion).not.toHaveBeenCalled();
    expect(findAsset).not.toHaveBeenCalled();
  });

  it('checks current publication and audience in the final cover asset lookup', async () => {
    const { projection, findAsset } = fixture();
    await expect(projection.getCoverBytes('course')).resolves.toMatchObject({ storageKey: 'cover.png' });
    expect(findAsset).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        courseId: 'course', id: 'cover',
        course: { archivedAt: null, liveVersionId: 'v2', liveStatus: 'ONLINE', versions: { some: { id: 'v2' } } },
      },
    }));
  });

  it('shares a publication projection across concurrent asset and cover reads', async () => {
    const { projection, course, snapshot, findVersion, findAsset } = fixture();
    const { course: original } = snapshot;
    await expect(Promise.all([
      projection.getMediaBytes('course', 'cover', false, 'v2'),
      projection.getCoverBytes('course', false, 'v2'),
      projection.getMediaBytes('course', 'cover', false, 'v2'),
    ])).resolves.toHaveLength(3);
    expect(findVersion).toHaveBeenCalledTimes(1);
    expect(findAsset).toHaveBeenCalledTimes(3);
    expect(await projection.getMediaBytes('course', 'foreign', false, 'v2')).toBeNull();
    expect(findAsset).toHaveBeenCalledTimes(3);
    course.liveStatus = 'OFFLINE';
    expect(await projection.getCoverBytes('course')).toBeNull();
    course.liveStatus = 'ONLINE';
    course.liveVersionId = 'v3';
    findVersion.mockResolvedValueOnce({ snapshotData: { course: { ...original, coverAssetId: 'replacement' } } });
    await expect(projection.getMediaBytes('course', 'cover', false, 'v2'))
      .rejects.toBeInstanceOf(PreconditionFailedException);
    expect(await projection.getMediaBytes('course', 'cover', false, 'v3')).toBeNull();
    expect(findVersion).toHaveBeenCalledTimes(2);
  });

  it('retries missing or failed snapshots and keeps the legacy live cover fallback current', async () => {
    const { projection, course, findVersion, findAsset } = fixture();
    findVersion.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('temporary snapshot failure'))
      .mockResolvedValue({ snapshotData: { course: { localizations: [], lessons: [] } } });
    expect(await projection.getCoverBytes('course')).toBeNull();
    await expect(projection.getCoverBytes('course')).rejects.toThrow('temporary snapshot failure');
    await expect(projection.getCoverBytes('course')).resolves.toMatchObject({ extension: 'png' });
    course.coverAssetId = 'new-fallback';
    await expect(projection.getCoverBytes('course')).resolves.toMatchObject({ extension: 'png' });
    expect(findAsset).toHaveBeenLastCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'new-fallback', course: expect.objectContaining({ coverAssetId: 'new-fallback' }) }),
    }));
    expect(findVersion).toHaveBeenCalledTimes(3);
  });
});
