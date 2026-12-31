import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  UnauthorizedException,
  HttpCode,
  Headers,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
  UseGuards,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ConfigService } from '@nestjs/config';
import JSZip from 'jszip';
import type { Response } from 'express';

import { parseEnabledCapabilities } from '../common/capabilities';
import { effectiveCourseAction } from '../backoffice/modules/rbac/features';
import { grantsForRequest } from '../backoffice/modules/rbac/employeeFeatures';

import {
  CommerceCoursesService,
  type CourseCreateBody,
  type CourseUpdateBody,
  type LessonCreateBody,
  type LessonUpdateBody,
} from './commerce-courses.service';
import { PackageJobsService } from './package-jobs.service';
import { PackageWorker } from './package-worker';
import { PackageError } from './package-inspector';
import { parseChangeStatusBody, PublishingService } from './publishing.service';
import { TrialService } from './trial.service';
import { PricingService } from './pricing.service';
import { PreviewService } from './preview.service';
import {
  type ApplicationTestBody,
  CourseAuthoringService,
} from './course-authoring.service';
import { MediaUploadService } from './media-upload.service';
import { requireUploadAccess } from './upload-policy';
import { PortalPreviewService } from './portal-preview.service';
import { PortalProjectionService } from './portal-projection.service';
import { sendMedia } from './media-stream';
import { CourseStorageService } from './storage.service';
import type { LegacyRevision } from './course-write';
import { StudySaveService } from './study-save.service';
import {
  DraftRevisionInterceptor,
  DraftRevision,
  etagFor,
  parseIfMatch,
} from './draft-revision';
import { customLessonNumberingEnabled } from './lesson-numbering';
import { SandboxMaintenanceGuard } from './sandbox-maintenance.guard';
import { SandboxLockReleaseInterceptor } from './sandbox-lock-release.interceptor';
import type { BackofficeRequest } from '../backoffice/nest/request-context';

function uploadInteger(value: unknown): number {
  if (typeof value === 'number') return value;
  return typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
}

function actor(request: BackofficeRequest): string | null {
  return request.employee?.employeeId ?? null;
}

function uploadOwner(request: BackofficeRequest): string {
  const owner = actor(request);
  if (!owner) throw new UnauthorizedException();
  return owner;
}

function wrap<T>(fn: () => Promise<T>): Promise<T> {
  return fn().catch((error: unknown) => {
    if (error instanceof PackageError) {
      throw error;
    }
    throw error;
  });
}

/**
 * 商品课程 v2 管理接口（P1a：列表/详情/工作流/导入导出）。
 * RBAC 见 backoffice route-access：courses/* 走 course 菜单，动作按 course.* 账号级开关拆分。
 * SandboxMaintenanceGuard：Sandbox 重置 RUNNING 期间阻断写请求（409 SANDBOX_MAINTENANCE）。
 */
@UseGuards(SandboxMaintenanceGuard)
@UseInterceptors(SandboxLockReleaseInterceptor)
@Controller('backoffice/courses')
export class CommerceCoursesController {
  constructor(
    private readonly courses: CommerceCoursesService,
    private readonly jobs: PackageJobsService,
    private readonly worker: PackageWorker,
    private readonly publishing: PublishingService,
    private readonly trial: TrialService,
    private readonly pricing: PricingService,
    private readonly preview: PreviewService,
    private readonly authoring: CourseAuthoringService,
    private readonly study: StudySaveService,
    private readonly mediaUploads: MediaUploadService,
    private readonly portalPreview: PortalPreviewService,
    private readonly portalProjection: PortalProjectionService,
    private readonly storage: CourseStorageService,
    private readonly config: ConfigService,
  ) {}

  @Get()
  list(
    @Query('search') search?: string,
    @Query('lifecycleStatus') lifecycleStatus?: string,
    @Query('liveStatus') liveStatus?: string,
    @Query('categoryId') categoryId?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    return this.courses.list({
      search,
      lifecycleStatus,
      liveStatus,
      categoryId,
      page: page ? Number(page) : undefined,
      pageSize: pageSize ? Number(pageSize) : undefined,
    });
  }

  @Post()
  @HttpCode(201)
  create(@Body() body: CourseCreateBody, @Req() request: BackofficeRequest) {
    return this.courses.createCourse(body, actor(request));
  }

  /** 创建对话框显示的下一个 Course ID（只看不占）。需声明在 :id 之前；GET 属 VIEW。 */
  @Get('next-code')
  nextCode(@Query('categoryId') categoryId?: string) {
    return this.courses.nextCode(categoryId);
  }

  @Get('categories')
  categories() {
    return this.authoring.listCategories();
  }

  // 只读诊断：确认媒体存储驱动（S3 桶/前缀 或 本地路径），便于核对 S3 是否生效。需声明在 :id 之前。
  @Get('storage-info')
  storageInfo() {
    return this.jobs.storageInfo();
  }

  // 上传上限：前端在「上传视频/展品/封面」处直接展示，避免用户选完大文件才被拒。需声明在 :id 之前。
  @Get('media-limits')
  mediaLimits() {
    return this.mediaUploads.limits();
  }

