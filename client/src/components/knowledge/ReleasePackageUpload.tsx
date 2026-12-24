import { useRef, useState } from 'react'
import { App, Button, Typography } from '../ui'
import { knowledgeApi, type ReleasePackagePreview } from '../../api/knowledge'
import { useKText } from './i18n'
import { uncertainWrite, useFileTransfer } from './FileTransfer'

export function ReleasePackageUpload({ courseId, disabled, acquire, onImported, target }: {
  courseId: string
  disabled: boolean
  target: string
  acquire: () => (() => void) | null
  onImported: (draft: boolean) => Promise<void>
}) {
  const { text } = useKText()
  const { message } = App.useApp()
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [filename, setFilename] = useState('')
  const [pending, setPending] = useState<{file: File; report: ReleasePackagePreview} | null>(null)
  const [error, setError] = useState('')
  const [applied, setApplied] = useState<ReleasePackagePreview | null>(null)
  const transfer = useFileTransfer(courseId)
  const inspect = async (file: File) => {
    const unlock = acquire()
    if (!unlock) return
    setBusy(true); setError(''); setPending(null); setFilename(file.name)
    setApplied(null)
    const job = transfer.begin(file.name, 'uploadPreview')
    try {
      const report = await knowledgeApi.importReleasePackage(courseId, file, 'preview', job.upload('validating'))
      if (job.current()) setPending({file, report})
    } catch (cause) { if (job.current()) setError((cause as Error).message) }
    finally { job.finish(); setBusy(false); unlock() }
  }
  const apply = async () => {
    if (!pending || busy) return
    const unlock = acquire()
    if (!unlock) return
    setBusy(true); setError('')
    const job = transfer.begin(pending.file.name, 'uploadApply')
    try {
      let result
      try {
        result = await knowledgeApi.importReleasePackage(courseId, pending.file, 'apply', job.upload('writing'))
      } catch (cause) {
        if (!job.current() || !uncertainWrite(cause)) throw cause
        // Preview checks the package identity against committed versions and draft imports.
        setPending(null)
        job.update('uploadPreview')
        result = await knowledgeApi.importReleasePackage(courseId, pending.file, 'preview', job.upload('checking')).catch(() => null)
        if (!result?.duplicate) {
          if (result) setPending({ file: pending.file, report: result })
          setError(text('transfer.uncertain'))
          return
        }
      }
      if (!job.current()) return
      setPending(null)
      setApplied(result)
      message.success(text(result.duplicate ? 'publish.packageExists'
        : result.draft ? 'publish.migrationImported' : 'publish.packageImported'))
      job.update('refreshing')
      await onImported(result.draft)
    } catch (cause) { if (job.current()) setError((cause as Error).message) }
    finally { job.finish(); setBusy(false); unlock() }
  }
  const uploadLabel = text('publish.uploadPackage')
  return <section className="release-history-package teaching-transfer-section teaching-transfer-inset">
    <div className="release-history-upload">
      <strong>{uploadLabel}</strong>
      <input ref={input} type="file" accept=".zip" disabled={disabled} hidden aria-label={uploadLabel}
        onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void inspect(file) }} />
      <Button size="small" disabled={disabled} loading={busy} onClick={() => input.current?.click()}>{text('common.chooseFile')}</Button>
      <span className="teaching-transfer-muted">{filename || text('common.noFileSelected')}</span>
    </div>
    {transfer.progress}
    {applied && <>
      <div role="status">{text(applied.duplicate ? 'publish.packageExists' : 'transfer.applied')}</div>
      {!!applied.unlinkedCards?.length && <div role="status">
        <Typography.Text type="warning">{text('transfer.checkCards')}</Typography.Text>
        <ul>{applied.unlinkedCards.map((card, index) => <li key={index}>{card}</li>)}</ul>
      </div>}
    </>}
    {error && <Typography.Paragraph role="alert" type="danger">{error}</Typography.Paragraph>}
    {pending && <>
      {!busy && !pending.report.duplicate && <div role="status">{text('transfer.waiting')}</div>}
      <Typography.Paragraph>{text('publish.migrationTarget', { course: target })}</Typography.Paragraph>
      <Typography.Paragraph>{text('publish.packageCounts', {version: pending.report.versionTag, course: pending.report.sourceCourse,
        pages: pending.report.pages, cards: pending.report.cards, images: pending.report.images})}</Typography.Paragraph>
      {!!pending.report.types.length && <Typography.Paragraph>{pending.report.types.map(({type,count}) =>
        (type==='deleted'?text('publish.packageDeleted'):text('teaching.type.'+type))+' × '+count).join(' · ')}</Typography.Paragraph>}
      {!!pending.report.unlinkedCards?.length && <Typography.Paragraph type="warning">
        {text('publish.unlinkedCards', { cards: pending.report.unlinkedCards.join(', ') })}</Typography.Paragraph>}
      {!!pending.report.conflicts.length && <Typography.Paragraph type="warning">
        {text(pending.report.draft ? 'publish.draftCodes' : 'publish.packageConflicts', {codes:pending.report.conflicts.join(', ')})}</Typography.Paragraph>}
      {pending.report.duplicate ? <Typography.Text>{text('publish.packageExists')}</Typography.Text> :
        <Button type="primary" disabled={disabled} loading={busy}
          onClick={() => void apply()}>{text(pending.report.draft ? 'publish.confirmMigration' : 'publish.confirmPackage')}</Button>}
    </>}
  </section>
}
