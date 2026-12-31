import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Param,
  Patch,
  Post,
  Put,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { COURSEWARE_MAX_BYTES } from './courseware-package';
import { CoursewareService } from './courseware.service';
import { previewVersionId } from './courseware-preview';
import { DraftRevisionInterceptor } from './draft-revision';

function sendFile(res: Response, file: { type: string; bytes: Buffer }) {
  res.set({
    'Content-Type': file.type,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Access-Control-Allow-Origin': 'null',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy':
      "sandbox allow-scripts; default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self'; font-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'",
  });
  res.send(file.bytes);
}

const filePath = (path: string | string[]) =>
  Array.isArray(path) ? path.join('/') : path;

@Controller('courseware')
export class CoursewareController {
  constructor(private readonly courseware: CoursewareService) {}

  @Get()
  list() {
    return this.courseware.list();
  }

  @Post()
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: COURSEWARE_MAX_BYTES, fields: 3, fieldSize: 32768 },
    }),
  )
  upload(
    @UploadedFile() file: { originalname: string; buffer: Buffer } | undefined,
    @Body() body: Record<string, unknown>,
  ) {
    if (!file) throw new BadRequestException('Select a courseware file.');
    return this.courseware.upload(file, body);
  }

  @Patch(':versionId')
  update(@Param('versionId') id: string, @Body() body: unknown) {
    return this.courseware.updateManifest(id, body);
  }

  @Post(':versionId/publish')
  publish(@Param('versionId') id: string) {
    return this.courseware.transition(id, 'publish');
  }

  @Post(':versionId/withdraw')
  withdraw(@Param('versionId') id: string) {
    return this.courseware.transition(id, 'withdraw');
  }

  @Post(':versionId/archive')
  archive(@Param('versionId') id: string) {
    return this.courseware.transition(id, 'archive');
  }

  @Post(':versionId/unarchive')
  unarchive(@Param('versionId') id: string) {
    return this.courseware.transition(id, 'unarchive');
  }

  @Delete(':versionId')
  delete(@Param('versionId') id: string) {
    return this.courseware.transition(id, 'delete');
  }

  @Get(':versionId/usages')
  usages(@Param('versionId') id: string) {
    return this.courseware.usages(id);
  }

  @Get(':versionId/preview-link')
  preview(@Param('versionId') id: string) {
    return this.courseware.previewLink(id);
  }
}

@Controller('courseware-preview')
export class CoursewarePreviewController {
  constructor(private readonly courseware: CoursewareService) {}

  @Get(':token/*path')
  async file(
    @Param('token') token: string,
    @Param('path') path: string | string[],
    @Res() res: Response,
  ) {
    sendFile(
      res,
      await this.courseware.file(previewVersionId(token), filePath(path)),
    );
  }
}

@Controller('backoffice/courses')
export class CoursewarePlacementController {
  constructor(private readonly courseware: CoursewareService) {}

  @Get('courseware-options')
  options() {
    return this.courseware.list(true);
  }

  @Get(':id/lessons/:lessonId/courseware')
  read(@Param('id') id: string, @Param('lessonId') lesson: string) {
    return this.courseware.draft(id, lesson);
  }

  @Put(':id/lessons/:lessonId/courseware')
  @UseInterceptors(DraftRevisionInterceptor)
  write(
    @Param('id') id: string,
    @Param('lessonId') lesson: string,
    @Body() body: unknown,
  ) {
    return this.courseware.setDraft(id, lesson, body);
  }
}

@Controller('portal/v1/courseware')
export class PortalCoursewareController {
  constructor(private readonly courseware: CoursewareService) {}

  @Get(':courseSlug/:lessonId')
  list(
    @Param('courseSlug') course: string,
    @Param('lessonId') lesson: string,
    @Headers('x-enrolled-course-id') enrolledId?: string,
  ) {
    return this.courseware.published(course, lesson, enrolledId);
  }

  @Get(':courseSlug/:lessonId/:releaseId/:referenceId/availability')
  availability(
    @Param('courseSlug') course: string,
    @Param('lessonId') lesson: string,
    @Param('releaseId') release: string,
    @Param('referenceId') reference: string,
    @Headers('x-enrolled-course-id') enrolledId?: string,
  ) {
    return this.courseware.availability(
      course,
      lesson,
      release,
      reference,
      enrolledId,
    );
  }

  @Get(':courseSlug/:lessonId/:releaseId/:referenceId/files/*path')
  async file(
    @Param('courseSlug') course: string,
    @Param('lessonId') lesson: string,
    @Param('releaseId') release: string,
    @Param('referenceId') reference: string,
    @Param('path') path: string | string[],
    @Res() res: Response,
    @Headers('x-enrolled-course-id') enrolledId?: string,
  ) {
    sendFile(
      res,
      await this.courseware.publishedFile(
        course,
        lesson,
        release,
        reference,
        filePath(path),
        enrolledId,
      ),
    );
  }
}
