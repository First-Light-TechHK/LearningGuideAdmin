import './support/dom'
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { FormulaReview } from '../src/components/knowledge/FormulaReview'
import { formulaError, repairFormula } from '../src/components/knowledge/formulaRepair'

afterEach(cleanup)

test('F01 removes a single complete wrapper exactly once', () => {
  for (const [source, expected] of [
    ['$$x^2$$', 'x^2'],
    ['  $a+b$  ', 'a+b'],
    ['\\(x_1\\)', 'x_1'],
    ['\\[\\frac{7}{10}\\]', '\\frac{7}{10}'],
  ]) {
    assert.equal(repairFormula(source), expected)
    assert.equal(repairFormula(expected), expected)
    assert.equal(formulaError(expected), '')
  }
})

test('F01 handles only the known population-vector row break and preserves valid spacing', () => {
  for (const name of ['matrix', 'bmatrix', 'pmatrix']) {
    const start = 'x(t)=\\begin{' + name + '}\nS(t) '
    const end = '\nT(t)\n\\end{' + name + '}'
    const legacy = start + '\\' + end
    const canonical = start + '\\\\' + end
    assert.equal(repairFormula(legacy), canonical)
    assert.equal(repairFormula(canonical), canonical)
    assert.equal(repairFormula('$$' + legacy + '$$'), canonical)
    assert.equal(formulaError(start + '\\\\[4pt]' + end), '')
  }
  const unrelated = 'S(t) \\\nT(t)'
  assert.equal(repairFormula(unrelated), unrelated)
})

for (const [caseName, source] of [
  ['blank', '  '],
  ['ordinary prose', '$two groups$'],
  ['escaped currency', 'Price: \\$70'],
  ['inline currency', '$x + \\$1$'],
  ['multiple expressions', '$x^2$ and $y^2$'],
  ['multiple blocks', '$$x+1$$$$y+2$$'],
  ['embedded delimiters', '\\[x+\\(y\\)\\]'],
  ['mismatched delimiters', '\\[x+1\\)'],
  ['unknown command', '$$\\notARealCommand{x}$$'],
  ['missing brace', '$$\\frac{x}{y$$'],
  ['missing parenthesis', '$$x/(y+1$$'],
  ['ambiguous denominator', '$$1/2x$$'],
  ['ambiguous sign', '$$-x^2$$'],
  ['ambiguous exponent', '$$x^23$$'],
  ['matrix with inconsistent dimensions', '\\begin{matrix}a & b \\\\ c\\end{matrix}'],
  ['overlong input', '$$x^2' + '+x'.repeat(1000) + '$$'],
]) {
  test('F02 leaves ' + caseName + ' unchanged', () => {
    assert.equal(repairFormula(source), source)
  })
}

test('F01 F02 F06 restores exact source, validates manual edits immediately and stays offline', t => {
  const requests = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected network request') })
  const original = ' $$x^2$$ '
  const checks: string[] = []
  function Editor() {
    const [value, setValue] = useState(original)
    return <>
      <textarea aria-label="formula" value={value} onChange={e => setValue(e.target.value)} />
      <FormulaReview value={value} original={original} change={setValue} recheck={() => checks.push(value)} />
    </>
  }
  render(<MemoryRouter><Editor /></MemoryRouter>)
  const input = screen.getByRole('textbox') as HTMLTextAreaElement
  const repair = screen.getByRole('button', { name: 'Repair safe cases' }) as HTMLButtonElement
  const check = screen.getByRole('button', { name: 'Recheck' }) as HTMLButtonElement
  fireEvent.click(repair)
  assert.equal(input.value, 'x^2')
  assert.equal(repair.disabled, true)
  fireEvent.click(screen.getByRole('button', { name: 'Restore original' }))
  assert.equal(input.value, original)
  for (const [value, reason] of [
    ['$$x/(1+y$$', /parentheses/i],
    ['$x$ and $y$', /one expression/i],
    ['$$1/2x$$', /denominator/i],
    ['$$-x^2$$', /minus sign/i],
    ['x^23', /exponent/i],
    ['\\begin{matrix}a & b \\\\ c\\end{matrix}', /columns/i],
  ]) {
    fireEvent.change(input, { target: { value } })
    assert.match(screen.getByRole('alert').textContent ?? '', reason)
    assert.equal(repair.disabled, true)
    assert.equal(input.value, value)
  }
  fireEvent.change(input, { target: { value: '\\frac{a}{' } })
  assert.ok(screen.getByRole('alert').textContent)
  assert.equal(check.disabled, true)
  fireEvent.change(input, { target: { value: '\\frac{a}{b}' } })
  assert.equal(screen.queryByRole('alert'), null)
  assert.equal(check.disabled, false)
  fireEvent.click(check)
  assert.deepEqual(checks, ['\\frac{a}{b}'])
  assert.equal(requests.mock.callCount(), 0)
})
