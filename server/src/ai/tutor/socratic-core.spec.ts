import { questionStep, nextMove } from './question-cycle';
import { outcomeSummary } from './application-coaching';
import {
  firstQuestion,
  learnerEvidence,
  publishedExampleMatch,
  rankCards,
} from './socratic-core';
import {
  applicationDialogue,
  type ApplicationDialogueState,
  type TutorDecision,
} from './application-dialogue';
import type { SocraticMisunderstanding } from '../../ks/contract/socratic-package';

const card: SocraticMisunderstanding = {
  id: 'loss',
  name: 'Signs',
  description: 'For example: “Losses are always positive.”',
  definitions: [],
  answerMd: 'A loss reduces the payoff.',
  questions: ['low', 'medium', 'high'].map((depth, i) => ({
    id: 'q' + i,
    depth: depth as 'low' | 'medium' | 'high',
    question: [
      'What does losing mean here?',
      'How would you represent the change?',
      'How can you test that sign?',
    ][i],
    answerMd: 'A loss is negative.',
  })),
};
const request = {
  evaluationId: 'eval',
  userId: 'student',
  externalCourseId: 'course',
  question: 'How do losses affect expected payoff?',
  answer: '50%',
  locale: 'en-GB' as const,
  discipline: 'Science' as const,
  teachingVersion: 'teaching.v1' as const,
};
const reference = 'Use the signed change weighted by probability.';
const start: ApplicationDialogueState = {
  key: 'basis',
  question: 'How did you get that result?',
  prompted: false,
  returns: [],
  completed: [],
};

it('uses the same retrieval, evidence and depth choices for both adapters', () => {
  const claim = 'Losses are always positive.';
  const other = { ...card, id: 'other', description: '', name: 'Sampling' };
  expect(rankCards([other, card], [claim], ['Sampling'])[0].card.id).toBe(
    card.id,
  );
  expect(publishedExampleMatch([other, card], claim)?.id).toBe(card.id);
  expect(
    publishedExampleMatch([other, card], 'Losses are always positive?'),
  ).toBeUndefined();
  expect(
    publishedExampleMatch([card, { ...card, id: 'double' }], claim),
  ).toBeUndefined();
  expect(learnerEvidence('positive', claim)).toBe('positive');
  expect(learnerEvidence('negative', claim)).toBeUndefined();
  expect(firstQuestion(card, 'medium', ['q1'])?.id).toBe('q0');
  const step = questionStep({
    message: 'a decrease',
    prompted: true,
    depth: 'medium',
    verdict: 'correct',
  });
  expect(step).toMatchObject({
    action: 'advance',
    outcome: 'prompted',
    nextDepth: 'high',
  });
  expect(
    nextMove(step, {
      resolved: true,
      inPrerequisite: true,
      prerequisite: false,
      related: true,
    }),
  ).toBe('return');
  expect(
    questionStep({
      message: 'gain',
      verdict: 'incorrect',
      depth: 'high',
      prompted: true,
    }),
  ).toMatchObject({ action: 'explain', nextDepth: 'medium' });
});

it.each([
  '我不知道',
  '请给我一点提示',
  'Can I have a hint?',
  'Tell me the answer',
])('counts requests even if the model claims success: %s', (message) => {
  expect(
    questionStep({ message, verdict: 'correct', prompted: false }).action,
  ).toBe('hint');
  expect(
    questionStep({ message, verdict: 'correct', prompted: true }).action,
  ).toBe('explain');
});

