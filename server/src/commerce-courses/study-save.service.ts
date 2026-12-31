import { courseMutation } from './course-sync';
import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { lockCourse, markDraftChanged, type CourseTx } from './course-write';
import {
  readLessonVideoSegments,
  validateVideoReference,
} from './lesson-video-segments';
import {
  studyCommand,
  type StudyCommand,
  withStudyField,
} from './study-command';
import { saveTriggersInTx, saveVideoPointsInTx } from './study-points';
import { writeLessonFields, writeStudyReadings } from './study-write';
import {
  exhibitCards,
  parseTextStructure,
  stampLearningPoints,
} from './text-structure';
import { lessonListVersion } from './lesson-list-version';

type Generated = {
  codes?: (string | null)[];
  points?: { id: string; code: string }[];
  readingIds?: string[];
  readingVersion?: string;
};

// The ledger stores no HTML, user-entered text or detail snapshots. Rebuild the
// exact response from the original, fingerprint-checked command on every path.
function saved(command: StudyCommand, revision: number, generated: Generated) {
  const { requestId, patch } = command;
  return {
    requestId,
    revision,
    readingVersion: generated.readingVersion,
    accepted: {
      ...patch,
      textHtml:
        patch.textHtml == null
          ? patch.textHtml
          : stampLearningPoints(patch.textHtml, generated.codes ?? []),
      points: patch.points?.map((row, i) => ({
        ...row,
        ...generated.points![i],
      })),
      readings: patch.readings?.map((row, i) => ({
        ...row,
        id: generated.readingIds![i],
      })),
    },
  };
}

async function applyStudy(
  tx: CourseTx,
  courseId: string,
  lessonId: string,
  command: StudyCommand,
) {
  const { language, patch } = command;
  for (const field of ['points', 'readings'] as const) {
    const ids = (patch[field] ?? []).flatMap((row) => (row.id ? [row.id] : []));
    if (!ids.length) continue;
    const where = { lessonId, id: { in: ids } };
    const count =
      field === 'points'
        ? await tx.learningPoint.count({
            where: { ...where, language, source: 'VIDEO' },
          })
        : await tx.recommendedReading.count({ where });
    if (count !== ids.length)
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Duplicate or unknown row identifier.',
        details: { studyField: field },
      });
  }
  const localization =
    patch.points?.length || patch.triggers?.length
      ? await tx.lessonLocalization.findUnique({
          where: { lessonId_language: { lessonId, language } },
          select: {
            videoAssetId: true,
            videoDurationSeconds: true,
            videoSegments: {
              orderBy: { sortOrder: 'asc' },
              select: { id: true, assetId: true, durationSeconds: true },
            },
          },
        })
      : null;
  const segments = readLessonVideoSegments(lessonId, language, localization);
  const assets = new Set<string>();
  for (const field of ['points', 'triggers'] as const) {
    for (const row of patch[field] ?? []) {
      try {
        validateVideoReference(segments, field === 'triggers' ? { ...row, timeSeconds: null } : row);
      } catch (error) {
        withStudyField(error, field);
      }
      const segment = row.videoSegmentId
        ? segments.find((item) => item.id === row.videoSegmentId)
        : segments[0];
      if (segment) assets.add(segment.assetId);
    }
  }
  if (assets.size) {
    const count = await tx.courseMediaAsset.count({
      where: {
        id: { in: [...assets] },
        courseId,
        kind: 'VIDEO',
        brokenAt: null,
        size: { gt: 0 },
      },
    });
    if (count !== assets.size)
      throw new BadRequestException({
        code: 'MEDIA_INVALID',
        message: 'Invalid lesson video reference.',
      });
  }
  const cards = exhibitCards(patch.textHtml);
  const exhibits =
    cards.length || patch.triggers?.some((row) => row.exhibitId !== null)
      ? await tx.exhibit.findMany({
          where: { courseId, lessonId },
          select: { id: true, code: true },
        })
      : [];
  for (const card of cards) {
    if (
      !exhibits.some((e) =>
        card.id
          ? e.id === card.id && (!card.code || card.code === e.code)
          : e.code === card.code,
      )
    ) {
      throw new BadRequestException({
        code: 'EXHIBIT_NOT_IN_LESSON',
        message: 'The text references an exhibit outside this lesson.',
        details: { studyField: 'textHtml' },
      });
    }
  }
  const generated: Generated = {};
  for (const lang of ['en-GB', 'zh-CN'] as const) {
    const stamped = await writeLessonFields(tx, lessonId, lang, {
      title: lang === 'en-GB' ? patch.titleEn : patch.titleZh,
      description: lang === 'en-GB' ? patch.descEn : patch.descZh,
      textHtml: lang === language ? patch.textHtml : undefined,
    });
    if (stamped != null)
      generated.codes = parseTextStructure(stamped).map((h) => h.code);
  }
  if (patch.points) {
    const rows = await saveVideoPointsInTx(
      tx,
      lessonId,
      language,
      patch.points,
    );
    generated.points = rows.map(({ id, code }) => ({ id, code }));
  }
  if (patch.triggers) {
    try {
      await saveTriggersInTx(
        tx,
        lessonId,
        language,
        patch.triggers,
        new Set(exhibits.map((e) => e.id)),
        segments,
      );
    } catch (error) {
      withStudyField(error, 'triggers');
    }
  }
  if (patch.readings) {
    try {
      const result = await writeStudyReadings(
        tx,
        lessonId,
        patch.readings,
        command.expectedVersion,
      );
      generated.readingIds = result.readings.map((row) => row.id);
      generated.readingVersion = lessonListVersion(
        lessonId,
        await tx.recommendedReading.findMany({ where: { lessonId } }),
      );
    } catch (error) {
      withStudyField(error, 'readings');
    }
  }
  return generated;
}

