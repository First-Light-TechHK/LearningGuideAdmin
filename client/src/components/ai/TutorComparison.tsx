import { evaluationModes } from '../../backoffice/lib/i18n/evaluationText'
import { t } from '../../backoffice/lib/i18n/messages'
import './evaluation.css'
import { useEffect, useRef, useState } from 'react'
import { App, Button, Input, OverflowSelect as Select, Space, Alert } from '../ui'
import { http } from '../../api/client'
import { AI_CHAT, chatStream } from '../../api/ai'
import { TutorMarkdown } from './TutorMarkdown'
import { evaluationText } from './evaluationText'

export type ComparisonConfig = { courseId: string; releaseId: string; model: string; runningSolution: typeof AI_CHAT; modes: Array<'LECTURE' | 'SOCRATIC'>; kind: 'single' | 'multi' }
type Turn = { question: string; answer: string; status: 'running' | 'success' | 'failed'; error?: string; latencyMs: number; lectureTrace?: string; socraticTrace?: string }
type Route = { id: string; config: ComparisonConfig; turns: Turn[] }
type Props = { initial: ComparisonConfig; models: string[]; releases: Array<{ id: string; versionTag: string }>; en: boolean }

function AnswerHistory({ turns, courseId, en, label }: { turns: Turn[]; courseId: string; en: boolean; label: string }) {
  const locale = en ? 'en-GB' : 'zh-CN'
  const list = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  useEffect(() => {
    const el = list.current
    if (el && follow.current) el.scrollTop = el.scrollHeight
  }, [turns])
  return <div ref={list} role="log" aria-label={label} tabIndex={0} className="ai-test-scroll ai-tutor-answers" onScroll={() => {
    const el = list.current
    if (el) follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
  }}>{turns.map((turn, i) => <div key={i}>
    <p><strong>{turn.question}</strong></p>
    <TutorMarkdown content={turn.answer} courseId={courseId} sourcesLabel={t(locale, 'tutorEvaluation.sources')} />
    <div>{evaluationText(turn.status, en)} · {(turn.latencyMs / 1000).toFixed(1)}s</div>
    {turn.error && <Alert type="error" message={evaluationText(turn.error, en)} />}
  </div>)}</div>
}

