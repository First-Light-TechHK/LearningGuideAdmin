import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { CoursesService } from '../courses/courses.service';
import { PagesService } from './pages.service';

describe('PagesService.create', () => {
  const requestId = '07983c97-0d51-4022-a973-ef2dd1a0492c';
  const dto = { title: 'Lesson', contentMd: 'Markdown', requestId };

  function fixture(orders: number[]) {
    const rows = orders.map((sortOrder, i) => ({
      id: 'p' + i,
      courseId: 'c1',
      title: 'Old',
      contentMd: 'Original',
      sortOrder,
    }));
    rows.push({
      id: 'other',
      courseId: 'c2',
      title: 'Other',
      contentMd: 'Unrelated',
      sortOrder: 500,
    });
    const byCourse = ({ where }: { where: { courseId: string } }) =>
      rows.filter((row) => row.courseId === where.courseId);
    const tx = {
      $executeRaw: jest.fn(),
      course: { findUnique: jest.fn().mockResolvedValue({ id: 'c1' }) },
      page: {
        count: (args: Parameters<typeof byCourse>[0]) => byCourse(args).length,
        aggregate: (args: Parameters<typeof byCourse>[0]) => {
          const values = byCourse(args).map((row) => row.sortOrder);
          return {
            _max: { sortOrder: values.length ? Math.max(...values) : null },
          };
        },
        create: ({ data }: { data: (typeof rows)[number] }) => {
          if (rows.some((row) => row.id === data.id)) {
            throw new Prisma.PrismaClientKnownRequestError('duplicate', {
              code: 'P2002',
              clientVersion: 'test',
            });
          }
          rows.push(data);
          return data;
        },
        findUnique: ({ where }: { where: { id: string } }) =>
          rows.find((row) => row.id === where.id),
      },
    };
    const prisma = {
      ...tx,
      $transaction: (fn: (db: typeof tx) => unknown) => fn(tx),
    };
    return {
      rows,
      service: new PagesService(prisma as unknown as PrismaService),
    };
  }

  it.each([
    { kept: [] },
    { kept: [0, 1, 2, 3] },
    { kept: [0, 2, 3] },
    { kept: [2, 3] },
    { kept: [7, 20, 20] },
  ])(
    'appends after the last remaining position in this course ($kept)',
    async ({ kept }) => {
      const { service, rows } = fixture(kept);
      const before = structuredClone(rows);
      const saved = await service.create('c1', dto);
      expect(saved.sortOrder).toBe(Math.max(-1, ...kept) + 1);
      expect(rows).toEqual([
        ...before,
        expect.objectContaining({ ...saved, id: requestId, courseId: 'c1' }),
      ]);
    },
  );

  it('reports an exhausted integer range without losing the last successful replay', async () => {
    const { service, rows } = fixture([2147483646]);
    const first = await service.create('c1', dto);
    expect(first.sortOrder).toBe(2147483647);
    await expect(service.create('c1', dto)).resolves.toEqual(first);
    const before = structuredClone(rows);
    await expect(
      service.create('c1', { title: 'Another', contentMd: '' }),
    ).rejects.toThrow(ConflictException);
    expect(rows).toEqual(before);
  });

  it('preserves explicit zero', async () => {
    const { service } = fixture([2, 4]);
    await expect(
      service.create('c1', { ...dto, sortOrder: 0 }),
    ).resolves.toMatchObject({ sortOrder: 0 });
  });

  it('returns the same page on a replay after the first response was lost', async () => {
    const { service, rows } = fixture([]);
    const first = await service.create('c1', dto);
    await expect(service.create('c1', dto)).resolves.toEqual(first);
    expect(rows.filter((row) => row.id === requestId)).toHaveLength(1);
  });

  it('rejects a reused create key with different section tags', async () => {
    const { service, rows } = fixture([2]);
    await service.create('c1', { ...dto, sectionTags: { h: ['first'] } });
    const before = structuredClone(rows);
    await expect(
      service.create('c1', { ...dto, sectionTags: { h: ['other'] } }),
    ).rejects.toThrow(ConflictException);
    expect(rows).toEqual(before);
  });

  it('rejects a key previously used with different page content', async () => {
    const { service } = fixture([2]);
    await service.create('c1', dto);
    await expect(
      service.create('c1', { ...dto, contentMd: 'Different' }),
    ).rejects.toThrow(ConflictException);
  });
});

