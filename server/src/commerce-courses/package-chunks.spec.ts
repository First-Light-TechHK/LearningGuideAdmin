import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PackageJobsService } from './package-jobs.service';
import { CourseStorageService } from './storage.service';

describe.each(['UPLOADING', 'UPLOADING_PACKAGE'])('%s', (stage) => {
  let root: string;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'lg-upload-'));
  });
  afterEach(() => fs.rm(root, { recursive: true, force: true }));

  function fixture() {
    const row = {
      id: 'one',
      kind: 'IMPORT',
      status: 'VALIDATING',
      stage,
      bytesTotal: 3,
      bytesReceived: 0,
      progress: 0,
    };
    const jobs = {
      findUnique: () => Promise.resolve({ ...row }),
      updateMany: ({
        where,
        data,
      }: {
        where: { status?: unknown; stage?: string };
        data: Partial<typeof row>;
      }) => {
        if (
          (typeof where.status === 'string' && where.status !== row.status) ||
          (where.stage && where.stage !== row.stage)
        )
          return Promise.resolve({ count: 0 });
        Object.assign(row, data);
        return Promise.resolve({ count: 1 });
      },
    };
    const store = new CourseStorageService({
      mediaRoot: root,
      packageStagingRoot: root,
    } as never);
    const pending = new Set<string>();
    const service = new PackageJobsService(
      { coursePackageJob: jobs,
        $queryRaw: async () => [{ pending: pending.size > 0 }],
        $executeRaw: async (sql: TemplateStringsArray, token: string) => {
          if (sql[0].includes('INSERT')) {
            if (row.status !== 'VALIDATING' || row.stage !== stage) return 0;
            pending.add(token);
          } else pending.delete(token);
          return 1;
        },
      } as never,
      store,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const send = (text = 'abc', index = 0) =>
      stage === 'UPLOADING'
        ? service.appendRawChunk(row.id, index, Buffer.from(text))
        : service.appendPackageChunk(row.id, index, Buffer.from(text));
    const cancel = () => service.cancelJob(row.id);
    return { row, store, send, cancel };
  }
  it('counts actual variable slices and allows fixing an invalid tail', async () => {
    const { row, send } = fixture();
    const width = 5 * 1024 * 1024;
    row.bytesTotal = 2 * width + 32;
    await send('a'.repeat(width - 1));
    await send('b'.repeat(width), 1);
    expect(row.bytesReceived).toBe(2 * width - 1);
    await expect(send('c'.repeat(32), 2)).rejects.toMatchObject({
      httpStatus: 400,
    });
    expect(row.bytesReceived).toBe(2 * width - 1);
    await send('c'.repeat(33), 2);
    expect(row.bytesReceived).toBe(row.bytesTotal);
  });
  it('verifies the tail against stored bytes even with nominal legacy progress', async () => {
    const { store, row, send } = fixture();
    const width = 5 * 1024 * 1024;
    row.bytesTotal = 2 * width + 32;
    row.bytesReceived = 2 * width;
    await store.putStaging('one/rawchunk/0', Buffer.alloc(width - 1));
    await store.putStaging('one/rawchunk/1', Buffer.alloc(width));
    await send('z'.repeat(33), 2);
    expect(row.bytesReceived).toBe(row.bytesTotal);
  });
  it('keeps accepted bytes stable across retries, conflicts and cancellation', async () => {
    const { send, cancel, store, row } = fixture();
    await expect(send('ab')).rejects.toMatchObject({ httpStatus: 400 });
    await expect(send('abc', 1)).rejects.toMatchObject({ httpStatus: 400 });
    await send();
    await send();
    await expect(send('xyz')).rejects.toMatchObject({ httpStatus: 409 });
    expect(row.bytesReceived).toBe(3);
    const files = await fs.readdir(root, { recursive: true });
    const data = await Promise.all(
      files.map(async (f) => {
        const p = path.join(root, f);
        if ((await fs.stat(p)).isFile()) return fs.readFile(p, 'utf8');
      }),
    );
    expect(data.filter(Boolean)).toEqual(['abc']);
    await cancel();
    await expect(send()).rejects.toMatchObject({ httpStatus: 409 });
    expect(await store.hasStaging('one/rawchunk/0')).toBe(false);
  });
  it('rejects a late write without affecting a neighbouring job', async () => {
    const { store, send, cancel, row } = fixture();
    await store.putStaging('other/keep', Buffer.from('keep'));
    const write = store.putStaging.bind(store);
    jest.spyOn(store, 'putStaging').mockImplementationOnce(async (...args) => {
      await cancel();
      await write(...args);
    });
    await expect(send()).rejects.toMatchObject({ httpStatus: 409 });
    expect(row).toMatchObject({ status: 'CANCELLED', bytesReceived: 0 });
    expect((await store.getStaging('other/keep')).toString()).toBe('keep');
    expect(
      (await fs.readdir(root, { recursive: true }))
        .filter((f) => f.startsWith('one/'))
        .filter((f) => !f.endsWith('/rawchunk')),
    ).toEqual([]);
  });
});

it('uses conditional creation only for immutable objects on the bucket driver', async () => {
  const store = new CourseStorageService({ mediaBucket: 'fixture' } as never);
  const client = (
    store as unknown as {
      staging: {
        client: {
          send: (cmd: { input: { IfNoneMatch?: string } }) => Promise<void>;
        };
      };
    }
  ).staging.client;
  const sends = jest.spyOn(client, 'send').mockResolvedValue(undefined);
  await store.putStaging('one/part', Buffer.from('abc'), true);
  await store.putStaging('one/report', Buffer.from('abc'));
  expect(
    sends.mock.calls.map(([command]) => command.input.IfNoneMatch),
  ).toEqual(['*', undefined]);
  const outage = new Error('storage timeout');
  sends.mockRejectedValueOnce(outage);
  await expect(store.stagingSize('one/part')).rejects.toBe(outage);
  sends.mockRejectedValueOnce(
    Object.assign(new Error('missing'), { name: 'NoSuchKey' }),
  );
  await expect(store.stagingSize('one/missing')).resolves.toBeNull();
});