@Injectable()
export class StudySaveService {
  constructor(private readonly prisma: PrismaService) {}

  async save(
    courseId: string,
    lessonId: string,
    actorId: string | null,
    ifMatch: string | undefined,
    body: unknown,
  ) {
    if (!actorId) throw new UnauthorizedException();
    const command = studyCommand(ifMatch, body);
    const { requestId, fingerprint, base } = command;
    return courseMutation(this.prisma, courseId,
      async (tx) => {
        // One course lock owns the claim until COMMIT. A duplicate waits, then
        // replays the receipt or, after rollback, becomes the sole writer.
        await lockCourse(tx, courseId);
        const lesson = await tx.lesson.findFirst({
          where: { id: lessonId, courseId, archivedAt: null },
          select: { id: true },
        });
        if (!lesson)
          throw new NotFoundException({
            code: 'LESSON_NOT_FOUND',
            message: 'Lesson not found.',
          });
        const prior = await tx.lessonStudyReceipt.findUnique({
          where: {
            lessonId_actorId_requestId: { lessonId, actorId, requestId },
          },
        });
        if (prior) {
          if (prior.fingerprint !== fingerprint)
            throw new ConflictException({
              code: 'REQUEST_ID_REUSED',
              message: 'The request ID was already used for a different save.',
            });
          return saved(command, prior.revision, prior.generated as Generated);
        }
        const course = await tx.commerceCourse.findUniqueOrThrow({
          where: { id: courseId },
          select: { revision: true },
        });
        if (course.revision !== base)
          throw new HttpException(
            {
              code: 'COURSE_STALE',
              message: 'Reload and review this course before saving.',
              details: { revision: course.revision },
            },
            412,
          );
        const generated = await applyStudy(tx, courseId, lessonId, command);
        await markDraftChanged(tx, courseId);
        const revision = base + 1;
        await tx.commerceCourse.update({
          where: { id: courseId },
          data: { revision, revisionBy: actorId },
        });
        await tx.lessonStudyReceipt.create({
          data: {
            lessonId,
            actorId,
            requestId,
            revision,
            fingerprint,
            generated,
          },
        });
        return saved(command, revision, generated);
      },
      { timeout: 60000, trialPointsOnly: true },
    );
  }
}
