import { postJson } from './api'

type Conflict = { code: string; versionLabel: string; language: string; title: string }

function isConflict(value: unknown): value is Conflict {
  if (!value || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  return ['code', 'versionLabel', 'language', 'title'].every((key) => typeof row[key] === 'string')
}

/** Both listing entry points and live renames must acknowledge the same server snapshot. */
export async function requestPublication(
  url: string,
  body: { notifyLearners: boolean } | { status: string; reason: string },
  locale: string,
  confirm: (message: string) => boolean = (message) => window.confirm(message),
) {
  const result = await postJson(url, body)
  if (result.success || result.code !== 'COURSE_TITLE_CONFLICT') return result
  const { courseCode, conflicts, confirmation } = result.details ?? {}
  if (typeof courseCode !== 'string' || typeof confirmation !== 'string' ||
      !Array.isArray(conflicts) || !conflicts.length || !conflicts.every(isConflict)) return result
  const zh = locale.startsWith('zh')
  const rows = conflicts.map(({ code, versionLabel, language, title }) => {
    const label = zh ? ({ 'zh-CN': '中文', 'en-GB': '英文' }[language] ?? language) : language
    return [code, versionLabel, label, title].join(' · ')
  })
  const message = zh
    ? [courseCode + ' 与同分类下的在线课程重名', ...rows, '继续后，学员会看到同名课程。确认保留并继续？']
    : [courseCode + ' matches an online course in this category', ...rows, 'Learners will see courses with the same title. Keep both and continue?']
  if (!confirm(message.join('\n'))) return null
  return postJson(url, { ...body, confirmDuplicateTitle: confirmation })
}
