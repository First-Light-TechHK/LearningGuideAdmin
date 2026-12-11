import { BadRequestException, ConflictException } from '@nestjs/common';
import type { PrismaService } from './prisma.service';

export function inactiveKnowledgeCourse() {
  return new ConflictException({
    code: 'KNOWLEDGE_COURSE_INACTIVE',
    message:
      'This knowledge course is inactive. Its content is available for download.',
  });
}

export const knowledgeCourseStateSelect = {
  retiredSource: true,
  commerceCourse: { select: { archivedAt: true } },
} as const;

export function courseInactive(
  course:
    | {
        retiredSource?: unknown;
        commerceCourse?: { archivedAt: Date | null } | null;
      }
    | null
    | undefined,
) {
  return Boolean(course?.retiredSource || course?.commerceCourse?.archivedAt);
}

export async function authorizeKnowledgeCourseRequest(
  source: PrismaService | (() => PrismaService),
  method: string,
  path: string,
  body: unknown,
  queryCourseId?: unknown,
) {
  let segments: string[];
  try {
    segments = path
      .replace(/^\/api\//i, '')
      .replace(/\/+$/, '')
      .split('/')
      .map(decodeURIComponent);
  } catch {
    throw new BadRequestException('Invalid course route.');
  }
  const [route, id, operation] = segments;
  if (!id) return;
  const db = () => (typeof source === 'function' ? source() : source);
  const scope = route.toLowerCase();
  const subroute = id.toLowerCase();
  const child =
    scope === 'ai' && subroute === 'config'
      ? operation
      : operation?.toLowerCase();
  const readable = method === 'GET' || method === 'HEAD';
  const courseId = () => {
    if (scope === 'courses') {
      if (
        readable &&
        [undefined, 'releases', 'knowledge-draft-package'].includes(child)
      )
        return;
      return id;
    }
    if (scope === 'files' && subroute === 'images') return child;
    if (scope === 'ai' && subroute === 'config')
      return child ?? bodyCourseId(body);
    if (scope === 'ai' && subroute === 'chat-stream') return bodyCourseId(body);
    if (
      scope === 'files' &&
      subroute === 'convert' &&
      typeof queryCourseId === 'string'
    )
      return queryCourseId;
    return undefined;
  };
  if (scope === 'releases' && (!readable || !child)) {
    const release = await db().release.findUnique({
      where: { id },
      select: { course: { select: knowledgeCourseStateSelect } },
    });
    if (courseInactive(release?.course)) throw inactiveKnowledgeCourse();
  } else if (scope === 'pages') {
    const page = await db().page.findUnique({
      where: { id },
      select: { course: { select: knowledgeCourseStateSelect } },
    });
    if (courseInactive(page?.course)) throw inactiveKnowledgeCourse();
  } else {
    const target = courseId();
    if (!target) return;
    const course = await db().course.findUnique({
      where: { id: target },
      select: knowledgeCourseStateSelect,
    });
    if (courseInactive(course)) throw inactiveKnowledgeCourse();
  }
}

function bodyCourseId(body: unknown) {
  return body &&
    typeof body === 'object' &&
    'courseId' in body &&
    typeof body.courseId === 'string'
    ? body.courseId
    : undefined;
}
