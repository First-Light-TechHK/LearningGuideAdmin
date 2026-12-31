import { publishedAssessmentLinks } from '../ks/published-assessments';
import { applicationLinks } from '../ks/contract/application-link';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
  PayloadTooLargeException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { lockCourseRow } from '../prisma/course-lock';
import { PrismaService } from '../prisma/prisma.service';
import { readTable, tableLimits } from '../ks/contract/reference-table';
import {
  bookReferenceLabel,
  isBookSource,
  readLectureReferences,
  referenceContentIdentity,
  teachingReferenceCatalogue,
  wikiTeachingReferenceIds,
} from '../ks/contract/teaching-references';
import { cleanProfessorQa } from '../ks/contract/professor-qa-content';
import {
  expandReferenceCard,
  hasReferenceContent,
  referenceWordMath,
  storeReferenceContent,
} from './reference-card-content';
import {
  selectedSheetKinds,
  selectedWorkbookKinds,
  isTextSheet,
  isReferenceSheet,
  type ReferenceSheetKind,
  workbookRowLimit,
  writeTeachingTransferWorkbook,
  TEACHING_BATCH_LIMIT,
  TEACHING_SHEET_BYTES,
  TEACHING_WORKBOOK_ROW_LIMIT,
  teachingWorkbook,
  type SheetKind,
  type WorkbookSheet,
  type WorkbookKind,
  type SheetOutput,
} from './teaching-import-files';
import { FilesService } from '../files/files.service';
import {
  TeachingImportError,
  WorkbookCommitUnconfirmed,
} from './teaching-import-issues';
import {
  referenceImageBytes,
  referenceTransferLimits,
} from './teaching-reference-limits';
import {
  referenceDocument,
  type ReferenceDocumentRow,
  type ReferenceKind,
} from './teaching-reference-document';
import {
  cellKey,
  fingerprintReference,
  portableTeachingCells,
  portableSheetBody,
  prepareSheetRow,
  sheetReferences,
  splitSimilarQuestions,
  transferHash,
  teachingCells,
  type SheetRow,
} from './teaching-sheet-rows';
import {
  mergeApprovedCards,
  teachingPackageBase,
} from './teaching-card-publication';
import type { LectureReference } from '../ks/contract/teaching-references';

import {
  exportSelection,
  questionMetadata,
  linkedWorkbook,
  misunderstandingValues,
  planLinkedRows,
  selectedLinkedRows,
  sheetBinding,
  sheetQuestionPurpose,
  type Overrides,
} from './teaching-misunderstandings';

type TransferPick = {
  kind: WorkbookKind;
  row: number;
  id?: string;
  revision?: number;
  binding?: string;
};
type ReferenceTransferRow = {
  row: SheetRow;
  kind: ReferenceSheetKind;
  status: 'new' | 'update' | 'same' | 'invalid' | 'duplicate' | 'recreate';
  target?: Awaited<ReturnType<TeachingCardsService['list']>>[number];
  issues: NonNullable<SheetRow['issues']>;
  ref?: LectureReference;
};

const LEGACY_CARD_TYPES = [
  'frame',
  'lens',
  'source',
  'boundary',
  'teaching_move',
];
const CARD_TYPES = [
  'concept',
  'misreading',
  'professor_qa',
  ...LEGACY_CARD_TYPES,
];
const CATEGORIES = [
  '*',
  'factual_recall',
  'concept_framework',
  'interpretive_application',
];

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new BadRequestException('INVALID_TEACHING_CARD');
  return value as Record<string, unknown>;
}

function string(value: unknown, limit: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit)
    throw new BadRequestException('INVALID_TEACHING_CARD');
  return value.trim();
}

function optionalText(value: unknown, limit: number) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > limit)
    throw new BadRequestException('INVALID_TEACHING_CARD');
  return value.trim();
}

function bookWorkbookValues(ref: LectureReference): string[] {
  return [
    ref.code ?? '',
    ref.title ?? ref.label,
    ref.author ?? '',
    ref.value,
    ref.sourceUrl ?? '',
  ];
}

function strings(value: unknown, max: number, limit = 400) {
  if (!Array.isArray(value) || value.length > max)
    throw new BadRequestException('INVALID_TEACHING_CARD');
  return (value as unknown[]).map((item) => string(item, limit));
}

function similarQuestionsOf(value: unknown) {
  if (value === undefined) return undefined;
  if (
    !Array.isArray(value) ||
    !value.every((line: unknown) => typeof line === 'string')
  )
    throw new BadRequestException('INVALID_TEACHING_CARD');
  return value.flatMap(splitSimilarQuestions);
}

function draftOf(value: unknown, id: string): Prisma.InputJsonObject {
  const data = object(cleanProfessorQa(expandReferenceCard(value, id)));
  const type = string(data.type, 30);
  const inputPayload = object(data.approvedPayload);
  if (type === 'misunderstanding') {
    const name = string(inputPayload.misunderstandingName, 200);
    const description = optionalText(
      inputPayload.misunderstandingDescription,
      4000,
    );
    const answerMd = string(inputPayload.answerMd, 12000);
    const definitionIds = strings(inputPayload.definitionIds ?? [], 30, 100);
    const parentId = optionalText(inputPayload.parentId, 100);
    const applications = applicationLinks(inputPayload.applicationLinks);
    if (
      inputPayload.applicationLinks !== undefined &&
      (!Array.isArray(inputPayload.applicationLinks) ||
        applications.length !== inputPayload.applicationLinks.length ||
        applications.length > 200 ||
        new Set(applications.map((link) => JSON.stringify(link))).size !==
          applications.length)
    )
      throw new BadRequestException('INVALID_APPLICATION_LINK');
    const sourcePageId = optionalText(inputPayload.sourcePageId, 100);
    const evidence = strings(data.evidence ?? [], 1, 3200);
    const input = inputPayload.followUps ?? [];
    if (!Array.isArray(input) || input.length > 30)
      throw new BadRequestException('INVALID_TEACHING_CARD');
    const followUps = (input as unknown[]).map((item) => {
      const entry = object(item);
      const depth = string(entry.depth, 10);
      if (!['low', 'medium', 'high'].includes(depth))
        throw new BadRequestException('INVALID_TEACHING_CARD');
      return { cardId: string(entry.cardId, 100), depth };
    });
    const links = [
      ...definitionIds,
      ...followUps.map((entry) => entry.cardId),
      ...(parentId ? [parentId] : []),
    ];
    if (links.includes(id) || new Set(links).size !== links.length)
      throw new BadRequestException('INVALID_TEACHING_CARD');
    return {
      type,
      topic: '*',
      conceptId: id,
      canonicalPoint: answerMd.slice(0, 2000),
      bilingual: {
        conceptLabel: { en: name, zh: name },
        summary: { en: description, zh: description },
        triggers: { en: [], zh: [] },
      },
      approvedPayload: {
        misunderstandingName: name,
        misunderstandingDescription: description,
        answerMd,
        definitionIds,
        followUps,
        ...(parentId && { parentId }),
        ...(applications.length && { applicationLinks: applications }),
        ...(sourcePageId && evidence.length && { sourcePageId }),
      },
      evidence,
      links,
      useWhen: ['*'],
      doNotUseWhen: [],
      priority: 10,
    };
  }
  const similarQuestions =
    type === 'professor_qa'
      ? similarQuestionsOf(inputPayload.similarQuestions)
      : undefined;
  if (type === 'ref_obj') {
    const bilingual = object(data.bilingual);
    const names = object(bilingual.conceptLabel);
    const summaries = object(bilingual.summary);
    const name = {
      en: optionalText(names.en, 100),
      zh: optionalText(names.zh, 100),
    };
    const primaryName = name.en || name.zh;
    if (!primaryName) throw new BadRequestException('INVALID_TEACHING_CARD');
    const summary = {
      en: optionalText(summaries.en, 2000),
      zh: optionalText(summaries.zh, 2000),
    };
    const primarySummary = summary.en || summary.zh;
    if (!primarySummary)
      throw new BadRequestException('REFERENCE_SUMMARY_REQUIRED');
    const customLabel = optionalText(inputPayload.displayName, 350);
    const source = object(
      Array.isArray(inputPayload.refObjects)
        ? inputPayload.refObjects[0]
        : null,
    );
    const book = source.kind === 'book';
    const code = string(
      book && !inputPayload.code ? 'BK-' + id : inputPayload.code,
      80,
    ).normalize('NFKC');
    const sourceUrl = book ? optionalText(source.sourceUrl, 2048) : '';
    const reference = {
      id,
      kind: source.kind,
      value: source.value,
      requires: [],
      code,
      label:
        customLabel ||
        (book
          ? bookReferenceLabel(primaryName, code)
          : [code, primaryName].join(' · ')),
      ...(book && {
        title: primaryName,
        author: string(source.author, 200),
        ...(sourceUrl && { sourceUrl }),
      }),
    };
    try {
      readLectureReferences({ refObjects: [reference] });
    } catch {
      throw new BadRequestException('INVALID_TEACHING_CARD');
    }
    if (reference.label.length > 350 || /[\r\n]/.test(code))
      throw new BadRequestException('INVALID_TEACHING_CARD');
    return {
      type,
      topic: '*',
      conceptId: id,
      canonicalPoint: primarySummary,
      bilingual: {
        conceptLabel: { ...name, en: primaryName },
        summary: { ...summary, en: primarySummary },
        triggers: { en: [], zh: [] },
      },
      approvedPayload: {
        code,
        displayName: customLabel,
        refObjects: [reference],
        aliases: strings(inputPayload.aliases ?? [], 80, 80),
      } as Prisma.InputJsonObject,
      evidence: [],
      useWhen: ['*'],
      priority: 10,
      links: [],
      doNotUseWhen: [],
    };
  }
  if (type === 'concept' && inputPayload.definitionName !== undefined) {
    const definitionName = string(inputPayload.definitionName, 100);
    const answerMd = string(inputPayload.answerMd, 12000);
    const prose = answerMd.replace(
      /!?\[[^\]]*\]\([^)]*\)|\$\$[\s\S]*?\$\$|\$[^$\n]+\$/g,
      '',
    );
    const evidence = strings(data.evidence ?? [], 8, 3200);
    if (!/\p{L}/u.test(prose))
      throw new BadRequestException('INVALID_TEACHING_CARD');
    const sourcePageId = evidence.length
      ? optionalText(inputPayload.sourcePageId, 100)
      : undefined;
    let refs;
    try {
      refs = readLectureReferences(inputPayload);
    } catch {
      throw new BadRequestException('INVALID_TEACHING_CARD');
    }
    const summary = prose.trim().slice(0, 2000);
    return {
      type,
      topic: '*',
      conceptId: id,
      canonicalPoint: summary,
      bilingual: {
        conceptLabel: { en: definitionName, zh: '' },
        summary: { en: summary, zh: '' },
        triggers: { en: [], zh: [] },
      },
      approvedPayload: {
        definitionName,
        answerMd,
        ...(sourcePageId ? { sourcePageId } : {}),
        refObjects: refs.map((ref) => ({ ...ref })),
      },
      evidence,
      useWhen: ['*'],
      doNotUseWhen: [],
      priority: 10,
      links: [],
    };
  }
  if (type === 'professor_qa' && inputPayload.question !== undefined) {
    const question = string(inputPayload.question, 400);
    const answerMd = string(inputPayload.answerMd, 12000);
    const triggers: { en: string[]; zh: string[] } = { en: [], zh: [] };
    const previous = object(data.bilingual ?? {});
    const previousName = object(previous.conceptLabel ?? {});
    const chineseQuestion = /\p{Script=Han}/u.test(question);
    triggers[chineseQuestion ? 'zh' : 'en'].push(question);
    const conceptLabel = {
      en: optionalText(previousName.en, 400) || question,
      zh:
        optionalText(previousName.zh, 400) || (chineseQuestion ? question : ''),
    };
    const useWhen = strings(data.useWhen ?? ['*'], 4, 40);
    const priority = data.priority ?? 10;
    if (
      !useWhen.length ||
      useWhen.some((item) => !CATEGORIES.includes(item)) ||
      typeof priority !== 'number' ||
      !Number.isInteger(priority) ||
      priority < 0 ||
      priority > 100
    )
      throw new BadRequestException('INVALID_TEACHING_CARD');
    let references;
    try {
      references = readLectureReferences(inputPayload);
    } catch {
      throw new BadRequestException('INVALID_TEACHING_CARD');
    }
    return {
      type,
      topic: string(data.topic ?? '*', 100),
      conceptId: string(data.conceptId || id, 100),
      canonicalPoint: answerMd.slice(0, 2000),
      bilingual: {
        conceptLabel,
        summary: {
          en: answerMd.slice(0, 2000),
          zh: /\p{Script=Han}/u.test(answerMd) ? answerMd.slice(0, 2000) : '',
        },
        triggers,
      },
      approvedPayload: {
        question,
        ...(inputPayload.socraticOnly === true && { socraticOnly: true }),
        ...(similarQuestions !== undefined && { similarQuestions }),
        answerMd,
        refObjects: references.map((ref) => ({ ...ref })),
      },
      evidence: strings(data.evidence ?? [], 8, 3200),
      useWhen,
      priority,
      links: strings(data.links ?? [], 20, 100),
      doNotUseWhen: strings(data.doNotUseWhen ?? [], 30),
    };
  }
  const useWhen = strings(data.useWhen, 4, 40);
  const priority = data.priority;
  if (
    !CARD_TYPES.includes(type) ||
    !useWhen.length ||
    useWhen.some((entry) => !CATEGORIES.includes(entry)) ||
    typeof priority !== 'number' ||
    !Number.isInteger(priority) ||
    priority < 0 ||
    priority > 100
  )
    throw new BadRequestException('INVALID_TEACHING_CARD');
  const bilingual = object(data.bilingual);
  const conceptLabel = object(bilingual.conceptLabel);
  const summary = object(bilingual.summary);
  const triggers = object(bilingual.triggers);
  const englishTriggers = strings(triggers.en ?? [], 30);
  const chineseTriggers = strings(triggers.zh ?? [], 30);
  const payload = object(data.approvedPayload);
  const evidence = strings(data.evidence, 8, 3200);
  if (!evidence.length || JSON.stringify(payload).length > 12000)
    throw new BadRequestException('INVALID_TEACHING_CARD');
  if (
    type === 'professor_qa' &&
    (typeof payload.answerMd !== 'string' ||
      !payload.answerMd.trim() ||
      englishTriggers.length + chineseTriggers.length === 0)
  )
    throw new BadRequestException('INVALID_TEACHING_CARD');
  return {
    type,
    topic: string(data.topic, 100),
    conceptId: string(data.conceptId, 100),
    canonicalPoint: string(data.canonicalPoint, 2000),
    bilingual: {
      conceptLabel: {
        en: string(conceptLabel.en, 100),
        zh: optionalText(conceptLabel.zh, 100),
      },
      summary: {
        en: string(summary.en, 2000),
        zh: optionalText(summary.zh, 2000),
      },
      triggers: { en: englishTriggers, zh: chineseTriggers },
    },
    approvedPayload: {
      ...(payload as Prisma.InputJsonObject),
      ...(similarQuestions !== undefined && { similarQuestions }),
    },
    useWhen,
    doNotUseWhen: strings(data.doNotUseWhen, 30),
    links: strings(data.links, 20, 100),
    evidence,
    priority,
  };
}

