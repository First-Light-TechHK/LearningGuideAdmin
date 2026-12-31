import { courseMutation } from './course-sync';
import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { disablePublishedDiscoveryBanner, lockCourse } from './course-write';
import { trialCutoffFor } from './trial-cutoffs';
import { lessonVideoDuration, lessonVideoRevision, readLessonVideoSegments } from './lesson-video-segments';
import { createHash } from 'node:crypto';

function textBoundaryRevision(points: Array<{ id: string; language: string; code: string }>, language: string, id: string | null) {
  if (!id) return null;
  const ordered = points.filter(point => point.language === language);
  const index = ordered.findIndex(point => point.id === id);
  if (index < 0) return null;
  return createHash('sha256').update(JSON.stringify(ordered.slice(0, index + 1).map(point => point.code))).digest('hex');
}

interface TrialRowInput {
  lessonId: string;
  videoCutoffSeconds?: number | null;
  textCutoffLearningPointId?: string | null;
  videoCutoffByLanguage?: Record<string, number | null>;
  textCutoffByLanguage?: Record<string, string | null>;
}

/**
 * Trial（PRD §14）：直接引用正式学习内容，不创建试看副本。
 * 试看设置不属于版本快照：保存立即在本环境网站生效，不生成版本，Restore 不改变它。
 */
@Injectable()
export class TrialService {
  constructor(private readonly prisma: PrismaService) {}

  async get(
    courseId: string,
    db: PrismaService | Prisma.TransactionClient = this.prisma,
  ) {
    const course = await db.commerceCourse.findUnique({
      where: { id: courseId },
      select: {
        id: true,
        archivedAt: true,
        trialEnabled: true,
        learningMode: true,
        learningLanguages: true,
        defaultContentLanguage: true,
        lessons: {
          where: { archivedAt: null },
          orderBy: { sortOrder: 'asc' },
          select: {
            id: true,
            code: true,
            sortOrder: true,
            localizations: {
              select: {
                language: true,
                title: true,
                videoAssetId: true,
                videoDurationSeconds: true,
                videoSegments: { orderBy: { sortOrder: 'asc' }, select: { id: true, assetId: true, durationSeconds: true } },
              },
            },
            learningPoints: {
              where: { source: 'TEXT' },
              orderBy: { sortOrder: 'asc' },
              select: { id: true, language: true, code: true, title: true },
            },
          },
        },
        trialRows: true,
      },
    });
    if (!course || course.archivedAt)
      throw new NotFoundException({
        code: 'COURSE_NOT_FOUND',
        message: 'Course not found',
      });

    const rowByLesson = new Map(
      course.trialRows.map((row) => [row.lessonId, row]),
    );
    const rows = course.lessons.map((lesson, index) => {
      const row = rowByLesson.get(lesson.id);
      const defaultLoc =
        lesson.localizations.find(
          (loc) => loc.language === course.defaultContentLanguage,
        ) ?? lesson.localizations[0];
      const rawVideoMap = row?.videoCutoffByLanguage as Record<string, number | null> | null | undefined;
      const rawTextMap = row?.textCutoffByLanguage as Record<string, string | null> | null | undefined;
      const defaultLang = course.defaultContentLanguage;
      const videoCutoffSeconds = trialCutoffFor(rawVideoMap, defaultLang, defaultLang, row?.videoCutoffSeconds);
      const stableCutoffs = row?.cutoffs as Record<string, { textLpCode?: string | null }> | null | undefined;
      const resolveTextId = (language: string) => {
        const stable = stableCutoffs?.[language];
        if (stable && Object.prototype.hasOwnProperty.call(stable, 'textLpCode')) {
          if (!stable.textLpCode) return null;
          const matches = lesson.learningPoints.filter(lp => lp.language === language && lp.code === stable.textLpCode);
          return matches.length === 1 ? matches[0].id : null;
        }
        if (rawTextMap && Object.prototype.hasOwnProperty.call(rawTextMap, language) && rawTextMap[language] === null) return null;
        if (language === defaultLang && row?.confirmedTextCutoffCode) {
          const matches = lesson.learningPoints.filter(lp => lp.language === language && lp.code === row.confirmedTextCutoffCode);
          return matches.length === 1 ? matches[0].id : null;
        }
        const id = trialCutoffFor(rawTextMap, language, defaultLang, row?.textCutoffLearningPointId);
        return lesson.learningPoints.some(lp => lp.language === language && lp.id === id) ? id : null;
      };
      const textCutoffLearningPointId = resolveTextId(defaultLang);
      const textCutoffPoint = lesson.learningPoints.find(
        (lp) => lp.id === textCutoffLearningPointId && lp.language === defaultLang,
      );
      const textCutoffCode = textCutoffLearningPointId
        ? (row?.textCutoffLearningPointId === textCutoffLearningPointId
            ? row.confirmedTextCutoffCode
            : null) ?? textCutoffPoint?.code ?? null
        : null;
      const status = !row
        ? 'LOCKED'
        : lesson.localizations.some((loc) => {
            const confirmation = (row.confirmed as Record<string, { videoRevision?: string; textRevision?: string }> | null)?.[loc.language];
            const confirmed = confirmation?.videoRevision;
            if (confirmation?.textRevision && confirmation.textRevision !== textBoundaryRevision(lesson.learningPoints, loc.language, resolveTextId(loc.language))) return true;
            return confirmed
              ? confirmed !== lessonVideoRevision(readLessonVideoSegments(lesson.id, loc.language, loc))
              : Boolean(loc.videoSegments?.length && loc.videoSegments.length > 1);
          }) || (videoCutoffSeconds !== null &&
            row.confirmedVideoAssetId &&
            defaultLoc?.videoAssetId &&
            row.confirmedVideoAssetId !== defaultLoc.videoAssetId) ||
          (textCutoffLearningPointId && !textCutoffPoint)
          ? 'RE_CONFIRM'
          : row.status;
      const videoCutoffByLanguage = row
        ? {
            ...(rawVideoMap ?? {}),
            ...(rawVideoMap &&
            Object.prototype.hasOwnProperty.call(
              rawVideoMap,
              course.defaultContentLanguage,
            )
              ? {}
              : row.videoCutoffSeconds !== null
                ? { [course.defaultContentLanguage]: row.videoCutoffSeconds }
                : {}),
          }
        : null;
      const textCutoffByLanguage = row
        ? Object.fromEntries([...new Set([
            ...Object.keys(rawTextMap ?? {}), ...Object.keys(stableCutoffs ?? {}), defaultLang,
          ])].map(language => [language, resolveTextId(language)]))
        : null;
      const unresolvedText = row && (Object.entries(stableCutoffs ?? {}).some(([language, cutoff]) =>
        Boolean(cutoff?.textLpCode) && !resolveTextId(language)) ||
        Boolean(row.confirmedTextCutoffCode &&
          !(rawTextMap && Object.prototype.hasOwnProperty.call(rawTextMap, defaultLang) && rawTextMap[defaultLang] === null) &&
          !resolveTextId(defaultLang)));
      return {
        lessonId: lesson.id,
        code: lesson.code,
        index: index + 1,
        title: defaultLoc?.title ?? lesson.code,
        videoDurationSeconds: lessonVideoDuration(lesson.id, defaultLoc?.language ?? '', defaultLoc),
        inTrial: Boolean(row),
        videoCutoffSeconds,
        textCutoffLearningPointId,
        textCutoffCode,
        videoCutoffByLanguage:
          videoCutoffByLanguage && Object.keys(videoCutoffByLanguage).length > 0
            ? videoCutoffByLanguage
            : (rawVideoMap ?? null),
        textCutoffByLanguage:
          textCutoffByLanguage && Object.keys(textCutoffByLanguage).length > 0
            ? textCutoffByLanguage
            : (rawTextMap ?? null),
        status: unresolvedText ? 'RE_CONFIRM' : status,
        learningPoints: lesson.learningPoints,
        localizations: lesson.localizations.map((loc) => ({
          ...loc,
          videoDurationSeconds: lessonVideoDuration(lesson.id, loc.language, loc),
        })),
      };
    });

    return {
      enabled: course.trialEnabled,
      learningMode: course.learningMode,
      learningLanguages: (course.learningLanguages as string[]) ?? [],
      defaultContentLanguage: course.defaultContentLanguage,
      rows,
    };
  }

