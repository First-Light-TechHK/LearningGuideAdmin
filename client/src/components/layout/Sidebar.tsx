import { useWorkspace, useWorkspaceValue, useWorkspaceScroll } from '../../stores/workspaceSession'
import { useEffect, useMemo } from 'react'
import { useSearchParams } from 'react-router-dom'
import type { CourseIdentity } from '../../api/knowledge'
import { Panel, Select, Typography } from '../ui'
import { SearchBox } from '../knowledge/SearchBox'
import { CourseTree } from '../knowledge/CourseTree'
import { CourseIdentityLabel } from '../knowledge/CourseIdentityLabel'
import { courseLabelText, findKnowledgeCourseOption, knowledgeCourseOptions } from '../knowledge/courseIdentity'
import { SyncButtons } from '../knowledge/SyncButtons'
import { useKnowledgeStore } from '../../stores/knowledgeStore'
import { tokens } from '../../theme/tokens'
import { useKText } from '../knowledge/i18n'

type SidebarCourseOption =
  | { value: string; label: string; course: CourseIdentity }
  | { label: string; options: SidebarCourseOption[] }

/**
 * 左侧边栏（§3.1/§3.2.2）：课程选择器 + 目录树 + 搜索框 + 底部 Sync 按钮。
 * 同步目标选中即切换（2026-10-15 改：锁定/解锁机制移除），树只显示目标对应本地课程；
 * 未选目标时树默认展示全部课件（BUG-0227，2026-10-27），清空选择即回到全部视图；
 * 本地课程由同步产生，不提供手动新建课程入口（用户拍板：新建课程彻底移除）。
 * 2026-10-16 去掉下拉项的同步状态 Tag（已同步/未同步/有更新）。
 * 旧知识库选项独立于实时同步目录，以便从原入口访问已有内容。
 */
export function Sidebar() {
  const courses = useKnowledgeStore((s) => s.courses)
  const externalCourses = useKnowledgeStore((s) => s.externalCourses)
  const externalCoursesError = useKnowledgeStore((s) => s.externalCoursesError)
  const selectedExternalId = useKnowledgeStore((s) => s.selectedExternalId)
  const loadExternalCourses = useKnowledgeStore((s) => s.loadExternalCourses)
  const selectExternal = useKnowledgeStore((s) => s.selectExternal)

  const workspace = useWorkspace()
  const [params] = useSearchParams()
  const requestedCourse = params.get('courseId')
  const keyword = useWorkspaceValue<string>(workspace, 'pages.search') ?? ''
  const treeReady = useKnowledgeStore(s => s.courses.length > 0 && Object.keys(s.details).length > 0)
  const treeScroll = useWorkspaceScroll(workspace, 'pages.treeScroll', treeReady)
  const { text } = useKText()
  const courseOptions = useMemo(() => knowledgeCourseOptions(courses, externalCourses), [courses, externalCourses])
  const selectedOption = findKnowledgeCourseOption(courseOptions, selectedExternalId)
  const options: SidebarCourseOption[] = [
    { label: text('sidebar.onlineCourses'), entries: courseOptions.online },
    { label: text('sidebar.offlineCourses'), entries: courseOptions.offline },
    { label: text('sidebar.legacyCourses'), entries: courseOptions.legacy },
  ].filter(group => group.entries.length > 0).map(group => ({
    label: group.label,
    title: '',
    options: group.entries.map(({ value, course }) => ({ value, label: courseLabelText(course), title: '', course })),
  }))

  // 首次进入拉取外部源列表
  useEffect(() => {
    void loadExternalCourses()
  }, [loadExternalCourses])

  useEffect(() => {
    const match = findKnowledgeCourseOption(courseOptions, workspace.read<string>('pages.target'))
    // 避免已保存的课程筛选隐藏直达链接中的页面。
    const target = match && (!requestedCourse || match.localCourseId === requestedCourse) ? match.value : null
    if (useKnowledgeStore.getState().selectedExternalId !== target)
      useKnowledgeStore.setState({ selectedExternalId: target })
  }, [workspace, courseOptions, requestedCourse])

  const changeTarget = async (id: string | null) => {
    await selectExternal(id)
    workspace.write('pages.target', useKnowledgeStore.getState().selectedExternalId)
  }

  return (
    // 侧栏卡片化（2026-10-19）：根节点改为白色圆角面板（padding 默认 16），与右侧内容面板统一；
    // 外层灰底与内边距由 MainLayout 的 Sider 提供
    <Panel style={{ display: 'flex', flexDirection: 'column' }}>
      <div style={{ marginBottom: tokens.spacing.sm }}>
        <Typography.Text type="secondary" style={{ fontSize: tokens.fontSize.md }}>
          {text('sidebar.syncTarget')}
        </Typography.Text>
        <Select<string, SidebarCourseOption>
          aria-label={text('sidebar.syncTarget')}
          style={{ width: '100%', marginTop: tokens.spacing.xs }}
          placeholder={text('sidebar.allCoursesPlaceholder')}
          value={selectedOption?.value}
          onSelect={(v: string) => void changeTarget(v)}
          // 清空目标回到全部课件视图（BUG-0227）
          allowClear
          onClear={() => void changeTarget(null)}
          showSearch
          optionFilterProp="label"
          options={options}
          optionRender={({ data }) => 'course' in data ? <CourseIdentityLabel course={data.course} focusable={false} tooltipPlacement="right" alwaysShowTooltip /> : data.label}
          labelRender={({ label }) => selectedOption ? <CourseIdentityLabel course={selectedOption.course} focusable={false} tooltipPlacement="right" alwaysShowTooltip /> : label}
        />
        {externalCoursesError && (
          <Typography.Text type="danger" style={{ display: 'block', marginTop: tokens.spacing.xs, fontSize: tokens.fontSize.md }}>
            {externalCoursesError}
          </Typography.Text>
        )}
      </div>
      <SearchBox value={keyword} onChange={value => workspace.write('pages.search', value)} />
      {/* 2026-10-22：只允许纵向滚动；长 lesson/heading 名称用省略号，不出现横向滚动条 */}
      <div ref={treeScroll} style={{ flex: 1, minWidth: 0, overflowY: 'auto', overflowX: 'hidden', marginTop: tokens.spacing.sm }}>
        <CourseTree keyword={keyword} linkedPage={requestedCourse ? params.get('pageId') : null} />
      </div>
      <div style={{ marginTop: tokens.spacing.sm }}>
        <SyncButtons />
      </div>
    </Panel>
  )
}