@Injectable()
export class TeachingCardsService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly files?: FilesService,
  ) {}

  private imageBytes(courseId: string, name: string) {
    return (
      this.files?.getImage(courseId, name).then((image) => image?.bytes) ??
      Promise.resolve(undefined)
    );
  }

  async download(
    courseId: string,
    kind: SheetKind | ReferenceKind,
    ids: unknown,
    chinese: boolean,
  ) {
    if (
      !Array.isArray(ids) ||
      !ids.length ||
      !ids.every((id: unknown) => typeof id === 'string') ||
      new Set(ids).size !== ids.length
    )
      throw new BadRequestException('TEACHING_TRANSFER_SELECTION');
    const selected = ids;
    const isSheet = kind === 'concept' || kind === 'professor_qa';
    if (
      selected.length >
      (isSheet ? TEACHING_BATCH_LIMIT : referenceTransferLimits[kind].rows)
    )
      throw new PayloadTooLargeException('TEACHING_TRANSFER_TOO_LARGE');
    const { title, entries, authored } = await this.prisma.$transaction(
      async (tx) => {
        const course = await tx.course.findUniqueOrThrow({
          where: { id: courseId },
          select: { title: true },
        });
        const entries = await tx.tutorTeachingCard.findMany({
          where: { courseId, id: { in: selected }, deletedAt: null },
          orderBy: [
            { createdAt: { sort: 'desc', nulls: 'last' } },
            { additionPosition: 'asc' },
            { id: 'asc' },
          ],
        });
        if (entries.length !== selected.length)
          throw new BadRequestException('TEACHING_TRANSFER_SELECTION');
        return {
          title: course.title,
          entries,
          authored: isSheet
            ? await this.referenceContent(courseId, tx)
            : undefined,
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
    if (!isSheet)
      return this.downloadReferenceDocument(
        courseId,
        title,
        kind,
        entries.map((entry) => entry.draft),
        chinese,
      );
    const { sheets, dependencies } = await this.portableWorkbook(
      courseId,
      [{ kind, drafts: entries.map(({ draft }) => draft) }],
      authored,
    );
    const buffer = teachingWorkbook(
      kind,
      sheets[0].rows,
      chinese,
      dependencies,
      kind === 'professor_qa' ? questionMetadata(courseId, entries) : undefined,
    );
    if (buffer.length > TEACHING_SHEET_BYTES)
      throw new PayloadTooLargeException('TEACHING_TRANSFER_TOO_LARGE');
    const label =
      kind === 'concept'
        ? chinese
          ? '定义'
          : 'Definitions'
        : chinese
          ? '教授问答'
          : 'Professor Q&A';
    const filename =
      title.replace(/[\\/:*?"<>|\r\n]/g, '_').slice(0, 120) +
      '_' +
      label +
      '.xlsx';
    return { filename, buffer };
  }

  async previewDownload(courseId: string, input: unknown) {
    const { groups, digest } = await this.prepareDownload(
      courseId,
      input,
      true,
    );
    return { groups, digest };
  }

  async downloadTeachingWorkbook(
    courseId: string,
    input: unknown,
    includeRelated = false,
    expected?: string,
  ) {
    const { title, sheets, authored, digest } = await this.prepareDownload(
      courseId,
      input,
      includeRelated,
    );
    if (expected !== undefined && digest !== expected)
      throw new ConflictException('TEACHING_SHEET_CHANGED');
    return this.exportTeachingWorkbook(courseId, title, sheets, authored);
  }
  private async prepareDownload(
    courseId: string,
    input: unknown,
    includeRelated: boolean,
  ) {
    if (!Array.isArray(input) || !input.length)
      throw new BadRequestException('TEACHING_TRANSFER_SELECTION');
    const groups = (input as unknown[]).map(object);
    const kinds = selectedWorkbookKinds(groups.map(({ kind }) => kind));
    if (includeRelated && !kinds.includes('misunderstanding'))
      throw new BadRequestException('TEACHING_TRANSFER_SELECTION');
    const idsByKind = new Map<WorkbookKind, Set<string>>();
    for (const kind of kinds) {
      const { ids } = groups.find((group) => group.kind === kind)!;
      if (
        !Array.isArray(ids) ||
        !ids.every((id: unknown) => typeof id === 'string') ||
        new Set(ids).size !== ids.length
      )
        throw new BadRequestException('TEACHING_TRANSFER_SELECTION');
      if (ids.length > workbookRowLimit(kind))
        throw new TeachingImportError([
          { code: 'sheetRowLimit', sheet: kind, limit: workbookRowLimit(kind) },
        ]);
      idsByKind.set(kind, new Set(ids));
    }
    const ids = [...idsByKind.values()].flatMap((group) => [...group]);
    if (new Set(ids).size !== ids.length || !ids.length)
      throw new BadRequestException('TEACHING_TRANSFER_SELECTION');
    return this.prisma.$transaction(
      async (tx) => {
        const course = await tx.course.findUniqueOrThrow({
          where: { id: courseId },
          select: { title: true },
        });
        const linked = kinds.includes('misunderstanding');
        const entries = linked
          ? await this.list(courseId, tx)
          : await tx.tutorTeachingCard.findMany({
              where: { courseId, id: { in: ids }, deletedAt: null },
              orderBy: [
                { createdAt: { sort: 'desc', nulls: 'last' } },
                { additionPosition: 'asc' },
                { id: 'asc' },
              ],
            });
        if (!linked && entries.length !== ids.length)
          throw new BadRequestException('TEACHING_TRANSFER_SELECTION');
        const selection = linked
          ? exportSelection(courseId, entries, idsByKind, includeRelated)
          : undefined;
        const sheets = [...idsByKind].map(([kind, set]) => {
          const subset = entries.filter((e) => set.has(e.id));
          return {
            kind,
            drafts: subset.map((e) => e.draft),
            ...(selection &&
              kind !== 'professor_qa' &&
              !isReferenceSheet(kind) && {
                origins: subset.map(selection.origin),
              }),
            ...(kind === 'professor_qa' && questionMetadata(courseId, subset)),
            ...(kind === 'misunderstanding' &&
              selection && {
                values: subset.map((e) =>
                  misunderstandingValues(e, selection.byId),
                ),
              }),
          };
        });
        return {
          title: course.title,
          sheets,
          groups: selection?.groups,
          digest: selection?.digest,
          authored: await this.referenceContent(courseId, tx),
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  private async exportTeachingWorkbook(
    courseId: string,
    title: string,
    output: readonly {
      kind: WorkbookKind;
      drafts: readonly Prisma.JsonValue[];
      origins?: string[];
      purposes?: string[];
      values?: string[][];
    }[],
    authored?: Record<string, unknown>,
  ) {
    if (
      output.reduce((sum, sheet) => sum + sheet.drafts.length, 0) >
      TEACHING_WORKBOOK_ROW_LIMIT
    )
      throw new PayloadTooLargeException('TEACHING_TRANSFER_TOO_LARGE');
    const referenced = new Set<string>();
    const refs = sheetReferences(authored);
    for (const item of output)
      for (const row of item.values ?? []) {
        row[2] = portableSheetBody(row[2], refs, referenced);
        if (wikiTeachingReferenceIds(row[2]).length)
          throw new BadRequestException('TEACHING_TRANSFER_UNPORTABLE');
      }
    const { sheets, dependencies } = await this.portableWorkbook(
      courseId,
      output.filter(
        (
          sheet,
        ): sheet is { kind: SheetKind; drafts: readonly Prisma.JsonValue[] } =>
          isTextSheet(sheet.kind),
      ),
      authored,
      referenced,
    );
    const formatted: SheetOutput[] = [];
    let imageBytes = 0;
    for (const { kind, drafts, origins, purposes, values } of output) {
      if (kind === 'misunderstanding') {
        formatted.push({ kind, rows: values!, origins });
        continue;
      }
      if (isTextSheet(kind)) {
        formatted.push({
          ...sheets.find((sheet) => sheet.kind === kind)!,
          origins,
          purposes,
        });
        continue;
      }
      const rows: string[][] = [];
      const images: NonNullable<SheetOutput['images']>[number][] = [];
      const wordMath = new Map<number, string>();
      for (const draft of drafts) {
        const card = object(expandReferenceCard(draft, 'reference'));
        const payload = object(card.approvedPayload);
        const [ref] = readLectureReferences(payload);
        if (card.type !== 'ref_obj' || ref?.kind !== kind)
          throw new BadRequestException('TEACHING_TRANSFER_SELECTION');
        if (kind === 'book') {
          rows.push(bookWorkbookValues(ref));
          continue;
        }
        const bilingual = object(card.bilingual);
        const names = object(bilingual.conceptLabel),
          summaries = object(bilingual.summary);
        if (kind === 'image') {
          const bytes = await this.imageBytes(courseId, ref.value);
          const extension = ref.value.split('.').at(-1);
          if (!bytes || !extension)
            throw new TeachingImportError([
              { code: 'imageInvalid', reference: ref.code, field: 'Image' },
            ]);
          if (bytes.length > referenceImageBytes)
            throw new TeachingImportError([
              {
                code: 'imageSize',
                reference: ref.code,
                field: 'Image',
                limit: 8,
              },
            ]);
          imageBytes += bytes.length;
          if (imageBytes > TEACHING_SHEET_BYTES)
            throw new TeachingImportError([{ code: 'fileSize', limit: 100 }]);
          images.push({ row: rows.length, bytes, extension });
        }
        const compact = object(object(draft).approvedPayload);
        const rawFormula =
          typeof compact.value === 'string' && compact.kind === 'latex'
            ? compact.value
            : ref.value;
        const native = kind === 'latex' ? referenceWordMath(draft) : undefined;
        if (native) wordMath.set(rows.length, native.xml);
        rows.push([
          string(payload.code, 80),
          optionalText(names.en, 100) || string(names.zh, 100),
          optionalText(summaries.en, 2000) || string(summaries.zh, 2000),
          kind === 'latex' || kind === 'table' ? rawFormula : '',
        ]);
      }
      formatted.push({ kind, rows, images, wordMath });
    }
    const buffer = await writeTeachingTransferWorkbook(formatted, dependencies);
    if (buffer.length > TEACHING_SHEET_BYTES)
      throw new TeachingImportError([{ code: 'fileSize', limit: 100 }]);
    const filename =
      title.replace(/[\\/:*?"<>|\r\n]/g, '_').slice(0, 120) +
      '_Teaching Entries.xlsx';
    return { filename, buffer };
  }

  private async portableWorkbook(
    courseId: string,
    output: readonly { kind: SheetKind; drafts: readonly Prisma.JsonValue[] }[],
    authored?: Record<string, unknown>,
    referenced = new Set<string>(),
  ) {
    const refs = sheetReferences(authored);
    const sheets = output.map(({ kind, drafts }) => {
      if (drafts.length > TEACHING_BATCH_LIMIT)
        throw new PayloadTooLargeException('TEACHING_TRANSFER_TOO_LARGE');
      const rows = drafts.map((draft) => {
        const row = portableTeachingCells(kind, draft, refs, referenced);
        if (!row) throw new BadRequestException('TEACHING_TRANSFER_SELECTION');
        if (
          row.slice(1).some((value) => wikiTeachingReferenceIds(value).length)
        )
          throw new BadRequestException('TEACHING_TRANSFER_UNPORTABLE');
        return row;
      });
      return { kind, rows };
    });
    const hashes = await this.referenceFingerprints(courseId, refs, referenced);
    const dependencies = new Map<string, string>();
    for (const id of referenced) {
      const code = refs.ids.get(id)?.code;
      const hash = hashes.get(id);
      if (!code || !hash)
        throw new BadRequestException('TEACHING_TRANSFER_UNPORTABLE');
      const key = cellKey(code);
      const previous = dependencies.get(key);
      if (previous !== undefined && previous !== hash)
        throw new BadRequestException('TEACHING_TRANSFER_UNPORTABLE');
      dependencies.set(key, hash);
    }
    return { sheets, dependencies };
  }

  private async downloadReferenceDocument(
    courseId: string,
    title: string,
    kind: ReferenceKind,
    drafts: readonly Prisma.JsonValue[],
    chinese: boolean,
  ) {
    const limits = referenceTransferLimits[kind];
    const rows: ReferenceDocumentRow[] = [];
    let total = 0;
    for (const draft of drafts) {
      const card = object(expandReferenceCard(draft, 'reference'));
      const payload = object(card.approvedPayload);
      const [ref] = readLectureReferences(payload);
      if (card.type !== 'ref_obj' || ref?.kind !== kind)
        throw new BadRequestException('TEACHING_TRANSFER_SELECTION');
      const code = string(payload.code, 80);
      const bilingual = object(card.bilingual),
        names = object(bilingual.conceptLabel),
        summary = object(bilingual.summary);
      const bytes =
        kind === 'image'
          ? await this.imageBytes(courseId, ref.value)
          : undefined;
      if (kind === 'image' && !bytes)
        throw new BadRequestException('TEACHING_TRANSFER_UNPORTABLE');
      if (bytes) {
        if (bytes.length > referenceImageBytes)
          throw new PayloadTooLargeException(
            `图片引用「${code}」超过单图 8 MiB 限制`,
          );
        total += bytes.length;
        if (total > limits.bytes)
          throw new PayloadTooLargeException('TEACHING_TRANSFER_TOO_LARGE');
      }
      rows.push({
        code,
        kind,
        value: ref.value,
        names: {
          en: optionalText(names.en, 100) || string(names.zh, 100),
          zh: '',
        },
        summary: {
          en: optionalText(summary.en, 2000) || string(summary.zh, 2000),
          zh: '',
        },
        bytes,
        wordMath: kind === 'latex' ? referenceWordMath(draft)?.xml : undefined,
      });
    }
    const buffer = await referenceDocument(kind, rows);
    if (
      buffer.length > limits.bytes ||
      (this.files && !(await this.files.fitsReferenceDocument(buffer, kind)))
    )
      throw new PayloadTooLargeException('TEACHING_TRANSFER_TOO_LARGE');
    const label =
      kind === 'latex'
        ? chinese
          ? '公式引用'
          : 'Formula references'
        : chinese
          ? '图片引用'
          : 'Image references';
    const filename =
      title.replace(/[\\/:*?"<>|\r\n]/g, '_').slice(0, 120) +
      '_' +
      label +
      '.docx';
    return { filename, buffer };
  }

  private async referenceFingerprints(
    courseId: string,
    refs: ReturnType<typeof sheetReferences>,
    ids: Iterable<string>,
  ) {
    const hashes = new Map<string, string>();
    for (const id of ids) {
      const ref = refs.ids.get(id);
      if (!ref) continue;
      const hash = await fingerprintReference(ref, (name) =>
        this.imageBytes(courseId, name),
      );
      if (hash) hashes.set(id, hash);
    }
    return hashes;
  }

  private fingerprintsForRows(
    courseId: string,
    refs: ReturnType<typeof sheetReferences>,
    rows: SheetRow[],
  ) {
    const ids = new Set<string>();
    for (const row of rows)
      for (const code of row.dependencies?.keys() ?? [])
        for (const id of refs.codes.get(cellKey(code)) ?? []) ids.add(id);
    return this.referenceFingerprints(courseId, refs, ids);
  }

  async listApplications(courseId: string) {
    const row = await this.prisma.course.findUniqueOrThrow({
      where: { id: courseId },
      select: {
        commerceCourse: {
          select: { id: true, liveVersionId: true, archivedAt: true },
        },
      },
    });
    const course = row.commerceCourse;
    if (!course) return { source: 'legacy', items: [] };
    const version =
      course.liveVersionId && !course.archivedAt
        ? await this.prisma.courseVersion.findFirst({
            where: { id: course.liveVersionId, courseId: course.id },
            select: { snapshotData: true },
          })
        : null;
    return {
      source: 'commerce',
      items: publishedAssessmentLinks(course.id, version?.snapshotData),
    };
  }

  async listWithStamp(courseId: string) {
    return this.prisma.$transaction(
      async (tx) => {
        const course = await tx.course.findUniqueOrThrow({
          where: { id: courseId },
          select: { updatedAt: true },
        });
        return {
          stamp: course.updatedAt.toISOString(),
          entries: await this.list(courseId, tx),
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  async list(courseId: string, db: Prisma.TransactionClient = this.prisma) {
    const rows = await db.tutorTeachingCard.findMany({
      where: { courseId, deletedAt: null },
      orderBy: [
        { createdAt: { sort: 'desc', nulls: 'last' } },
        { additionPosition: 'asc' },
        { id: 'asc' },
      ],
    });
    return rows.map((row) => ({
      ...row,
      draft: expandReferenceCard(row.draft, row.id),
      approved: expandReferenceCard(row.approved, row.id),
    }));
  }

  async listReferences(courseId: string) {
    return [
      ...sheetReferences(
        await this.referenceContent(courseId, this.prisma),
      ).ids.values(),
    ];
  }

  private async referenceContent(
    courseId: string,
    db: Prisma.TransactionClient,
  ) {
    const course = await db.course.findUnique({
      where: { id: courseId },
      select: { editingReleaseId: true },
    });
    if (!course) throw new NotFoundException('课程不存在');
    const [base, approved] = await Promise.all([
      course.editingReleaseId
        ? db.release.findFirst({
            where: { id: course.editingReleaseId, courseId },
            select: { snapshotData: true },
          })
        : null,
      db.tutorTeachingCard.findMany({
        where: { courseId },
        select: { id: true, approved: true, reviewerId: true, deletedAt: true },
        orderBy: { id: 'asc' },
      }),
    ]);
    try {
      const authored = mergeApprovedCards(
        teachingPackageBase(base?.snapshotData),
        approved,
      );
      teachingReferenceCatalogue(authored);
      return authored;
    } catch {
      throw new ConflictException('LECTURE_REFERENCE_CATALOG_INVALID');
    }
  }

  private async sheetContext(
    tx: Prisma.TransactionClient,
    courseId: string,
    kind: SheetKind,
  ) {
    const [entries, authored] = await Promise.all([
      this.list(courseId, tx),
      this.referenceContent(courseId, tx),
    ]);
    const choices = entries.flatMap((entry) => {
      const values = teachingCells(kind, entry.draft);
      return values ? [{ entry, values }] : [];
    });
    return { choices, refs: sheetReferences(authored) };
  }

  async previewTeachingSheet(
    courseId: string,
    kind: SheetKind,
    rows: SheetRow[],
  ) {
    const result = await this.previewTeachingWorkbook(
      courseId,
      [{ kind, name: kind, rows }],
      {},
      'sheets',
    );
    const [{ rows: reviewed, targets, issues }] = result.sheets;
    return {
      stamp: result.stamp,
      rows: reviewed,
      targets,
      ...(issues && { issues }),
    };
  }

  async previewTeachingWorkbook(
    courseId: string,
    sheets: readonly WorkbookSheet[],
    overrides: Overrides = {},
    mode: 'transfer' | 'sheets' = 'transfer',
  ) {
    return this.prisma.$transaction(
      async (tx) => {
        const course = await tx.course.findUniqueOrThrow({
          where: { id: courseId },
          select: { updatedAt: true },
        });
        const transfer = sheets.some(
          (sheet) => isReferenceSheet(sheet.kind) && !sheet.invalid,
        )
          ? await this.reviewWorkbookReferences(tx, courseId, sheets)
          : undefined;
        const linked = linkedWorkbook(sheets)
          ? await this.linkedPlan(tx, courseId, sheets, transfer, overrides)
          : undefined;
        return {
          stamp: course.updatedAt.toISOString(),
          sheets: await Promise.all(
            sheets.map(async ({ kind, name, rows, invalid, issues }) => ({
              kind,
              name,
              invalid,
              ...(issues && { issues }),
              ...(invalid
                ? { rows: [], targets: [] }
                : linked && !isReferenceSheet(kind)
                  ? linked.review(kind, mode)
                  : isTextSheet(kind)
                    ? await this.reviewTeachingSheet(
                        tx,
                        courseId,
                        kind,
                        rows,
                        transfer,
                      )
                    : isReferenceSheet(kind)
                      ? this.referenceSheetReview(kind, transfer?.rows ?? [])
                      : { rows: [], targets: [] }),
            })),
          ),
        };
      },
      { isolationLevel: 'RepeatableRead', timeout: 30000 },
    );
  }

  private async linkedPlan(
    tx: Prisma.TransactionClient,
    courseId: string,
    sheets: readonly WorkbookSheet[],
    transfer:
      | Awaited<ReturnType<TeachingCardsService['reviewWorkbookReferences']>>
      | undefined,
    overrides: Overrides,
  ) {
    const entries = await this.list(courseId, tx);
    const refs =
      transfer?.refs ??
      sheetReferences(await this.referenceContent(courseId, tx));
    // References already have a plan. Only text rows need stable IDs across re-preview and apply.
    const prepared = sheets
      .filter((sheet) => !sheet.invalid && !isReferenceSheet(sheet.kind))
      .map((sheet) => ({
        ...sheet,
        rows: sheet.rows.map((row) => {
          row.reservedId ??= randomUUID();
          return transfer ? this.workbookDependencyRow(row, transfer) : row;
        }),
      }));
    const hashes = await this.fingerprintsForRows(
      courseId,
      refs,
      prepared.flatMap((s) => s.rows),
    );
    const required = new Map<string, { key: string; code: string }>();
    if (transfer)
      for (const [id, change] of transfer.changes) {
        hashes.set(id, transfer.hashes.get(id)!);
        required.set(id, {
          key: change.kind + ':' + change.row.row,
          code: change.row.values[0],
        });
      }
    return planLinkedRows(
      courseId,
      entries,
      prepared,
      refs,
      hashes,
      required,
      overrides,
    );
  }

  private async reviewWorkbookReferences(
    tx: Prisma.TransactionClient,
    courseId: string,
    sheets: readonly WorkbookSheet[],
  ) {
    const [entries, authored, deleted] = await Promise.all([
      this.list(courseId, tx),
      this.referenceContent(courseId, tx),
      this.deletedReferenceCodes(courseId, tx),
    ]);
    const refs = sheetReferences(authored);
    const candidates = sheets.flatMap(({ kind, rows, invalid }) =>
      !isReferenceSheet(kind) || invalid
        ? []
        : rows.map((row) => ({ kind, row })),
    );
    const counts = new Map<string, number>();
    for (const { kind, row } of candidates) {
      const key = cellKey(row.values[0]);
      if (kind === 'book' && !key) continue;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const editable = new Map(entries.map((entry) => [entry.id, entry]));
    const retired = new Set(deleted.map(cellKey));
    const result: ReferenceTransferRow[] = [];
    for (const { kind, row } of candidates) {
      const [number, name, description, value, sourceCell = ''] = row.values;
      const book = kind === 'book';
      const key = cellKey(number);
      const owners = refs.codes.get(key);
      const targetId =
        owners?.size === 1 ? owners.values().next().value : undefined;
      const target = targetId ? editable.get(targetId) : undefined;
      const previous = targetId ? refs.ids.get(targetId) : undefined;
      const sourceUrl =
        row.cells?.[4] === null || row.values.length < 5
          ? (previous?.sourceUrl ?? '')
          : sourceCell.trim();
      const issues: ReferenceTransferRow['issues'] = [...(row.issues ?? [])];
      const issue = (column: number, code: string) =>
        issues.push({ column, code, cell: row.cells?.[column] ?? undefined });
      for (const column of row.errors) {
        if (!issues.some((item) => item.column === column))
          issue(
            column,
            column === 3 && kind === 'latex' ? 'formulaText' : 'textOnly',
          );
      }
      const fields =
        kind === 'image'
          ? [number, name, description]
          : [number, name, description, value];
      const limits = book
        ? [80, 100, 200, 2000]
        : [80, 100, 2000, kind === 'table' ? tableLimits.chars : 2000];
      if (kind === 'table' && !issues.length) {
        try {
          readTable(value);
        } catch {
          issue(3, 'tableInvalid');
        }
      }
      fields.forEach((value, column) => {
        if (issues.some((item) => item.column === column)) return;
        if (!value.trim() && !(book && column === 0)) issue(column, 'required');
        else if (value.length > limits[column] || /\0/.test(value))
          issue(column, 'length');
      });
      if (/[[\]\\\r\n]/.test(number + (book ? '' : name)))
        issue(0, 'referenceNumber');
      if (book) {
        if (/[\r\n]/.test(name.trim())) issue(1, 'singleLine');
        if (/[\r\n]/.test(description.trim())) issue(2, 'singleLine');
        if (!issues.some((item) => item.column === 4)) {
          if (sourceCell.length > 2048) issue(4, 'length');
          else if (sourceUrl && !isBookSource(sourceUrl))
            issue(4, 'bookSourceUrl');
        }
      }
      if (
        kind === 'latex' &&
        !issues.some((item) => item.column === 3) &&
        /[$<>]/.test(value)
      )
        issue(3, 'formulaText');
      if (kind === 'image' && !row.image && !issues.some((i) => i.column === 3))
        issue(3, 'imageRequired');
      const duplicate = (counts.get(key) ?? 0) > 1;
      if (duplicate) issue(0, 'duplicateReferenceNumber');
      if (owners?.size && (!target || previous?.kind !== kind))
        issue(0, 'referenceConflict');
      if (issues.length) {
        result.push({
          row,
          kind,
          target,
          issues,
          status: duplicate ? 'duplicate' : 'invalid',
        });
        continue;
      }
      row.reservedId ??= randomUUID();
      const id = target?.id ?? row.reservedId;
      const canonical =
        previous?.code ??
        (book && !key ? 'BK-' + id : number.trim().normalize('NFKC'));
      let asset = value;
      if (kind === 'image' && row.image) {
        row.image.asset ??= randomUUID() + '.' + row.image.extension;
        const original = previous
          ? await this.imageBytes(courseId, previous.value)
          : undefined;
        asset =
          original && transferHash(original) === row.image.hash && previous
            ? previous.value
            : row.image.asset;
      }
      const ref: LectureReference = {
        id,
        kind,
        value: asset,
        code: canonical,
        label: book
          ? bookReferenceLabel(name.trim(), canonical)
          : [canonical, name.trim()].join(' · '),
        requires: [],
        ...(book && {
          title: name.trim(),
          author: description.trim(),
          ...(sourceUrl && { sourceUrl }),
        }),
      };
      const lookup = target?.draft
        ? object(object(target.draft).bilingual)
        : undefined;
      const nativeFingerprint =
        target && object(target.draft).wordMathFingerprint;
      const same = book
        ? previous &&
          referenceContentIdentity(previous) === referenceContentIdentity(ref)
        : previous?.value === ref.value &&
          (!row.wordMath ||
            (row.nativeSourceMatches && !nativeFingerprint) ||
            nativeFingerprint === transferHash(row.wordMath)) &&
          lookup &&
          object(lookup.conceptLabel).en === name.trim() &&
          object(lookup.summary).en === description.trim();
      result.push({
        row,
        kind,
        target,
        issues,
        ref,
        status: same
          ? 'same'
          : target
            ? 'update'
            : retired.has(key)
              ? 'recreate'
              : 'new',
      });
    }
    const changes = new Map<string, ReferenceTransferRow>();
    const hashes = new Map<string, string>();
    for (const entry of result) {
      const { row, ref, status, kind } = entry;
      if (!ref || status === 'same') continue;
      changes.set(ref.id, entry);
      refs.ids.set(ref.id, ref);
      if (row.values[0].trim())
        refs.codes.set(cellKey(row.values[0]), new Set([ref.id]));
      if (ref.code) refs.codes.set(cellKey(ref.code), new Set([ref.id]));
      hashes.set(
        ref.id,
        kind === 'image'
          ? row.image!.hash
          : transferHash(referenceContentIdentity(ref)),
      );
    }
    return { rows: result, refs, changes, hashes };
  }

  private referenceSheetReview(
    kind: ReferenceTransferRow['kind'],
    rows: readonly ReferenceTransferRow[],
  ) {
    const candidates = rows.filter((row) => row.kind === kind);
    return {
      targets: candidates.flatMap(({ target, row }) => {
        if (!target) return [];
        const previous = readLectureReferences(
          object(object(target.draft).approvedPayload),
        )[0];
        const values =
          kind === 'book'
            ? bookWorkbookValues(previous)
            : kind === 'latex' || kind === 'table'
              ? [...row.values.slice(0, 3), previous.value]
              : row.values;
        return [
          {
            id: target.id,
            revision: target.revision,
            title: values[0],
            values,
          },
        ];
      }),
      rows: candidates.map(({ row, status, target, issues, ref }) => ({
        row: row.row,
        values: kind === 'book' && ref ? bookWorkbookValues(ref) : row.values,
        status,
        issues,
        targetId: target?.id ?? null,
        hasImage: !!row.image,
        cells: row.cells,
      })),
    };
  }

  private async reviewTeachingSheet(
    tx: Prisma.TransactionClient,
    courseId: string,
    kind: SheetKind,
    rows: SheetRow[],
    transfer?: Awaited<
      ReturnType<TeachingCardsService['reviewWorkbookReferences']>
    >,
  ) {
    const context = await this.sheetContext(tx, courseId, kind);
    const { choices } = context;
    const refs = transfer?.refs ?? context.refs;
    const rowsForReview = transfer
      ? rows.map((row) => this.workbookDependencyRow(row, transfer))
      : rows;
    const keys = rows.map((row) => cellKey(row.values[0]));
    const fingerprints = await this.fingerprintsForRows(
      courseId,
      refs,
      rowsForReview,
    );
    for (const [id, hash] of transfer?.hashes ?? []) fingerprints.set(id, hash);
    return {
      targets: choices.map(({ entry, values }) => ({
        id: entry.id,
        revision: entry.revision,
        title: values[0],
        values,
      })),
      rows: rows.map((row, index) => {
        const key = keys[index];
        const matches = choices.filter(
          ({ values }) => key && cellKey(values[0]) === key,
        );
        const prepared = prepareSheetRow(
          kind,
          rowsForReview[index],
          refs,
          matches.length === 1 ? matches[0].entry.draft : undefined,
          fingerprints,
        );
        const same =
          matches.length === 1 &&
          matches[0].values.every(
            (value, column) => value === prepared.cells[column],
          );
        const similar =
          key && !matches.length
            ? choices.filter(
                ({ values }) =>
                  values[2].trim() && values[2] === prepared.cells[2],
              )
            : [];
        const status = prepared.issues.length
          ? 'invalid'
          : keys.indexOf(key) !== keys.lastIndexOf(key)
            ? 'duplicate'
            : matches.length > 1
              ? 'choose'
              : same
                ? 'same'
                : matches.length
                  ? 'update'
                  : similar.length
                    ? 'rename'
                    : 'new';
        return {
          row: row.row,
          values: row.similarQuestionsOmitted
            ? [row.values[0], prepared.cells[1], row.values[2]]
            : row.values,
          status,
          issues: prepared.issues.map((issue) => {
            const cell = row.cells?.[issue.column];
            return cell ? { ...issue, cell } : issue;
          }),
          targetId: matches.length === 1 ? matches[0].entry.id : null,
          suggestedIds: similar ? similar.map(({ entry }) => entry.id) : [],
          references: prepared.references,
          binding: prepared.binding,
          ...(transfer && {
            requires: prepared.references.flatMap((ref) => {
              const candidate = transfer.changes.get(ref.id);
              return candidate
                ? [
                    {
                      key: candidate.kind + ':' + candidate.row.row,
                      code: candidate.row.values[0],
                    },
                  ]
                : [];
            }),
          }),
        };
      }),
    };
  }

  private workbookDependencyRow(
    row: SheetRow,
    transfer: Awaited<
      ReturnType<TeachingCardsService['reviewWorkbookReferences']>
    >,
  ) {
    if (!row.dependencies) return row;
    const dependencies = new Map(row.dependencies);
    for (const code of dependencies.keys()) {
      const id = transfer.refs.codes.get(code)?.values().next().value;
      if (id && transfer.changes.has(id)) dependencies.delete(code);
    }
    return { ...row, dependencies };
  }

  async applyTransferWorkbook(
    courseId: string,
    sheets: readonly WorkbookSheet[],
    picks: TransferPick[],
    updatesOnly: boolean,
    employeeId: string,
    stamp: string,
    overrides: Overrides = {},
    onCommit?: (tx: Prisma.TransactionClient, saved: number, usedAssets: readonly string[]) => Promise<void>,
  ) {
    if (
      !stamp ||
      !picks.length ||
      picks.length > TEACHING_WORKBOOK_ROW_LIMIT ||
      new Set(picks.map(({ kind, row }) => kind + ':' + row)).size !==
        picks.length
    )
      throw new BadRequestException('TEACHING_SHEET_INVALID');
    if (updatesOnly && picks.some((pick) => !pick.id))
      throw new ForbiddenException();
    let readyToCommit = false;
    const transaction = this.prisma.$transaction(
      async (tx) => {
        await this.lockExistingCourse(tx, courseId, stamp);
        const picked = new Map(
          picks.map((pick) => [pick.kind + ':' + pick.row, pick]),
        );
        for (const pick of picks) {
          if (
            !sheets.some(
              (sheet) =>
                !sheet.invalid &&
                sheet.kind === pick.kind &&
                sheet.rows.some((row) => row.row === pick.row),
            )
          )
            throw new BadRequestException('TEACHING_SHEET_INVALID');
        }
        const linked = linkedWorkbook(sheets);
        const transfer = (
          linked
            ? sheets.some((s) => isReferenceSheet(s.kind) && !s.invalid)
            : picks.some((pick) => isReferenceSheet(pick.kind))
        )
          ? await this.reviewWorkbookReferences(tx, courseId, sheets)
          : undefined;
        const plan = linked
          ? await this.linkedPlan(tx, courseId, sheets, transfer, overrides)
          : undefined;
        const ordered = plan ? selectedLinkedRows(plan, picked) : [];
        const textItems = new Map<SheetKind, unknown[]>();
        for (const { kind, rows, invalid } of sheets) {
          if (linked || invalid || !isTextSheet(kind)) continue;
          const items = rows.flatMap((row) => {
            const pick = picked.get(kind + ':' + row.row);
            if (!pick) return [];
            if (row.errors.length)
              throw new BadRequestException('TEACHING_SHEET_INVALID');
            const reviewed = transfer
              ? this.workbookDependencyRow(row, transfer)
              : row;
            return [{ ...reviewed, ...pick }];
          });
          if (items.length) textItems.set(kind, items);
        }
        if (
          textItems.has('concept') ||
          ordered.some((c) => c.kind === 'concept')
        )
          await tx.$queryRaw`SELECT id FROM "Page" WHERE "courseId" = ${courseId} FOR SHARE`;
        let saved = 0;
        const usedAssets: string[] = [];
        if (transfer) {
          const numbers = await this.loadReferenceNumbers(tx, courseId);
          const importedAt = new Date();
          for (const candidate of transfer.rows) {
            const { row, ref, kind, target, status } = candidate;
            const pick = picked.get(kind + ':' + row.row);
            if (!pick) continue;
            if (
              !ref ||
              pick.id !== target?.id ||
              pick.revision !== target?.revision ||
              !['new', 'update', 'recreate', 'same'].includes(status)
            )
              throw new ConflictException('TEACHING_SHEET_CHANGED');
            if (status === 'same') continue;
            const draft = {
              type: 'ref_obj',
              approvedPayload: {
                code: ref.code,
                name: row.values[1],
                explanation: kind === 'book' ? ref.value : row.values[2],
                kind,
                value: ref.value,
                ...(kind === 'book' && {
                  author: ref.author,
                  sourceUrl: ref.sourceUrl,
                }),
              },
            };
            await this.saveEntry(
              tx,
              courseId,
              target?.id,
              target?.revision,
              draft,
              employeeId,
              saved,
              importedAt,
              numbers,
              row.wordMath,
              row.reservedId,
            );
            if (kind === 'image' && ref.value === row.image?.asset)
              usedAssets.push(ref.value);
            saved++;
          }
        }
        if (plan) {
          const byId = new Map(
            [...plan.byId].map(([id, entry]) => [id, object(entry.draft)]),
          );
          for (const ref of transfer?.rows ?? [])
            if (ref.ref && picked.has(ref.kind + ':' + ref.row.row))
              byId.set(ref.ref.id, { type: 'ref_obj' });
          const now = new Date();
          for (const c of ordered) {
            await this.saveEntry(
              tx,
              courseId,
              c.target?.id,
              c.target?.revision,
              c.draft,
              employeeId,
              saved,
              now,
              undefined,
              undefined,
              c.id,
              byId,
            );
            byId.set(c.id, object(c.draft));
            saved++;
          }
        }
        const submittedHashes = new Map(
          transfer &&
            [...transfer.changes].flatMap(([id, candidate]) =>
              picked.has(candidate.kind + ':' + candidate.row.row)
                ? [[id, transfer.hashes.get(id)!] as const]
                : [],
            ),
        );
        for (const [kind, items] of textItems)
          saved += await this.saveTeachingSheet(
            tx,
            courseId,
            kind,
            items,
            updatesOnly,
            employeeId,
            submittedHashes,
          );
        await onCommit?.(tx, saved, [...usedAssets]);
        readyToCommit = true;
        return { saved, usedAssets };
      },
      { timeout: 60000 },
    );
    return transaction.catch((error: unknown) => {
      // After the callback returns, losing the commit reply does not imply rollback.
      if (readyToCommit) throw new WorkbookCommitUnconfirmed();
      throw error;
    });
  }

  async importTeachingSheet(
    courseId: string,
    kind: SheetKind,
    items: unknown,
    updatesOnly: boolean,
    employeeId: string,
    stamp?: string,
  ) {
    if (!Array.isArray(items))
      throw new BadRequestException('TEACHING_SHEET_INVALID');
    return this.importTeachingWorkbook(
      courseId,
      [{ kind, items }],
      updatesOnly,
      employeeId,
      stamp,
    );
  }

  async importTeachingWorkbook(
    courseId: string,
    sheets: readonly { kind: SheetKind; items: unknown[] }[],
    updatesOnly: boolean,
    employeeId: string,
    stamp?: string,
  ) {
    if (
      !stamp ||
      !sheets.length ||
      sheets.reduce((sum, { items }) => sum + items.length, 0) >
        TEACHING_WORKBOOK_ROW_LIMIT ||
      sheets.some(
        ({ items }) => !items.length || items.length > TEACHING_BATCH_LIMIT,
      )
    )
      throw new BadRequestException('TEACHING_SHEET_INVALID');
    selectedSheetKinds(sheets.map(({ kind }) => kind));
    return this.prisma.$transaction(
      async (tx) => {
        await this.lockExistingCourse(tx, courseId, stamp);
        if (sheets.some(({ kind }) => kind === 'concept'))
          await tx.$queryRaw`SELECT id FROM "Page" WHERE "courseId" = ${courseId} FOR SHARE`;
        let saved = 0;
        for (const { kind, items } of sheets)
          saved += await this.saveTeachingSheet(
            tx,
            courseId,
            kind,
            items,
            updatesOnly,
            employeeId,
          );
        return { saved };
      },
      { timeout: 30000 },
    );
  }

  private async saveTeachingSheet(
    tx: Prisma.TransactionClient,
    courseId: string,
    kind: SheetKind,
    items: readonly unknown[],
    updatesOnly: boolean,
    employeeId: string,
    extraFingerprints?: ReadonlyMap<string, string>,
  ) {
    const { choices, refs } = await this.sheetContext(tx, courseId, kind);
    const dependencies = new Map<string, string>();
    for (const raw of items) {
      const item = object(raw);
      if (item.dependencies instanceof Map)
        for (const [code, hash] of item.dependencies as Map<string, string>)
          dependencies.set(code, hash);
    }
    const fingerprints = await this.fingerprintsForRows(courseId, refs, [
      { row: 0, values: [], errors: [], dependencies },
    ]);
    for (const [id, hash] of extraFingerprints ?? [])
      fingerprints.set(id, hash);
    const names = new Set<string>();
    const targets = new Set<string>();
    const at = new Date();
    let saved = 0;
    for (const [position, raw] of items.entries()) {
      const item = object(raw);
      const row = item.row;
      if (
        typeof row !== 'number' ||
        !Number.isSafeInteger(row) ||
        row < 2 ||
        !Array.isArray(item.values) ||
        (item.values.length !== 3 &&
          !(kind === 'professor_qa' && item.values.length === 2)) ||
        !item.values.every((value: unknown) => typeof value === 'string')
      )
        throw new BadRequestException('TEACHING_SHEET_INVALID');
      const values = item.values;
      const key = cellKey(values[0]);
      const id = item.id === undefined ? undefined : string(item.id, 150);
      if (!id && updatesOnly) throw new ForbiddenException();
      const match = choices.find(({ entry }) => entry.id === id);
      if (
        names.has(key) ||
        (id && targets.has(id)) ||
        (id
          ? !match ||
            match.entry.revision !== item.revision ||
            (cellKey(match.values[0]) !== key &&
              choices.some(
                ({ entry, values: prior }) =>
                  entry.id !== id && cellKey(prior[0]) === key,
              ))
          : choices.some(({ values: prior }) => cellKey(prior[0]) === key))
      )
        throw new ConflictException('TEACHING_SHEET_CHANGED');
      names.add(key);
      if (id) targets.add(id);
      const prepared = prepareSheetRow(
        kind,
        {
          row,
          values,
          errors: [],
          dependencies,
          similarQuestionsOmitted: item.similarQuestionsOmitted === true,
        },
        refs,
        match?.entry.draft,
        fingerprints,
      );
      const metadata = {
        values,
        origin: typeof item.origin === 'string' ? item.origin : undefined,
        socraticOnly:
          typeof item.socraticOnly === 'boolean'
            ? item.socraticOnly
            : undefined,
      };
      if (
        prepared.issues.length ||
        (item.binding !== undefined &&
          sheetBinding(prepared.binding, metadata) !== item.binding)
      )
        throw new ConflictException('TEACHING_SHEET_CHANGED');
      if (
        kind === 'professor_qa' &&
        sheetQuestionPurpose(courseId, metadata, match?.entry)
      )
        Object.assign(prepared.draft.approvedPayload, { socraticOnly: true });
      if (
        match?.values.every((value, column) => value === prepared.cells[column])
      )
        continue;
      await this.saveEntry(
        tx,
        courseId,
        id,
        match?.entry.revision,
        prepared.draft,
        employeeId,
        position,
        at,
      );
      saved++;
    }
    return saved;
  }

  async deleteSelection(
    courseId: string,
    items: unknown,
    preview: boolean,
    stamp?: string,
  ) {
    if (!Array.isArray(items) || !items.length)
      throw new BadRequestException('INVALID_TEACHING_CARD');
    const expected = new Map<string, number>();
    for (const input of items as unknown[]) {
      const { id, revision } = object(input);
      if (
        typeof id !== 'string' ||
        !id ||
        expected.has(id) ||
        typeof revision !== 'number' ||
        !Number.isSafeInteger(revision) ||
        revision < 1
      )
        throw new BadRequestException('INVALID_TEACHING_CARD');
      expected.set(id, revision);
    }
    return this.prisma.$transaction(async (tx) => {
      await lockCourseRow(tx, courseId);
      const course = await tx.course.findUnique({
        where: { id: courseId },
        select: { editingReleaseId: true, updatedAt: true },
      });
      if (
        course &&
        stamp !== undefined &&
        course.updatedAt.toISOString() !== stamp
      )
        throw new ConflictException('工作区版本已变化，请重新加载后编辑');
      if (!course) throw new NotFoundException('课程不存在');
      const rows = await tx.tutorTeachingCard.findMany({ where: { courseId } });
      const byId = new Map(rows.map((row) => [row.id, row]));
      const blockers: { id: string; source: string; kind: string }[] = [];
      for (const [id, revision] of expected) {
        const row = byId.get(id);
        if (!row || row.deletedAt || row.revision !== revision)
          blockers.push({ id, source: id, kind: 'changed' });
      }
      // Legacy questions can own inline references whose IDs differ from their card ID.
      const owners = new Map<string, Set<string>>();
      const retained = new Set<string>();
      const indexReferences = (raw: unknown, owner?: string) => {
        if (!raw) return;
        const refs = object(object(raw).approvedPayload ?? {}).refObjects;
        if (!Array.isArray(refs)) return;
        for (const ref of refs as unknown[]) {
          const { id } = object(ref);
          if (typeof id !== 'string') continue;
          if (!owner) retained.add(id);
          else {
            const ids = owners.get(id) ?? new Set<string>();
            ids.add(owner);
            owners.set(id, ids);
          }
        }
      };
      const release =
        course.editingReleaseId &&
        (await tx.release.findFirst({
          where: { id: course.editingReleaseId, courseId },
          select: { snapshotData: true },
        }));
      const base = teachingPackageBase(release && release.snapshotData);
      const baseCards = (
        Array.isArray(base?.cards) ? (base.cards as unknown[]) : []
      )
        .map(object)
        .filter((card) => !byId.has(String(card.cardId)));
      for (const card of baseCards) indexReferences(card);
      for (const row of rows) {
        if (!row.deletedAt)
          indexReferences(
            row.approved,
            expected.has(row.id) ? row.id : undefined,
          );
      }
      const check = (ids: Iterable<unknown>, source: string, kind: string) => {
        for (const id of new Set(ids)) {
          if (typeof id !== 'string') continue;
          if (expected.has(id)) blockers.push({ id, source, kind });
          else if (!retained.has(id)) {
            for (const owner of owners.get(id) ?? [])
              blockers.push({ id: owner, source, kind });
          }
        }
      };
      const inspect = (raw: unknown, fallback: string, kind: string) => {
        if (!raw) return;
        const card = object(expandReferenceCard(raw, fallback));
        const payload = object(card.approvedPayload ?? {});
        const name = object(object(card.bilingual ?? {}).conceptLabel ?? {});
        const source =
          [payload.question, payload.displayName, name.zh, name.en].find(
            (value): value is string =>
              typeof value === 'string' && !!value.trim(),
          ) ?? fallback;
        check(
          [
            ...(Array.isArray(card.links) ? (card.links as unknown[]) : []),
            ...(Array.isArray(payload.refObjects)
              ? (payload.refObjects as unknown[]).map((ref) => object(ref).id)
              : []),
            ...wikiTeachingReferenceIds(
              typeof payload.answerMd === 'string' ? payload.answerMd : '',
            ),
          ],
          source,
          kind,
        );
      };
      for (const row of rows) {
        if (row.deletedAt || expected.has(row.id)) continue;
        if (row.revision !== row.approvedRevision)
          inspect(row.draft, row.id, 'draft');
        inspect(row.approved, row.id, 'approved');
      }
      for (const card of baseCards) inspect(card, String(card.cardId), 'base');
      // Page edits do not take the course lock. Keep checked pages stable through commit.
      if (!preview)
        await tx.$queryRaw`SELECT id FROM "Page" WHERE "courseId" = ${courseId} FOR SHARE`;
      const pages = await tx.page.findMany({
        where: { courseId },
        select: { title: true, contentMd: true },
      });
      for (const page of pages)
        check(wikiTeachingReferenceIds(page.contentMd), page.title, 'wiki');
      if (!preview && !blockers.length) {
        await tx.tutorTeachingCard.updateMany({
          where: {
            courseId,
            deletedAt: null,
            id: { in: [...expected.keys()] },
          },
          data: { deletedAt: new Date(), revision: { increment: 1 } },
        });
      }
      return { blockers };
    });
  }

  async save(
    courseId: string,
    id: string | undefined,
    revision: number | undefined,
    value: unknown,
    employeeId: string,
    stamp?: string,
    related?: unknown,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockExistingCourse(tx, courseId, stamp);
      const created = new Map<string, string>();
      if (related !== undefined) {
        const entry = object(value);
        if (
          entry.type !== 'misunderstanding' ||
          !Array.isArray(related) ||
          related.length > 60
        )
          throw new BadRequestException('INVALID_TEACHING_CARD');
        const payload = object(entry.approvedPayload);
        const definitions = strings(payload.definitionIds ?? [], 30, 100);
        payload.followUps ??= [];
        if (!Array.isArray(payload.followUps) || payload.followUps.length > 30)
          throw new BadRequestException('INVALID_TEACHING_CARD');
        const followUps = (payload.followUps as unknown[]).map(object);
        for (const raw of related as unknown[]) {
          const item = object(raw);
          const key = string(item.key, 100);
          const draft = object(item.draft);
          const content = object(draft.approvedPayload);
          if (
            created.has(key) ||
            !key.startsWith('new:') ||
            (!(
              draft.type === 'concept' &&
              definitions.includes(key) &&
              typeof content.definitionName === 'string'
            ) &&
              !(
                draft.type === 'professor_qa' &&
                followUps.some((link) => link.cardId === key) &&
                typeof content.question === 'string'
              ))
          )
            throw new BadRequestException('INVALID_TEACHING_CARD');
          const row = await this.saveEntry(
            tx,
            courseId,
            undefined,
            undefined,
            {
              ...draft,
              ...(Array.isArray(draft.evidence) && {
                evidence: (draft.evidence as unknown[]).filter(
                  (excerpt) =>
                    typeof excerpt !== 'string' || excerpt.trim() !== '',
                ),
              }),
              approvedPayload: {
                ...content,
                ...(draft.type === 'professor_qa' && { socraticOnly: true }),
              },
            },
            employeeId,
          );
          created.set(key, row.id);
        }
        value = {
          ...entry,
          approvedPayload: {
            ...payload,
            definitionIds: definitions.map((key) => created.get(key) ?? key),
            followUps: followUps.map((link) => ({
              ...link,
              cardId:
                typeof link.cardId === 'string'
                  ? (created.get(link.cardId) ?? link.cardId)
                  : link.cardId,
            })),
          },
        };
      }
      const row = await this.saveEntry(
        tx,
        courseId,
        id,
        revision,
        value,
        employeeId,
      );
      return (
        row && {
          ...row,
          draft: expandReferenceCard(row.draft, row.id),
          approved: expandReferenceCard(row.approved, row.id),
        }
      );
    });
  }

  private async lockExistingCourse(
    tx: Prisma.TransactionClient,
    courseId: string,
    stamp?: string,
  ) {
    await lockCourseRow(tx, courseId);
    const course = await tx.course.findUnique({
      where: { id: courseId },
      select: { updatedAt: true },
    });
    if (!course) throw new NotFoundException('课程不存在');
    if (stamp !== undefined && course.updatedAt.toISOString() !== stamp)
      throw new ConflictException('工作区版本已变化，请重新加载后编辑');
  }

  async deletedReferenceCodes(
    courseId: string,
    db: Prisma.TransactionClient = this.prisma,
  ) {
    const rows = await db.tutorTeachingCard.findMany({
      where: {
        courseId,
        deletedAt: { not: null },
        draft: { path: ['type'], equals: 'ref_obj' },
      },
      select: { draft: true, approved: true },
    });
    return [
      ...new Set(
        rows.flatMap((row) =>
          [row.draft, row.approved].flatMap((version) => {
            if (!version) return [];
            const payload = object(
              object(expandReferenceCard(version, 'reference')).approvedPayload,
            );
            return [
              String(payload.code),
              ...strings(payload.aliases ?? [], Infinity),
            ];
          }),
        ),
      ),
    ];
  }

  async importReferences(
    courseId: string,
    items: unknown,
    updatesOnly: boolean,
    employeeId: string,
  ) {
    if (!Array.isArray(items) || !items.length)
      throw new BadRequestException('INVALID_TEACHING_CARD');
    if (items.length > referenceTransferLimits.latex.rows)
      throw new PayloadTooLargeException('TEACHING_REFERENCE_BATCH_LIMIT');
    const references = (items as unknown[]).map((raw) => {
      const item = object(raw);
      const value = object(item.draft);
      if (value.type !== 'ref_obj')
        throw new BadRequestException('INVALID_TEACHING_CARD');
      const payload = object(
        object(expandReferenceCard(value, 'reference')).approvedPayload,
      );
      const ref = object(
        Array.isArray(payload.refObjects) ? payload.refObjects[0] : null,
      );
      if (ref.kind !== 'latex' && ref.kind !== 'image')
        throw new BadRequestException('INVALID_TEACHING_CARD');
      return { item, value, payload, ref };
    });
    if (
      references.filter(({ ref }) => ref.kind === 'image').length >
      referenceTransferLimits.image.rows
    )
      throw new PayloadTooLargeException('TEACHING_REFERENCE_BATCH_LIMIT');
    return this.prisma.$transaction(
      async (tx) => {
        await this.lockExistingCourse(tx, courseId);
        const course = await tx.course.findUnique({
          where: { id: courseId },
          select: { editingReleaseId: true },
        });
        const release =
          course?.editingReleaseId &&
          (await tx.release.findFirst({
            where: { id: course.editingReleaseId, courseId },
            select: { snapshotData: true },
          }));
        const inherited = sheetReferences(
          teachingPackageBase(release && release.snapshotData),
        );
        const deleted = new Set(
          (await this.deletedReferenceCodes(courseId, tx)).map((code) =>
            code.normalize('NFKC').toLowerCase(),
          ),
        );
        const seen = new Set<string>();
        const targets = new Set<string>();
        const importedAt = new Date();
        const referenceNumbers = await this.loadReferenceNumbers(tx, courseId);
        const requests = references.flatMap(({item}) => {
          if (item.wordMath === undefined) return [];
          const { token, index } = object(item.wordMath);
          if (typeof token !== 'string' || typeof index !== 'number' || !Number.isSafeInteger(index))
            throw new BadRequestException('INVALID_TEACHING_CARD');
          return [{token, index}];
        });
        const equations = requests.length && this.files
          ? await this.files.previewEquations(tx, courseId, employeeId, requests)
          : new Map<string, {value: string; xml: string}>();
        for (const [
          position,
          { item, value, payload, ref },
        ] of references.entries()) {
          const id = item.id === undefined ? undefined : string(item.id, 100);
          if (updatesOnly && !id) throw new ForbiddenException();
          const revision = item.revision;
          if (
            id &&
            (typeof revision !== 'number' || !Number.isSafeInteger(revision))
          )
            throw new BadRequestException('INVALID_TEACHING_CARD');
          const code = string(payload.code, 80).normalize('NFKC').toLowerCase();
          const numbers = [
            code,
            ...strings(payload.aliases ?? [], 80, 80).map(cellKey),
          ];
          if (
            numbers.some((number) =>
              [...(inherited.codes.get(number) ?? [])].some(
                (owner) => owner !== id,
              ),
            )
          )
            throw new ConflictException('REFERENCE_CODE_IN_USE');
          if (!id && deleted.has(code) && item.recreate !== true)
            throw new ConflictException('TEACHING_CARD_REVISION_CHANGED');
          if (seen.has(code) || (id && targets.has(id)))
            throw new ConflictException('REFERENCE_CODE_IN_USE');
          seen.add(code);
          if (id) {
            targets.add(id);
            const current = await tx.tutorTeachingCard.findFirst({
              where: { id, courseId, deletedAt: null },
              select: { draft: true },
            });
            const prior =
              current &&
              object(
                object(expandReferenceCard(current.draft, id)).approvedPayload,
              );
            const priorRef =
              prior &&
              object(
                Array.isArray(prior.refObjects) ? prior.refObjects[0] : null,
              );
            if (
              !prior ||
              priorRef?.kind !== ref.kind ||
              String(prior.code).normalize('NFKC').toLowerCase() !== code
            )
              throw new ConflictException('TEACHING_CARD_REVISION_CHANGED');
          }
          if (ref.kind === 'image') {
            const asset = string(ref.value, 80);
            if (
              !(await tx.knowledgeImageAsset.findFirst({
                where: {
                  courseId,
                  storageKey: 'knowledge-pages/' + courseId + '/' + asset,
                },
                select: { id: true },
              }))
            )
              throw new BadRequestException('INVALID_TEACHING_CARD');
          }
          let wordMath: string | undefined;
          if (item.wordMath !== undefined) {
            const location = object(item.wordMath);
            if (
              ref.kind !== 'latex' ||
              !this.files ||
              typeof location.token !== 'string' ||
              typeof location.index !== 'number' ||
              !Number.isSafeInteger(location.index)
            )
              throw new BadRequestException('INVALID_TEACHING_CARD');
            try {
              wordMath = this.files.previewWordMath(
                equations,
                location.token,
                location.index,
                ref.value,
              );
            } catch (error) {
              if (!(error instanceof TeachingImportError)) throw error;
              throw new TeachingImportError(
                error.issues.map((issue) => ({
                  ...issue,
                  reference: string(payload.code, 80),
                })),
                error.message,
              );
            }
          }
          await this.saveEntry(
            tx,
            courseId,
            id,
            typeof revision === 'number' ? revision : undefined,
            value,
            employeeId,
            position,
            importedAt,
            referenceNumbers,
            wordMath,
          );
        }
        return { saved: references.length };
      },
      { timeout: 30000 },
    );
  }

  private async loadReferenceNumbers(
    tx: Prisma.TransactionClient,
    courseId: string,
  ) {
    const rows = await tx.tutorTeachingCard.findMany({
      where: {
        courseId,
        deletedAt: null,
        draft: { path: ['type'], equals: 'ref_obj' },
      },
      select: { id: true, draft: true, approved: true },
    });
    return new Map(
      rows.map(({ id, draft, approved }) => [
        id,
        [draft, approved].flatMap((version) => {
          const record = expandReferenceCard(
            version,
            id,
          ) as Prisma.JsonObject | null;
          if (record?.type !== 'ref_obj') return [];
          const payload = record.approvedPayload as Prisma.JsonObject;
          return [
            string(payload.code, 80),
            ...((payload.aliases ?? []) as string[]),
          ];
        }),
      ]),
    );
  }

  private async saveEntry(
    tx: Prisma.TransactionClient,
    courseId: string,
    id: string | undefined,
    revision: number | undefined,
    value: unknown,
    employeeId: string,
    additionPosition = 0,
    importedAt?: Date,
    batchReferenceNumbers?: Map<string, string[]>,
    wordMath?: string,
    newId?: string,
    batchEntries?: Map<string, Record<string, unknown>>,
  ) {
    const stableId = id ?? newId ?? randomUUID();
    const draft = draftOf(value, stableId);
    if (draft.type === 'misunderstanding') {
      const payload = object(draft.approvedPayload);
      const applications = applicationLinks(payload.applicationLinks);
      if (applications.length) {
        const scope = await tx.course.findUniqueOrThrow({
          where: { id: courseId },
          select: { commerceCourseId: true },
        });
        if (
          applications.some((link) => link.courseId !== scope.commerceCourseId)
        )
          throw new BadRequestException('INVALID_APPLICATION_LINK');
      }
      const byId =
        batchEntries ??
        new Map(
          (
            await tx.tutorTeachingCard.findMany({
              where: { courseId, deletedAt: null },
              select: { id: true, draft: true },
            })
          ).map((row) => [row.id, object(row.draft)]),
        );
      const definitions = payload.definitionIds as string[];
      const followUps = payload.followUps as { cardId: string }[];
      if (
        definitions.some((key) => byId.get(key)?.type !== 'concept') ||
        followUps.some(
          ({ cardId }) => byId.get(cardId)?.type !== 'professor_qa',
        ) ||
        wikiTeachingReferenceIds(payload.answerMd as string).some(
          (key) => byId.get(key)?.type !== 'ref_obj',
        )
      )
        throw new BadRequestException('MISUNDERSTANDING_LINK_INVALID');
      const visited = new Set([stableId]);
      let parent = payload.parentId;
      while (typeof parent === 'string' && parent) {
        const target = byId.get(parent);
        if (visited.has(parent) || target?.type !== 'misunderstanding')
          throw new BadRequestException('MISUNDERSTANDING_LINK_INVALID');
        visited.add(parent);
        parent = object(target.approvedPayload).parentId;
      }
    }
    const legacyType =
      typeof draft.type === 'string' && LEGACY_CARD_TYPES.includes(draft.type);
    if (draft.type === 'ref_obj') {
      const referenceNumbers =
        batchReferenceNumbers ??
        (await this.loadReferenceNumbers(tx, courseId));
      const payload = draft.approvedPayload as Prisma.InputJsonObject;
      const code = string(payload.code, 80);
      const aliases = new Set(
        strings(payload.aliases ?? [], 80, 80)
          .map((number) => number.normalize('NFKC'))
          .filter((number) => cellKey(number) !== cellKey(code)),
      );
      const numbers = new Set([code, ...aliases].map(cellKey));
      for (const [owner, stored] of referenceNumbers)
        for (const number of stored) {
          if (owner === stableId) {
            if (cellKey(number) !== cellKey(code)) aliases.add(number);
          } else if (numbers.has(cellKey(number)))
            throw new ConflictException('REFERENCE_CODE_IN_USE');
        }
      Object.assign(payload, { aliases: [...aliases] });
      batchReferenceNumbers?.set(stableId, [code, ...aliases]);
    }
    if (
      draft.type === 'concept' &&
      object(draft.approvedPayload).definitionName !== undefined &&
      (draft.evidence as string[]).length
    ) {
      const payload = draft.approvedPayload as Prisma.InputJsonObject;
      const [excerpt] = draft.evidence as string[];
      const matches = await tx.page.findMany({
        where: {
          courseId,
          syncState: 'SYNCED',
          contentMd: { contains: excerpt.replace(/[\\%_]/g, '\\$&') },
        },
        select: { id: true, contentMd: true },
      });
      const exact = matches.filter((page) => page.contentMd.includes(excerpt));
      const page = exact[0];
      if (
        exact.length !== 1 ||
        !page ||
        page.contentMd.indexOf(excerpt) !==
          page.contentMd.lastIndexOf(excerpt) ||
        (payload.sourcePageId && payload.sourcePageId !== page.id)
      )
        throw new BadRequestException('DEFINITION_PASSAGE_CHANGED');
      Object.assign(payload, { sourcePageId: page.id });
    }
    // New saves satisfy the existing Release contract in the same write.
    const refObjects = object(draft.approvedPayload).refObjects;
    const book =
      draft.type === 'ref_obj' &&
      Array.isArray(refObjects) &&
      object(refObjects[0]).kind === 'book';
    const stored =
      hasReferenceContent(value) || book || wordMath
        ? storeReferenceContent(draft, wordMath)
        : draft;
    const saved = { draft: stored, approved: stored, reviewerId: employeeId };
    const checkSocraticReferences = async () => {
      if (draft.type !== 'professor_qa') return;
      const payload = object(draft.approvedPayload);
      if (payload.socraticOnly !== true) return;
      const ids = wikiTeachingReferenceIds(payload.answerMd as string);
      if (!ids.length) return;
      const refs = await tx.tutorTeachingCard.findMany({
        where: { courseId, deletedAt: null, id: { in: ids } },
        select: { id: true, draft: true },
      });
      const valid = new Set(
        refs
          .filter((row) => object(row.draft).type === 'ref_obj')
          .map((row) => row.id),
      );
      if (ids.some((key) => !valid.has(key)))
        throw new BadRequestException('MISUNDERSTANDING_LINK_INVALID');
    };
    if (!id) {
      if (legacyType) throw new BadRequestException('INVALID_TEACHING_CARD');
      await checkSocraticReferences();
      return tx.tutorTeachingCard.create({
        data: {
          id: stableId,
          courseId,
          ...saved,
          approvedRevision: 1,
          additionPosition,
          ...(importedAt && { createdAt: importedAt }),
        },
      });
    }
    const existing = await tx.tutorTeachingCard.findFirst({
      where: { id, courseId, deletedAt: null },
    });
    if (!existing) throw new NotFoundException('TEACHING_CARD_NOT_FOUND');
    const existingType = (existing.draft as Prisma.JsonObject).type;
    if (
      (existingType === 'ref_obj') !== (draft.type === 'ref_obj') ||
      (legacyType && existingType !== draft.type)
    )
      throw new BadRequestException('INVALID_TEACHING_CARD');
    if (existing.revision !== revision)
      throw new ConflictException('TEACHING_CARD_REVISION_CHANGED');
    const previous = existing.draft as Prisma.JsonObject;
    if (existingType !== draft.type) {
      const rows = await tx.tutorTeachingCard.findMany({
        where: { courseId, deletedAt: null },
        select: { draft: true },
      });
      if (
        rows.some((row) => {
          const item = object(row.draft);
          return (
            item.type === 'misunderstanding' &&
            Array.isArray(item.links) &&
            item.links.includes(stableId)
          );
        })
      )
        throw new ConflictException('MISUNDERSTANDING_LINK_INVALID');
    }
    if (
      draft.type === 'ref_obj' &&
      (hasReferenceContent(previous) || wordMath)
    ) {
      const prior = referenceWordMath(previous);
      const [asset] = (draft.approvedPayload as Prisma.InputJsonObject)
        .refObjects as Prisma.InputJsonObject[];
      saved.draft = saved.approved = storeReferenceContent(
        draft,
        wordMath ?? (prior?.value === asset.value ? prior?.xml : undefined),
      );
    }
    if (draft.type === 'professor_qa' && existingType === 'professor_qa') {
      const payload = draft.approvedPayload as Prisma.InputJsonObject;
      if (object(previous.approvedPayload).socraticOnly === true)
        Object.assign(payload, { socraticOnly: true });
      if (payload.similarQuestions === undefined) {
        const { similarQuestions } = object(previous.approvedPayload);
        if (Array.isArray(similarQuestions))
          Object.assign(payload, { similarQuestions });
      }
    }
    await checkSocraticReferences();
    const converting =
      existingType === 'concept' &&
      draft.type === 'concept' &&
      object(draft.approvedPayload).definitionName !== undefined &&
      object(previous.approvedPayload).definitionName === undefined;
    const legacy =
      previous.legacyDefinition ?? (converting ? previous : undefined);
    if (legacy)
      saved.draft = {
        ...draft,
        legacyDefinition: legacy,
      };
    return tx.tutorTeachingCard.update({
      where: { id },
      data: {
        ...saved,
        approvedRevision: existing.revision + 1,
        revision: { increment: 1 },
      },
    });
  }
}
