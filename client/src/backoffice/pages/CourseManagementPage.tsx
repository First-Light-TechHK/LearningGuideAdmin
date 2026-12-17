import { useCourseExport } from '../lib/useCourseExport'
import { courseText } from '../lib/i18n/courseText';
import { courseCount } from '../lib/courseCount';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import type { CourseList } from '../contracts/course'
import { useResizableColumns } from '../components/resizableColumns'
import { Pagination } from '../components/Pagination';
import { usePageSize } from '../components/paginationState';
import { boRequest, postJson } from '../lib/api'
import { requestPublication } from '../lib/coursePublication'
import { cachedAccountFeatures, cachedCapabilities } from '../lib/capabilities'
import { useCoursePermissions } from '../lib/coursePermissions'
import { categoryLabel } from '../lib/categoryLabel'
import { courseErrorText, courseFailureNotice, type CourseFailure } from '../lib/courseErrors'
import { createCourseBody } from '../lib/courseRequests'
import { uploadCoursePackage, waitForImportJob } from '../lib/packageUpload'
import { uploadFileWithProgress } from '../lib/upload'
import { getMessages, t } from '../lib/i18n/messages'
import type { Locale } from '../lib/i18n/config'
import { serverText } from '../lib/i18n/serverText'
import { useLocale } from '../lib/navigation'
import { MENU_SEGMENT } from '../rbac/permissions'
import { MenuGuard } from './ModulePages'
import { languageLabel, learningModeLabel } from './course-editor/shared-utils';
import { versionName } from './course-editor/versionNumbering';

type JobView = {
  jobId: string
  status: string
  stage?: string | null
  progress: number
  error: string | null
  courseId: string | null
  package: { courseCode: string; lessons: number; mediaFiles: number; incomplete: boolean } | null
  conflict?: { existingCourseCode: string; existingCourseId: string; live: boolean; archived?: boolean } | null
  report: { errors: Array<{ code: string; message: string }>; warnings: Array<{ code: string; message: string }> }
}

type ConfirmOutcome = {
  courseId?: string
  requiresOverwrite?: boolean
  existingCourseCode?: string
  existingCourseId?: string
  refused?: string
  message?: string
}

function uploadErrorText(locale: string, code: string, detail?: string, failure?: CourseFailure): string {
  const zh = locale.startsWith('zh')
  // 服务器给了课程错误码（如 EXPORT_REQUIRES_LIVE_VERSION）：按码写成当前语言，不用服务器的英文句子。
  if (failure?.code && t(locale as Locale, `course.errors.${failure.code}`) !== `course.errors.${failure.code}`) {
    return t(locale as Locale, 'course.ui.failedWithReason', { reason: courseErrorText(locale, failure) })
  }
  if (code === 'NETWORK_ERROR' || code === 'ABORTED') {
    return zh ? '上传中断（网络不稳定或服务被重启）。请确认网络与服务稳定后重试。' : 'The upload was interrupted (unstable network or a service restart). Check them and try again.'
  }
  if (code === 'TIMEOUT') {
    return zh ? '上传超时（网络过慢或服务无响应）。请重试。' : 'The upload timed out (slow network or no answer from the service). Try again.'
  }
  const reason = detail && detail.trim() ? serverText(detail, locale as Locale) : code
  return zh ? `导入失败：${reason}` : `Import failed: ${reason}`
}

function importFailure(locale: Locale, stage: string, code: string, detail?: string) {
  const reason = detail && serverText(detail, locale)
  const generic = t(locale, 'errors.serverGeneric')
  return [stage, reason && reason !== generic && reason !== code ? reason : null, code].filter(Boolean).join(' · ')
}

function formatPart(value: string | null | undefined, locale: string, options: Intl.DateTimeFormatOptions): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return new Intl.DateTimeFormat(locale, options).format(date)
}
const formatDay = (value: string | null | undefined, locale: string) => formatPart(value, locale, { year: 'numeric', month: 'short', day: 'numeric' })
const formatClock = (value: string | null | undefined, locale: string) => formatPart(value, locale, { hour: '2-digit', minute: '2-digit' })

/**
 * Course Overview（PRD CM01）：列表 + Category 筛选 + 新建 / 从包导入 / Operations 入口。
 * Publish / 版本 / 导入到已有课程在课程详情的 Versions 区完成。
 */
export function CourseManagementPage() {
  const locale = useLocale()
  return (
    <MenuGuard menu="course">
      <CourseManagementInner locale={locale} />
    </MenuGuard>
  )
}

