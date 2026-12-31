import { PortalProjectionService } from './portal-projection.service';
import { PortalCoursesController } from './portal-courses.controller';

describe('Portal course pagination', () => {
  const findMany = jest.fn().mockResolvedValue([]);
  const versions = jest.fn().mockResolvedValue([]);
  const service = new PortalProjectionService({
    commerceCourse: { findMany }, courseVersion: { findMany: versions },
  } as never);

  beforeEach(() => jest.clearAllMocks());

  it('preserves legacy default and ordering', async () => {
    await service.listCourses();
    expect(findMany.mock.calls[0][0]).toMatchObject({ take: 50, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }] });
  });

  it('uses ascending id and a strict keyset boundary in paged mode', async () => {
    await service.listCourses(200, { afterId: '00000000-0000-4000-8000-000000000001' });
    expect(findMany.mock.calls[0][0]).toMatchObject({
      take: 200, orderBy: { id: 'asc' },
      where: { id: { gt: '00000000-0000-4000-8000-000000000001' }, liveStatus: 'ONLINE' },
    });
  });

  it('passes pagination only when opted in', async () => {
    const projection = { listCourses: jest.fn() };
    const controller = new PortalCoursesController(projection as never, {} as never, {} as never, {} as never);
    controller.list('200', '1', '00000000-0000-4000-8000-000000000001');
    expect(projection.listCourses).toHaveBeenCalledWith(200, { afterId: '00000000-0000-4000-8000-000000000001' });
    controller.list();
    expect(projection.listCourses).toHaveBeenLastCalledWith(undefined);
  });

  it('rejects invalid snapshot limits before accessing the database', () => {
    const projection = { listCourseSnapshot: jest.fn() };
    const controller = new PortalCoursesController(projection as never, {} as never, {} as never, {} as never);
    for (const limit of ['0', '-1', '201', '1.5', 'NaN', '']) {
      expect(() => controller.list(limit, '1', undefined, undefined, '1')).toThrow();
    }
    expect(projection.listCourseSnapshot).not.toHaveBeenCalled();
  });
});

describe('invalid live versions and pagination', () => {
  it('fails the legacy list when a live version is unavailable', async () => {
    const rows = [
      { id: 'a', liveVersionId: 'missing' },
      { id: 'b', liveVersionId: 'foreign' },
      { id: 'c', liveVersionId: 'good' },
    ];
    const findMany = jest.fn().mockResolvedValueOnce(rows.slice(0, 2)).mockResolvedValueOnce(rows.slice(2));
    const versions = jest.fn().mockResolvedValueOnce([{ id: 'foreign', courseId: 'elsewhere', snapshotData: {} }]).mockResolvedValueOnce([{ id: 'good', courseId: 'c', snapshotData: { course: { localizations: [], lessons: [] } } }]);
    const service = new PortalProjectionService({ commerceCourse: { findMany }, courseVersion: { findMany: versions } } as never);
    jest.spyOn(service as never, 'toSummary' as never).mockImplementation(((row: { id: string }) => ({ id: row.id })) as never);
    await expect(service.listCourses(2, {})).rejects.toThrow('Course snapshot unavailable');
    expect(findMany).toHaveBeenCalledTimes(1);
  });
});

describe('public media with corrupt live pointer', () => {
  it('does not return media for a missing or foreign live version', async () => {
    const prisma = { commerceCourse: { findUnique: jest.fn().mockResolvedValue({ liveStatus: 'ONLINE', archivedAt: null, liveVersionId: 'v1', cover: { storageKey: 'x' } }) }, courseVersion: { findFirst: jest.fn().mockResolvedValue(null) }, courseMediaAsset: { findFirst: jest.fn().mockResolvedValue({ storageKey: 'x' }) } };
    const service = new PortalProjectionService(prisma as never);
    expect(await service.getCoverBytes('c1')).toBeNull();
    expect(await service.getMediaBytes('c1', 'a1')).toBeNull();
  });
});

test('only the trusted learner projection may resolve Hidden and both routes reject Offline', async () => {
  const row = { id: 'c1', liveStatus: 'HIDDEN', archivedAt: null, liveVersionId: 'v1', coverAssetId: null,
    trialRows: [], plans: [] };
  const snapshotData = { course: { code: 'C001', localizations: [], lessons: [], defaultContentLanguage: 'en-GB', learningLanguages: [] } };
  const findUnique = jest.fn().mockResolvedValue(row);
  const service = new PortalProjectionService({
    commerceCourse: { findUnique },
    courseVersion: { findUnique: jest.fn().mockResolvedValue({ courseId: row.id, snapshotData }) },
  } as never);
  expect(await service.getCourseById(row.id)).toBeNull();
  // Apply with a dynamic argument list so the same regression also runs against the older single-argument signature.
  expect(await Reflect.apply(service.getCourseById, service, [row.id, true])).toMatchObject({ id: row.id, liveStatus: 'HIDDEN' });
  findUnique.mockResolvedValue({ ...row, liveStatus: 'OFFLINE' });
  expect(await service.getCourseById(row.id)).toBeNull();
  expect(await Reflect.apply(service.getCourseById, service, [row.id, true])).toBeNull();
});
