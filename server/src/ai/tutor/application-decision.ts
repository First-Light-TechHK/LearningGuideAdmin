import type { ResponseAnalysis } from './student-response-analysis';
import type { readAcademic } from './application-guidance';

type Academic = NonNullable<ReturnType<typeof readAcademic>>;
export function decideContribution(
  a: Academic,
  analysis: ResponseAnalysis,
  work: string | undefined,
  quote: string | undefined,
  independent: boolean,
  corroborated = false,
) {
  const relevant = ['direct', 'equivalent'].includes(a.relevance);
  const grounded = !!(
    independent &&
    quote &&
    analysis.correctPart &&
    (quote.includes(analysis.correctPart) ||
      analysis.correctPart.includes(quote)) &&
    analysis.certainty === 'asserted' &&
    ['assertion', 'correction'].includes(analysis.stance) &&
    !analysis.incorrectPart &&
    !analysis.confusionTarget
  );
  const evidence = grounded && relevant && a.support === 'supported';
  const step =
    evidence &&
    [
      'step',
      'calculation',
      'application',
      'intermediate_result',
      'derivation',
      'evidence',
      'supporting_evidence',
      'verification',
      'argument',
      'counterexample',
      'alternative',
      'alternative_explanation',
    ].includes(a.kind);
  const reasoning =
    grounded &&
    !!analysis.reasoning &&
    analysis.reasoning.includes(analysis.correctPart);
  const label = ['method_mention', 'method_description'].includes(a.kind);
  const corroboratedUse =
    corroborated &&
    evidence &&
    reasoning &&
    a.coverage === 'complete' &&
    !analysis.missingPart &&
    work === 'demonstration';
  const mention = label && !corroboratedUse;
  // A label alone can never override demonstrable work or confer credit.
  const intermediate =
    evidence &&
    work === 'demonstration' &&
    a.coverage === 'partial' &&
    analysis.answerForm === 'conclusion_only' &&
    analysis.claim === analysis.correctPart &&
    [
      'step',
      'method',
      'application',
      'calculation',
      'intermediate_result',
      'claim',
    ].includes(a.kind);
  const applied = evidence && reasoning && !mention && work === 'demonstration';
  const normalized =
    mention && work === 'demonstration'
      ? 'method'
      : step &&
          work === 'method' &&
          (reasoning ||
            (a.coverage === 'partial' &&
              ['step', 'intermediate_result', 'calculation'].includes(a.kind)))
        ? 'demonstration'
        : work;
  const kind = intermediate
    ? 'intermediate_result'
    : applied && (a.kind === 'method' || label)
      ? 'application'
      : normalized === 'method' && !mention
        ? analysis.reasoning
          ? 'method_description'
          : 'method_mention'
        : a.kind === 'step' && a.coverage === 'partial'
          ? 'intermediate_result'
          : a.kind === 'evidence'
            ? 'supporting_evidence'
            : a.kind === 'alternative'
              ? 'alternative_explanation'
              : analysis.stance === 'correction'
                ? 'correction'
                : a.kind;
  const depth =
    kind === 'method_description'
      ? 'described'
      : normalized === 'method'
        ? 'mentioned'
        : step && kind === 'verification'
          ? 'verified'
          : evidence && reasoning && a.coverage === 'complete'
            ? 'justified'
            : step || applied || intermediate
              ? 'applied'
              : 'unshown';
  const supported =
    relevant &&
    a.coverage === 'complete' &&
    a.support === 'supported' &&
    !mention &&
    normalized !== 'method' &&
    (a.kind !== 'method' || applied) &&
    a.kind !== 'none' &&
    (analysis.stance === 'assertion' || analysis.stance === 'correction') &&
    analysis.certainty === 'asserted' &&
    !analysis.incorrectPart &&
    !analysis.missingPart &&
    !analysis.confusionTarget;
  return {
    kind,
    depth,
    work: normalized,
    supported,
    coverage: supported
      ? 'satisfied'
      : a.support === 'conflict'
        ? 'blocked'
        : a.coverage === 'none'
          ? 'unmet'
          : 'partial',
  };
}
