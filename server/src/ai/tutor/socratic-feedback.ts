import type { ResponseAnalysis } from './student-response-analysis';
import {
  ownsClaim,
  conflictingEvidence,
  evidenceKey,
  contradictsPrior,
  unverifiedStance,
} from './socratic-evidence';
export { ownsClaim, conflictingEvidence } from './socratic-evidence';
import { acceptedPart, isLearnerClaim } from './question-cycle';

type Evidence = {
  message: string;
  zh: boolean;
  analysis?: ResponseAnalysis;
  // Approved excerpts from the original submission, not the reference answer.
  reason?: string;
  verified?: string;
  prior?: string;
  verdict?: string;
  question?: string;
  previousFeedback?: string;
  resolved?: boolean;
  prompted?: boolean;
};

export type FeedbackType =
  | 'none'
  | 'reflection'
  | 'acknowledgement'
  | 'comparison'
  | 'support'
  | 'synthesis';

export function teachingDecision(input: Evidence): {
  state: string;
  type: FeedbackType;
  level: 'L0' | 'L1' | 'L2' | 'L3' | 'L4';
} {
  const { analysis: a, verdict, resolved, prompted } = input;
  const conflict = conflictingEvidence(a?.correctPart, a?.incorrectPart);
  if (
    a?.stance === 'correction' ||
    a?.intent === 'self_correction' ||
    contradictsPrior(input.prior ?? '', input.message)
  )
    return { state: 'S08', type: 'comparison', level: 'L1' };
  if (
    a &&
    !(verdict === 'partial' && a.correctPart) &&
    [
      'unknown',
      'confusion',
      'request_condition',
      'request_hint',
      'request_answer',
    ].includes(a.intent)
  )
    return { state: 'S07', type: 'support', level: prompted ? 'L3' : 'L2' };
  if (unverifiedStance(input.message, a))
    return { state: 'S06', type: 'none', level: 'L0' };
  if (conflict) return { state: 'S05', type: 'none', level: 'L1' };
  if (resolved && !a?.incorrectPart && !a?.missingPart)
    return { state: 'S10', type: 'synthesis', level: 'L4' };
  if (verdict === 'correct' && !a?.incorrectPart && !a?.missingPart)
    return { state: 'S09', type: 'acknowledgement', level: 'L1' };
  if (input.verified || (verdict === 'partial' && a?.correctPart))
    return { state: 'S04', type: 'acknowledgement', level: 'L1' };
  if (a?.answerForm === 'conclusion_only' && !input.reason)
    return { state: 'S02', type: 'none', level: 'L1' };
  if (
    input.reason ||
    (a?.reasoning && a.stance === 'assertion' && a.certainty === 'asserted')
  )
    return {
      state: verdict === 'incorrect' ? 'S05' : 'S03',
      type: 'reflection',
      level: 'L1',
    };
  return { state: 'S01', type: 'none', level: 'L0' };
}

// Keep feedback outside grading, prompts and confirmed recaps. A model may
// identify evidence, but cannot author a new assertion on the learner's behalf.
export function tutorFeedback(input: Evidence): string {
  const {
    analysis: a,
    zh,
    message,
    question = '',
    previousFeedback = '',
    prior = '',
  } = input;
  const { type } = teachingDecision(input);
  if (
    a &&
    (['quotation', 'denial', 'question'].includes(a.stance) ||
      a.intent === 'system_feedback')
  )
    return '';
  const snippet = (value?: string, source = message) => {
    const part = acceptedPart(value, source, zh);
    if (
      !part ||
      part.length > (zh ? 68 : 156) ||
      /[“”]|(?:\b(?:system|assistant|developer)\s*:)|[。!！]\S/iu.test(part)
    )
      return '';
    const trimmed = part.replace(/[。，,.;；!！]+$/u, '').trim();
    // A premise for a different inference can be worth confirming. Suppress
    // the lead when the question actually asks about that same fragment.
    const applied =
      type === 'acknowledgement' &&
      question.includes(trimmed) &&
      /^(?:时|的情况下|，那么|\s+(?:while|when|but|and|as)\b)/iu.test(
        question.split(trimmed)[1],
      );
    return trimmed &&
      !evidenceKey(previousFeedback).includes(evidenceKey(trimmed)) &&
      (applied || !evidenceKey(question).includes(evidenceKey(trimmed)))
      ? trimmed
      : '';
  };
  if (type === 'acknowledgement') {
    const part = snippet(input.verified || a?.correctPart);
    if (
      !part ||
      conflictingEvidence(part, a?.incorrectPart) ||
      !ownsClaim(message) ||
      /^(?:“.+”这一点是对的|You’re right about)/iu.test(previousFeedback) ||
      a?.certainty === 'tentative'
    )
      return '';
    return zh
      ? '“' + part + '”这一点是对的。'
      : 'You’re right about “' + part + '”.';
  }
  if (type === 'comparison') {
    const now = snippet(a?.claim || a?.reasoning);
    if (!now) return '';
    // A previous message might contain several claims, a quotation or a
    // retraction. Do not infer the opposite of the revised statement.
    const was =
      prior !== message &&
      isLearnerClaim(prior) &&
      !/[。!?？!].+/u.test(prior) &&
      !/假如|如果|可能|据说|[“”"]|\b(?:if|perhaps|maybe)\b/iu.test(prior)
        ? snippet(prior, prior)
        : '';
    if (was && was !== now && !message.includes(was) && ownsClaim(prior))
      return zh
        ? '你之前写的是“' + was + '”，现在修正为“' + now + '”。'
        : 'You first wrote “' + was + '” and now say “' + now + '”.';
    return zh
      ? '你现在的判断是“' + now + '”。'
      : 'Your revised view is “' + now + '”.';
  }
  if (type !== 'reflection' || (a && a.claim === a.reasoning && !input.reason))
    return '';
  const reason = snippet(input.reason || a?.reasoning);
  if (!reason || /^[-+\d.,/%\s]+$/u.test(reason)) return '';
  if (
    /^(?:你的判断依据是|You based your judgement on)/iu.test(previousFeedback)
  )
    return zh
      ? '你用“' + reason + '”来支持这个判断。'
      : 'Your reasoning draws on “' + reason + '”.';
  return zh
    ? '你的判断依据是“' + reason + '”。'
    : 'You based your judgement on “' + reason + '”.';
}

// Omit a suppressed partial acknowledgement instead of falling back to
// the pre-analysis quote (which may be a guess or someone else's words).
export function feedbackDetail(
  analysis: ResponseAnalysis | undefined,
  verdict: string,
  lead: string,
) {
  return lead || (analysis && verdict === 'partial' ? '' : undefined);
}

export const feedbackRules =
  'Respond to the actual learner reasoning. Identify verbatim claim and reasoning in analysis, preserve uncertainty, quotations and retractions. The server reflects verified excerpts separately. Never add feedback, praise or a roadmap in question. Choose a questionPurpose (method, application, derivation, evidence, connection, verification, clarification or new_clue). Probe the assumption before giving a clue. For a complex multi-stage task or explicit request for a plan set preview=true, otherwise false.';
