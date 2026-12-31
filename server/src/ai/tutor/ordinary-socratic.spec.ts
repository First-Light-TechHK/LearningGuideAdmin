import {
  ordinaryReply,
  recoveryMessages,
  type OrdinaryDiagnostic,
} from './ordinary-socratic';
import { ordinaryEvidence } from './ordinary-evidence';
import { guidanceRules, guidedReply } from './socratic-guidance';

const knowledge = 'Evaporation removes energy from the remaining liquid.';
const message =
  'Could you explain the connection between evaporation and cooling?';
const question =
  'As evaporation proceeds, what changes in the remaining water?';
const state = {
  goal: 'Study condensation',
  question: 'Where do the drops form?',
};
const analysis = {
  intent: 'request_explanation',
  answerForm: 'no_attempt',
  stance: 'question',
  certainty: 'unclear',
  claim: '',
  reasoning: '',
  correctPart: '',
  incorrectPart: '',
  claimedCalculation: false,
  confusionTarget: '',
  missingPart: '',
};

describe('ordinary pending learner contributions', () => {
  const first = '质量不变',
    second = '体积增加';
  const message = first + '，但' + second + '。这两点矛盾吗？';
  const question =
    '先分清物质的量和占用的空间。质量不变时，体积增加会怎样影响密度？';
  const knowledge =
    'Density is mass per unit volume. Heating can increase volume without adding mass.';
  const state = {
    goal: '加热如何影响密度？',
    question: '质量和体积各自发生了什么变化？',
  };
  const mixed = {
    ...analysis,
    answerForm: 'mixed_response',
    intent: 'confusion',
    claim: first,
    stance: 'assertion',
    certainty: 'asserted',
    correctPart: first,
    confusionTarget: '是否相容',
  };
  const draft = {
    kind: 'insufficient',
    analysis: mixed,
    question,
    evidence: first,
  };
  const input = {
    message,
    knowledge,
    state,
    zh: true,
    raw: JSON.stringify(draft),
  };
  it.each(['hint', 'insufficient', 'partial'])(
    'uses supported observations despite kind %s and keeps shared behavior intact',
    (kind) => {
      const turn = { ...input, raw: JSON.stringify({ ...draft, kind }) };
      const answer = ordinaryReply(turn, {});
      expect(answer.log).toMatchObject({ decision: 'partial', action: 'hint' });
      expect(answer.text).toContain('“质量不变”这一点是对的');
      expect(answer.text).toContain(question);
      expect(answer.text).not.toContain('是否相容');
      expect(answer.state?.firstAttempt).toBeTruthy();
      if (kind !== 'partial')
        expect(guidedReply(turn).log.decision).toBe('insufficient');
    },
  );
  it.each(['hypothesis', 'quotation', 'denial', 'correction'])(
    'never upgrades %s from a question alone',
    (stance) => {
      const raw = JSON.stringify({ ...draft, analysis: { ...mixed, stance } });
      const result = ordinaryReply({ ...input, raw }, {});
      expect(result.text).not.toContain('这一点是对的');
      expect(result.log.decision).not.toBe('partial');
    },
  );
  it('requests a fresh assessment when both observations were treated as a pure request', () => {
    const d: OrdinaryDiagnostic = {};
    const raw = JSON.stringify({
      kind: 'insufficient',
      analysis,
      question: '课文里给出了哪个公式？',
    });
    const result = ordinaryReply({ ...input, raw }, d);
    expect(d.failure).toBe('overlooked_claim');
    expect(result.state).toBe(state);
    const pure = ordinaryReply(
      { ...input, message: '我不知道，请给我一点提示。', raw },
      {},
    );
    expect(pure.log).toMatchObject({
      decision: 'insufficient',
      action: 'hint',
    });
  });
  it.each([
    '课文用了什么单位？',
    '哪些因素会影响质量？',
    '质量不变，但体积增加。请再想想？',
  ])('does not spend the assist on disconnected prompts %s', (clue) => {
    const d: OrdinaryDiagnostic = {};
    const answer = ordinaryReply(
      { ...input, raw: JSON.stringify({ ...draft, question: clue }) },
      d,
    );
    expect(d.failure).toBe('unfocused_hint');
    expect(answer.state).toBe(state);
  });
  it('requires evidence before credit and a verified explanation after the assist', () => {
    const initial = ordinaryReply(input, {});
    const next = { ...input, state: initial.state, message: '我还不明白' };
    const explanation = '加热时质量不变，体积变大，所以单位体积内的质量减少。';
    const direct = {
      kind: 'direct',
      resolved: true,
      explanation,
      source: knowledge,
    };
    const done = ordinaryReply({ ...next, raw: JSON.stringify(direct) }, {});
    expect(done.log.action).toBe('conclude');
    expect(done.text).toContain(explanation);
    expect(done.state).toBeUndefined();
    const failed = ordinaryReply(
      { ...next, raw: JSON.stringify({ ...direct, source: 'wrong' }) },
      {},
    );
    expect(failed.state).toBe(initial.state);
    expect(failed.text).not.toContain(explanation);
    const unsafe = ordinaryReply(
      { ...input, raw: JSON.stringify({ ...draft, evidence: second }) },
      {},
    );
    expect(unsafe.text).not.toContain('这一点是对的');
  });
  it('rechecks an unnecessary extension but preserves an explicitly outstanding goal', () => {
    const knowledge =
      'Evaporation carries thermal energy away in the particles leaving a liquid.';
    const claim = 'Energy leaves with the escaping particles';
    const data = {
      kind: 'correct',
      evidence: claim,
      analysis: {
        ...analysis,
        answerForm: 'conceptual_reasoning',
        intent: 'answer',
        stance: 'assertion',
        certainty: 'asserted',
        claim,
        reasoning: claim,
        correctPart: claim,
      },
      resolved: false,
      source: knowledge,
      explanation: 'Escaping particles take away energy.',
      question: 'How does this affect density?',
    };
    const turn = {
      message: claim,
      knowledge,
      state: {
        goal: 'Explain the energy change',
        question: 'Where does energy go?',
      },
      zh: false,
      raw: JSON.stringify(data),
    };
    const d: OrdinaryDiagnostic = {};
    expect(ordinaryReply(turn, d).state).toBe(turn.state);
    expect(d.failure).toBe('unnecessary_followup');
    const retry = ordinaryReply(
      { ...turn, raw: JSON.stringify({ ...data, resolved: true }) },
      d,
      true,
    );
    expect(retry.log.action).toBe('conclude');
    expect(retry.text).not.toContain('?');
    const next = ordinaryReply(
      {
        ...turn,
        state: {
          ...turn.state,
          goal: 'Explain the energy change and the effect on density',
        },
        raw: JSON.stringify({ ...data, remainingGoal: 'effect on density' }),
      },
      {},
    );
    expect(next.log.action).toBe('advance');
    expect(next.state?.question).toBe(data.question);
    const unrelated = ordinaryReply(
      {
        ...turn,
        raw: JSON.stringify({ ...data, remainingGoal: 'energy change' }),
      },
      {},
    );
    expect(unrelated.state).toBe(turn.state);
  });
});

