import { ordinaryEvidence } from './ordinary-evidence';
import { pendingChecks, pendingRules } from './ordinary-progress';
import type { AnalysisIssue } from './student-response-analysis';
import { openingMismatch, type LabelIssue } from './ordinary-topic';
import type { LlmMessage } from '../providers/llm-provider.interface';
import {
  guidedReply,
  type GuidanceFailure,
  type QuestionIssue,
} from './socratic-guidance';

import { specificHint } from './socratic-assistance';

const openQuestionRule =
  'Only when asking a question, use one line under 200 characters with exactly one final question mark. Paraphrase any context briefly. Ask how, what or why in the learner language. No yes/no wording, options, exact passage sentences, links, answer or extra question. For resolved=true leave question empty.';
const subjectRule =
  'When the learner asks how an object can belong to a category despite a constraint, use the object itself as topic. Include the exact object and category names from the request in the visible question and ask about the distinguishing criterion. Address both sides of the puzzle, not a related example.';

// Only the ordinary teaching path uses this contract. Assessment and card
// decisions have separate evidence, timing and grading rules.
const rules = [
  openQuestionRule,
  subjectRule,
  'For a new request for background, context or explanation, frame the single open question with a short paraphrase of relevant course evidence. Give enough context for a beginner. Do not give away the answer.',
  'For a named subject use its shortest distinctive name from the learner in both topic and question. Do not include course titles or extra qualifiers in topic. When translating, keep the original name in parentheses on first mention. Omit topic for an implicit subject. Do not switch to a related event or concept. If the supplied passages cannot support the subject, use unavailable instead of claiming the course omits it.',
  'A pure learning request is not an attempted answer. For a fresh request use kind ask and intent request_explanation. Only for a changed goal set kind, intent and analysis.intent to new_topic. In either case use answerForm no_attempt, stance question, claimedCalculation false and empty strings for claim, reasoning, correctPart and incorrectPart. Personal background is not a proposed answer. Never use null for analysis or its fields.',
  'An initial assertion with a reason is an attempted argument even if prefaced by “I think”. For a new argument, ask what justifies the inference using only the learner’s terms. A contrast or hypothetical must leave the key distinction for the learner to discover. For a claim without a reason ask for evidence or the learner’s method before offering help. Keep actual proposed answers, partial reasoning and corrections subject to all evidence checks. A help request on a pending step must follow the pending-step rules.',
  'For a partly correct response, put the exact verified learner phrase in analysis.correctPart and evidence. Identify the specific remaining gap in analysis.missingPart. The server acknowledges the verified part. In question, give one concrete clue about the missing link, using a fact or distinction from the passage. If the learner asks whether two observations can coexist, distinguish the two criteria using their own observations, then ask how they fit together. Do not replace their question with a recall quiz, another topic, or a generic request to think again. After the first assist, explain the missing link instead of asking about it again.',
].join(' ');

export function ordinaryRules(message: string, goal?: string) {
  const schema =
    'Copy claim, correctPart, incorrectPart and reasoning directly from the current learner message without translating or rewriting. For conceptual_reasoning or partial_reasoning, quote the actual supporting words in reasoning. For a bare conclusion use conclusion_only with a quoted claim and empty reasoning. Use empty strings for absent spans and a boolean claimedCalculation.';
  return [rules, schema, goal ? pendingRules(message, goal) : ''].join(' ');
}

export interface OrdinaryDiagnostic {
  outputIssue?: 'truncated_output' | 'empty_output' | 'invalid_finish';
  retryOutputIssue?: OrdinaryDiagnostic['outputIssue'];
  contentRecovery?: 'question_only' | 'credit_omitted' | 'help_only';
  retryContentRecovery?: OrdinaryDiagnostic['contentRecovery'];
  analysisIssue?: AnalysisIssue;
  retryAnalysisIssue?: AnalysisIssue;
  labelIssue?: LabelIssue;
  retryLabelIssue?: LabelIssue;
  questionIssue?: QuestionIssue;
  retryQuestionIssue?: QuestionIssue;
  topicIssue?: ReturnType<typeof openingMismatch>;
  retryTopicIssue?: ReturnType<typeof openingMismatch>;
  sourceCheck?: ReturnType<ReturnType<typeof ordinaryEvidence>['verify']>;
  retrySourceCheck?: OrdinaryDiagnostic['sourceCheck'];
  skipReason?: 'no_context' | 'trace_limit' | 'budget' | 'finish_reason';
  failure?: GuidanceFailure;
  recovery?: 'recovered' | 'failed' | 'skipped' | 'provider_error';
  retryFailure?: GuidanceFailure;
  retryError?: 'timeout' | 'transport' | 'http' | 'provider';
}

