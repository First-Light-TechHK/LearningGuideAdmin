export type CoursewareValue = string | number | boolean
export type CoursewareVersion = {
  id: string
  coursewareId: string
  label: string
  status: 'DRAFT' | 'PUBLISHED' | 'WITHDRAWN'
  archivedAt: string | null
  manifest: {
    title: string
    protocol: 0 | 1
    entry: string
    teachingNotes: string
    inputs: Record<string, { type: 'string' | 'number' | 'boolean'; label: string; min?: number; max?: number; integer?: boolean; default?: CoursewareValue }>
  }
}

export type CoursewareUsage = {
  courseId: string
  courseTitle: string
  id: string
  code: string
  liveStatus?: 'ONLINE' | 'HIDDEN' | 'OFFLINE'
}

export type CoursewareUsages = { drafts: CoursewareUsage[]; live: CoursewareUsage[] }

export type CoursewarePlacement = {
  id?: string
  versionId: string
  scope: 'lesson' | 'course'
  position?: 'before' | 'after'
  recommend: boolean
  guide: string
  inputs: Record<string, CoursewareValue>
}