  @Get(':id')
  @UseInterceptors(DraftRevisionInterceptor)
  detail(@Param('id') id: string) {
    return this.courses.detail(id);
  }

  @Delete(':id')
  @HttpCode(200)
  deleteCourse(@Param('id') id: string, @Req() request: BackofficeRequest) {
    return this.courses.archiveCourse(id, actor(request));
  }

  @Get(':id/versions')
  versions(@Param('id') id: string) {
    return this.publishing.listVersions(id);
  }

  @Get(':id/versions/:versionId')
  version(@Param('id') id: string, @Param('versionId') versionId: string) {
    return this.publishing.getVersion(id, versionId);
  }

  @Get(':id/history')
  history(
    @Param('id') id: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    return this.publishing.listHistory(id, {
      page: page ? Number(page) : undefined,
      pageSize: pageSize ? Number(pageSize) : undefined,
    });
  }

  @Get(':id/preview')
  previewCourse(
    @Param('id') id: string,
    @Query('versionId') versionId?: string,
    @Query('contentLanguage') contentLanguage?: string,
  ) {
    return this.preview.preview(id, versionId || undefined, contentLanguage);
  }

  /** 生成短时效课程预览链接（Admin 自建 Portal 风格预览页）。 */
  @Get(':id/portal-preview')
  portalPreviewLink(
    @Param('id') id: string,
    @Query('versionId') versionId?: string,
    @Query('locale') locale?: string,
    @Query('contentLanguage') contentLanguage?: string,
  ) {
    return this.portalPreview.createLink(
      id,
      versionId || undefined,
      locale || undefined,
      contentLanguage,
    );
  }

  /**
   * 预览页数据：员工会话 + 预览 token 双重要求。
   * 返回与 Portal 投影一致的详情结构（草稿或指定版本），供 Admin 预览页渲染。
   */
  @Get(':id/portal-preview/content')
  async portalPreviewContent(
    @Param('id') id: string,
    @Query('token') token?: string,
  ) {
    const payload = this.portalPreview.verifyToken(token ?? '');
    if (payload.courseId !== id)
      throw new PackageError(
        'INVALID_PREVIEW_TOKEN',
        401,
        'Preview token does not match this course.',
      );
    const course = await this.portalProjection.getPreviewCourse(
      id,
      payload.versionId ?? undefined,
    );
    if (!course)
      throw new PackageError('COURSE_NOT_FOUND', 404, 'Course not found.');
    return course;
  }

  /**
   * 预览页媒体：员工会话 + 预览 token 双重校验。
   * 与正式 Portal 媒体端点读同一个存储对象，只是允许草稿/指定版本课程
   * （不要求已 ONLINE），并支持 HTTP Range 供视频试播。
   */
  @Get(':id/portal-preview/cover')
  async portalPreviewCover(
    @Param('id') id: string,
    @Query('token') token: string,
    @Res() res: Response,
  ) {
    const payload = this.portalPreview.verifyToken(token ?? '');
    if (payload.courseId !== id) {
      throw new PackageError(
        'INVALID_PREVIEW_TOKEN',
        401,
        'Preview token does not match this course.',
      );
    }
    const media = await this.portalProjection.getPreviewCoverBytes(
      id,
      payload.versionId ?? undefined,
    );
    if (!media || !(await sendMedia(res, this.storage, media))) {
      throw new PackageError('COURSE_MEDIA_NOT_FOUND', 404, 'Cover not found.');
    }
  }
  @Get(':id/portal-preview/media/:assetId')
  async portalPreviewMedia(
    @Param('id') id: string,
    @Param('assetId') assetId: string,
    @Query('token') token: string,
    @Res() res: Response,
  ) {
    const payload = this.portalPreview.verifyToken(token ?? '');
    if (payload.courseId !== id) {
      throw new PackageError(
        'INVALID_PREVIEW_TOKEN',
        401,
        'Preview token does not match this course.',
      );
    }
    const media = await this.portalProjection.getPreviewMediaBytes(
      id,
      assetId,
      payload.versionId ?? undefined,
    );
    if (!media || !(await sendMedia(res, this.storage, media))) {
      throw new PackageError('COURSE_MEDIA_NOT_FOUND', 404, 'Media not found.');
    }
  }

  // ===== 预览媒体（Admin 课程页展示封面 / 视频 / 展品图） =====
  @Get(':id/cover')
  async cover(@Param('id') id: string, @Res() res: Response) {
    const media = await this.courses.getCoverBytes(id);
    if (!media) {
      throw new PackageError('COURSE_MEDIA_NOT_FOUND', 404, 'Cover not found.');
    }
    if (!(await sendMedia(res, this.storage, media))) {
      throw new PackageError('COURSE_MEDIA_NOT_FOUND', 404, 'Cover not found.');
    }
  }