describe('ordinary goal and follow-up checks', () => {
  const accepted = 'Heat is energy in transfer';
  const knowledge =
    'Heat describes transfer of energy due to a temperature difference.';
  const state = {
    goal: 'What is the meaning of heat? Is it simply a high temperature?',
    question:
      'Compare two objects. What is the difference between heat and temperature?',
  };
  const evidence = {
    ...analysis,
    intent: 'partial_answer',
    stance: 'assertion',
    answerForm: 'conceptual_reasoning',
    certainty: 'asserted',
    claim: accepted,
    reasoning: accepted,
    correctPart: accepted,
    missingPart: 'cause of the transfer',
  };
  const draft = {
    kind: 'partial',
    evidence: accepted,
    analysis: evidence,
    question: 'What makes thermal energy move between objects?',
    goalStatus: 'essential_gap',
  };
  const turn = (fields: object) => ({
    knowledge,
    message: accepted,
    state,
    zh: false,
    raw: JSON.stringify({ ...draft, ...fields }),
  });
  it('retains a genuine core gap and never upgrades a proposed answer without evidence', () => {
    expect(ordinaryReply(turn({}), {}).log.action).toBe('hint');
    const d: OrdinaryDiagnostic = {};
    const original = turn({
      goalStatus: 'met',
      question: 'Which scientist first measured heat?',
    });
    expect(ordinaryReply(original, d).state).toBe(state);
    expect(d.failure).toBe('goal_mismatch');
    expect(guidedReply(original).log.action).toBe('hint');
    const correct = {
      kind: 'correct',
      goalStatus: 'met',
      resolved: true,
      analysis: { ...evidence, intent: 'answer', missingPart: '' },
      explanation: knowledge,
      question: '',
    };
    expect(
      ordinaryReply(turn({ ...correct, source: 'absent' }), {}, true).state,
    ).toBe(state);
    const final = ordinaryReply(
      turn({ ...correct, source: knowledge }),
      d,
      true,
    );
    expect(final.log.action).toBe('conclude');
    expect(final.text).not.toContain('?');
    expect(final.state).toBeUndefined();
  });
  it('requires an actual missing criterion rather than an optional example', () => {
    const d: OrdinaryDiagnostic = {};
    const input = turn({
      analysis: { ...evidence, missingPart: '' },
      question: 'What other examples of heat transfer can you recall?',
    });
    expect(ordinaryReply(input, d).state).toBe(state);
    expect(d.failure).toBe('goal_mismatch');
  });
  it.each([
    'Consider an engine. What is the difference between heat and temperature?',
    'How do heat and temperature differ?',
  ])(
    'blocks an already asked distinction despite new wording: %s',
    (question) => {
      const d: OrdinaryDiagnostic = {};
      expect(ordinaryReply(turn({ question }), d).state).toBe(state);
      expect(d.failure).toBe('repeated_question');
    },
  );
  it('does not ask for a verified point again under a different preamble', () => {
    const d: OrdinaryDiagnostic = {};
    const input = turn({
      analysis: { ...evidence, missingPart: accepted },
      question: 'How would you describe the energy transfer?',
    });
    expect(ordinaryReply(input, d).state).toBe(state);
    expect(d.failure).toBe('repeated_question');
  });
  it('preserves a distinct request for reasoning and changes of quantity', () => {
    for (const [previous, question] of [
      ['What is the pressure at 1 m?', 'What is the pressure at 2 m?'],
      ['At 1 m. What is the pressure?', 'At 2 m. What is the pressure?'],
      ['What is the pressure?', 'Why does pressure change?'],
      ['What is the mass of A?', 'What is the mass of B?'],
    ]) {
      const input = {
        ...turn({ question }),
        state: { goal: 'Solve both parts', question: previous },
      };
      expect(ordinaryReply(input, {}).state?.firstAttempt).toBeTruthy();
    }
  });
  it.each([
    [
      'What does kinetic energy mean?',
      'What is the meaning of kinetic energy?',
    ],
    ['什么是动能？', '动能的含义是什么？'],
  ])('detects equivalent definition prompts for %s', (previous, question) => {
    const input = {
      ...turn({ question }),
      state: { ...state, question: previous },
    };
    const d: OrdinaryDiagnostic = {};
    expect(ordinaryReply(input, d).state).toBe(input.state);
    expect(d.failure).toBe('repeated_question');
  });
  it('rejects a paraphrased Chinese comparison without changing assessment matching', () => {
    const input = {
      ...turn({ question: '换个例子。质量和重量的区别是什么？' }),
      state: {
        goal: '比较两个量',
        question: '想想物体。质量和重量有什么区别？',
      },
    };
    const d: OrdinaryDiagnostic = {};
    expect(ordinaryReply(input, d).state).toBe(input.state);
    expect(d.failure).toBe('repeated_question');
    expect(guidedReply(input).log.action).toBe('hint');
  });
  it('classifies both rejected analyses without logging learner text or replaying a rejected claim', () => {
    const d: OrdinaryDiagnostic = {};
    ordinaryReply(
      turn({ analysis: { ...evidence, claim: 'invented text' } }),
      d,
    );
    ordinaryReply(turn({ analysis: { ...evidence, reasoning: '' } }), d, true);
    expect(d).toMatchObject({
      failure: 'invalid_analysis',
      analysisIssue: 'claim_mismatch',
      retryFailure: 'invalid_analysis',
      retryAnalysisIssue: 'missing_reasoning',
    });
    expect(JSON.stringify(d)).not.toContain(accepted);
    const [retry] = recoveryMessages(
      [{ role: 'system', content: 'system' }],
      'invalid_analysis',
      d,
    );
    expect(retry.content).toContain('analysis.claim');
    expect(retry.content).not.toContain('invented text');
  });
});

