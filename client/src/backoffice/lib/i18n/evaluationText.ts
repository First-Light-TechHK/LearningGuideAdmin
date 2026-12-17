import type { Locale } from './config';
import { getMessages, t } from './messages';

export function evaluationText(value: string, en: boolean): string {
  const locale = en ? 'en-GB' : 'zh-CN';
  const messages = getMessages(locale).evaluationMessages;
  return value.replace(/[A-Z][A-Z_]+|\b(?:queued|running|stopping|stopped|completed|pending|success|failed)\b/g, (code) => {
    if (!Object.hasOwn(messages, code)) return code;
    if (code === 'INVALID_QUESTIONS_SHEET')
      return t(locale, 'evaluationMessages.INVALID_QUESTIONS_SHEET', { sheet: 'Questions' });
    return messages[code as keyof typeof messages];
  });
}

// Task history shows the provider status verbatim in English. Unknown states
// remain visible in either locale until the provider adds a translation.
export function taskStatusLabel(locale: Locale, status: string) {
  switch (status) {
    case 'queued': return t(locale, 'tutorEvaluation.queued');
    case 'running': return t(locale, 'tutorEvaluation.running');
    case 'stopping': return t(locale, 'tutorEvaluation.stopping');
    case 'stopped': return t(locale, 'tutorEvaluation.stopped');
    case 'completed': return t(locale, 'tutorEvaluation.completed');
    default: return status;
  }
}

export function evaluationModeLabel(locale: Locale, mode: string): string {
  switch (mode) {
    case 'LECTURE': return t(locale, 'tutorEvaluation.lecture');
    case 'SOCRATIC': return t(locale, 'tutorEvaluation.socratic');
    default: return mode;
  }
}

export function evaluationModes(locale: Locale) {
  return (['LECTURE', 'SOCRATIC'] as const).map(value => ({ value, label: evaluationModeLabel(locale, value) }));
}
