import {
  BadRequestException,
  HttpException,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import JSZip from 'jszip';
import { MarkItDown } from 'markitdown-ts';
import mammoth from 'mammoth';
import * as XLSX from 'xlsx';
import WordExtractor from 'word-extractor';
import { latexToMarkdown } from './latex-to-markdown';
import { prepareDocxMath } from './docx-math';
import { CourseStorageService } from '../commerce-courses/storage.service';
import { acceptingWork, whenReady } from '../common/runtime-lifecycle';
import { PrismaService } from '../prisma/prisma.service';
import {
  courseInactive,
  knowledgeCourseStateSelect,
} from '../prisma/course-access';
import { TeachingImportError } from '../releases/teaching-import-issues';
import {
  readReferenceDocument,
  type ReferenceKind,
} from '../releases/teaching-reference-document';
import {
  referenceImageBytes,
  referenceTransferLimits,
} from '../releases/teaching-reference-limits';
import {
  MAX_IMAGE_UPLOAD_BYTES,
  prepareKnowledgeImage,
} from './knowledge-image';

/**
 * §10.1 白名单。
 * 2026-10-15 按 markitdown-ts 实测支持面拍板（当时 xls/doc/ppt/epub 不支持）；
 * 2026-10-19 用户裁决扩充旧版二进制 .doc/.xls——.xls 走 SheetJS、.doc 走 word-extractor。
 */
export const ALLOWED_EXTENSIONS = [
  '.txt',
  '.md',
  '.tex',
  '.csv',
  '.pdf',
  '.docx',
  '.xlsx',
  '.html',
  '.xml',
  '.doc',
  '.xls',
] as const;

/** §10.1 单文件大小上限 15MB */
export const MAX_FILE_SIZE = 15 * 1024 * 1024;
const MAX_DOCX_ENTRIES = 2000;
const MAX_DOCX_UNCOMPRESSED_BYTES = 64 * 1024 * 1024;
export const MAX_DOCX_IMAGE_BYTES = referenceImageBytes;
const IMAGE_CLEANUP_BATCH_SIZE = 200;
type ImageReclaim = { objectKey: string };
const IMAGE_CLEANUP_POSITION_KEY = 'knowledge-image-cleanup-position';

export interface ConvertedDocument {
  /** 文件名去扩展名（作新页标题） */
  title: string;
  markdown: string;
}

/** 文档转换（开发文档 §3.2.3、§5.1.6、§10）：仅转换不建页，建页由前端 Import 经 §5.1.3 完成 */
@Injectable()
export class FilesService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(FilesService.name);
  private readonly markitdown = new MarkItDown();
  private cleanupTimer: NodeJS.Timeout | null = null;
  private cleanupRunning = false;
  private maintenance?: Promise<void>;
  private cancelStart?: () => void;

  constructor(
    private readonly storage: CourseStorageService,
    private readonly prisma: PrismaService,
  ) {}

  onModuleInit(): void {
    const tick = () => {
      if (!acceptingWork() || this.maintenance) return;
      this.maintenance = this.cleanupUnreferencedImages().finally(() => {
        this.maintenance = undefined;
      });
    };
    this.cancelStart = whenReady(() => {
      this.cleanupTimer = setInterval(tick, 60 * 60 * 1000);
      this.cleanupTimer.unref?.();
      tick();
    });
  }

  async onModuleDestroy(): Promise<void> {
    this.cancelStart?.();
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
    await this.maintenance;
  }

  async storeImage(courseId: string, file: Express.Multer.File) {
    if (
      file.size > MAX_IMAGE_UPLOAD_BYTES ||
      file.buffer.length > MAX_IMAGE_UPLOAD_BYTES
    )
      throw new BadRequestException('图片不能超过 20 MiB');
    if (
      !(await this.prisma.course.findUnique({
        where: { id: courseId },
        select: { id: true },
      }))
    )
      throw new BadRequestException('课程不存在');
    const { bytes, extension } = await prepareKnowledgeImage(file.buffer);
    const assetId = randomUUID();
    await this.saveImageAsset(courseId, assetId, extension, bytes);
    return { url: `/api/files/images/${courseId}/${assetId}.${extension}` };
  }

  async stageReleaseImage(courseId: string, name: string, bytes: Buffer) {
    const [assetId, extension] = name.split('.');
    await this.saveImageAsset(courseId, assetId, extension, bytes);
  }

  async discardReleaseImage(courseId: string, name: string) {
    const storageKey = `knowledge-pages/${courseId}/${name}`;
    try {
      await this.removeClaimedImages(await this.claimUnreferencedImages(courseId, [storageKey]));
    } catch {
      this.logger.warn('暂存图片未完成回收，将由图片清理任务重试');
    }
  }

  private async saveImageAsset(
    courseId: string,
    assetId: string,
    extension: string,
    bytes: Buffer,
  ): Promise<string> {
    const storageKey = `knowledge-pages/${courseId}/${assetId}.${extension}`;
    // A reopened workbook can use the same image name. A pending removal
    // always addresses the old immutable object, never replacement bytes.
    const objectKey = `knowledge-pages/${courseId}/${randomUUID()}.${extension}`;
    await this.storage.putMedia(objectKey, bytes);
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.knowledgeImageAsset.create({ data: { id: assetId, courseId, storageKey } });
        await tx.$executeRaw`UPDATE "KnowledgeImageAsset" SET "objectKey"=${objectKey} WHERE "storageKey"=${storageKey}`;
      });
    } catch (error) {
      // A failed response can follow a successful commit.
      const current = await this.imageObjectKey(storageKey);
      if (current === objectKey) return storageKey;
      await this.storage.removeMedia(objectKey);
      throw error;
    }
    return storageKey;
  }

  private imageObjectKey(storageKey: string) {
    return this.prisma.$queryRaw<ImageReclaim[]>`
      SELECT COALESCE("objectKey","storageKey") AS "objectKey" FROM "KnowledgeImageAsset"
      WHERE "storageKey"=${storageKey}`.then(([image]) => image?.objectKey);
  }

  async cleanupUnreferencedImages(now = new Date()): Promise<void> {
    if (this.cleanupRunning) return;
    this.cleanupRunning = true;
    try {
      await this.prisma.$executeRaw`DELETE FROM "ReferencePreview" WHERE "expiresAt" <= ${now}`;
      const pending = await this.prisma.$queryRaw<ImageReclaim[]>`
        SELECT "objectKey" FROM "KnowledgeImageReclaim" ORDER BY "queuedAt","objectKey"
        LIMIT ${IMAGE_CLEANUP_BATCH_SIZE}`;
      await this.removeClaimedImages(pending);
      const cutoff = new Date(now.getTime() - 24 * 60 * 60 * 1000);
      if (!acceptingWork()) return;
      const assets = await this.claimImageCleanupBatch(cutoff);
      const byCourse = new Map<string, string[]>();
      for (const asset of assets) {
        const group = byCourse.get(asset.courseId) ?? [];
        group.push(asset.storageKey);
        byCourse.set(asset.courseId, group);
      }
      for (const [courseId, keys] of byCourse) {
        if (!acceptingWork()) return;
        await this.removeClaimedImages(await this.claimUnreferencedImages(courseId, keys, cutoff));
      }
    } catch (error) {
      this.logger.warn(
        `image cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.cleanupRunning = false;
    }
  }

  private async claimUnreferencedImages(courseId: string, keys: string[], cutoff?: Date) {
    if (!keys.length) return [];
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Course" WHERE id=${courseId} FOR SHARE`;
      const identity = await tx.course.findUnique({
        where: { id: courseId },
        select: knowledgeCourseStateSelect,
      });
      if (courseInactive(identity)) return [];

      // Take the key lock before reading references at READ COMMITTED.
      // An in-flight reference can finish first; a later one must satisfy the FK.
      const locked = await tx.$queryRaw<{ storageKey: string }[]>`
        SELECT "storageKey" FROM "KnowledgeImageAsset"
        WHERE "courseId"=${courseId} AND "storageKey" IN (${Prisma.join(keys)})
          AND (${cutoff ?? null}::timestamp IS NULL OR "createdAt"<${cutoff ?? null}::timestamp)
        ORDER BY "storageKey" FOR UPDATE`;
      if (!locked.length) return [];
      return tx.$queryRaw<ImageReclaim[]>`
        WITH removed AS (
          DELETE FROM "KnowledgeImageAsset" AS asset
          WHERE asset."storageKey" IN (${Prisma.join(locked.map(row => row.storageKey))})
            AND NOT EXISTS (SELECT FROM "KnowledgeImageReference" ref WHERE ref."storageKey"=asset."storageKey")
          RETURNING COALESCE("objectKey","storageKey") AS "objectKey"
        )
        INSERT INTO "KnowledgeImageReclaim" ("objectKey")
        SELECT "objectKey" FROM removed ON CONFLICT DO NOTHING RETURNING "objectKey"`;
    }, { isolationLevel: 'ReadCommitted' });
  }

  private async removeClaimedImages(images: ImageReclaim[]) {
    for (const { objectKey } of images) {
      try {
        await this.storage.removeMedia(objectKey);
        await this.prisma.$executeRaw`DELETE FROM "KnowledgeImageReclaim" WHERE "objectKey"=${objectKey}`;
      } catch (error) {
        this.logger.warn(
          `image cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        // Move a failed object behind earlier work without losing its intent.
        await this.prisma.$executeRaw`UPDATE "KnowledgeImageReclaim" SET "queuedAt"=NOW()
          WHERE "objectKey"=${objectKey}`;
      }
    }
  }

  private claimImageCleanupBatch(cutoff: Date) {
    return this.prisma.$transaction(async (tx) => {
      // All replicas advance the same cursor. Never hold this lock over storage I/O.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(
        hashtextextended(current_schema() || ':' || ${IMAGE_CLEANUP_POSITION_KEY}, 0))`;
      const where = { key: IMAGE_CLEANUP_POSITION_KEY };
      const checkpoint = await tx.backofficeSetting.findUnique({ where, select: { value: true } });
      const [date = '', id = '', sweepUntil = ''] = checkpoint?.value.split(' ') ?? [];
      const after = new Date(date);
      const previousCutoff = new Date(sweepUntil);
      const resume = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)
        && after < previousCutoff && previousCutoff <= cutoff;
      // Keep the eligible set bounded for this sweep as newer images age in.
      const before = resume ? previousCutoff : cutoff;
      const assets = await tx.knowledgeImageAsset.findMany({
        where: {
          createdAt: { lt: before, ...(resume && { gte: after }) },
          ...(resume && { OR: [
            { createdAt: { gt: after } },
            { createdAt: after, id: { gt: id } },
          ] }),
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: IMAGE_CLEANUP_BATCH_SIZE,
      });
      const last = assets.at(-1);
      if (last && assets.length === IMAGE_CLEANUP_BATCH_SIZE) {
        // Store the key values, even if a worker removes the cursor's row.
        const value = `${last.createdAt.toISOString()} ${last.id} ${before.toISOString()}`;
        await tx.backofficeSetting.upsert({
          where, create: { ...where, value }, update: { value },
        });
      } else if (checkpoint) {
        await tx.backofficeSetting.delete({ where });
      }
      return assets;
    });
  }

  async hasImage(courseId: string, asset: string) {
    if (!/^[0-9a-f-]{36}\.(png|jpg|gif|webp)$/i.test(asset)) return false;
    const objectKey = await this.imageObjectKey(`knowledge-pages/${courseId}/${asset}`);
    return objectKey ? this.storage.hasMedia(objectKey) : false;
  }

  async getImage(courseId: string, asset: string) {
    const match = /^([0-9a-f-]{36})\.(png|jpg|gif|webp)$/i.exec(asset);
    if (!match) return null;
    const extension = match[2].toLowerCase();
    try {
      const objectKey = await this.imageObjectKey(`knowledge-pages/${courseId}/${asset}`);
      if (!objectKey) return null;
      const bytes = await this.storage.getMedia(objectKey);
      return {
        bytes,
        contentType: (
          {
            png: 'image/png',
            jpg: 'image/jpeg',
            gif: 'image/gif',
            webp: 'image/webp',
          } as const
        )[extension as 'png' | 'jpg' | 'gif' | 'webp'],
      };
    } catch {
      return null;
    }
  }

  private detectImage(bytes: Buffer): { extension: string } | null {
    if (
      bytes.length >= 8 &&
      bytes
        .subarray(0, 8)
        .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    )
      return { extension: 'png' };
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
      return { extension: 'jpg' };
    if (bytes.subarray(0, 3).toString() === 'GIF') return { extension: 'gif' };
    if (
      bytes.subarray(0, 4).toString() === 'RIFF' &&
      bytes.subarray(8, 12).toString() === 'WEBP'
    )
      return { extension: 'webp' };
    return null;
  }

  /**
   * 校验上传文件 → 本地转换（内存 Buffer，不落盘）→
   * 返回 { title, markdown } 供弹窗预览（2026-10-15 两步流程改拍）。
   * 转换分支：默认 markitdown-ts；.xls→SheetJS、.doc→word-extractor（2026-10-19 扩充）。
   */
  async convertFile(
    file: Express.Multer.File | undefined,
    courseId?: string,
  ): Promise<ConvertedDocument> {
    if (!file || !file.buffer?.length) {
      throw new BadRequestException('未选择文件（multipart 字段名须为 file）');
    }
    const originalName = this.fixFilenameEncoding(file.originalname);
    const ext = this.getExtension(originalName);
    if (
      !ALLOWED_EXTENSIONS.includes(ext as (typeof ALLOWED_EXTENSIONS)[number])
    ) {
      throw new BadRequestException(
        `格式暂不支持：${ext || '未知'}（支持 ${ALLOWED_EXTENSIONS.join(' / ')}）`,
      );
    }
    if (file.size > MAX_FILE_SIZE) {
      throw new BadRequestException('文件大小超过 15MB 限制');
    }
    // 旧版 .xls 内容签名校验：非 OLE/BIFF 文件直接拒绝，避免 SheetJS 宽松解析产出垃圾表格
    if (ext === '.xls' && !this.isLegacyXls(file.buffer)) {
      throw new BadRequestException(
        '文件内容不是有效的 .xls 格式（请确认文件类型）',
      );
    }

    let markdown: string;
    try {
      if (ext === '.xls') {
        // 旧版 Excel（BIFF）：markitdown-ts 不支持，改用 SheetJS 解析转 Markdown 表格
        markdown = this.xlsToMarkdown(file.buffer).trim();
      } else if (ext === '.tex') {
        markdown = latexToMarkdown(
          new TextDecoder('utf-8', { fatal: true }).decode(file.buffer),
        );
      } else if (ext === '.doc') {
        // 旧版 Word（OLE 二进制）：markitdown-ts 不支持，改用 word-extractor 提取纯文本
        markdown = (await this.docToMarkdown(file.buffer)).trim();
      } else if (ext === '.docx') {
        markdown = await this.docxToMarkdown(file.buffer, courseId);
      } else {
        const result = await this.markitdown.convertBuffer(file.buffer, {
          file_extension: ext,
        });
        markdown = result?.markdown?.trim() ?? '';
      }
    } catch (e) {
      if (e instanceof BadRequestException) throw e;
      // 原始错误仅落服务器日志，不向外回显（§9 安全）
      this.logger.warn(
        `文档转换失败 ${originalName}: ${e instanceof Error ? e.message : String(e)}`,
      );
      throw new BadRequestException(
        '文档转换失败，请检查文件是否损坏或受密码保护',
      );
    }
    if (!markdown) {
      throw new BadRequestException('文档转换结果为空');
    }

    const title =
      originalName.slice(0, -ext.length || undefined).trim() || '未命名页面';
    return { title, markdown };
  }

  private async preflightDocx(
    buffer: Buffer,
    checkMediaSize = true,
  ): Promise<JSZip> {
    const zip = await JSZip.loadAsync(buffer);
    const entries = Object.values(zip.files).filter((entry) => !entry.dir);
    if (entries.length > MAX_DOCX_ENTRIES)
      throw new BadRequestException('DOCX 文件包含过多内容');
    let totalBytes = 0;
    for (const entry of entries) {
      let entryBytes = 0;
      const stream = entry.nodeStream() as Readable;
      await new Promise<void>((resolve, reject) => {
        stream.on('data', (chunk: Buffer) => {
          entryBytes += chunk.length;
          totalBytes += chunk.length;
          if (
            totalBytes > MAX_DOCX_UNCOMPRESSED_BYTES ||
            (checkMediaSize &&
              entry.name.startsWith('word/media/') &&
              entryBytes > MAX_DOCX_IMAGE_BYTES)
          ) {
            stream.destroy();
            reject(new BadRequestException('DOCX 解压内容超过安全限制'));
          }
        });
        stream.once('end', resolve);
        stream.once('error', reject);
      });
    }
    return zip;
  }

  async fitsReferenceDocument(buffer: Buffer, kind: ReferenceKind) {
    if (buffer.length > referenceTransferLimits[kind].bytes) return false;
    try {
      await this.preflightDocx(buffer);
      return true;
    } catch {
      return false;
    }
  }

  async previewReferenceDocument(
    file: Express.Multer.File,
    courseId: string,
    kind: ReferenceKind,
    employeeId: string,
  ) {
    const invalidDocument = 'TEACHING_REFERENCE_DOCUMENT_INVALID';
    if (!/\.docx$/i.test(file.originalname))
      throw new TeachingImportError(
        [{ code: 'fileType', expected: '.docx' }],
        invalidDocument,
      );
    if (file.buffer.length > referenceTransferLimits[kind].bytes)
      throw new TeachingImportError(
        [
          {
            code: 'fileSize',
            limit: referenceTransferLimits[kind].bytes / (1024 * 1024),
          },
        ],
        invalidDocument,
      );
    await this.prisma.course.findUniqueOrThrow({
      where: { id: courseId },
      select: { id: true },
    });
    const assets: string[] = [];
    const equations = new Map<number, { value: string; xml: string }>();
    try {
      const zip = await this.preflightDocx(file.buffer, false).catch(
        (error: unknown) => {
          if (error instanceof BadRequestException)
            throw new TeachingImportError(
              [{ code: 'wordArchiveLimit' }],
              invalidDocument,
            );
          throw new TeachingImportError(
            [{ code: 'wordUnreadable' }],
            invalidDocument,
          );
        },
      );
      const portable = await readReferenceDocument(zip, kind);
      if (portable?.some((row) => row.kind !== kind))
        throw new BadRequestException('TEACHING_REFERENCE_WRONG_KIND');
      let markdown: string | undefined;
      let rows;
      if (portable) {
        rows = [];
        for (const [index, row] of portable.entries()) {
          const { bytes, wordMath, assetParagraph, ...details } = row;
          if (wordMath && !row.diagnostic && !row.issue)
            equations.set(index, { value: row.value, xml: wordMath });
          if (bytes && !row.diagnostic && !row.issue) {
            const format = this.detectImage(bytes);
            const checked =
              format && bytes.length <= MAX_DOCX_IMAGE_BYTES
                ? await prepareKnowledgeImage(bytes).catch((error: unknown) => {
                    if (error instanceof BadRequestException) return undefined;
                    throw error;
                  })
                : undefined;
            if (
              !format ||
              !checked ||
              checked.extension !== format.extension ||
              !bytes.equals(checked.bytes)
            ) {
              details.diagnostic = {
                code: 'wordImageInvalid',
                reference: row.code,
                field: 'Image',
                paragraph: assetParagraph ?? row.paragraph,
              };
            } else {
              details.value = await this.savePreviewImage(
                courseId,
                bytes,
                format.extension,
                assets,
              );
            }
          }
          rows.push({
            ...details,
            ...(equations.has(index) && {
              wordMathId: index,
              wordMathFingerprint: createHash('sha256')
                .update(wordMath!)
                .digest('hex'),
            }),
          });
        }
      } else {
        markdown = await this.docxToMarkdown(
          file.buffer,
          courseId,
          assets,
          zip,
        );
      }
      const token = assets.length || equations.size ? randomUUID() : undefined;
      if (token)
        await this.prisma.$executeRaw`
          INSERT INTO "ReferencePreview" (token,"courseId","employeeId",assets,equations)
          VALUES (${token},${courseId},${employeeId},${assets}::text[],
            ${JSON.stringify(Object.fromEntries(equations))}::jsonb)`;
      return { markdown, rows, token };
    } catch (error) {
      for (const asset of assets)
        await this.discardReleaseImage(courseId, asset);
      if (error instanceof HttpException) throw error;
      throw new TeachingImportError(
        [{ code: 'wordUnreadable' }],
        invalidDocument,
      );
    }
  }

  // Lock only the requested previews until the import transaction ends.
  async previewEquations(
    tx: Prisma.TransactionClient,
    courseId: string,
    employeeId: string,
    requests: {token: string; index: number}[],
  ) {
    const rows = await tx.$queryRaw<
      {token: string; idx: number; equation: {value: string; xml: string} | null}[]
    >`
      SELECT p.token, r.idx, p.equations -> r.idx::text AS equation
      FROM "ReferencePreview" p
      JOIN jsonb_to_recordset(${JSON.stringify(requests.map(({token,index}) => ({token,idx:index})))}::jsonb)
        AS r(token text, idx bigint) ON p.token=r.token
      WHERE p."courseId"=${courseId} AND p."employeeId"=${employeeId}
        AND p."expiresAt" > statement_timestamp() FOR SHARE OF p`;
    return new Map(rows.map(row => [row.token + ':' + String(row.idx), row.equation]));
  }

  previewWordMath(
    equations: ReadonlyMap<string, {value: string; xml: string} | null>,
    token: string,
    index: number,
    value: unknown,
  ) {
    const equation = equations.get(token + ':' + String(index));
    if (!equation || equation.value !== value)
      throw new TeachingImportError(
        [{ code: 'wordPreviewExpired', field: 'Formula' }],
        'TEACHING_REFERENCE_DOCUMENT_INVALID',
      );
    return equation.xml;
  }

  async finishReferencePreview(
    courseId: string,
    token: string,
    employeeId: string,
  ) {
    const [preview] = await this.prisma.$queryRaw<{assets: string[]}[]>`
      DELETE FROM "ReferencePreview" WHERE token=${token} AND "courseId"=${courseId}
        AND "employeeId"=${employeeId} RETURNING assets`;
    if (!preview) return;
    const keys = preview.assets.map((asset) => `knowledge-pages/${courseId}/${asset}`);
    await this.removeClaimedImages(await this.claimUnreferencedImages(courseId, keys));
  }

  private async savePreviewImage(
    courseId: string,
    bytes: Buffer,
    extension: string,
    assets?: string[],
  ) {
    const id = randomUUID();
    await this.saveImageAsset(courseId, id, extension, bytes);
    const name = id + '.' + extension;
    assets?.push(name);
    return name;
  }

  private async docxToMarkdown(
    buffer: Buffer,
    courseId?: string,
    staged?: string[],
    checkedZip?: JSZip,
  ): Promise<string> {
    const zip = checkedZip ?? (await this.preflightDocx(buffer));
    const math = await prepareDocxMath(zip, buffer);
    const images: Buffer[] = [];
    let imageError: Error | undefined;
    const result = await this.markitdown.convertBuffer(math.buffer, {
      file_extension: '.docx',
      // 转换器会截断 data URI；按实际出现的位置放占位地址，避免依赖 XML 顺序猜测对应关系。
      convertImage: mammoth.images.imgElement(async (image) => {
        try {
          const bytes = await image.readAsBuffer();
          if (bytes.length > MAX_DOCX_IMAGE_BYTES)
            throw new BadRequestException('DOCX 解压内容超过安全限制');
          if (!this.detectImage(bytes))
            throw new BadRequestException('仅支持 PNG、JPEG、GIF、WebP 图片');
          const index = images.push(bytes) - 1;
          return { src: `/knowledge-import-images/${index}/image` };
        } catch (error) {
          imageError =
            error instanceof Error ? error : new Error(String(error));
          throw error;
        }
      }),
    });
    // mammoth 会将图片回调异常转为 messages，必须显式中断，不能成功导入缺图文档。
    if (imageError) throw imageError;
    let markdown = math.restore(result?.markdown?.trim() ?? '');
    if (!images.length || !markdown) return markdown;
    if (
      !courseId ||
      !(await this.prisma.course.findUnique({
        where: { id: courseId },
        select: { id: true },
      }))
    )
      throw new BadRequestException(
        'DOCX 含图片，请从 Knowledge Pages 课程中导入',
      );

    for (const [index, bytes] of images.entries()) {
      const detected = this.detectImage(bytes)!;
      const asset = await this.savePreviewImage(
        courseId,
        bytes,
        detected.extension,
        staged,
      );
      markdown = markdown.replaceAll(
        `/knowledge-import-images/${index}/image`,
        `/api/files/images/${courseId}/${asset}`,
      );
    }
    return markdown;
  }

  /**
   * 旧版 .xls 内容签名校验（2026-10-19 新增）：
   * OLE 复合文档头（D0 CF 11 E0 A1 B1 1A E1）或裸 BIFF BOF 记录（小端首字节 0x09）。
   */
  private isLegacyXls(buffer: Buffer): boolean {
    const OLE_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
    if (
      buffer.length >= OLE_SIGNATURE.length &&
      OLE_SIGNATURE.every((byte, i) => buffer[i] === byte)
    ) {
      return true;
    }
    // 裸 BIFF 流：BOF 记录类型 0x0809 / 0x0409 / 0x0209，小端首字节均为 0x09
    return buffer.length >= 2 && buffer[0] === 0x09 && buffer[1] <= 0x08;
  }

  /**
   * 旧版 .xls（BIFF，2026-10-19 新增）：SheetJS 读取 → 逐工作表转 Markdown 表格。
   * 每张工作表渲染为 `## {sheetName}` + Markdown 表（首行作表头）。
   */
  private xlsToMarkdown(buffer: Buffer): string {
    const workbook = XLSX.read(buffer, { type: 'buffer' });
    const parts: string[] = [];
    for (const name of workbook.SheetNames) {
      const sheet = workbook.Sheets[name];
      if (!sheet) continue;
      const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
        header: 1,
        blankrows: false,
        defval: '',
      });
      const table = this.rowsToMarkdownTable(rows);
      if (table) parts.push(`## ${name}\n\n${table}`);
    }
    return parts.join('\n\n');
  }

  /** 二维数组 → Markdown 表格；忽略全空行，首行作表头 */
  private rowsToMarkdownTable(rows: unknown[][]): string {
    const cellText = (value: unknown): string => {
      if (value == null) return '';
      if (typeof value === 'string') return value;
      if (typeof value === 'number' || typeof value === 'boolean')
        return String(value);
      return JSON.stringify(value) ?? '';
    };
    const cells = rows
      .map((row) => (Array.isArray(row) ? row : []))
      .filter((row) => row.some((c) => cellText(c).trim() !== ''));
    if (cells.length === 0) return '';
    const width = Math.max(...cells.map((row) => row.length));
    const normalized = cells.map((row) =>
      Array.from({ length: width }, (_, i) =>
        cellText(row[i]).replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim(),
      ),
    );
    const [header, ...body] = normalized;
    const separator = header.map(() => '---');
    return [header, separator, ...body]
      .map((row) => `| ${row.join(' | ')} |`)
      .join('\n');
  }

  /**
   * 旧版 .doc（OLE 二进制，2026-10-19 新增）：word-extractor 提取正文纯文本。
   * 注意：仅纯文本，不含标题层级 / 表格 / 图片。
   */
  private async docToMarkdown(buffer: Buffer): Promise<string> {
    const extractor = new WordExtractor();
    const doc = await extractor.extract(buffer);
    return doc.getBody() ?? '';
  }

  /**
   * 修复 multipart 中文文件名乱码：busboy 按 latin1 解析文件名头，
   * UTF-8 字节会被拆成重码字符；重解码成功（无替换符）时采用，否则保留原值。
   */
  private fixFilenameEncoding(name: string): string {
    const reDecoded = Buffer.from(name, 'latin1').toString('utf8');
    return reDecoded.includes('\uFFFD') ? name : reDecoded;
  }

  /** 取小写扩展名（含点）；无扩展名返回空串 */
  private getExtension(name: string): string {
    const dot = name.lastIndexOf('.');
    return dot > 0 ? name.slice(dot).toLowerCase() : '';
  }
}