describe('ordinary opening diagnostics', () => {
  const ask = (clue: string, topic = 'evaporation') => ({
    knowledge,
    message,
    zh: false,
    raw: JSON.stringify({ kind: 'ask', topic, question: clue }),
  });
  it('joins a paragraph boundary before a single open question only on the ordinary path', () => {
    const input = ask(
      'Evaporation changes the liquid.\r\n\nHow might its temperature change?',
    );
    const result = ordinaryReply(input, {});
    expect(result.text).toBe(
      'Evaporation changes the liquid. How might its temperature change?',
    );
    expect(result.state?.question).toBe(result.text);
    expect(guidedReply(input).text).not.toBe(result.text);
  });
  it.each([
    ['', 'empty'],
    ['Explain evaporation.', 'format'],
    ['How does evaporation work? Why?', 'multiple_questions'],
    ['Evaporation.\nA. cold B. hot?', 'options'],
    ['Evaporation. Is it true that water cools?', 'closed_question'],
    ['Evaporation. The answer is cold, why?', 'answer_leak'],
    [knowledge + '\nHow does evaporation work?', 'copied_passage'],
    ['How does evaporation work? <script>', 'markup'],
    ['Why ' + 'x'.repeat(250) + '?', 'too_long'],
  ])(
    'rejects %s with a specific reason and preserves both attempts',
    (clue, issue) => {
      const diagnostic: OrdinaryDiagnostic = {};
      const first = ordinaryReply(ask(question, 'condensation'), diagnostic);
      expect(first.state).toBeUndefined();
      const second = ordinaryReply(ask(clue), diagnostic, true);
      expect(second.state).toBeUndefined();
      expect(diagnostic).toMatchObject({
        failure: 'topic_mismatch',
        topicIssue: 'label_mismatch',
        labelIssue: 'not_in_request',
        retryFailure: 'invalid_question',
        retryQuestionIssue: issue,
      });
      expect(JSON.stringify(diagnostic)).not.toContain('condensation');
    },
  );
  it('distinguishes a missing label from a different shared word and never replays the draft', () => {
    const d: OrdinaryDiagnostic = {};
    ordinaryReply(
      {
        ...ask('How deep is the ocean?', 'wind energy'),
        message: 'Explain wind energy in the ocean',
      },
      d,
    );
    expect(d.labelIssue).toBe('not_in_question');
    const messages = recoveryMessages(
      [{ role: 'system', content: 'original' }],
      d.failure!,
      d,
    );
    expect(messages[0].content).toContain('absent from the question');
    expect(messages[0].content).not.toContain('ocean');
  });
});

