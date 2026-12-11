import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { FilesService } from '../files/files.service';
import {
  prepareKnowledgeImage,
  MAX_IMAGE_UPLOAD_BYTES,
} from '../files/knowledge-image';
import { IndexingService } from '../knowledge/indexing.service';
import { PrismaService } from '../prisma/prisma.service';
import { lockCourseRow } from '../prisma/course-lock';
import { AI_CHAT } from '../common/tutor-running-solution';
import {
  TEACHING_PACKAGE_COMPILER,
  type TeachingPackageCompiler,
} from '../ks/contract/teaching-package-compiler';
import {
  referenceContentIdentity,
  teachingReferenceCatalogue,
  wikiTeachingReferenceIds,
} from '../ks/contract/teaching-references';
import { expandReferenceCard } from './reference-card-content';
import {
  mergeApprovedCards,
  teachingPackageBase,
} from './teaching-card-publication';
import { AI_CONFIG_COPY_FIELDS } from './releases.service';
import {
  canonical,
  contentOf,
  fileSummary,
  invalid,
  makeMapping,
  pack,
  PACKAGE_BYTES,
  published,
  rebuild,
  reverseMapping,
  sha256,
  translate,
  unpack,
  type Content,
  type Manifest,
  type Transfer,
} from './release-package';

const binding = {
  externalId: true,
  retiredSource: true,
  commerceCourse: { select: { id: true, code: true, archivedAt: true } },
} as const;

function sourceCode(row: {
  commerceCourse?: { code: string } | null;
  retiredSource?: Prisma.JsonValue;
}) {
  const retired = row.retiredSource;
  return (
    row.commerceCourse?.code ??
    (retired &&
    typeof retired === 'object' &&
    !Array.isArray(retired) &&
    typeof retired.code === 'string'
      ? retired.code
      : null)
  );
}

function sameReleaseOrigin(
  row: { externalId: string | null; commerceCourse?: { code: string } | null },
  courseId: string,
  origin: Manifest['origin'],
) {
  return (
    row.externalId === origin.externalId &&
    ((row.commerceCourse?.code ?? null) === origin.commerceCode ||
      (origin.commerceCode === null && origin.courseId === courseId))
  );
}

function draftPayload(row: Prisma.JsonObject): Prisma.JsonObject {
  const value = row.approvedPayload;
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value
    : {};
}

@Injectable()
export class ReleasePackagesService {
  constructor(
    private readonly db: PrismaService,
    private readonly files: FilesService,
    private readonly indexing: IndexingService,
    @Inject(TEACHING_PACKAGE_COMPILER)
    private readonly compile: TeachingPackageCompiler,
  ) {}

  async download(id: string, actorEmployeeId?: string) {
    const r = await this.db.release.findUnique({
      where: { id },
      include: { course: { select: binding } },
    });
    if (!r) throw new NotFoundException('版本不存在');
    const snapshot = r.snapshotData as Prisma.JsonObject;
    const legacy = !snapshot.editor;
    const content = contentOf(
      legacy
        ? {
            editor: {
              version: 1,
              cards: [],
              pages: (Array.isArray(snapshot.pages) ? snapshot.pages : []).map(
                (value, index) => {
                  if (
                    !value ||
                    typeof value !== 'object' ||
                    Array.isArray(value)
                  )
                    invalid('历史版本的页面无效');
                  return {
                    id:
                      value.id ??
                      'page-' + sha256(r.id + ':' + index).slice(0, 32),
                    title: value.title ?? '',
                    contentMd: value.contentMd ?? '',
                    sectionTags: value.sectionTags ?? null,
                    sortOrder: index,
                    syncState: 'SYNCED',
                  };
                },
              ),
            },
          }
        : snapshot,
    );
    content.editor.cards = content.editor.cards.map((card) => ({
      ...card,
      draft: expandReferenceCard(card.draft, card.id),
      approved: expandReferenceCard(card.approved, card.id),
    }));
    if (!legacy && canonical(published(content)) !== canonical(snapshot.pages))
      invalid('发布页面与编辑快照不一致');
    if (!legacy && snapshot.teachingPackage && !content.teachingPackageInput)
      invalid('此版本缺少教学包原始输入');
    const restored = snapshot.knowledgePackage as unknown as
      Transfer | undefined;
    const origin = restored?.origin ?? {
      courseId: r.courseId,
      releaseId: r.id,
      externalId: r.course.externalId,
      commerceCode: sourceCode(r.course),
    };
    const mapping = restored
      ? reverseMapping(restored.mapping)
      : makeMapping(content, origin, r.courseId);
    const assets = new Set<string>();
    const portable = translate(
      content,
      r.courseId,
      origin.courseId,
      mapping,
      assets,
    );
    if (!legacy)
      rebuild(portable, origin.courseId, origin.releaseId, this.compile);
    const images = await this.exportImages(r.courseId, assets, mapping.images);
    const result = await this.packageFile(
      'knowledge-release-v1',
      origin,
      r.versionTag,
      r.revisionNotes,
      portable,
      images,
    );
    await this.auditDownload(r.course, r.courseId, r.id, actorEmployeeId);
    return result;
  }

