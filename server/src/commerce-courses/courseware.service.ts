import {
  BadRequestException,
  ConflictException,
  GoneException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  coursewareObject,
  coursewarePath,
  coursewareText,
  inspectCourseware,
  invalidCourseware,
  validateCoursewareInputs,
  validateCoursewareManifest,
  type CoursewareManifest,
} from './courseware-package';
import { CourseStorageService } from './storage.service';
import { runCourseWrite } from './course-write';
import type { SnapshotLesson, VersionSnapshot } from './version-snapshot';
import { coursewarePreviewToken } from './courseware-preview';
import {
  lessonCourseware,
  lockCoursewareVersions,
} from './courseware-lifecycle';

const key = (version: string, path: string) => `courseware/${version}/${path}`;
const view = {
  id: true,
  coursewareId: true,
  label: true,
  status: true,
  manifest: true,
  sha256: true,
  createdAt: true,
  archivedAt: true,
  withdrawnAt: true,
} as const;

function missing() {
  return new NotFoundException({
    code: 'COURSEWARE_NOT_FOUND',
    message: 'Courseware not found.',
  });
}

function unavailableVersion(
  code: 'COURSEWARE_DELETED' | 'COURSEWARE_WITHDRAWN',
) {
  return new GoneException({
    code,
    message:
      code === 'COURSEWARE_DELETED'
        ? 'This courseware version was deleted.'
        : 'This courseware version was withdrawn.',
  });
}

function placementRows(lessons: SnapshotLesson[], portalLessonId: string) {
  const target = lessons.filter((lesson) => {
    const mapping = lessonCourseware(lesson.courseware).portalLessonId;
    return mapping
      ? mapping === portalLessonId
      : lesson.code === portalLessonId || lesson.id === portalLessonId;
  });
  if (target.length > 1) return [];
  return lessons.flatMap((lesson) =>
    (lessonCourseware(lesson.courseware).items ?? []).filter(
      (item) => item.scope === 'course' || lesson === target[0],
    ),
  );
}

