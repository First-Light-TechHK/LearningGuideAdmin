import type { Course, CourseIdentity, ExternalCourseStatus } from '../../api/knowledge'

export function courseLabelText(course: CourseIdentity) {
  const title = course.displayTitle === undefined ? course.title : course.displayTitle
  return [course.courseCode, title].filter(Boolean).join(' · ')
}

export function inactiveCourse(course?: CourseIdentity) {
  return course?.courseStatus === 'archived' || course?.courseStatus === 'deleted'
}

interface KnowledgeCourseOption {
  value: string
  localCourseId: string | null
  course: CourseIdentity
  aliases: Array<string | null | undefined>
}

const knowledgeCourseKey = (id: string) => `knowledge:${id}`

export function knowledgeCourseOptions(courses: Course[], catalogue: ExternalCourseStatus[]) {
  const byId = new Map(courses.map(course => [course.id, course]))
  const shownIds = new Set<string>()
  const online: KnowledgeCourseOption[] = []
  const offline: KnowledgeCourseOption[] = []
  for (const entry of catalogue) {
    const id = entry.localCourseId
    const local = id ? byId.get(id) : undefined
    if (id && (inactiveCourse(local) || shownIds.has(id))) continue
    if (id) shownIds.add(id)
    const group = entry.courseStatus === 'offline' ? offline : online
    group.push({
      value: id ? knowledgeCourseKey(id) : entry.externalId,
      localCourseId: id,
      course: entry,
      aliases: id ? [entry.externalId, local ? local.externalId : entry.legacyExternalId, id] : [],
    })
  }
  const legacy: KnowledgeCourseOption[] = courses
    .filter(course => !inactiveCourse(course) && !shownIds.has(course.id))
    .map(course => ({
      value: knowledgeCourseKey(course.id),
      localCourseId: course.id,
      course: course.legacyTitle ? { ...course, displayTitle: course.legacyTitle } : course,
      aliases: [course.externalId, course.commerceCourseId, course.id],
    }))
  return { online, offline, legacy }
}

export function findKnowledgeCourseOption(groups: ReturnType<typeof knowledgeCourseOptions>, value: string | null | undefined) {
  if (!value) return undefined
  const options = [...groups.online, ...groups.offline, ...groups.legacy]
  const exact = options.find(option => option.value === value)
  if (exact) return exact
  const matches = options.filter(option => option.aliases.includes(value))
  return matches.length === 1 ? matches[0] : undefined
}
