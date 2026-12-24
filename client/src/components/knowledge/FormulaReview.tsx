import { formulaError, repairFormula, reviewReason } from './formulaRepair'
import { useState } from 'react'
import { Button, Space } from '../ui'
import { useKText } from './i18n'

export function FormulaReview({ value, change, original, disabled, recheck }: {
  value: string; change: (value: string) => void; original?: string; disabled?: boolean; recheck?: () => void
}) {
  const { text } = useKText()
  const [before, setBefore] = useState<string>()
  const [checked, setChecked] = useState<string>()
  const old = original ?? before ?? value
  const reason = reviewReason(value)
  const error = formulaError(value)
  const next = repairFormula(value)
  return <div style={{ overflowWrap: 'anywhere' }}>
    <div>{text('teaching.original')} · <code style={{whiteSpace:'pre-wrap'}}>{old}</code></div>
    {old !== value && <div>{text('teaching.revised')} · <code style={{whiteSpace:'pre-wrap'}}>{value}</code></div>}
    {reason ? <div role="alert">{text(`teaching.${reason}`)}</div> : error && value && <div role="alert">{error === 'source' ? text('batchTeaching.formulaRender') : error}</div>}
    {checked === value && !error && <div role="status">{text('teaching.checked')}</div>}
    <Space wrap>
      <Button size="small" disabled={disabled || value === next} onClick={() => { setBefore(old); change(next) }}>{text('teaching.repair')}</Button>
      <Button size="small" disabled={disabled || value === old} onClick={() => change(old)}>{text('teaching.restore')}</Button>
      <Button size="small" disabled={disabled || (!!error && !(recheck && original === value))} onClick={() => { setChecked(value); recheck?.() }}>{text('teaching.recheck')}</Button>
    </Space>
  </div>
}