@Injectable()
export class CoursewareService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: CourseStorageService,
  ) {}

  async list(published = false) {
    const versions = await this.prisma.coursewareVersion.findMany({
      where: {
        deletedAt: null,
        ...(published
          ? { status: 'PUBLISHED', archivedAt: null, withdrawnAt: null }
          : {}),
      },
      select: view,
      orderBy: [{ coursewareId: 'asc' }, { createdAt: 'desc' }],
    });
    return versions.map((version) => ({
      ...version,
      status: version.withdrawnAt ? 'WITHDRAWN' : version.status,
    }));
  }

  async previewLink(id: string) {
    const version = await this.prisma.coursewareVersion.findUnique({
      where: { id, deletedAt: null },
      select: { manifest: true },
    });
    if (!version) throw missing();
    const manifest = version.manifest as unknown as CoursewareManifest;
    const path = manifest.entry.split('/').map(encodeURIComponent).join('/');
    return {
      url: `/api/courseware-preview/${coursewarePreviewToken(id)}/${path}`,
    };
  }

  async upload(
    file: { originalname: string; buffer: Buffer },
    body: Record<string, unknown>,
  ) {
    const enteredId = coursewareText(body.coursewareId, 64);
    const label = coursewareText(body.label, 40);
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(enteredId)) {
      invalidCourseware(
        'Use letters and digits in the courseware ID, with hyphens between words.',
      );
    }
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(label)) {
      invalidCourseware(
        'Start the version label with a letter or digit. Use only letters, digits, dots, underscores and hyphens.',
      );
    }
    const coursewareId = enteredId.toLowerCase();
    const data = await inspectCourseware(
      file.originalname,
      file.buffer,
      body.manifest ? coursewareText(body.manifest, 32768) : undefined,
    );
    const id = randomUUID();
    const written: string[] = [];
    try {
      for (const [path, bytes] of data.contents) {
        written.push(key(id, path));
        await this.storage.putMedia(key(id, path), bytes);
      }
      return await this.prisma.coursewareVersion.create({
        data: {
          id,
          label,
          courseware: {
            connectOrCreate: {
              where: { id: coursewareId },
              create: { id: coursewareId },
            },
          },
          manifest: data.manifest as unknown as Prisma.InputJsonValue,
          files: data.files,
          sha256: data.sha256,
        },
        select: view,
      });
    } catch (error) {
      await Promise.allSettled(
        written.map((path) => this.storage.removeMedia(path)),
      );
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException({
          code: 'COURSEWARE_VERSION_EXISTS',
          message: 'This version already exists. Use a new version label.',
        });
      }
      throw error;
    }
  }

  async updateManifest(id: string, value: unknown) {
    const version = await this.prisma.coursewareVersion.findUnique({
      where: { id },
    });
    if (!version) throw missing();
    const manifest = validateCoursewareManifest(
      value,
      version.files as Record<string, string>,
    );
    const result = await this.prisma.coursewareVersion.updateMany({
      where: { id, status: 'DRAFT', deletedAt: null },
      data: { manifest: manifest as unknown as Prisma.InputJsonValue },
    });
    if (!result.count)
      throw new ConflictException(
        'Create a new draft to change a released version.',
      );
    return { ok: true };
  }

  transition(
    id: string,
    action: 'publish' | 'withdraw' | 'archive' | 'unarchive' | 'delete',
  ) {
    return this.prisma.$transaction(async (tx) => {
      const [version] = await lockCoursewareVersions(tx, [id], true);
      if (!version || version.deletedAt) throw missing();
      const published = version.status === 'PUBLISHED';
      const now = new Date();
      let data: Prisma.CoursewareVersionUpdateInput;
      if (
        action === 'delete' ||
        (action === 'withdraw' &&
          published &&
          !version.withdrawnAt &&
          !version.archivedAt)
      ) {
        const usages = await this.references(tx, id);
        const blocked =
          action === 'delete'
            ? usages.drafts.length > 0 || usages.live.length > 0
            : usages.live.some((usage) => usage.liveStatus === 'ONLINE');
        if (blocked) {
          throw new ConflictException({
            code: 'COURSEWARE_IN_USE',
            message:
              action === 'delete'
                ? 'Replace or remove all course references before deleting this version.'
                : 'Replace or remove references in online courses before withdrawing this version.',
            details: usages,
          });
        }
        data = action === 'delete' ? { deletedAt: now } : { withdrawnAt: now };
      } else if (
        action === 'publish' &&
        !version.archivedAt &&
        (!published || version.withdrawnAt)
      ) {
        data = { status: 'PUBLISHED', withdrawnAt: null };
      } else if (action === 'archive' && published && !version.archivedAt) {
        data = { archivedAt: now };
      } else if (action === 'unarchive' && version.archivedAt) {
        data = { archivedAt: null };
      } else {
        throw new ConflictException(
          'Courseware status changed. Reload the list.',
        );
      }
      await tx.coursewareVersion.update({ where: { id }, data });
      return { ok: true };
    });
  }

  async draft(courseId: string, lessonId: string) {
    const lesson = await this.prisma.lesson.findFirst({
      where: { id: lessonId, courseId, archivedAt: null },
      select: { courseware: true },
    });
    if (!lesson) throw missing();
    const draft = lessonCourseware(lesson.courseware);
    const versions = await this.prisma.coursewareVersion.findMany({
      where: { id: { in: (draft.items ?? []).map((item) => item.versionId) } },
      select: {
        id: true,
        label: true,
        manifest: true,
        deletedAt: true,
        withdrawnAt: true,
        archivedAt: true,
      },
    });
    return {
      ...draft,
      versions: versions.map(
        ({ id, label, manifest, deletedAt, withdrawnAt, archivedAt }) => ({
          id,
          label,
          title: (manifest as unknown as CoursewareManifest).title,
          status: deletedAt
            ? 'DELETED'
            : withdrawnAt
              ? 'WITHDRAWN'
              : archivedAt
                ? 'ARCHIVED'
                : 'PUBLISHED',
        }),
      ),
    };
  }

  setDraft(courseId: string, lessonId: string, value: unknown) {
    const body = coursewareObject(value);
    const portalLessonId = coursewareText(body.portalLessonId ?? '', 160);
    if (!Array.isArray(body.items) || body.items.length > 12)
      invalidCourseware('A lesson supports up to 12 courseware references.');
    const values: unknown[] = body.items;
    const rows = values.map(
      (value): Record<string, unknown> & { versionId: string } => {
        const row = coursewareObject(value);
        return { ...row, versionId: coursewareText(row.versionId, 64) };
      },
    );
    return runCourseWrite(this.prisma, courseId, async (tx) => {
      const lessons = await tx.lesson.findMany({
        where: { courseId, archivedAt: null },
        select: { id: true, code: true, courseware: true },
      });
      const lesson = lessons.find((candidate) => candidate.id === lessonId);
      if (!lesson) throw missing();
      if (
        portalLessonId &&
        lessons.some(
          (other) =>
            other.id !== lessonId &&
            ((lessonCourseware(other.courseware).portalLessonId ??
              other.code) === portalLessonId ||
              other.id === portalLessonId),
        )
      )
        invalidCourseware('This Portal lesson ID is already mapped.');
      const previous = lessonCourseware(lesson.courseware).items ?? [];
      const items = [];
      const ids = new Set<string>();
      const requestedIds = rows.map((row) => row.versionId);
      await lockCoursewareVersions(tx, requestedIds);
      const versions = await tx.coursewareVersion.findMany({
        where: {
          id: { in: requestedIds },
          status: 'PUBLISHED',
          withdrawnAt: null,
          deletedAt: null,
        },
        select: view,
      });
      for (const row of rows) {
        const { versionId } = row;
        const version = versions.find(
          (candidate) => candidate.id === versionId,
        );
        const existing = previous.find(
          (candidate) =>
            candidate.id === row.id && candidate.versionId === versionId,
        );
        if (!version || (version.archivedAt && !existing)) {
          invalidCourseware('Select a published courseware version.');
        }
        const id = existing?.id ?? randomUUID();
        if (ids.has(id)) invalidCourseware('Duplicate courseware reference.');
        ids.add(id);
        const manifest = version.manifest as unknown as CoursewareManifest;
        items.push({
          id,
          versionId,
          scope: row.scope === 'course' ? 'course' : 'lesson',
          ...(row.position === 'before' ? { position: 'before' } : {}),
          recommend: row.recommend === true,
          guide: coursewareText(row.guide ?? '', 1000),
          inputs: validateCoursewareInputs(manifest, row.inputs ?? {}),
        });
      }
      const courseware = {
        ...(portalLessonId ? { portalLessonId } : {}),
        ...(items.length ? { items } : {}),
      };
      await tx.lesson.update({ where: { id: lessonId }, data: { courseware } });
      return courseware;
    });
  }

  usages(id: string) {
    return this.references(this.prisma, id);
  }

  private async references(db: Prisma.TransactionClient, id: string) {
    const drafts = await db.lesson.findMany({
      where: {
        archivedAt: null,
        course: { archivedAt: null },
        courseware: { path: ['items'], array_contains: [{ versionId: id }] },
      },
      select: { courseId: true, id: true, code: true },
    });
    const live = await db.$queryRaw<
      { courseId: string; id: string; code: string; liveStatus: string }[]
    >`
      SELECT c.id AS "courseId", lesson.value->>'id' AS id, lesson.value->>'code' AS code, c."liveStatus"::text AS "liveStatus"
      FROM "CommerceCourse" c
      JOIN "CourseVersion" v ON v.id = c."liveVersionId"
      CROSS JOIN LATERAL jsonb_array_elements(v."snapshotData"->'course'->'lessons') AS lesson
      WHERE c."archivedAt" IS NULL
        AND lesson.value->'courseware'->'items' @> jsonb_build_array(jsonb_build_object('versionId', ${id}::text))
    `;
    const courseIds = [
      ...new Set([...drafts, ...live].map((row) => row.courseId)),
    ];
    const courses = courseIds.length
      ? await db.commerceCourse.findMany({
          where: { id: { in: courseIds } },
          select: {
            id: true,
            code: true,
            defaultContentLanguage: true,
            localizations: { select: { title: true, language: true } },
          },
        })
      : [];
    const withTitle = <T extends { courseId: string }>(row: T) => {
      const course = courses.find((item) => item.id === row.courseId);
      const title = course?.localizations.find(
        (entry) => entry.language === course.defaultContentLanguage,
      )?.title;
      return { ...row, courseTitle: title || course?.code || row.courseId };
    };
    return { drafts: drafts.map(withTitle), live: live.map(withTitle) };
  }

  private async release(slug: string, enrolledId?: string, releaseId?: string) {
    const course = await this.prisma.commerceCourse.findUnique({
      where: { slug },
      select: {
        id: true,
        liveVersionId: true,
        liveStatus: true,
        archivedAt: true,
      },
    });
    if (
      !course ||
      (enrolledId !== undefined && course.id !== enrolledId) ||
      (course.liveStatus !== 'ONLINE' &&
        !(course.liveStatus === 'HIDDEN' && course.id === enrolledId)) ||
      !course.liveVersionId ||
      course.archivedAt
    )
      return null;
    const version = await this.prisma.courseVersion.findFirst({
      where: { id: releaseId ?? course.liveVersionId, courseId: course.id },
      select: { id: true, snapshotData: true },
    });
    return version
      ? {
          releaseId: version.id,
          snapshot: version.snapshotData as unknown as VersionSnapshot,
        }
      : null;
  }

  async published(slug: string, lessonId: string, enrolledId?: string) {
    const release = await this.release(slug, enrolledId);
    if (!release) return [];
    const items = placementRows(release.snapshot.course.lessons, lessonId);
    const versions = await this.prisma.coursewareVersion.findMany({
      where: {
        id: { in: items.map((item) => item.versionId) },
        status: 'PUBLISHED',
        withdrawnAt: null,
        deletedAt: null,
      },
      select: view,
    });
    return items.flatMap((item) => {
      const version = versions.find(
        (candidate) => candidate.id === item.versionId,
      );
      return version
        ? [
            {
              ...item,
              releaseId: release.releaseId,
              coursewareId: version.coursewareId,
              label: version.label,
              manifest: version.manifest,
            },
          ]
        : [];
    });
  }

  async publishedFile(
    slug: string,
    lessonId: string,
    releaseId: string,
    referenceId: string,
    path: string,
    enrolledId?: string,
  ) {
    const id = await this.publishedVersionId(
      slug,
      lessonId,
      releaseId,
      referenceId,
      enrolledId,
    );
    return this.file(id, path, true);
  }

  async availability(
    slug: string,
    lessonId: string,
    releaseId: string,
    referenceId: string,
    enrolledId?: string,
  ) {
    const id = await this.publishedVersionId(
      slug,
      lessonId,
      releaseId,
      referenceId,
      enrolledId,
    );
    await this.availableVersion(id, true);
    return { available: true };
  }

  private async publishedVersionId(
    slug: string,
    lessonId: string,
    releaseId: string,
    referenceId: string,
    enrolledId?: string,
  ) {
    const release = await this.release(slug, enrolledId, releaseId);
    const item =
      release &&
      placementRows(release.snapshot.course.lessons, lessonId).find(
        (entry) => entry.id === referenceId,
      );
    if (!item) throw missing();
    return item.versionId;
  }

  async file(versionId: string, path: string, published = false) {
    if (!coursewarePath(path))
      throw new BadRequestException('Invalid courseware file path.');
    const version = await this.availableVersion(versionId, published);
    const files = version.files as Record<string, string>;
    if (!Object.hasOwn(files, path)) throw missing();
    return {
      type: files[path],
      bytes: await this.storage.getMedia(key(versionId, path)),
    };
  }

  private async availableVersion(versionId: string, published: boolean) {
    const version = await this.prisma.coursewareVersion.findUnique({
      where: { id: versionId },
      select: { files: true, status: true, deletedAt: true, withdrawnAt: true },
    });
    if (!version || (published && version.status !== 'PUBLISHED'))
      throw missing();
    if (version.deletedAt) throw unavailableVersion('COURSEWARE_DELETED');
    if (published && version.withdrawnAt)
      throw unavailableVersion('COURSEWARE_WITHDRAWN');
    return version;
  }
}
