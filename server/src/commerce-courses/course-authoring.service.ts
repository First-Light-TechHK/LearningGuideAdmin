import { deliveryIssue } from './lesson-delivery';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { ReadingType } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { PrismaService } from '../prisma/prisma.service';
import {
  allocate,
  exhibitCounterKey,
  formatApplicationCode,
  formatExhibitCode,
  formatKnowledgeCode,
  lessonNumber,
} from './code-allocator';
import { COMMERCE_CONFIG, type CommerceCourseConfig } from './commerce.config';
import { parseLanguage, parseLearningLanguages, parseOptionalLanguage } from './course-info';
import { writeStudyReadings } from './study-write';
import { CourseSyncPending } from './course-sync';
import { runCourseWrite, type LegacyRevision, type CourseTx } from './course-write';
import {
  parseTriggers,
  parseVideoPoints,
  saveTriggersInTx,
  saveVideoPointsInTx,
} from './study-points';
import { checkLessonListVersion, lessonListVersion } from './lesson-list-version';
import { defaultLanguageTest } from './lesson-tests';
import {
  lessonVideoRevision,
  parseVideoSegmentRequests,
  planLessonVideoSegments,
  readLessonVideoSegments,
  validateVideoReference,
  type LessonVideoSegment,
} from './lesson-video-segments';
import { convertDocxToHtml } from './docx-to-html';
import { exhibitInUseMessage, textUsages, videoUsages } from './exhibit-usage';
import { optionalString, requireArray } from './input';
import {
  checkReadingRows,
  READING_CONTENT_FIELDS,
  missingReadingColumns,
  parseReadingList,
  readingTemplateWorkbook,
} from './reading-import';
import { readSheetTable, type SheetTable } from './sheet-table';
import {
  applicationColumn,
  applicationHeaderError,
  applicationText,
  parseApplicationCriteria,
} from './application-sheet';
import * as XLSX from 'xlsx';
import {
  ImportTargetError,
  importRowNumber,
  prepareImportRows,
} from './lesson-import-target';
import { probeVideoDurationSeconds } from './media-duration';
import {
  MediaValidationError,
  validateMediaFile,
  type MediaKind,
  type ValidatedMedia,
} from './media-validate';
import { CourseStorageService } from './storage.service';
import { listCourseCategories } from './course-categories';
import { EXHIBIT_FIELDS } from './localized-fields';
import {
  applicationQuestions,
  perQuestionRows,
  questionTestData,
  validApplicationQuestionId,
  validQuestionCriteria,
  type ApplicationQuestionRow,
} from './application-questions';
import { parseLocalized } from '../common/i18n/localized';

/** 读取可以走事务外的连接，也可以走写入事务里的连接。 */
type Db = PrismaService | CourseTx;

const understandingColumns = [
  'Course ID',
  'Lesson ID',
  'Type',
  'Question',
  'Reference answer',
  'Marking criteria',
  'Question ID',
  'Question order',
];

export type ApplicationTestBody = {
  gradingPolicy?: 'per-question-v1';
  expectedApplication?: unknown;
  questions?: Array<
    Omit<ApplicationQuestionRow, 'assessmentCriteria'> & {
      assessmentCriteria?: string | null;
    }
  >;
  enabled: boolean;
  scenario?: string;
  referenceAnswer?: string;
  assessmentCriteria?: string | null;
  language?: string;
};

/** 推荐阅读只有一份英文列表（PRD L411）。 */
const READING_LANGUAGE = 'en-GB';
const EXHIBIT_TYPES = new Set(['IMAGE', 'VIDEO', 'MODEL3D']);
const spreadsheetImport = {
  hasChanges: ({ added }: { added: number }) => added > 0,
};

function required(value: unknown, message: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw new BadRequestException({ code: 'REQUIRED', message });
  return text;
}

function upper(value: unknown): string {
  return typeof value === 'string' ? value.trim().toUpperCase() : '';
}