export function TutorComparison({ initial, models, releases, en }: Props) {
  const locale = en ? 'en-GB' : 'zh-CN'
  const { message } = App.useApp()
  const [routes, setRoutes] = useState<Route[]>(() => [{ id: crypto.randomUUID(), config: { ...initial, modes: [initial.modes[0]] }, turns: [] }])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const sessions = useRef(new Map<string, string>())
  const controllers = useRef(new Map<string, AbortController>())
  const active = useRef(false)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; const currentControllers = controllers.current; return () => { mounted.current = false; currentControllers.forEach((c) => c.abort()) } }, [])
  const locked = busy || routes.some((r) => r.turns.length > 0)
  const update = (id: string, fn: (route: Route) => Route) => { if (mounted.current) setRoutes((values) => values.map((r) => r.id === id ? fn(r) : r)) }
  const patch = (id: string, config: Partial<ComparisonConfig>) => update(id, (r) => ({ ...r, config: { ...r.config, ...config } }))
  const run = async (route: Route, question: string, retry: boolean) => {
    const previous = retry ? route.turns.slice(0, -1) : route.turns
    const turn: Turn = { question, answer: '', status: 'running', latencyMs: 0 }
    update(route.id, (r) => ({ ...r, turns: [...previous, { ...turn }] }))
    const controller = new AbortController(), started = Date.now()
    controllers.current.set(route.id, controller)
    try {
      let session = sessions.current.get(route.id)
      if (!session) {
        session = (await http.post<{ id: string }>('/ai/evaluation/sessions', route.config, { signal: controller.signal })).data.id
        sessions.current.set(route.id, session)
      }
      const history = previous.filter((r) => r.status === 'success').flatMap((r) => [{ role: 'user' as const, content: r.question }, { role: 'assistant' as const, content: r.answer.slice(0, 48000), ...(r.lectureTrace ? { lectureTrace: r.lectureTrace } : {}), ...(r.socraticTrace ? { socraticTrace: r.socraticTrace } : {}) }])
      await chatStream({ courseId: route.config.courseId, mode: route.config.modes[0], message: question, history }, (event) => {
        if ('delta' in event) { turn.answer += event.delta; update(route.id, (r) => ({ ...r, turns: [...previous, { ...turn }] })) }
        else if ('done' in event) {
          if (event.lectureTrace) turn.lectureTrace = event.lectureTrace
          if (event.socraticTrace) turn.socraticTrace = event.socraticTrace
        }
      }, controller.signal, `/api/ai/evaluation/sessions/${session}/answer`)
      turn.status = 'success'
    } catch (e) {
      turn.status = 'failed'
      turn.error = controller.signal.aborted ? 'USER_STOPPED_INCOMPLETE' : (e as Error).message
    } finally {
      turn.latencyMs = Date.now() - started
      update(route.id, (r) => ({ ...r, turns: [...previous, { ...turn }] }))
      controllers.current.delete(route.id)
    }
  }
  const send = async (retryRoute?: Route) => {
    if (active.current) return
    const question = retryRoute ? retryRoute.turns.at(-1)!.question : input.trim()
    if (!question || routes.some((r) => !r.config.releaseId || !r.config.model)) return
    if (!retryRoute && routes.some((r) => r.turns.at(-1)?.status === 'failed')) return
    active.current = true; setBusy(true)
    if (!retryRoute) setInput('')
    try { await Promise.allSettled((retryRoute ? [retryRoute] : routes).map((r) => run(r, question, Boolean(retryRoute)))) }
    finally { active.current = false; if (mounted.current) setBusy(false) }
  }
  return <div className="ai-comparison">
    <Space>
      <Button disabled={locked || routes.length === 2} onClick={() => setRoutes((values) => values.length >= 2 ? values : [...values, { id: crypto.randomUUID(), config: { ...values[0].config }, turns: [] }])}>{t(locale, 'tutorComparison.add')}</Button>
      <Button disabled={busy} onClick={() => { sessions.current.clear(); setRoutes((values) => values.map((r) => ({ ...r, turns: [] }))); setInput('') }}>{t(locale, 'tutorComparison.newTest')}</Button>
      <Button disabled={!busy} onClick={() => controllers.current.forEach((c) => c.abort())}>{t(locale, 'tutorComparison.stopAll')}</Button>
      <Button disabled={busy || !routes.some((r) => r.turns.length)} onClick={() => { const url = URL.createObjectURL(new Blob([JSON.stringify(routes, null, 2)], { type: 'application/json' })); const a = document.createElement('a'); a.href = url; a.download = 'tutor-comparison.json'; a.click(); URL.revokeObjectURL(url) }}>{t(locale, 'tutorComparison.export')}</Button>
    </Space>
    <div className="ai-tutor-grid" data-count={routes.length} style={{ gridTemplateColumns: `repeat(${routes.length}, minmax(0, 1fr))` }}>
      {routes.map((route, index) => <section key={route.id} aria-label={t(locale, 'tutorComparison.panel', { number: index + 1 })} className="ai-tutor-panel">
        <div className="ai-tutor-heading"><strong>{t(locale, 'tutorComparison.panel', { number: index + 1 })}</strong>{routes.length === 2 && <Button disabled={locked} onClick={() => setRoutes((values) => values.filter((r) => r.id !== route.id))}>{t(locale, 'tutorComparison.remove')}</Button>}</div>
        <div className="ai-tutor-config">
          <Select title={route.config.model} aria-label={t(locale, 'tutorComparison.model', { number: index + 1 })} disabled={locked} value={route.config.model} onChange={(model) => patch(route.id, { model })} options={models.map((value) => ({ value, label: value.split('/').at(-1) }))} style={{ width: '100%' }} />
          <Select title={releases.find((r) => r.id === route.config.releaseId)?.versionTag} aria-label={t(locale, 'tutorComparison.release', { number: index + 1 })} disabled={locked} value={route.config.releaseId} onChange={(releaseId) => patch(route.id, { releaseId })} options={releases.map((r) => ({ value: r.id, label: r.versionTag }))} style={{ width: '100%' }} />
          <Select aria-label={t(locale, 'tutorComparison.mode', { number: index + 1 })} disabled={locked} value={route.config.modes[0]} onChange={(mode) => patch(route.id, { modes: [mode] })} options={evaluationModes(locale)} style={{ width: '100%' }} />
        </div>
        <AnswerHistory turns={route.turns} courseId={route.config.courseId} en={en} label={t(locale, 'tutorComparison.answers', { number: index + 1 })} />
          {route.turns.at(-1)?.status === 'running' && <Button onClick={() => controllers.current.get(route.id)?.abort()}>{t(locale, 'tutorComparison.stop')}</Button>}
          {route.turns.at(-1)?.status === 'failed' && <Button disabled={busy} onClick={() => void send(route)}>{t(locale, 'tutorComparison.retry')}</Button>}
      </section>)}
    </div>
    {routes.some((r) => r.turns.at(-1)?.status === 'failed') && <Alert type="info" message={t(locale, 'tutorComparison.retryHint')} />}
    <div className="ai-composer">
    <Input.TextArea aria-label={t(locale, 'tutorComparison.sharedQuestion')} value={input} onChange={(e) => setInput(e.target.value)} disabled={busy} placeholder={t(locale, 'tutorComparison.prompt')} />
    <Button disabled={busy || !input.trim() || routes.some((r) => r.turns.at(-1)?.status === 'failed' || !r.config.releaseId || !r.config.model)} onClick={() => { void send().catch((e: Error) => message.error(e.message)) }}>{t(locale, 'tutorComparison.send')}</Button>
    </div>
  </div>
}
