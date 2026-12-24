import type { ApplicationLink, CourseApplication } from '../../api/teachingCards'
import { t } from '../../backoffice/lib/i18n/messages'

const key = (a: ApplicationLink) => JSON.stringify([a.courseId, a.lessonId, a.language, a.assessmentId, a.questionHash])

export function CourseApplicationLinks({ items, links, search, disabled, zh, change }: {
  items: CourseApplication[]
  links: ApplicationLink[]
  search: string
  disabled: boolean
  zh: boolean
  change: (links: ApplicationLink[]) => void
}) {
  const locale = zh ? 'zh-CN' : 'en-GB'
  const counts = new Map<string, number>()
  for (const item of items) counts.set(key(item), (counts.get(key(item)) ?? 0) + 1)
  const current = new Set(items.filter(item => counts.get(key(item)) === 1).map(key))
  const selected = new Set(links.map(key))
  const options = [...items.filter(item => current.has(key(item))), ...links.filter(link => !current.has(key(link))).map(link => ({
    ...link, code: '', title: t(locale, 'knowledge.teaching.replacedQuestion')
  }))].filter(item => [item.code, item.language, item.title].join(' ').toLowerCase().includes(search.trim().toLowerCase()))
  return <div style={{ maxHeight: 260, overflowY: 'auto' }}>
    {current.size < items.length && <p role="alert">{t(locale, 'knowledge.teaching.ambiguousAssessment')}</p>}
    {!options.length && <p>{t(locale, 'knowledge.teaching.noPublishedMatches')}</p>}
    {options.map(item => {
    const checked = selected.has(key(item))
    const { courseId, lessonId, language, questionHash, assessmentId } = item
    return <label key={key(item)} className="teaching-link-row">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={() => change(checked
        ? links.filter(link => key(link) !== key(item))
        : [...links, { courseId, lessonId, language, questionHash, ...(assessmentId && { assessmentId }) }])} />
      <span>{[item.code, language, item.title].filter(Boolean).join(' · ')}</span>
    </label>
  })}</div>
}
