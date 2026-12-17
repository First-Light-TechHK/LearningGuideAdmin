import {
  advanceSteps,
  questionResponse,
  questionStep,
  type StepProgress,
} from './question-cycle';

export interface LessonStep {
  id: string;
  question: string;
  hint: string;
  explanation: string;
  confirmation?: string;
  correction?: string;
  feedback?: (message: string) => string | undefined;
  check?: (message: string) => 'correct' | 'partial' | 'incorrect' | undefined;
}
export interface Lesson {
  steps: LessonStep[];
  summary?: string;
  evidence?: (message: string) => string[];
}

export function teachStep(
  lesson: Lesson,
  progress: StepProgress,
  message: string,
  verdict: string,
  prompted: boolean,
  zh: boolean,
  exposed = false,
  intent?: unknown,
  part?: string,
  analysis?: import('./student-response-analysis').ResponseAnalysis,
) {
  const current = lesson.steps.find((item) => item.id === progress.active);
  if (!current) return;
  const verified = analysis ? [] : (lesson.evidence?.(message) ?? []);
  const checked =
    !analysis || analysis.stance === 'assertion'
      ? current.check?.(message)
      : undefined;
  const grade = analysis
    ? verdict === 'correct' && checked && checked !== 'correct'
      ? checked
      : verdict
    : (checked ?? (verified.includes(current.id) ? 'correct' : verdict));
  const step = questionStep({
    message,
    verdict: grade,
    analysis,
    question: current.question,
    prompted,
    exposed,
    intent,
  });
  const result = step.outcome
    ? advanceSteps(
        lesson.steps.map((item) => item.id),
        progress,
        step.outcome,
        step.action === 'advance' ? verified : [],
      )
    : undefined;
  const detail =
    step.action === 'advance'
      ? current.confirmation
      : step.action === 'hint' && step.verdict !== 'insufficient'
        ? (current.feedback?.(message) ??
          (step.verdict === 'incorrect' ? current.correction : undefined))
        : undefined;
  const blocks = questionResponse(
    step,
    zh,
    step.action === 'hint'
      ? [current.hint]
      : step.action === 'advance' && current.confirmation
        ? []
        : [current.explanation],
    detail,
    part,
  );
  if (result && !result.next && lesson.summary) blocks.push(lesson.summary);
  const next = result?.next;
  return {
    step,
    blocks,
    next,
    question: lesson.steps.find((item) => item.id === next?.active)?.question,
    outcome: result?.outcome,
  };
}