type OrdinaryInput = Parameters<typeof guidedReply>[0] & {
  englishQuery?: string;
  evidence?: ReturnType<typeof ordinaryEvidence>;
};

export function ordinaryReply(
  input: OrdinaryInput,
  diagnostic: OrdinaryDiagnostic,
  retry = false,
): ReturnType<typeof guidedReply> {
  return guidedReply({
    ...input,
    onRecovery: (type) => {
      diagnostic[retry ? 'retryContentRecovery' : 'contentRecovery'] = type;
    },
    onAnalysisIssue: (issue) => {
      diagnostic[retry ? 'retryAnalysisIssue' : 'analysisIssue'] = issue;
    },
    onInvalid: (reason, issue) => {
      if (issue)
        diagnostic[retry ? 'retryQuestionIssue' : 'questionIssue'] = issue;
      if (retry) diagnostic.retryFailure = reason;
      else diagnostic.failure = reason;
    },
    checkOpening: (question, topic) => {
      const issue = openingMismatch(
        input.message,
        question,
        topic,
        input.englishQuery,
        (reason) => {
          diagnostic[retry ? 'retryLabelIssue' : 'labelIssue'] = reason;
        },
      );
      if (issue) diagnostic[retry ? 'retryTopicIssue' : 'topicIssue'] = issue;
      return !issue;
    },
    checkPartialHint: specificHint,
    pendingChecks:
      input.state && !input.state.steps
        ? pendingChecks(input.message, input.zh, input.state.goal)
        : undefined,
    checkSource: (source) => {
      const check = (
        input.evidence ?? ordinaryEvidence(input.knowledge)
      ).verify(source);
      diagnostic[retry ? 'retrySourceCheck' : 'sourceCheck'] = check;
      return check === 'id' || check === 'quote';
    },
  });
}

const questionCorrection: Record<QuestionIssue, string> = {
  empty: 'Fill question with a concrete open question.',
  format:
    'Keep the example and the one open question on the same line, ending in ? or ？.',
  too_long:
    'Shorten the example to a single clause and ask one short question.',
  multiple_questions: 'Choose just one gap. Remove all other questions.',
  copied_passage:
    'Write the clue in your own words. Do not quote a sentence from the reading.',
  closed_question:
    'Ask for reasoning, not confirmation. Avoid yes/no constructions including 是不是, 对不对 and 是否正确.',
  answer_leak:
    'Remove the solution, answer cues and computed result from the question. Ask an open question about the learner’s criterion or evidence without supplying the missing inference. Re-evaluate disclosure for the rewritten question.',
  markup: 'Use plain text only, without links, tags or references.',
  options:
    'Remove the choices. Ask for the reasoning in the learner’s own words.',
};

function topicCorrection(diagnostic: OrdinaryDiagnostic) {
  switch (diagnostic.topicIssue) {
    case 'missing_object':
      return 'Name the specific object in the final question as well as its category.';
    case 'missing_category':
      return 'Name the category in the question and ask what qualifies the object for it.';
    case 'detached_question':
      return 'The last sentence must ask about the named object or category, not a different example.';
    case 'unsupported_subject':
      return 'Use only relevant evidence. If the named subject is unsupported, return unavailable.';
    case 'invalid_label':
      return 'Use one short nonempty text string for topic.';
    case 'label_mismatch':
      if (diagnostic.labelIssue === 'not_in_request')
        return 'The label was absent from the request. Use the exact name in the original language, not a paraphrase or translation.';
      if (diagnostic.labelIssue === 'not_in_question')
        return 'The label was absent from the question. Repeat the requested name in the final sentence instead of a pronoun.';
      return 'Choose one specific term shared by the request, topic and question. Do not use a secondary comparison term.';
    default:
      return 'Refocus the question on the specific object requested, not the surrounding course.';
  }
}

