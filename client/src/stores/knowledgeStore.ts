import { create } from 'zustand'
import { captureLocalDraftCleanup, clearReplacedLocalDrafts, clearSavedLocalDraft } from './knowledgeDraftStorage'
import { findKnowledgeCourseOption, knowledgeCourseOptions } from '../components/knowledge/courseIdentity'
import {
  knowledgeApi,
  type Course,
  type CourseDetail,
  type ExternalCourseStatus,
  type PageNode,
  type SyncSummary,
} from '../api/knowledge'

/** 编辑器草稿状态（§3.3：编辑期间每 5 秒自动保存，离开编辑页/切页立即保存） */
export type SaveState = 'idle' | 'dirty' | 'saving' | 'saved' | 'error' | 'conflict' | 'refreshError'

interface PageDraft {
  workspaceStamp?: string
  pageStamp?: string
  pageId: string
  title: string
  contentMd: string
  /** H1-H6 级标签映射：{ "h{n}-slug": ["tag1"] } */
  sectionTags: Record<string, string[]>
  saveState: SaveState
}

interface KnowledgeState {
  draftEmployeeId: string | null
  courses: Course[]
  details: Record<string, CourseDetail>
  expandedCourseIds: string[]
  selectedCourseId: string | null
  selectedPageId: string | null
  lastPageIdByCourse: Record<string, string>
  draft: PageDraft | null
  loading: boolean

  // 外部源同步（§3.2.2）
  externalCourses: ExternalCourseStatus[]
  externalCoursesError: string | null
  selectedExternalId: string | null
  syncing: boolean

  loadCourses: () => Promise<void>
  toggleExpand: (courseId: string) => Promise<void>
  selectPage: (courseId: string, pageId: string) => Promise<void>
  editDraft: (patch: Partial<Pick<PageDraft, 'title' | 'contentMd' | 'sectionTags' | 'pageStamp'>>) => void
  /** 立即保存；返回 false 表示失败（调用方必须阻断切页/切课程等后续动作） */
  flushSave: () => Promise<boolean>

  deleteCourse: (id: string) => Promise<void>
  createPage: (courseId: string, title: string, requestId?: string, contentMd?: string) => Promise<PageNode>
  deletePage: (courseId: string, pageId: string) => Promise<void>
  clearCoursePages: (courseId: string, expectedPageIds: string[]) => Promise<void>
  /** 批量重排 Course 下 Page 顺序（§5.1.2，2026-10-19：左侧树拖拽排序） */
  reorderPages: (courseId: string, orderedIds: string[]) => Promise<void>

  refreshDetail: (courseId: string, fresh?: boolean) => Promise<void>

  loadExternalCourses: () => Promise<void>
  /** 切换同步目标；传 null 回到「全部课件」视图（BUG-0227） */
  selectExternal: (externalId: string | null) => Promise<void>
  refreshCourseCatalogue: () => Promise<SyncSummary>

  /** 弹窗 Import（§3.2.3 两步流程）：以转换预览内容建页 → 刷新树并选中新页 */
  importDocument: (
    courseId: string,
    doc: { title: string; contentMd: string; requestId?: string },
  ) => Promise<void>

  prepareActivateRelease: (courseId: string) => () => Promise<void>

  /** TOC 点击：设置目标 heading 文本，PageEditor 监听后滚动定位 */
  tocScrollTarget: string | null
  scrollToHeading: (heading: string) => void
  clearTocScrollTarget: () => void
}

/**
 * 自动保存节奏（2026-10-29 用户指定）：
 * - 编辑期间每 5 秒自动保存一次；
 * - 离开编辑页 / 切换页面 / 切换课程时立即保存（flushSave）。
 */
const AUTOSAVE_INTERVAL_MS = 5_000
let autosaveTimer: ReturnType<typeof setInterval> | null = null
/** 当前在飞的保存请求（串行化，防止乱序 PUT 覆盖新内容） */
let savingPromise: Promise<boolean> | null = null
const detailRequests = new Map<string, { request: Promise<void>; applied: boolean }>()
let catalogueRequest: Promise<SyncSummary> | undefined
let catalogueRequestVersion = 0
let catalogueRefreshVersion = 0
const reorders = new Map<string, { next: string[] | null; done: Promise<void> }>()
let selectionVersion = 0

