import { http } from './client'
import { fetchFileDownload, type DownloadOptions } from './fileDownload'
import type { AxiosRequestConfig } from 'axios'

type UploadOptions = Pick<AxiosRequestConfig, 'signal' | 'onUploadProgress'>

// ============ 类型（与后端 Prisma 模型字段对齐，§2） ============

export type SyncState = 'SYNCED' | 'STALE'
export interface ReleasePackagePreview {
  draft: boolean
  unlinkedCards: string[]
  id: string | null
  versionTag: string
  sourceCourse: string
  pages: number
  cards: number
  images: number
  conflicts: string[]
  types: {type: string; count: number}[]
  duplicate: boolean
}

export interface PageNode {
  editStamp?: string
  id: string
  title: string
  contentMd: string
  /** H1-H6 级标签映射：{ "h{n}-slug": ["tag1"] }（2026-10-16：移除页面级 tags） */
  sectionTags: Record<string, string[]> | null
  sortOrder: number
  syncState: SyncState
}

export interface CourseIdentity {
  title: string
  courseCode?: string | null
  displayTitle?: string | null
  retiredAt?: string | null
  retiredReason?: string | null
  courseStatus?: 'active' | 'offline' | 'archived' | 'deleted' | 'unlinked'
}

export interface Course extends CourseIdentity {
  id: string
  title: string
  description: string | null
  externalId: string | null
  commerceCourseId?: string | null
  legacyTitle?: string
  createdAt: string
  updatedAt: string
}

/** 2026-10-16 扁平化：原 Course.lessons → Course.pages（两级结构） */
export interface CourseDetail extends Course {
  pages: PageNode[]
}

export interface ReleaseSummary {
  id: string
  versionTag: string
  revisionNotes: string
  createdAt: string
  /** 是否为 Live（上线）版本（2026-10-20 语义：`currentReleaseId`） */
  isActive: boolean
  /** 是否为 AI Tutor 后台「测试所选 Release」（2026-10-20 新增；删除保护用） */
  isTestSelected: boolean
  /** 是否为当前编辑版本（2026-10-20 新增：`Course.editingReleaseId`；历史弹窗 `editing` 标识） */
  isEditing: boolean
  hasEditorSnapshot?: boolean
  indexStatus?: 'building' | 'ready' | 'missing' | 'failed'
  indexChunkCount?: number
}

export interface ReleaseDetail
  extends Omit<ReleaseSummary, 'isActive' | 'isTestSelected' | 'isEditing'> {
  courseId: string
  isActive?: boolean
  isTestSelected?: boolean
  isEditing?: boolean
  snapshotData: {
    teachingPackage?: { cards: Array<{ approvedPayload?: { refObjects?: import('./teachingCards').TeachingRef[] } }> }
    pages: Array<{
      id: string
      title: string
      contentMd: string
      sectionTags: Record<string, string[]> | null
    }>
  }
}

// 外部源同步（§3.2.2 / §5.1.4）
export interface ExternalCourseStatus extends CourseIdentity {
  legacyExternalId?: string
  externalId: string
  title: string
  localCourseId: string | null
  status: 'not_synced' | 'synced' | 'has_updates'
}

export interface SyncSummary {
  created: number
  /** 2026-10-26 新增：新建的课程数（映射表课程首次导入时无 lesson，需单独计数） */
  courseCreated: number
  /** 2026-10-22 标题同步新增：更新过的标题数（课程标题 + 课时标题） */
  updated: number
  staleMarked: number
  unchanged: boolean
}

// ============ 接口封装（§5.1 知识库相关） ============

