import { retrievalTerms } from '../../common/retrieval-terms';
import {
  acceptedPart,
  asksForReason,
  needsHelp,
  uncertainReason,
} from './question-cycle';
import {
  semanticIntent,
  type ResponseAnalysis,
} from './student-response-analysis';

// Use surface form to locate two observations, never to award credit. A
// hypothesis, quotation or request on its own is not a pair of assertions.
function observations(message: string) {
  const follow = message
    .trim()
    .match(/^([^?？\n]{1,400})[。.!！;；]\s*([^?？\n]{1,160})[?？]$/u);
  if (!follow) return;
  const [, statement, request] = follow;
  if (
    !/矛盾|冲突|兼容|共存|同时|相容|并存|一致|都成立|如何理解|怎么理解|\b(?:conflict|contradict\w*|compatible|coexist|reconcile|both|inconsistent|fit together)\b/iu.test(
      request,
    )
  )
    return;
  if (
    /^(?:如果|假如|假设|要是|据说|有人说|老师说|“|「|["']|(?:if|suppose|imagine|assuming|according to)\b)/iu.test(
      statement,
    )
  )
    return;
  const parts = statement.split(
    /(?:[,，;；。]\s*|\.\s+)(?:但是|但|然而|可是|而|却|同时|另外|不过|且|but\b|yet\b|while\b|whereas\b|however\b|and\b)?|\s+(?:but|yet|while|whereas|and)\s+/iu,
  );
  if (
    parts.length !== 2 ||
    parts.some((p) => needsHelp(p) || uncertainReason(p))
  )
    return;
  const terms = parts.map((p) =>
    retrievalTerms(p).filter(
      (t) =>
        !/^(?:可以|不能|那么|这个|没有|有些|还是|仍然|不是|that|with|have|has|not|they|there|will|also)$/i.test(
          t,
        ),
    ),
  );
  const anchors = terms.map((side, i) =>
    side.filter((t) => !terms[1 - i].includes(t)),
  );
  return anchors.every((side) => side.length) ? anchors : undefined;
}

// Only apply the narrower criterion to requests for meaning. Explicit tasks
// and additional requirements take precedence over the concept framing.
function conceptGoal(goal: string) {
  return (
    /含义|概念|定义|意思|什么是|是什么|意味着|如何理解|\b(?:definition|meaning|define|what (?:is|are)|what does .+ mean)\b/iu.test(
      goal,
    ) &&
    !/证明|推导|计算|算出|举例|列举|并且|分别|说明理由|\b(?:prove|derive|calculate|justify|list|give an example|show your work)\b/iu.test(
      goal,
    )
  );
}

export function pendingRules(message: string, goal: string) {
  const rules = [
    'First decide the minimum requirement of the original learner goal, independently of the example you chose. Use goalStatus "met" when demonstrated or "essential_gap" for an actual unmet requirement. A qualifying fact that merely improves the explanation belongs in your summary, not in missingPart. Leave missingPart and confusionTarget empty when the goal is met.',
    'If the learner has already expressed the requested idea, do not ask them to paraphrase it or reapply it to the same example. For a partial answer identify the specific missing idea in analysis.missingPart and ask only about that gap. Preserve requests for a proof, method, numerical condition or separate part.',
    'Grade the pending contribution before responding to its question. An assertion followed by a request is still an attempt. Evaluate each observation against the provided material. Never certify an assumption, quotation, withdrawn assertion or pure request.',
    'When evidence supports part of a mixed reply but a connection remains open, use kind partial, analysis.intent partial_answer, answerForm mixed_response, stance assertion, and a verbatim claim. Put the same exact supported learner span in evidence and correctPart. Put the unresolved connection in missingPart. Do not classify the entire turn as insufficient just because it ends with a question.',
    'A correct explanation of the requested core distinction can finish the goal even in different words. If the goal is met use kind correct, resolved true, a short sourced explanation applying the principle to the original puzzle, and empty question. Do not add a new exercise, example, names or extra detail to test. Do not repeat the server acknowledgement.',
    'After one assist explain the missing link with a source and conclude if this addresses the goal. Do not award independent credit for the explanation. To advance after an explanation instead of concluding, include remainingGoal as a short exact quote identifying the unmet part of the original goal. Use a key term from that quote in your next question and ask only about that part.',
  ];
  if (conceptGoal(goal))
    rules.push(
      'For this meaning question, a sound distinguishing property that answers the original confusion is sufficient. Do not demand every textbook qualification or a further comparison. For a verified criterion return kind correct, goalStatus met, resolved true, source, and a short explanation giving any useful refinements. Use partial only for a necessary missing criterion, an actual error or an open learner question. State why the missing point is essential in missingPart.',
    );
  if (observations(message))
    rules.push(
      'This turn presents two observations and asks how they fit together. Assess both. If there is a gap, name a distinctive phrase from EACH observation in the clue and ask how the two criteria can apply together. Avoid recall questions. If the learner already justified the link, conclude with a sourced explanation.',
    );
  return rules.join(' ');
}

function mentions(text: string, terms: string[]) {
  const normalized = text.normalize('NFKC').toLowerCase();
  const words = new Set(normalized.match(/[\p{Script=Latin}\d]+/gu));
  return terms.some((term) =>
    /^[a-z\d]+$/u.test(term) ? words.has(term) : normalized.includes(term),
  );
}

import { taskKey } from './socratic-probe';

// An elliptical quantity question may put the objects and constraints
// in a lead-in, then ask for the count using a pronoun. Compare only a
// directly restated count with the same operands and relation. Preserve
// changed conditions, negation, scope, and requests for an explanation.
function restatedCount(previous: string, candidate: string) {
  const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();
  const a = norm(previous),
    b = norm(candidate);
  const parts = a.split(/(?:[。.!]\s+|[—–:]\s*)/u);
  if (
    parts.length !== 2 ||
    !/^how many\b/u.test(parts[1]) ||
    !/^how many\b/u.test(b) ||
    !/\b(?:that|this|there|these|those|them)\b/u.test(parts[1]) ||
    /\b(?:if|unless|except|without|not|why|instead|remaining|left|total|altogether|additional|more|fewer|per|each|every|both|twice|half|explain)\b|[+*/=−<>]/u.test(
      a + ' ' + b,
    )
  )
    return false;
  const measures = (s: string) => s.match(/\d+(?:\.\d+)?\s*[\p{L}%]*/gu) ?? [];
  const values = measures(a);
  if (
    values.length < 2 ||
    JSON.stringify(values) !== JSON.stringify(measures(b))
  )
    return false;
  const words = (s: string) =>
    (s.match(/[\p{L}]+/gu) ?? []).filter(
      (w) =>
        !/^(?:a|an|the|that|this|there|these|those|them|how|many|can|would|could|will|do|does|in|on|one)$/u.test(
          w,
        ),
    );
  // A lead-in can mention several alternatives. A shared verb and
  // dimensions are insufficient if the counted subject has changed.
  const focus = words(
    parts[1].split(
      /\b(?:(?:in|on|at|along|across|within|into)\s+)?(?:this|that|there|these|those|them)\b/u,
    )[0],
  );
  if (!focus.length || /\b(?:and|or|versus)\b/u.test(parts[0])) return false;
  const before = new Set(words(a)),
    after = words(b);
  return (
    after.length >= 4 &&
    after.every((w) => before.has(w)) &&
    focus.every((w) => after.includes(w)) &&
    words(parts[0]).filter((w) => after.includes(w)).length >= 3
  );
}

export function pendingChecks(message: string, zh: boolean, goal: string) {
  const pair = observations(message);
  return {
    repeat(candidate: string, previous: string) {
      const key = taskKey(candidate);
      return key === taskKey(previous) || restatedCount(previous, candidate);
    },
    checkGap(
      status: unknown,
      analysis: ResponseAnalysis | undefined,
      accepted: string | undefined,
      candidate: string,
    ) {
      if (
        !analysis ||
        !accepted ||
        analysis.incorrectPart ||
        analysis.confusionTarget.trim() ||
        pair ||
        analysis.stance !== 'assertion' ||
        analysis.certainty !== 'asserted'
      )
        return;
      const gap = analysis.missingPart.trim();
      if (
        gap &&
        !asksForReason(candidate) &&
        gap.normalize('NFKC').toLowerCase() ===
          accepted.normalize('NFKC').toLowerCase()
      )
        return 'repeated_question' as const;
      if (conceptGoal(goal) && (!gap || status !== 'essential_gap'))
        return 'goal_mismatch' as const;
    },
    review(
      kind: string,
      analysis: ResponseAnalysis | undefined,
      evidence: unknown,
    ) {
      if (
        !['insufficient', 'hint', 'partial', 'incorrect', 'direct'].includes(
          kind,
        )
      )
        return;
      if (
        analysis &&
        ([
          'control',
          'new_topic',
          'system_feedback',
          'hypothesis',
          'self_correction',
          'uncertain_guess',
        ].includes(analysis.intent) ||
          ['quotation', 'hypothesis', 'denial', 'correction'].includes(
            analysis.stance,
          ))
      )
        return;
      if (
        pair &&
        (!analysis ||
          ['no_attempt', 'unclear'].includes(analysis.answerForm) ||
          (!analysis.claim &&
            !analysis.reasoning &&
            !analysis.incorrectPart &&
            !analysis.correctPart))
      )
        return 'overlooked_claim' as const;
      if (
        !analysis ||
        semanticIntent(analysis) !== 'partial_answer' ||
        analysis.stance !== 'assertion' ||
        analysis.certainty === 'tentative' ||
        !analysis.claim ||
        !analysis.correctPart ||
        !(
          analysis.incorrectPart ||
          analysis.missingPart.trim() ||
          analysis.confusionTarget.trim()
        )
      )
        return;
      // The model's verdict and its exact, validated attribution must agree.
      // Never infer the correct part from a conjunction or a question mark.
      const verified = acceptedPart(analysis.correctPart, message, zh);
      if (
        !verified ||
        typeof evidence !== 'string' ||
        verified !== evidence.trim()
      )
        return 'invalid_evidence' as const;
      return 'partial' as const;
    },
    pair: !!pair,
    addressesPair(text: string) {
      return !pair || pair.every((side) => mentions(text, side));
    },
    remaining(value: unknown, question: string) {
      if (typeof value !== 'string') return false;
      const quote = value.trim();
      if (!quote || quote.length > 200 || !goal.includes(quote)) return false;
      const terms = retrievalTerms(quote);
      if (!terms.length)
        return /[\p{L}\p{N}]/u.test(quote) && question.includes(quote);
      return mentions(
        question.split(/[。！!]|[.]\s+/u).at(-1) ?? question,
        terms,
      );
    },
  };
}
