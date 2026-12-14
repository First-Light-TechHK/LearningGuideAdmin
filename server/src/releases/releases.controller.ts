import {
  Body,
  Controller,
  type CallHandler,
  type ExecutionContext,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  HttpStatus,
  Injectable,
  Optional,
  type NestInterceptor,
  PayloadTooLargeException,
  ParseIntPipe,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  UnauthorizedException,
  BadRequestException,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { catchError } from 'rxjs';
import { ReleasePackagesService } from './release-packages.service';
import { PACKAGE_BYTES } from './release-package';
import type { Request, Response } from 'express';
import { ReleasesService } from './releases.service';
import { CreateReleaseDto } from './dto/create-release.dto';
import { ActivateReleaseDto } from './dto/activate-release.dto';
import { TeachingCardsService } from './teaching-cards.service';
import {
  readTeachingWorkbook,
  readTeachingWorkbookSheets,
  isTextSheet,
  selectedWorkbookKinds,
  sheetKind,
  teachingWorkbookExample,
  workbookKinds,
  teachingWorkbook,
  writeTeachingTransferWorkbook,
} from './teaching-import-files';
import type { SheetRow } from './teaching-sheet-rows';
import { FilesService } from '../files/files.service';
import { TeachingImportError } from './teaching-import-issues';
import {
  TEACHING_CHUNK_BYTES,
  TeachingWorkbookUploadService,
} from './teaching-workbook-upload.service';

const inlineWorkbookBytes = 16 * 1024 * 1024;

@Injectable()
class TeachingUploadLimit implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    const path = context.switchToHttp().getRequest<Request>().path;
    const chunk = path.includes('/transfer/') && path.includes('/chunks/');
    return next.handle().pipe(
      catchError((error: unknown) => {
        if (error instanceof PayloadTooLargeException) {
          throw new TeachingImportError(
            chunk
              ? [{ code: 'workbookChunkInvalid' }]
              : [{ code: 'fileSize', limit: 16 }],
          );
        }
        throw error;
      }),
    );
  }
}

const teachingWorkbookUpload = FileInterceptor('file', {
  limits: {
    fileSize: inlineWorkbookBytes + 1,
    files: 1,
    fields: 1,
    fieldSize: 256 * 1024,
  },
});

function sendTeachingFile(
  response: Response,
  filename: string,
  buffer: Buffer,
) {
  response.setHeader(
    'Content-Disposition',
    "attachment; filename*=UTF-8''" + encodeURIComponent(filename),
  );
  response
    .type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .send(buffer);
}

type TeachingCardRequest = Request & { employee?: { employeeId: string } };
type WorkbookPick = {
  kind?: unknown;
  row?: unknown;
  id?: unknown;
  revision?: unknown;
  binding?: unknown;
};

function employeeId(request: TeachingCardRequest): string {
  if (!request.employee?.employeeId) throw new UnauthorizedException();
  return request.employee.employeeId;
}

/**
 * §5.1.4 发布与版本。
 * 路由跨 courses 与 releases 两组，故用空前缀 + 完整相对路径声明。
 */
@Controller()
export class ReleasesController {
  constructor(
    private readonly releasesService: ReleasesService,
    private readonly teachingCards: TeachingCardsService,
    private readonly packages: ReleasePackagesService,
    _files: FilesService,
    @Optional()
    private readonly workbookUploads?: TeachingWorkbookUploadService,
  ) {}

  @Get('releases/:releaseId/package')
  async downloadPackage(
    @Param('releaseId') id: string,
    @Req() request: TeachingCardRequest,
    @Res() res: Response,
  ) {
    const { buffer, filename } = await this.packages.download(
      id,
      request.employee?.employeeId,
    );
    res.setHeader(
      'Content-Disposition',
      "attachment; filename*=UTF-8''" + encodeURIComponent(filename),
    );
    res.type('application/zip').send(buffer);
  }

  @Get('courses/:id/knowledge-draft-package')
  async downloadDraftPackage(
    @Param('id') id: string,
    @Req() request: TeachingCardRequest,
    @Res() res: Response,
  ) {
    const { buffer, filename } = await this.packages.downloadDraft(
      id,
      request.employee?.employeeId,
    );
    res.setHeader(
      'Content-Disposition',
      "attachment; filename*=UTF-8''" + encodeURIComponent(filename),
    );
    res.type('application/zip').send(buffer);
  }

