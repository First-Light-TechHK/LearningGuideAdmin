import { PortalProjectionService } from './portal-projection.service';

function recording() {
  let current = 'v1';
  const live = {
    liveStatus: 'ONLINE',
    archivedAt: null as null | Date,
    liveVersionId: current,
  };
  const published = new Map([
    ['v1', 'a'],
    ['v2', 'b'],
  ]);
  let key = 'current.mp4';
  const load = jest.fn(async ({ where }: { where: { id: string } }) => {
    const videoAssetId = published.get(where.id);
    if (!videoAssetId) return null;
    return {
      snapshotData: {
        visibleStudyLessonIds: ['lesson'],
        course: {
          localizations: [],
          lessons: [
            {
              id: 'lesson',
              localizations: [{ language: 'en-GB', videoAssetId }],
              exhibits: [],
            },
          ],
        },
      },
    };
  });
  const service = new PortalProjectionService({
    commerceCourse: {
      findUnique: () => Promise.resolve({ ...live, liveVersionId: current }),
    },
    courseVersion: { findFirst: load },
    courseMediaAsset: {
      findFirst: ({
        where,
      }: {
        where: { course?: { liveVersionId?: string } };
      }) => {
        const required = where.course?.liveVersionId;
        return Promise.resolve(
          required && required !== current
            ? null
            : { storageKey: key, extension: 'mp4', size: 10 },
        );
      },
    },
  } as never);
  return {
    live,
    load,
    service,
    publish: (id: string) => {
      current = id;
    },
    replace: () => {
      key = 'next.mp4';
    },
  };
}

it('checks the current audience, version, and storage object on each playback request', async () => {
  const { live, service, publish, replace } = recording();
  const read = (id: string, enrolled = false) =>
    service.getMediaBytes('c', id, enrolled);
  expect(await read('a')).toMatchObject({ storageKey: 'current.mp4' });
  replace();
  expect(await read('a')).toMatchObject({ storageKey: 'next.mp4' });
  live.liveStatus = 'HIDDEN';
  expect(await read('a')).toBeNull();
  expect(await read('a', true)).not.toBeNull();
  live.liveStatus = 'OFFLINE';
  expect(await read('a', true)).toBeNull();
  live.liveStatus = 'ONLINE';
  publish('v2');
  expect(await read('a')).toBeNull();
  expect(await read('b')).not.toBeNull();
  publish('missing');
  expect(await read('b')).toBeNull();
  publish('v1');
  expect(await read('a')).not.toBeNull();
  live.archivedAt = new Date();
  expect(await read('a', true)).toBeNull();
});

it('serves simultaneous segments without repeatedly materializing an immutable publication', async () => {
  const { load, service } = recording();
  const batch = await Promise.all(
    Array.from({ length: 5 }, () => service.getMediaBytes('c', 'a')),
  );
  expect(batch.every((x) => x?.storageKey === 'current.mp4')).toBe(true);
  expect(load.mock.calls.length).toBeLessThan(batch.length);
});

it('recovers after a failed snapshot lookup and rejects non-members', async () => {
  const { load, service } = recording();
  load.mockRejectedValueOnce(new Error('temporary failure'));
  await expect(service.getMediaBytes('c', 'a')).rejects.toThrow(
    'temporary failure',
  );
  expect(await service.getMediaBytes('c', 'b')).toBeNull();
  expect(await service.getMediaBytes('c', 'a')).not.toBeNull();
});

it('does not serve the retired asset if a publication changes during the read', async () => {
  const { load, service, publish } = recording();
  const original = load.getMockImplementation()!;
  load.mockImplementationOnce(async (query) => {
    const version = await original(query);
    publish('v2');
    return version;
  });
  expect(await service.getMediaBytes('c', 'a')).toBeNull();
  expect(await service.getMediaBytes('c', 'b')).not.toBeNull();
});
