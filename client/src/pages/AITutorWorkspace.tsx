import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { MainLayout } from '../components/layout/MainLayout'
import { AITutor, AITutorTopBar, type AITutorTab } from './AITutor'
import { AITutorFeedback } from './AITutorFeedback'

export function AITutorWorkspace({ demo = false }: { demo?: boolean }) {
  const [params, setParams] = useSearchParams()
  const tab: AITutorTab = params.get('tab') === 'feedback' ? 'feedback' : 'tutor'
  const [feedbackOpened, setFeedbackOpened] = useState(false)
  const changeTab = (next: AITutorTab) => {
    if (next === 'feedback') setFeedbackOpened(true)
    setParams(previous => {
      const params = new URLSearchParams(previous)
      if (next === 'feedback') params.set('tab', next)
      else params.delete('tab')
      return params
    })
  }
  return (
    <MainLayout topBar={<AITutorTopBar active={tab} onChange={changeTab} />}>
      {/* 保留挂载，避免 Tab 切换重置未保存配置或中断回复。 */}
      <div id="ai-tutor-panel" role="tabpanel" aria-labelledby="ai-tutor-tab" hidden={tab !== 'tutor'} style={{ height: '100%' }}><AITutor /></div>
      <div id="ai-feedback-panel" role="tabpanel" aria-labelledby="ai-feedback-tab" hidden={tab !== 'feedback'} style={{ height: '100%' }}>{(feedbackOpened || tab === 'feedback') && <AITutorFeedback demo={demo} />}</div>
    </MainLayout>
  )
}