  async save(
    courseId: string,
    body: {
      enabled: boolean;
      rows?: TrialRowInput[];
    },
  ) {
    await courseMutation(this.prisma, courseId, async (tx) => {
      await lockCourse(tx, courseId);
      const course = await tx.commerceCourse.findUnique({
        where: { id: courseId },
        select: {
          id: true,
          trialEnabled: true,
          learningMode: true,
          defaultContentLanguage: true,
          learningLanguages: true,
          lessons: {
            where: { archivedAt: null },
            orderBy: { sortOrder: 'asc' },
            select: {
              id: true,
              code: true,
              localizations: {
                select: {
                  language: true,
                  videoAssetId: true,
                  videoDurationSeconds: true,
                  videoSegments: { orderBy: { sortOrder: 'asc' }, select: { id: true, assetId: true, durationSeconds: true } },
                },
              },
              learningPoints: {
                where: { source: 'TEXT' },
                orderBy: { sortOrder: 'asc' },
                select: { id: true, language: true, code: true },
              },
            },
          },
        },
      });
      if (!course)
        throw new NotFoundException({
          code: 'COURSE_NOT_FOUND',
          message: 'Course not found',
        });

      const rows = body.rows ?? [];
      if (body.enabled && rows.length > 0) {
        const allowedIds = course.lessons.map((lesson) => lesson.id);
        for (const row of rows) {
          if (!allowedIds.includes(row.lessonId)) {
            throw new ConflictException({
              code: 'TRIAL_LESSON_INVALID',
              message: 'Trial lesson does not belong to this course.',
            });
          }
        }
        // 试看 Lesson 必须从 Lesson 01 开始连续（PRD §14）
        const firstIds = course.lessons
          .slice(0, rows.length)
          .map((lesson) => lesson.id);
        if (!firstIds.every((id, index) => rows[index]?.lessonId === id)) {
          throw new ConflictException({
            code: 'TRIAL_NOT_CONTIGUOUS',
            message: 'Trial lessons must start from Lesson 1 and be consecutive.',
          });
        }
      }

      const lessonById = new Map(
        course.lessons.map((lesson) => [lesson.id, lesson]),
      );
      await tx.trialSetting.deleteMany({ where: { courseId } });
      await tx.commerceCourse.update({
        where: { id: courseId },
        data: { trialEnabled: Boolean(body.enabled) },
      });
      if (!body.enabled || !course.trialEnabled) {
        await disablePublishedDiscoveryBanner(tx, courseId);
      }
      if (!body.enabled) return;
      for (const row of rows) {
        const lesson = lessonById.get(row.lessonId);
        if (!lesson) continue;
        const defaultLang = course.defaultContentLanguage;
        const defaultLoc =
          lesson.localizations.find((loc) => loc.language === defaultLang) ??
          lesson.localizations[0];
        const videoCutoffs: Record<string, number | null> = {
          ...(row.videoCutoffByLanguage ?? {}),
        };
        if (
          !Object.prototype.hasOwnProperty.call(videoCutoffs, defaultLang) &&
          row.videoCutoffSeconds !== undefined
        ) {
          videoCutoffs[defaultLang] = row.videoCutoffSeconds;
        }
        const textCutoffs: Record<string, string | null> = {
          ...(row.textCutoffByLanguage ?? {}),
        };
        if (
          !Object.prototype.hasOwnProperty.call(textCutoffs, defaultLang) &&
          row.textCutoffLearningPointId !== undefined
        ) {
          textCutoffs[defaultLang] = row.textCutoffLearningPointId;
        }
        const canonicalVideoCutoff = videoCutoffs[defaultLang] ?? null;
        const canonicalTextCutoffId = textCutoffs[defaultLang] ?? null;
        const languages = Array.isArray(course.learningLanguages)
          ? course.learningLanguages
          : [defaultLang];
        if (course.learningMode !== 'TEXT_ONLY') {
          for (const [language, value] of Object.entries(videoCutoffs)) {
            if (value === null) continue;
            const loc = lesson.localizations.find((entry) => entry.language === language);
            if (
              !languages.includes(language) ||
              !lessonVideoDuration(lesson.id, language, loc) ||
              !Number.isInteger(value) ||
              value <= 0 ||
              value > lessonVideoDuration(lesson.id, language, loc)!
            ) {
              throw new ConflictException({
                code: 'TRIAL_CUTOFF_INVALID',
                message: `Video cut-off must be within the video duration (${lesson.code}, ${language}).`,
              });
            }
          }
        }
        if (course.learningMode !== 'VIDEO_ONLY') {
          for (const [language, value] of Object.entries(textCutoffs)) {
            if (value === null) continue;
            if (!languages.includes(language) || !lesson.learningPoints.some(
              (lp) => lp.language === language && lp.id === value,
            )) {
              throw new ConflictException({
                code: 'TRIAL_CUTOFF_INVALID',
                message: `Text cut-off learning point not found (${lesson.code}, ${language}).`,
              });
            }
          }
        }
        const textCutoffLp = lesson.learningPoints.find(
          (lp) => lp.language === defaultLang && lp.id === canonicalTextCutoffId,
        );
        await tx.trialSetting.create({
          data: {
            courseId,
            lessonId: row.lessonId,
            videoCutoffSeconds: canonicalVideoCutoff,
            textCutoffLearningPointId: canonicalTextCutoffId,
            videoCutoffByLanguage:
              Object.keys(videoCutoffs).length > 0 ? videoCutoffs : undefined,
            textCutoffByLanguage:
              Object.keys(textCutoffs).length > 0 ? textCutoffs : undefined,
            cutoffs: Object.fromEntries(
              [...new Set([...Object.keys(videoCutoffs), ...Object.keys(textCutoffs)])].map(language => [
                language, {
                  videoSeconds: videoCutoffs[language] ?? null,
                  textLpCode: lesson.learningPoints.find(lp => lp.language === language && lp.id === textCutoffs[language])?.code ?? null,
                },
              ]),
            ),
            confirmedVideoAssetId: defaultLoc?.videoAssetId ?? null,
            confirmed: Object.fromEntries(lesson.localizations.map((loc) => [loc.language, {
              videoRevision: lessonVideoRevision(readLessonVideoSegments(lesson.id, loc.language, loc)),
              textRevision: textBoundaryRevision(lesson.learningPoints, loc.language, textCutoffs[loc.language] ?? null),
            }])),
            confirmedTextCutoffCode: textCutoffLp?.code ?? null,
            status: 'READY',
          },
        });
      }
    });

    return this.get(courseId);
  }
}
