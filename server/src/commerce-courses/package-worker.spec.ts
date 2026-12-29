import { Logger } from '@nestjs/common';
import { PackageWorker } from './package-worker';
import { PublishingService } from './publishing.service';
import { buildCoursePackageFromSnapshot } from './exporter';

jest.mock('./exporter', () => ({
  buildCoursePackage: jest.fn(),
  buildCoursePackageFromSnapshot: jest.fn(),
}));

type Claim = {
  id: string;
  courseId: string;
  sourceVersionId: string | null;
  actorEmployeeId: null;
  attempts: number;
  lockedBy: string;
  storageKey?: string | null;
};
type Job = Claim & {
  kind: string;
  status: string;
  cancelRequested: boolean;
  storageKey: string | null;
};
type State = { job: Job; mark: boolean; events: number };
type Write = { where: Partial<Job>; data: Partial<Job> };
const build = jest.mocked(buildCoursePackageFromSnapshot);
const packed = (value: string) => ({
  bytes: Buffer.from(value),
  fileName: 'A_3.4.zip',
  versionLabel: '3.4',
});

// A transactional double for the commit and acknowledgement boundaries.
// The real claim SQL and PostgreSQL's locking semantics need separate tests.
function setup() {
  const claim: Claim = {
    id: 'job',
    courseId: 'course',
    sourceVersionId: 'v1',
    actorEmployeeId: null,
    attempts: 1,
    lockedBy: 'worker',
  };
  const state: State = {
    job: {
      ...claim,
      kind: 'EXPORT',
      cancelRequested: false,
      status: 'EXPORTING',
      storageKey: null,
    },
    mark: false,
    events: 0,
  };
  const faults = {
    stage: false,
    history: false,
    version: false,
    receipt: false,
    unreachable: false,
    outage: false,
    unknown: false,
  };
  const objects = new Map<string, Buffer>();
  const storage = {
    stagingKey: (id: string, file: string) => id + '/' + file,
    putStaging: (key: string, bytes: Buffer) => {
      objects.set(key, bytes);
      if (faults.stage)
        return Promise.reject(Error('lost upload acknowledgement'));
      return Promise.resolve();
    },
    getStaging: (key: string) => Promise.resolve(objects.get(key)),
    removeStaging: (key: string) => {
      objects.delete(key);
      return Promise.resolve();
    },
  };
  const api = (s: State) => ({
    $queryRaw: () => Promise.resolve([{ id: 'course', liveVersionId: 'v1' }]),
    coursePackageJob: {
      findUnique: () => {
        if (faults.unreachable) return Promise.reject(Error('offline'));
        return Promise.resolve(faults.unknown ? null : s.job);
      },
      updateMany: ({ where, data }: Write) => {
        if (faults.unreachable) return Promise.reject(Error('offline'));
        const match = Object.keys(where).every(
          (k) => s.job[k as keyof Job] === where[k as keyof Job],
        );
        if (match) Object.assign(s.job, data);
        return Promise.resolve({ count: Number(match) });
      },
    },
    courseVersion: {
      update: () => {
        if (faults.version)
          return Promise.reject(Error('version write failed'));
        s.mark = true;
        return Promise.resolve({
          id: 'v1',
          courseId: 'course',
          versionNo: 4,
          versionLabel: '3.4',
        });
      },
    },
    courseAuthoringActivity: {
      create: () => {
        if (faults.history) return Promise.reject(Error('history failed'));
        s.events++;
        return Promise.resolve();
      },
    },
  });
  let transaction: ReturnType<typeof api> | undefined;
  const db = {
    ...api(state),
    $executeRaw: jest.fn().mockResolvedValue(1),
    $transaction: async (
      logic: (tx: ReturnType<typeof api>) => Promise<unknown>,
    ) => {
      const copy = structuredClone(state);
      transaction = api(copy);
      const result = await logic(transaction);
      Object.assign(state, copy);
      if (faults.receipt) {
        if (faults.outage) faults.unreachable = true;
        throw Error('commit response lost');
      }
      return result;
    },
  };
  const publication = new PublishingService(
    db as never,
    {} as never,
    {} as never,
  );
  const approved = jest
    .spyOn(publication, 'assertExportable')
    .mockResolvedValue({
      versionId: 'v1',
      versionLabel: '3.4',
      courseCode: 'A',
    });
  const worker = new PackageWorker(db as never, storage as never, publication, {
    environmentLabel: 'Sandbox',
    jobStaleMs: 3000,
  } as never, { reconcilePackageJobs: jest.fn().mockResolvedValue(undefined), runQueuedImport: jest.fn().mockResolvedValue(false) } as never);
  const run = (job = claim) =>
    (worker as unknown as { runExport(row: Claim): Promise<void> }).runExport(
      job,
    );
  return {
    worker,
    db,
    run,
    approved,
    claim,
    objects,
    state,
    faults,
    transaction: () => transaction,
  };
}
beforeEach(() => {
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  build.mockReset().mockResolvedValue(packed('zip'));
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('one export publishes a downloadable artifact and its series marker/history together', async () => {
  const f = setup();
  await f.run();
  expect(f.state).toMatchObject({
    job: { status: 'READY' },
    events: 1,
    mark: true,
  });
  expect(await f.worker.readExport('job')).toEqual(Buffer.from('zip'));
  expect(f.approved).toHaveBeenCalledWith('course', f.transaction());
  await f.run();
  expect(f.state.events).toBe(1);
  expect(f.objects.size).toBe(1);
});

it.each(['history', 'version', 'stage'] as const)(
  'failure at %s leaves no visible success, history or series bump',
  async (key) => {
    const f = setup();
    f.faults[key] = true;
    await f.run();
    expect(f.state).toMatchObject({
      job: { status: 'FAILED' },
      events: 0,
      mark: false,
    });
    expect(await f.worker.readExport('job')).toBeNull();
    expect(f.objects.size).toBe(0);
  },
);

it('a missing source or a new live version cannot be silently substituted', async () => {
  const f = setup();
  f.claim.sourceVersionId = f.state.job.sourceVersionId = null;
  await f.run();
  expect(f.state.job.status).toBe('FAILED');
  expect(build).not.toHaveBeenCalled();
  const g = setup();
  g.approved.mockResolvedValue({
    versionId: 'v2',
    versionLabel: '3.5',
    courseCode: 'A',
  });
  await g.run();
  expect(g.state).toMatchObject({
    job: { status: 'FAILED' },
    events: 0,
    mark: false,
  });
});

it('a lost commit response cannot delete or revoke the committed ZIP', async () => {
  const f = setup();
  f.faults.receipt = true;
  await f.run();
  expect(f.state).toMatchObject({
    job: { status: 'READY' },
    events: 1,
    mark: true,
  });
  expect(await f.worker.readExport('job')).toEqual(Buffer.from('zip'));
});

it.each(['slow success', 'slow failure', 'cancel'])(
  '%s cannot supersede a reclaimed or cancelled export',
  async (mode) => {
    const f = setup();
    build.mockImplementationOnce(async () => {
      if (mode === 'cancel')
        Object.assign(f.state.job, {
          status: 'CANCELLED',
          cancelRequested: true,
        });
      else {
        // Reclaim even by a worker with the same process tag must change authority.
        f.state.job.attempts++;
        await f.run({ ...f.claim, attempts: 2 });
      }
      if (mode === 'slow failure') throw Error('old attempt failed');
      return packed('old');
    });
    await f.run();
    const cancelled = mode === 'cancel';
    expect(f.state.job.status).toBe(cancelled ? 'CANCELLED' : 'READY');
    expect(f.state.events).toBe(cancelled ? 0 : 1);
    expect(await f.worker.readExport('job')).toEqual(
      cancelled ? null : Buffer.from('zip'),
    );
    expect(f.objects.size).toBe(cancelled ? 0 : 1);
  },
);

it('a slow pack renews its claim while running and stops afterwards', async () => {
  jest.useFakeTimers();
  const f = setup();
  build.mockImplementationOnce(async () => {
    await jest.advanceTimersByTimeAsync(2200);
    return packed('zip');
  });
  await f.run();
  const beats = f.db.$executeRaw.mock.calls.length;
  expect(beats).toBeGreaterThan(0);
  await jest.advanceTimersByTimeAsync(9000);
  expect(f.db.$executeRaw).toHaveBeenCalledTimes(beats);
});

it.each(['outage', 'unknown'] as const)(
  'lost commit acknowledgement and %s receipt keep the winning object',
  async (mode) => {
    const f = setup();
    f.faults.receipt = true;
    f.faults[mode] = true;
    if (mode === 'outage') await expect(f.run()).rejects.toThrow('offline');
    else await f.run();
    f.faults.unreachable = false;
    f.faults.unknown = false;
    expect(await f.worker.readExport('job')).toEqual(Buffer.from('zip'));
    expect(f.state.events).toBe(1);
  },
);

it('historical ready exports still download using their recorded key', async () => {
  const f = setup();
  Object.assign(f.state.job, {
    status: 'READY',
    sourceVersionId: null,
    storageKey: 'job/export.zip',
  });
  f.objects.set('job/export.zip', Buffer.from('legacy'));
  expect(await f.worker.readExport('job')).toEqual(Buffer.from('legacy'));
  expect(build).not.toHaveBeenCalled();
});

it('a mismatched owner cannot pack even for the same attempt number', async () => {
  const f = setup();
  f.state.job.lockedBy = 'new owner';
  await f.run();
  expect(build).not.toHaveBeenCalled();
  expect(f.state.job.status).toBe('EXPORTING');
});


it('cleans the persisted object of an abandoned export before the replacement becomes ready', async () => {
  const f = setup();
  const abandoned = 'job/export-1-abandoned.zip';
  const next = { ...f.claim, attempts: 2, lockedBy: 'replacement', storageKey: abandoned };
  Object.assign(f.state.job, next);
  f.objects.set(abandoned, Buffer.from('old attempt'));

  await f.run(next);

  expect(f.state.job).toMatchObject({ status: 'READY', attempts: 2 });
  expect(f.state.events).toBe(1);
  expect([...f.objects.keys()]).toEqual([f.state.job.storageKey]);
  expect(f.objects.has(abandoned)).toBe(false);
  expect(await f.worker.readExport(f.claim.id)).toEqual(Buffer.from('zip'));
});

it('drains an active import without claiming the next export', async () => {
  let notify!: () => void;
  const entered = new Promise<void>((resolve) => (notify = resolve));
  let finish!: (processed: boolean) => void;
  const jobs = {
    reconcilePackageJobs: jest.fn().mockResolvedValue(undefined),
    runQueuedImport: jest.fn(() => {
      notify();
      return new Promise<boolean>((resolve) => (finish = resolve));
    }),
  };
  const db = { $queryRaw: jest.fn().mockResolvedValue([]) };
  const worker = new PackageWorker(
    db as never,
    {} as never,
    {} as never,
    { jobHeartbeatMs: 1000, jobConcurrency: 2 } as never,
    jobs as never,
  );
  const poller = worker as unknown as { tick(): Promise<void> };
  const running = poller.tick();
  await entered;
  let stopped = false;
  const drained = Promise.resolve(worker.onModuleDestroy()).then(() => {
    stopped = true;
  });
  await Promise.resolve();
  const stoppedTooSoon = stopped;
  finish(true);
  await Promise.all([drained, running]);
  await poller.tick();
  expect(db.$queryRaw).not.toHaveBeenCalled();
  expect(stoppedTooSoon).toBe(false);
  expect(jobs.runQueuedImport).toHaveBeenCalledTimes(1);
});
