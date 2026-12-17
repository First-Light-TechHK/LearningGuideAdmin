import {
  readAnalysis,
  semanticIntent,
  supportsInference,
} from './student-response-analysis';
import { assertedMistake } from './student-response.fixture';
import { questionStep } from './question-cycle';
import { guidedReply } from './socratic-guidance';

it.each([
  '我不会写',
  '我不理解差值',
  'Could you unpack the difference?',
  '这个 difference 我没懂',
])(
  'X02 X05 X19 X20 X23 uses the semantic request even when verdict conflicts %s',
  (message) => {
    const analysis = readAnalysis(
      {
        intent: 'request_explanation',
        answerForm: 'no_attempt',
        stance: 'question',
        certainty: 'unclear',
        claimedCalculation: false,
        claim: '',
        reasoning: '',
        correctPart: '',
        incorrectPart: '',
        missingPart: '',
        confusionTarget: message,
      },
      message,
    );
    expect(analysis).toBeDefined();
    const input = { analysis, verdict: 'incorrect', message, prompted: false };
    expect(questionStep(input)).toMatchObject({
      verdict: 'insufficient',
      action: 'hint',
    });
    expect(questionStep({ ...input, prompted: true })).toMatchObject({
      action: 'explain',
      outcome: 'explained',
    });
  },
);
it.each([
  'quotation',
  'hypothesis',
  'denial',
  'correction',
  'question',
  'none',
])(
  'X03 X10 X11 excludes an unsupported stance even if the model selects explicit %s',
  (stance) => {
    const claim = '库存是流量，所以存量会翻倍';
    const a = readAnalysis(
      { ...assertedMistake(claim).analysis, stance },
      claim,
    );
    expect(a).toBeDefined();
    expect(supportsInference(claim, claim, 'explicit', a)).toBe(false);
  },
);
it.each([
  'Changing the extension converts the encoding',
  '需求降低意味着供给增加',
  'Because the narrator said it, the author agrees',
])(
  'X10 X11 X12 X24 checks evidence independent of card title %s',
  (message) => {
    const raw = assertedMistake(message).analysis;
    const a = readAnalysis(raw, message);
    expect(supportsInference(message, message, 'explicit', a)).toBe(true);
    expect(supportsInference(message, message, 'suspected', a)).toBe(false);
    expect(supportsInference(message, message, 'explicit')).toBe(false);
    expect(supportsInference(message, 'invented', 'explicit', a)).toBe(false);
    expect(
      readAnalysis({ ...raw, reasoning: 'invented' }, message),
    ).toBeUndefined();
  },
);
it('X04 X05 keeps a verified mixed claim and resists conflicting surface intent', () => {
  const message = '我不会写，但我知道总量不变';
  const analysis = readAnalysis(
    {
      ...assertedMistake(message).analysis,
      answerForm: 'partial_reasoning',
      intent: 'confusion',
      correctPart: '总量不变',
      incorrectPart: '',
      confusionTarget: 'formula',
    },
    message,
  );
  expect(semanticIntent(analysis!)).toBe('partial_answer');
  expect(
    questionStep({ analysis, message, prompted: false, verdict: 'incorrect' }),
  ).toMatchObject({ verdict: 'partial', action: 'hint' });
});
it('X19 handles a novel technical complaint without a learner attempt', () => {
  const message = '刚才那里还在转圈，文字没出来';
  const state = { goal: 'Learn', question: 'Which condition?' };
  const reply = guidedReply({
    message,
    state,
    zh: true,
    knowledge: '',
    raw: JSON.stringify({
      kind: 'incorrect',
      analysis: {
        intent: 'system_feedback',
        stance: 'none',
        answerForm: 'no_attempt',
        claim: '',
        reasoning: '',
        correctPart: '',
        incorrectPart: '',
        claimedCalculation: false,
        certainty: 'unclear',
        confusionTarget: '',
        missingPart: '',
      },
    }),
  });
  expect(reply.log.action).toBe('system_feedback');
  expect(reply.state).toEqual(state);
});
