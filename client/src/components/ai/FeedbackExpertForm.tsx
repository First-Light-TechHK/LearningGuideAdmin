import { useState } from 'react'
import { Alert, Button, Input } from 'antd'
import { OverflowSelect as Select } from '../ui'
import type { FeedbackRecord } from '../../api/feedback'
import { useAiText } from './i18n'

const usage = ['Q&A', 'Definition', 'Misconception', 'Teaching Sequence', 'Assessment', 'Other']

export function FeedbackExpertForm({ record, disabled, save, dirty }: {
  record: FeedbackRecord; disabled: boolean; save: (data: object) => Promise<void>; dirty: (value: boolean) => void
}) {
  const { text } = useAiText()
  const [expertNote, setNote] = useState(record.review?.expertNote ?? '')
  const [suggestedAnswer, setAnswer] = useState(record.suggestedAnswer ?? '')
  const [knowledgeUsage, setUsage] = useState(record.knowledgeUsage ?? '')
  const [error, setError] = useState('')
  const changed = expertNote !== (record.review?.expertNote ?? '') ||
    suggestedAnswer !== (record.suggestedAnswer ?? '') || knowledgeUsage !== (record.knowledgeUsage ?? '')
  return <section>
    <h3>{text('feedback.expertNote')}</h3>
    {disabled && !changed ? <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{expertNote || text('feedback.notProvided')}</p> : <>
      <Input.TextArea aria-label={text('feedback.expertNote')} value={expertNote} maxLength={5000} disabled={disabled}
        onChange={(event) => { setNote(event.target.value); dirty(true) }} />
      <label>{text('feedback.suggestion')}<Input.TextArea value={suggestedAnswer} maxLength={12000} disabled={disabled}
        onChange={(event) => { setAnswer(event.target.value); dirty(true) }} /></label>
      <label>{text('feedback.usage')}<Select aria-label={text('feedback.usage')} value={knowledgeUsage} disabled={disabled} style={{ width: '100%' }}
        options={[{ value: '', label: text('feedback.notProvided') }, ...usage.map((value) => ({ value, label: value }))]}
        onChange={(value) => { setUsage(value); dirty(true) }} /></label>
      <Button disabled={disabled || !changed} onClick={() => {
        setError('')
        void save({ action: 'expert', status: record.status, expertNote, suggestedAnswer, knowledgeUsage })
          .then(() => dirty(false), (cause: unknown) => setError(cause instanceof Error && cause.message === 'conflict' ? 'conflict' : 'storage'))
      }}>{text('feedback.saveExpert')}</Button>
    </>}
    {error && <Alert type="error" message={text(`feedback.triage.errors.${error}`)} />}
  </section>
}
