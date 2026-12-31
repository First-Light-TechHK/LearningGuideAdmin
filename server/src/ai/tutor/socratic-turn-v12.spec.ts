import { ordinaryReply } from './ordinary-socratic';
import { guidedReply, attemptKey } from './socratic-guidance';
import { teachingDecision, tutorFeedback } from './socratic-feedback';
import { readAnalysis } from './student-response-analysis';
import { questionStep } from './question-cycle';

it.each([
  [
    'The author claims that trade caused the conflict.',
    'What does the author claim?',
    'Which cause have you established?',
  ],
  [
    '作者认为地形影响了城市分布。',
    '请转述作者的观点。',
    '你认为影响城市分布的因素是什么？',
  ],
])(
  'A06 L02 distinguishes a source analysis from personal assent: %s',
  (message, sourceTask, personalTask) => {
    const analysis = readAnalysis(
      {
        stance: 'quotation',
        claim: message,
        intent: 'answer',
        certainty: 'asserted',
        answerForm: 'conclusion_only',
        reasoning: '',
        correctPart: message,
        incorrectPart: '',
        missingPart: '',
        confusionTarget: '',
        claimedCalculation: false,
      },
      message,
    );
    const base = { message, analysis, verdict: 'correct', prompted: false };
    expect(questionStep({ ...base, question: sourceTask }).outcome).toBe(
      'independent',
    );
    expect(
      questionStep({ ...base, question: personalTask }).outcome,
    ).toBeUndefined();
  },
);

it.each([
  ['The current is constant', 'The current is not constant'],
  ['我认为温度会改变', '我认为温度不会改变'],
])(
  'A08 unresolved contradiction requires clarification: %s',
  (prior, message) => {
    const result = guidedReply({
      message,
      zh: /温度/u.test(prior),
      state: { goal: prior, question: 'Why?' },
      knowledge: 'Other explanations exist.',
      raw: JSON.stringify({
        kind: 'correct',
        evidence: message,
        resolved: true,
        explanation: 'Other explanations exist.',
        source: 'Other explanations exist.',
      }),
    });
    expect(result.log.action).toBe('clarify');
    expect(result.log.outcome).toBeUndefined();
    expect(result.state?.firstAttempt).toBeUndefined();
  },
);