function CourseManagementInner({ locale }: { locale: ReturnType<typeof useLocale> }) {
  const navigate = useNavigate()

  // 课程动作按账号级功能键逐项判定（旧服务端回退角色矩阵），不再硬编码角色。
  const permissions = useCoursePermissions()
  const canPublish = permissions.publish
  const canCreate = permissions.create
  const canDelete = permissions.delete
  const canImport = permissions.import
  const canExport = permissions.export
  const accountFeatures = cachedAccountFeatures()
  const canOperations =
    cachedCapabilities().has('operations') &&
    (accountFeatures === null || accountFeatures.has('module.operations'))
  const [list, setList] = useState<CourseList | null>(null)
  const [loading, setLoading] = useState(true)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = usePageSize('course-list')
  const [importJob, setImportJob] = useState<JobView | null>(null)
  const [confirmNotice, setConfirmNotice] = useState<{ kind: 'overwrite' | 'refused'; courseCode?: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [showCreate, setShowCreate] = useState(false)
  // null = 正在读取；'' = 读取失败；其余是服务器给的下一个 Course ID。
  const [nextCode, setNextCode] = useState<string | null>(null)
  const [showImport, setShowImport] = useState(false)
  const [importMenuOpen, setImportMenuOpen] = useState(false)
  const [actionMenuId, setActionMenuId] = useState<string | null>(null)
  const [statusCourse, setStatusCourse] = useState<CourseList['courses'][number] | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<CourseList['courses'][number] | null>(null)
  const [statusTarget, setStatusTarget] = useState<'ONLINE' | 'HIDDEN' | 'OFFLINE'>('ONLINE')
  const [statusReason, setStatusReason] = useState('')
  const [packageFile, setPackageFile] = useState<File | null>(null)
  const [uploadPct, setUploadPct] = useState<number | null>(null)
  const [categoryId, setCategoryId] = useState('')
  const [catalogCategories, setCatalogCategories] = useState<Array<{ id: string; name: string }>>([])
  const [createCategoryId, setCreateCategoryId] = useState('')
  const [createMode, setCreateMode] = useState('VIDEO_AND_TEXT')
  const [createLanguages, setCreateLanguages] = useState<string[]>([locale.startsWith('zh') ? 'zh-CN' : 'en-GB'])
  const { run: runExport, exportingId } = useCourseExport('course-list')
  const fileRef = useRef<HTMLInputElement | null>(null)
  const rawFileRef = useRef<HTMLInputElement | null>(null)
  const openCourse = (id: string) => navigate(`/${locale}/course/${id}`)
  const courseTable = useResizableColumns({
    // Total 900 so the Actions column stays whole inside the wall at 1280 wide.
    storageKey: 'course-list-v2',
    defaultWidths: [240, 90, 100, 130, 130, 100, 110],
  })

  const fetchLoad = useCallback(() => {
    const query = new URLSearchParams({ page: String(page), pageSize: String(pageSize) })
    if (categoryId) query.set('categoryId', categoryId)
    return boRequest<CourseList>(`/api/backoffice/courses?${query.toString()}`).then((result) => {
      setLoading(false)
      if (!result.success) {
        setMessage(t(locale, 'common.sessionUnavailable'))
        return
      }
      if (result.data.pages > 0 && page > result.data.pages) {
        setPage(result.data.pages)
        return
      }
      setList(result.data)
    })
  }, [locale, categoryId, page, pageSize])

  const [loadSource, setLoadSource] = useState(() => ({ locale, categoryId, page, pageSize }))
  if (
    loadSource.locale !== locale ||
    loadSource.categoryId !== categoryId ||
    loadSource.page !== page ||
    loadSource.pageSize !== pageSize
  ) {
    setLoadSource({ locale, categoryId, page, pageSize })
    setLoading(true)
  }
  const load = useCallback(() => {
    setLoading(true)
    return fetchLoad()
  }, [fetchLoad])

  useEffect(() => {
    void fetchLoad();
  }, [fetchLoad]);

  useEffect(() => {
    void (async () => {
      const result = await boRequest<Array<{ id: string; name: string }>>(`/api/backoffice/courses/categories`)
      if (result.success) setCatalogCategories(result.data)
    })()
  }, [])

  // 创建对话框打开时向服务器要"下一个 Course ID"（只看不占，真正的编号在创建时分配）。
  useEffect(() => {
    if (!showCreate) return
    let cancelled = false
    void boRequest<{ code: string }>('/api/backoffice/courses/next-code').then((result) => {
      if (!cancelled) setNextCode(result.success ? result.data.code : '')
    })
    return () => {
      cancelled = true
    }
  }, [showCreate])

  const categories = useMemo(() => {
    const map = new Map<string, string>()
    for (const category of catalogCategories) map.set(category.id, categoryLabel(locale, category.name))
    // 当前页出现的分类即使目录接口没返回（如已停用）也保留，避免已选筛选值丢失
    for (const course of list?.courses ?? []) {
      if (course.category) map.set(course.category.id, categoryLabel(locale, course.category.name))
    }
    return [...map.entries()]
  }, [catalogCategories, list, locale])

  async function createCourse(form: FormData) {
    const titleEn = String(form.get('titleEn') || '').trim()
    const titleZh = String(form.get('titleZh') || '').trim()
    if (!titleEn || !titleZh) {
      setMessage(courseText(locale, 'course.list.bilingualTitlesRequired'))
      return
    }
    if (!createCategoryId) {
      setMessage(courseText(locale, 'course.list.categoryRequired'))
      return
    }
    if (createLanguages.length === 0) {
      setMessage(courseText(locale, 'course.list.learningLanguageRequired'))
      return
    }
    setBusy(true)
    // 一次请求建好课程和两种语言的课程名；Course ID 和短名由服务器分配，这里不发。
    const result = await boRequest<{ id: string }>('/api/backoffice/courses', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(createCourseBody({ titleEn, titleZh, languages: createLanguages, mode: createMode, categoryId: createCategoryId })),
    })
    if (!result.success) {
      setBusy(false)
      setMessage(courseFailureNotice(locale, courseText(locale, 'course.list.createFailed'), result))
      return
    }
    setBusy(false)
    setShowCreate(false)
    await load()
    openCourse(result.data.id)
  }

  // 轮询后台导入作业，直到校验完成 / 失败 / 取消（异步导入：上传即返回，处理在后台）。
  // 分块通道 complete 返回 PACKAGE_QUEUED/VALIDATING，必须继续轮询到 AWAITING_CONFIRM。
  async function pollImportJob(initial: JobView): Promise<JobView> {
    const outcome = await waitForImportJob<JobView>(initial, (job) => {
      setImportJob(job)
      if (job.status === 'VALIDATING') {
        setMessage(courseText(locale, 'course.list.importValidationProgress', { progress: String(job.progress ?? 0) }))
      }
    })
    if (!outcome.ok) {
      if (outcome.reason === 'timeout') {
        setMessage(courseText(locale, 'course.list.importValidationTimeout'))
      } else {
        setMessage(importFailure(locale, courseText(locale, 'course.list.pollFailed'), outcome.code ?? 'INTERNAL_ERROR', outcome.message))
      }
    }
    if (outcome.ok) setMessage(null)
    return outcome.job
  }

  async function onPickRawFile(file: File) {
    setBusy(true)
    setMessage(null)
    setConfirmNotice(null)
    setUploadPct(0)
    // 大素材包单次 POST 会被 CloudFront/App Runner 中途切断，改为分块上传：
    // 先开会话拿 jobId + 块大小，再把文件切成小块逐块 PUT，最后 complete。
    const init = await boRequest<{ jobId: string; chunkSize: number }>(
      `/api/backoffice/courses/import/raw/session`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ fileName: file.name, bytesTotal: file.size }),
      },
    )
    if (!init.success) {
      setBusy(false)
      setMessage(uploadErrorText(locale, init.error, init.message))
      return
    }
    const { jobId } = init.data
    const total = file.size
    const size = Math.max(1, init.data.chunkSize || 5 * 1024 * 1024)
    let sent = 0
    for (let index = 0; sent < total; index++) {
      const start = index * size
      const blob = file.slice(start, Math.min(start + size, total))
      const res = await uploadFileWithProgress<{ jobId: string; progress: number }>(
        `/api/backoffice/courses/import/${jobId}/chunk?index=${index}`,
        blob,
        (pct) => setUploadPct(Math.min(99, Math.round(((sent + (blob.size * pct) / 100) / total) * 100))),
        { field: 'chunk', method: 'PUT' },
      )
      if (!res.success) {
        setBusy(false)
        setUploadPct(null)
        setMessage(uploadErrorText(locale, res.error, res.errorMessage))
        return
      }
      sent += blob.size
      setUploadPct(Math.min(99, Math.round((sent / total) * 100)))
    }
    setUploadPct(null)
    setMessage(courseText(locale, 'course.list.uploadedParsingValidatingInBackground'))
    const comp = await boRequest<JobView>(`/api/backoffice/courses/import/${jobId}/complete`, { method: 'POST' })
    if (!comp.success) {
      setBusy(false)
      setMessage(uploadErrorText(locale, comp.error, comp.message))
      return
    }
    const job = await pollImportJob(comp.data)
    setBusy(false)
    setImportJob(job)
    if (job.status === 'FAILED') setMessage(job.error ? uploadErrorText(locale, '', job.error) : courseText(locale, 'course.list.importValidationFailed'))
    else if (job.status === 'AWAITING_CONFIRM') setMessage(courseText(locale, 'course.list.rawMaterialsConvertedReviewValidation'))
  }

  async function importFromServerFolder() {
    const dir = window.prompt(courseText(locale, 'course.list.serverMaterialFolderRelativeRepo'), 'docs/modeling-life')
    if (dir === null) return
    setBusy(true)
    setMessage(null)
    setConfirmNotice(null)
    const result = await boRequest<JobView>(`/api/backoffice/courses/import/local`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ dir }),
    })
    if (!result.success) {
      setBusy(false)
      setMessage(uploadErrorText(locale, result.error, result.message, result))
      return
    }
    setMessage(courseText(locale, 'course.list.submittedParsingMaterialsInBackground'))
    const job = await pollImportJob(result.data)
    setBusy(false)
    setImportJob(job)
    if (job.status === 'FAILED') setMessage(job.error ? uploadErrorText(locale, '', job.error) : courseText(locale, 'course.list.importValidationFailed'))
    else setMessage(courseText(locale, 'course.list.parsedMaterialsFromServerFolder'))
  }

  async function exportCourse(course: CourseList['courses'][number]) {
    // PRD §16.2：只导出当前线上版本（不提供草稿导出，也不会在失败时回退草稿）。
    if (!course.liveVersionId) {
      setMessage(courseText(locale, 'course.list.courseHasNoLiveVersion'))
      return
    }
    setMessage(null)
    await runExport(course.id, result => {
      switch (result.kind) {
        case 'ready':
          setMessage(courseText(locale, 'course.list.packageExported', { courseCode: String(course.code) }))
          return
        case 'error':
          setMessage(courseText(locale, 'course.list.exportFailedReason', { reason: courseErrorText(locale, result.failure) }))
          return
        case 'failed':
          setMessage(courseText(locale, 'course.list.exportFailedReason', {
            reason: result.detail ? serverText(result.detail, locale as Locale) : courseText(locale, 'course.list.unknownError'),
          }))
          return
        case 'timeout':
          setMessage(courseText(locale, 'course.list.exportTimedOutRetryFrom'))
      }
    })
  }

  async function changeCourseStatus() {
    if (!statusCourse || !statusReason.trim()) return
    setBusy(true)
    const result = await requestPublication(`/api/backoffice/courses/${statusCourse.id}/live-status`, { status: statusTarget, reason: statusReason }, locale)
    setBusy(false)
    if (!result) return
    if (result.success) {
      setStatusCourse(null)
      setStatusReason('')
      await load()
    } else if (result.code === 'COURSE_SLUG_CONFLICT') {
      setStatusCourse(null)
      setMessage(courseFailureNotice(locale, courseText(locale, 'course.list.statusUpdateFailed'), result))
    } else setMessage(courseText(locale, 'course.list.statusUpdateFailedReason', { reason: String(result.message ?? result.error) }))
  }

  async function confirmDeleteCourse() {
    if (!deleteTarget) return
    const target = deleteTarget
    setBusy(true)
    setMessage(null)
    const result = await boRequest(`/api/backoffice/courses/${target.id}`, {
      method: 'DELETE',
    })
    setBusy(false)
    if (result.success) {
      setDeleteTarget(null)
      setMessage(courseText(locale, 'course.list.courseDeleted', { courseCode: String(target.code) }))
      await load()
    } else {
      setDeleteTarget(null)
      setMessage(courseFailureNotice(locale, courseText(locale, 'course.list.deleteFailed'), result))
    }
  }

  async function onPickFile(file: File) {
    setConfirmNotice(null)
    setPackageFile(file)
    setShowImport(true)
    const lower = file.name.toLowerCase()
    if (!lower.endsWith('.zip') && !lower.endsWith('.lgcourse.zip')) {
      setMessage(courseText(locale, 'course.list.onlyLgcourseZipCoursePackages'))
      if (fileRef.current) fileRef.current.value = ''
      return
    }
    setBusy(true)
    setMessage(null)
    setUploadPct(0)
    const result = await uploadCoursePackage<JobView>(file, (pct) => setUploadPct(pct))
    setUploadPct(null)
    if (!result.success) {
      setBusy(false)
      setMessage(importFailure(locale, courseText(locale, 'course.list.uploadFailed'), result.error, result.errorMessage))
      if (fileRef.current) fileRef.current.value = ''
      return
    }
    // 上传接口返回时作业可能还在后台校验（分块通道 complete 返回 PACKAGE_QUEUED/VALIDATING）：
    // 直传通常已是终态，轮询会立即返回；分块则轮到 AWAITING_CONFIRM / FAILED / CANCELLED 才停。
    setImportJob(result.data)
    const job = await pollImportJob(result.data)
    setBusy(false)
    setImportJob(job)
    if (job.status === 'FAILED') setMessage(`${courseText(locale, 'course.list.importValidationFailed')} · ${job.jobId}`)
  }

  async function restoreArchivedCourse() {
    const conflict = importJob?.conflict
    if (!canDelete || !conflict?.archived || !importJob) return
    setBusy(true)
    const result = await postJson(`/api/backoffice/courses/${conflict.existingCourseId}/unarchive`, {
      reason: courseText(locale, 'course.list.restoreForImport'),
    })
    if (!result.success) {
      setBusy(false)
      setMessage(courseFailureNotice(locale, courseText(locale, 'course.list.restoreFailed'), result))
      return
    }
    await boRequest(`/api/backoffice/courses/import/${importJob.jobId}/cancel`, { method: 'POST' })
    setBusy(false)
    openCourse(conflict.existingCourseId)
  }

  async function confirmImport(onConflict: string, overwriteDraft = false) {
    if (!importJob) return
    setBusy(true)
    setConfirmNotice(null)
    const result = await boRequest<ConfirmOutcome>(`/api/backoffice/courses/import/${importJob.jobId}/confirm`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ onConflict, reassignCodes: false, overwriteDraft }),
    })
    setBusy(false)
    if (!result.success) {
      setMessage(courseText(locale, 'course.list.confirmFailedReason', { reason: [result.message, result.code ?? result.error].filter(Boolean).join(' · ') }))
      return
    }
    const outcome = result.data
    if (outcome.requiresOverwrite) {
      // 同 Course ID 的草稿课程已存在 → 询问是否覆盖（覆盖仅影响沙盒草稿）
      setConfirmNotice({ kind: 'overwrite', courseCode: outcome.existingCourseCode })
      return
    }
    if (outcome.refused) {
      // 同 Course ID 的课程已上线 → 拒绝导入
      setConfirmNotice({ kind: 'refused', courseCode: outcome.existingCourseCode })
      return
    }
    setImportJob(null)
    setConfirmNotice(null)
    if (fileRef.current) fileRef.current.value = ''
    setShowImport(false)
    setPackageFile(null)
    if (outcome.courseId) openCourse(outcome.courseId)
  }

  // 忽略：不覆盖同 Course ID 的草稿课程，直接取消该导入作业。
  async function ignoreImport() {
    if (!importJob) return
    setBusy(true)
    await boRequest(`/api/backoffice/courses/import/${importJob.jobId}/cancel`, { method: 'POST' })
    setBusy(false)
    setImportJob(null)
    setConfirmNotice(null)
    if (fileRef.current) fileRef.current.value = ''
    setShowImport(false)
    setPackageFile(null)
    setMessage(courseText(locale, 'course.list.packageIgnoredExistingDraftLeft'))
  }

  return (
    <section className="card cardGrow course-ui-overview" data-testid="course-overview-page">
      <div className="pageHead course-ui-overviewHead">
        <div className="course-ui-overviewHeadMain">
          <h1 className="cardTitle course-ui-pageTitle">{courseText(locale, 'course.list.courseOverview')}</h1>
        </div>
        {(canCreate || canImport || canOperations) && (
          <div className="course-ui-overviewActions">
            {canOperations && (
              <button type="button" className="button buttonGhost" disabled={busy} onClick={() => navigate(`/${locale}/operations`)}>
                {courseText(locale, 'course.list.operations')}
              </button>
            )}
            {canImport && <div className="course-ui-importAnchor">
              <button
                type="button"
                className="button buttonGhost"
                aria-haspopup="menu"
                aria-expanded={importMenuOpen}
                disabled={busy}
                onClick={() => setImportMenuOpen((current) => !current)}
              >
                {courseText(locale, 'course.list.importCourse')} ▾
              </button>
              {importMenuOpen && (
                <div role="menu" aria-label={courseText(locale, 'course.list.import')} className="course-ui-importMenu">
                  <button type="button" role="menuitem" className="button buttonGhost" onClick={() => { setImportMenuOpen(false); setMessage(null); setShowImport(true) }}>
                    {courseText(locale, 'course.list.importCoursePackage')}
                  </button>
                  <button type="button" role="menuitem" className="button buttonGhost" onClick={() => { setImportMenuOpen(false); rawFileRef.current?.click() }}>
                    {courseText(locale, 'course.list.importRawMaterialsZip')}
                  </button>
                  <button type="button" role="menuitem" className="button buttonGhost" onClick={() => { setImportMenuOpen(false); void importFromServerFolder() }}>
                    {courseText(locale, 'course.list.importFromServerFolder')}
                  </button>
                </div>
              )}
            </div>}
            {canCreate && (
              <button type="button" className="button" disabled={busy} onClick={() => { setNextCode(null); setShowCreate(true) }}>
                {courseText(locale, 'course.list.createCourse')}
              </button>
            )}
          </div>
        )}
        <input
          ref={rawFileRef}
          type="file"
          accept=".zip"
          style={{ display: 'none' }}
          onChange={(e) => {
            const file = e.target.files?.[0]
            if (file) void onPickRawFile(file)
          }}
        />
      </div>

      <div className="course-ui-overviewFilters">
        <select
          className="filterSelect"
          aria-label={courseText(locale, 'course.list.category')}
          value={categoryId}
          onChange={(event) => {
            setCategoryId(event.target.value)
            setPage(1)
          }}
        >
          <option value="">{courseText(locale, 'course.list.allCategories')}</option>
          {categories.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        <button type="button" className="button buttonGhost buttonCompact" disabled={loading} onClick={() => void load()}>{courseText(locale, 'course.list.refresh')}</button>
      </div>

      {message && !showImport && !importJob && (() => {
        const isError = /fail|error|失败|中断|invalid/i.test(message)
        return (
          <p className="cardBody" role="status" style={{ color: isError ? 'var(--color-danger, #d33)' : '#1E7A3C', background: isError ? '#FDECEC' : '#E7F6EC', borderRadius: 8, padding: '8px 12px', marginTop: 8 }}>
            {isError ? '✕ ' : '✓ '}{message}
          </p>
        )
      })()}

      {uploadPct !== null && !showImport && (
        <div className="cardBody" role="status" style={{ marginTop: 4, marginBottom: 4 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 4 }}>
            <span>{courseText(locale, 'course.list.uploading')}</span>
            <span>{uploadPct}%</span>
          </div>
          <div style={{ height: 8, background: '#E8EDF5', borderRadius: 4, overflow: 'hidden' }}>
            <div style={{ width: `${uploadPct}%`, height: '100%', background: '#1D6BFF', transition: 'width 0.2s ease' }} />
          </div>
          {uploadPct >= 100 && <div style={{ fontSize: 12, marginTop: 4, opacity: 0.7 }}>{courseText(locale, 'course.list.uploadCompleteParsingValidating')}</div>}
        </div>
      )}

      {showCreate && (
        <div
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setShowCreate(false)
          }}
          className="modalBackdrop course-ui-scrim" style={{ zIndex: 40 }}
        >
          <form
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-course-title"
            action={(form) => void createCourse(form)}
            className="course-ui-dialog"
            style={{ width: 'min(640px, 100%)', maxHeight: '90vh', overflowY: 'auto' }}
          >
            <div className="modalHead">
              <div>
                <h2 id="create-course-title" className="modalTitle" style={{ margin: 0 }}>{courseText(locale, 'course.list.createCourse')}</h2>
                <p style={{ margin: '6px 0 0', fontSize: 13, opacity: 0.7 }}>{courseText(locale, 'course.list.afterCreatingWillEnterCourse')}</p>
              </div>
              <button type="button" className="modalClose" aria-label={courseText(locale, 'course.list.close')} onClick={() => setShowCreate(false)}>×</button>
            </div>
            <div className="course-ui-dRule" aria-hidden="true" />
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 14 }}>
              <label style={{ fontSize: 13, fontWeight: 600 }}>{courseText(locale, 'course.list.courseTitleEnglish')} *<input name="titleEn" required autoFocus style={{ display: 'block', width: '100%', marginTop: 6, padding: 10, borderRadius: 8, border: '1px solid #D5DCE8' }} /></label>
              <label style={{ fontSize: 13, fontWeight: 600 }}>{courseText(locale, 'course.list.courseTitleChinese')} *<input name="titleZh" required style={{ display: 'block', width: '100%', marginTop: 6, padding: 10, borderRadius: 8, border: '1px solid #D5DCE8' }} /></label>
              <label style={{ fontSize: 13, fontWeight: 600 }}>{t(locale, 'course.ui.createCourseId')}<input data-testid="create-course-id" readOnly aria-readonly="true" value={nextCode === null ? t(locale, 'course.ui.createCourseIdLoading') : nextCode || t(locale, 'course.ui.createCourseIdUnavailable')} style={{ display: 'block', width: '100%', marginTop: 6, padding: 10, borderRadius: 8, border: '1px solid #D5DCE8', background: '#F5F7FA', boxSizing: 'border-box' }} /></label>
              <label style={{ fontSize: 13, fontWeight: 600 }}>{courseText(locale, 'course.list.learningMode')}<select value={createMode} onChange={(e) => setCreateMode(e.target.value)} style={{ display: 'block', width: '100%', marginTop: 6, padding: 10, borderRadius: 8, border: '1px solid #D5DCE8' }}><option value="VIDEO_ONLY">{courseText(locale, 'course.list.videoOnly')}</option><option value="TEXT_ONLY">{courseText(locale, 'course.list.textOnly')}</option><option value="VIDEO_AND_TEXT">{courseText(locale, 'course.list.videoText')}</option></select></label>
              <label style={{ fontSize: 13, fontWeight: 600 }}>{courseText(locale, 'course.list.category')} *<select required value={createCategoryId} onChange={(e) => setCreateCategoryId(e.target.value)} style={{ display: 'block', width: '100%', marginTop: 6, padding: 10, borderRadius: 8, border: '1px solid #D5DCE8' }}><option value="">{courseText(locale, 'course.list.selectCategory')}</option>{catalogCategories.map((cat) => <option key={cat.id} value={cat.id}>{categoryLabel(locale, cat.name)}</option>)}</select></label>
            </div>
            <fieldset style={{ border: '1px solid #D5DCE8', borderRadius: 8, padding: 12, marginTop: 14 }}>
              <legend style={{ fontSize: 13, fontWeight: 600, padding: '0 4px' }}>{courseText(locale, 'course.list.learningLanguages')} *</legend>
              <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 13 }}>
                {[['en-GB', languageLabel(locale, 'en-GB')], ['zh-CN', languageLabel(locale, 'zh-CN')]].map(([code, label]) => (
                  <label key={code} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <input
                      type="checkbox"
                      checked={createLanguages.includes(code)}
                      onChange={(event) => setCreateLanguages((current) => event.target.checked
                        ? [...new Set([...current, code])]
                        : current.filter((language) => language !== code))}
                    />
                    {label}
                  </label>
                ))}
              </div>
              <div style={{ fontSize: 12, opacity: 0.65, marginTop: 6 }}>{courseText(locale, 'course.list.learningLanguagesCanOnlyBe')}</div>
            </fieldset>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 24 }}>
              <button type="button" className="button buttonGhost" onClick={() => setShowCreate(false)}>{courseText(locale, 'course.list.cancel')}</button>
              <button className="button" disabled={busy}>{busy ? courseText(locale, 'course.list.creating') : courseText(locale, 'course.list.createEdit')}</button>
            </div>
          </form>
        </div>
      )}

      {(showImport || importJob) && (
        <div
          role="presentation"
          className="modalBackdrop course-ui-scrim" style={{ zIndex: 40 }}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !busy) {
              setShowImport(false)
              setImportJob(null)
              setPackageFile(null)
              if (fileRef.current) fileRef.current.value = ''
            }
          }}
        >
          <div role="dialog" aria-modal="true" aria-labelledby="import-package-title" className="course-ui-dialog" style={{ width: 'min(760px, 100%)', maxHeight: '90vh', overflowY: 'auto' }}>
            <div className="modalHead">
              <div>
                <h2 id="import-package-title" className="modalTitle" style={{ margin: 0 }}>{courseText(locale, 'course.list.importCoursePackage')}</h2>
                <p style={{ margin: '6px 0 0', fontSize: 13, opacity: 0.7 }}>{courseText(locale, 'course.list.uploadLgcourseZipZipPackage')}</p>
              </div>
              <button type="button" className="modalClose" aria-label={courseText(locale, 'course.list.close')} disabled={busy} onClick={() => { setShowImport(false); setImportJob(null); setPackageFile(null); if (fileRef.current) fileRef.current.value = '' }}>×</button>
            </div>
            <div className="course-ui-dRule" aria-hidden="true" />

            {message && <p role="status" style={{ fontSize: 13 }}>{message}</p>}
            {uploadPct !== null && <progress aria-label={courseText(locale, 'course.list.uploading')} value={uploadPct} max={100} style={{ width: '100%' }} />}
            {!importJob && (
              <div
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => {
                  event.preventDefault()
                  if (busy) return
                  const file = event.dataTransfer.files?.[0]
                  if (file) void onPickFile(file)
                }}
                style={{ border: '2px dashed #B7C3D8', borderRadius: 12, padding: 28, textAlign: 'center', background: '#F7F9FC' }}
              >
                <div style={{ fontSize: 14, fontWeight: 600 }}>{packageFile ? packageFile.name : courseText(locale, 'course.list.dragFileHereClickChoose')}</div>
                <div style={{ fontSize: 12, opacity: 0.7, marginTop: 6 }}>{courseText(locale, 'course.list.supportsZipLgcourseZip')}</div>
                <button type="button" className="button" disabled={busy} style={{ marginTop: 14 }} onClick={() => fileRef.current?.click()}>{courseText(locale, 'course.list.chooseFile')}</button>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".zip,.lgcourse.zip"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const file = e.target.files?.[0]
                    if (file) void onPickFile(file)
                  }}
                />
              </div>
            )}

            {importJob && (
              <ImportPanel
                job={importJob}
                busy={busy}
                locale={locale}
                notice={confirmNotice}
                onRestore={canDelete ? restoreArchivedCourse : undefined}
                onConfirm={confirmImport}
                onIgnore={ignoreImport}
              />
            )}
          </div>
        </div>
      )}

      {statusCourse && (
        <div
          role="presentation"
          onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) setStatusCourse(null) }}
          className="modalBackdrop course-ui-scrim" style={{ zIndex: 50 }}
        >
          <div role="dialog" aria-modal="true" aria-labelledby="change-status-title" className="course-ui-dialog" style={{ width: 'min(520px, 100%)' }}>
            <h2 id="change-status-title" className="modalTitle" style={{ margin: 0 }}>{courseText(locale, 'course.list.changeStatus')}</h2>
            <div className="course-ui-dRule" aria-hidden="true" />
            <p style={{ margin: '8px 0 0', fontSize: 13, opacity: 0.7 }}>{statusCourse.code} · {statusCourse.title}</p>
            <p style={{ margin: '8px 0 0', fontSize: 12, opacity: 0.65 }}>{courseText(locale, 'course.list.changingStatusDoesNotCreate')}</p>
            <div style={{ display: 'flex', gap: 8, marginTop: 14, flexWrap: 'wrap' }}>
              {(['ONLINE', 'HIDDEN', 'OFFLINE'] as const).map((status) => (
                <button
                  key={status}
                  type="button"
                  onClick={() => setStatusTarget(status)}
                  style={{
                    padding: '7px 12px',
                    borderRadius: 8,
                    border: '1px solid ' + (statusTarget === status ? '#2B58C8' : '#D5DCE8'),
                    background: statusTarget === status ? '#EEF3FF' : '#fff',
                    color: statusTarget === status ? '#2B58C8' : '#25314C',
                    fontWeight: statusTarget === status ? 700 : 400,
                    cursor: 'pointer',
                  }}
                >
                  {status === 'ONLINE' ? courseText(locale, 'course.list.online') : status === 'HIDDEN' ? courseText(locale, 'course.list.hidden') : courseText(locale, 'course.list.offline')}
                  {statusCourse.liveStatus === status ? ` · ${courseText(locale, 'course.list.current')}` : ''}
                </button>
              ))}
            </div>
            <label style={{ display: 'block', marginTop: 14, fontSize: 13, fontWeight: 600 }}>
              {courseText(locale, 'course.list.reason')} *
              <textarea rows={3} value={statusReason} onChange={(event) => setStatusReason(event.target.value)} style={{ display: 'block', width: '100%', marginTop: 6, padding: 10, borderRadius: 8, border: '1px solid #D5DCE8', resize: 'vertical' }} />
            </label>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 20 }}>
              <button type="button" className="button buttonGhost" onClick={() => setStatusCourse(null)}>{courseText(locale, 'course.list.cancel')}</button>
              <button type="button" className="button" disabled={busy || !statusReason.trim()} onClick={() => void changeCourseStatus()}>
                {busy ? courseText(locale, 'course.list.updating') : courseText(locale, 'course.list.changeStatus')}
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteTarget && (
        <div
          role="presentation"
          onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) setDeleteTarget(null) }}
          className="modalBackdrop course-ui-scrim" style={{ zIndex: 50 }}
        >
          <div role="dialog" aria-modal="true" aria-labelledby="delete-course-title" className="course-ui-dialog" style={{ width: 'min(480px, 100%)' }}>
            <h2 id="delete-course-title" className="modalTitle" style={{ margin: 0 }}>{courseText(locale, 'course.list.deleteCourse')}</h2>
            <div className="course-ui-dRule" aria-hidden="true" />
            <p style={{ margin: '8px 0 0', fontSize: 13, fontWeight: 600 }}>{deleteTarget.code} · {deleteTarget.title}</p>
            {deleteTarget.published && deleteTarget.liveStatus === 'ONLINE' && (
              <div
                data-testid="delete-course-online-warning"
                style={{
                  marginTop: 12,
                  padding: '10px 12px',
                  borderRadius: 8,
                  border: '1px solid #FECDCA',
                  background: '#FEF3F2',
                  color: '#B42318',
                  fontSize: 13,
                  lineHeight: 1.5,
                }}
              >
                {courseText(locale, 'course.list.courseCurrentlyOnlineDeletingWill')}
              </div>
            )}
            <p style={{ margin: '12px 0 0', fontSize: 13, color: '#475467', lineHeight: 1.55 }}>
              {courseText(locale, 'course.list.deleteCourseWillBeRemoved')}
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 20 }}>
              <button type="button" className="button buttonGhost" disabled={busy} onClick={() => setDeleteTarget(null)}>{courseText(locale, 'course.list.cancel')}</button>
              <button
                type="button"
                data-testid="confirm-delete-course"
                className="button"
                disabled={busy}
                style={{ background: '#B42318', borderColor: '#B42318', color: '#fff' }}
                onClick={() => void confirmDeleteCourse()}
              >
                {busy ? courseText(locale, 'course.list.deleting') : courseText(locale, 'course.list.deleteCourse')}
              </button>
            </div>
          </div>
        </div>
      )}

      {loading && <p className="cardBody">{t(locale, 'common.loading')}</p>}

      {list && (
        <div className="tableWrap course-ui-overviewTable" data-testid="course-overview-table-wrap">
          <table className="table" style={courseTable.tableStyle}>
            {courseTable.colGroup}
            <thead>
              <tr>
                <th>{courseText(locale, 'course.list.course')}{courseTable.resizeHandle(0)}</th>
                <th>{courseText(locale, 'course.list.courseId')}{courseTable.resizeHandle(1)}</th>
                <th>{courseText(locale, 'course.list.category')}{courseTable.resizeHandle(2)}</th>
                <th>{courseText(locale, 'course.list.version')}{courseTable.resizeHandle(3)}</th>
                <th>{courseText(locale, 'course.list.status')}{courseTable.resizeHandle(4)}</th>
                <th>{courseText(locale, 'course.list.updated')}{courseTable.resizeHandle(5)}</th>
                <th>{courseText(locale, 'course.list.actions')}{courseTable.resizeHandle(6)}</th>
              </tr>
            </thead>
            <tbody>
              {list.courses.map((course, rowIndex) => {
                const openUp = list.courses.length > 2 && rowIndex >= list.courses.length - 2
                return (
                <tr key={course.id}>
                  <td>
                    <button type="button" onClick={() => openCourse(course.id)} style={{ fontWeight: 600, background: 'none', border: 0, padding: 0, color: 'var(--cl-text)', cursor: 'pointer', textAlign: 'left', fontSize: 13.5 }}>{course.title}</button>
                    <div className="course-ui-cellSub">
                      {learningModeLabel(locale, course.learningMode)} · {course.learningLanguages.map((language) => languageLabel(locale, language)).join(', ')} · {courseCount(locale, 'lessons', course.lessonCount)}
                      {course.trialEnabled ? ` · ${courseText(locale, 'course.list.trial')}` : ''}
                    </div>
                  </td>
                  <td style={{ fontFamily: 'var(--cl-mono)', fontSize: 12.5 }}>{course.code}</td>
                  <td>{course.category ? categoryLabel(locale, course.category.name) : '—'}</td>
                  <td>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                      <span style={{ fontWeight: 500 }}>{course.liveVersionLabel ? versionName(locale, course.liveVersionLabel) : '—'}</span>
                      {course.hasDraft ? <span className="course-ui-cellSub" style={{ color: 'var(--cl-amber-ink)' }}>{courseText(locale, 'course.list.draftNotPublished')}</span> : <span className="course-ui-cellSub">{courseText(locale, 'course.list.noDraft')}</span>}
                    </div>
                  </td>
                  <td>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                      {course.published ? (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          <span className={`course-ui-statusDot ${course.liveStatus === 'ONLINE' ? 'isOnline' : course.liveStatus === 'HIDDEN' ? 'isHidden' : 'isOffline'}`} aria-hidden="true" />
                          {course.liveStatus === 'ONLINE' ? courseText(locale, 'course.list.online') : course.liveStatus === 'HIDDEN' ? courseText(locale, 'course.list.hidden') : course.liveStatus === 'OFFLINE' ? courseText(locale, 'course.list.offline') : course.liveStatus}
                        </span>
                      ) : (
                        <span style={{ color: 'var(--cl-text-3)' }}>{courseText(locale, 'course.list.notPublished')}</span>
                      )}
                      {course.published && course.liveVersionWentLiveAt && <span className="course-ui-cellSub">{t(locale, 'course.ui.header.since', { date: formatDay(course.liveVersionWentLiveAt, locale) })}</span>}
                    </div>
                  </td>
                  <td>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                      <span>{formatDay(course.updatedAt, locale)}</span>
                      <span className="course-ui-cellSub">{formatClock(course.updatedAt, locale)}</span>
                    </div>
                  </td>
                  <td>
                    <div style={{ position: 'relative', display: 'inline-block' }}>
                      <button
                        type="button"
                        data-testid={`course-actions-${course.id}`}
                        className="button buttonGhost"
                        onClick={() => setActionMenuId((current) => (current === course.id ? null : course.id))}
                      >
                        {courseText(locale, 'course.list.actions')} ▾
                      </button>
                      {actionMenuId === course.id && (
                        <div
                          data-testid={`course-actions-menu-${course.id}`}
                          style={{
                            position: 'absolute',
                            right: 0,
                            ...(openUp ? { bottom: 'calc(100% + 4px)' } : { top: 'calc(100% + 4px)' }),
                            zIndex: 20,
                            minWidth: 170,
                            background: '#fff',
                            border: '1px solid #D5DCE8',
                            borderRadius: 10,
                            boxShadow: '0 12px 32px rgba(16, 24, 40, 0.18)',
                            padding: 6,
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 4,
                          }}
                        >
                          <button type="button" className="button buttonGhost" style={{ justifyContent: 'flex-start' }} onClick={() => { setActionMenuId(null); openCourse(course.id) }}>{courseText(locale, 'course.list.editContent')}</button>
                          <button type="button" className="button buttonGhost" style={{ justifyContent: 'flex-start' }} onClick={() => { setActionMenuId(null); openCourse(course.id) }}>{courseText(locale, 'course.list.versions')}</button>
                          {canPublish && <button
                            type="button"
                            className="button buttonGhost"
                            disabled={!course.published}
                            style={{ justifyContent: 'flex-start' }}
                            onClick={() => { setActionMenuId(null); if (course.published) setStatusCourse(course) }}
                            title={!course.published ? courseText(locale, 'course.list.publishFirst') : undefined}
                          >
                            {courseText(locale, 'course.list.changeStatus')}
                          </button>}
                          {canExport && <button
                            type="button"
                            className="button buttonGhost"
                            disabled={busy || exportingId !== null || !course.liveVersionId}
                            style={{ justifyContent: 'flex-start' }}
                            title={!course.liveVersionId ? courseText(locale, 'course.list.publishLiveVersionFirst') : undefined}
                            onClick={() => { setActionMenuId(null); void exportCourse(course) }}
                          >
                            {exportingId === course.id ? courseText(locale, 'course.list.exporting') : courseText(locale, 'course.list.export')}
                          </button>}
                          {canDelete && (
                            <>
                              <div style={{ height: 1, background: '#EEF1F6', margin: '2px 4px' }} aria-hidden="true" />
                              <button
                                type="button"
                                className="button buttonGhost"
                                data-testid={`course-delete-${course.id}`}
                                disabled={busy}
                                style={{
                                  justifyContent: 'flex-start',
                                  color: '#B42318',
                                  borderColor: '#F3D0CD',
                                }}
                                onClick={() => { setActionMenuId(null); setDeleteTarget(course) }}
                              >
                                {courseText(locale, 'course.list.delete')}
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  </td>
                </tr>
                )
              })}
              {list.courses.length === 0 && (
                <tr>
                  <td colSpan={7} style={{ textAlign: 'center', padding: 24, opacity: 0.7 }}>
                    {courseText(locale, 'course.list.noCoursesYetCreateCourse')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      <div className="course-ui-paginationWrap" data-testid="course-overview-pagination">
        <Pagination
          locale={locale}
          page={list?.page ?? page}
          pageSize={pageSize}
          total={list ? list.total : null}
          onPageChange={setPage}
          onPageSizeChange={(size) => {
            setPageSize(size)
            setPage(1)
          }}
        />
      </div>
    </section>
  )
}

function ImportPanel({
  job,
  busy,
  locale,
  notice,
  onConfirm,
  onRestore,
  onIgnore,
}: {
  job: JobView
  busy: boolean
  locale: Locale
  notice: { kind: 'overwrite' | 'refused'; courseCode?: string } | null
  onConfirm: (onConflict: string, overwriteDraft?: boolean) => void
  onRestore?: () => void
  onIgnore: () => void
}) {
  const zh = locale === 'zh-CN'
  const labels = getMessages(locale).course.importStatus
  const label = Object.hasOwn(labels, job.status) ? labels[job.status as keyof typeof labels] : labels.unknown
  const terminal = job.status === 'AWAITING_CONFIRM' || job.status === 'FAILED' || job.status === 'CANCELLED'
  const errors = job.report?.errors ?? []
  const warnings = job.report?.warnings ?? []
  // 后端在 AWAITING_CONFIRM 阶段就已预判 Course ID 是否已存在：
  // 在点「导入课程」之前就提示「覆盖草稿 / 已上线拒绝」，而不是点了之后才报错。
  const conflictNotice =
    job.status === 'AWAITING_CONFIRM' && job.conflict
      ? {
          kind: job.conflict.live ? ('refused' as const) : ('overwrite' as const),
          courseCode: job.conflict.existingCourseCode,
        }
      : null
  const effectiveNotice = notice ?? conflictNotice
  return (
    <div style={{ marginTop: 16, padding: 16, border: '1px solid #E8EDF5', borderRadius: 12 }}>
      <h3 style={{ margin: 0 }}>{zh ? '导入校验' : 'Import validation'}</h3>
      <p style={{ margin: '8px 0', fontSize: 13 }}>
        {zh ? '状态' : 'Status'}: <strong>{label}</strong>
        {job.package && (
          <>
            {' · '}{zh ? '课程' : 'Course'} {job.package.courseCode} · {job.package.lessons} {zh ? '课时' : 'lessons'} · {job.package.mediaFiles} {zh ? '媒体' : 'media'}
            {job.package.incomplete ? ` · ${t(locale, 'course.preview.incomplete')}` : ''}
          </>
        )}
      </p>
      {!terminal && (
        // 分块通道 complete 后作业仍在后台拼包/校验：显示进度，确认按钮只在 AWAITING_CONFIRM 出现。
        <div data-testid="import-validating" style={{ marginTop: 4, marginBottom: 8 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 4 }}>
            <span>{zh ? '正在后台解析并校验课程包…' : 'Parsing and validating the package…'}</span>
            <span>{job.progress ?? 0}%</span>
          </div>
          <div style={{ height: 8, background: '#E8EDF5', borderRadius: 4, overflow: 'hidden' }}>
            <div style={{ width: `${Math.max(0, Math.min(100, job.progress ?? 0))}%`, height: '100%', background: '#1D6BFF', transition: 'width 0.2s ease' }} />
          </div>
        </div>
      )}
      {job.error && <div data-testid="import-error" style={{ color: '#b42318', fontSize: 13, marginBottom: 8 }}>{serverText(job.error, locale as Locale)}</div>}
      {errors.length > 0 && (
        <div style={{ color: '#b42318', fontSize: 13 }}>
          {errors.map((e, i) => <div key={i}>{e.code}: {serverText(e.message, locale as Locale)}</div>)}
        </div>
      )}
      {warnings.length > 0 && (
        <details style={{ fontSize: 13, marginTop: 8 }}>
          <summary>{warnings.length} {zh ? '条警告' : 'warning(s)'}</summary>
          {warnings.map((w, i) => <div key={i} style={{ opacity: 0.8 }}>{w.code}: {serverText(w.message, locale as Locale)}</div>)}
        </details>
      )}
      {(job.status === 'FAILED' || job.status === 'CANCELLED') && (
        <div style={{ marginTop: 12 }}>
          <p style={{ margin: '0 0 8px', fontSize: 13, color: job.status === 'FAILED' ? '#b42318' : '#5A6577' }}>
            {job.status === 'FAILED'
              ? (zh ? '课程包校验失败，请修正后重新上传。' : 'Package validation failed. Fix it and upload again.')
              : (zh ? '导入已取消。' : 'Import cancelled.')}
          </p>
          <button className="button buttonGhost" data-testid="import-cancel" disabled={busy} onClick={onIgnore}>
            {zh ? '取消本次导入' : 'Cancel import'}
          </button>
        </div>
      )}
      {job.status === 'AWAITING_CONFIRM' && (
        <div style={{ marginTop: 12 }}>
          {job.conflict?.archived ? (
            <div style={{ fontSize: 13, background: '#FFF6E5', padding: '10px 12px', borderRadius: 8 }}>
              <p style={{ margin: 0 }}>{courseText(locale, 'course.list.archivedConflict', { courseCode: job.conflict.existingCourseCode })}</p>
              {!onRestore && <p>{courseText(locale, 'course.list.restorePermission')}</p>}
              <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                {onRestore && <button className="button" disabled={busy} onClick={onRestore}>{courseText(locale, 'course.list.restoreAndOpen')}</button>}
                <button className="button buttonGhost" disabled={busy} onClick={onIgnore}>{courseText(locale, 'course.list.cancel')}</button>
              </div>
            </div>
          ) : effectiveNotice?.kind === 'overwrite' ? (
            <div style={{ fontSize: 13, background: '#FFF6E5', padding: '10px 12px', borderRadius: 8 }}>
              <p style={{ margin: 0, color: '#9A6B00' }}>
                {zh
                  ? `课程 ${effectiveNotice?.courseCode} 已存在（草稿状态，从未上线）。是否用本课程包覆盖其沙盒草稿？覆盖只影响草稿，线上内容不受影响。`
                  : `Course ${effectiveNotice?.courseCode} already exists as a draft (never published). Overwrite its sandbox draft with this package? Only the draft is replaced; live content is unaffected.`}
              </p>
              <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                <button className="button" data-testid="import-confirm-overwrite" disabled={busy} onClick={() => onConfirm('ABORT', true)}>
                  {zh ? '覆盖草稿' : 'Overwrite draft'}
                </button>
                <button className="button buttonGhost" disabled={busy} onClick={onIgnore}>
                  {zh ? '忽略' : 'Ignore'}
                </button>
              </div>
            </div>
          ) : effectiveNotice?.kind === 'refused' ? (
            <div style={{ fontSize: 13, color: '#b42318', background: '#FDECEC', padding: '10px 12px', borderRadius: 8 }}>
              <p style={{ margin: 0 }}>
                {courseText(locale, 'course.list.publishedConflict', { courseCode: effectiveNotice.courseCode ?? job.package?.courseCode ?? '' })}
              </p>
              <button className="button buttonGhost" style={{ marginTop: 10 }} disabled={busy} onClick={onIgnore}>
                {zh ? '知道了' : 'OK'}
              </button>
            </div>
          ) : (
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="button" data-testid="import-confirm" disabled={busy} onClick={() => onConfirm('ABORT')}>
                {zh ? '导入课程' : 'Import course'}
              </button>
              <button className="button buttonGhost" disabled={busy} onClick={onIgnore}>
                {zh ? '取消本次导入' : 'Cancel import'}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// 供 Sidebar 高亮使用
export const COURSE_MENU_SEGMENT = MENU_SEGMENT.course
