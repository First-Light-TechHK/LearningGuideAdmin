import {
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  Query,
  Res,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { Response } from 'express';
import sharp from 'sharp';
import {
  TUTOR_IMAGE_SOURCE,
  type TutorImageSource,
} from '../contracts/tutor-image';
import {
  KNOWLEDGE_CLIENT,
  findLearnerTutor,
  parseTutorCourseRef,
  type KnowledgeClient,
} from '../ks/contract/knowledge-client';
import { teachingReferenceCatalogue } from '../ks/contract/teaching-references';

// Portal's Tutor proxy accepts at most 5 MiB per response. Keep the published
// asset intact and generate a display copy only after access checks.
const MAX_TUTOR_IMAGE_BYTES = 5 * 1024 * 1024;

async function tutorImagePreview(image: {
  bytes: Buffer;
  contentType: string;
}) {
  if (image.bytes.length <= MAX_TUTOR_IMAGE_BYTES) return image;
  for (const edge of [2560, 1600]) {
    const bytes = await sharp(image.bytes, {
      animated: true,
      limitInputPixels: 60_000_000,
    })
      .autoOrient()
      .resize(edge, edge, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 88, effort: 3 })
      .timeout({ seconds: 4 })
      .toBuffer();
    if (bytes.length <= MAX_TUTOR_IMAGE_BYTES)
      return { bytes, contentType: 'image/webp' };
  }
  throw new UnprocessableEntityException('图片预览超过大小限制');
}

function hasTeachingPackageImage(teachingPackage: unknown, assetId: string) {
  if (!teachingPackage || typeof teachingPackage !== 'object') return false;
  try {
    const references = teachingReferenceCatalogue(
      teachingPackage as Record<string, unknown>,
    );
    return [...references.values()].some(
      (reference) => reference.kind === 'image' && reference.value === assetId,
    );
  } catch {
    return false;
  }
}

@Controller('user/courses')
export class LearnerImageController {
  constructor(
    @Inject(KNOWLEDGE_CLIENT) private readonly knowledge: KnowledgeClient,
    @Inject(TUTOR_IMAGE_SOURCE) private readonly files: TutorImageSource,
  ) {}

  @Get(':externalId/images/:assetId')
  async getImage(
    @Param('externalId') externalId: string,
    @Param('assetId') assetId: string,
    @Res() res: Response,
    @Query('source') source?: unknown,
    @Query('knowledgeCourseId') knowledgeCourseId?: unknown,
  ) {
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|gif|webp)$/i.test(
        assetId,
      )
    )
      throw new NotFoundException('图片不存在');
    const course = await findLearnerTutor(
      this.knowledge,
      externalId,
      parseTutorCourseRef(
        source,
        source === undefined ? undefined : externalId,
        knowledgeCourseId,
      ),
    );
    if (!course?.aiTutorOnline || !course.currentReleaseId)
      throw new NotFoundException('图片不存在');
    const release = await this.knowledge.getRelease(course.currentReleaseId);
    if (
      release?.id !== course.currentReleaseId ||
      release.courseId !== course.id
    )
      throw new NotFoundException('图片不存在');

    const url = `/api/files/images/${course.id}/${assetId}`;
    if (
      !release.pages.some((page) =>
        [
          ...(page.contentMd ?? '').matchAll(/!\[[^\]\n]*\]\(([^\s)]+)\)/g),
        ].some((match) => match[1] === url),
      ) &&
      !hasTeachingPackageImage(release.teachingPackage, assetId)
    )
      throw new NotFoundException('图片不存在');
    const image = await this.files.getImage(course.id, assetId);
    if (!image) throw new NotFoundException('图片不存在');
    const preview = await tutorImagePreview(image);
    res.setHeader('Content-Type', preview.contentType);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(preview.bytes);
  }
}
