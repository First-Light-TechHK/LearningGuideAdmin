// Simulated semantic decisions for offline replays. No learner text classification here.
export function assertedMistake(quote: string) {
  return {
    relation: 'explicit',
    analysis: {
      intent: 'answer',
      answerForm: 'conceptual_reasoning',
      certainty: 'asserted',
      stance: 'assertion',
      claim: quote,
      reasoning: quote,
      claimedCalculation: false,
      correctPart: '',
      incorrectPart: quote,
      missingPart: '',
      confusionTarget: '',
    },
  };
}