  async downloadDraft(courseId: string, actorEmployeeId?: string) {
    const course = await this.db.course.findUnique({
      where: { id: courseId },
      select: {
        ...binding,
        title: true,
        pages: {
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
          select: {
            id: true,
            externalId: true,
            title: true,
            contentMd: true,
            sectionTags: true,
            sortOrder: true,
            syncState: true,
          },
        },
        teachingCards: {
          orderBy: { id: 'asc' },
          select: {
            id: true,
            draft: true,
            approved: true,
            revision: true,
            approvedRevision: true,
            reviewerId: true,
            deletedAt: true,
            createdAt: true,
            additionPosition: true,
          },
        },
      },
    });
    if (!course) throw new NotFoundException('目标课程不存在');
    const origin = {
      courseId,
      releaseId: courseId,
      externalId: course.externalId,
      commerceCode: sourceCode(course),
    };
    const content = contentOf({
      editor: {
        version: 1,
        pages: course.pages,
        cards: course.teachingCards.map((card) => ({
          ...card,
          draft: expandReferenceCard(card.draft, card.id),
          approved: expandReferenceCard(card.approved, card.id),
          createdAt: card.createdAt?.toISOString() ?? null,
          deletedAt: card.deletedAt?.toISOString() ?? null,
        })),
      },
    });
    const assets = new Set<string>();
    const mapping = makeMapping(content, origin, courseId);
    const portable = translate(content, courseId, courseId, mapping, assets);
    const images = await this.exportImages(courseId, assets, mapping.images);
    const result = await this.packageFile(
      'knowledge-draft-v1',
      origin,
      (origin.commerceCode ?? course.title) + '_draft',
      '',
      portable,
      images,
    );
    await this.auditDownload(course, courseId, null, actorEmployeeId);
    return result;
  }

  async recordReleaseDownload(releaseId: string, actorEmployeeId?: string) {
    if (!actorEmployeeId) return;
    const release = await this.db.release.findUnique({
      where: { id: releaseId },
      select: { courseId: true, course: { select: binding } },
    });
    if (release)
      await this.auditDownload(
        release.course,
        release.courseId,
        releaseId,
        actorEmployeeId,
      );
  }

  private async auditDownload(
    course: {
      commerceCourse?: { id: string; archivedAt: Date | null } | null;
      retiredSource?: Prisma.JsonValue;
    },
    knowledgeCourseId: string,
    releaseId: string | null,
    actorEmployeeId?: string,
  ) {
    if (
      !actorEmployeeId ||
      (!course.commerceCourse?.archivedAt && !course.retiredSource)
    )
      return;
    const retired = course.retiredSource;
    const archivedSourceId =
      retired &&
      typeof retired === 'object' &&
      !Array.isArray(retired) &&
      typeof retired.id === 'string'
        ? retired.id
        : null;
    await this.db.courseAuthoringActivity.create({
      data: {
        courseId: course.commerceCourse?.id ?? archivedSourceId,
        actorEmployeeId,
        action: 'KNOWLEDGE_ARCHIVE_DOWNLOAD',
        detail: { knowledgeCourseId, releaseId },
      },
    });
  }

