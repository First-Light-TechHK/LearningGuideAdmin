import { Fragment, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { BookOutlined, ClockCircleOutlined, CodeOutlined, FileTextOutlined, ReadOutlined, RightOutlined } from '@ant-design/icons'
import { Tag } from 'antd'
import type { FeedbackCall, FeedbackRecord, FeedbackRun, FeedbackTurn, FeedbackUsage } from '../../api/feedback'
import { useLocale } from '../../backoffice/lib/navigation'
import { useAiText } from './i18n'
import './FeedbackSelection.css'

function useLogText() {
  const { text } = useAiText()
  const locale = useLocale()
  const label = (key: string, number?: number) => text('feedback.log.' + key, number == null ? undefined : { number })
  const date = (value?: string) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString(locale) : label('unknown')
  const title = (turn: FeedbackTurn) => turn.turnNumber ? label('turn', turn.turnNumber) : label('unknownTurn')
  return { text, label, date, title }
}

export function FeedbackSelection({ record }: { record: FeedbackRecord }) {
  const { text, label, date, title } = useLogText()
  const turns = record.turns ?? []
  const [id, setId] = useState(turns.at(-1)?.id)
  const current = turns.find((turn) => turn.id === id)
  const logId = useId()
  const list = useRef<HTMLElement>(null)
  const log = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const initial = list.current?.querySelector<HTMLElement>('[aria-pressed="true"]')
    if (initial && list.current && initial.offsetTop + initial.offsetHeight > list.current.clientHeight) {
      list.current.scrollTop = initial.offsetTop
    }
  }, [])
  return <div className="feedback-selection">
    <div className="fs-course">{record.course} / {record.lesson ?? text('feedback.noLesson')}</div>
    <div className="fs-summary">
      <div className="fs-row">
        <h2>{label('title')}</h2>
        {record.reason && <Tag color="blue">{text('feedback.reason.' + record.reason)}</Tag>}
        <small>{record.reportedBy} · {date(record.submittedAt)}</small>
      </div>
      <div className="fs-note"><small>{label('note')}</small><span>{record.feedback || label('empty')}</span></div>
    </div>
    <div className="fs-columns">
      <section className="fs-left" ref={list}>
        <div className="fs-row"><h2>{label('selected')}</h2><small>{text('feedback.turnCount', { count: turns.length })}</small></div>
        <small>{label('hint')}</small>
        {turns.map((turn) => <button key={turn.id} type="button" className="fs-turn" aria-pressed={turn === current}
          aria-controls={logId} onClick={() => {
            setId(turn.id)
            if (log.current) log.current.scrollTop = 0
          }}>
          <span className="fs-row"><strong>{title(turn)}</strong>{text('feedback.mode.' + turn.mode)}<small>{date(turn.answeredAt)}</small></span>
          <span className="fs-message"><b>{label('student')}</b><span>{turn.question}</span></span>
          <span className="fs-message fs-answer"><b>{text('title')}</b><span>{turn.answer}</span></span>
          <span className="fs-hint">{turn === current ? label('active') : label('view')} <RightOutlined /></span>
        </button>)}
      </section>
      <section className="fs-right" ref={log} id={logId} aria-label={label('heading')}>
        {current ? <TurnLog turn={current} /> : <p>{text('feedback.notCaptured')}</p>}
      </section>
    </div>
  </div>
}

// Older records retain the original review forms and target. A submitted position is not a lesson turn number.
export function LegacyTurnLog({ record }: { record: FeedbackRecord }) {
  const { text } = useAiText()
  const turns = record.turns ?? []
  const [id, setId] = useState(turns.at(-1)?.id)
  const ordinary = record.type === 'Student' && !record.scenario
  const current = ordinary ? turns.find((turn) => turn.id === id) : turns.at(-1)
  const runtime = current?.runtime
  return <>
    {ordinary && turns.length > 1 && <select aria-label={text('feedback.conversation')} style={{ maxWidth: '100%' }}
      value={current?.id} onChange={(event) => setId(event.target.value)}>
      {turns.map((turn, index) => <option key={turn.id} value={turn.id}>{index + 1} / {turns.length} · {text('feedback.mode.' + turn.mode)} · {turn.question.slice(0, 80)}</option>)}
    </select>}
    {runtime && Object.values(runtime).some(Boolean)
      ? <dl style={{ overflowWrap: 'anywhere' }}>{(['requestId', 'releaseId', 'model', 'promptHash'] as const).map((key) =>
        runtime[key] && <div key={key}><dt>{text('feedback.runtime.' + key)}</dt><dd>{runtime[key]}</dd></div>)}</dl>
      : <p>{ordinary && current ? text('feedback.log.missing') : text('feedback.traceMissing')}</p>}
  </>
}

