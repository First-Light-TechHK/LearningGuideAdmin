import {
  CallHandler,
  createParamDecorator,
  ConflictException,
  ExecutionContext,
  Injectable,
  NotFoundException,
  NestInterceptor,
} from '@nestjs/common';
import type { Response } from 'express';
import type { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';

import type { BackofficeRequest } from '../backoffice/nest/request-context';
import type {
  CourseTx,
  LegacyLessonEdit,
  LegacyRevision,
} from './course-write';
import { employeeNames } from './employee-names';

/**
 * 草稿乐观并发（PRD §23："他人已更新，请刷新"）。
 *
 * 标准 HTTP 条件请求：读课程时响应头 `ETag: "r<revision>"`，写草稿时带 `If-Match`。
 * 只有持有课程行锁的正文事务可以改版本。详情响应取同一快照的版本，
 * 其他写响应在提交后才发 ETag。只有同人上一次修改同一课时语言的不同字段时，旧表单才可共用一个 ETag。
 */

/** PRD L727。`name` 是上一位保存的人；没有记录时读作 someone else。 */
export function courseStaleMessage(name: string | null): string {
  return `This course was updated by ${name ?? 'someone else'}. Reload to see the latest changes.`;
}

const ETAG = /^(?:W\/)?"r(\d+)"$/;

export function etagFor(revision: number): string {
  return `"r${revision}"`;
}

/** 解析 If-Match；没有、`*` 或格式不认识都返回 null（不做检查）。 */
export function parseIfMatch(header: string | string[] | undefined) {
  const value = Array.isArray(header) ? header[0] : header;
  const match = value?.trim().match(ETAG);
  return match ? Number(match[1]) : null;
}

/** A detail returned after a write can already reflect a newer commit.
 * The entity tag must always describe the body actually sent. */
@Injectable()
export class DraftRevisionInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const response = context.switchToHttp().getResponse<Response>();
    return next.handle().pipe(
      tap((body: unknown) => {
        const revision = (body as { revision?: unknown } | null)?.revision;
        if (typeof revision === 'number')
          response.setHeader('ETag', etagFor(revision));
      }),
    );
  }
}

// Only the legacy partial lesson PUT can prove that the immediately
// preceding change touched different fields. RevisionBy alone cannot do so.
async function disjointLessonPatch(
  tx: CourseTx,
  edit: LegacyLessonEdit,
  courseId: string,
  revision: number,
  defaultLanguage: string,
) {
  if (!edit.fields.length) return false;
  const prior = await tx.lessonLegacyWrite.findFirst({
    where: {
      lessonId: edit.lessonId,
      lesson: { courseId, archivedAt: null },
      revision,
      language: edit.language ?? defaultLanguage,
    },
    select: { fields: true },
  });
  return (
    !!prior?.fields.length &&
    edit.fields.every((field) => !prior.fields.includes(field))
  );
}

// The caller keeps this lock until both the content and its version commit.
export async function claimRevision(
  tx: CourseTx,
  courseId: string,
  actor: string | null,
  expected: number | null,
  intent?: LegacyLessonEdit | 'check-only',
) {
  const [current] = await tx.$queryRaw<
    {
      revision: number;
      revisionBy: string | null;
      defaultContentLanguage: string;
    }[]
  >`SELECT revision, "revisionBy", "defaultContentLanguage" FROM "CommerceCourse"
      WHERE id = ${courseId} AND "archivedAt" IS NULL FOR UPDATE`;
  if (!current) {
    throw new NotFoundException({
      code: 'COURSE_NOT_FOUND',
      message: 'Course not found',
    });
  }
  if (
    expected == null ||
    current.revision === expected ||
    (typeof intent === 'object' &&
      actor != null &&
      current.revisionBy === actor &&
      expected === current.revision - 1 &&
      (await disjointLessonPatch(
        tx,
        intent,
        courseId,
        current.revision,
        current.defaultContentLanguage,
      )))
  ) {
    if (intent === 'check-only') return { revision: current.revision };
    const revision = current.revision + 1;
    await tx.$executeRaw`UPDATE "CommerceCourse"
      SET revision = ${revision}, "revisionBy" = ${actor}::uuid
      WHERE id = ${courseId}`;
    return { revision };
  }
  const names = await employeeNames(tx, [current.revisionBy]);
  const updatedByName = current.revisionBy
    ? (names.get(current.revisionBy) ?? null)
    : null;
  throw new ConflictException({
    code: 'COURSE_STALE',
    message: courseStaleMessage(updatedByName),
    details: {
      revision: current.revision,
      updatedBy: current.revisionBy,
      updatedByName,
    },
  });
}

export function draftRevision(
  actor: string | null,
  expected: number | null,
  onCommit?: (revision: number) => void,
): LegacyRevision {
  return async (tx, courseId, intent) => {
    const claim = await claimRevision(tx, courseId, actor, expected, intent);
    return () => onCommit?.(claim.revision);
  };
}

export const DraftRevision = createParamDecorator(
  (_: unknown, context: ExecutionContext): LegacyRevision => {
    const http = context.switchToHttp();
    const req = http.getRequest<BackofficeRequest>();
    const response = http.getResponse<Response>();
    return draftRevision(
      req.employee?.employeeId ?? null,
      parseIfMatch(req.headers['if-match']),
      (revision) => response.setHeader('ETag', etagFor(revision)),
    );
  },
);