  private async exportImages(
    courseId: string,
    assets: Set<string>,
    names: Record<string, string>,
  ) {
    const images = new Map<string, Buffer>();
    let total = 0;
    if (assets.size > 4094) throw new PayloadTooLargeException();
    for (const name of assets) {
      const asset = await this.files.getImage(courseId, name);
      if (!asset) invalid('版本图片不存在：' + name);
      total += asset.bytes.length;
      if (asset.bytes.length > MAX_IMAGE_UPLOAD_BYTES || total > PACKAGE_BYTES)
        throw new PayloadTooLargeException();
      await this.verifyImage(name, asset.bytes);
      images.set(names[name] ?? name, asset.bytes);
    }
    return images;
  }

  private async packageFile(
    format: Manifest['format'],
    origin: Manifest['origin'],
    versionTag: string,
    revisionNotes: string,
    content: Content,
    images: Map<string, Buffer>,
  ) {
    const manifest: Manifest = {
      format,
      origin,
      versionTag,
      revisionNotes,
      content,
      images: fileSummary(images),
    };
    return {
      buffer: await pack(manifest, images),
      filename:
        versionTag.replace(/[\\/:*?"<>|\r\n]/g, '_').slice(0, 100) +
        '.lgknowledge.zip',
    };
  }

  private async verifyImage(name: string, bytes: Buffer) {
    const checked = await prepareKnowledgeImage(bytes);
    if (!name.endsWith('.' + checked.extension) || !bytes.equals(checked.bytes))
      invalid('图片格式与文件名不符：' + name);
    return checked.extension;
  }

  async migrate(
    courseId: string,
    bytes: Buffer,
    apply: boolean,
    actorEmployeeId: string,
  ) {
    const { manifest, images } = await unpack(bytes);
    if (manifest.origin.courseId === courseId)
      throw new ConflictException({
        code: 'KNOWLEDGE_MIGRATION_TARGET',
        message: 'Choose a different target course.',
      });
    const [source, target] = await Promise.all([
      this.db.course.findUnique({
        where: { id: manifest.origin.courseId },
        select: binding,
      }),
      this.db.course.findUnique({ where: { id: courseId }, select: binding }),
    ]);
    if (
      !source ||
      (!source.retiredSource && !source.commerceCourse?.archivedAt) ||
      source.externalId !== manifest.origin.externalId ||
      (manifest.origin.commerceCode !== null &&
        sourceCode(source) !== manifest.origin.commerceCode)
    ) {
      throw new ConflictException({
        code: 'KNOWLEDGE_MIGRATION_SOURCE',
        message:
          'The archive must match an inactive knowledge course in this environment.',
      });
    }
    if (
      !target?.commerceCourse ||
      target.retiredSource ||
      target.commerceCourse.archivedAt
    )
      throw new ConflictException({
        code: 'KNOWLEDGE_MIGRATION_TARGET',
        message: 'Choose an active, linked target course.',
      });
    const digest = sha256(canonical(manifest));
    const mapping = makeMapping(
      manifest.content,
      manifest.origin,
      courseId,
      digest,
    );
    for (const [name, image] of images)
      mapping.images[name] =
        randomUUID() + '.' + (await this.verifyImage(name, image));
    const used = new Set<string>();
    const content = translate(
      manifest.content,
      manifest.origin.courseId,
      courseId,
      mapping,
      used,
    );
    for (const name of used)
      if (!images.has(name)) invalid('版本引用的图片缺失：' + name);
    if (used.size !== images.size) invalid('存在未引用的图片');

    const pages = content.editor.pages;
    const cards = content.editor.cards.filter((card) => !card.deletedAt);
    const pageIds = new Set(pages.map((page) => page.id));
    const cardIds = new Set(cards.map((card) => card.id));
    const references = new Set<string>();
    for (const card of cards) {
      if (card.draft.type === 'ref_obj') references.add(card.id);
      const payload = draftPayload(card.draft);
      if (Array.isArray(payload.refObjects))
        for (const ref of payload.refObjects)
          if (
            ref &&
            typeof ref === 'object' &&
            !Array.isArray(ref) &&
            typeof ref.id === 'string'
          )
            references.add(ref.id);
    }
    const conflicts = new Set<string>();
    const verifyReferences = (body: string) => {
      for (const id of wikiTeachingReferenceIds(body))
        if (!references.has(id)) conflicts.add(id);
    };
    for (const page of pages) verifyReferences(page.contentMd);
    for (const card of cards) {
      const payload = draftPayload(card.draft);
      if (typeof payload.answerMd === 'string')
        verifyReferences(payload.answerMd);
      if (
        typeof payload.sourcePageId === 'string' &&
        payload.sourcePageId &&
        !pageIds.has(payload.sourcePageId)
      )
        conflicts.add(payload.sourcePageId);
      for (const field of [card.draft.links, payload.requires])
        if (Array.isArray(field))
          for (const id of field)
            if (typeof id === 'string' && !cardIds.has(id)) conflicts.add(id);
    }
    const codeOf = (value: Prisma.JsonValue | null) => {
      if (!value || typeof value !== 'object' || Array.isArray(value))
        return '';
      const code = draftPayload(value).code;
      return typeof code === 'string'
        ? code.trim().normalize('NFKC').toLowerCase()
        : '';
    };
    const incomingCodes = new Set(
      cards.map((card) => codeOf(card.draft)).filter(Boolean),
    );
    const conflictingCodes = async (tx: Prisma.TransactionClient) => {
      if (!incomingCodes.size) return [];
      const existingCards = await tx.tutorTeachingCard.findMany({
        where: { courseId, deletedAt: null },
        select: { draft: true, approved: true },
      });
      return [
        ...new Set(
          existingCards.flatMap((card) => [
            codeOf(card.draft),
            codeOf(card.approved),
          ]),
        ),
      ].filter((code) => incomingCodes.has(code));
    };
    for (const code of await conflictingCodes(this.db)) conflicts.add(code);

    const action = 'KNOWLEDGE_MIGRATION';
    const recorded = {
      courseId: target.commerceCourse.id,
      action,
      detail: { path: ['digest'], equals: digest },
    };
    const duplicate = await this.db.courseAuthoringActivity.findFirst({
      where: recorded,
      select: { id: true },
    });
    const summary = {
      versionTag: manifest.versionTag,
      sourceCourse:
        sourceCode(source) ??
        manifest.origin.externalId ??
        manifest.origin.courseId,
      pages: pages.length,
      cards: cards.length,
      types: [] as { type: string; count: number }[],
      images: images.size,
      conflicts: [...conflicts],
    };
    if (duplicate || !apply)
      return {
        ...summary,
        id: duplicate?.id.toString() ?? null,
        duplicate: Boolean(duplicate),
      };
    if (conflicts.size)
      throw new ConflictException({
        code: 'KNOWLEDGE_MIGRATION_REFERENCES',
        message: 'Resolve the missing source references before importing.',
      });

    const staged: string[] = [];
    let committed = false;
    let knownDuplicate = false;
    try {
      for (const [name, bytes] of images) {
        await this.files.stageReleaseImage(
          courseId,
          mapping.images[name],
          bytes,
        );
        staged.push(mapping.images[name]);
      }
      const result = await this.db.$transaction(async (tx) => {
        await lockCourseRow(tx, courseId);
        const current = await tx.course.findUniqueOrThrow({
          where: { id: courseId },
          select: { commerceCourseId: true },
        });
        if (current.commerceCourseId !== recorded.courseId)
          throw new ConflictException({
            code: 'KNOWLEDGE_MIGRATION_TARGET',
            message: 'The target course binding changed.',
          });
        const existing = await tx.courseAuthoringActivity.findFirst({
          where: recorded,
          select: { id: true },
        });
        if (existing) return { id: existing.id.toString(), duplicate: true };
        if ((await conflictingCodes(tx)).length)
          throw new ConflictException({
            code: 'KNOWLEDGE_MIGRATION_CONFLICT',
            message:
              'The target teaching entry codes changed. Preview the package again.',
          });
        const [lastPage, lastCard] = await Promise.all([
          tx.page.aggregate({ where: { courseId }, _max: { sortOrder: true } }),
          tx.tutorTeachingCard.aggregate({
            where: { courseId },
            _max: { additionPosition: true },
          }),
        ]);
        if (pages.length)
          await tx.page.createMany({
            data: [...pages]
              .sort((a, b) => a.sortOrder - b.sortOrder)
              .map((page, index) => ({
                id: page.id,
                courseId,
                title: page.title,
                contentMd: page.contentMd,
                sectionTags: page.sectionTags ?? Prisma.JsonNull,
                sortOrder: (lastPage._max.sortOrder ?? -1) + index + 1,
                syncState: page.syncState === 'STALE' ? 'STALE' : 'SYNCED',
              })),
          });
        if (cards.length)
          await tx.tutorTeachingCard.createMany({
            data: [...cards]
              .sort((a, b) => a.additionPosition - b.additionPosition)
              .map((card, index) => ({
                id: card.id,
                courseId,
                draft: card.draft,
                additionPosition:
                  (lastCard._max.additionPosition ?? -1) + index + 1,
              })),
          });
        const audit = await tx.courseAuthoringActivity.create({
          data: {
            courseId: recorded.courseId,
            actorEmployeeId,
            action,
            detail: {
              digest,
              sourceCourseId: manifest.origin.courseId,
              sourceCourse: summary.sourceCourse,
              targetKnowledgeCourseId: courseId,
              pages: pages.length,
              cards: cards.length,
              images: images.size,
            },
          },
          select: { id: true },
        });
        return { id: audit.id.toString(), duplicate: false };
      });
      committed = !result.duplicate;
      knownDuplicate = result.duplicate;
      return { ...summary, ...result };
    } finally {
      if (!committed) {
        const outcomeUnknown = await this.db.courseAuthoringActivity
          .findFirst({ where: recorded, select: { id: true } })
          .then((result) => Boolean(result))
          .catch(() => true);
        if (knownDuplicate || !outcomeUnknown)
          await Promise.all(
            staged.map((name) =>
              this.files.discardReleaseImage(courseId, name),
            ),
          );
      }
    }
  }

  async import(courseId: string, bytes: Buffer, apply: boolean) {
    const { manifest, images } = await unpack(bytes);
    if (manifest.format !== 'knowledge-release-v1')
      invalid('请使用跨课程迁移导入草稿包');
    const course = await this.db.course.findUnique({
      where: { id: courseId },
      select: { ...binding, editingReleaseId: true },
    });
    if (!course) throw new NotFoundException('目标课程不存在');
    if (course.externalId !== manifest.origin.externalId)
      throw new ConflictException('目标课程的外部课程标识与源课程不一致');
    if (!sameReleaseOrigin(course, courseId, manifest.origin))
      throw new ConflictException('目标课程绑定的商品课程编号与源课程不一致');
    const mapping = makeMapping(manifest.content, manifest.origin, courseId);
    for (const [name, image] of images) {
      mapping.images[name] =
        randomUUID() + '.' + (await this.verifyImage(name, image));
    }
    const used = new Set<string>();
    const content = translate(
      manifest.content,
      manifest.origin.courseId,
      courseId,
      mapping,
      used,
    );
    for (const name of used)
      if (!images.has(name)) invalid('版本引用的图片缺失：' + name);
    if (used.size !== images.size) invalid('存在未引用的图片');
    const releaseId = randomUUID();
    const snapshot = rebuild(content, courseId, releaseId, this.compile);
    const digest = sha256(canonical(manifest));
    const where = {
      courseId,
      snapshotData: { path: ['knowledgePackage', 'digest'], equals: digest },
    };
    const existing = await this.db.release.findFirst({
      where,
      select: { id: true },
    });
    const summary = {
      versionTag: manifest.versionTag,
      sourceCourse: manifest.origin.externalId ?? manifest.origin.courseId,
      pages: content.editor.pages.length,
      cards: content.editor.cards.length,
      types: [
        ...content.editor.cards.reduce((counts, c) => {
          const type = c.deletedAt
            ? 'deleted'
            : typeof c.draft.type === 'string'
              ? c.draft.type
              : 'other';
          return counts.set(type, (counts.get(type) ?? 0) + 1);
        }, new Map<string, number>()),
      ].map(([type, count]) => ({ type, count })),
      images: images.size,
      conflicts: [] as string[],
    };
    if (existing) return { ...summary, id: existing.id, duplicate: true };

    const current = course.editingReleaseId
      ? await this.db.release.findUnique({
          where: { id: course.editingReleaseId },
          select: { snapshotData: true },
        })
      : null;
    const managed = await this.db.tutorTeachingCard.findMany({
      where: { courseId },
      select: { id: true, approved: true, reviewerId: true, deletedAt: true },
    });
    const currentRefs = teachingReferenceCatalogue(
      mergeApprovedCards(teachingPackageBase(current?.snapshotData), managed),
    );
    const byCode = new Map(
      [...currentRefs.values()]
        .filter((ref) => ref.code)
        .map((ref) => [ref.code!.normalize('NFKC').toLowerCase(), ref]),
    );
    for (const ref of teachingReferenceCatalogue(
      manifest.content.teachingPackageInput ?? undefined,
    ).values()) {
      if (!ref.code) continue;
      const local = byCode.get(ref.code.normalize('NFKC').toLowerCase());
      if (!local) continue;
      const same =
        local.kind === ref.kind &&
        (local.kind !== 'image'
          ? referenceContentIdentity(local) === referenceContentIdentity(ref)
          : (await this.files.getImage(courseId, local.value))?.bytes.equals(
              images.get(ref.value) ?? Buffer.alloc(0),
            ));
      if (!same) summary.conflicts.push(ref.code);
    }
    const checkIds = async (db: Prisma.TransactionClient) => {
      const pages = await db.page.count({
        where: {
          courseId: { not: courseId },
          id: { in: Object.values(mapping.pages) },
        },
      });
      const cards = await db.tutorTeachingCard.count({
        where: {
          courseId: { not: courseId },
          id: { in: Object.values(mapping.cards) },
        },
      });
      if (pages || cards)
        throw new ConflictException('版本内容 ID 与其他课程冲突');
    };
    await checkIds(this.db);
    if (!apply) return { ...summary, id: null, duplicate: false };

    // 每次尝试使用独立的资源名；重复提交或回滚只回收本次暂存的文件。
    const staged: string[] = [];
    try {
      for (const [name, image] of images) {
        await this.files.stageReleaseImage(
          courseId,
          mapping.images[name],
          image,
        );
        staged.push(mapping.images[name]);
      }
      const imported = await this.db.$transaction(async (tx) => {
        await lockCourseRow(tx, courseId);
        const target = await tx.course.findUniqueOrThrow({
          where: { id: courseId },
          select: {
            ...binding,
            currentReleaseId: true,
            aiTestReleaseId: true,
          },
        });
        if (!sameReleaseOrigin(target, courseId, manifest.origin))
          throw new ConflictException('目标课程绑定已改变');
        const repeated = await tx.release.findFirst({
          where,
          select: { id: true },
        });
        if (repeated) return repeated.id;
        await checkIds(tx);
        const transfer: Transfer = { origin: manifest.origin, mapping };
        await tx.release.create({
          data: {
            id: releaseId,
            courseId,
            versionTag: manifest.versionTag,
            revisionNotes: manifest.revisionNotes,
            snapshotData: JSON.parse(
              JSON.stringify({
                ...snapshot,
                knowledgePackage: { ...transfer, digest },
              }),
            ) as Prisma.InputJsonObject,
          },
        });
        const configSource = target.currentReleaseId ?? target.aiTestReleaseId;
        if (configSource) {
          const config = await tx.courseAiConfig.findUnique({
            where: {
              courseId_releaseId: { courseId, releaseId: configSource },
            },
            select: AI_CONFIG_COPY_FIELDS,
          });
          if (config)
            await tx.courseAiConfig.create({
              data: {
                ...config,
                courseId,
                releaseId,
                runningSolution: AI_CHAT,
              },
            });
        }
        return releaseId;
      });
      if (imported === releaseId) {
        staged.length = 0;
        void this.indexing.indexRelease(releaseId).catch(() => undefined);
      }
      return { ...summary, id: imported, duplicate: imported !== releaseId };
    } finally {
      // 提交结果不明时保留资源，由既有未引用图片清理任务处理。
      if (
        staged.length &&
        (await this.db.release
          .count({ where: { id: releaseId } })
          .catch(() => 1)) === 0
      ) {
        for (const name of staged)
          await this.files.discardReleaseImage(courseId, name);
      }
    }
  }
}