describe('PagesService.clearCoursePages', () => {
  const tx = {
    $executeRaw: jest.fn(),
    course: { findUnique: jest.fn() },
    page: { findMany: jest.fn(), deleteMany: jest.fn() },
  };
  const prisma = {
    $transaction: (run: (client: typeof tx) => Promise<unknown>) => run(tx),
  };
  const service = new PagesService(prisma as unknown as PrismaService);

  beforeEach(() => {
    jest.resetAllMocks();
    tx.course.findUnique.mockResolvedValue({ id: 'c1' });
    tx.page.findMany.mockResolvedValue([{ id: 'markdown' }, { id: 'empty' }]);
    tx.page.deleteMany.mockResolvedValue({ count: 2 });
  });

  it('仅批量删除该课程的全部已确认页面，包括空白课时', async () => {
    await expect(
      service.clearCoursePages('c1', ['empty', 'markdown']),
    ).resolves.toEqual({ deletedPageIds: ['markdown', 'empty'] });
    expect(tx.page.findMany).toHaveBeenCalledWith({
      where: { courseId: 'c1' },
      select: { id: true },
    });
    expect(tx.page.deleteMany).toHaveBeenCalledTimes(1);
    expect(tx.page.deleteMany).toHaveBeenCalledWith({
      where: { courseId: 'c1', id: { in: ['markdown', 'empty'] } },
    });
  });

  it.each([['markdown'], ['markdown', 'other-course']])(
    '页面集合已变化时拒绝清除（已确认页面：%j）',
    async (...expected) => {
      await expect(service.clearCoursePages('c1', expected)).rejects.toThrow(
        ConflictException,
      );
      expect(tx.page.deleteMany).not.toHaveBeenCalled();
    },
  );

  it('并发删除导致实际删除数量不一致时抛出冲突以回滚事务', async () => {
    tx.page.deleteMany.mockResolvedValue({ count: 1 });
    await expect(
      service.clearCoursePages('c1', ['markdown', 'empty']),
    ).rejects.toThrow(ConflictException);
  });

  it('课程不存在时返回 404', async () => {
    tx.course.findUnique.mockResolvedValue(null);
    await expect(
      service.clearCoursePages('missing', ['markdown']),
    ).rejects.toThrow(NotFoundException);
    expect(tx.page.deleteMany).not.toHaveBeenCalled();
  });
});

describe('editable page versions', () => {
  const stamp = new Date('2026-12-12T12:00:00Z');
  async function open() {
    const page = {
      id: 'a',
      courseId: 'c',
      title: 'Page',
      contentMd: 'Body',
      sectionTags: { b: ['2'], a: ['1'] },
      sortOrder: 2,
    };
    const course = {
      id: 'c',
      title: 'Title',
      updatedAt: stamp,
      commerceCourse: null,
    };
    const write = jest.fn(({ data }: { data: Partial<typeof page> }) => ({
      ...Object.assign(page, data),
    }));
    const tx = {
      course: {
        findUnique: () => ({ ...course, pages: [{ ...page }] }),
        findUniqueOrThrow: () => course,
      },
      page: { findUnique: () => ({ ...page }), update: write },
      $executeRaw: jest.fn(),
      $queryRaw: jest.fn(() => [{ ...page, workspaceStamp: course.updatedAt }]),
    };
    const db = {
      ...tx,
      $transaction: (fn: (db: typeof tx) => unknown) => fn(tx),
    } as unknown as PrismaService;
    const pages = new PagesService(db);
    const original = (await new CoursesService(db).findOne('c')).pages[0];
    const initial = original.editStamp;
    function save(data: Parameters<PagesService['update']>[1], base = initial) {
      return pages.update('a', data, stamp.toISOString(), base);
    }
    return { page, course, write, pages, save, initial, tx };
  }

  it.each([
    { title: 'other' },
    { contentMd: 'later' },
    { sectionTags: { a: ['1', '2'], b: ['2'] } },
  ])(
    'keeps a subsequent change %p after an ambiguous commit',
    async (patch) => {
      const { save, page, write, initial } = await open();
      const ack = await save({ contentMd: 'mine' });
      expect(ack.editStamp).toEqual(expect.any(String));
      expect(ack.editStamp).not.toBe(initial);
      Object.assign(page, patch);
      const expected = structuredClone(page);
      await expect(
        save({
          title: 'Page',
          contentMd: 'mine',
          sectionTags: { b: ['2'], a: ['1'] },
        }),
      ).rejects.toThrow(ConflictException);
      expect(page).toEqual(expected);
      expect(write).toHaveBeenCalledTimes(1);
    },
  );

  it('accepts reordered keys, confirms a replay without writing and advances its baseline', async () => {
    const { save, page, write } = await open();
    page.sectionTags = { a: ['1'], b: ['2'] };
    page.sortOrder = 4;
    const first = await save({ contentMd: 'mine' });
    await expect(save({ contentMd: 'mine' })).resolves.toEqual(first);
    expect(write).toHaveBeenCalledTimes(1);
    await expect(
      save({ title: 'Updated' }, first.editStamp),
    ).resolves.toMatchObject({
      title: 'Updated',
      contentMd: 'mine',
      sortOrder: 4,
    });
  });

  it('blocks partial links based on stale text and prioritises changed workspace over replay', async () => {
    const { save, page, write, course } = await open();
    page.contentMd = 'other';
    await expect(
      save({ sectionTags: { a: ['update'], b: [] } }),
    ).rejects.toThrow(ConflictException);
    course.updatedAt = new Date(stamp.getTime() + 1);
    await expect(save({ contentMd: 'other' })).rejects.toThrow(
      ConflictException,
    );
    expect(write).not.toHaveBeenCalled();
  });

  it.each([undefined, stamp.toISOString()])(
    'rejects a missing page version even with workspace stamp %s',
    async (workspaceStamp) => {
      const { pages, write } = await open();
      await expect(
        pages.update('a', { contentMd: 'legacy' }, workspaceStamp),
      ).rejects.toThrow(ConflictException);
      expect(write).not.toHaveBeenCalled();
    },
  );
});