it('generates even the bare-result probe and a focused second question without cards', async () => {
  const decision: TutorDecision = {};
  const opening = await applicationDialogue(
    { ...request, decision, message: '' },
    reference,
    undefined,
    [],
    [],
    (_rules, data) => {
      expect(data).toMatchObject({
        basisProbe: true,
        reference,
        lastAnswer: '50%',
        depth: 'low',
      });
      return Promise.resolve({
        question: 'What information about losses led you to that figure?',
      });
    },
  );
  expect(decision).toMatchObject({ target: 'basis', source: 'generated' });
  expect(opening.state?.question).toContain('information about losses');
  const hint = await applicationDialogue(
    {
      ...request,
      state: opening.state,
      message: 'I used the chance of losing.',
    },
    reference,
    undefined,
    [],
    [],
    () =>
      Promise.resolve({
        verdict: 'partial',
        hint: 'What else changes when you lose?',
      }),
  );
  expect(hint.state?.prompted).toBe(true);
  const next = await applicationDialogue(
    { ...request, state: hint.state, message: 'The amount lost matters too.' },
    reference,
    undefined,
    [],
    [],
    (_rules, data, fields, validate) => {
      if (fields.includes('verdict')) {
        expect(data).toMatchObject({
          firstAttempt: 'I used the chance of losing.',
          hint: hint.text,
        });
        expect(
          validate?.({ verdict: 'correct', learnerQuote: 'invented' }),
        ).toBe(false);
        expect(
          validate?.({ verdict: 'correct', learnerQuote: 'amount lost' }),
        ).toBe(true);
        return Promise.resolve({ verdict: 'correct', resolved: 'no' });
      }
      expect(data).toMatchObject({
        depth: 'medium',
        lastAnswer: 'The amount lost matters too.',
      });
      return Promise.resolve({
        question: 'How would you represent that loss in the model?',
      });
    },
  );
  expect(next.state).toMatchObject({
    prompted: false,
    depth: 'medium',
    completed: [{ key: 'basis', outcome: 'prompted' }],
  });
  expect(next.text).toContain('represent that loss');
});

it.each(['Chinese Humanities', 'European Humanities'] as const)(
  'keeps a supported alternative argument in %s and rejects an ungrounded recap',
  async (discipline) => {
    const decision: TutorDecision = {};
    const message =
      'The timeline supports another interpretation because trade was already rising.';
    const complete = await applicationDialogue(
      {
        ...request,
        discipline,
        question: 'How strong is the historical evidence?',
        answer: 'The new rule was the only cause.',
        state: {
          ...start,
          key: 'synthesis',
          question: 'Which evidence supports your interpretation?',
        },
        message,
        decision,
      },
      'The dates alone do not establish causality.',
      undefined,
      [],
      [],
      (rules, data, fields) => {
        expect(rules).toContain(discipline);
        expect(rules).not.toContain('probability');
        if (fields.includes('summary')) {
          expect(data).toMatchObject({ progress: [{ contribution: message }] });
          return Promise.resolve({
            summary: 'There is only one possible view.',
            source: 'invented source',
          });
        }
        return Promise.resolve({
          verdict: 'correct',
          resolved: 'yes',
          learnerQuote: 'trade was already rising',
        });
      },
    );
    expect(complete.completion).toBe('demonstrated');
    expect(complete.text).not.toContain('only one possible view');
    expect(decision.fallback).toBe('unverified_summary');
  },
);

it('keeps the saved route when the live shortlist changes and never repeats a finished target', async () => {
  const previous = { ...start, route: ['basis', card.id, 'synthesis'] };
  const next = await applicationDialogue(
    { ...request, state: previous, message: 'I compared the payoffs.' },
    reference,
    undefined,
    [card],
    [],
    () =>
      Promise.resolve({
        verdict: 'correct',
        resolved: 'no',
        question: 'Which change represents a loss?',
      }),
  );
  expect(next.state).toMatchObject({ key: card.id, route: previous.route });
  const final = await applicationDialogue(
    {
      ...request,
      state: next.state,
      message: 'The loss decreases the payoff.',
    },
    reference,
    undefined,
    [card],
    [card.id],
    () =>
      Promise.resolve({
        verdict: 'correct',
        resolved: 'no',
        question: 'How does this support your original conclusion?',
      }),
  );
  expect(final.state).toMatchObject({
    key: card.id,
    followUpId: 'q2',
    depth: 'high',
  });
  const last = await applicationDialogue(
    { ...request, state: final.state, message: 'The sign is negative.' },
    reference,
    undefined,
    [card],
    [card.id],
    () =>
      Promise.resolve({
        verdict: 'correct',
        resolved: 'no',
        question: 'How does this support the original conclusion?',
      }),
  );
  expect(last.state?.key).toBe('synthesis');
});

