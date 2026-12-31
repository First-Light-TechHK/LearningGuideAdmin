import { NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { SyncService } from './sync.service';
import { CatalogueSourceService } from './catalogue-source.service';
import { PrismaService } from '../prisma/prisma.service';

/**
 * SyncService 单元测试（2026-10-26 改数据源后）。
 * 覆盖：目录候选列表和旧课时同步接口的兼容行为。
 */
describe('SyncService — 课程 ID 映射表同步（2026-10-26）', () => {
  const mockPrisma = {
    course: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      createMany: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    page: {
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    $transaction: jest.fn(),
    $executeRaw: jest.fn(),
  };

  let service: SyncService;
  const fixtures = [
    { externalId: 'epicureanism', title: 'Epicureanism', lessons: [] },
    { externalId: 'stoicism', title: 'Stoicism', lessons: [] },
    {
      externalId: 'quintus-horatius-flaccus',
      title: 'Quintus Horatius Flaccus',
      lessons: [],
    },
    { externalId: 'modeling-life', title: 'Modeling life', lessons: [] },
  ];
  const listCourses = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.page.findMany.mockResolvedValue([]);
    mockPrisma.course.update.mockResolvedValue({});
    mockPrisma.course.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.page.create.mockResolvedValue({});
    mockPrisma.page.update.mockResolvedValue({});
    // 事务直接以同一 mock 作为 tx 执行回调
    mockPrisma.$transaction.mockImplementation(
      (cb: (tx: typeof mockPrisma) => unknown) => cb(mockPrisma),
    );
    listCourses.mockResolvedValue(fixtures);
    service = new SyncService(
      mockPrisma as unknown as PrismaService,
      {
        listCourses,
        getCourse: (id: string) =>
          Promise.resolve(
            fixtures.find((course) => course.externalId === id) ?? null,
          ),
      } as unknown as CatalogueSourceService,
    );
  });

  it('listExternalCourses：独立知识库课程不进入同步目录', async () => {
    mockPrisma.course.findMany.mockResolvedValue([
      { id: 'c1', title: 'Epicureanism', externalId: 'epicureanism' },
      {
        id: 'c9',
        title: 'Population Growth',
        externalId: 'ext-population-001',
      },
    ]);

    const list = await service.listExternalCourses();

    const byId = new Map(list.map((item) => [item.externalId, item]));
    // 映射表课程：本地已存在的 epicureanism 为 synced，未导入的为 not_synced
    expect(byId.get('epicureanism')).toEqual(
      expect.objectContaining({ localCourseId: 'c1', status: 'synced' }),
    );
    expect(byId.get('modeling-life')).toEqual(
      expect.objectContaining({ localCourseId: null, status: 'not_synced' }),
    );
    expect(list).toHaveLength(4);
    expect(list.some((row) => row.localCourseId === 'c9')).toBe(false);
  });

  it('lists UUID-linked courses independently of legacy slug and never writes on list', async () => {
    listCourses.mockResolvedValue([
      {
        externalId: 'uuid-1',
        courseCode: 'C001',
        title: 'Same',
        localCourseId: 'ks-1',
        lessons: [],
      },
      {
        externalId: 'uuid-2',
        courseCode: 'C027',
        title: 'Same',
        localCourseId: null,
        lessons: [],
      },
    ]);
    mockPrisma.course.findMany.mockResolvedValue([
      { id: 'ks-old', title: 'Same', externalId: 'older' },
    ]);
    expect(await service.listExternalCourses()).toMatchObject([
      { externalId: 'uuid-1', localCourseId: 'ks-1', status: 'synced' },
      { externalId: 'uuid-2', localCourseId: null, status: 'not_synced' },
    ]);
    expect(mockPrisma.course.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.page.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it('creates missing online libraries by UUID and updates title metadata only', async () => {
    const updatedAt = new Date('2026-12-02T00:00:00Z');
    listCourses.mockResolvedValue([
      { externalId: 'uuid-1', title: 'Same title', localCourseId: null },
      { externalId: 'uuid-2', title: 'Same title', localCourseId: null },
      { externalId: 'uuid-3', title: 'Renamed', localCourseId: 'ks-3' },
      { externalId: 'uuid-4', title: 'Unchanged', localCourseId: 'ks-4' },
    ]);
    mockPrisma.course.createMany.mockResolvedValue({ count: 2 });
    mockPrisma.course.findMany.mockResolvedValue([
      { id: 'ks-3', title: 'Old title', updatedAt },
      { id: 'ks-4', title: 'Unchanged', updatedAt },
    ]);

    await expect(service.syncCourseTitles()).resolves.toEqual({
      created: 0,
      courseCreated: 2,
      updated: 1,
      staleMarked: 0,
      unchanged: false,
    });
    expect(listCourses).toHaveBeenCalledWith(mockPrisma);
    expect(mockPrisma.course.createMany).toHaveBeenCalledWith({
      data: [
        {
          commerceCourseId: 'uuid-1',
          externalId: 'uuid-1',
          title: 'Same title',
        },
        {
          commerceCourseId: 'uuid-2',
          externalId: 'uuid-2',
          title: 'Same title',
        },
      ],
      skipDuplicates: true,
    });
    expect(mockPrisma.course.update).toHaveBeenCalledTimes(1);
    expect(mockPrisma.course.update).toHaveBeenCalledWith({
      where: { id: 'ks-3' },
      data: { title: 'Renamed', updatedAt },
    });
    expect(mockPrisma.page.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.page.create).not.toHaveBeenCalled();
    expect(mockPrisma.page.update).not.toHaveBeenCalled();
  });

  it('shows an offline catalogue entry without syncing it or the same-name legacy library', async () => {
    const offline = {
      externalId: 'sci001-uuid',
      courseCode: 'SCI001',
      courseStatus: 'offline',
      title: 'Modeling life',
      localCourseId: null,
      lessons: [],
    };
    listCourses.mockResolvedValueOnce([offline]).mockResolvedValueOnce([]);

    await expect(service.listExternalCourses(true)).resolves.toMatchObject([
      {
        externalId: offline.externalId,
        courseStatus: 'offline',
        localCourseId: null,
      },
    ]);
    await expect(service.syncCourseTitles()).resolves.toMatchObject({
      unchanged: true,
    });
    expect(listCourses).toHaveBeenNthCalledWith(1, undefined, true);
    expect(listCourses).toHaveBeenNthCalledWith(2, mockPrisma);
    expect(mockPrisma.course.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.course.createMany).not.toHaveBeenCalled();
    expect(mockPrisma.course.update).not.toHaveBeenCalled();
  });

  it('reads the winning association after a serializable write conflict', async () => {
    mockPrisma.$transaction.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Write conflict', {
        code: 'P2034',
        clientVersion: 'test',
      }),
    );
    listCourses.mockResolvedValue([
      { externalId: 'uuid-1', title: 'Same title', localCourseId: 'ks-1' },
    ]);
    mockPrisma.course.findMany.mockResolvedValue([
      { id: 'ks-1', title: 'Same title' },
    ]);

    await expect(service.syncCourseTitles()).resolves.toMatchObject({
      courseCreated: 0,
      updated: 0,
      unchanged: true,
    });
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(2);
    expect(mockPrisma.$transaction).toHaveBeenLastCalledWith(
      expect.any(Function),
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
    expect(mockPrisma.course.createMany).not.toHaveBeenCalled();
    expect(mockPrisma.course.update).not.toHaveBeenCalled();
  });

  it('sync：映射表课程本地不存在时按 courseID + 标题建课，且报告课程新建', async () => {
    mockPrisma.course.findFirst.mockResolvedValue(null);
    mockPrisma.course.create.mockResolvedValue({ id: 'new-course' });

    const summary = await service.sync('modeling-life', 'structure');

    expect(mockPrisma.course.create).toHaveBeenCalledWith({
      data: { title: 'Modeling life', externalId: 'modeling-life' },
      select: { id: true },
    });
    // 首次导入必须让前端感知到「有变更」，否则会误提示「无变更」
    expect(summary).toEqual({
      created: 0,
      courseCreated: 1,
      updated: 0,
      staleMarked: 0,
      unchanged: false,
    });
  });

  it('sync：映射表课程已存在且标题一致时不更新', async () => {
    mockPrisma.course.findFirst.mockResolvedValue({
      id: 'c1',
      title: 'Epicureanism',
    });

    const summary = await service.sync('epicureanism', 'structure');

    expect(mockPrisma.course.update).not.toHaveBeenCalled();
    expect(summary.unchanged).toBe(true);
  });

  it('sync：映射表外但本地存在的课程返回无变更（不建课、不报错）', async () => {
    mockPrisma.course.findFirst.mockResolvedValue({ id: 'c9' });

    const summary = await service.sync('ext-population-001', 'structure');

    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(summary).toEqual({
      created: 0,
      courseCreated: 0,
      updated: 0,
      staleMarked: 0,
      unchanged: true,
    });
  });

  it('sync：映射表与本地都没有该课程时 404', async () => {
    mockPrisma.course.findFirst.mockResolvedValue(null);

    await expect(service.sync('not-exist', 'structure')).rejects.toThrow(
      NotFoundException,
    );
  });
});
