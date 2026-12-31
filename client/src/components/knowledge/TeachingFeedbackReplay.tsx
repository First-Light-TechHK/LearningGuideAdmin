import { useEffect, useRef, useState } from 'react'
import { App, Button, OverflowSelect as Select, Space } from '../ui'
import { AI_CHAT, aiApi, chatStream } from '../../api/ai'
import { knowledgeApi, type ReleaseSummary } from '../../api/knowledge'
import type { FeedbackRecord } from '../../api/feedback'
import { TutorMarkdown } from '../ai/TutorMarkdown'
import { useKText } from './i18n'

export function TeachingFeedbackReplay({ feedback }: { feedback: FeedbackRecord }) {
  const { text, locale } = useKText()
  const { message } = App.useApp()
  const [releases, setReleases] = useState<ReleaseSummary[]>([])
  const [releaseId, setReleaseId] = useState('')
  const [answer, setAnswer] = useState('')
  const [busy, setBusy] = useState(false)
  const controller = useRef<AbortController | null>(null)

  useEffect(() => {
    let active = true
    knowledgeApi.listReleases(feedback.courseId).then((rows) => {
      if (!active) return
      setReleases(rows)
      setReleaseId(rows.find((row) => row.isTestSelected)?.id ?? rows[0]?.id ?? '')
    }).catch((error: Error) => { if (active) message.error(error.message) })
    return () => { active = false; controller.current?.abort() }
  }, [feedback.courseId, message])

  const replay = async () => {
    if (!releaseId || controller.current) return
    const request = new AbortController()
    controller.current = request
    setAnswer('')
    setBusy(true)
    try {
      const config = await aiApi.getConfig(feedback.courseId)
      if (request.signal.aborted) return
      const history = (feedback.turns?.slice(0, -1) ?? []).flatMap((turn) => [
        { role: 'user' as const, content: turn.question },
        { role: 'assistant' as const, content: turn.answer },
      ])
      await chatStream({
        courseId: feedback.courseId, releaseId, mode: 'LECTURE', locale, message: feedback.question,
        history, useKnowledge: true, model: config.model, runningSolution: AI_CHAT,
      }, (event) => {
        if ('delta' in event && !request.signal.aborted) setAnswer((value) => value + event.delta)
      }, request.signal, '/api/ai/dialogue-test-stream')
    } catch (error) {
      if (!request.signal.aborted) message.error((error as Error).message)
    } finally {
      if (controller.current === request) {
        controller.current = null
        setBusy(false)
      }
    }
  }

  return <details style={{ margin: '16px 0' }}>
    <summary>{text('teaching.replayTitle')}</summary>
    <p>{feedback.question}</p>
    <Space wrap>
      <Select aria-label={text('teaching.replayRelease')} value={releaseId || undefined}
        disabled={busy} onChange={setReleaseId} style={{ minWidth: 200 }}
        options={releases.map((row) => ({ value: row.id, label: row.versionTag }))} />
      <Button loading={busy} disabled={!releaseId} onClick={() => void replay()}>{text('teaching.replay')}</Button>
      {busy && <Button onClick={() => controller.current?.abort()}>{text('common.cancel')}</Button>}
    </Space>
    {answer && <TutorMarkdown content={answer} courseId={feedback.courseId} />}
  </details>
}