describe('ordinary source selection', () => {
  const quote = 'A liquid "cools"\nas it evaporates.';
  const packet = JSON.stringify({
    reference: 'S1',
    source: 'Weather',
    evidence: quote,
  });
  const rendered = ordinaryEvidence(packet);
  const prompted = { ...state, firstAttempt: 'prior' };
  const id = rendered.markdown.match(/^\[(E-[a-f0-9]+)\]/)?.[1];
  const turn = (
    source: unknown,
    explanation = 'Escaping particles carry energy away.',
  ) => ({
    knowledge: packet,
    state: prompted,
    message: 'Please explain.',
    zh: false,
    raw: JSON.stringify({
      kind: 'direct',
      source,
      explanation,
      resolved: true,
    }),
  });
  it('binds the source to an actual course body including escaped punctuation', () => {
    expect(id).toBeTruthy();
    for (const source of [id, '[' + id + ']', quote]) {
      expect(ordinaryReply(turn(source), {}).log.action).toBe('conclude');
    }
    expect(ordinaryEvidence('# Title\n\n' + quote).verify(id)).toBe('id');
    expect(ordinaryEvidence(knowledge).verify(id)).toBe('unknown_source_id');
    expect(
      ordinaryEvidence('E-commerce can cross borders.').verify(
        'E-commerce can cross borders.',
      ),
    ).toBe('quote');
    expect(ordinaryEvidence('# Only a title').verify('Only a title')).toBe(
      'quote_mismatch',
    );
  });
  it.each([null, '', 'Weather', 'reference', 'E-invalid', 'S1', ['S1']])(
    'denies fabricated, absent or metadata-only evidence %j',
    (source) => {
      const result = ordinaryReply(turn(source), {});
      expect(result.log.action).toBe('decision_unavailable');
      expect(result.state).toBe(prompted);
    },
  );
  it('keeps identifiers private and leaves shared guidance on the verbatim contract', () => {
    expect(guidanceRules()).not.toContain('E- identifier');
    expect(guidanceRules(undefined, undefined, true)).toContain(
      'E- identifier',
    );
    expect(guidedReply(turn(id)).log.action).toBe('decision_unavailable');
    const response = ordinaryReply(turn(id, 'This is explained by ' + id), {});
    expect(response.log.action).toBe('decision_unavailable');
    expect(response.text).not.toContain(id);
  });
});