  @Post('courses/:id/knowledge-migration/:action')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: PACKAGE_BYTES + 1, files: 1 },
    }),
  )
  async migrateKnowledge(
    @Param('id') id: string,
    @Param('action') action: string,
    @Req() request: TeachingCardRequest,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    if (!file || !['preview', 'apply'].includes(action))
      throw new BadRequestException('请选择知识版本 ZIP');
    return this.packages.migrate(
      id,
      file.buffer,
      action === 'apply',
      employeeId(request),
    );
  }

  @Post('courses/:id/release-package/:action')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: PACKAGE_BYTES + 1, files: 1 },
    }),
  )
  async importPackage(
    @Param('id') id: string,
    @Param('action') action: string,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    if (!file || !['preview', 'apply'].includes(action))
      throw new BadRequestException('请选择知识版本 ZIP');
    return this.packages.import(id, file.buffer, action === 'apply');
  }

  @Get('courses/:id/teaching-cards')
  async listTeachingCards(
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { stamp, entries } = await this.teachingCards.listWithStamp(id);
    res.setHeader('X-Workspace-Stamp', stamp);
    return entries;
  }

  @Get('courses/:id/teaching-cards/applications')
  listApplications(@Param('id') id: string) {
    return this.teachingCards.listApplications(id);
  }

  @Get('courses/:id/teaching-cards/import/deleted-codes')
  deletedReferenceCodes(@Param('id') id: string) {
    return this.teachingCards.deletedReferenceCodes(id);
  }

  @Get('courses/:id/teaching-cards/templates/:kind')
  async teachingTemplate(
    @Param('kind') kind: string,
    @Query('lang') lang: string,
    @Res() response: Response,
    @Query('kinds') kinds?: string,
  ) {
    if (kind === 'workbook' || kind === 'example') {
      const selected =
        kinds === undefined
          ? workbookKinds
          : selectedWorkbookKinds(kinds.split(','));
      sendTeachingFile(
        response,
        kind === 'example'
          ? 'Teaching Entries Example.xlsx'
          : 'Teaching Entries.xlsx',
        kind === 'example'
          ? await teachingWorkbookExample(selected)
          : await writeTeachingTransferWorkbook(
              selected.map((kind) => ({ kind, rows: [] })),
            ),
      );
      return;
    }
    const type = sheetKind(kind);
    sendTeachingFile(
      response,
      type === 'concept' ? 'Definitions.xlsx' : 'Professor Q&A.xlsx',
      teachingWorkbook(type, [], lang === 'zh-CN'),
    );
  }

  @Post('courses/:id/teaching-cards/export/:kind')
  async downloadCurrentTeaching(
    @Param('id') id: string,
    @Param('kind') kind: string,
    @Query('lang') lang: string,
    @Body('ids') ids: unknown,
    @Body('sheets') sheets: unknown,
    @Res() response: Response,
    @Body('includeRelated') includeRelated?: boolean,
    @Body('previewOnly') previewOnly?: boolean,
    @Body('digest') digest?: string,
  ) {
    if (kind === 'workbook') {
      if (previewOnly === true) {
        const result = await this.teachingCards.previewDownload(id, sheets);
        response.json({ success: true, data: result });
        return;
      }
      if (includeRelated === true && typeof digest !== 'string')
        throw new BadRequestException('TEACHING_TRANSFER_SELECTION');
      const { filename, buffer } =
        await this.teachingCards.downloadTeachingWorkbook(
          id,
          sheets,
          includeRelated === true,
          digest,
        );
      sendTeachingFile(response, filename, buffer);
      return;
    }
    const type = sheetKind(kind);
    const { filename, buffer } = await this.teachingCards.download(
      id,
      type,
      ids,
      lang === 'zh-CN',
    );
    sendTeachingFile(response, filename, buffer);
  }

  private transfers() {
    if (!this.workbookUploads)
      throw new BadRequestException('TEACHING_SHEET_INVALID');
    return this.workbookUploads;
  }

  @Post('courses/:id/teaching-cards/transfer')
  startWorkbook(
    @Param('id') id: string,
    @Req() request: TeachingCardRequest,
    @Body('fileName') name: unknown,
    @Body('bytes') bytes: unknown,
    @Body('kinds') kinds: unknown,
  ) {
    return this.transfers().start(id, employeeId(request), name, bytes, kinds);
  }

  @Put('courses/:id/teaching-cards/transfer/:token/chunks/:index')
  @UseInterceptors(
    TeachingUploadLimit,
    FileInterceptor('chunk', {
      limits: { fileSize: TEACHING_CHUNK_BYTES + 1, files: 1, fields: 0 },
    }),
  )
  appendWorkbook(
    @Param('id') id: string,
    @Param('token') token: string,
    @Param('index', ParseIntPipe) index: number,
    @Req() request: TeachingCardRequest,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.transfers().append(
      id,
      employeeId(request),
      token,
      index,
      file?.buffer,
    );
  }

  @Post('courses/:id/teaching-cards/transfer/:token/finish')
  finishWorkbook(
    @Param('id') id: string,
    @Param('token') token: string,
    @Req() request: TeachingCardRequest,
  ) {
    return this.transfers().finish(id, employeeId(request), token);
  }

  @Get('courses/:id/teaching-cards/transfer/:token')
  workbookStatus(
    @Param('id') id: string,
    @Param('token') token: string,
    @Req() request: TeachingCardRequest,
  ) {
    return this.transfers().status(id, employeeId(request), token);
  }

  @Get('courses/:id/teaching-cards/transfer/:token/images/:row')
  async workbookImage(
    @Param('id') id: string,
    @Param('token') token: string,
    @Param('row', ParseIntPipe) row: number,
    @Req() request: TeachingCardRequest,
    @Res() response: Response,
  ) {
    const { bytes, extension } = await this.transfers().image(
      id,
      employeeId(request),
      token,
      row,
    );
    response
      .type(extension)
      .set('Cache-Control', 'private, no-store')
      .send(bytes);
  }

  @Post('courses/:id/teaching-cards/transfer/:token/cancel')
  cancelWorkbook(
    @Param('id') id: string,
    @Param('token') token: string,
    @Req() request: TeachingCardRequest,
  ) {
    return this.transfers().cancel(id, employeeId(request), token);
  }

  @Patch('courses/:id/teaching-cards/transfer/:token/review')
  reviewWorkbook(
    @Param('id') id: string,
    @Param('token') token: string,
    @Req() request: TeachingCardRequest,
    @Body('targets') targets: unknown,
  ) {
    return this.transfers().review(id, employeeId(request), token, targets);
  }

  @Post('courses/:id/teaching-cards/transfer/:token/apply')
  applyWorkbook(
    @Param('id') id: string,
    @Param('token') token: string,
    @Req() request: TeachingCardRequest,
    @Body('selection') selection: unknown,
  ) {
    return this.transfers().apply(
      id,
      employeeId(request),
      token,
      selection,
      false,
    );
  }

  @Patch('courses/:id/teaching-cards/transfer/:token/apply')
  updateWorkbook(
    @Param('id') id: string,
    @Param('token') token: string,
    @Req() request: TeachingCardRequest,
    @Body('selection') selection: unknown,
  ) {
    return this.transfers().apply(
      id,
      employeeId(request),
      token,
      selection,
      true,
    );
  }

  @Get('courses/:id/teaching-cards/:entryId/reference-usage')
  referenceUsage(
    @Param('id') id: string,
    @Param('entryId') entryId: string,
    @Query('revision', ParseIntPipe) revision: number,
  ) {
    return this.teachingCards.deleteSelection(
      id,
      [{ id: entryId, revision }],
      true,
    );
  }

  @Post('courses/:id/teaching-cards/sheets/:kind/preview')
  @UseInterceptors(TeachingUploadLimit, teachingWorkbookUpload)
  async previewTeachingSheet(
    @Param('id') id: string,
    @Param('kind') kind: string,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    if (kind === 'workbook') {
      const { sheets, skippedSheets } = await readTeachingWorkbookSheets(
        this.sheetBuffer(file),
        undefined,
        false,
      );
      return {
        ...(await this.teachingCards.previewTeachingWorkbook(
          id,
          sheets.filter((sheet) => isTextSheet(sheet.kind)),
        )),
        skippedSheets,
      };
    }
    const type = sheetKind(kind);
    return this.teachingCards.previewTeachingSheet(
      id,
      type,
      await readTeachingWorkbook(type, this.sheetBuffer(file)),
    );
  }

  @Post('courses/:id/teaching-cards/sheets/:kind/apply')
  @UseInterceptors(TeachingUploadLimit, teachingWorkbookUpload)
  async applyTeachingSheet(
    @Param('id') id: string,
    @Param('kind') kind: string,
    @Body('selection') raw: string,
    @Req() request: TeachingCardRequest,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.applySheet(id, kind, raw, request, file, false);
  }

  @Patch('courses/:id/teaching-cards/sheets/:kind/apply')
  @UseInterceptors(TeachingUploadLimit, teachingWorkbookUpload)
  async updateTeachingSheet(
    @Param('id') id: string,
    @Param('kind') kind: string,
    @Body('selection') raw: string,
    @Req() request: TeachingCardRequest,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.applySheet(id, kind, raw, request, file, true);
  }

  private async applySheet(
    id: string,
    kind: string,
    raw: string,
    request: TeachingCardRequest,
    file: Express.Multer.File | undefined,
    updatesOnly: boolean,
  ) {
    const picks = this.sheetSelection(raw);
    const employee = employeeId(request);
    const stamp = request.get('X-Workspace-Stamp');
    if (kind === 'workbook') {
      const { sheets } = await readTeachingWorkbookSheets(
        this.sheetBuffer(file),
        undefined,
        false,
      );
      const kinds = [...new Set(picks.map((pick) => sheetKind(pick?.kind)))];
      const selections = kinds.map((kind) => {
        const sheet = sheets.find(
          (sheet) => sheet.kind === kind && !sheet.invalid,
        );
        if (!sheet) throw new BadRequestException('TEACHING_SHEET_INVALID');
        return {
          kind,
          items: this.sheetItems(
            sheet.rows,
            picks.filter((pick) => pick.kind === kind),
          ),
        };
      });
      return this.teachingCards.importTeachingWorkbook(
        id,
        selections,
        updatesOnly,
        employee,
        stamp,
      );
    }
    const type = sheetKind(kind);
    const rows = await readTeachingWorkbook(type, this.sheetBuffer(file));
    return this.teachingCards.importTeachingSheet(
      id,
      type,
      this.sheetItems(rows, picks),
      updatesOnly,
      employee,
      stamp,
    );
  }

  private sheetSelection(raw: string) {
    let selection: unknown;
    try {
      selection = JSON.parse(raw);
    } catch {
      throw new BadRequestException('TEACHING_SHEET_INVALID');
    }
    if (!Array.isArray(selection) || !selection.length)
      throw new BadRequestException('TEACHING_SHEET_INVALID');
    return selection as WorkbookPick[];
  }

  private sheetItems(rows: SheetRow[], picks: WorkbookPick[]) {
    if (
      picks.length > rows.length ||
      new Set(picks.map((pick) => pick?.row)).size !== picks.length
    )
      throw new BadRequestException('TEACHING_SHEET_INVALID');
    return picks.map((pick) => {
      const found = rows.find((row) => row.row === pick?.row);
      if (!found || found.errors.length)
        throw new BadRequestException('TEACHING_SHEET_INVALID');
      return {
        row: found.row,
        values: found.values,
        similarQuestionsOmitted: found.similarQuestionsOmitted,
        id: pick.id,
        revision: pick.revision,
        binding: pick.binding,
        dependencies: found.dependencies,
      };
    });
  }

  private sheetBuffer(file?: Express.Multer.File) {
    if (!file || !/\.xlsx$/i.test(file.originalname))
      throw new TeachingImportError([
        { code: file ? 'fileType' : 'fileMissing', expected: '.xlsx' },
      ]);
    return file.buffer;
  }

  @Post('courses/:id/teaching-cards/deletion-preview')
  previewTeachingCardDeletion(
    @Param('id') id: string,
    @Body('items') items: unknown,
    @Headers('x-workspace-stamp') stamp?: string,
  ) {
    return this.teachingCards.deleteSelection(id, items, true, stamp);
  }

  @Delete('courses/:id/teaching-cards')
  deleteTeachingCards(
    @Param('id') id: string,
    @Body('items') items: unknown,
    @Headers('x-workspace-stamp') stamp?: string,
  ) {
    return this.teachingCards.deleteSelection(id, items, false, stamp);
  }

  @Get('courses/:id/teaching-references')
  listTeachingReferences(@Param('id') id: string) {
    return this.teachingCards.listReferences(id);
  }

  @Post('courses/:id/teaching-cards')
  createTeachingCard(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() request: TeachingCardRequest,
  ) {
    return this.teachingCards.save(
      id,
      undefined,
      undefined,
      body,
      employeeId(request),
      request.get('X-Workspace-Stamp'),
    );
  }

  @Patch('courses/:id/teaching-cards/:cardId')
  updateTeachingCard(
    @Param('id') id: string,
    @Param('cardId') cardId: string,
    @Body('revision', ParseIntPipe) revision: number,
    @Body('draft') draft: unknown,
    @Req() request: TeachingCardRequest,
  ) {
    return this.teachingCards.save(
      id,
      cardId,
      revision,
      draft,
      employeeId(request),
      request.get('X-Workspace-Stamp'),
    );
  }

  @Post('courses/:id/teaching-cards/save-with-related')
  saveTeachingCardWithRelated(
    @Param('id') courseId: string,
    @Body()
    body: { id?: string; revision?: number; draft: unknown; related: unknown },
    @Req() request: TeachingCardRequest,
  ) {
    if (
      !body ||
      (body.id !== undefined &&
        (typeof body.id !== 'string' ||
          !body.id ||
          !Number.isSafeInteger(body.revision))) ||
      !Array.isArray(body.related)
    )
      throw new BadRequestException('INVALID_TEACHING_CARD');
    return this.teachingCards.save(
      courseId,
      body.id,
      body.revision,
      body.draft,
      employeeId(request),
      request.get('X-Workspace-Stamp'),
      body.related,
    );
  }

  @Post('courses/:id/release')
  publish(
    @Param('id') id: string,
    @Body() dto: CreateReleaseDto,
    @Body('teachingPackage') retiredPackage: unknown,
  ) {
    if (retiredPackage !== undefined)
      throw new BadRequestException('创建版本仅支持填写修订说明');
    return this.releasesService.publish(id, dto);
  }

  @Post('courses/:id/activate-release')
  activate(@Param('id') id: string, @Body() dto: ActivateReleaseDto) {
    return this.releasesService.activate(id, dto);
  }

  /** Set Live（§3.4.4，2026-10-20 新增）：轻量切换上线指针，不重建草稿 */
  @Post('courses/:id/set-live')
  setLive(@Param('id') id: string, @Body() dto: ActivateReleaseDto) {
    return this.releasesService.setLive(id, dto);
  }

  @Get('courses/:id/releases')
  findAllByCourse(@Param('id') id: string) {
    return this.releasesService.findAllByCourse(id);
  }

  @Get('releases/:releaseId')
  findOne(@Param('releaseId') releaseId: string) {
    return this.releasesService.findByReleaseId(releaseId);
  }

  @Post('releases/:releaseId/rebuild-index')
  @HttpCode(HttpStatus.ACCEPTED)
  rebuildIndex(@Param('releaseId') releaseId: string) {
    return this.releasesService.rebuildIndex(releaseId);
  }

  /**
   * 导出 Release 快照为 ZIP（方案 B，2026-10-30 新增）。
   * VIEW 权限即可；纯读，不改动任何 Release / Course 状态。
   * ZIP 根目录每页一个文件；有图片的页面为 DOCX，其余为 MD。
   */
  @Get('releases/:releaseId/export')
  @Header('Content-Type', 'application/zip')
  async exportZip(
    @Param('releaseId') releaseId: string,
    @Req() request: TeachingCardRequest,
    @Res() res: Response,
  ) {
    const { buffer, filename } =
      await this.releasesService.exportZip(releaseId);
    await this.packages.recordReleaseDownload(
      releaseId,
      request.employee?.employeeId,
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    );
    res.setHeader('Content-Length', buffer.length);
    res.send(buffer);
  }

  /** 删除版本（§3.4.5，2026-10-20 新增）：Live / 后台测试所选版本返回 409 */
  @Delete('releases/:releaseId')
  remove(@Param('releaseId') releaseId: string) {
    return this.releasesService.remove(releaseId);
  }
}