const analysisCorrection: Record<AnalysisIssue, string> = {
  missing_analysis: 'Include the complete analysis object.',
  invalid_analysis_type: 'Use one analysis object, never null or a list.',
  missing_field:
    'Supply all analysis fields, including claimedCalculation, missingPart and confusionTarget. Use empty strings for absent spans.',
  invalid_field_type:
    'Use a boolean for claimedCalculation and strings for every other analysis field.',
  invalid_intent:
    'Choose analysis.intent from the declared learner intents, not a grading verdict.',
  invalid_answer_form:
    'Choose analysis.answerForm from the declared answer forms.',
  invalid_stance: 'Use a declared stance for the learner statement.',
  invalid_certainty:
    'Use tentative, asserted or unclear for analysis.certainty.',
  claim_mismatch:
    'Copy analysis.claim as one exact contiguous excerpt of the current learner message.',
  reasoning_mismatch:
    'Copy analysis.reasoning from the current learner message. Do not add inferred reasoning.',
  correct_part_mismatch:
    'Quote only the exact verified words of the current learner in analysis.correctPart.',
  incorrect_part_mismatch:
    'Quote only a verbatim mistaken assertion in analysis.incorrectPart.',
  same_parts: 'Never mark the same excerpt as both correct and incorrect.',
  conclusion_without_claim:
    'A conclusion_only response needs an exact claim excerpt.',
  conclusion_with_reasoning:
    'If reasoning is present use the appropriate reasoning form instead of conclusion_only.',
  no_attempt_with_answer:
    'Use no_attempt only without claims, reasoning or graded spans. Reassess a genuine assertion as an attempt.',
  missing_reasoning:
    'A reasoning form requires an exact learner excerpt in analysis.reasoning. Use conclusion_only and quote the claim if the learner only gave a result.',
};

// Never replay an untrusted draft, even as "feedback". A retry works from the
// original messages, evidence and state and cannot commit the failed attempt.
export function recoveryMessages(
  messages: LlmMessage[],
  reason: GuidanceFailure,
  diagnostic: OrdinaryDiagnostic,
): LlmMessage[] {
  const correction: Record<GuidanceFailure, string> = {
    invalid_json:
      'Return just one complete JSON object with no prose or Markdown.',
    invalid_decision:
      'Choose a supported kind for the current step and include a boolean resolved.',
    invalid_analysis:
      (diagnostic.analysisIssue
        ? analysisCorrection[diagnostic.analysisIssue] + ' '
        : '') +
      'Reassess intent. Use all analysis fields with their declared types. Quote only substantive learner claims verbatim. A request alone has no claim or reasoning.',
    goal_mismatch:
      'Recheck whether the learner demonstrated the original goal. If yes, use correct with exact evidence, resolved true and a sourced conclusion. Include optional details yourself. If a necessary criterion is genuinely missing, mark goalStatus essential_gap and identify it in analysis.missingPart. Never award credit solely to finish.',
    invalid_evidence:
      'Use only an exact learner excerpt. For partial feedback copy the same verified words to evidence and analysis.correctPart. Do not grant credit without evidence.',
    overlooked_claim:
      'Separate observations from the final question. Reassess the claims against the passages. Use mixed_response and partial for verified progress with a gap. Do not invent a correct part.',
    unnecessary_followup:
      'Check the original goal. If satisfied, set resolved true, give a brief sourced conclusion and no question. Otherwise quote its still unmet requirement in remainingGoal and ask about it.',
    model_unavailable:
      'Check the supplied material again. If it supports a new learning goal, begin with a concrete, focused question.',
    source_not_found:
      'Select the passage that supports your explanation. Copy only its E- identifier into source, without brackets. Do not translate or retype the passage.',
    unsafe_explanation:
      'Give a short supported explanation without links, markup or questions.',
    repeated_question:
      'Do not repeat an answered point by changing the preamble or the example. If the learner gave the core distinction, conclude with evidence. Otherwise ask only about a distinct, essential gap.',
    invalid_question:
      (diagnostic.questionIssue
        ? questionCorrection[diagnostic.questionIssue] + ' '
        : '') + openQuestionRule,
    unfocused_hint:
      'Give one course-grounded clue for the specific gap. For two observations use a distinct phrase from each in the question and ask how they fit together. Do not ask for unrelated recall.',
    topic_mismatch: topicCorrection(diagnostic) + ' ' + openQuestionRule,
    trace_limit: 'Keep all fields concise.',
  };
  return messages.map((message, index) =>
    index === 0 && message.role === 'system'
      ? {
          ...message,
          content:
            message.content +
            '\n' +
            correction[reason] +
            ' Preserve the original goal and pending state. If unsupported use unavailable.',
        }
      : message,
  );
}