export const knowledgeApi = {
  // 课程 CRUD（§5.1.1）
  listCourses: () =>
    http.get<Course[]>('/courses').then((r) => r.data),
  getCourse: (id: string) =>
    http.get<CourseDetail>(`/courses/${id}`).then((r) => r.data),
  deleteCourse: (id: string) =>
    http.delete(`/courses/${id}`).then((r) => r.data),

  // 页面 CRUD（§5.1.2，2026-10-16 扁平化：Page 直接挂 Course）
  // 2026-10-27：contentMd 可能是整份上传文档（数 MB），默认 15s 超时不够，建页/保存单独放宽到 120s
  createPage: (
    courseId: string,
    data: { title: string; contentMd: string; sectionTags?: Record<string, string[]>; requestId?: string },
  ) =>
    http
      .post<PageNode>(`/courses/${courseId}/pages`, data, { timeout: 120_000 })
      .then((r) => r.data),
  updatePage: (
    id: string,
    data: { title?: string; contentMd?: string; sectionTags?: Record<string, string[]>; sortOrder?: number },
    workspaceStamp?: string,
    pageStamp?: string,
  ) =>
    http
      .put<PageNode>(`/pages/${id}`, data, { timeout: 120_000, headers: { 'X-Workspace-Stamp': workspaceStamp, 'X-Page-Stamp': pageStamp } })
      .then((r) => r.data),
  /** 批量重排 Course 下 Page 顺序（§5.1.2，2026-10-19 新增，左侧树拖拽排序用） */
  reorderPages: (courseId: string, orderedIds: string[]) =>
    http
      .put<{ orderedIds: string[] }>(`/courses/${courseId}/pages/reorder`, { orderedIds })
      .then((r) => r.data),
  deletePage: (id: string) =>
    http.delete(`/pages/${id}`).then((r) => r.data),
  clearCoursePages: (courseId: string, expectedPageIds: string[]) =>
    http
      .delete<{ deletedPageIds: string[] }>(`/courses/${courseId}/pages`, {
        data: { expectedPageIds },
      })
      .then((r) => r.data),

  // 发布与版本（§5.1.3）
  publish: (courseId: string, revisionNotes: string) =>
    http.post<ReleaseDetail>(`/courses/${courseId}/release`, {
      revisionNotes,
    }).then((r) => r.data),
  listReleases: (courseId: string) =>
    http.get<ReleaseSummary[]>(`/courses/${courseId}/releases`).then((r) => r.data),
  rebuildReleaseIndex: (releaseId: string) =>
    http.post<{ id: string }>(`/releases/${releaseId}/rebuild-index`).then((r) => r.data),
  getRelease: (releaseId: string) =>
    http.get<ReleaseDetail>(`/releases/${releaseId}`).then((r) => r.data),
  /** 删除版本（§3.4.5，2026-10-20 新增）：Live / 后台测试所选版本后端返回 409 */
  deleteRelease: (releaseId: string) =>
    http
      .delete<{ id: string; versionTag: string }>(`/releases/${releaseId}`)
      .then((r) => r.data),
  activateRelease: (courseId: string, releaseId: string) =>
    http
      .post<{ id: string; versionTag: string }>(
        `/courses/${courseId}/activate-release`,
        { releaseId },
      )
      .then((r) => r.data),
  /** Set Live（§3.4.4，2026-10-20 新增）：轻量切换上线指针，不重建草稿 */
  setLive: (courseId: string, releaseId: string) =>
    http
      .post<{ id: string; versionTag: string }>(`/courses/${courseId}/set-live`, {
        releaseId,
      })
      .then((r) => r.data),

  /**
   * 导出 Release 快照为 ZIP；有图片的页面为 DOCX，其余为 MD。
   * 后端返回 application/zip，客户端触发浏览器下载。
   * 错误处理对齐 axios http 拦截器：401/403 通知会话变更，解析后端统一错误信封。
   */
  exportRelease: (
    releaseId: string,
    kind: 'export' | 'package' = 'export',
    options?: DownloadOptions,
  ) => fetchFileDownload(`/api/releases/${encodeURIComponent(releaseId)}/${kind}`,
    releaseId + (kind === 'package' ? '.lgknowledge.zip' : '.zip'), { headers: { Accept: 'application/zip' } }, options),

  exportKnowledgeDraft: (courseId: string, options?: DownloadOptions) =>
    fetchFileDownload(`/api/courses/${encodeURIComponent(courseId)}/knowledge-draft-package`,
      courseId + '_draft.lgknowledge.zip', { headers: { Accept: 'application/zip' } }, options),

  importReleasePackage: (courseId: string, file: File, action: 'preview' | 'apply', options?: UploadOptions) => {
    const form = new FormData()
    form.append('file', file)
    return http.post<ReleasePackagePreview>(`/courses/${courseId}/release-package/${action}`, form, { ...options, timeout: 180000 }).then(r => r.data)
  },

  // 同步（§5.1.4 / §3.2.2 外部源接管模型）
  listExternalCourses: () =>
    http.get<ExternalCourseStatus[]>('/sync/external-courses?includeOffline=true').then((r) => r.data),
  syncCourseTitles: () =>
    http.post<SyncSummary>('/sync/course-titles').then((r) => r.data),
  syncStructure: (externalId: string) =>
    http.post<SyncSummary>('/sync/structure', { externalId }).then((r) => r.data),
  syncAll: (externalId: string) =>
    http.post<SyncSummary>('/sync/all', { externalId }).then((r) => r.data),

  // 文档转换（§5.1.5 / §3.2.3 / §10）：仅本地转换返回预览，不建页；
  // Import 经上方 createPage（§5.1.2）建页
  convertFile: (file: File, courseId: string, options?: UploadOptions) => {
    const form = new FormData()
    form.append('file', file)
    return http
      .post<ConvertedDocument>(`/files/convert?courseId=${encodeURIComponent(courseId)}`, form, { ...options, timeout: 60000 })
      .then((r) => r.data)
  },
  uploadImage: (file: File, courseId: string, options?: UploadOptions) => {
    const form = new FormData()
    form.append('file', file)
    return http.post<{ url: string }>(`/files/images/${encodeURIComponent(courseId)}`, form, { ...options, timeout: 120000 }).then((r) => r.data)
  },
}

/** §5.1.5 转换结果（title=文件名去扩展名） */
export interface ConvertedDocument {
  title: string
  markdown: string
}

/** §10.1 上传白名单（与 server/src/files/files.service.ts ALLOWED_EXTENSIONS 保持一致） */
export const UPLOAD_ALLOWED_EXTENSIONS = [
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
] as const

export const IMAGE_UPLOAD_MAX_MIB = 20
export const IMAGE_UPLOAD_MAX_BYTES = IMAGE_UPLOAD_MAX_MIB * 1024 * 1024
export const IMAGE_UPLOAD_FORMATS = 'JPEG/JFIF, PNG/APNG, GIF, WebP, AVIF, HEIC/HEIF, TIFF, BMP/DIB, SVG'
export const IMAGE_UPLOAD_UNIT = 'MiB'
export const IMAGE_UPLOAD_ACCEPT = '.jpg,.jpeg,.jfif,.png,.gif,.webp,.apng,.avif,.heic,.heif,.tif,.tiff,.bmp,.dib,.svg'

/** §10.1 单文件大小上限 15MB */
export const UPLOAD_MAX_FILE_SIZE = 15 * 1024 * 1024
