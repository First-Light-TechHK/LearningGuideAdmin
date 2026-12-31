import { PackageJobsService } from './package-jobs.service';
import { PackageImporter } from './package-importer';
import type { PackageManifest } from './contracts/manifest';

const manifest: PackageManifest = {
  format: 'lg-course-package',
  formatVersion: 1,
  packageId: 'synthetic',
  source: {},
  exportedAt: '2026-01-01T00:00:00Z',
  incomplete: false,
  course: {
    code: 'SCI001',
    slug: 'example',
    category: '',
    learningMode: 'VIDEO_ONLY',
    defaultContentLanguage: 'en-GB',
    learningLanguages: ['en-GB'],
    localized: { 'en-GB': { title: 'Example' } },
    lessons: [],
    trial: { enabled: false, lessons: [] },
    pricing: [],
  },
};

function fixture(
  fault: 'none' | 'draft' | 'ready' | 'cleanup' | 'plans' | 'ack' | 'claim-ack' | 'other-claim',
) {
  let state = {
    job: {
      id: 'test-job',
      kind: 'IMPORT',
      status: 'AWAITING_CONFIRM',
      stage: 'VALIDATED',
      courseId: null as string | null,
      lockedBy: null as string | null,
    },
    drafts: [] as string[],
    history: 0,
  };
  function table(read: () => typeof state) {
    type Job = typeof state.job;
    const updateMany = ({
      where,
      data,
    }: {
      where: Partial<Job>;
      data: Partial<Job>;
    }) => {
      const { job } = read();
      if (
        where.id !== job.id ||
        (where.status && where.status !== job.status) ||
        (where.kind && where.kind !== job.kind) ||
        (where.lockedBy !== undefined && where.lockedBy !== job.lockedBy)
      ) return Promise.resolve({ count: 0 });
      if (fault === 'ready' && data.status === 'READY')
        throw new Error('receipt unavailable');
      if (fault === 'other-claim' && data.status === 'IMPORTING') {
        Object.assign(job, { status: 'IMPORTING', lockedBy: 'another-request' });
        throw new Error('claim response lost');
      }
      Object.assign(job, data);
      if (fault === 'claim-ack' && data.status === 'IMPORTING')
        throw new Error('claim response lost');
      return Promise.resolve({ count: 1 });
    };
    return {
      findUnique: () => Promise.resolve({ ...read().job }),
      updateMany,
      update: async (input: Parameters<typeof updateMany>[0]) => {
        if (!(await updateMany(input)).count) throw new Error('claim missing');
        return read().job;
      },
    };
  }
  const db = {
    $queryRaw: async () => [{ pending: false }],
    coursePackageJob: table(() => state),
    commerceCourse: { findFirst: () => Promise.resolve(null) },
    courseCodeReservation: { findUnique: () => Promise.resolve(null) },
    coursePlan: {
      findMany: () => {
        if (fault === 'plans') throw new Error('plans unavailable');
        return [];
      },
    },
    $transaction: async (run: (tx: unknown) => Promise<unknown>) => {
      const pending = structuredClone(state);
      const value = await run({
        coursePackageJob: table(() => pending),
        commerceCourse: {
          create: ({ data }: { data: { id: string } }) => {
            pending.drafts.push(data.id);
          },
        },
        courseAuthoringActivity: {
          create: () => {
            if (fault === 'draft') throw new Error('draft unavailable');
            pending.history++;
          },
        },
      });
      state = pending;
      if (fault === 'ack') throw new Error('connection closed after commit');
      return value;
    },
  };
  const storage = {
    stagingKey: () => 'manifest',
    getStaging: () => Promise.resolve(Buffer.from(JSON.stringify(manifest))),
    clearStagingPrefix: () => {
      if (fault === 'cleanup') throw new Error('staging unavailable');
    },
  };
  const importer = new PackageImporter(
    db as never,
    storage as never,
    {} as never,
  );
  const service = new PackageJobsService(
    db as never,
    storage as never,
    {} as never,
    importer,
    {} as never,
    {} as never,
    {} as never,
  );
  return {
    confirm: () => service.confirmImport('test-job', {}, null),
    read: () => state,
  };
}

describe('course package confirmation', () => {
  it.each(['none', 'plans', 'cleanup', 'ack', 'claim-ack'] as const)(
    'reports exactly one durable import after %s',
    async (fault) => {
      const { confirm, read } = fixture(fault);
      const result = await confirm();
      expect(read().job).toMatchObject({
        status: 'READY',
        stage: 'COMMITTED',
        courseId: read().drafts[0],
      });
      expect(result).toMatchObject({
        courseId: read().drafts[0],
        status: 'READY',
      });
      await expect(confirm()).rejects.toMatchObject({ httpStatus: 409 });
      expect(read().drafts).toHaveLength(1);
      expect(read().history).toBe(1);
    },
  );
  it('does not apply another request’s import after a lost claim response', async () => {
    const { confirm, read } = fixture('other-claim');
    await expect(confirm()).rejects.toThrow('claim response lost');
    expect(read().job).toMatchObject({ status: 'IMPORTING', lockedBy: 'another-request' });
    expect(read().drafts).toEqual([]);
    expect(read().history).toBe(0);
  });
  it.each(['ready', 'draft'] as const)(
    'leaves no draft or history if %s cannot be written',
    async (fault) => {
      const { confirm, read } = fixture(fault);
      await expect(confirm()).rejects.toMatchObject({ httpStatus: 500 });
      expect(read().job.status).toBe('FAILED');
      expect(read().drafts).toEqual([]);
      expect(read().history).toBe(0);
    },
  );
});


it('reports an abandoned confirmation and cleans only its uncommitted storage', async () => {
  const job = {
    id: 'abandoned', kind: 'IMPORT', status: 'IMPORTING', stage: 'VALIDATED',
    lockedBy: 'lost instance', heartbeatAt: new Date(0), storageKey: 'abandoned/package.zip',
    report: { errors: [], warnings: [], pendingMediaKeys: ['course-media/course/abandoned.png', 'course-media/course/retained.png'] },
  };
  const rows = {
    findUnique: jest.fn(async () => ({ ...job })),
    updateMany: jest.fn(async ({ data }) => { Object.assign(job, data); return { count: 1 }; }),
  };
  const storage = { removeMedia: jest.fn(async () => {}), clearStagingPrefix: jest.fn(async () => {}) };
  const importer = { importPackage: jest.fn(), importIntoExistingCourse: jest.fn() };
  const service = new PackageJobsService(
    { $queryRaw: async () => [{ pending: false }], coursePackageJob: rows, courseMediaAsset: { findMany: async () => [{ storageKey: 'course-media/course/retained.png' }] } } as never,
    storage as never, {} as never, importer as never,
    {} as never, {} as never, { jobStaleMs: 1000 } as never,
  );

  await expect(service.getJob(job.id)).resolves.toMatchObject({
    status: 'FAILED', stage: 'INTERRUPTED', report: { errors: [], warnings: [] },
  });
  expect(storage.removeMedia).toHaveBeenCalledTimes(1);
  expect(storage.removeMedia).toHaveBeenCalledWith('course-media/course/abandoned.png');
  expect(storage.clearStagingPrefix).toHaveBeenCalledWith(job.id);
  expect(importer.importPackage).not.toHaveBeenCalled();
  expect(importer.importIntoExistingCourse).not.toHaveBeenCalled();
  expect(job.storageKey).toBeNull();
});