const examples = [
  ['两地气候一样', '纬度相同', '如何检验这一判断？'],
  ['样品都是铜', '它们颜色相同', '你打算如何验证？'],
  ['斜率相同', '直线平行', '你会怎样验证这个说法？'],
  [
    'The poem is a lament',
    'its refrain repeats',
    'How could you test this interpretation?',
  ],
  [
    'The current increases',
    'the resistance falls',
    'What would test this claim?',
  ],
  [
    'The witness was present',
    'her name is on the list',
    'What supports your view?',
  ],
];
describe.each(examples)(
  'A01-A10 B01-B06 L01-L02 %s',
  (claim, reasoning, question) => {
    const zh = /[？]/u.test(question);
    const message = claim + (zh ? '，因为' : ' because ') + reasoning;
    const raw = {
      intent: 'answer',
      certainty: 'asserted',
      stance: 'assertion',
      answerForm: 'conceptual_reasoning',
      claim,
      reasoning,
      correctPart: '',
      incorrectPart: '',
      missingPart: '',
      confusionTarget: '',
      claimedCalculation: false,
    };
    const analysis = readAnalysis(raw, message)!;
    const input = { message, zh, analysis };
    const grade = zh ? '是对的' : 'right about';
    it('S01 leaves a knowledge request open', () => {
      expect(teachingDecision({ message: question, zh }).state).toBe('S01');
      expect(tutorFeedback({ message: question, zh })).toBe('');
    });
    it('S02 actually requests a basis rather than an unrelated observation', () => {
      const result = ordinaryReply(
        {
          message: claim,
          zh,
          knowledge: reasoning,
          raw: JSON.stringify({
            kind: 'ask',
            analysis: { ...raw, answerForm: 'conclusion_only', reasoning: '' },
            disclosure: 'safe',
            question: zh
              ? '哪些事情容易被忽略？'
              : 'What would be easy to overlook?',
          }),
        },
        {},
      );
      expect(result.state?.question).toMatch(
        /依据|理由|根据|evidence|reason|support/iu,
      );
      expect(result.state?.firstAttempt).toBeUndefined();
    });
    it('S03 separates the reason from the claim', () => {
      expect(tutorFeedback(input)).toContain(reasoning);
      expect(
        tutorFeedback({ ...input, previousFeedback: tutorFeedback(input) }),
      ).toBe('');
    });
    it('S04 verifies only the positive part and omits duplicated feedback', () => {
      const partial = {
        ...input,
        analysis: { ...analysis, correctPart: reasoning, incorrectPart: claim },
        verdict: 'partial',
      };
      expect(tutorFeedback(partial)).toContain(grade);
      expect(
        tutorFeedback({ ...partial, question: reasoning + ' — ' + question }),
      ).toBe('');
    });
    it('S05 never credits the negative span embedded in a larger positive one', () => {
      for (const [correctPart, incorrectPart] of [
        [message, claim],
        [claim, message],
      ]) {
        expect(
          tutorFeedback({
            ...input,
            verdict: 'partial',
            analysis: { ...analysis, correctPart, incorrectPart },
          }),
        ).not.toContain(grade);
      }
    });
    it('S06 blocks unowned conclusions despite a correct flag', () => {
      for (const stance of ['quotation', 'hypothesis', 'denial']) {
        const result = ordinaryReply(
          {
            message: claim,
            zh,
            knowledge: reasoning,
            raw: JSON.stringify({
              kind: 'correct',
              resolved: true,
              analysis: {
                ...raw,
                stance,
                answerForm: 'conclusion_only',
                reasoning: '',
              },
              evidence: claim,
              explanation: reasoning,
              source: reasoning,
            }),
          },
          {},
        );
        expect(result.log.outcome).toBeUndefined();
        expect(result.state?.question).toBeTruthy();
        expect(result.text).not.toContain(grade);
      }
    });
    it('S07 steps down only after a real hint', () => {
      for (const prompted of [false, true]) {
        expect(
          teachingDecision({
            ...input,
            prompted,
            analysis: { ...analysis, intent: 'request_hint' },
          }).level,
        ).toBe(prompted ? 'L3' : 'L2');
      }
    });
    it('S08 prioritises a correction even if the new result is correct', () => {
      const corrected = {
        ...input,
        prior: reasoning,
        analysis: { ...analysis, stance: 'correction' },
        verdict: 'correct',
      };
      expect(teachingDecision(corrected).state).toBe('S08');
      expect(tutorFeedback(corrected)).toContain(claim);
    });
    it('S09 allows the explained step to support a new question', () => {
      const explanation = (zh ? '关键是' : 'The key is ') + reasoning + '.';
      const turn = guidedReply({
        message,
        zh,
        knowledge: explanation,
        state: { goal: claim, question: zh ? '理由是什么？' : 'Why?' },
        raw: JSON.stringify({
          kind: 'correct',
          analysis: raw,
          evidence: reasoning,
          source: explanation,
          explanation,
          question,
          resolved: false,
        }),
      });
      expect(turn.log.action).toBe('advance');
      expect(turn.text).toContain(explanation);
      expect(turn.state?.question).toBe(question);
    });
    it('S10 closes a supported answer', () => {
      const turn = guidedReply({
        message,
        zh,
        knowledge: message,
        raw: JSON.stringify({
          kind: 'correct',
          analysis: raw,
          evidence: reasoning,
          source: message,
          explanation: message,
          resolved: true,
        }),
      });
      expect(turn.log.outcome).toBe('independent');
      expect(turn.state).toBeUndefined();
    });

    it('D01 D06 preserves independence across an evidence request', () => {
      const state = {
        goal: claim,
        question: zh ? '你有什么看法？' : 'What is your view?',
      };
      const first = ordinaryReply(
        {
          message,
          zh,
          knowledge: message,
          state,
          raw: JSON.stringify({
            kind: 'incorrect',
            question,
            analysis: raw,
            questionPurpose: 'evidence',
            disclosure: 'safe',
          }),
        },
        {},
      );
      expect(first.state?.firstAttempt).toBeUndefined();
      expect(first.state?.clarification).toBe(attemptKey(message));
      const end = ordinaryReply(
        {
          message,
          zh,
          knowledge: message,
          state: first.state,
          history: [{ role: 'user', content: message }],
          raw: JSON.stringify({
            kind: 'correct',
            resolved: true,
            explanation: message,
            source: message,
            analysis: raw,
            evidence: reasoning,
          }),
        },
        {},
      );
      expect(end.log.outcome).toBe('independent');
    });
    it('L02 requires a reason even after a repeated assertion or paraphrase', () => {
      const conclusion = {
        ...analysis,
        answerForm: 'conclusion_only',
        claim,
        correctPart: claim,
        reasoning: '',
      };
      for (const firstAttempt of [
        claim,
        (zh ? '我觉得' : 'I believe ') + claim,
      ]) {
        const step = questionStep({
          message: claim,
          verdict: 'correct',
          firstAttempt,
          priorReasoning: firstAttempt === claim ? undefined : false,
          analysis: conclusion,
          prompted: false,
          question: zh ? '请说明理由' : 'Explain your reasoning',
        });
        expect(step.outcome).toBeUndefined();
      }
    });
    it('D03 combines an earlier reason with a later result', () => {
      const conclusion = {
        ...analysis,
        answerForm: 'conclusion_only',
        claim,
        correctPart: claim,
        reasoning: '',
      };
      const step = questionStep({
        message: claim,
        verdict: 'correct',
        firstAttempt: message,
        analysis: conclusion,
        prompted: false,
        question: zh ? '请说明理由' : 'Explain your reasoning',
      });
      expect(step.outcome).toBe('independent');
    });
    it('D06 never promotes an unsupported quotation carried across a turn', () => {
      const conclusion = {
        ...analysis,
        answerForm: 'conclusion_only',
        claim,
        correctPart: claim,
        reasoning: '',
      };
      const step = questionStep({
        message: claim,
        verdict: 'correct',
        firstAttempt: (zh ? '有人说' : 'Someone said ') + message,
        analysis: conclusion,
        prompted: false,
        question: zh ? '请说明理由' : 'Explain your reasoning',
      });
      expect(step.outcome).toBeUndefined();
    });
    it('B05 does not repeat a reflection template for new reasoning', () => {
      const previousFeedback = zh
        ? '你的判断依据是“较早的推断”。'
        : 'You based your judgement on “a previous assumption”.';
      const reply = tutorFeedback({ ...input, previousFeedback });
      expect(reply).not.toContain(previousFeedback.split('“')[0]);
    });
  },
);