  @Get(':id/media/:assetId')
  async media(
    @Param('id') id: string,
    @Param('assetId') assetId: string,
    @Res() res: Response,
  ) {
    const media = await this.courses.getMediaBytes(id, assetId);
    if (!media) {
      throw new PackageError('COURSE_MEDIA_NOT_FOUND', 404, 'Media not found.');
    }
    if (!(await sendMedia(res, this.storage, media))) {
      throw new PackageError('COURSE_MEDIA_NOT_FOUND', 404, 'Media not found.');
    }
  }

  // ===== 编辑工作区（第一版） =====
  @Put(':id')
  @UseInterceptors(DraftRevisionInterceptor)
  @HttpCode(200)
  updateCourse(
    @Param('id') id: string,
    @Body() body: CourseUpdateBody,
    @Req() request: BackofficeRequest,
    @DraftRevision() revision: LegacyRevision,
  ) {
    return this.courses.updateCourse(id, body, actor(request), revision);
  }

  /** 第一步（Course Information）整体保存：分类、两种语言的基本信息、追加学习语言，一个事务。 */
  @Put(':id/information')
  @UseInterceptors(DraftRevisionInterceptor)
  @HttpCode(200)
  updateInformation(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() request: BackofficeRequest,
    @DraftRevision() revision: LegacyRevision,
  ) {
    return this.courses.updateInformation(id, body, actor(request), revision);
  }

  /** 只改这次发来的键：没发的课程名、概述、条目列表保持原样。 */
  @Put(':id/localizations/:language')
  @UseInterceptors(DraftRevisionInterceptor)
  @HttpCode(200)
  updateLocalization(
    @Param('id') id: string,
    @Param('language') language: string,
    @Body() body: unknown,
    @DraftRevision() revision: LegacyRevision,
  ) {
    return this.courses.updateLocalization(id, language, body, revision);
  }

  @Post(':id/lessons')
  @UseInterceptors(DraftRevisionInterceptor)
  @HttpCode(201)
  createLesson(
    @Param('id') id: string,
    @Body() body: LessonCreateBody,
    @DraftRevision() revision: LegacyRevision,
  ) {
    return this.courses.createLesson(id, body, revision);
  }

  @Put(':id/lessons/reorder')
  @UseInterceptors(DraftRevisionInterceptor)
  @HttpCode(200)
  reorderLessons(
    @Param('id') id: string,
    @Body() body: { lessonIds: string[] },
    @DraftRevision() revision: LegacyRevision,
  ) {
    return this.courses.reorderLessons(id, body.lessonIds, revision);
  }

  @Put(':id/lessons/:lessonId/study')
  @HttpCode(200)
  async saveStudy(
    @Param('id') id: string,
    @Param('lessonId') lessonId: string,
    @Req() request: BackofficeRequest,
    @Headers('if-match') ifMatch: string | undefined,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.study.save(
      id,
      lessonId,
      actor(request),
      ifMatch,
      body,
    );
    response.setHeader('ETag', etagFor(result.revision));
    return result;
  }

  @Put(':id/lessons/:lessonId')
  @UseInterceptors(DraftRevisionInterceptor)
  @HttpCode(200)
  updateLesson(
    @Param('id') id: string,
    @Param('lessonId') lessonId: string,
    @Body() body: LessonUpdateBody,
    @DraftRevision() revision: LegacyRevision,
    @Headers('if-match') ifMatch?: string,
  ) {
    // An explicit code-only edit must carry the revision of the displayed draft.
    // Legacy title/description forms may echo an old code, never use it to rename.
    if (
      !customLessonNumberingEnabled() &&
      body && Object.keys(body).length === 1 && Object.hasOwn(body, 'code')
    ) {
      if (!Number.isSafeInteger(parseIfMatch(ifMatch))) {
        throw new BadRequestException({
          code: 'VALIDATION_ERROR',
          message: 'Editing a lesson code requires the current draft revision.',
        });
      }
      return this.courses.updateLessonCode(id, lessonId, body.code, revision);
    }
    return this.courses.updateLesson(id, lessonId, body, revision);
  }

  @Delete(':id/lessons/:lessonId')
  @UseInterceptors(DraftRevisionInterceptor)
  @HttpCode(200)
  deleteLesson(
    @Param('id') id: string,
    @Param('lessonId') lessonId: string,
    @DraftRevision() revision: LegacyRevision,
  ) {
    return this.courses.deleteLesson(id, lessonId, revision);
  }

  // ===== 课程内容创作（CM05–CM07）=====
  @Post(':id/media')
  @UseInterceptors(FileInterceptor('file'))
  uploadMedia(
    @Param('id') id: string,
    @UploadedFile()
    file:
      { originalname: string; mimetype?: string; buffer: Buffer } | undefined,
  ) {
    return this.authoring.uploadMedia(id, file);
  }

  // ===== 大文件分块上传（视频可达数百 MB，单请求会被边缘切断）=====
  @Post(':id/media/session')
  @HttpCode(200)
  createMediaUploadSession(
    @Req() request: BackofficeRequest,
    @Param('id') id: string,
    @Body() body: { fileName?: string; bytesTotal?: number },
  ) {
    requireUploadAccess(this.config, true);
    return this.mediaUploads.createSession(
      id,
      body ?? {},
      uploadOwner(request),
    );
  }

