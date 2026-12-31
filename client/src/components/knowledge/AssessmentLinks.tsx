import { useEffect, useState } from 'react'
import { teachingCardsApi, type TeachingEntry } from '../../api/teachingCards'
import type { PageNode } from '../../api/knowledge'
import { Button, Modal, OverflowSelect as Select } from '../ui'
import { useSearchParams } from 'react-router-dom'
import { useKText } from './i18n'
import { assessmentRows } from './assessmentRows'

type Tags = NonNullable<PageNode['sectionTags']>

export function AssessmentLinks({ courseId, content, tags, onClose, change }: {
  courseId: string; content: string; tags: Tags; onClose: () => void; change: (tags: Tags) => void
}) {
  const { text } = useKText()
  const [, setParams] = useSearchParams()
  const [entries, setEntries] = useState<TeachingEntry[]>()
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [initial] = useState({ content, tags })
  const [working, setWorking] = useState(tags)
  const [index, setIndex] = useState(0)
  const stale = content !== initial.content || tags !== initial.tags
  const dirty = working !== initial.tags
  const rows = assessmentRows(initial.content, working)
  const current = rows[index]

  useEffect(() => {
    let live = true
    teachingCardsApi.list(courseId).then(items => {
      if (live) setEntries(items)
    }).catch(e => { if (live) setError(e.message) })
    return () => { live = false }
  }, [courseId, retry])

  const byId = new Map(entries?.map(entry => [entry.id, entry]))
  const options = entries?.filter(entry => entry.draft.type === 'misunderstanding').map(({ id, revision, draft: { approvedPayload: p } }) => {
    const concepts = p.definitionIds?.map(key => byId.get(key)?.draft.approvedPayload.definitionName)
    const description = (p.misunderstandingDescription || p.answerMd).slice(0, 80)
    return { value: id, label: [p.misunderstandingName, 'v' + revision, ...(concepts ?? []), description].filter(Boolean).join(' · ') }
  }) ?? []
  const missing = current?.ids.filter(id => !options.some(option => option.value === id)) ?? []
  return <Modal open width={640} title={text('editor.linkCards')} onCancel={onClose}
    okText={text('editor.applyLinks')} cancelText={text('common.cancel')}
    okButtonProps={{ disabled: stale || !dirty }}
    onOk={() => {
      if (stale || !dirty) return
      change(working)
      onClose()
    }}>
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 12, maxHeight: '60vh', overflowY: 'auto', padding: 4 }}>
      {stale && <div role="alert">{text('editor.questionChanged')}</div>}
      {error && <div role="alert">{error} <Button size="small" onClick={() => {
        setError('')
        setRetry(value => value + 1)
      }}>{text('common.retry')}</Button></div>}
      {rows.length > 1 && <Select aria-label={text('editor.question')} showSearch optionFilterProp="label"
        value={index} onChange={setIndex} style={{ width: '100%', minWidth: 0 }}
        options={rows.map((row, value) => ({ value, label: 'Q' + row.number + ' · ' + row.ids.length + ' · ' + row.title }))} />}
      {!current ? <p>{text('editor.noQuestions')}</p> : <>
        <div style={{ maxHeight: '20vh', overflow: 'auto', overflowWrap: 'anywhere' }}>
          <strong>Q{current.number}</strong> · {current.title}
        </div>
        {current.invalid ? <div role="alert">{text('editor.duplicateQuestion')}</div> : <>
          <strong>{text('editor.cards')} · {current.ids.length}</strong>
          <Select mode="multiple" style={{ width: '100%', minWidth: 0 }} showSearch optionFilterProp="label"
            aria-label={text('editor.cards')} disabled={!entries || stale} loading={!entries && !error}
            value={current.ids} placeholder={text('editor.searchCards')}
            options={[...options, ...missing.map(value => ({ value, label: text('editor.missingCard') }))]}
            onChange={(ids: string[]) => setWorking({ ...working, [current.key || 'application:' + crypto.randomUUID()]: [current.title, ...ids] })} />
          {entries && !options.length && <div>{text('editor.noCards')}</div>}
          {current.ids.map(id => {
            const entry = byId.get(id)
            if (entry?.draft.type !== 'misunderstanding') return null
            const payload = entry.draft.approvedPayload
            return <div key={id} style={{ overflowWrap: 'anywhere' }}>
              <Button type="link" size="small" disabled={dirty} onClick={() => {
                onClose()
                setParams({ tab: 'teaching', courseId, entryId: id })
              }}>{payload.misunderstandingName}</Button>
              <div>{payload.answerMd}</div>
            </div>
          })}
        </>}
      </>}
      {Object.keys(working).filter(k => k.startsWith('application:') && !rows.some(row => row.key === k)).map(k =>
        <div key={k} role="alert">{text('editor.staleLink')} · {working[k][0]?.slice(0, 65)}
          <Button disabled={stale} size="small" onClick={() => setWorking(Object.fromEntries(Object.entries(working).filter(([id]) => id !== k)))}>
            {text('editor.removeLink')}
          </Button>
        </div>)}
    </div>
  </Modal>
}
