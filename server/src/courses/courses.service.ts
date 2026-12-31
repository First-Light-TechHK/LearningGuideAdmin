import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { forEditing } from '../pages/edit-stamp';
import { PrismaService } from '../prisma/prisma.service';
import { CreateCourseDto } from './dto/create-course.dto';
import { UpdateCourseDto } from './dto/update-course.dto';
import { commerceIdentitySelect, presentCourse } from '../sync/course-identity';

/** Course CRUD（开发文档 §5.1.1） */
@Injectable()
export class CoursesService {
  constructor(private readonly prisma: PrismaService) {}

  async findAll() {
    const courses = await this.prisma.course.findMany({
      orderBy: { createdAt: 'desc' },
      include: { commerceCourse: { select: commerceIdentitySelect } },
    });
    const archivedIds = courses.flatMap(({ commerceCourse }) =>
      commerceCourse?.archivedAt ? [commerceCourse.id] : [],
    );
    const reasons = await this.archiveReasons(archivedIds);
    return courses.map((course) => ({
      ...presentCourse(course),
      retiredReason: reasons.get(course.commerceCourse?.id ?? '') ?? null,
    }));
  }

  /** 单个 Course，含下属 Pages（§5.1.1，按 sortOrder 升序；2026-10-16 扁平化：lessons → pages） */
  async findOne(id: string) {
    const course = await this.prisma.course.findUnique({
      where: { id },
      include: {
        pages: { orderBy: { sortOrder: 'asc' } },
        commerceCourse: { select: commerceIdentitySelect },
      },
    });
    if (!course) {
      throw new NotFoundException('课程不存在');
    }
    const view = presentCourse(course);
    return view.courseStatus === 'archived' || view.courseStatus === 'deleted'
      ? {
          ...view,
          pages: [],
          retiredReason:
            (
              await this.archiveReasons(
                course.commerceCourse ? [course.commerceCourse.id] : [],
              )
            ).get(course.commerceCourse?.id ?? '') ?? null,
        }
      : { ...view, pages: view.pages.map(forEditing) };
  }

  private async archiveReasons(ids: string[]) {
    const reasons = new Map<string, string | null>();
    if (!ids.length) return reasons;
    const rows = await this.prisma.courseAuthoringActivity.findMany({
      where: { courseId: { in: ids }, action: 'ARCHIVE' },
      orderBy: { createdAt: 'desc' },
      distinct: ['courseId'],
      select: { courseId: true, reason: true },
    });
    for (const row of rows)
      if (row.courseId) reasons.set(row.courseId, row.reason);
    return reasons;
  }

  create(dto: CreateCourseDto) {
    return this.prisma.course.create({ data: dto });
  }

  async update(id: string, dto: UpdateCourseDto) {
    const course = await this.prisma.course.findUnique({
      where: { id },
      select: { title: true, commerceCourseId: true },
    });
    if (!course) throw new NotFoundException('课程不存在');
    if (
      course.commerceCourseId &&
      dto.title !== undefined &&
      dto.title !== course.title
    )
      throw new ConflictException({
        code: 'COURSE_TITLE_MANAGED',
        message: 'Update the course title in Course Management.',
      });
    return this.prisma.course.update({ where: { id }, data: dto });
  }

  /**
   * 删除 Course：级联删除 Page（schema onDelete: Cascade）。
   * 删除保护（§5.1.1）：存在 Release 历史时拒删，409 CONFLICT。
   */
  async remove(id: string) {
    await this.ensureExists(id);
    const releaseCount = await this.prisma.release.count({
      where: { courseId: id },
    });
    if (releaseCount > 0) {
      throw new ConflictException(
        '该课程已存在发布历史版本，拒绝删除；如需删除请先处理历史版本',
      );
    }
    await this.prisma.course.delete({ where: { id } });
    return { id };
  }

  private async ensureExists(id: string): Promise<void> {
    const exists = await this.prisma.course.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!exists) {
      throw new NotFoundException('课程不存在');
    }
  }
}