it('does not give credit for an unattempted explanation request', () => {
  const diagnostic: OrdinaryDiagnostic = {};
  const turn = ordinaryReply(
    {
      knowledge,
      message,
      zh: false,
      raw: JSON.stringify({
        kind: 'correct',
        analysis,
        evidence: 'evaporation',
        explanation: knowledge,
        source: knowledge,
        resolved: true,
      }),
    },
    diagnostic,
  );
  expect(diagnostic.failure).toBe('invalid_evidence');
  expect(turn.log.action).toBe('decision_unavailable');
  expect(turn.text).not.toContain(knowledge);
});

it('repairs a generic partial hint without spending the pending attempt or exposing private analysis', () => {
  const accepted = 'Temperature fell';
  const input = {
    knowledge,
    state,
    zh: false,
    message: accepted + ' but I think no energy moved.',
    raw: '',
  };
  const draft = (clue: string) =>
    JSON.stringify({
      kind: 'partial',
      evidence: accepted,
      question: clue,
      analysis: {
        ...analysis,
        intent: 'partial_answer',
        answerForm: 'mixed_response',
        stance: 'assertion',
        claim: accepted,
        correctPart: accepted,
        incorrectPart: 'no energy moved',
        missingPart: 'private inference',
      },
    });
  for (const [clue, reason] of [
    ['What else?', 'unfocused_hint'],
    ['temperature fell. What else can you add?', 'unfocused_hint'],
    [state.question, 'repeated_question'],
    ['Please try again.', 'invalid_question'],
  ]) {
    const diagnostic: OrdinaryDiagnostic = {};
    const rejected = ordinaryReply({ ...input, raw: draft(clue) }, diagnostic);
    expect(diagnostic.failure).toBe(reason);
    expect(rejected.state).toBe(state);
    expect(rejected.text).not.toContain(accepted);
  }
  const specific =
    'What carries energy out of the liquid when particles leave?';
  const result = ordinaryReply({ ...input, raw: draft(specific) }, {}, true);
  expect(result.log).toMatchObject({ action: 'hint', decision: 'partial' });
  expect(result.text).toContain(accepted);
  expect(result.text).toContain(specific);
  expect(result.text).not.toContain('private inference');
  expect(result.state?.firstAttempt).toBeTruthy();
  expect(guidedReply({ ...input, raw: draft('What else?') }).log.action).toBe(
    'hint',
  );
});

it('allows an explicit new goal and preserves normal help on an active question', () => {
  const raw = JSON.stringify({
    kind: 'new_topic',
    analysis: { ...analysis, intent: 'new_topic' },
    topic: 'evaporation',
    question,
  });
  const turn = ordinaryReply({ knowledge, message, zh: false, state, raw }, {});
  expect(turn.state).toMatchObject({ goal: message, question });
  const help = ordinaryReply(
    {
      knowledge,
      message: 'Please explain that step',
      zh: false,
      state,
      raw: JSON.stringify({
        kind: 'ask',
        analysis,
        question: 'Which surface is colder?',
      }),
    },
    {},
  );
  expect(help.log.action).toBe('hint');
  expect(help.state?.goal).toBe(state.goal);
});

it.each([
  [message, 'cooling', 'What does a refrigeration pump do during cooling?'],
  ['能解释一下蒸发与温度的联系吗', '温度', '温度计怎样测量温度？'],
  ['能解释一下蒸发与温度的联系吗', undefined, '温度计怎样测量温度？'],
])(
  'rejects topic drift only for ordinary openings: %s',
  (request, topic, other) => {
    const input = {
      knowledge,
      message: request,
      zh: request !== message,
      raw: JSON.stringify({ kind: 'ask', topic, question: other }),
    };
    const diagnostic: OrdinaryDiagnostic = {};
    expect(ordinaryReply(input, diagnostic).log.action).toBe(
      'decision_unavailable',
    );
    expect(diagnostic.failure).toBe('topic_mismatch');
    expect(guidedReply(input).log.action).toBe('ask');
  },
);

it('keeps the original state when the source or next question cannot be verified', () => {
  const pending = { ...state, firstAttempt: 'attempt' };
  for (const [failure, source, next] of [
    ['source_not_found', 'Not in the material', question],
    ['repeated_question', knowledge, state.question],
    ['invalid_question', knowledge, 'Provide the answer.'],
  ]) {
    const diagnostic: OrdinaryDiagnostic = {};
    const raw = JSON.stringify({
      kind: 'direct',
      explanation: 'Energy leaves the water.',
      resolved: false,
      source,
      question: next,
    });
    const turn = ordinaryReply(
      { knowledge, message: 'Please explain', state: pending, zh: false, raw },
      diagnostic,
    );
    expect(diagnostic.failure).toBe(failure);
    expect(turn.state).toBe(pending);
  }
});