it('can bridge a correct substep to a separate explicit error and keeps the selected QA for grading', async () => {
  const decision: TutorDecision = {};
  const message = 'I used the stated chance. Losses are always positive.';
  const next = await applicationDialogue(
    { ...request, decision, state: start, message },
    reference,
    undefined,
    [card],
    [card.id],
    () =>
      Promise.resolve({
        verdict: 'correct',
        match: card.id,
        evidence: 'Losses are always positive.',
        resolved: 'no',
        question: 'The answer is 2/3. Why?',
      }),
  );
  expect(decision).toMatchObject({
    source: 'follow_up',
    movement: 'related',
    match: 'semantic',
  });
  expect(next.state).toMatchObject({
    key: card.id,
    followUpId: 'q0',
    depth: 'low',
  });
  expect(next.text).not.toContain('2/3');
  const again = await applicationDialogue(
    { ...request, state: next.state, message: 'hint' },
    reference,
    undefined,
    [card],
    [card.id],
    (_rules, data) => {
      expect(data).toMatchObject({
        professorAnswer: card.questions[0].answerMd,
      });
      return Promise.resolve({
        verdict: 'correct',
        hint: 'What is the direction of this change?',
      });
    },
  );
  expect(again.state).toMatchObject({ prompted: true, followUpId: 'q0' });
  const regenerated = await applicationDialogue(
    { ...request, state: again.state, message: '', regenerate: again.text },
    reference,
    undefined,
    [card],
    [card.id],
    () => Promise.resolve({ text: 'The answer is 2/3.' }),
  );
  expect(regenerated.state).toEqual(again.state);
  expect(regenerated.text).toBe(again.text);
});

it('checks the explanation against this step and reports help separately from the original conclusion', async () => {
  const reply = await applicationDialogue(
    {
      ...request,
      message: 'hint',
      state: {
        ...start,
        key: 'synthesis',
        prompted: true,
        completed: [
          { key: 'task', outcome: 'independent' },
          { key: 'reasoning', outcome: 'prompted' },
        ],
      },
    },
    reference,
    undefined,
    [],
    [],
    (_rules, _data, fields, validate) => {
      if (fields.includes('summary'))
        return Promise.resolve({
          summary: 'Here the sign determines how a loss changes the average.',
          source: 'signed change',
        });
      const value = {
        verdict: 'incorrect',
        evidenceIds: ['R1'],
        explanation: 'A loss reduces the payoff.',
      };
      expect(validate?.({ ...value, evidenceIds: ['R999'] })).toBe(false);
      expect(validate?.(value)).toBe(true);
      return Promise.resolve(value);
    },
  );
  expect(reply.completion).toBe('explained');
  expect(reply.text).toContain('how a loss changes the average');
  expect(reply.text).toContain('Answered independently · 1');
  expect(reply.text).toContain('Answered with help · 2');
  expect(reply.text).toContain('Explained by the tutor · 3');
  expect(reply.state).toBeUndefined();
});

it('counts learning goals separately for each outcome', () => {
  expect(
    outcomeSummary(
      [
        { outcome: 'independent' },
        { outcome: 'prompted' },
        { outcome: 'prompted' },
        { outcome: 'explained' },
      ],
      false,
      false,
    ),
  ).toBe(
    [
      'Answered independently · 1 learning goal',
      'Answered with help · 2 learning goals',
      'Explained by the tutor · 1 learning goal',
    ].join('\n'),
  );
});

it('preserves empty, Chinese and numbered outcome summaries', () => {
  expect(outcomeSummary([], false, false)).toBe('');
  expect(outcomeSummary([{ outcome: 'prompted' }], true, false)).toBe(
    '经提示答对 · 1 项学习目标',
  );
  expect(outcomeSummary([{ outcome: 'independent' }], false)).toBe(
    'Answered independently · 1',
  );
});
