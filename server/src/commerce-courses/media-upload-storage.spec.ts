import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  ListObjectsV2Command,
  S3Client,
} from '@aws-sdk/client-s3';
import type { CommerceCourseConfig } from './commerce.config';
import { CourseStorageService } from './storage.service';

describe('media upload staging on an S3-compatible object store', () => {
  const first = '00000000-0000-4000-8000-000000000001';
  const second = '00000000-0000-4000-8000-000000000002';
  const directory = (id: string) => 'staging/media-session-dev-' + id + '/';

  function storage() {
    return new CourseStorageService({
      mediaBucket: 'fixture-media',
      stagingBucket: 'fixture-staging',
      stagingPrefix: 'staging/',
      mediaUploadEnvironment: 'DEV',
    } as CommerceCourseConfig);
  }

  afterEach(() => jest.restoreAllMocks());

  it('lists one bounded page at a time and clears only an exact upload directory', async () => {
    const late = directory(first) + 'chunk/late';
    const similar = directory(first + '-keep') + 'retained';
    const live = directory(second) + 'retained';
    const pkg = 'staging/package-import/retained';
    const peer = 'staging/media-session-sit-' + first + '/retained';
    const objects = new Set([late, similar, live, pkg, peer]);
    const requests: (ListObjectsV2Command | DeleteObjectsCommand)[] = [];
    jest.spyOn(S3Client.prototype, 'send').mockImplementation(
      (async (command: ListObjectsV2Command | DeleteObjectsCommand) => {
        requests.push(command);
        if (command instanceof DeleteObjectsCommand) {
          for (const { Key } of command.input.Delete?.Objects ?? []) {
            if (Key) objects.delete(Key);
          }
          return { $metadata: {} };
        }
        if (command.input.Delimiter) {
          return command.input.ContinuationToken
            ? { $metadata: {}, CommonPrefixes: [{ Prefix: directory(second) }] }
            : {
                $metadata: {},
                IsTruncated: true,
                NextContinuationToken: 'second-page',
                CommonPrefixes: [
                  { Prefix: directory(first) },
                  { Prefix: directory(first + '-keep') },
                  { Prefix: 'staging/package-import/' },
                  { Prefix: peer.slice(0, peer.lastIndexOf('/') + 1) },
                ],
              };
        }
        return {
          $metadata: {},
          Contents: [...objects]
            .filter((key) => key.startsWith(command.input.Prefix ?? ''))
            .map((Key) => ({ Key })),
        };
      }) as typeof S3Client.prototype.send,
    );

    const store = storage();
    const pages = store.mediaUploadStagingPages();
    expect((await pages.next()).value).toEqual([first]);
    expect(requests).toHaveLength(1);
    expect(requests[0].input).toMatchObject({
      Bucket: 'fixture-staging',
      Prefix: 'staging/media-session-dev-',
      Delimiter: '/',
      MaxKeys: 32,
    });
    expect((await pages.next()).value).toEqual([second]);
    expect(requests[1].input).toMatchObject({
      ContinuationToken: 'second-page',
    });
    expect((await pages.next()).done).toBe(true);

    await store.clearMediaUploadStaging(first);
    expect(requests[2].input).toMatchObject({ Prefix: directory(first) });
    expect(requests[3].input).toMatchObject({ Delete: { Objects: [{ Key: late }] } });
    expect(store.mediaUploadStagingKey(first, 'chunk/late')).toBe(late.slice('staging/'.length));
    expect([...objects]).toEqual([similar, live, pkg, peer]);
  });

  it('surfaces a listing failure without attempting deletion', async () => {
    const error = new Error('synthetic staging access failure');
    const send = jest.spyOn(S3Client.prototype, 'send').mockImplementation(
      (async () => { throw error; }) as typeof S3Client.prototype.send,
    );
    const pages = storage().mediaUploadStagingPages();
    await expect(pages.next()).rejects.toBe(error);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toBeInstanceOf(ListObjectsV2Command);
  });

  it('rejects an overlapping configured staging root before listing objects', async () => {
    const send = jest.spyOn(S3Client.prototype, 'send');
    const store = new CourseStorageService({
      mediaBucket: 'fixture-shared',
      stagingBucket: 'fixture-shared',
      mediaPrefix: 'fixture/',
      stagingPrefix: 'fixture/course-media/',
    } as CommerceCourseConfig);
    await expect(store.mediaUploadStagingPages().next()).rejects.toThrow(
      'unsafe or overlapping staging',
    );
    expect(send).not.toHaveBeenCalled();
  });
});

