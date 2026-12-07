import { useRef, useState } from 'react'
import { App, Button, Typography } from '../ui'
import { knowledgeApi, type ReleasePackagePreview } from '../../api/knowledge'
import { useKText } from './i18n'

export function ReleasePackageUpload({ courseId, disabled, acquire, onImported, migrationTarget }: {
  courseId: string
  disabled: boolean
  migrationTarget?: string
  acquire: () => (() => void) | null
  onImported: () => Promise<void>
}) {
  const { text } = useKText()
  const { message } = App.useApp()
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [filename, setFilename] = useState('')
  const [pending, setPending] = useState<{file: File; report: ReleasePackagePreview} | null>(null)
  const [error, setError] = useState('')
  const inspect = async (file: File) => {
    const unlock = acquire()
    if (!unlock) return
    setBusy(true); setError(''); setPending(null); setFilename(file.name)
    try {
      const report = await knowledgeApi.importReleasePackage(courseId, file, 'preview', Boolean(migrationTarget))
      setPending({file, report})
    } catch (cause) { setError((cause as Error).message) }
    finally { setBusy(false); unlock() }
  }
  const apply = async () => {
    if (!pending || busy) return
    const unlock = acquire()
    if (!unlock) return
    setBusy(true); setError('')
    try {
      const result = await knowledgeApi.importReleasePackage(courseId, pending.file, 'apply', Boolean(migrationTarget))
      setPending(null)
      setFilename('')
      message.success(text(result.duplicate ? 'publish.packageExists'
        : migrationTarget ? 'publish.migrationImported' : 'publish.packageImported'))
      await onImported()
    } catch (cause) { setError((cause as Error).message) }
    finally { setBusy(false); unlock() }
  }
  const uploadLabel = text(migrationTarget ? 'publish.migrationUpload' : 'publish.uploadPackage')
  return <section className="release-history-package teaching-transfer-section teaching-transfer-inset">
    <div className="release-history-upload">
      <strong>{uploadLabel}</strong>
      <input ref={input} type="file" accept=".zip" disabled={disabled} hidden aria-label={uploadLabel}
        onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void inspect(file) }} />
      <Button size="small" disabled={disabled} loading={busy} onClick={() => input.current?.click()}>{text('common.chooseFile')}</Button>
      <span className="teaching-transfer-muted">{filename || text('common.noFileSelected')}</span>
    </div>
    {error && <Typography.Paragraph role="alert" type="danger">{error}</Typography.Paragraph>}
    {pending && <>
      {migrationTarget && <Typography.Paragraph>{text('publish.migrationTarget', { course: migrationTarget })}</Typography.Paragraph>}
      <Typography.Paragraph>{text('publish.packageCounts', {version: pending.report.versionTag, course: pending.report.sourceCourse,
        pages: pending.report.pages, cards: pending.report.cards, images: pending.report.images})}</Typography.Paragraph>
      {!!pending.report.types.length && <Typography.Paragraph>{pending.report.types.map(({type,count}) =>
        (type==='deleted'?text('publish.packageDeleted'):text('teaching.type.'+type))+' × '+count).join(' · ')}</Typography.Paragraph>}
      {!!pending.report.conflicts.length && <Typography.Paragraph type="warning">
        {text('publish.packageConflicts', {codes:pending.report.conflicts.join(', ')})}</Typography.Paragraph>}
      {pending.report.duplicate ? <Typography.Text>{text('publish.packageExists')}</Typography.Text> :
        <Button type="primary" disabled={disabled || Boolean(migrationTarget && pending.report.conflicts.length)} loading={busy}
          onClick={() => void apply()}>{text(migrationTarget ? 'publish.confirmMigration' : 'publish.confirmPackage')}</Button>}
    </>}
  </section>
}
