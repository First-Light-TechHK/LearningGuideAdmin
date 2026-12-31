import './support/dom'
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { emptyFeedbackFilters, feedbackApi, feedbackSource, filterFeedback, type FeedbackRecord } from '../src/api/feedback'
import { FeedbackSelection, LegacyTurnLog } from '../src/components/ai/FeedbackSelection'
import { AITutorFeedback } from '../src/pages/AITutorFeedback'

afterEach(cleanup)

function sample(): FeedbackRecord {
  return {
    ...feedbackSource.list()[1], id: 'feedback-123', mode: 'SOCRATIC', modes: ['LECTURE', 'SOCRATIC'],
    reason: 'unclear', feedback: 'Which part of the example is the state?', scope: 'selection', turnCount: 2,
    turns: [
      {
        id: 'one', turnNumber: 1, mode: 'LECTURE', question: 'What is a state?', answer: 'A snapshot.',
        answeredAt: '2026-12-20T12:00:00Z',
        runtime: { requestId: 'lecture-request', trace: { version: 1,
          run: { requestId: 'lecture-request', status: 'ok', provider: 'local', model: 'approved-content',
            evidence: { route: 'direct_answer', sources: [{ pageTitle: 'Basics', heading: 'States' }] },
            teaching: { turnCategory: 'definition', selectedCardIds: ['DEF-002'] }, modelCalls: [] },
          progress: [{ stage: 'started', elapsedMs: 0 }] } },
      },
      {
        id: 'three', turnNumber: 3, mode: 'SOCRATIC', question: 'A trajectory?', answer: 'Could it vary?',
        answeredAt: '2026-12-20T12:01:00Z',
        runtime: { requestId: 'socratic-request', trace: { version: 1,
          run: { requestId: 'socratic-request', status: 'ok', socratic: { cardId: 'M01', action: 'matched', nextQuestionId: 'Q02' },
            socraticDecision: { modelCallCount: 1 }, attempts: [],
            modelCalls: [{ purpose: 'socratic_decision', model: 'decision-model', latencyMs: 185, usage: { inputTokens: 124, outputTokens: 0 } }] },
          progress: [{ stage: 'socratic_decision_end', elapsedMs: 225 }] } },
      },
    ],
  }
}

test('mixed ordinary selections match both modes, with assessment kept separate', () => {
  for (const mode of ['LECTURE', 'SOCRATIC', 'ASSESSMENT']) {
    assert.equal(filterFeedback([sample()], { ...emptyFeedbackFilters, mode }).length, mode === 'ASSESSMENT' ? 0 : 1)
  }
})

test('feedback opens from the list, changes turns and format locally, and returns to the same search', async (t) => {
  const record = sample()
  t.mock.method(feedbackApi, 'list', async () => ({ items: [{ ...record, turns: undefined }], total: 1, courses: [] }))
  const detail = t.mock.method(feedbackApi, 'detail', async () => record)
  render(<MemoryRouter initialEntries={['/en-GB/ai-tutor']}><Routes>
    <Route path="/:locale/ai-tutor" element={<AITutorFeedback />} />
  </Routes></MemoryRouter>)
  const search = screen.getByRole('textbox', { name: 'Search question, answer, user or feedback' })
  fireEvent.change(search, { target: { value: 'example' } })
  fireEvent.click(await screen.findByRole('button', { name: 'feedback' }))
  const log = within(await screen.findByRole('region', { name: 'AI runtime log' }))
  const dialog = within(screen.getByRole('dialog'))
  assert.ok(screen.getByText(/Lecture \/ Socratic/))
  assert.ok(dialog.getByText('Unclear explanation'))
  assert.ok(dialog.getByText(record.feedback))
  assert.equal(dialog.queryByText('Save triage'), null)
  assert.equal(dialog.queryByText('Turn 2'), null)
  assert.equal(dialog.getAllByText('AI Tutor', { selector: 'b' }).length, 2)
  assert.ok(log.getByText('Request ID'))
  assert.ok(log.getByText('socratic-request'))
  assert.ok(log.getByText('M01'))
  fireEvent.click(log.getByRole('button', { name: /Teaching activity/ }))
  assert.ok(log.getByText('Q02'))
  fireEvent.click(log.getByRole('button', { name: /Execution stages/ }))
  assert.ok(log.getByText('+225 ms'))
  fireEvent.click(log.getByRole('button', { name: /Model calls and usage/ }))
  assert.ok(log.getByText('decision-model'))
  assert.ok(log.getByText(/Socratic decision/, { selector: 'strong' }))
  assert.ok(log.getByText('0'))
  fireEvent.click(log.getByRole('button', { name: 'JSON' }))
  assert.ok(log.getByText(/"socratic-request"/, { selector: 'pre' }))
  const first = dialog.getByRole('button', { name: /Turn 1/ })
  fireEvent.click(first)
  assert.equal(first.getAttribute('aria-pressed'), 'true')
  assert.ok(log.getByText(/"lecture-request"/, { selector: 'pre' }))
  assert.equal(log.queryByText(/socratic-request/), null)
  fireEvent.click(log.getByRole('button', { name: 'Structured' }))
  assert.ok(log.getByText('Basics / States'))
  assert.ok(log.getByText('DEF-002'))
  assert.ok(log.getByText('0'))
  assert.ok(log.getByText('+0 ms'))
  assert.equal(detail.mock.callCount(), 1)
  fireEvent.click(dialog.getByRole('button', { name: 'Feedback list' }))
  await waitFor(() => assert.equal(screen.queryByRole('dialog'), null))
  assert.equal((search as HTMLInputElement).value, 'example')
})

test('unavailable logs never inherit data, ordinal or time from neighbouring turns', () => {
  const record = sample()
  record.feedback = ''
  record.turns![0] = { id: 'no-data', mode: 'LECTURE', question: 'Unknown', answer: 'Unknown reply' }
  record.turns![1].runtime!.trace!.partial = true
  render(<MemoryRouter initialEntries={['/zh-CN']}><Routes>
    <Route path="/:locale" element={<FeedbackSelection record={record} />} />
  </Routes></MemoryRouter>)
  assert.ok(screen.getByText('未填写'))
  assert.ok(screen.getByText('仅有部分运行记录'))
  assert.equal(screen.getAllByText('AI 导师', { selector: 'b' }).length, 2)
  const log = within(screen.getByRole('region', { name: 'AI 运行日志' }))
  assert.ok(log.getByText('请求 ID'))
  assert.ok(log.getByText('socratic-request', { selector: 'code' }))
  fireEvent.click(screen.getByRole('button', { name: /Unknown reply/ }))
  assert.ok(log.getByText('请求 ID'))
  assert.ok(log.getByText('未记录', { selector: 'code' }))
  assert.ok(screen.getByText('未关联运行日志'))
  assert.equal(screen.queryByText('第 1 轮'), null)
  assert.equal(screen.queryByText('socratic-request'), null)
  assert.equal(screen.queryByRole('button', { name: 'JSON' }), null)
})

test('legacy range allows switching saved runtime fields without inventing a trace', () => {
  const record = sample()
  record.scope = 'range'
  record.turns![0].runtime = { model: 'legacy model', requestId: 'old-id' }
  record.turns![1].runtime = null
  render(<MemoryRouter><LegacyTurnLog record={record} /></MemoryRouter>)
  assert.ok(screen.getByText('No linked runtime log'))
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'one' } })
  assert.ok(screen.getByText('old-id'))
  assert.ok(screen.getByText('legacy model'))
})