type Value = string | number | boolean | string[] | null | undefined
type Row = [key: string, value: Value, number?: number]
function Fields({ rows }: { rows: Row[] }) {
  const { label } = useLogText()
  const display = (value: Value) => {
    if (typeof value === 'boolean') return label(value ? 'yes' : 'no')
    if (Array.isArray(value)) return value.length ? value.join(', ') : label('none')
    return value === undefined || value === null || value === '' ? label('unknown') : value
  }
  const shown = rows.filter(([, value]) => value !== undefined)
  return shown.length ? <dl>{shown.map(([key, value, number]) => <Fragment key={key + (number ?? '')}>
    <dt>{label(key, number)}</dt><dd>{display(value)}</dd>
  </Fragment>)}</dl> : <p>{label('unknown')}</p>
}

function ms(time?: number) {
  return time == null ? undefined : time + ' ms'
}

function sourceRows(run: FeedbackRun): Row[] {
  const { evidence, teaching, retrieval, socratic } = run
  const qa = teaching?.qaSearch
  const rows: Row[] = [
    ['route', evidence?.route], ['context', evidence?.context], ['selectedCardIds', teaching?.selectedCardIds],
    ['sourceIds', teaching?.sourceIds], ['languages', retrieval?.languages], ['fallback', retrieval?.fallback],
    ['retrievalFailure', retrieval?.failure], ['candidates', qa?.candidates], ['accepted', qa?.accepted ?? teaching?.qaId],
    ['cardId', socratic?.cardId], ['originCardId', socratic?.originCardId],
    ['practiceSource', socratic?.practiceSource], ['practicePage', socratic?.practicePage],
    ['nextPracticeSource', socratic?.nextPracticeSource], ['nextPracticePage', socratic?.nextPracticePage],
  ]
  const references = [...(evidence?.sources ?? [])]
  if (evidence?.linkedSource) references.push(evidence.linkedSource)
  references.forEach((source, index) => rows.push(['source', [source.pageTitle ?? source.pageId, source.heading].filter(Boolean).join(' / '), index + 1]))
  return rows
}

function teachingRows(run: FeedbackRun): Row[] {
  const { teaching: t, followUpRouting: f, socratic: s, socraticDecision: d } = run
  const def = t?.definitionRouting
  return [
    ['topic', t?.topic], ['turnCategory', t?.turnCategory], ['intent', def?.intent], ['conceptOrigin', def?.conceptOrigin],
    ['mainCardIds', def?.mainCardIds], ['courseLookup', def?.courseLookup], ['match', t?.qaSearch?.source],
    ['matchStatus', t?.qaSearch?.status], ['coverage', t?.qaCoverage], ['kind', f?.kind],
    ['anchorQaId', f?.anchorQaId], ['result', f?.result], ['path', t?.outcome],
    ['action', s?.action], ['questionId', s?.questionId], ['depth', s?.depth], ['decision', s?.decision],
    ['step', s?.step], ['outcome', s?.outcome], ['nextCardId', s?.nextCardId], ['nextQuestionId', s?.nextQuestionId],
    ['nextDepth', s?.nextDepth], ['practiceEnd', s?.practiceEnd], ['failure', s?.failure], ['recovery', s?.recovery],
    ['retryFailure', s?.retryFailure], ['retryError', s?.retryError], ['decisionDurationMs', ms(d?.decisionDurationMs)],
    ['decisionFirstContentMs', ms(d?.decisionFirstContentMs)], ['decisionOutcome', d?.decisionOutcome],
    ['decisionFailureStage', d?.decisionFailureStage], ['fallbackReason', d?.fallbackReason],
  ]
}

function usageRows(usage?: FeedbackUsage): Row[] {
  return usage && Object.keys(usage).length
    ? [['inputTokens', usage.inputTokens ?? null], ['outputTokens', usage.outputTokens ?? null], ['reasoningTokens', usage.reasoningTokens]]
    : [['usage', null]]
}

