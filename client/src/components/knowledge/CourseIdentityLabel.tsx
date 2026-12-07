import type { ComponentProps } from 'react'
import type { CourseIdentity } from '../../api/knowledge'
import { Tooltip, useOverflowTooltip } from '../ui'
import { useKText } from './i18n'
import './courseIdentityLabel.css'

import { courseLabelText } from './courseIdentity'

export function CourseIdentityLabel({ course, focusable = true, tooltipPlacement, alwaysShowTooltip = false }: {
  course: CourseIdentity
  focusable?: boolean
  tooltipPlacement?: ComponentProps<typeof Tooltip>['placement']
  alwaysShowTooltip?: boolean
}) {
  const { text } = useKText()
  const title = (course.displayTitle === undefined ? course.title : course.displayTitle) || text('courseIdentity.missingTitle')
  const status = course.courseStatus && course.courseStatus !== 'active'
    ? text('courseIdentity.' + course.courseStatus)
    : null
  const fullTitle = courseLabelText(course) || title
  const { ref, tooltip, clearHiddenRequest } = useOverflowTooltip<HTMLSpanElement>(fullTitle)
  return <Tooltip {...(alwaysShowTooltip ? { title: fullTitle } : tooltip)}
    trigger={['hover', 'focus']} placement={tooltipPlacement}>
    <span className="knowledge-course-identity" tabIndex={focusable ? 0 : undefined}
      onMouseLeave={alwaysShowTooltip ? undefined : clearHiddenRequest}
      onBlur={alwaysShowTooltip ? undefined : clearHiddenRequest}>
      {course.courseCode && <span className="knowledge-course-code">{course.courseCode} · </span>}
      <span ref={ref} className="knowledge-course-name">{title}</span>
      {status && <span className="knowledge-course-status">{status}</span>}
    </span>
  </Tooltip>
}
