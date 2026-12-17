import type { CourseDetail } from '../../src/backoffice/contracts/course'
import type { StudySave } from '../../src/backoffice/pages/course-editor/drafts/studySave'
import type { Call } from './helpdesk-fake'

/** The server fixture only handles the new, single request. Tests observe its actual payload. */
export function acceptStudy(course: CourseDetail, call: Call, override = {}) {
  const { requestId, language, patch } = call.body as StudySave['body']
  const lesson = course.lessons.find((item) => call.path.endsWith('/lessons/' + item.id + '/study'))!
  const accepted = { ...patch, ...override }
  for (const loc of lesson.localizations) {
    const title = loc.language === 'en-GB' ? accepted.titleEn : accepted.titleZh
    const desc = loc.language === 'en-GB' ? accepted.descEn : accepted.descZh
    if (title !== undefined) loc.title = title
    if (desc !== undefined) loc.description = desc
    if (language === loc.language && accepted.textHtml !== undefined) loc.textHtml = accepted.textHtml
  }
  if (accepted.readings) {
    const readings = accepted.readings.map((row, i) => ({
      ...row,
      id: row.id ?? 'reading-' + i,
      lessonId: lesson.id,
      language: 'en-GB',
      sortOrder: i,
    }))
    lesson.readings = readings
    accepted.readings = readings
  }
  if (accepted.points) {
    const points = accepted.points.map((row, i) => ({
      ...row,
      id: row.id ?? 'vp-' + i,
      code: row.code ?? 'V' + (i + 1),
      lessonId: lesson.id,
      language,
      source: 'VIDEO',
      sortOrder: i,
    }))
    lesson.learningPoints = [
      ...lesson.learningPoints.filter((point) => point.source !== 'VIDEO' || point.language !== language),
      ...points,
    ]
    accepted.points = points
  }
  course.revision = (course.revision ?? 0) + 1
  const readingVersion = accepted.readings ? `v${course.revision}` : undefined
  if (readingVersion !== undefined) lesson.readingListVersion = readingVersion
  return { data: { requestId, revision: course.revision, accepted, readingVersion } }
}