  @Get(':id/media/sessions/:sessionId')
  mediaUploadSession(
    @Req() request: BackofficeRequest,
    @Param('id') id: string,
    @Param('sessionId') sessionId: string,
  ) {
    requireUploadAccess(this.config);
    return this.mediaUploads.status(id, sessionId, uploadOwner(request));
  }

  @Put(':id/media/sessions/:sessionId/chunk')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('chunk'))
  uploadMediaChunk(
    @Req() request: BackofficeRequest,
    @Param('id') id: string,
    @Param('sessionId') sessionId: string,
    @Query('index') index: string | undefined,
    @UploadedFile() file: { buffer: Buffer } | undefined,
  ) {
    requireUploadAccess(this.config);
    return this.mediaUploads.appendChunk(
      id,
      sessionId,
      Number(index),
      file?.buffer,
      uploadOwner(request),
    );
  }

  @Post(':id/media/sessions/:sessionId/complete')
  @HttpCode(200)
  completeMediaUpload(
    @Req() request: BackofficeRequest,
    @Param('id') id: string,
    @Param('sessionId') sessionId: string,
  ) {
    requireUploadAccess(this.config);
    return this.mediaUploads.complete(id, sessionId, uploadOwner(request));
  }

  @Delete(':id/media/sessions/:sessionId')
  @HttpCode(200)
  cancelMediaUpload(
    @Req() request: BackofficeRequest,
    @Param('id') id: string,
    @Param('sessionId') sessionId: string,
  ) {
    requireUploadAccess(this.config);
    return this.mediaUploads.cancel(id, sessionId, uploadOwner(request));
  }

  @Post(':id/cover')
  @UseInterceptors(FileInterceptor('file'))
  uploadCover(
    @Param('id') id: string,
    @UploadedFile()
    file:
      { originalname: string; mimetype?: string; buffer: Buffer } | undefined,
    @DraftRevision() revision: LegacyRevision,
  ) {
    return this.authoring.uploadCover(id, file, revision);
  }

  @Delete(':id/cover')
  @HttpCode(200)
  deleteCover(
    @Param('id') id: string,
    @DraftRevision() revision: LegacyRevision,
  ) {
    return this.authoring.deleteCover(id, revision);
  }

  @Get(':id/lessons/:lessonId/video-segments')
  getLessonVideoSegments(
    @Param('id') id: string,
    @Param('lessonId') lessonId: string,
    @Query('language') language: string,
  ) {
    return this.authoring.getLessonVideoSegments(id, lessonId, language);
  }

  @Put(':id/lessons/:lessonId/video-segments')
  @HttpCode(200)
  setLessonVideoSegments(
    @Param('id') id: string,
    @Param('lessonId') lessonId: string,
    @Body()
    body: {
      language?: unknown;
      expectedVideoRevision?: unknown;
      segments?: unknown;
    },
    @DraftRevision() revision: LegacyRevision,
  ) {
    return this.authoring.setLessonVideoSegments(
      id,
      lessonId,
      body ?? {},
      revision,
    );
  }

  @Put(':id/lessons/:lessonId/video')
  @HttpCode(200)
  setLessonVideo(
    @Param('id') id: string,
    @Param('lessonId') lessonId: string,
    @Body() body: { language: string; assetId: string },
    @DraftRevision() revision: LegacyRevision,
  ) {
    return this.authoring.setLessonVideo(
      id,
      lessonId,
      body.language,
      body.assetId,
      revision,
    );
  }

  @Put(':id/lessons/:lessonId/learning-points')
  @HttpCode(200)
  saveLearningPoints(
    @Param('id') id: string,
    @Param('lessonId') lessonId: string,
    @Body()
    body: {
      language: string;
      /** 每行：id、code（认已有的行）、title、timeSeconds（可以空）。 */
      points?: unknown;
    },
    @DraftRevision() revision: LegacyRevision,
  ) {
    return this.authoring.saveVideoLearningPoints(
      id,
      lessonId,
      body.language,
      body.points ?? [],
      revision,
    );
  }

  @Put(':id/lessons/:lessonId/triggers')
  @HttpCode(200)
  saveTriggers(
    @Param('id') id: string,
    @Param('lessonId') lessonId: string,
    @Body()
    body: {
      language: string;
      /** 每行：exhibitId（可以还没选）、timeSeconds（可以空）。 */
      triggers?: unknown;
    },
    @DraftRevision() revision: LegacyRevision,
  ) {
    return this.authoring.saveTriggers(
      id,
      lessonId,
      body.language,
      body.triggers ?? [],
      revision,
    );
  }

  @Post(':id/lessons/:lessonId/exhibits')
  @HttpCode(201)
  createExhibit(
    @Param('id') id: string,
    @Param('lessonId') lessonId: string,
    @Body()
    body: {
      /** 已忽略：展品编号由服务器分配（E001、E002……）。 */
      code?: string;
      type: string;
      mediaAssetId?: string | null;
      thumbnailAssetId?: string | null;
      sourceText?: string | null;
      localized?: unknown;
    },
    @DraftRevision() revision: LegacyRevision,
  ) {
    return this.authoring.createExhibit(id, lessonId, body, revision);
  }

  /** 必须写在 `:exhibitId` 之前，否则 `order` 会被当成展品 id。 */
  @Put(':id/lessons/:lessonId/exhibits/order')
  @HttpCode(200)
  reorderExhibits(
    @Param('id') id: string,
    @Param('lessonId') lessonId: string,
    @Body()
    body: {
      /** 本课时全部展品的新顺序。 */
      exhibitIds?: unknown;
    },
    @DraftRevision() revision: LegacyRevision,
  ) {
    return this.authoring.reorderExhibits(
      id,
      lessonId,
      body.exhibitIds,
      revision,
    );
  }

  @Put(':id/lessons/:lessonId/exhibits/:exhibitId')
  @HttpCode(200)
  updateExhibit(
    @Param('id') id: string,
    @Param('lessonId') lessonId: string,
    @Param('exhibitId') exhibitId: string,
    @Body()
    body: {
      type?: string;
      mediaAssetId?: string | null;
      thumbnailAssetId?: string | null;
      sourceText?: string | null;
      localized?: unknown;
    },
    @DraftRevision() revision: LegacyRevision,
  ) {
    return this.authoring.updateExhibit(
      id,
      lessonId,
      exhibitId,
      body,
      revision,
    );
  }

  @Delete(':id/lessons/:lessonId/exhibits/:exhibitId')
  @HttpCode(200)
  deleteExhibit(
    @Param('id') id: string,
    @Param('lessonId') lessonId: string,
    @Param('exhibitId') exhibitId: string,
    @DraftRevision() revision: LegacyRevision,
  ) {
    return this.authoring.deleteExhibit(id, lessonId, exhibitId, revision);
  }

  @Put(':id/lessons/:lessonId/readings')
  @HttpCode(200)
  saveReadings(
    @Param('id') id: string,
    @Param('lessonId') lessonId: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body()
    body: {
      expectedVersion?: string;
      /** 已忽略：推荐阅读只有一份英文列表，存成 en-GB。 */
      language?: string;
      /** 每行：id（已有的行）、type（Book / Article / Paper / Other）、title、author、whyRecommended。 */
      readings?: unknown;
    },
    @DraftRevision() revision: LegacyRevision,
  ) {
    return this.authoring.saveReadings(
      id,
      lessonId,
      body.language,
      body.readings ?? [],
      body.expectedVersion ?? (ifMatch ? null : undefined),
      revision,
    );
  }

  @Post(':id/docx')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: 64 * 1024 * 1024 } }),
  )
  parseDocx(
    @Param('id') courseId: string,
    @UploadedFile() file: { originalname: string; buffer: Buffer } | undefined,
  ): Promise<{
    html: string;
    messages: Array<{ type: string; message: string }>;
  }> {
    return this.authoring.parseDocx(file, courseId);
  }

  @Post(':id/readings/import')
  @UseInterceptors(FileInterceptor('file'))
  importReadings(
    @Param('id') id: string,
    @UploadedFile() file: { originalname: string; buffer: Buffer } | undefined,
    @DraftRevision() revision: LegacyRevision,
  ) {
    return this.authoring.importReadings(id, file, revision);
  }

  @Get(':id/readings/template')
  async readingsTemplate(@Param('id') id: string, @Res() res: Response) {
    const workbook = await this.authoring.downloadReadingTemplate(id);
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="readings-template.xlsx"',
    );
    res.send(workbook);
  }

  @Put(':id/lessons/:lessonId/knowledge-test')
  @HttpCode(200)
  saveKnowledgeTest(
    @Param('id') id: string,
    @Param('lessonId') lessonId: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body()
    body: {
      expectedVersion?: string;
      enabled: boolean;
      language?: string;
      questions: Array<{
        code?: string;
        question: string;
        referenceAnswer: string;
      }>;
    },
    @DraftRevision() revision: LegacyRevision,
  ) {
    return this.authoring.saveKnowledgeTest(
      id,
      lessonId,
      Boolean(body.enabled),
      body.questions ?? [],
      body.expectedVersion ?? (ifMatch ? null : undefined),
      body.language,
      revision,
    );
  }

  @Put(':id/lessons/:lessonId/application-test')
  @HttpCode(200)
  saveApplicationTest(
    @Param('id') id: string,
    @Param('lessonId') lessonId: string,
    @Body()
    body: ApplicationTestBody,
    @DraftRevision() revision: LegacyRevision,
  ) {
    return this.authoring.saveApplicationTest(id, lessonId, body, revision);
  }

  @Post(':id/understanding/import')
  @UseInterceptors(FileInterceptor('file'))
  importUnderstanding(
    @Param('id') id: string,
    @Body() body: { language?: string; lessonId?: string } | undefined,
    @UploadedFile() file: { originalname: string; buffer: Buffer } | undefined,
    @DraftRevision() revision: LegacyRevision,
  ) {
    return this.authoring.importUnderstanding(
      id,
      body?.language,
      file,
      body?.lessonId,
      revision,
    );
  }

  @Get(':id/understanding/template')
  async understandingTemplate(
    @Param('id') id: string,
    @Res() res: Response,
    @Query('lessonId') lessonId?: string,
    @Query('language') language?: string,
  ) {
    if (lessonId) {
      const workbook = await this.authoring.downloadApplicationQuestions(
        id,
        lessonId,
        language,
      );
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="application-questions.xlsx"',
      );
      res.setHeader('Cache-Control', 'private, no-store');
      res.send(workbook);
      return;
    }
    const csv = await this.authoring.downloadUnderstandingTemplate(id);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="understanding-template.csv"',
    );
    res.send(csv);
  }

  // ===== 草稿 / 发布 / 版本（PRD §15）=====
  @Post(':id/publish')
  @HttpCode(200)
  publish(
    @Param('id') id: string,
    @Body() body: { notifyLearners?: boolean; confirmDuplicateTitle?: string },
    @Req() request: BackofficeRequest,
    @DraftRevision() revision: LegacyRevision,
  ) {
    return this.publishing.publish(id, actor(request), body ?? {}, revision);
  }

  @Post(':id/delete-draft')
  @HttpCode(200)
  deleteDraft(
    @Param('id') id: string,
    @Req() request: BackofficeRequest,
    @DraftRevision() revision: LegacyRevision,
  ) {
    return this.publishing.deleteDraft(id, actor(request), revision);
  }

  // 契约：{ status: "ONLINE"|"HIDDEN"|"OFFLINE", reason } 两项都必填；
  // 运行时校验在 PublishingService.parseChangeStatusBody（缺/非法 400，缺 reason 409）。
  @Post(':id/live-status')
  @HttpCode(200)
  changeStatus(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() request: BackofficeRequest,
  ) {
    return this.publishing.changeStatus(id, body, actor(request));
  }

  @Post(':id/archive')
  @HttpCode(200)
  async archiveCourse(
    @Param('id') id: string,
    @Body() body: { reason?: unknown },
    @Req() request: BackofficeRequest,
  ) {
    const { reason } = parseChangeStatusBody({
      status: 'OFFLINE',
      reason: body?.reason,
    });
    const { archivedAt } = await this.courses.archiveCourse(
      id,
      actor(request),
      reason,
    );
    return { archivedAt, liveStatus: 'OFFLINE' };
  }

  @Post(':id/unarchive')
  @HttpCode(200)
  unarchiveCourse(
    @Param('id') id: string,
    @Body() body: { reason?: unknown },
    @Req() request: BackofficeRequest,
  ) {
    const { reason } = parseChangeStatusBody({
      status: 'OFFLINE',
      reason: body?.reason,
    });
    return this.courses.unarchiveCourse(id, actor(request), reason);
  }

  @Post(':id/restore')
  @HttpCode(200)
  restore(
    @Param('id') id: string,
    @Body() body: { versionId: string },
    @Req() request: BackofficeRequest,
    @DraftRevision() revision: LegacyRevision,
  ) {
    return this.publishing.restore(
      id,
      body.versionId,
      actor(request),
      revision,
    );
  }

  // ===== Trial（不生成版本，PRD §14）=====
  @Get(':id/trial')
  getTrial(@Param('id') id: string) {
    return this.trial.get(id);
  }

  @Put(':id/trial')
  @HttpCode(200)
  saveTrial(
    @Param('id') id: string,
    @Body()
    body: {
      enabled: boolean;
      rows?: Array<{
        lessonId: string;
        videoCutoffSeconds?: number | null;
        textCutoffLearningPointId?: string | null;
        videoCutoffByLanguage?: Record<string, number | null>;
        textCutoffByLanguage?: Record<string, string | null>;
      }>;
    },
  ) {
    return this.trial.save(id, body);
  }

  // ===== Pricing（不生成版本，PRD §14）=====
  @Get(':id/plans')
  listPlans(@Param('id') id: string) {
    return this.pricing.list(id);
  }

  @Put(':id/plans')
  @HttpCode(200)
  savePlans(
    @Param('id') id: string,
    @Body()
    body: {
      plans: Array<{
        id?: string;
        name: string;
        termMonths: number;
        amountMinor: number;
        currency?: string;
        lookupKey?: string;
      }>;
    },
  ) {
    return this.pricing.save(id, body?.plans ?? []);
  }

  @Post(':id/plans/:planId/sync-stripe')
  @HttpCode(200)
  syncPlan(@Param('id') id: string, @Param('planId') planId: string) {
    return this.pricing.syncPlan(id, planId);
  }

  // ===== 原始素材导入（Excel + Word/视频/图片素材 ZIP） =====
  @Post('import/raw')
  @UseInterceptors(FileInterceptor('file'))
  importRaw(
    @UploadedFile() file: { originalname: string; buffer: Buffer } | undefined,
    @Req() request: BackofficeRequest,
  ) {
    if (!file?.buffer) {
      throw new PackageError(
        'PACKAGE_INVALID_ZIP',
        400,
        'No raw materials archive uploaded.',
      );
    }
    if (!file.originalname.toLowerCase().endsWith('.zip')) {
      throw new PackageError(
        'PACKAGE_INVALID_ZIP',
        400,
        'Raw course materials must be uploaded as a .zip archive.',
      );
    }
    const idempotencyKey =
      typeof request.headers['idempotency-key'] === 'string'
        ? request.headers['idempotency-key']
        : undefined;
    return wrap(() =>
      this.jobs.createRawImportJob(
        { name: file.originalname, bytes: file.buffer },
        actor(request),
        idempotencyKey,
      ),
    );
  }

  // ===== 原始素材分块上传（大包：前端切块，逐块上传，规避边缘单请求限制）=====
  @Post('import/raw/session')
  @HttpCode(200)
  createRawUploadSession(
    @Body() body: { fileName?: string; bytesTotal?: number },
    @Req() request: BackofficeRequest,
  ) {
    const idempotencyKey =
      typeof request.headers['idempotency-key'] === 'string'
        ? request.headers['idempotency-key']
        : undefined;
    return wrap(() =>
      this.jobs.createRawUploadSession(
        {
          name: body?.fileName || 'raw.zip',
          bytesTotal: uploadInteger(body?.bytesTotal),
        },
        actor(request),
        idempotencyKey,
      ),
    );
  }

  @Put('import/:jobId/chunk')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('chunk'))
  uploadRawChunk(
    @Param('jobId') jobId: string,
    @Query('index') chunkIndex: string | undefined,
    @UploadedFile() file: { buffer: Buffer } | undefined,
  ) {
    if (!file?.buffer) {
      throw new PackageError('INVALID_INPUT', 400, 'No chunk uploaded.');
    }
    return wrap(() =>
      this.jobs.appendRawChunk(jobId, uploadInteger(chunkIndex), file.buffer),
    );
  }

  @Post('import/:jobId/complete')
  @HttpCode(200)
  completeRawUpload(@Param('jobId') jobId: string) {
    return wrap(() => this.jobs.completeRawUpload(jobId));
  }

  // ===== 课程包分块上传（> 200 MB 的 .lgcourse.zip；不做 Excel 转换）=====
  @Post('import/package/session')
  @HttpCode(200)
  createPackageUploadSession(
    @Body() body: { fileName?: string; bytesTotal?: number; courseId?: string },
    @Req() request: BackofficeRequest,
  ) {
    const idempotencyKey =
      typeof request.headers['idempotency-key'] === 'string'
        ? request.headers['idempotency-key']
        : undefined;
    return wrap(() =>
      this.jobs.createPackageUploadSession(
        {
          name: body?.fileName || 'package.zip',
          bytesTotal: uploadInteger(body?.bytesTotal),
        },
        actor(request),
        idempotencyKey,
        body?.courseId,
      ),
    );
  }

  @Put('import/package/:jobId/chunk')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('chunk'))
  uploadPackageChunk(
    @Param('jobId') jobId: string,
    @Query('index') chunkIndex: string | undefined,
    @UploadedFile() file: { buffer: Buffer } | undefined,
  ) {
    if (!file?.buffer) {
      throw new PackageError('INVALID_INPUT', 400, 'No chunk uploaded.');
    }
    return wrap(() =>
      this.jobs.appendPackageChunk(jobId, uploadInteger(chunkIndex), file.buffer),
    );
  }

  @Post('import/package/:jobId/complete')
  @HttpCode(200)
  completePackageUpload(@Param('jobId') jobId: string) {
    return wrap(() => this.jobs.completePackageUpload(jobId));
  }

  // ===== 本地目录导入（服务端直接读取仓库内 docs 素材，规避浏览器上传大文件中断） =====
  @Post('import/local')
  @HttpCode(201)
  importLocal(
    @Body() body: { dir?: string; courseCode?: string; slug?: string },
    @Req() request: BackofficeRequest,
  ) {
    return wrap(() =>
      this.jobs.createLocalRawImportJob(body ?? {}, actor(request)),
    );
  }

  // ===== 导入到已有课程（只替换草稿，CM16）=====
  @Post(':id/import')
  @UseInterceptors(FileInterceptor('file'))
  async importIntoCourse(
    @Param('id') id: string,
    @UploadedFile() file: { originalname: string; buffer: Buffer } | undefined,
    @Req() request: BackofficeRequest,
  ) {
    await this.courses.assertExists(id);
    if (!file?.buffer) {
      throw new PackageError(
        'PACKAGE_INVALID_ZIP',
        400,
        'No package file uploaded.',
      );
    }
    if (
      !file.originalname.toLowerCase().endsWith('.zip') &&
      !file.originalname.toLowerCase().endsWith('.lgcourse.zip')
    ) {
      throw new PackageError(
        'PACKAGE_NOT_A_COURSE',
        422,
        'Only .lgcourse.zip course packages can be imported.',
      );
    }
    const idempotencyKey =
      typeof request.headers['idempotency-key'] === 'string'
        ? request.headers['idempotency-key']
        : undefined;
    return wrap(() =>
      this.jobs.createImportJob(
        { name: file.originalname, bytes: file.buffer },
        actor(request),
        idempotencyKey,
        id,
      ),
    );
  }

  // ===== 导入 =====
  @Post('import')
  @UseInterceptors(FileInterceptor('file'))
  async import(
    @UploadedFile() file: { originalname: string; buffer: Buffer } | undefined,
    @Req() request: BackofficeRequest,
  ) {
    if (!file?.buffer) {
      throw new PackageError(
        'PACKAGE_INVALID_ZIP',
        400,
        'No package file uploaded.',
      );
    }
    if (
      !file.originalname.toLowerCase().endsWith('.zip') &&
      !file.originalname.toLowerCase().endsWith('.lgcourse.zip')
    ) {
      throw new PackageError(
        'PACKAGE_NOT_A_COURSE',
        422,
        'Only .zip course packages or raw-material archives can be imported.',
      );
    }
    const idempotencyKey =
      typeof request.headers['idempotency-key'] === 'string'
        ? request.headers['idempotency-key']
        : undefined;
    // 智能识别：zip 内没有 manifest.json 但含 xlsx（原始素材包）时，自动走原始素材导入。
    const isRaw = await this.looksLikeRawMaterials(file.buffer);
    return wrap(() =>
      isRaw
        ? this.jobs.createRawImportJob(
            { name: file.originalname, bytes: file.buffer },
            actor(request),
            idempotencyKey,
          )
        : this.jobs.createImportJob(
            { name: file.originalname, bytes: file.buffer },
            actor(request),
            idempotencyKey,
          ),
    );
  }

  /** zip 内是否存在 manifest.json；不存在且含 .xlsx 视为原始素材包。 */
  private async looksLikeRawMaterials(bytes: Buffer): Promise<boolean> {
    try {
      const zip = await JSZip.loadAsync(bytes);
      const names = Object.keys(zip.files);
      if (
        names.some((n) => n === 'manifest.json' || n.endsWith('/manifest.json'))
      )
        return false;
      return names.some((n) => /\.xlsx$/i.test(n));
    } catch {
      return false;
    }
  }

  @Get('import/:jobId')
  importStatus(@Param('jobId') jobId: string) {
    return this.jobs.getJob(jobId);
  }

  @Post('import/:jobId/confirm')
  @HttpCode(200)
  confirmImport(
    @Param('jobId') jobId: string,
    @Body()
    body: {
      onConflict: 'ABORT' | 'CREATE_NEW_COURSE' | 'NEW_VERSION';
      reassignCodes?: boolean;
      overwriteDraft?: boolean;
    },
    @Req() request: BackofficeRequest,
  ) {
    return wrap(() => this.jobs.confirmImport(jobId, body, actor(request)));
  }

  @Post('import/:jobId/cancel')
  @HttpCode(200)
  cancelImport(@Param('jobId') jobId: string) {
    return this.jobs.cancelJob(jobId);
  }

  // ===== 导出 =====
  @Post(':id/export')
  @HttpCode(202)
  export(
    @Param('id') id: string,
    @Body()
    body: { version?: string; versionId?: string; sourceVersion?: string },
    @Req() request: BackofficeRequest,
  ) {
    return wrap(() => this.jobs.startExport(id, actor(request), body ?? {}));
  }

  @Get('export/:jobId')
  exportStatus(@Param('jobId') jobId: string) {
    return this.jobs.getJob(jobId);
  }

  @Get('export/:jobId/download')
  async download(@Param('jobId') jobId: string, @Res() res: Response) {
    const bytes = await this.worker.readExport(jobId);
    if (!bytes) {
      throw new PackageError('PACKAGE_JOB_NOT_FOUND', 404, 'Export not ready.');
    }
    const job = await this.jobs.getJob(jobId);
    const fileName = job.fileLabel ?? `course-${jobId}.lgcourse.zip`;
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${fileName.replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    );
    res.send(bytes);
  }

  // ===== 作业列表 =====
  // 作业元数据与 IMPORT / EXPORT 开关一致：只返回该账号有权限的作业类别。
  @Get('jobs/list')
  async jobsList(@Req() request: BackofficeRequest) {
    const employee = request.employee;
    if (!employee) return [];
    const grants = await grantsForRequest(request, employee.employeeId);
    const capabilities = parseEnabledCapabilities(
      this.config.get<string>('ADMIN_CAPABILITIES'),
    );
    const kinds: string[] = [];
    if (effectiveCourseAction(employee.role, 'IMPORT', grants, capabilities))
      kinds.push('IMPORT');
    if (effectiveCourseAction(employee.role, 'EXPORT', grants, capabilities))
      kinds.push('EXPORT');
    return this.jobs.listJobs(actor(request), kinds);
  }
}
