import type { ApplicationLink, CourseApplication } from '../../api/teachingCards'
import { t } from '../../backoffice/lib/i18n/messages'

const key = (a: ApplicationLink) => [a.courseId, a.lessonId, a.language, a.questionHash].join(':')

export function CourseApplicationLinks({ items, links, search, disabled, zh, change }: {
  items: CourseApplication[]
  links: ApplicationLink[]
  search: string
  disabled: boolean
  zh: boolean
  change: (links: ApplicationLink[]) => void
}) {
  const locale = zh ? 'zh-CN' : 'en-GB'
  const current = new Set(items.map(key))
  const selected = new Set(links.map(key))
  const options = [...items, ...links.filter(link => !current.has(key(link))).map(link => ({
    ...link, code: '', title: t(locale, 'knowledge.teaching.replacedQuestion')
  }))].filter(item => [item.code, item.language, item.title].join(' ').toLowerCase().includes(search.trim().toLowerCase()))
  if (!options.length) return <p>{t(locale, 'knowledge.teaching.noPublishedMatches')}</p>
  return <div style={{ maxHeight: 260, overflowY: 'auto' }}>{options.map(item => {
    const checked = selected.has(key(item))
    const { courseId, lessonId, language, questionHash } = item
    return <label key={key(item)} className="teaching-link-row">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={() => change(checked
        ? links.filter(link => key(link) !== key(item))
        : [...links, { courseId, lessonId, language, questionHash }])} />
      <span>{[item.code, language, item.title].filter(Boolean).join(' · ')}</span>
    </label>
  })}</div>
}
