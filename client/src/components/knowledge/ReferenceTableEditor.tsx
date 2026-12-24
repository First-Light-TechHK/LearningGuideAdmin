import { useState, useEffect } from 'react'
import katex from 'katex'
import { teachingCardsApi, type DeleteBlocker, type TeachingEntry } from '../../api/teachingCards'
import { Button, Space } from '../ui'
import { cellText, decodeTable, mathParts, parseCell, validTable, type Cell } from './referenceTable'
import { useKText } from './i18n'

export function ReferenceImpact({ courseId, entry }: { courseId: string; entry: Pick<TeachingEntry, 'id'|'revision'> }) {
  const { text } = useKText()
  const [usage, setUsage] = useState<DeleteBlocker[]>()
  const [error, setError] = useState('')
  const { id, revision } = entry
  useEffect(() => {
    let active = true
    teachingCardsApi.referenceUsage(courseId, id, revision).then(items => { if (active) setUsage(items) })
      .catch((e: Error) => { if (active) setError(e.message) })
    return () => { active = false }
  }, [courseId, id, revision])
  return error ? <div role="alert">{error}</div> : usage?.length ?
    <p>{text('batchTeaching.usedBy', { items: [...new Set(usage.map(item => item.source))].join(' · ') })}</p> : null
}

function display(value: Cell) {
  return mathParts(cellText(value)).map((part, i) => i % 2 ? <span key={i} dangerouslySetInnerHTML={{ __html:
    katex.renderToString(part.slice(1,-1), { trust: false, throwOnError: false, maxExpand: 100 }) }} /> : part)
}

export function TablePreview({ value }: { value: string }) {
  const { text } = useKText()
  const data = decodeTable(value)
  if (!data) return <span role="alert">{text('batchTeaching.issues.tableInvalid')}</span>
  const style = { border:'1px solid #cbd5e1', padding:'6px 12px', whiteSpace:'pre-wrap' as const, minWidth: 86 }
  return <div style={{overflowX:'auto', maxWidth:'100%'}}><table style={{borderCollapse:'collapse'}}>
    <thead><tr>{data.headers.map((h,i) => <th scope="col" key={i} style={style}>{display(h)}</th>)}</tr></thead>
    <tbody>{data.rows.map((row,r) => <tr key={r}>{row.map((cell,c) => <td key={c} style={style}>{display(cell)}</td>)}</tr>)}</tbody>
  </table></div>
}

export function ReferenceTableEditor({ value, change, disabled }: { value: string; change: (s: string) => void; disabled: boolean }) {
  const { text } = useKText()
  const [error, setError] = useState('')
  const data = decodeTable(value)
  const grid: Cell[][] = data ? [data.headers, ...data.rows] : [['',''],[null,null]]
  const width = grid[0].length
  const save = (next: Cell[][]) => {
    if (next.length > 201 || next[0].length > 32 || (next.length - 1) * next[0].length > 3200) {
      setError(text('batchTeaching.issues.tableLimit'))
      return
    }
    setError('')
    change(JSON.stringify({v:1, headers: next[0], rows: next.slice(1)}))
  }
  const patch = (r: number, c: number, cells: string[][]) => {
    const w = Math.max(width, c + cells[0].length)
    const h = Math.max(grid.length, r + cells.length)
    if (w > 32 || h > 201 || (h - 1)*w > 3200 || cells.some(row => row.length !== cells[0].length)) {
      setError(text('batchTeaching.issues.tableWidth'))
      return
    }
    const next = Array.from({length:h}, (_,i) => Array.from({length:w}, (_,j) => grid[i]?.[j] ?? (i ? null : '')))
    cells.forEach((row,i) => row.forEach((v,j) => { next[r+i][c+j] = r+i ? parseCell(v) : v }))
    save(next)
  }
  return <fieldset disabled={disabled} style={{minWidth:0, padding:8}}>
    <legend>{text('teaching.table')}</legend>
    <p>{text('teaching.tableHint')}</p>
    <div style={{overflow:'auto',maxHeight:340}}><table><tbody>
      <tr>{grid[0].map((_,c) => <th key={c}><Button size="small" disabled={disabled || width === 1}
        onClick={() => save(grid.map(row => row.filter((_,i) => i !== c)))}>{text('teaching.removeColumn')} {c+1}</Button></th>)}</tr>
      {grid.map((row,r) => <tr key={r}>{row.map((cell,c) => {
        const literal = r && typeof cell === 'string' && parseCell(cell) !== cell
        return <td key={c}><input aria-label={text('teaching.table')+' '+r+','+(c+1)}
          style={{ width:136, padding:6, fontWeight:r ? 400 : 600 }} maxLength={1000}
          value={(literal ? "'" : '') + cellText(cell)} onChange={e => patch(r,c,[[e.target.value]])}
          onPaste={e => {
            const source = e.clipboardData.getData('text/plain')
            if (!/[\n\t]/.test(source)) return
            e.preventDefault()
            if (source.length > 64000) { setError(text('batchTeaching.issues.tableLimit')); return }
            patch(r,c,source.replace(/\r\n?/g,'\n').replace(/\n$/,'').split('\n').map(line => line.split('\t')))
          }} /></td>
      })}<td>{r > 0 && <Button size="small" disabled={disabled || grid.length === 2}
        onClick={() => save(grid.filter((_,i) => i !== r))}>{text('teaching.removeRow')} {r}</Button>}</td></tr>)}
    </tbody></table></div>
    <Space><Button disabled={disabled} onClick={() => save([...grid,Array(width).fill(null)])}>{text('teaching.addRow')}</Button>
      <Button disabled={disabled} onClick={() => save(grid.map((row,i) => [...row,i ? null : '']))}>{text('teaching.addColumn')}</Button></Space>
    {error && <p role="alert">{error}</p>}
    {value && (!validTable(value) ? <p role="alert">{text('batchTeaching.issues.tableInvalid')}</p> : <TablePreview value={value} />)}
  </fieldset>
}
