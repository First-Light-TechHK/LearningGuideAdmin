import { professorCredit } from './course-credits';
import { snapshotAssetIds } from './content-hash';
import { courseImage, imageSources, mapImageSources } from './inline-images';
import { invalidPackageImage, packageImageDigest } from './package-images';
import JSZip from 'jszip';
import type { PrismaService } from '../prisma/prisma.service';
import { CourseStorageService } from './storage.service';
import {
  buildCourseSnapshot,
  packageMediaPath,
  type CourseAggregate,
} from './snapshot';
import {
  PACKAGE_FORMAT,
  packageFormatVersion,
  type PackageCourse,
  type PackageExhibit,
  type PackageLesson,
  type PackageLessonLocalization,
  type PackageManifest,
  type PackageReading,
} from './contracts/manifest';
import { defaultLanguageRows, defaultLanguageTest } from './lesson-tests';
import type { SnapshotUnderstanding, VersionSnapshot } from './version-snapshot';

type AggregateLesson = CourseAggregate['lessons'][number];
/** Present storage failures without exposing object keys or bucket details. */
function packageUnderstanding(understanding: SnapshotUnderstanding): Pick<PackageLesson, 'knowledgeTest' | 'applicationTest'> {
  const questions = understanding.questions.filter(question => question.enabled)
    .map(({ code, question, referenceAnswer }) => ({ code, question, referenceAnswer: referenceAnswer ?? undefined }));
  const applicationTest = understanding.applicationTest
    ? {
        ...understanding.applicationTest,
        referenceAnswer:
          understanding.applicationTest.referenceAnswer ?? undefined,
      }
    : undefined;
  return {
    knowledgeTest: { enabled: questions.length > 0, questions },
    applicationTest,
  };
}

export async function readExportMedia(
  storage: CourseStorageService,
  key: string,
  packagePath: string,
): Promise<Buffer> {
  try {
    return await storage.getMedia(key);
  } catch (error) {
    const e = error as { code?: string; name?: string } | null;
    if (
      e?.code === 'ENOENT' ||
      e?.code === 'NoSuchKey' ||
      e?.name === 'NoSuchKey'
    ) {
      throw new Error(
        `Export failed: media object is missing for ${packagePath}. Restore it from a verified backup and retry.`,
      );
    }
    throw new Error(
      'Export failed: media storage unavailable. Check the Sandbox storage configuration and retry.',
    );
  }
}

/** Package-local URLs must survive a new course UUID and a different media store. */
async function packTextImages(
  prisma: PrismaService,
  storage: CourseStorageService,
  courseId: string,
  course: PackageCourse,
  zip: JSZip,
  checksums: string[],
) {
  const texts = course.lessons.flatMap(lesson =>
    Object.values(lesson.localized).flatMap(loc => loc.text ? [loc.text] : []),
  );
  const ids = new Set<string>();
  for (const text of texts) {
    for (const { src } of imageSources(text.html)) {
      const image = courseImage(src);
      if (image?.owner === courseId) ids.add(image.id);
      else if (invalidPackageImage(src) || packageImageDigest(src)) {
        throw new Error('Export failed: invalid course image reference.');
      }
    }
  }
  if (!ids.size) return;

  const assets = await prisma.courseMediaAsset.findMany({
    where: { courseId, id: { in: [...ids] }, kind: 'IMAGE', brokenAt: null },
    select: { id: true, extension: true, storageKey: true, checksum: true },
  });
  const byId = new Map(assets.map(asset => [asset.id, asset]));
  const paths = new Map<string, string>();
  for (const id of ids) {
    const asset = byId.get(id);
    if (!asset) throw new Error('Export failed: lesson image is missing.');
    const bytes = await readExportMedia(storage, asset.storageKey, 'lesson image');
    const digest = CourseStorageService.sha256(bytes);
    const extension = asset.extension.toLowerCase().replace(/^jpeg$/, 'jpg');
    const path = 'media/inline/' + digest + '.' + extension;
    if (!bytes.length || !packageImageDigest(path) || (asset.checksum && asset.checksum !== digest)) {
      throw new Error('Export failed: lesson image is invalid.');
    }
    if (!zip.file(path)) {
      zip.file(path, bytes);
      checksums.push(digest + '  ' + path);
    }
    paths.set(id, path);
  }
  for (const text of texts) {
    text.html = mapImageSources(text.html, src => {
      const image = courseImage(src);
      return image ? paths.get(image.id)! : src;
    });
  }
}

