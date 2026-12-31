import {
  Controller,
  BadRequestException,
  ServiceUnavailableException,
  Get,
  Headers,
  NotFoundException,
  Optional,
  Param,
  Query,
  Res,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Response } from 'express';

import { sendMedia } from './media-stream';
import { OperationsService } from './operations.service';
import { PortalProjectionService } from './portal-projection.service';
import { PortalPreviewService } from './portal-preview.service';
import { CourseStorageService } from './storage.service';

/**
 * Portal 只读投影（v1 形状）。服务令牌鉴权（/api 路由在 route-access 登记为 service）。
 * Portal 现有页面消费；v2 新契约另开 /api/portal/v2（P1b/后续）。
 */
@Controller('portal/v1')
export class PortalCoursesController {
  constructor(
    private readonly projection: PortalProjectionService,
    private readonly preview: PortalPreviewService,
    private readonly storage: CourseStorageService,
    private readonly operations: OperationsService,
    @Optional() private readonly config?: ConfigService,
  ) {}

  @Get('course-delivery-heads')
  deliveryHeads(@Res({ passthrough: true }) response: Response) {
    // The /portal service guard validates X-API-Key. Never expose delivery
    // receipts in the development mode that disables the global guard.
    const source = this.config?.get<string>('COURSE_SYNC_SOURCE')?.trim();
    if (this.config?.get<string>('AUTH_ENABLED') !== 'true' ||
        !this.config.get<string>('AUTH_TOKEN')?.trim() || !source) {
      throw new ServiceUnavailableException('Course sync verification unavailable');
    }
    response.setHeader('Cache-Control', 'private, no-store');
    return this.projection.deliveryHeads(source);
  }

  @Get('courses')
  list(
    @Query('limit') limit?: string,
    @Query('paged') paged?: string,
    @Query('afterId') afterId?: string,
    @Query('audience') audience?: string,
    @Query('snapshot') snapshot?: string,
    @Headers('if-none-match') ifNoneMatch?: string,
    @Res({ passthrough: true }) response?: Response,
  ) {
    if (snapshot === '1' && limit === '200' && audience === 'enrolled' && paged === '1'
        && afterId === undefined && response?.req.method === 'GET'
        && Object.keys(response.req.query).length === 4
        && this.config?.get<string>('AUTH_ENABLED') === 'true') {
      return this.enrolledCatalogue(response, ifNoneMatch);
    }
    const parsedLimit = limit === undefined ? undefined : Number(limit);
    if (snapshot === '1' && parsedLimit !== undefined &&
      (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 200))
      throw new BadRequestException('limit must be an integer from 1 to 200');
    if (snapshot === '1') return this.projection.listCourseSnapshot(parsedLimit, {
      afterId, ...(audience === 'enrolled' ? { includeHidden: true } : {}),
    });
    return paged === '1'
      ? this.projection.listCourses(parsedLimit, { afterId, ...(audience === 'enrolled' ? { includeHidden: true } : {}) })
      : this.projection.listCourses(parsedLimit);
  }

  private async enrolledCatalogue(response: Response, ifNoneMatch?: string) {
    // Express normally accepts weak matches, lists and * on res.send(). This
    // service contract accepts only the exact authority tag after authentication.
    delete response.req.headers['if-none-match'];
    response.setHeader('Cache-Control', 'private, no-store');
    const { page, etag } = await this.projection.enrolledCatalogue(ifNoneMatch);
    // An empty header list suppresses Express's automatic weak entity tag
    // without emitting an ETag on partial or degraded responses.
    response.setHeader('ETag', etag ?? []);
    if (!page) response.status(304);
    return page;
  }

  @Get('courses/:id')
  async detail(@Param('id') id: string, @Query('audience') audience?: string) {
    const course = await this.projection.getCourseById(id, audience === 'enrolled');
    if (!course)
      throw new NotFoundException({
        code: 'COURSE_NOT_FOUND',
        message: 'Course not found',
      });
    return course;
  }

  /** Portal 首页 Popular Courses 运营位：仅已发布配置，按 sortOrder 升序，跳过失效课程。 */
  @Get('popular-courses')
  popularCourses() {
    return this.operations.getPublishedPopular();
  }

  /** Portal 课程发现页 Discovery Banner：仅已发布快照，关闭/失效/缺文案时 banner 为 null。 */
  @Get('discovery-banner')
  discoveryBanner() {
    return this.operations.getPublishedBanner();
  }

  /** Portal 首页轮播 Banner：仅已发布快照，未发布/隐藏/缺字段/坏链接时 slides 为 null。 */
  @Get('home-banners')
  homeBanners() {
    return this.operations.getPublishedHomepageBanners();
  }

  /** Portal 服务端用 preview token 取草稿/指定版本数据；仍需 X-API-Key 服务鉴权。 */
  @Get('preview/course')
  async previewCourse(@Query('token') token?: string) {
    const payload = this.preview.verifyToken(token ?? '');
    const course = await this.projection.getPreviewCourse(
      payload.courseId,
      payload.versionId ?? undefined,
    );
    if (!course)
      throw new NotFoundException({
        code: 'COURSE_NOT_FOUND',
        message: 'Course not found',
      });
    return course;
  }

  @Get('media/:courseId/cover')
  async cover(
    @Param('courseId') courseId: string,
    @Res() res: Response,
    @Query('audience') audience?: string,
    @Query('publishedVersion') expectedVersionId?: string,
  ) {
    const media = await this.projection.getCoverBytes(courseId, audience === 'enrolled', expectedVersionId);
    if (media && expectedVersionId !== undefined) {
      res.setHeader('X-LG-Published-Version', encodeURIComponent(expectedVersionId));
    }
    if (!media || !(await sendMedia(res, this.storage, media))) {
      throw new NotFoundException({
        code: 'COURSE_MEDIA_NOT_FOUND',
        message: 'Cover not found.',
      });
    }
  }

  @Get('media/:courseId/assets/:assetId')
  async asset(
    @Param('courseId') courseId: string,
    @Param('assetId') assetId: string,
    @Res() res: Response,
    @Query('audience') audience?: string,
    @Query('publishedVersion') expectedVersionId?: string,
  ) {
    const media = await this.projection.getMediaBytes(courseId, assetId, audience === 'enrolled', expectedVersionId);
    if (media && expectedVersionId !== undefined) {
      res.setHeader('X-LG-Published-Version', encodeURIComponent(expectedVersionId));
    }
    if (!media || !(await sendMedia(res, this.storage, media))) {
      throw new NotFoundException({
        code: 'COURSE_MEDIA_NOT_FOUND',
        message: 'Media not found.',
      });
    }
  }
}