@Injectable()
export class CourseAuthoringService {
  private readonly videoDurationCache = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: CourseStorageService,
    @Inject(COMMERCE_CONFIG) private readonly config: CommerceCourseConfig,
  ) {}

  async listCategories() {
    return listCourseCategories(this.prisma);
  }

  // A completed chunk session can be acknowledged by another instance even
  // when the original response was lost. Never search by file name or size.
  async findMediaUploadReceipt(
    courseId: string,
    id: string,
    owner: string,
    since: Date,
  ) {
    return this.prisma.courseMediaAsset.findFirst({
      where: {
        id,
        courseId,
        createdBy: owner,
        createdAt: { gte: since },
        course: { archivedAt: null },
        brokenAt: null,
      },
      select: {
        id: true,
        kind: true,
        originalName: true,
        mimeType: true,
        extension: true,
        size: true,
        durationSeconds: true,
      },
    });
  }

  async uploadMedia(
    courseId: string,
    file:
      { originalname: string; mimetype?: string; buffer: Buffer } | undefined,
    expected?: 'COVER' | 'VIDEO' | 'IMAGE',
    receipt?: {
      id: string;
      owner: string;
      storageKey: string;
      commit: (tx: CourseTx) => Promise<void>;
    },
  ) {
    if (!file?.buffer) {
      throw new BadRequestException({
        code: 'FILE_REQUIRED',
        message: 'No file uploaded.',
      });
    }
    await this.assertCourse(courseId);
    let validated: ValidatedMedia;
    try {
      validated = validateMediaFile(
        {
          name: file.originalname,
          type: file.mimetype,
          bytes: file.buffer,
        },
        this.config,
      );
    } catch (error) {
      if (error instanceof MediaValidationError) {
        throw new BadRequestException({
          code: 'MEDIA_INVALID',
          message: error.message,
        });
      }
      throw error;
    }
    this.assertExpectedKind(validated.kind, expected);

    const assetId = receipt?.id ?? randomUUID();
    const storageKey = receipt?.storageKey ??
      this.storage.mediaKey(courseId, assetId, validated.extension);
    await this.storage.putMedia(storageKey, file.buffer);
    const durationSeconds = validated.kind === 'VIDEO'
      ? probeVideoDurationSeconds(validated.extension, file.buffer)
      : null;
    try {
      const checksum = CourseStorageService.sha256(file.buffer);
      const persist = (tx: Pick<CourseTx, 'courseMediaAsset'>) => tx.courseMediaAsset.create({
        data: {
          id: assetId,
          ...(receipt && { createdBy: receipt.owner }),
          courseId,
          kind: validated.kind as never,
          originalName: validated.originalName,
          mimeType: validated.mimeType,
          extension: validated.extension,
          size: validated.size,
          storageKey,
          checksum,
          durationSeconds,
        },
        select: {
          id: true,
          kind: true,
          originalName: true,
          mimeType: true,
          extension: true,
          size: true,
        },
      });
      const asset = receipt
        ? await this.prisma.$transaction(async (tx) => {
            await receipt.commit(tx);
            return persist(tx);
          })
        : await persist(this.prisma);
      this.rememberVideoDuration(asset.id, durationSeconds);
      return { ...asset, durationSeconds };
    } catch (error) {
      // The upload coordinator reconciles the claim before removing its key.
      if (!receipt) await this.storage.removeMedia(storageKey).catch(() => undefined);
      throw error;
    }
  }

  /** 视频时长小缓存（进程内，最多保留 200 条），避免绑定课时时重复下载大文件。 */
  private rememberVideoDuration(assetId: string, seconds: number | null): void {
    if (seconds === null) return;
    this.videoDurationCache.delete(assetId);
    this.videoDurationCache.set(assetId, seconds);
    while (this.videoDurationCache.size > 200) {
      const oldest = this.videoDurationCache.keys().next().value;
      if (oldest === undefined) break;
      this.videoDurationCache.delete(oldest);
    }
  }

  async uploadCover(
    courseId: string,
    file:
      { originalname: string; mimetype?: string; buffer: Buffer } | undefined,
    revision?: LegacyRevision,
  ) {
    const asset = await this.uploadMedia(courseId, file, 'COVER');
    try {
      await runCourseWrite(this.prisma, courseId, async (tx) => {
        await tx.commerceCourse.update({
          where: { id: courseId },
          data: { coverAssetId: asset.id },
        });
      }, revision, undefined, true);
    } catch (error) {
      if (error instanceof CourseSyncPending) throw error;
      // 封面没绑上：刚传的文件和资产行不留下孤儿。
      await this.discardUploadedAsset(courseId, asset);
      throw error;
    }
    return asset;
  }

  private async discardUploadedAsset(
    courseId: string,
    asset: { id: string; extension: string },
  ): Promise<void> {
    await this.prisma.courseMediaAsset
      .delete({ where: { id: asset.id } })
      .catch(() => undefined);
    await this.storage
      .removeMedia(this.storage.mediaKey(courseId, asset.id, asset.extension))
      .catch(() => undefined);
  }

  async deleteCover(courseId: string, revision?: LegacyRevision) {
    await runCourseWrite(this.prisma, courseId, async (tx) => {
      await tx.commerceCourse.update({
        where: { id: courseId },
        data: { coverAssetId: null },
      });
    }, revision, undefined, true);
    return { deleted: true };
  }

  async getLessonVideoSegments(
    courseId: string,
    lessonId: string,
    language: unknown,
  ) {
    const lang = parseLanguage(language, 'language');
    const lesson = await this.requireLesson(courseId, lessonId);
    const localization = lesson.localizations.find(
      (row) => row.language === lang,
    );
    const segments = readLessonVideoSegments(lessonId, lang, localization);
    return this.lessonVideoList(courseId, segments);
  }

  private async lessonVideoList(
    courseId: string,
    segments: readonly LessonVideoSegment[],
  ) {
    const assets = segments.length
      ? await this.prisma.courseMediaAsset.findMany({
          where: {
            courseId,
            id: { in: segments.map(({ assetId }) => assetId) },
          },
          select: { id: true, originalName: true },
        })
      : [];
    const names = new Map(
      assets.map((asset) => [asset.id, asset.originalName]),
    );
    return {
      segments: segments.map((segment) => ({
        ...segment,
        originalName: names.get(segment.assetId) ?? null,
      })),
      videoRevision: lessonVideoRevision(segments),
    };
  }

  async setLessonVideoSegments(
    courseId: string,
    lessonId: string,
    input: {
      language?: unknown;
      expectedVideoRevision?: unknown;
      segments?: unknown;
    },
    revision?: LegacyRevision,
  ) {
    const lang = parseLanguage(input.language, 'language');
    const requests = parseVideoSegmentRequests(input.segments);
    const durations = new Map<string, number | null>();
    // Each media asset is immutable. Read legacy metadata before taking the
    // course lock, and process large files sequentially.
    for (const { assetId } of requests) {
      if (!durations.has(assetId)) {
        const asset = await this.requireAsset(courseId, assetId);
        durations.set(assetId, await this.measureVideoAsset(asset));
      }
    }

    const saved = await runCourseWrite(
      this.prisma,
      courseId,
      async (tx) => {
        const lesson = await this.requireLesson(courseId, lessonId, tx);
        const existing = lesson.localizations.find(
          (row) => row.language === lang,
        );
        const current = readLessonVideoSegments(lessonId, lang, existing);
        if (input.expectedVideoRevision !== lessonVideoRevision(current)) {
          throw new ConflictException({
            code: 'LESSON_VIDEO_STALE',
            message: 'The lesson video list changed. Reload before saving.',
          });
        }
        const currentById = new Map(
          current.map((segment) => [segment.id, segment]),
        );
        const segments: LessonVideoSegment[] = requests.map(
          ({ id, assetId }) => {
            const previous = id ? currentById.get(id) : undefined;
            if (id && !previous) {
              throw new BadRequestException({
                code: 'VIDEO_SEGMENT_NOT_IN_LESSON',
                message:
                  'This video segment does not belong to the lesson and language.',
              });
            }
            const durationSeconds =
              durations.get(assetId) ??
              (previous?.assetId === assetId ? previous.durationSeconds : null);
            if (durationSeconds === null && previous?.assetId !== assetId) {
              throw new BadRequestException({
                code: 'VIDEO_DURATION_UNREADABLE',
                message:
                  'Could not read the duration of this video. Choose a playable file.',
              });
            }
            return { id: id ?? randomUUID(), assetId, durationSeconds };
          },
        );
        const { legacySegmentId } = planLessonVideoSegments(
          current,
          segments,
          [
            ...lesson.learningPoints.filter(
              (point) => point.language === lang && point.source === 'VIDEO',
            ),
            ...lesson.triggers.filter((trigger) => trigger.language === lang),
          ].map((row) => ({
            segmentId: row.videoSegmentId,
            timeSeconds: row.timeSeconds,
            ...('endTimeSeconds' in row
              ? { endTimeSeconds: row.endTimeSeconds }
              : {}),
          })),
        );

        const first = segments[0];
        const mirror = {
          videoAssetId: first?.assetId ?? null,
          videoDurationSeconds: first?.durationSeconds ?? null,
        };
        const { id: localizationId } = await tx.lessonLocalization.upsert({
          where: { lessonId_language: { lessonId, language: lang } },
          create: {
            lessonId,
            language: lang,
            title: existing?.title ?? lesson.code,
            ...mirror,
          },
          update: mirror,
          select: { id: true },
        });
        await tx.lessonVideoSegment.deleteMany({ where: { localizationId } });
        if (segments.length) {
          await tx.lessonVideoSegment.createMany({
            data: segments.map((segment, sortOrder) => ({
              ...segment,
              localizationId,
              sortOrder,
            })),
          });
        }
        if (legacySegmentId) {
          await tx.learningPoint.updateMany({
            where: {
              lessonId,
              language: lang,
              source: 'VIDEO',
              videoSegmentId: null,
            },
            data: { videoSegmentId: legacySegmentId },
          });
          await tx.exhibitTrigger.updateMany({
            where: { lessonId, language: lang, videoSegmentId: null },
            data: { videoSegmentId: legacySegmentId },
          });
        }
        // Read under the same course lock. Another editor may advance the
        // revision before filenames are resolved after commit.
        const head = await tx.commerceCourse.findUniqueOrThrow({
          where: { id: courseId },
          select: { revision: true },
        });
        return { segments, revision: head.revision };
      },
      revision,
    );
    return {
      courseId,
      revision: saved.revision,
      ...(await this.lessonVideoList(courseId, saved.segments)),
    };
  }

  private async measureVideoAsset(asset: {
    id: string;
    kind: string;
    extension: string;
    storageKey: string;
    durationSeconds: number | null;
  }): Promise<number | null> {
    if (asset.kind !== 'VIDEO') {
      throw new BadRequestException({
        code: 'VIDEO_REQUIRED',
        message: 'Choose a video asset.',
      });
    }
    const known =
      asset.durationSeconds ?? this.videoDurationCache.get(asset.id);
    if (known !== undefined && known !== null) return known;
    const duration = probeVideoDurationSeconds(
      asset.extension.toLowerCase(),
      await this.storage.getMedia(asset.storageKey),
    );
    this.rememberVideoDuration(asset.id, duration);
    return duration;
  }

  async setLessonVideo(
    courseId: string,
    lessonId: string,
    language: string,
    assetId: string,
    revision?: LegacyRevision,
  ) {
    // 下载、解析时长都放在事务外：事务里只做写入，不拿着课程锁等存储。
    await this.requireLesson(courseId, lessonId);
    const asset = await this.requireAsset(courseId, assetId);
    const duration = await this.measureVideoAsset(asset);
    await runCourseWrite(
      this.prisma,
      courseId,
      async (tx) => {
        const lesson = await this.requireLesson(courseId, lessonId, tx);
        const existing = lesson.localizations.find(
          (loc) => loc.language === language,
        );
        if (existing?.videoSegments?.length) {
          throw new ConflictException({
            code: 'VIDEO_SEGMENTS_REQUIRED',
            message: 'Use the lesson video list to edit this lesson.',
          });
        }
        await tx.lessonLocalization.upsert({
          where: { lessonId_language: { lessonId, language } },
          create: {
            lessonId,
            language,
            title: existing?.title ?? lesson.code,
            description: existing?.description ?? null,
            videoAssetId: assetId,
            videoDurationSeconds: duration,
            textHtml: existing?.textHtml ?? null,
          },
          update: { videoAssetId: assetId, videoDurationSeconds: duration },
        });
      },
      revision,
    );
    return { assetId, durationSeconds: duration };
  }

  async saveVideoLearningPoints(
    courseId: string,
    lessonId: string,
    language: string,
    input: unknown,
    revision?: LegacyRevision,
  ) {
    const lang = parseLanguage(language, 'language');
    const rows = parseVideoPoints(input);
    return runCourseWrite(
      this.prisma,
      courseId,
      async (tx) => {
        const lesson = await this.requireLesson(courseId, lessonId, tx);
        const segments = readLessonVideoSegments(
          lessonId,
          lang,
          lesson.localizations.find((loc) => loc.language === lang),
        );
        for (const row of rows) validateVideoReference(segments, row);
        return { points: await saveVideoPointsInTx(tx, lessonId, lang, rows) };
      },
      revision,
    );
  }

  async saveTriggers(
    courseId: string,
    lessonId: string,
    language: string,
    input: unknown,
    revision?: LegacyRevision,
  ) {
    const lang = parseLanguage(language, 'language');
    const rows = parseTriggers(input);
    return runCourseWrite(
      this.prisma,
      courseId,
      async (tx) => {
        const lesson = await this.requireLesson(courseId, lessonId, tx);
        const segments = readLessonVideoSegments(
          lessonId,
          lang,
          lesson.localizations.find((loc) => loc.language === lang),
        );
        for (const row of rows)
          validateVideoReference(segments, { ...row, timeSeconds: null });
        const exhibitIds = new Set(
          lesson.exhibits.map((exhibit) => exhibit.id),
        );
        return saveTriggersInTx(tx, lessonId, lang, rows, exhibitIds, segments);
      },
      revision,
    );
  }

  /**
   * 新展品：编号由服务器按课程分配（E001、E002……，全课程唯一，删除后不再发），
   * 发来的 `code` 不算数；排在本课时展品的最后。
   */
  async createExhibit(
    courseId: string,
    lessonId: string,
    body: {
      /** 已忽略：展品编号由服务器分配。 */
      code?: string;
      type: string;
      mediaAssetId?: string | null;
      thumbnailAssetId?: string | null;
      sourceText?: string | null;
      localized?: unknown;
    },
    revision?: LegacyRevision,
  ) {
    return runCourseWrite(this.prisma, courseId, async (tx) => {
      const exhibits = await this.requireExhibitOrder(courseId, lessonId, tx);
      const type = upper(body.type);
      if (!EXHIBIT_TYPES.has(type)) {
        throw new BadRequestException({
          code: 'EXHIBIT_TYPE_INVALID',
          message: 'Media type must be Image, Video or 3D.',
        });
      }
      if (body.mediaAssetId) {
        await this.requireAsset(courseId, body.mediaAssetId, tx);
      }
      if (body.thumbnailAssetId) {
        await this.requireAsset(courseId, body.thumbnailAssetId, tx);
      }
      // Historical imports can contain ties and gaps. Append after the actual last row.
      await this.saveExhibitOrder(tx, courseId, lessonId, exhibits);
      const code = await this.allocateExhibitCode(courseId, tx);
      // 图片展品未单独传缩略图时默认使用原图（与 ExhibitDrawer 说明一致）。
      const thumbnailAssetId =
        body.thumbnailAssetId ??
        (type === 'IMAGE' ? (body.mediaAssetId ?? null) : null);
      return tx.exhibit.create({
        data: {
          lessonId,
          courseId,
          sortOrder: exhibits.length + 1,
          code,
          type: type as never,
          mediaAssetId: body.mediaAssetId ?? null,
          thumbnailAssetId,
          sourceText: body.sourceText ?? null,
          localized: parseLocalized(body.localized, EXHIBIT_FIELDS),
        },
      });
    }, revision);
  }

  async updateExhibit(
    courseId: string,
    lessonId: string,
    exhibitId: string,
    body: {
      type?: string;
      mediaAssetId?: string | null;
      thumbnailAssetId?: string | null;
      sourceText?: string | null;
      localized?: unknown;
    },
    revision?: LegacyRevision,
  ) {
    return runCourseWrite(this.prisma, courseId, async (tx) => {
      const exhibits = await this.requireExhibitOrder(courseId, lessonId, tx);
      const exhibit = exhibits.find((row) => row.id === exhibitId);
      if (!exhibit)
        throw new NotFoundException({
          code: 'EXHIBIT_NOT_FOUND',
          message: 'Exhibit not found.',
        });
      if (body.mediaAssetId) {
        await this.requireAsset(courseId, body.mediaAssetId, tx);
      }
      if (body.thumbnailAssetId) {
        await this.requireAsset(courseId, body.thumbnailAssetId, tx);
      }
      const type = body.type ? upper(body.type) : null;
      if (type && !EXHIBIT_TYPES.has(type)) {
        throw new BadRequestException({
          code: 'EXHIBIT_TYPE_INVALID',
          message: 'Media type must be Image, Video or 3D.',
        });
      }
      await this.saveExhibitOrder(tx, courseId, lessonId, exhibits);
      return tx.exhibit.update({
        where: { id: exhibitId },
        data: {
          ...(type ? { type: type as never } : {}),
          ...(body.mediaAssetId !== undefined
            ? { mediaAssetId: body.mediaAssetId }
            : {}),
          ...(body.thumbnailAssetId !== undefined
            ? { thumbnailAssetId: body.thumbnailAssetId }
            : {}),
          ...(body.sourceText !== undefined
            ? { sourceText: body.sourceText }
            : {}),
          ...(body.localized !== undefined
            ? { localized: parseLocalized(body.localized, EXHIBIT_FIELDS) }
            : {}),
        },
      });
    }, revision);
  }

  async deleteExhibit(courseId: string, lessonId: string, exhibitId: string, revision?: LegacyRevision) {
    return runCourseWrite(this.prisma, courseId, async (tx) => {
      const lesson = await this.requireLesson(courseId, lessonId, tx);
      const exhibit = lesson.exhibits.find((row) => row.id === exhibitId);
      if (!exhibit || exhibit.courseId !== courseId)
        throw new NotFoundException({
          code: 'EXHIBIT_NOT_FOUND',
          message: 'Exhibit not found.',
        });
      // 还被视频触发或正文引用着：不删，并说明在哪一课的哪个位置
      const active = await tx.lesson.findMany({
        where: { courseId, archivedAt: null },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        select: { id: true },
      });
      const lessonPosition = active.findIndex((row) => row.id === lessonId) + 1;
      const usages = [
        ...videoUsages(lessonPosition, lesson.triggers, exhibitId),
        ...textUsages(lessonPosition, lesson.localizations, exhibit),
      ];
      if (usages.length > 0) {
        throw new ConflictException({
          code: 'EXHIBIT_IN_USE',
          message: exhibitInUseMessage(usages),
          details: { usages },
        });
      }
      // Imported triggers can point to another lesson. Protect those references
      // from the foreign key's ON DELETE SET NULL without exposing their details.
      const deleted = await tx.exhibit.deleteMany({
        where: { id: exhibitId, courseId, lessonId, triggers: { none: {} } },
      });
      if (deleted.count === 0) {
        throw new ConflictException({
          code: 'EXHIBIT_IN_USE',
          message: 'This exhibit is referenced by a video trigger.',
        });
      }
      await this.saveExhibitOrder(
        tx,
        courseId,
        lessonId,
        lesson.exhibits.filter((row) => row.id !== exhibitId),
      );
      return { deleted: true };
    }, revision);
  }

  /**
   * 展品排序：要给出本课时全部展品的新顺序，缺一个或多一个都不写（400）；
   * 不是本课时的展品 id 整批拒绝（404）。位置重新编成 1..N。
   */
  async reorderExhibits(courseId: string, lessonId: string, input: unknown, revision?: LegacyRevision) {
    const ids = requireArray(input, 'exhibitIds', {
      code: 'EXHIBIT_ORDER_INVALID',
    });
    if (
      ids.some((id) => typeof id !== 'string') ||
      new Set(ids).size !== ids.length
    ) {
      throw new BadRequestException({
        code: 'EXHIBIT_ORDER_INVALID',
        message: 'exhibitIds must be a list of distinct exhibit ids.',
        details: { field: 'exhibitIds' },
      });
    }
    const order = ids as string[];
    return runCourseWrite(this.prisma, courseId, async (tx) => {
      const current = await this.requireExhibitOrder(courseId, lessonId, tx);
      const byId = new Map(current.map((row) => [row.id, row]));
      if (order.some((id) => !byId.has(id))) {
        throw new NotFoundException({
          code: 'EXHIBIT_NOT_FOUND',
          message: 'Exhibit not found.',
        });
      }
      if (order.length !== byId.size) {
        throw new BadRequestException({
          code: 'EXHIBIT_ORDER_INCOMPLETE',
          message: 'List every exhibit of the lesson exactly once.',
          details: { expected: byId.size, received: order.length },
        });
      }
      const exhibits = order.map((id) => byId.get(id)!);
      await this.saveExhibitOrder(tx, courseId, lessonId, exhibits);
      return {
        exhibits: exhibits.map(({ id, code }, index) => ({
          id,
          code,
          sortOrder: index + 1,
        })),
      };
    }, revision);
  }

  /**
   * 推荐阅读就地保存。每个课时只有一份英文列表（PRD L411）：无论请求写的是哪种语言，都存成 en-GB，
   * 课时里别的语言的旧行一并并入这一份。认出已有的行（请求里带 id）就改这一行，id 不变；
   * 请求里没有的已有行删除；`sortOrder` 跟请求顺序。标题、作者、推荐理由没填也存，
   * 只有 Type 不在 Book / Article / Paper / Other 里才 400（并且什么都不写）。
   */
  async saveReadings(
    courseId: string,
    lessonId: string,
    language: unknown,
    input: unknown,
    expectedVersion?: string | null,
    revision?: LegacyRevision,
  ) {
    void language;
    const rows = parseReadingList(input);
    return runCourseWrite(
      this.prisma,
      courseId,
      async (tx) => {
        await this.requireLesson(courseId, lessonId, tx);
        return writeStudyReadings(tx, lessonId, rows, expectedVersion);
      },
      revision,
    );
  }

  async saveKnowledgeTest(
    courseId: string,
    lessonId: string,
    enabled: boolean,
    rows: Array<{ code?: string; question: string; referenceAnswer: string }>,
    expectedVersion?: string | null,
    requestedLanguage?: string,
    revision?: LegacyRevision,
  ) {
    return runCourseWrite(
      this.prisma,
      courseId,
      async (tx) => {
        const lesson = await this.requireLesson(courseId, lessonId, tx);
        const language = await this.understandingLanguageOf(
          courseId,
          requestedLanguage,
          tx,
        );
        if (expectedVersion !== undefined) {
          const current = await tx.knowledgeQuestion.findMany({
            where: { lessonId, language },
          });
          checkLessonListVersion(
            expectedVersion,
            lessonListVersion(language, current),
          );
        }
        await tx.knowledgeQuestion.deleteMany({
          where: { lessonId, language },
        });
        if (enabled) {
          // 过渡写法（B14 起改为 id/code 就地更新与计数器分配）：K-{课时号}{序号}，遇到本课程里已有的编号就顺延。
          const taken = new Set(
            (
              await tx.knowledgeQuestion.findMany({
                where: { courseId },
                select: { code: true },
              })
            ).map((row) => row.code),
          );
          const lessonNo = lessonNumber(lesson.code, lesson.sortOrder);
          let sequence = 0;
          for (const [index, row] of rows.entries()) {
            let code: string;
            do {
              sequence += 1;
              code = formatKnowledgeCode(lessonNo, sequence);
            } while (taken.has(code));
            taken.add(code);
            await tx.knowledgeQuestion.create({
              data: {
                lessonId,
                courseId,
                language,
                code,
                question: required(
                  row.question,
                  `Question ${index + 1} is required.`,
                ),
                referenceAnswer: required(
                  row.referenceAnswer,
                  `Reference answer ${index + 1} is required.`,
                ),
                sortOrder: index,
              },
            });
          }
        }
        return { count: enabled ? rows.length : 0 };
      },
      revision,
    );
  }

  async saveApplicationTest(
    courseId: string,
    lessonId: string,
    body: ApplicationTestBody,
    revision?: LegacyRevision,
  ) {
    return runCourseWrite(
      this.prisma,
      courseId,
      async (tx) => {
        const lesson = await this.requireLesson(courseId, lessonId, tx);
        const language = await this.understandingLanguageOf(
          courseId,
          body.language,
          tx,
        );
        const existing = await tx.applicationTest.findUnique({
          where: { lessonId_language: { lessonId, language } },
        });
        const supplied = body.questions;
        const modern = body.gradingPolicy === 'per-question-v1';
        if (
          typeof body.enabled !== 'boolean' ||
          (body.gradingPolicy !== undefined && !modern) ||
          (Array.isArray(supplied) &&
            !supplied.length &&
            existing &&
            (existing.scenario ||
              existing.referenceAnswer ||
              existing.assessmentCriteria ||
              (Array.isArray(existing.questions) &&
                existing.questions.length > 0))) ||
          (modern &&
            (!Array.isArray(supplied) ||
              body.assessmentCriteria != null ||
              supplied.some(
                (q) =>
                  !q ||
                  (q.assessmentCriteria !== null &&
                    typeof q.assessmentCriteria !== 'string'),
              )))
        )
          throw new BadRequestException({
            code: 'INVALID',
            message: 'Invalid application test format.',
          });
        // The course lock is held here. A page opened before another save/import
        // must not overwrite it, even if its course-level ETag has been refreshed.
        if (modern) {
          const expected = body.expectedApplication;
          const same = existing
            ? expected &&
              typeof expected === 'object' &&
              (
                [
                  'enabled',
                  'scenario',
                  'referenceAnswer',
                  'questions',
                  'assessmentCriteria',
                ] as const
              ).every((key) =>
                isDeepStrictEqual(
                  (expected as Record<string, unknown>)[key] ?? null,
                  existing[key] ?? null,
                ),
              )
            : expected === null;
          if (!same)
            throw new ConflictException({
              code: 'COURSE_STALE',
              message: 'Reload the application questions before saving.',
            });
        } else if (
          Array.isArray(existing?.questions) &&
          existing.questions.some(
            (q) => q && typeof q === 'object' && 'gradingPolicy' in q,
          )
        ) {
          throw new ConflictException({
            code: 'COURSE_STALE',
            message: 'Reload the updated application editor before saving.',
          });
        }
        if (
          supplied === undefined &&
          Array.isArray(existing?.questions) &&
          existing.questions.length > 1 &&
          (body.scenario !== undefined || body.referenceAnswer !== undefined)
        )
          throw new ConflictException({
            code: 'COURSE_STALE',
            message: 'Reload the application questions before saving.',
          });
        if (
          supplied !== undefined &&
          (!Array.isArray(supplied) ||
            supplied.some(
              (q) =>
                !q ||
                q.gradingPolicy !== undefined ||
                !validApplicationQuestionId(q.id) ||
                typeof q.question !== 'string' ||
                typeof q.referenceAnswer !== 'string' ||
                (!modern &&
                  q.assessmentCriteria !== null &&
                  !validQuestionCriteria(q.assessmentCriteria)),
            ) ||
            new Set(supplied.map((q) => q.id)).size !== supplied.length)
        )
          throw new BadRequestException({
            code: 'INVALID',
            message: 'Invalid application questions.',
          });
        const prior = Array.isArray(existing?.questions)
          ? applicationQuestions(existing)
          : [];
        const priorCriteria = new Map(
          prior.map((row) => [row.id, row.assessmentCriteria]),
        );
        const incoming: ApplicationTestBody['questions'] =
          supplied ??
          (body.scenario !== undefined || body.referenceAnswer !== undefined
            ? [
                {
                  id: prior[0]?.id ?? 'legacy',
                  question: body.scenario ?? '',
                  referenceAnswer: body.referenceAnswer ?? '',
                },
              ]
            : undefined);
        const rows = incoming?.map(
          ({ id, question, referenceAnswer, assessmentCriteria }) => {
            // Older editors omit this property. Only explicit null restores inheritance.
            const override =
              assessmentCriteria === undefined
                ? priorCriteria.get(id)
                : assessmentCriteria;
            return {
              id,
              question,
              referenceAnswer,
              ...(override && { assessmentCriteria: override }),
            };
          },
        );
        if (
          body.enabled &&
          rows !== undefined &&
          (!rows.length ||
            rows.some((q) => !q.question.trim() || !q.referenceAnswer.trim()))
        )
          throw new BadRequestException({
            code: 'REQUIRED',
            message: 'Every application question requires a reference answer.',
          });
        if (body.enabled && !existing && !rows?.length)
          throw new BadRequestException({
            code: 'REQUIRED',
            message: 'Application question is required.',
          });
        if (body.enabled && rows === undefined && existing) {
          const saved = applicationQuestions(existing);
          if (
            !saved.length ||
            saved.some((q) => !q.question.trim() || !q.referenceAnswer.trim())
          )
            throw new BadRequestException({
              code: 'REQUIRED',
              message:
                'Every application question requires a reference answer.',
            });
        }
        const criteria = optionalString(
          body.assessmentCriteria,
          'assessmentCriteria',
        );
        if (criteria?.trim() && !validQuestionCriteria(criteria))
          throw new BadRequestException({
            code: 'INVALID',
            message: 'Invalid assessment criteria.',
          });
        const data = modern
          ? this.perQuestionData(body, supplied!)
          : {
              enabled: body.enabled,
              ...(rows !== undefined
                ? {
                    ...(supplied !== undefined || existing?.questions != null
                      ? { questions: rows }
                      : {}),
                    scenario: rows[0]?.question ?? '',
                    referenceAnswer: rows[0]?.referenceAnswer ?? null,
                  }
                : {}),
              ...(body.assessmentCriteria !== undefined
                ? { assessmentCriteria: criteria?.trim() ? criteria : null }
                : {}),
            };
        if (existing)
          await tx.applicationTest.update({ where: { id: existing.id }, data });
        else
          await tx.applicationTest.create({
            data: {
              ...data,
              scenario: data.scenario ?? '',
              lessonId,
              courseId,
              language,
              code: await this.freeApplicationCode(courseId, lesson, tx),
            },
          });
        return { enabled: body.enabled };
      },
      revision,
    );
  }

  private perQuestionData(
    body: ApplicationTestBody,
    questions: NonNullable<ApplicationTestBody['questions']>,
  ) {
    try {
      return questionTestData({ enabled: body.enabled, questions });
    } catch {
      throw new BadRequestException({
        code: 'INVALID',
        message: 'Invalid per-question marking criteria.',
      });
    }
  }

  async parseDocx(
    file: { originalname: string; buffer: Buffer } | undefined,
    courseId: string,
  ): Promise<{
    html: string;
    messages: Array<{ type: string; message: string }>;
  }> {
    if (!file?.buffer) {
      throw new BadRequestException({
        code: 'FILE_REQUIRED',
        message: 'Upload a .docx file.',
      });
    }
    if (!file.originalname.toLowerCase().endsWith('.docx')) {
      throw new BadRequestException({
        code: 'DOCX_INVALID',
        message: 'Use a .docx file.',
      });
    }
    const uploaded: Array<{ id: string; extension: string }> = [];
    const images = new Map<string, Promise<string>>();
    try {
      const result = await convertDocxToHtml(file.buffer, {
        saveImage: (bytes, contentType) => {
          const digest = CourseStorageService.sha256(bytes);
          const cached = images.get(digest);
          if (cached) return cached;
          const extension = new Map([['image/jpeg','jpg'],['image/png','png'],['image/webp','webp'],['image/gif','gif']]).get(contentType);
          if (!extension) throw new Error('Unsupported Word image type');
          const pending = this.uploadMedia(courseId, {
            originalname: 'word-' + digest + '.' + extension, buffer: bytes, mimetype: contentType,
          }, 'IMAGE').then(asset => {
            uploaded.push(asset);
            return '/api/backoffice/courses/' + courseId + '/media/' + asset.id;
          });
          images.set(digest, pending);
          return pending;
        },
      });
      if (result.imageFailed) {
        throw new BadRequestException({
          code: 'DOCX_IMAGE_FAILED',
          message: 'A Word image could not be imported. The current draft is unchanged.',
        });
      }
      if (deliveryIssue([{html: result.html}])) {
        throw new BadRequestException({code:'LESSON_DELIVERY_LIMIT', message:'Word content exceeds the lesson size limit.'});
      }
      if (!result.html) {
        throw new BadRequestException({
          code: 'DOCX_INVALID',
          message: 'Could not read the Word document.',
        });
      }
      return {
        html: result.html,
        messages: result.warnings.map((message) => ({
          type: 'warning',
          message,
        })),
      };
    } catch (error) {
      await Promise.allSettled(images.values());
      await Promise.all(uploaded.map(asset => this.discardUploadedAsset(courseId, asset)));
      if (error instanceof BadRequestException) throw error;
      throw new BadRequestException({
        code: 'DOCX_INVALID',
        message: 'Could not read the Word document.',
      });
    }
  }

  /**
   * 批量导入推荐阅读：表头不对就整个文件 400（不写任何东西）；否则在一个事务里把没有错误的行
   * 加到各课时英文列表的末尾，有错误的行跳过并逐行说明。返回
   * `{ rowsRead, added, byLesson: [{ lessonCode, added }], errors: [{ row, message }] }`。
   */
  async importReadings(
    courseId: string,
    file: { originalname: string; buffer: Buffer } | undefined,
    revision?: LegacyRevision,
  ) {
    const table = this.readTable(file);
    const missing = missingReadingColumns(table.headers);
    if (missing.length > 0) {
      throw new BadRequestException({
        code: 'READING_COLUMNS_INVALID',
        message: 'Use the template to import readings.',
        details: { missing },
      });
    }
    const importRows = async (tx: CourseTx) => {
      const lessons = await tx.lesson.findMany({
        where: { courseId, archivedAt: null },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        select: { id: true, code: true, sortOrder: true },
      });
      const course = await tx.commerceCourse.findUniqueOrThrow({
        where: { id: courseId }, select: { code: true },
      });
      const check = checkReadingRows(
        prepareImportRows(table, course.code, lessons, READING_CONTENT_FIELDS),
        lessons.map((lesson) => lesson.code),
      );
      if (check.valid.length === 0) {
        return {
          rowsRead: check.rowsRead,
          added: 0,
          byLesson: [],
          errors: check.errors,
        };
      }
      const lessonByCode = new Map(
        lessons.map((lesson) => [lesson.code, lesson]),
      );
      const last = await tx.recommendedReading.groupBy({
        by: ['lessonId'],
        where: { lessonId: { in: lessons.map((lesson) => lesson.id) } },
        _max: { sortOrder: true },
      });
      const nextOrder = new Map(
        last.map((row) => [row.lessonId, (row._max.sortOrder ?? -1) + 1]),
      );
      const added = new Map<string, number>();
      for (const row of check.valid) {
        const lesson = lessonByCode.get(row.lessonCode);
        if (!lesson) continue;
        const sortOrder = nextOrder.get(lesson.id) ?? 0;
        nextOrder.set(lesson.id, sortOrder + 1);
        await tx.recommendedReading.create({
          data: {
            lessonId: lesson.id,
            language: READING_LANGUAGE,
            type: row.type as ReadingType,
            title: row.title,
            author: row.author,
            whyRecommended: row.whyRecommended,
            sortOrder,
          },
        });
        added.set(row.lessonCode, (added.get(row.lessonCode) ?? 0) + 1);
      }
      return {
        rowsRead: check.rowsRead,
        added: check.valid.length,
        byLesson: lessons
          .filter((lesson) => added.has(lesson.code))
          .map((lesson) => ({
            lessonCode: lesson.code,
            added: added.get(lesson.code) ?? 0,
          })),
        errors: check.errors,
      };
    };
    return runCourseWrite(
      this.prisma,
      courseId,
      importRows,
      revision,
      spreadsheetImport,
    ).catch((error: unknown) => {
      if (!(error instanceof ImportTargetError)) throw error;
      return {
        rowsRead: error.rowsRead, added: 0, byLesson: [],
        errors: error.errors.map(({ row, message }) => ({ row, message: 'Row ' + row + ' · ' + message })),
      };
    });
  }

  /** Both templates use the same ordered, active lesson IDs, independent of display language. */
  private async templateIdentifiers(courseId: string) {
    const course = await this.prisma.commerceCourse.findUnique({
      where: { id: courseId },
      select: { code: true },
    });
    if (!course) {
      throw new NotFoundException({
        code: 'COURSE_NOT_FOUND',
        message: 'Course not found',
      });
    }
    const lessons = await this.prisma.lesson.findMany({
      where: { courseId, archivedAt: null },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      select: { code: true },
    });
    return { courseCode: course.code, lessons };
  }

  async downloadReadingTemplate(courseId: string): Promise<Buffer> {
    const { courseCode, lessons } = await this.templateIdentifiers(courseId);
    return readingTemplateWorkbook(courseCode, lessons);
  }

  async importUnderstanding(
    courseId: string,
    language: string | undefined,
    file: { originalname: string; buffer: Buffer } | undefined,
    singleLessonId?: string,
    revision?: LegacyRevision,
  ) {
    // Keep IDs like 001 and expressions like 1/2 as authored text in CSV.
    const table = this.readTable(file, true);
    const columns = table.headers.map(applicationColumn);
    const headerError = applicationHeaderError(columns);
    if (
      headerError ||
      (!columns.includes('lessonid') && !columns.includes('lesson')) ||
      ['type', 'question', 'referenceanswer'].some(
        (key) => !columns.includes(key),
      )
    ) {
      return {
        added: 0,
        byLesson: {},
        errors: [
          {
            row: 1,
            message: headerError ?? 'Use the template to import questions',
          },
        ],
      };
    }
    const explicitMarking = columns.includes('markingcriteria');

    return runCourseWrite(
      this.prisma,
      courseId,
      async (tx) => {
        const importLanguage = await this.understandingLanguageOf(
          courseId,
          language,
          tx,
        );
        const lessons = await tx.lesson.findMany({
          where: { courseId, archivedAt: null },
          include: { applicationTests: true },
        });
        const course = await tx.commerceCourse.findUniqueOrThrow({
          where: { id: courseId },
          select: { code: true },
        });
        // Resolve both English and Chinese identifiers before filtering a selected lesson.
        const rows = prepareImportRows(
          {
            headers: columns,
            rows: table.rows.map((row, index) => ({
              ...Object.fromEntries(
                Object.entries(row).map(([key, value]) => [
                  applicationColumn(key),
                  value,
                ]),
              ),
              __rowNum__: importRowNumber(row, index) - 1,
            })),
          },
          course.code,
          lessons,
          [
            'type',
            'question',
            'referenceanswer',
            'questionid',
            'questionorder',
            'markingcriteria',
            'assessmentcriteria',
            'questioncriteria',
            'usedefault',
          ],
        );
        const lessonByUpperCode = new Map(
          lessons.map((lesson) => [lesson.code.toUpperCase(), lesson]),
        );
        const errors: Array<{ row: number; message: string }> = [];
        const byLesson: Record<string, number> = {};
        const groups = new Map<
          string,
          {
            rows: Array<{ order: number; item: ApplicationQuestionRow }>;
            criteria?: string;
            first: number;
          }
        >();
        const invalid = new Set<string>();
        let added = 0;

        for (const [index, cells] of rows.entries()) {
          const rowNo = importRowNumber(cells, index);
          const row: Record<string, string> = Object.fromEntries(
            Object.entries(cells).map(([key, value]) => {
              const name = applicationColumn(key);
              const text = applicationText(value);
              return [
                name,
                /^(question|referenceanswer|markingcriteria|assessmentcriteria|questioncriteria)$/.test(
                  name,
                )
                  ? text
                  : text.trim(),
              ];
            }),
          );
          const typeRaw = row.type ?? '';
          const question = row.question;
          const referenceAnswer = row.referenceanswer;
          const rawLessonCode = row.lessonid ?? '';
          const lesson = lessonByUpperCode.get(rawLessonCode.toUpperCase());
          if (singleLessonId && lesson && lesson.id !== singleLessonId)
            continue;
          if (!lesson) {
            errors.push({
              row: rowNo,
              message: `Lesson ID ${rawLessonCode || '(empty)'} doesn't exist`,
            });
            continue;
          }
          const type = normalizeUnderstandingType(typeRaw);
          if (!type) {
            invalid.add(lesson.code);
            errors.push({
              row: rowNo,
              message: 'Type must be Knowledge or Application',
            });
            continue;
          }
          if (type === 'Application' && (!question || !referenceAnswer))
            invalid.add(lesson.code);
          if (!question) {
            errors.push({ row: rowNo, message: 'Question is empty' });
            continue;
          }
          if (!referenceAnswer) {
            errors.push({ row: rowNo, message: 'Reference answer is empty' });
            continue;
          }
          if (type === 'Application') {
            const existing = defaultLanguageTest(
              lesson.applicationTests,
              importLanguage,
            );
            const group = groups.get(lesson.code);
            const previousRows = existing
              ? applicationQuestions({ ...existing, id: 'legacy' })
              : [];
            const orderText = row.questionorder ?? '';
            const order = Number(orderText);
            const token = row.questionid;
            const criteria = row.assessmentcriteria ?? '';
            const override =
              (explicitMarking ? row.markingcriteria : row.questioncriteria) ??
              '';
            const mode = (row.usedefault ?? '').toLowerCase();
            const reject = (message: string) => {
              errors.push({ row: rowNo, message });
              invalid.add(lesson.code);
            };
            const exportedLanguage = row.contentlanguage;
            if (
              columns.includes('contentlanguage') &&
              (exportedLanguage !== importLanguage || !row.courseid)
            ) {
              reject(
                'The workbook belongs to a different course or content language',
              );
              continue;
            }
            if (
              group &&
              (explicitMarking ||
                orderText ||
                token ||
                override ||
                mode ||
                group.rows.some((q) => q.order)) &&
              (!orderText || group.rows.some((q) => !q.order))
            ) {
              reject(
                'Question order is required for every row of a multi-question test',
              );
              continue;
            }
            if (
              (existing && existing.enabled !== false && !token) ||
              (existing && !token && previousRows.length > 1) ||
              (group && (!orderText || group.rows.some((q) => !q.order)))
            ) {
              reject(`${lesson.code} already has an Application Test`);
              continue;
            }
            if (
              orderText &&
              (!Number.isSafeInteger(order) ||
                order < 1 ||
                group?.rows.some((q) => q.order === order))
            ) {
              reject('Question order must be a unique positive integer');
              continue;
            }
            if (
              token &&
              (!validApplicationQuestionId(token) ||
                group?.rows.some((q) => q.item.id === token))
            ) {
              reject('Invalid or duplicate Question ID');
              continue;
            }
            const parsed = parseApplicationCriteria(
              criteria,
              group?.criteria,
              override,
              mode,
            );
            if (parsed.error) {
              reject(parsed.error);
              continue;
            }
            const id =
              token ||
              (existing && !group
                ? (previousRows[0]?.id ?? 'legacy')
                : randomUUID());
            const prior = previousRows.find((q) => q.id === id);
            // Only the new column treats a blank cell as an explicit clear.
            const effective =
              explicitMarking || parsed.inherit
                ? override
                : override || prior?.assessmentCriteria;
            const item = {
              id,
              question,
              referenceAnswer,
              ...(effective && { assessmentCriteria: effective }),
            };
            groups.set(lesson.code, {
              first: group?.first ?? rowNo,
              rows: [...(group?.rows ?? []), { order, item }],
              criteria: parsed.shared,
            });
            continue;
          } else {
            const count = await tx.knowledgeQuestion.count({
              where: { lessonId: lesson.id, language: importLanguage },
            });
            await tx.knowledgeQuestion.create({
              data: {
                lessonId: lesson.id,
                courseId,
                language: importLanguage,
                code: await this.freeKnowledgeCode(courseId, lesson, tx),
                question: question.trim(),
                referenceAnswer: referenceAnswer.trim(),
                sortOrder: count,
              },
            });
          }
          byLesson[lesson.code] = (byLesson[lesson.code] ?? 0) + 1;
          added++;
        }
        // Validate the whole group before replacing any published question identities.
        for (const [code, group] of groups) {
          if (invalid.has(code)) continue;
          const lesson = lessonByUpperCode.get(code.toUpperCase())!;
          const existing = defaultLanguageTest(
            lesson.applicationTests,
            importLanguage,
          );
          const ordered = group.rows
            .sort((a, b) => a.order - b.order)
            .map((row) => row.item);
          const prior = existing
            ? applicationQuestions({ ...existing, id: 'legacy' })
            : [];
          if (
            existing &&
            (existing.enabled !== false || prior.length > 0) &&
            (ordered.length !== prior.length ||
              prior.some((q) => !ordered.some((next) => next.id === q.id)))
          ) {
            errors.push({
              row: group.first,
              message:
                'Supply all existing Question IDs before updating this test.',
            });
            continue;
          }
          let data: ReturnType<typeof questionTestData>;
          try {
            data = questionTestData({
              enabled: true,
              questions: ordered,
              assessmentCriteria: explicitMarking
                ? null
                : (group.criteria ?? existing?.assessmentCriteria),
            });
          } catch (error) {
            errors.push({
              row: group.first,
              message:
                error instanceof Error
                  ? error.message
                  : 'Invalid application test.',
            });
            continue;
          }
          if (existing)
            await tx.applicationTest.update({
              where: { id: existing.id },
              data,
            });
          else
            await tx.applicationTest.create({
              data: {
                ...data,
                lessonId: lesson.id,
                courseId,
                language: importLanguage,
                code: await this.freeApplicationCode(courseId, lesson, tx),
              },
            });
          added += data.questions.length;
          byLesson[code] = (byLesson[code] ?? 0) + data.questions.length;
        }
        return { added, byLesson, errors };
      },
      revision,
      spreadsheetImport,
    ).catch((error: unknown) => {
      if (!(error instanceof ImportTargetError)) throw error;
      return { added: 0, byLesson: {}, errors: error.errors };
    });
  }

  async downloadApplicationQuestions(
    courseId: string,
    lessonId: string,
    language?: string,
  ) {
    const selected = await this.understandingLanguageOf(
      courseId,
      language,
      this.prisma,
    );
    const lesson = await this.prisma.lesson.findFirstOrThrow({
      where: { courseId, id: lessonId, archivedAt: null },
      select: {
        code: true,
        course: { select: { code: true } },
        applicationTests: { where: { language: selected } },
      },
    });
    const test = lesson.applicationTests[0];
    if (!test?.enabled)
      throw new NotFoundException('Application test unavailable');
    const rows = perQuestionRows({ ...test, id: 'legacy' }).map((q, index) => [
      lesson.course.code,
      lesson.code,
      'Application',
      q.question,
      q.referenceAnswer,
      q.assessmentCriteria ?? '',
      q.id,
      index + 1,
      selected,
    ]);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.aoa_to_sheet([
        [...understandingColumns, 'Content language'],
        ...rows,
      ]),
      'Application',
    );
    return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  }

  async downloadUnderstandingTemplate(courseId: string): Promise<string> {
    const { courseCode, lessons } = await this.templateIdentifiers(courseId);
    const lines = [understandingColumns.join(',')];
    for (const lesson of lessons) {
      lines.push(
        [courseCode, lesson.code, '', '', '', '', '', '']
          .map(csvField)
          .join(','),
      );
    }
    return `\uFEFF${lines.join('\r\n')}\r\n`;
  }

  /** 供分块上传在收第一块之前就确认课程存在（避免大文件传完才发现 404）。 */
  async ensureCourseExists(courseId: string): Promise<void> {
    await this.assertCourse(courseId);
  }

  private async assertCourse(courseId: string) {
    const course = await this.prisma.commerceCourse.findUnique({
      where: { id: courseId },
      select: { id: true, archivedAt: true },
    });
    if (!course || course.archivedAt)
      throw new NotFoundException({
        code: 'COURSE_NOT_FOUND',
        message: 'Course not found.',
      });
  }

  private async understandingLanguageOf(courseId: string, language: unknown, db: Db) {
    const requested = parseOptionalLanguage(language, 'language');
    const course = await db.commerceCourse.findUniqueOrThrow({
      where: { id: courseId },
      select: { defaultContentLanguage: true, learningLanguages: true },
    });
    const languages = parseLearningLanguages(course.learningLanguages) ?? [course.defaultContentLanguage];
    if (requested && !languages.includes(requested)) {
      throw new BadRequestException({
        code: 'UNDERSTANDING_LANGUAGE_NOT_AVAILABLE',
        message: 'Choose a learning language enabled for this course.',
      });
    }
    return requested ?? course.defaultContentLanguage;
  }

  /** 过渡用：本课程里还没被占用的 A-{课时号}{序号}。 */
  private async freeApplicationCode(
    courseId: string,
    lesson: { code: string; sortOrder: number },
    db: Db = this.prisma,
  ): Promise<string> {
    const taken = new Set(
      (
        await db.applicationTest.findMany({
          where: { courseId },
          select: { code: true },
        })
      ).map((row) => row.code),
    );
    const lessonNo = lessonNumber(lesson.code, lesson.sortOrder);
    let sequence = 1;
    while (taken.has(formatApplicationCode(lessonNo, sequence))) sequence += 1;
    return formatApplicationCode(lessonNo, sequence);
  }

  /** 过渡用：本课程里还没被占用的 K-{课时号}{序号}（第一个空位）。 */
  private async freeKnowledgeCode(
    courseId: string,
    lesson: { code: string; sortOrder: number },
    db: Db = this.prisma,
  ): Promise<string> {
    const taken = new Set(
      (
        await db.knowledgeQuestion.findMany({
          where: { courseId },
          select: { code: true },
        })
      ).map((row) => row.code),
    );
    const lessonNo = lessonNumber(lesson.code, lesson.sortOrder);
    let sequence = 1;
    while (taken.has(formatKnowledgeCode(lessonNo, sequence))) sequence += 1;
    return formatKnowledgeCode(lessonNo, sequence);
  }

  private async requireExhibitOrder(courseId: string, lessonId: string, db: CourseTx) {
    const lesson = await db.lesson.findFirst({
      where: { id: lessonId, courseId, archivedAt: null },
      select: {
        exhibits: {
          orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
          select: { id: true, code: true, courseId: true, sortOrder: true },
        },
      },
    });
    if (!lesson)
      throw new NotFoundException({
        code: 'LESSON_NOT_FOUND',
        message: 'Lesson not found.',
      });
    return lesson.exhibits;
  }

  private async requireLesson(
    courseId: string,
    lessonId: string,
    db: Db = this.prisma,
  ) {
    const lesson = await db.lesson.findFirst({
      where: { id: lessonId, courseId, archivedAt: null },
      include: {
        localizations: { include: { videoSegments: { orderBy: { sortOrder: 'asc' } } } },
        learningPoints: true,
        // Same deterministic tie-breaker as course detail and version snapshots.
        exhibits: { orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }] },
        triggers: true,
      },
    });
    if (!lesson)
      throw new NotFoundException({
        code: 'LESSON_NOT_FOUND',
        message: 'Lesson not found.',
      });
    return lesson;
  }

  private async requireAsset(
    courseId: string,
    assetId: string,
    db: Db = this.prisma,
  ) {
    const asset = await db.courseMediaAsset.findFirst({
      where: { id: assetId, courseId },
    });
    if (!asset)
      throw new NotFoundException({
        code: 'MEDIA_NOT_FOUND',
        message: 'Media asset not found.',
      });
    return asset;
  }

  /** Called under the course write lock. Only positions move, never IDs, codes or media. */
  private async saveExhibitOrder(
    tx: CourseTx,
    courseId: string,
    lessonId: string,
    rows: readonly { id: string; courseId: string; sortOrder: number }[],
  ) {
    if (rows.some((row) => row.courseId !== courseId))
      throw new NotFoundException({
        code: 'EXHIBIT_NOT_FOUND',
        message: 'Exhibit not found.',
      });
    if (rows.every((row, index) => row.sortOrder === index + 1)) return;
    // One statement for the changed suffix, including large batches. Repeated
    // uploads into an already compact list do not write existing exhibits.
    const ids = rows.map((row) => row.id);
    await tx.$executeRaw`
      UPDATE "Exhibit" AS e
      SET "sortOrder" = p.ordinal::int, "updatedAt" = NOW()
      FROM unnest(${ids}::text[]) WITH ORDINALITY AS p(id, ordinal)
      WHERE e."courseId" = ${courseId} AND e."lessonId" = ${lessonId}
        AND e.id = p.id AND e."sortOrder" <> p.ordinal`;
  }

  /** 下一个展品编号：计数器只增不减；包导入带来的、已被占用的编号跳过。 */
  private async allocateExhibitCode(
    courseId: string,
    tx: CourseTx,
  ): Promise<string> {
    for (;;) {
      const code = formatExhibitCode(
        await allocate(tx, exhibitCounterKey(courseId)),
      );
      const taken = await tx.exhibit.findUnique({
        where: { courseId_code: { courseId, code } },
        select: { id: true },
      });
      if (!taken) return code;
    }
  }

  private assertExpectedKind(
    kind: MediaKind,
    expected?: 'COVER' | 'VIDEO' | 'IMAGE',
  ) {
    if (!expected) return;
    if (expected === 'VIDEO' && kind !== 'VIDEO') {
      throw new BadRequestException({
        code: 'VIDEO_REQUIRED',
        message: 'Please upload a video file.',
      });
    }
    if ((expected === 'IMAGE' || expected === 'COVER') && kind !== 'IMAGE') {
      throw new BadRequestException({
        code: 'IMAGE_REQUIRED',
        message: 'Please upload an image file.',
      });
    }
  }

  /** 读上传的 .xlsx / .csv（CSV 按 UTF-8，开头的 BOM 去掉）；读不出来 400。 */
  private readTable(
    file: { originalname: string; buffer: Buffer } | undefined,
    preserveCsvText = false,
  ): SheetTable {
    if (!file?.buffer) {
      throw new BadRequestException({
        code: 'FILE_REQUIRED',
        message: 'Upload an .xlsx or .csv file.',
      });
    }
    try {
      return readSheetTable(file.buffer, preserveCsvText);
    } catch {
      throw new BadRequestException({
        code: 'SHEET_INVALID',
        message: 'Could not read the spreadsheet.',
      });
    }
  }
}

function normalizeUnderstandingType(
  raw: string,
): 'Knowledge' | 'Application' | null {
  const key = raw.trim().toLowerCase().replace(/\s+/g, ' ');
  if (
    key === 'knowledge' ||
    key === 'knowledge test' ||
    key === '知识' ||
    key === '知识测试'
  ) {
    return 'Knowledge';
  }
  if (
    key === 'application' ||
    key === 'application test' ||
    key === '应用' ||
    key === '应用测试'
  ) {
    return 'Application';
  }
  return null;
}

function csvField(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