function Calls({ run }: { run: FeedbackRun }) {
  const { label } = useLogText()
  // modelCalls already includes the generation attempts. The decision counter is scoped to Socratic.
  const calls = run.modelCalls ?? run.attempts
  const rows: Row[] = [
    ['count', run.modelCalls?.length], ['attempts', run.modelCalls ? undefined : run.attempts?.length],
    ['modelCallCount', run.socraticDecision?.modelCallCount],
  ]
  if (!calls?.length || (run.usage && !calls.some((call) => call.usage))) {
    rows.push(['finishReason', run.finishReason], ...usageRows(run.usage))
  }
  return <>
    <Fields rows={rows} />
    {calls?.map((call: FeedbackCall, index) => <div className="fs-call" key={index}>
      <strong>{label(run.modelCalls ? 'call' : 'attempt', call.attempt ?? index + 1)}
        {call.purpose && <> · {label(call.purpose).startsWith('aiTutor.') ? call.purpose : label(call.purpose)}</>}</strong>
      <Fields rows={[['model', call.model], ['latencyMs', ms(call.latencyMs)], ['finishReason', call.finishReason],
        ['maxOutputTokens', call.maxOutputTokens], ...usageRows(call.usage)]} />
    </div>)}
  </>
}

function TurnLog({ turn }: { turn: FeedbackTurn }) {
  const { label, title, date } = useLogText()
  const [json, setJson] = useState(false)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({ overview: true, sources: true })
  const { requestId, releaseId, model, promptHash, trace } = turn.runtime ?? {}
  const run = trace?.run ?? {}
  const hasLog = Boolean(requestId || releaseId || model || promptHash || trace?.run)
  const group = (key: string, icon: ReactNode, body: ReactNode, summary?: string) => <div className="fs-group">
    <button type="button" aria-expanded={!!expanded[key]} onClick={() => setExpanded((old) => ({ ...old, [key]: !old[key] }))}>
      {icon}{label(key)}<small>{summary}</small><RightOutlined />
    </button>
    {expanded[key] && body}
  </div>
  const stageLabel = (key: string) => {
    const value = label(key === 'ok' ? 'completed' : key)
    return value.startsWith('aiTutor.') ? '' : value
  }
  return <>
    <div className="fs-row"><h2>{label('heading')}</h2>{hasLog && <div className="fs-tabs" role="group" aria-label={label('format')}>
      <button type="button" aria-pressed={!json} onClick={() => setJson(false)}>{label('structured')}</button>
      <button type="button" aria-pressed={json} onClick={() => setJson(true)}>JSON</button>
    </div>}</div>
    <div className="fs-key" aria-live="polite">
      <strong>{title(turn)}</strong><small>{label('requestId')}</small><code>{requestId || run.requestId || label('unknown')}</code>
      {run.status && <Tag color={run.status === 'ok' ? 'green' : 'default'}>{run.status === 'ok' ? label('ok') : run.status}</Tag>}
    </div>
    {!hasLog ? <p className="fs-empty">{label('missing')}</p> : <>
      {(!trace || trace.partial) && <p className="fs-empty">{label('partial')}</p>}
      {json ? <pre>{JSON.stringify({ requestId, releaseId, model, promptHash, trace }, null, 2)}</pre> : <>
        {group('overview', <FileTextOutlined />, <Fields rows={[
          ['ts', run.ts && date(run.ts)], ['provider', run.provider], ['model', run.model || model || null],
          ['releaseId', run.releaseId || releaseId || null], ['historyCount', run.historyCount],
          ['promptHash', run.promptHash || promptHash || null], ['questionChars', run.questionChars], ['answerChars', run.answerChars],
        ]} />, ms(run.latencyMs))}
        {group('sources', <BookOutlined />, <Fields rows={sourceRows(run)} />, run.evidence?.route)}
        {group('teaching', <ReadOutlined />, <Fields rows={teachingRows(run)} />, run.socratic?.action ?? run.teaching?.turnCategory)}
        {group('progress', <ClockCircleOutlined />, trace?.progress?.length
          ? trace.progress.map((event, index) => <div className="fs-stage" key={index}>
            <span>{stageLabel(event.stage)} <code>{event.stage}</code> {event.attempt != null && label('attempt', event.attempt)}</span>
            <span>+{ms(event.elapsedMs)}</span>
          </div>)
          : <p>{label('unknown')}</p>)}
        {group('calls', <CodeOutlined />, <Calls run={run} />)}
      </>}
    </>}
  </>
}