describe('chunked upload final object inventory', () => {
  const session = '00000000-0000-4000-8000-000000000001';
  const asset = '00000000-0000-4000-8000-000000000002';

  afterEach(() => jest.restoreAllMocks());

  it('scans a bounded namespace and deletes only the exact object key', async () => {
    const config = {
      mediaBucket: 'fixture-media',
      mediaPrefix: 'fixture/',
      stagingBucket: 'fixture-staging',
      stagingPrefix: 'staging/',
      mediaUploadEnvironment: 'DEV',
    } as CommerceCourseConfig;
    const store = new CourseStorageService(config);
    const peer = new CourseStorageService({ ...config, mediaUploadEnvironment: 'SIT' });
    const key = store.mediaUploadKey(session, asset, 'mp4');
    const peerKey = peer.mediaUploadKey(session, asset, 'mp4');
    expect(peerKey).not.toBe(key);
    const prefix = key.slice(0, key.lastIndexOf('/') + 1);
    const requests: (ListObjectsV2Command | DeleteObjectCommand)[] = [];
    jest.spyOn(S3Client.prototype, 'send').mockImplementation(
      (async (command: ListObjectsV2Command | DeleteObjectCommand) => {
        requests.push(command);
        if (command instanceof DeleteObjectCommand) return { $metadata: {} };
        return command.input.ContinuationToken
          ? { $metadata: {}, Contents: [{ Key: 'fixture/' + key }] }
          : {
              $metadata: {}, IsTruncated: true, NextContinuationToken: 'next',
              Contents: [
                { Key: 'fixture/course-media/ordinary/' + asset + '.mp4' },
                { Key: 'fixture/' + peerKey },
                { Key: 'fixture/' + prefix + 'nested/' + key.slice(prefix.length) },
                { Key: 'fixture/' + key + '-similar' },
                { Key: 'fixture/' + prefix + 'invalid.mp4' },
              ],
            };
      }) as typeof S3Client.prototype.send,
    );

    const pages = store.mediaUploadObjectPages();
    expect((await pages.next()).value).toEqual([]);
    expect(requests[0].input).toMatchObject({
      Bucket: 'fixture-media', Prefix: 'fixture/' + prefix, Delimiter: '/', MaxKeys: 32,
    });
    expect((await pages.next()).value).toEqual([{ sessionId: session, key }]);
    expect(requests[1].input).toMatchObject({ ContinuationToken: 'next' });
    expect((await pages.next()).done).toBe(true);
    await store.removeMedia(key);
    expect(requests[2]).toBeInstanceOf(DeleteObjectCommand);
    expect(requests[2].input).toEqual({ Bucket: 'fixture-media', Key: 'fixture/' + key });
  });

  it('skips automatic cleanup on S3 when APP_ENV does not identify a scope', async () => {
    const send = jest.spyOn(S3Client.prototype, 'send');
    const store = new CourseStorageService({
      mediaBucket: 'shared-fixture',
      stagingPrefix: 'staging/',
    } as CommerceCourseConfig);
    expect(store.mediaUploadKey(session, asset, 'mp4')).toContain('unscoped');
    expect((await store.mediaUploadObjectPages().next()).done).toBe(true);
    expect((await store.mediaUploadStagingPages().next()).done).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });

  it('rejects a local multipart directory redirected into ordinary media', async () => {
    const root = await mkdtemp(join(tmpdir(), 'upload-directory-'));
    try {
      const config = { mediaRoot: join(root, 'media'), packageStagingRoot: join(root, 'staging') };
      const store = new CourseStorageService(config as CommerceCourseConfig);
      const ordinary = join(config.mediaRoot, 'course-media', 'ordinary');
      const key = store.mediaUploadKey(session, asset, 'mp4');
      const target = join(config.mediaRoot, dirname(key));
      const file = join(ordinary, basename(key));
      await mkdir(ordinary, { recursive: true });
      await writeFile(file, 'keep');
      await symlink(ordinary, target, 'dir');
      await expect(store.mediaUploadObjectPages().next()).rejects.toThrow('redirected');
      expect(await readFile(file, 'utf8')).toBe('keep');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
