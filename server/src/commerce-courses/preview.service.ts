import { localizedProfessorName } from './course-credits';
import { applicationQuestions } from './application-questions';
import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { computeCompleteness } from './completeness';
import {
  captureVersionSnapshot,
  completenessTrial,
  loadBrokenAssetIds,
  snapshotToCompletenessInput,
  type VersionSnapshot,
} from './version-snapshot';
import { lessonVideoDuration, readLessonVideoSegments } from './lesson-video-segments';
import { TrialService } from './trial.service';
import { categoryRef, EXHIBIT_FIELDS } from './localized-fields';
import { parseLocalized, pickLocalized } from '../common/i18n/localized';
import { customLessonNumberingEnabled, effectiveLessonNumber } from './lesson-numbering';

/**
 * 学员视角预览（PRD §10 / §15，对齐 Portal modeling-life 详情页字段）。
 * 只投影前台会看到的内容：
 * - Study & Exploration 未完成的 Lesson 不显示；
 * - Understanding 未完成的 Lesson 不显示测试；
 * - Trial 未完成则不提供试看。
 */
@Injectable()
export class PreviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly trial: TrialService,
  ) {}

  async preview(courseId: string, versionId?: string, requestedLanguage?: string) {
    const course = await this.prisma.commerceCourse.findUnique({
      where: { id: courseId },
      include: { category: true, cover: true },
    });
    if (!course)
      throw new NotFoundException({
        code: 'COURSE_NOT_FOUND',
        message: 'Course not found',
      });

    const trial = await this.trial.get(courseId);
    const plans = await this.prisma.coursePlan.findMany({
      where: { courseId, active: true },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });

    let content: VersionSnapshot['course'];
    let versionLabel: string | null = null;
    let completeness;
    if (versionId) {
      const version = await this.prisma.courseVersion.findFirst({
        where: { id: versionId, courseId },
        select: { versionLabel: true, snapshotData: true },
      });
      if (!version)
        throw new NotFoundException({
          code: 'VERSION_NOT_FOUND',
          message: 'Version not found',
        });
      const snapshot = version.snapshotData as unknown as VersionSnapshot;
      content = snapshot.course;
      versionLabel = version.versionLabel;
      completeness = computeCompleteness(
        snapshotToCompletenessInput(snapshot, completenessTrial(trial), {
          brokenAssetIds: await loadBrokenAssetIds(this.prisma, courseId),
        }),
      );
    } else {
      // 草稿预览和线上版本一样：先拍快照，内容和完成度都从快照来。
      const snapshot = await captureVersionSnapshot(this.prisma, courseId);
      content = snapshot.course;
      completeness = computeCompleteness(
        snapshotToCompletenessInput(snapshot, completenessTrial(trial), {
          brokenAssetIds: await loadBrokenAssetIds(this.prisma, courseId),
        }),
      );
    }

    const completenessByLesson = new Map(
      completeness.steps.content.lessons.map((lesson) => [
        lesson.lessonId,
        lesson,
      ]),
    );
    const trialByLesson = new Map(trial.rows.map((row) => [row.lessonId, row]));
    const defaultLanguage = content.defaultContentLanguage;
    const contentLanguage = requestedLanguage && content.learningLanguages?.includes(requestedLanguage)
      ? requestedLanguage
      : defaultLanguage;
    const lessons = content.lessons
      .filter((lesson) => completenessByLesson.get(lesson.id)?.studyComplete)
      .map((lesson, index) => {
        const loc =
          lesson.localizations.find(
            (entry) => entry.language === contentLanguage,
          ) ?? (contentLanguage === defaultLanguage ? lesson.localizations[0] : undefined);
        const previewLanguage = loc?.language ?? contentLanguage;
        const lessonComplete = completenessByLesson.get(lesson.id);
        const trialRow = trialByLesson.get(lesson.id);
        const exhibits = lesson.exhibits.map((exhibit, position) => {
          const localized = parseLocalized(exhibit.localized, EXHIBIT_FIELDS);
          return {
            code: exhibit.code,
            type: exhibit.type,
            mediaAssetId: exhibit.mediaAssetId,
            thumbnailAssetId: exhibit.thumbnailAssetId,
            title: pickLocalized(
              localized,
              'title',
              previewLanguage,
              String(position + 1),
            ),
            description:
              pickLocalized(localized, 'description', previewLanguage, '') ||
              null,
            triggers: lesson.triggers
              .filter(
                (trigger) =>
                  trigger.exhibitCode === exhibit.code &&
                  trigger.timeSeconds !== null,
              )
              .map((trigger) => ({
                language: trigger.language,
                timeSeconds: trigger.timeSeconds as number,
              })),
          };
        });
        const langReadings = lesson.readings.filter(
          (reading) => reading.language === previewLanguage,
        );
        const englishReadings = lesson.readings.filter(
          (reading) => reading.language === 'en-GB',
        );
        const previewReadings = langReadings.length
          ? langReadings
          : englishReadings.length
            ? englishReadings
            : lesson.readings;
        return {
          id: lesson.id,
          code: lesson.code,
          ...(customLessonNumberingEnabled()
            ? { lessonNumber: effectiveLessonNumber(lesson) }
            : {}),
          index: index + 1,
          title: loc?.title ?? lesson.code,
          description: loc?.description ?? null,
          videoAssetId: loc?.videoAssetId ?? null,
          videoDurationSeconds: lessonVideoDuration(lesson.id, loc?.language ?? defaultLanguage, loc),
          videoSegments: readLessonVideoSegments(lesson.id, loc?.language ?? defaultLanguage, loc),
          textHtml: loc?.textHtml ?? null,
          learningPoints: lesson.learningPoints
            .filter((lp) => lp.language === previewLanguage)
            .map((lp) => ({
              code: lp.code,
              title: lp.title,
              source: lp.source,
              timeSeconds: lp.timeSeconds,
              videoSegmentId: lp.videoSegmentId ?? null,
            })),
          exhibits,
          readings: previewReadings.map((reading) => ({
            type: reading.type,
            title: reading.title,
            author: reading.author,
            whyRecommended: reading.whyRecommended,
          })),
          knowledgeTest: lessonComplete?.understandingComplete
            ? {
                enabled: lesson.questions.length > 0,
                questions: lesson.questions.map((question) => ({
                  code: question.code,
                  question: question.question,
                })),
              }
            : { enabled: false, questions: [] },
          applicationTest:
            lessonComplete?.understandingComplete && lesson.applicationTest?.enabled
              ? { scenario: lesson.applicationTest.scenario, questions: applicationQuestions(lesson.applicationTest).map(q => ({ id: q.id, question: q.question })) }
              : null,
          trial:
            trial.enabled && trialRow?.inTrial
              ? {
                  videoCutoffSeconds: previewLanguage === defaultLanguage
                    ? trialRow.videoCutoffSeconds : trialRow.videoCutoffByLanguage?.[previewLanguage] ?? null,
                  textCutoffLearningPointId: previewLanguage === defaultLanguage
                    ? trialRow.textCutoffLearningPointId : trialRow.textCutoffByLanguage?.[previewLanguage] ?? null,
                  status: trialRow.status,
                }
              : null,
        };
      });

    const totalDurationSeconds = lessons.reduce(
      (sum, lesson) => sum + (lesson.videoDurationSeconds ?? 0),
      0,
    );
    const exactLoc = content.localizations.find((loc) => loc.language === contentLanguage);
    const selectedLoc = exactLoc ??
      content.localizations.find((loc) => loc.language === defaultLanguage) ??
      content.localizations[0];

    return {
      id: courseId,
      code: content.code,
      slug: content.slug,
      versionLabel,
      category: categoryRef(course.category),
      learningMode: content.learningMode,
      learningLanguages: content.learningLanguages,
      defaultContentLanguage: defaultLanguage,
      coverUrl: course.cover
        ? `/api/backoffice/courses/${courseId}/cover`
        : null,
      title: selectedLoc?.title ?? content.slug,
      licensor: exactLoc?.licensor ?? null,
      professorName: localizedProfessorName(exactLoc?.professorName),
      shortDescription: selectedLoc?.shortDescription ?? null,
      overview: selectedLoc?.overview ?? null,
      whatYouLearn: selectedLoc?.whatYouLearn ?? [],
      provides: selectedLoc?.provides ?? [],
      localizations: content.localizations,
      lessonCount: lessons.length,
      totalDurationSeconds,
      lessons,
      trial: {
        enabled: trial.enabled,
        available: completeness.steps.trial.complete,
        rows: trial.rows.filter((row) => row.inTrial),
      },
      plans,
      completeness,
    };
  }
}