/** 草稿读出来的聚合：测试按语言存，落成包之前先取默认内容语言的那一份。 */
type DraftAggregate = Omit<CourseAggregate, 'lessons'> & {
  lessons: Array<
    Omit<AggregateLesson, 'applicationTest' | 'questions'> & {
      questions: Array<
        AggregateLesson['questions'][number] & { language: string; enabled: boolean }
      >;
      applicationTests: Array<
        NonNullable<AggregateLesson['applicationTest']> & { language: string }
      >;
    }
  >;
};

/**
 * 从课程聚合生成 .lgcourse.zip（导出）。见设计文档 §4/§5.6。
 * 返回 zip 字节；调用方负责存储与下载令牌。
 */
export async function buildCoursePackage(
  prisma: PrismaService,
  storage: CourseStorageService,
  courseId: string,
  sourceVersion: string,
): Promise<Buffer> {
  const draft = (await prisma.commerceCourse.findUnique({
    where: { id: courseId },
    include: {
      category: true,
      cover: true,
      localizations: true,
      trialRows: true,
      plans: { where: { active: true }, orderBy: { sortOrder: 'asc' } },
      lessons: {
        // PRD §22：被移除的课时在下一次 Publish 后才从网站消失；草稿包也不能把它们带回目标环境。
        where: { archivedAt: null },
        orderBy: { sortOrder: 'asc' },
        include: {
          localizations: { include: { video: true, videoSegments: { include: { asset: true }, orderBy: { sortOrder: 'asc' } } } },
          exhibits: {
            include: { media: true, thumbnail: true },
            orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
          },
          readings: { orderBy: { sortOrder: 'asc' } },
          questions: { orderBy: { sortOrder: 'asc' } },
          applicationTests: true,
          learningPoints: { orderBy: { sortOrder: 'asc' } },
          triggers: true,
        },
      },
    },
  })) as unknown as DraftAggregate | null;
  if (!draft) throw new Error('Course not found');
  // Preserve the established default fields and carry other languages as an optional map.
  const agg: CourseAggregate = {
    ...draft,
    lessons: draft.lessons.map((lesson) => ({
      ...lesson,
      understandingByLanguage: Object.fromEntries(((draft.learningLanguages as string[]) ?? [])
        .filter(language => language !== draft.defaultContentLanguage).flatMap(language => {
          const understanding = {
            questions: defaultLanguageRows(lesson.questions, language),
            applicationTest: defaultLanguageTest(lesson.applicationTests, language),
          };
          return understanding.questions.length || understanding.applicationTest
            ? [[language, packageUnderstanding(understanding)]] : [];
        })),
      questions: defaultLanguageRows(
        lesson.questions,
        draft.defaultContentLanguage,
      ),
      applicationTest: defaultLanguageTest(
        lesson.applicationTests,
        draft.defaultContentLanguage,
      ),
    })),
  };

  const { course, media } = buildCourseSnapshot(agg);
  const zip = new JSZip();
  const checksums: string[] = [];

  for (const ref of media) {
    if (!ref.storageKey) continue;
    try {
      const bytes = await storage.getMedia(ref.storageKey);
      zip.file(ref.path, bytes);
      checksums.push(`${CourseStorageService.sha256(bytes)}  ${ref.path}`);
    } catch {
      // 媒体缺失时导出失败（不允许坏包），这里抛错由上层处理
      throw new Error(`Export failed: media missing for ${ref.path}`);
    }
  }

  await packTextImages(prisma, storage, courseId, course, zip, checksums);
  const manifest: PackageManifest = {
    format: PACKAGE_FORMAT,
    formatVersion: packageFormatVersion(course),
    packageId: `pkg_${courseId}_${Date.now().toString(36)}`,
    exportedAt: new Date().toISOString(),
    source: { courseCode: course.code, sourceVersion },
    incomplete: false,
    course,
  };
  zip.file('manifest.json', JSON.stringify(manifest, null, 2));
  if (checksums.length) zip.file('checksums.sha256', checksums.join('\n'));

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

/**
 * P1b：从线上版本快照导出课程包（PRD §16）。
 * 只导出 Live 行；内容来自不可变快照，试看/价格读取本环境当前值。
 */
export async function buildCoursePackageFromSnapshot(
  prisma: PrismaService,
  storage: CourseStorageService,
  courseId: string,
  options: { versionId: string; environment: string },
): Promise<{ bytes: Buffer; fileName: string; versionLabel: string }> {
  const [course, version] = await Promise.all([
    prisma.commerceCourse.findUnique({
      where: { id: courseId },
      include: {
        category: true,
        plans: { where: { active: true }, orderBy: { sortOrder: 'asc' } },
        trialRows: true,
      },
    }),
    prisma.courseVersion.findUnique({ where: { id: options.versionId } }),
  ]);
  if (!course) throw new Error('Course not found');
  if (!version || version.courseId !== courseId)
    throw new Error('Live version not found');

  const snapshot = version.snapshotData as unknown as VersionSnapshot;
  const assetIds = snapshotAssetIds(snapshot, courseId);
  const assets = assetIds.length
    ? await prisma.courseMediaAsset.findMany({ where: { id: { in: assetIds }, courseId } })
    : [];
  const assetById = new Map(assets.map((asset) => [asset.id, asset]));

  const zip = new JSZip();
  const checksums: string[] = [];
  const addMedia = async (
    path: string,
    assetId: string | null | undefined,
  ): Promise<string | undefined> => {
    if (!assetId) return undefined;
    const asset = assetById.get(assetId);
    if (!asset) throw new Error(`Export failed: media missing for ${path}`);
    const bytes = await readExportMedia(storage, asset.storageKey, path);
    zip.file(path, bytes);
    checksums.push(`${CourseStorageService.sha256(bytes)}  ${path}`);
    return path;
  };

  const cover = snapshot.course.coverAssetId
    ? await addMedia(
        packageMediaPath.cover(
          assetById.get(snapshot.course.coverAssetId)?.extension ?? 'bin',
        ),
        snapshot.course.coverAssetId,
      )
    : undefined;

  const lessons: PackageLesson[] = await Promise.all(
    [...snapshot.course.lessons]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map(async (lesson) => {
        const localized: Record<string, PackageLessonLocalization> = {};
        for (const loc of lesson.localizations) {
          const lps = lesson.learningPoints
            .filter((lp) => lp.language === loc.language)
            .sort((a, b) => a.sortOrder - b.sortOrder);
          const firstSegment = loc.videoSegments?.[0];
          const video = !firstSegment && loc.videoAssetId
            ? {
                file: (await addMedia(
                  packageMediaPath.video(
                    lesson.code,
                    loc.language,
                    assetById.get(loc.videoAssetId)?.extension ?? 'bin',
                  ),
                  loc.videoAssetId,
                )) as string,
                durationSeconds: loc.videoDurationSeconds ?? undefined,
                learningPoints: lps
                  .filter((lp) => lp.source === 'VIDEO')
                  .map((lp) => ({
                    code: lp.code,
                    timeSeconds: lp.timeSeconds ?? 0,
                    title: lp.title,
                  })),
                exhibitTriggers: lesson.triggers
                  .filter(
                    (trigger) =>
                      trigger.language === loc.language &&
                      trigger.exhibitCode !== null &&
                      trigger.timeSeconds !== null,
                  )
                  .map((trigger) => ({
                    timeSeconds: trigger.timeSeconds as number,
                    endTimeSeconds: trigger.endTimeSeconds ?? undefined,
                    exhibitRef: trigger.exhibitCode as string,
                  })),
              }
            : null;
          localized[loc.language] = {
            title: loc.title,
            description: loc.description ?? undefined,
            video,
            ...(firstSegment ? {
              videoSegments: await Promise.all(loc.videoSegments!.map(async ({ id, assetId, durationSeconds }, index) => ({
                id,
                file: (await addMedia(
                  packageMediaPath.segment(lesson.code, loc.language, index, assetById.get(assetId)?.extension ?? 'bin'),
                  assetId,
                ))!,
                durationSeconds: durationSeconds ?? undefined,
              }))),
              videoLearningPoints: lps.filter((point) => point.source === 'VIDEO').map((point) => ({
                code: point.code, title: point.title, timeSeconds: point.timeSeconds ?? 0,
                segmentId: point.videoSegmentId ?? firstSegment.id,
              })),
              videoExhibitTriggers: lesson.triggers.flatMap((trigger) =>
                trigger.language === loc.language && trigger.timeSeconds !== null && trigger.exhibitCode ? [{
                  exhibitRef: trigger.exhibitCode, timeSeconds: trigger.timeSeconds, endTimeSeconds: trigger.endTimeSeconds ?? undefined,
                  segmentId: trigger.videoSegmentId ?? firstSegment.id,
                }] : [],
              ),
            } : {}),
            text: loc.textHtml
              ? {
                  html: loc.textHtml,
                  learningPoints: lps
                    .filter((lp) => lp.source === 'TEXT')
                    .map((lp) => ({ code: lp.code, heading: lp.title })),
                }
              : null,
          };
        }

        const exhibits: PackageExhibit[] = lesson.exhibits.map((exhibit) => ({
          code: exhibit.code,
          type: exhibit.type as PackageExhibit['type'],
          file: exhibit.mediaAssetId ? undefined : undefined,
          thumbnail: undefined,
          source: exhibit.sourceText ?? undefined,
          localized: (exhibit.localized as PackageExhibit['localized']) ?? {},
        }));

        return {
          code: lesson.code,
          order: lesson.sortOrder,
          localized,
          exhibits,
          recommendedReading: groupReadings(lesson.readings),
          ...(lesson.understandingByLanguage ? {
            understandingByLanguage: Object.fromEntries(Object.entries(lesson.understandingByLanguage)
              .map(([language, understanding]) => [language, packageUnderstanding(understanding)])),
          } : {}),
          knowledgeTest: {
            enabled: lesson.questions.length > 0,
            questions: lesson.questions
              .sort((a, b) => a.sortOrder - b.sortOrder)
              .map((question) => ({
                code: question.code,
                question: question.question,
                referenceAnswer: question.referenceAnswer ?? undefined,
              })),
          },
          applicationTest: lesson.applicationTest
            ? {
                ...(lesson.applicationTest.questions != null ? { questions: lesson.applicationTest.questions } : {}),
                enabled: lesson.applicationTest.enabled,
                scenario: lesson.applicationTest.scenario,
                assessmentCriteria: lesson.applicationTest.assessmentCriteria,
                referenceAnswer:
                  lesson.applicationTest.referenceAnswer ?? undefined,
              }
            : undefined,
        };
      }),
  );

  // 展品媒体是异步读取的；上面 map 里先占位，这里统一补齐。
  const pkgLessonByCode = new Map(
    lessons.map((lesson) => [lesson.code, lesson]),
  );
  for (const lesson of snapshot.course.lessons) {
    const pkgLesson = pkgLessonByCode.get(lesson.code);
    if (!pkgLesson) continue;
    for (const [exhibitIndex, exhibit] of lesson.exhibits.entries()) {
      const pkgExhibit = pkgLesson.exhibits?.[exhibitIndex];
      if (!pkgExhibit) continue;
      pkgExhibit.file = await addMedia(
        packageMediaPath.exhibit(
          lesson.code,
          exhibit.code,
          assetById.get(exhibit.mediaAssetId ?? '')?.extension ?? 'bin',
        ),
        exhibit.mediaAssetId,
      );
      pkgExhibit.thumbnail = await addMedia(
        packageMediaPath.exhibitThumb(
          lesson.code,
          exhibit.code,
          assetById.get(exhibit.thumbnailAssetId ?? '')?.extension ?? 'bin',
        ),
        exhibit.thumbnailAssetId,
      );
    }
  }

  const lessonCodes = new Set(lessons.map((lesson) => lesson.code));
  const codeByLessonId = new Map(
    snapshot.course.lessons.map((lesson) => [lesson.id, lesson.code]),
  );
  // 课程包里的 Trial 截止点必须用稳定的 LP code，而不是本环境数据库 ID。
  const cutoffIds = [
    ...new Set(
      course.trialRows
        .flatMap((row) => [
          row.textCutoffLearningPointId,
          ...Object.values(
            (row.textCutoffByLanguage as Record<
              string,
              string | null
            > | null) ?? {},
          ),
        ])
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  const cutoffRows = cutoffIds.length
    ? await prisma.learningPoint.findMany({
        where: { id: { in: cutoffIds } },
        select: { id: true, code: true },
      })
    : [];
  const lpCodeById = new Map(cutoffRows.map((row) => [row.id, row.code]));
  const trial = {
    enabled: course.trialEnabled,
    lessons: course.trialRows
      .map((row) => ({
        lessonRef: codeByLessonId.get(row.lessonId) ?? '',
        videoCutoffSeconds: row.videoCutoffSeconds,
        textCutoffLearningPoint: row.textCutoffLearningPointId
          ? (lpCodeById.get(row.textCutoffLearningPointId) ?? null)
          : null,
        ...(row.videoCutoffByLanguage &&
        typeof row.videoCutoffByLanguage === 'object'
          ? {
              videoCutoffByLanguage: row.videoCutoffByLanguage as Record<
                string,
                number | null
              >,
            }
          : {}),
        ...((row.textCutoffByLanguage as Record<string, string | null> | null)
          ? {
              textCutoffByLanguage: Object.fromEntries(
                Object.entries(
                  row.textCutoffByLanguage as Record<string, string | null>,
                ).map(([language, id]) => [
                  language,
                  id ? (lpCodeById.get(id) ?? null) : null,
                ]),
              ),
            }
          : {}),
        status: row.status,
      }))
      .filter((row) => lessonCodes.has(row.lessonRef)),
  };

  const courseLocalized: PackageCourse['localized'] = {};
  for (const loc of snapshot.course.localizations) {
    courseLocalized[loc.language] = {
      title: loc.title,
      licensor: loc.licensor?.trim() || undefined,
      ...professorCredit(loc.professorName),
      shortDescription: loc.shortDescription ?? undefined,
      overview: loc.overview ?? undefined,
      whatYouLearn: (loc.whatYouLearn as string[] | null) ?? [],
      provides: (loc.provides as unknown[] | null) ?? [],
    };
  }

  const pkgCourse: PackageCourse = {
    code: snapshot.course.code,
    slug: snapshot.course.slug,
    category: course.category?.name ?? course.legacyCategory ?? 'Uncategorized',
    learningMode: snapshot.course.learningMode as PackageCourse['learningMode'],
    learningLanguages: snapshot.course.learningLanguages,
    defaultContentLanguage: snapshot.course.defaultContentLanguage,
    cover,
    localized: courseLocalized,
    lessons,
    trial,
    pricing: course.plans.map((plan) => ({
      name: plan.name,
      termMonths: plan.termMonths,
      amountMinor: plan.amountMinor,
      currency: plan.currency,
      lookupKey:
        plan.stripeLookupKey ?? `${snapshot.course.code}_${plan.termMonths}m`,
    })),
  };

  await packTextImages(prisma, storage, courseId, pkgCourse, zip, checksums);
  const manifest: PackageManifest = {
    format: PACKAGE_FORMAT,
    formatVersion: packageFormatVersion(pkgCourse),
    packageId: `pkg_${courseId}_${Date.now().toString(36)}`,
    exportedAt: new Date().toISOString(),
    source: {
      environment: options.environment,
      courseCode: snapshot.course.code,
      sourceVersion: version.versionLabel,
    },
    incomplete: false,
    course: pkgCourse,
  };
  zip.file('manifest.json', JSON.stringify(manifest, null, 2));
  if (checksums.length) zip.file('checksums.sha256', checksums.join('\n'));

  return {
    bytes: await zip.generateAsync({
      type: 'nodebuffer',
      compression: 'DEFLATE',
    }),
    fileName: `${snapshot.course.code}_${version.versionLabel}.zip`,
    versionLabel: version.versionLabel,
  };
}

function groupReadings(
  readings: Array<{
    language: string;
    type: string;
    title: string;
    author: string | null;
    whyRecommended: string | null;
    sortOrder: number;
  }>,
): Record<string, PackageReading[]> {
  const grouped: Record<string, PackageReading[]> = {};
  for (const reading of [...readings].sort(
    (a, b) => a.sortOrder - b.sortOrder,
  )) {
    (grouped[reading.language] ??= []).push({
      type: reading.type as PackageReading['type'],
      title: reading.title,
      author: reading.author ?? undefined,
      why: reading.whyRecommended ?? undefined,
    });
  }
  return grouped;
}