function stopAutosave() {
  if (autosaveTimer) {
    clearInterval(autosaveTimer)
    autosaveTimer = null
  }
}

function startAutosave() {
  if (autosaveTimer) return
  autosaveTimer = setInterval(() => {
    void useKnowledgeStore.getState().flushSave()
  }, AUTOSAVE_INTERVAL_MS)
}

/**
 * 编辑器注册的「把当前文档立即提交进 draft」回调（2026-10-29）。
 * 编辑器文本即 contentMd，提交只是取一次字符串（300ms 防抖）；切页/保存前必须调用它，
 * 否则会保存旧内容、丢失最后几次输入。
 */
let draftFlusher: (() => void) | null = null

export function registerDraftFlusher(fn: (() => void) | null) {
  draftFlusher = fn
}

export const useKnowledgeStore = create<KnowledgeState>((set, get) => ({
  draftEmployeeId: null,
  courses: [],
  details: {},
  expandedCourseIds: [],
  selectedCourseId: null,
  selectedPageId: null,
  lastPageIdByCourse: {},
  draft: null,
  loading: false,

  externalCourses: [],
  externalCoursesError: null,
  selectedExternalId: null,
  syncing: false,

  async loadCourses() {
    const version = catalogueRefreshVersion
    set({ loading: true })
    try {
      const courses = await knowledgeApi.listCourses()
      if (version !== catalogueRefreshVersion) return
      set({ courses })
      const sel = get().selectedCourseId
      if (sel && get().details[sel]) {
        await get().refreshDetail(sel)
      }
    } finally {
      set({ loading: false })
    }
  },

  async toggleExpand(courseId) {
    const { expandedCourseIds, details } = get()
    if (expandedCourseIds.includes(courseId)) {
      set({ expandedCourseIds: expandedCourseIds.filter((id) => id !== courseId) })
      return
    }
    set({ expandedCourseIds: [...expandedCourseIds, courseId] })
    if (!details[courseId]) await get().refreshDetail(courseId)
  },

  async selectPage(courseId, pageId) {
    const selection = ++selectionVersion
    // 2026-10-22 修复：重复点击当前 Page 不重置 draft，避免编辑器反复 replaceBlocks
    // 导致目录/正文出现重复 Heading。
    if (
      get().selectedCourseId === courseId &&
      get().selectedPageId === pageId &&
      get().draft
    )
      return
    // 保存失败必须阻断切页，否则整页编辑内容会被新 draft 覆盖而丢失
    if (!(await get().flushSave())) return
    // 收尾：把等待窗口内的新输入再提交并保存（最多 3 次有界重试），仍不干净则放弃切换
    for (let attempt = 0; attempt < 3; attempt++) {
      draftFlusher?.()
      if (!(await get().flushSave())) return
      const st = get().draft
      if (!st || st.saveState === 'saved' || st.saveState === 'idle') break
      if (attempt === 2) return
      await new Promise((r) => setTimeout(r, 120))
    }
    // 最后一刻再做一次提交：覆盖「最后一次 flush 与 set 之间」的输入（同步、零成本）
    draftFlusher?.()
    const leaving = get().draft
    if (selection !== selectionVersion || (leaving && leaving.saveState !== 'saved' && leaving.saveState !== 'idle')) return
    // 保存可能真的写了库并刷新了详情：必须在保存之后再取 page，避免用旧 contentMd 作为新页基线
    const page = get().details[courseId]?.pages.find((p) => p.id === pageId)
    if (!page) return
    set({
      selectedCourseId: courseId,
      selectedPageId: pageId,
      lastPageIdByCourse: { ...get().lastPageIdByCourse, [courseId]: pageId },
      draft: {
        pageId,
        workspaceStamp: get().details[courseId]?.updatedAt,
        pageStamp: page.editStamp,
        title: page.title,
        contentMd: page.contentMd,
        sectionTags: page.sectionTags ?? {},
        saveState: 'idle',
      },
    })
  },

  editDraft(patch) {
    const { draft } = get()
    if (!draft) return
    set({
      draft: { ...draft, ...patch, saveState: 'dirty' },
    })
    // 2026-10-29：不再每次编辑都防抖保存（1 次全量序列化 + 1 次写库太贵），
    // 改为编辑期间每 5 秒自动保存；离开编辑页/切页时由 flushSave 立即保存。
    startAutosave()
  },

  /**
   * 立即保存当前草稿（2026-10-29 重写）。
   * - 返回 boolean：调用方（切页/切课程/发布）必须先判断，失败时阻断后续动作，避免静默丢稿；
   * - 用「请求快照」判定是否把状态置为 saved：请求期间用户又改了内容 → 保持 dirty 并重启自动保存，
   *   不会出现「标签显示已保存但服务器是旧内容」；
   * - 同一时刻只允许一个写入在飞（savingPromise 串行化），杜绝乱序 PUT 覆盖新内容。
   */
  async flushSave(): Promise<boolean> {
    // 先让编辑器把尚未提交的最新文本写进 draft
    draftFlusher?.()

    // 已有请求在飞：等它结束，再按最新内容决定是否补一次保存
    if (savingPromise) {
      const ok = await savingPromise
      if (!ok) return false
      return get().flushSave()
    }

    const { draft, selectedCourseId: courseId, draftEmployeeId } = get()
    if (!draft || draft.saveState === 'idle' || draft.saveState === 'saved') {
      stopAutosave()
      return true
    }

    stopAutosave()
    const { pageId, title, contentMd, sectionTags, workspaceStamp } = draft
    const sameWorkspace = () => {
      const current = get()
      return current.draftEmployeeId === draftEmployeeId && current.selectedCourseId === courseId && current.draft?.pageId === pageId &&
        current.draft.workspaceStamp === workspaceStamp
    }
    // A failed read must not replay a committed PUT over another editor's changes.
    let written = draft.saveState === 'refreshError'
    // Editing starts at the selected version, never at a later background refresh.
    let pageStamp = draft.pageStamp
    let failure: SaveState = 'error'
    if (!written) set({ draft: { ...draft, saveState: 'saving' } })
    savingPromise = (async () => {
      try {
        if (!written) {
          const saved = await knowledgeApi.updatePage(pageId, { title, contentMd, sectionTags }, workspaceStamp, pageStamp)
          if (saved?.id !== pageId) return false
          pageStamp = saved.editStamp ?? pageStamp
          written = true
        }
        if (!courseId || !sameWorkspace()) return false
        const refresh = get().refreshDetail(courseId, true)
        const reads = detailRequests.get(courseId)
        await refresh
        return reads?.applied === true
      } catch (error) {
        if ((error as { code?: string } | null)?.code === 'CONFLICT') failure = 'conflict'
        return false
      }
    })()
    const ok = await savingPromise
    savingPromise = null

    const cur = get().draft
    if (!cur || !sameWorkspace()) return false
    if (!written) {
      set({ draft: { ...cur, saveState: failure } })
      return false
    }
    if (cur.contentMd === contentMd && cur.title === title &&
        JSON.stringify(cur.sectionTags) === JSON.stringify(sectionTags)) {
      set({ draft: { ...cur, pageStamp, saveState: ok ? 'saved' : 'refreshError' } })
      if (draftEmployeeId) clearSavedLocalDraft(draftEmployeeId, draft)
    } else {
      set({ draft: { ...cur, pageStamp, saveState: 'dirty' } })
      startAutosave()
    }
    return ok
  },

  async loadExternalCourses() {
    if (catalogueRequest) return
    const version = ++catalogueRequestVersion
    try {
      const externalCourses = await knowledgeApi.listExternalCourses()
      if (version === catalogueRequestVersion) set({ externalCourses, externalCoursesError: null })
    } catch (e) {
      if (version === catalogueRequestVersion) set({ externalCoursesError: (e as Error).message })
    }
  },

  async selectExternal(externalId) {
    const selection = ++selectionVersion
    if (get().selectedExternalId === externalId) return
    // 与 selectPage 对齐：先提交最新文本、保存失败或仍有未落库内容则阻断，成功后再清本地草稿
    if (!(await get().flushSave())) return
    for (let attempt = 0; attempt < 3; attempt++) {
      draftFlusher?.()
      if (!(await get().flushSave())) return
      const st = get().draft
      if (!st || st.saveState === 'saved' || st.saveState === 'idle') break
      if (attempt === 2) return
      await new Promise((r) => setTimeout(r, 120))
    }
    draftFlusher?.()
    const leaving = get().draft
    if (selection !== selectionVersion || (leaving && leaving.saveState !== 'saved' && leaving.saveState !== 'idle')) return
    set({ selectedExternalId: externalId, selectedPageId: null, draft: null })
  },

  refreshCourseCatalogue() {
    if (catalogueRequest) return catalogueRequest
    catalogueRequestVersion += 1
    catalogueRequest = Promise.resolve().then(async () => {
      const summary = await knowledgeApi.syncCourseTitles()
      const [courses, externalCourses] = await Promise.all([
        knowledgeApi.listCourses(),
        knowledgeApi.listExternalCourses(),
      ])
      catalogueRefreshVersion += 1
      set(state => ({
        courses,
        externalCourses,
        externalCoursesError: null,
        selectedExternalId: findKnowledgeCourseOption(
          knowledgeCourseOptions(courses, externalCourses), state.selectedExternalId,
        )?.value ?? null,
      }))
      return summary
    }).finally(() => {
      catalogueRequest = undefined
      set({ syncing: false })
    })
    set({ syncing: true })
    return catalogueRequest
  },

  async importDocument(courseId, doc) {
    const page = await get().createPage(courseId, doc.title, doc.requestId, doc.contentMd)
    await get().selectPage(courseId, page.id).catch(() => {})
  },

  prepareActivateRelease(courseId) {
    const { draft, draftEmployeeId, selectedCourseId, details } = get()
    const leaving = selectedCourseId === courseId ? draft : null
    const workspaceStamp = details[courseId]?.updatedAt
    return async () => {
      const current = get()
      if (current.draftEmployeeId !== draftEmployeeId) return
      // Activation can reuse page IDs. The response only retires the previous workspace.
      if (leaving && draftEmployeeId) clearReplacedLocalDrafts(draftEmployeeId, leaving)
      if (current.selectedCourseId === courseId && current.draft?.workspaceStamp === workspaceStamp) {
        stopAutosave()
        set({ draft: null, selectedPageId: null })
      }
      await current.refreshDetail(courseId, true)
    }
  },

  async deleteCourse(id) {
    const { selectedCourseId: before, draft, draftEmployeeId } = get()
    const cleanup = before === id && draft ? captureLocalDraftCleanup(draftEmployeeId, [draft.pageId]) : undefined
    await knowledgeApi.deleteCourse(id)
    cleanup?.()
    const { selectedCourseId } = get()
    const details = { ...get().details }
    delete details[id]
    set({
      details,
      ...(selectedCourseId === id
        ? { selectedCourseId: null, selectedPageId: null, draft: null }
        : {}),
    })
    await get().loadCourses()
  },

  async createPage(courseId, title, requestId, contentMd = '') {
    // 标题单独显示在编辑器上方，正文从空白开始，不再把标题复制成正文首行 H1（BUG-0222）
    const page = await knowledgeApi.createPage(courseId, { title, contentMd, requestId })
    set((state) => {
      const detail = state.details[courseId]
      const course = detail ?? state.courses.find((course) => course.id === courseId)
      if (!course) return state
      const pages = detail?.pages ?? []
      const nextPages = pages.some(({ id }) => id === page.id)
        ? pages.map((item) => item.id === page.id ? page : item)
        : [...pages, page]
      return { details: { ...state.details, [courseId]: { ...course, pages: nextPages } } }
    })
    // POST 已成功：目录刷新失败不能再报创建失败，否则重试会写入第二个页面。
    await get().refreshDetail(courseId, true).catch(() => {})
    return page
  },

  async deletePage(courseId, pageId) {
    const cleanup = captureLocalDraftCleanup(get().draftEmployeeId, [pageId])
    await knowledgeApi.deletePage(pageId)
    cleanup()
    set((state) => {
      const detail = state.details[courseId]
      return detail ? { details: { ...state.details, [courseId]: { ...detail, pages: detail.pages.filter((page) => page.id !== pageId) } } } : state
    })
    if (get().selectedPageId === pageId) {
      set({ draft: null, selectedPageId: null })
    }
    await get().refreshDetail(courseId, true).catch(() => {})
  },

  async clearCoursePages(courseId, expectedPageIds) {
    if (get().selectedCourseId === courseId) await savingPromise
    const cleanup = captureLocalDraftCleanup(get().draftEmployeeId, expectedPageIds)
    const { deletedPageIds } = await knowledgeApi.clearCoursePages(courseId, expectedPageIds)
      .catch(async (error: Error & { code?: string }) => {
        if (error.code === 'CONFLICT') await get().refreshDetail(courseId).catch(() => {})
        throw error
      })

    cleanup(deletedPageIds)
    const deleted = new Set(deletedPageIds)
    set((state) => {
      const detail = state.details[courseId]
      const lastPageIdByCourse = { ...state.lastPageIdByCourse }
      if (deleted.has(lastPageIdByCourse[courseId])) delete lastPageIdByCourse[courseId]
      const selectedPageDeleted = state.selectedPageId !== null && deleted.has(state.selectedPageId)
      if (selectedPageDeleted) stopAutosave()
      return {
        lastPageIdByCourse,
        details: detail
          ? { ...state.details, [courseId]: { ...detail, pages: detail.pages.filter(({ id }) => !deleted.has(id)) } }
          : state.details,
        ...(selectedPageDeleted ? { selectedPageId: null, draft: null, tocScrollTarget: null } : {}),
      }
    })
    // 删除已提交，即使刷新失败也要保留更新后的目录，避免误报并重复确认。
    await get().refreshDetail(courseId, true).catch(() => {})
  },

  async reorderPages(courseId, orderedIds) {
    // 乐观更新：先按目标顺序重排本地 pages（sortOrder 与下标对齐），失败再回滚
    const detail = get().details[courseId]
    if (detail) {
      const byId = new Map(detail.pages.map((p) => [p.id, p]))
      const pages: PageNode[] = []
      orderedIds.forEach((id, index) => {
        const p = byId.get(id)
        if (p) pages.push({ ...p, sortOrder: index })
      })
      set((s) => ({ details: { ...s.details, [courseId]: { ...detail, pages } } }))
    }
    const pending = reorders.get(courseId)
    if (pending) {
      pending.next = orderedIds
      return pending.done
    }
    const queue = { next: orderedIds as string[] | null, done: Promise.resolve() }
    queue.done = Promise.resolve().then(async () => {
      try {
        while (queue.next) {
          const next = queue.next
          queue.next = null
          try {
            await knowledgeApi.reorderPages(courseId, next)
          } catch (error) {
            if (!queue.next) {
              await get().refreshDetail(courseId, true).catch(() => {})
              if (!queue.next) throw error
            }
          }
        }
      } finally {
        reorders.delete(courseId)
      }
    })
    reorders.set(courseId, queue)
    return queue.done
  },

  async refreshDetail(courseId, fresh = false) {
    const pending = detailRequests.get(courseId)
    if (pending && !fresh) return pending.request
    const request = knowledgeApi.getCourse(courseId).then((detail) => {
      if (reads.request !== request) return
      if (detail.id !== courseId || !Array.isArray(detail.pages)) throw new Error('Invalid course detail')
      reads.applied = true
      set((s) => ({ details: { ...s.details, [courseId]: detail } }))
    }).finally(() => {
      if (reads.request === request) detailRequests.delete(courseId)
    })
    const reads = pending ?? { request, applied: false }
    reads.request = request
    reads.applied = false
    detailRequests.set(courseId, reads)
    return request
  },

  tocScrollTarget: null,
  scrollToHeading(heading) {
    set({ tocScrollTarget: heading })
  },
  clearTocScrollTarget() {
    set({ tocScrollTarget: null })
  },
}))
