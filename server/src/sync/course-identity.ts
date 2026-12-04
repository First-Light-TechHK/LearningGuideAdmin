import type { Prisma } from '@prisma/client';
import { pickSummaryLocalization } from '../commerce-courses/course-summary';
import { legacyCourseTitles } from './course-registry';

export const commerceIdentitySelect = {
  id: true,
  code: true,
  archivedAt: true,
  liveStatus: true,
  defaultContentLanguage: true,
  localizations: {
    orderBy: { language: 'asc' },
    select: { language: true, title: true },
  },
} as const satisfies Prisma.CommerceCourseSelect;

type CommerceIdentity = Prisma.CommerceCourseGetPayload<{
  select: typeof commerceIdentitySelect;
}>;

export function catalogueIdentity(course: CommerceIdentity) {
  return {
    courseCode: course.code,
    displayTitle:
      pickSummaryLocalization(
        course.localizations,
        course.defaultContentLanguage,
      )?.title.trim() || null,
  };
}

function retiredIdentity(value?: Prisma.JsonValue) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (typeof value.id !== 'string' || typeof value.code !== 'string')
    return null;
  return {
    id: value.id,
    code: value.code,
    title: typeof value.title === 'string' ? value.title : null,
    at: typeof value.at === 'string' ? value.at : null,
  };
}

export function presentCourse<
  T extends {
    title: string;
    externalId?: string | null;
    commerceCourse: CommerceIdentity | null;
    retiredSource?: Prisma.JsonValue;
  },
>({ commerceCourse, retiredSource, ...course }: T) {
  const retired = retiredIdentity(retiredSource);
  return {
    ...course,
    ...(course.externalId && !commerceCourse && !retired
      ? { legacyTitle: legacyCourseTitles.get(course.externalId) }
      : {}),
    ...(commerceCourse
      ? catalogueIdentity(commerceCourse)
      : {
          courseCode: retired?.code ?? null,
          displayTitle: retired?.title ?? course.title,
        }),
    retiredAt: commerceCourse?.archivedAt?.toISOString() ?? retired?.at ?? null,
    courseStatus: retired
      ? 'deleted'
      : commerceCourse?.archivedAt
        ? 'archived'
        : commerceCourse?.liveStatus === 'OFFLINE'
          ? 'offline'
          : commerceCourse
            ? 'active'
            : 'unlinked',
  };
}
