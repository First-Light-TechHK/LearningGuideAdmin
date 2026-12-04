import type { TeachingImportIssue } from '../../api/teachingCards'
import type { useKText } from './i18n'

type Translate = ReturnType<typeof useKText>['text']

export function teachingImportMessage(text: Translate, issue: TeachingImportIssue, file?: string) {
  const paragraph = issue.paragraph && text('batchTeaching.paragraph', { number: issue.paragraph })
  const location = [file, issue.sheet, issue.cell, issue.reference, paragraph].filter(Boolean)
  const message = text('batchTeaching.issues.' + issue.code, {
    field: issue.field ?? '', expected: issue.expected ?? '', actual: issue.actual ?? '', limit: issue.limit ?? 0,
  })
  return [...location, message].join(' · ')
}

export function teachingImportErrors(text: Translate, error: unknown, file?: string) {
  const details = (error as { details?: { issues?: unknown } })?.details?.issues
  const issues = Array.isArray(details) ? (details as unknown[]).filter((value): value is TeachingImportIssue =>
    !!value && typeof value === 'object' && 'code' in value && typeof value.code === 'string') : []
  if (issues.length) return issues.map(issue => teachingImportMessage(text, issue, file))
  return [[file, error instanceof Error ? error.message : text('batchTeaching.invalidSheet')].filter(Boolean).join(' · ')]
}
