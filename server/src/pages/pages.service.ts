import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type Page } from '@prisma/client';
import { forEditing } from './edit-stamp';
import { PrismaService } from '../prisma/prisma.service';
import { lockCourseRow } from '../prisma/course-lock';
import { CreatePageDto } from './dto/create-page.dto';
import { UpdatePageDto } from './dto/update-page.dto';

/** Page CRUD（开发文档 §5.1.2） */
@Injectable()
export class PagesService {
  constructor(private readonly prisma: PrismaService) {}

  /** 在指定 Course 下创建 Page；courseId 不存在时 404（2026-10-16 扁平化：原 lessonId → courseId） */
  async create(courseId: string, dto: CreatePageDto) {
    try {
      const created = await this.prisma.$transaction(async (tx) => {
        // Keep the tail lookup and insert together. Deleting a page leaves gaps.
        await lockCourseRow(tx, courseId);
        const course = await tx.course.findUnique({
          where: { id: courseId },
          select: { id: true },
        });
        if (!course) throw new NotFoundException('所属课程不存在');

        let sortOrder = dto.sortOrder;
        if (sortOrder == null) {
          const { _max } = await tx.page.aggregate({
            where: { courseId },
            _max: { sortOrder: true },
          });
          // A retry of the last possible append still has to return its page.
          if (_max.sortOrder === 2147483647) return null;
          sortOrder = (_max.sortOrder ?? -1) + 1;
        }
        return tx.page.create({
          data: {
            ...(dto.requestId && { id: dto.requestId }),
            courseId,
            title: dto.title,
            contentMd: dto.contentMd,
            sectionTags: dto.sectionTags,
            sortOrder,
          },
        });
      });
      if (created) return created;
    } catch (error) {
      if (
        !dto.requestId ||
        !(error instanceof Prisma.PrismaClientKnownRequestError) ||
        error.code !== 'P2002'
      )
        throw error;
    }

    // Read after the transaction: a unique violation aborts it on PostgreSQL.
    const page =
      dto.requestId &&
      (await this.prisma.page.findUnique({
        where: { id: dto.requestId },
      }));
    if (!page)
      throw new ConflictException('无法在末尾添加页面，请重新排序后重试');
    if (
      page.courseId !== courseId ||
      forEditing(page).editStamp !==
        forEditing({
          ...page,
          title: dto.title,
          contentMd: dto.contentMd,
          sectionTags: dto.sectionTags ?? null,
        }).editStamp
    )
      throw new ConflictException('页面创建请求已被使用');
    return page;
  }

  /** 单个 Page，含 contentMd、sectionTags（§5.1.2） */
  async findOne(id: string) {
    const page = await this.prisma.page.findUnique({ where: { id } });
    if (!page) {
      throw new NotFoundException('页面不存在');
    }
    return forEditing(page);
  }

  async update(
    id: string,
    dto: UpdatePageDto,
    stamp?: string,
    pageStamp?: string,
  ) {
    if (!pageStamp || !/^[0-9a-f]{64}$/.test(pageStamp)) {
      throw new ConflictException('页面已被修改，请重新加载后编辑');
    }

    return this.prisma.$transaction(async (tx) => {
      const page = await tx.page.findUnique({
        where: { id },
        select: { courseId: true },
      });
      if (!page) throw new NotFoundException('页面不存在');
      await lockCourseRow(tx, page.courseId);
      const [row] = await tx.$queryRaw<(Page & { workspaceStamp: Date })[]>`
        SELECT p.*, c."updatedAt" AS "workspaceStamp"
          FROM "Page" p JOIN "Course" c ON c.id = p."courseId"
         WHERE p.id = ${id} AND p."courseId" = ${page.courseId}
           FOR UPDATE OF p`;
      if (!row) throw new NotFoundException('页面不存在');
      const { workspaceStamp, ...current } = row;
      if (stamp !== undefined && workspaceStamp.toISOString() !== stamp)
        throw new ConflictException('工作区版本已变化，请重新加载后编辑');

      const original = forEditing(current);
      if (pageStamp !== original.editStamp) {
        // Confirm a replay of the visible value without another write.
        if (
          (dto.sortOrder === undefined || dto.sortOrder === current.sortOrder) &&
          forEditing({ ...current, ...dto }).editStamp === original.editStamp
        )
          return original;
        throw new ConflictException('页面已被修改，请重新加载后编辑');
      }

      return forEditing(await tx.page.update({ where: { id }, data: dto }));
    });
  }

  /**
   * 批量重排 Course 下 Page 顺序（§5.1.2，2026-10-19 新增）。
   * orderedIds 必须为该 Course 全部 Page id 的无重复完整排列，否则 400。
   * 事务内按数组下标重写 sortOrder，保证一次拖拽原子生效。
   */
  async reorder(courseId: string, orderedIds: string[]) {
    return this.prisma.$transaction(async (tx) => {
      await lockCourseRow(tx, courseId);
      const course = await tx.course.findUnique({
        where: { id: courseId },
        select: { id: true },
      });
      if (!course) throw new NotFoundException('所属课程不存在');
      const pages = await tx.page.findMany({
        where: { courseId },
        select: { id: true },
      });
      const existing = new Set(pages.map((p) => p.id));
      const isCompletePermutation =
        orderedIds.length === existing.size &&
        new Set(orderedIds).size === existing.size &&
        orderedIds.every((id) => existing.has(id));
      if (!isCompletePermutation) {
        throw new BadRequestException('排序列表必须为该课程全部页面的完整排列');
      }
      await tx.$executeRaw`
        UPDATE "Page" AS page
        SET "sortOrder" = (requested.position - 1)::integer
        FROM unnest(${orderedIds}::text[]) WITH ORDINALITY
          AS requested(id, position)
        WHERE page."courseId" = ${courseId} AND page.id = requested.id
          AND page."sortOrder" IS DISTINCT FROM (requested.position - 1)::integer`;
      return { orderedIds };
    });
  }

  async remove(id: string) {
    return this.prisma.$transaction(async (tx) => {
      const page = await tx.page.findUnique({
        where: { id },
        select: { courseId: true },
      });
      if (!page) throw new NotFoundException('页面不存在');
      await lockCourseRow(tx, page.courseId);
      const { count } = await tx.page.deleteMany({
        where: { id, courseId: page.courseId },
      });
      if (!count) throw new NotFoundException('页面不存在');
      return { id };
    });
  }

  async clearCoursePages(courseId: string, expectedPageIds: string[]) {
    return this.prisma.$transaction(async (tx) => {
      await lockCourseRow(tx, courseId);
      const course = await tx.course.findUnique({
        where: { id: courseId },
        select: { id: true },
      });
      if (!course) throw new NotFoundException('所属课程不存在');

      const pages = await tx.page.findMany({
        where: { courseId },
        select: { id: true },
      });
      const expected = new Set(expectedPageIds);
      const conflictMessage = '课程页面已变化，请重新确认后再清除';
      if (
        pages.length !== expected.size ||
        pages.some(({ id }) => !expected.has(id))
      ) {
        throw new ConflictException(conflictMessage);
      }

      const deletedPageIds = pages.map(({ id }) => id);
      const { count } = await tx.page.deleteMany({
        where: { courseId, id: { in: deletedPageIds } },
      });
      if (count !== deletedPageIds.length) {
        throw new ConflictException(conflictMessage);
      }
      return { deletedPageIds };
    });
  }
}
