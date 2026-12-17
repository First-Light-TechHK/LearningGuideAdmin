import { validateSync } from 'class-validator';
import { learnerIntents } from './tutor/question-cycle';
import { ApplicationAssessmentDto } from './dto/application-assessment.dto';
import { Logger, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Server } from 'node:http';
import request from 'supertest';
import { AllExceptionsFilter } from '../common/filters/all-exceptions.filter';
import {
  APPLICATION_FEEDBACK_SCHEMA,
  APPLICATION_DIMENSION_SCHEMA,
  APPLICATION_REPORT_SCHEMA,
} from '../contracts/application-assessment';
import { DEFAULT_MAIN_PROMPT, DEFAULT_PROMPTS } from './prompt-defaults';
import {
  LlmTimeoutError,
  type LlmStructuredOptions,
  type LlmStructuredResult,
} from './providers/llm-provider.interface';
import {
  OpenRouterHttpError,
  OpenRouterProvider,
  OpenRouterTransportError,
} from './providers/openrouter.provider';
import { ApplicationAssessmentService } from './application-assessment.service';
import { ApplicationAssessmentController } from './application-assessment.controller';
import { applicationReference } from './application-reference';
import type {
  KnowledgeClient,
  KnowledgeRelease,
} from '../ks/contract/knowledge-client';
import type { AiConfigService } from './ai-config.service';
import type { ProviderRegistry } from './providers/provider.registry';
import type { RateLimitService } from './rate-limit.service';
import { loadTutorRelease } from './tutor/course-context';

const question = 'What is the mixed equilibrium?';
const release: KnowledgeRelease = {
  id: 'live',
  courseId: 'course',
  versionTag: 'v1',
  pages: [
    {
      title: 'Application Q&A',
      contentMd: `**Q1: ${question}**\n\nA1: Original $x=\\frac{2}{3}$.`,
    },
  ],
};
const feedback = {
  schemaVersion: 'application_feedback.v2',
  overallBand: 'developing',
  whatYouDidWell: ['A variable is defined.'],
  areasToImprove: ['Explain the model.'],
  needsReview: false,
  reviewReason: null,
};

function setup(
  output = JSON.stringify(feedback),
  systemPrompt = DEFAULT_PROMPTS.ASSESSMENT.systemPrompt,
  model = 'fixture',
  basePrompt = 'Course baseline',
) {
  const course = {
    id: 'course',
    externalId: 'modeling-life',
    currentReleaseId: 'live',
    aiTutorOnline: true,
  };
  const knowledge = {
    getCourseByExternalId: jest.fn().mockResolvedValue(course),
    resolveLearnerTutor: jest.fn().mockResolvedValue(course),
    getRelease: jest.fn().mockResolvedValue(release),
  };
  const configs = {
    resolveTutorRun: jest.fn().mockResolvedValue({
      runtime: {
        provider: 'fixture',
        model,
        apiKey: 'test',
        baseUrl: 'https://provider.example.test',
      },
      prompts: { systemPrompt },
      dialoguePrompts: {
        basePrompt,
        modePrompt: 'Course Socratic template',
      },
    }),
  };
  const completeStructured = jest
    .fn<Promise<LlmStructuredResult>, [LlmStructuredOptions]>()
    .mockResolvedValue({ content: output, finishReason: 'stop' });
  const providers = { get: jest.fn().mockReturnValue({ completeStructured }) };
  const limits = { assertAllowed: jest.fn().mockResolvedValue(undefined) };
  const service = new ApplicationAssessmentService(
    knowledge as unknown as KnowledgeClient,
    configs as unknown as AiConfigService,
    providers as unknown as ProviderRegistry,
    limits as unknown as RateLimitService,
  );
  return { service, knowledge, configs, completeStructured, limits };
}
const input = {
  externalCourseId: 'modeling-life',
  question,
  answer: 'My original answer',
  locale: 'en-GB' as const,
  userId: 'user',
  evaluationId: 'evaluation',
};

describe('application reference selection', () => {
  it('selects the reference by question ID when prompts are identical', async () => {
    const { service, knowledge } = setup();
    Object.assign(knowledge, {
      getPublishedApplication: jest.fn().mockResolvedValue({
        scenario: question,
        referenceAnswer: 'First answer',
        questions: [
          { id: 'first', question, referenceAnswer: 'First answer' },
          { id: 'second', question, referenceAnswer: 'Second answer' },
        ],
      }),
    });
    const ref = { source: 'commerce' as const, key: 'catalogue' };
    const args = {
      ...input,
      courseVersionId: 'v1',
      lessonId: 'lesson',
      contentLanguage: 'en-GB',
      attempt: 0,
      attemptId: 'prep',
      accepted: [],
    };
    const first = await service.step(
      { ...args, applicationQuestionId: 'first' },
      undefined,
      ref,
    );
    const second = await service.step(
      { ...args, applicationQuestionId: 'second' },
      undefined,
      ref,
    );
    expect(first).toMatchObject({
      referenceAnswer: { contentMarkdown: 'First answer' },
    });
    expect(second).toMatchObject({
      referenceAnswer: { contentMarkdown: 'Second answer' },
    });
    await expect(
      service.step(
        { ...args, applicationQuestionId: 'missing' },
        undefined,
        ref,
      ),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('R01–R06 replays the reported bilingual assessment without diagnosing a quoted condition', async () => {
    const { service, knowledge, completeStructured, limits } = setup();
    const condition =
      'If a hawk competes with another hawk for food, its survival rate decreases by a factor of 3 when it fights and loses and increases by 2 if it wins. It has a 50% chance of winning. If it competes with a dove, it always increases its survival rate by 2 , since the dove doesn’t fight.';
    const scenario = [
      'Suppose an animal population has two genotypes: black hawks and white doves.  They continually compete for the same food source.',
      'Hawks always fight when they meet other birds. Doves never fight. They either let hawks eat all the food or share the food with another dove.',
      condition +
        ' A dove’s survival rate is unchanged if it meets a hawk. If it meets another dove, the food would increase its survival rate by the same value of 2, but it shares the food equally with the other dove.',
      '',
      'What mixed population of hawks and doves will be a stable equilibrium?',
    ].join('\r\n');
    const referenceAnswer = [
      'Mathematically, this sounds like a problem to find the equilibrium points of a differential equation with two variables. And specifically in biology this seems like a straightforward ecological system without any constraints on upper or lower limits where two genotypes interact. That calls for a game theoretic approach and the place to start is the payoff matrix for the hawk and dove encounters.',
      'Let’s start with the Hawks. When a Hawk meets a Hawk, then 50% of the time the first hawk wins (+2), and 50% of the time it loses (-3). So expected payoff = (0.5 * 2) + (0.5*-3) = -0.5. If a Hawk meets a Dove, then that’s always +2, so payoff is +2. If a Dove meets a Hawk, it never competes for food, so there is no impact on survival, and payoff is 0. If a Dove meets another Dove, then the food (+2) is shared, so payoff is (0.5 * 2) = 1.',
      'If one genotype’s proportion of the population is ¼, then the other genotype’s proportion is 1 – ¼, i.e. ¾.',
      'Assume again that X is the proportion of Hawks in a population.',
    ].join('\r\n');
    const source = jest.fn().mockResolvedValue({ scenario, referenceAnswer });
    Object.assign(knowledge, { getPublishedApplication: source });
    const course = { source: 'commerce' as const, key: 'catalogue' };
    const args = {
      ...input,
      releaseId: release.id,
      courseVersionId: 'v1',
      lessonId: 'lesson',
      contentLanguage: 'en-GB',
      locale: 'zh-CN' as const,
      dialogueVersion: 'socratic.v2' as const,
      teachingVersion: 'teaching.v1' as const,
      discipline: 'Science' as const,
      question: scenario,
      answer: '我认为30%是老鹰，70%是鸽子',
    };
    const firstAttempt = '我是根据 ' + condition + ' 来确定的';
    for (const stance of ['quotation', 'none']) {
      const intent = stance === 'quotation' ? 'partial_answer' : 'unknown';
      completeStructured.mockResolvedValueOnce({
        finishReason: 'stop',
        content: JSON.stringify({
          intent,
          verdict: stance === 'quotation' ? 'partial' : 'insufficient',
          additionalGoal: '',
          additionalQuote: '',
          remainingQuestion: '',
          hint: '',
          prerequisite: 'no',
          resolved: 'no',
          learnerQuote: '',
          match: 'none',
          depth: 'low',
          relation: 'none',
          evidence: '',
          analysis: {
            intent,
            answerForm:
              stance === 'quotation' ? 'mixed_response' : 'no_attempt',
            stance,
            certainty: 'unclear',
            claim: '',
            reasoning: '',
            correctPart: '',
            incorrectPart: '',
            missingPart: 'method',
            confusionTarget: '',
            claimedCalculation: false,
          },
        }),
      });
    }
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    try {
      const opening = await service.tutor({ ...args, message: '' }, course);
      expect(limits.assertAllowed).toHaveBeenCalledWith(
        expect.any(String),
        'assessment-tutor',
        'user',
        false,
      );
      expect(opening.text).toMatch(
        /判断依据.*相遇.*平均适应度.*平衡比例.*稳定。\n\n你是根据题目中的哪个条件确定这个比例的？$/u,
      );
      expect(opening.state?.question).toBe(
        '你是根据题目中的哪个条件确定这个比例的？',
      );
      expect(opening.state?.session?.recap).toBeUndefined();
      expect(opening.state?.prompted).toBe(false);
      expect(opening.text.match(/？/gu)).toHaveLength(1);
      expect(completeStructured).not.toHaveBeenCalled();
      const hint = await service.tutor(
        { ...args, state: opening.state, message: firstAttempt },
        course,
      );
      expect(hint.text).toMatch(/鹰.*50%.*事件？$/u);
      expect(hint.text).not.toMatch(/期望|占比|[−-]0\.5/u);
      expect(hint.state).toMatchObject({
        key: 'basis',
        firstAttempt,
        prompted: true,
        completed: [],
      });
      expect(hint.state?.session?.card).toBeUndefined();
      const reply = await service.tutor(
        { ...args, state: hint.state, message: '我不知道' },
        course,
      );
      expect(reply.text).toMatch(/两只鹰.*50%.*获胜.*种群/u);
      expect(reply.state?.question).toContain('生存率会增加多少');
      expect(reply.text.match(/[?？]/gu)).toHaveLength(1);
      expect(reply.text).not.toMatch(/暂时无法|R\d|0\.5|平衡|2\/3/u);
      expect(reply.state).toMatchObject({
        key: 'task',
        prompted: false,
        progress: [],
        completed: [{ key: 'basis', outcome: 'explained' }],
      });
      expect(reply.text.endsWith(reply.state!.question)).toBe(true);
      expect(completeStructured).toHaveBeenCalledTimes(2);
      expect(completeStructured.mock.calls[0][0].schema).toMatchObject({
        properties: { analysis: { type: 'object' } },
      });
      expect(source).toHaveBeenCalledWith('catalogue', 'v1', 'lesson', 'en-GB');
      const lines = log.mock.calls.map(([line]) => String(line)).join('\n');
      expect(lines).toContain('"matchSkipped":"quoted_condition"');
      expect(lines).toContain('"candidateEvidenceIds":[');
      expect(lines).toContain('"evidenceIds":["R5"]');
      expect(lines).toContain('"explanationMode":"computed"');
      expect(lines).not.toMatch(
        /我认为|我不知道|我是根据|first hawk wins|matchedCardId/u,
      );
    } finally {
      log.mockRestore();
    }
  });

  it('pins the published lesson and ignores the conflicting KS answer and plan', async () => {
    const { service, knowledge, completeStructured } = setup();
    const source = jest.fn().mockResolvedValue({
      scenario: question,
      referenceAnswer: 'Course version answer',
      assessmentCriteria: 'Explain the model\nCheck the result',
    });
    Object.assign(knowledge, { getPublishedApplication: source });
    const ref = { source: 'commerce' as const, key: 'catalogue' };
    const args = {
      ...input,
      releaseId: release.id,
      courseVersionId: 'v1',
      lessonId: 'lesson',
      contentLanguage: 'en-GB',
      attempt: 0,
      attemptId: 'prep',
      accepted: [],
    };
    const prepared = await service.step(args, undefined, ref);
    expect(prepared).toMatchObject({
      referenceAnswer: { contentMarkdown: 'Course version answer' },
      dimensions: [{ key: 'c1' }, { key: 'c2' }],
    });
    expect(source).toHaveBeenCalledWith('catalogue', 'v1', 'lesson', 'en-GB');
    expect(completeStructured).not.toHaveBeenCalled();
    await expect(
      service.step({ ...args, question: 'different' }, undefined, ref),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      service.step(args, undefined, { source: 'legacy', key: 'catalogue' }),
    ).rejects.toMatchObject({ status: 409 });
    const result = await service.evaluate(args, undefined, ref);
    expect(result.referenceAnswer.contentMarkdown).toBe(
      'Course version answer',
    );
    expect(
      completeStructured.mock.calls[0][0].messages[1].content,
    ).not.toContain('Original $x');
    expect(
      await service.step({
        ...args,
        courseVersionId: undefined,
        lessonId: undefined,
      }),
    ).toMatchObject({
      referenceAnswer: {
        contentMarkdown: expect.stringContaining('Original') as string,
      },
    });
    const same = await service.step(
      { ...args, courseVersionId: 'next' },
      undefined,
      ref,
    );
    expect('bindingId' in same && same.bindingId).toBe(result.bindingId);
    source.mockResolvedValue({
      scenario: question,
      referenceAnswer: 'Revised',
    });
    const revised = await service.step(
      { ...args, courseVersionId: 'next' },
      undefined,
      ref,
    );
    expect('bindingId' in revised && revised.bindingId).not.toBe(
      result.bindingId,
    );
    await expect(
      service.tutor(
        {
          ...args,
          courseVersionId: 'next',
          bindingId: result.bindingId,
          message: '',
        },
        ref,
      ),
    ).rejects.toMatchObject({ status: 409 });
    source.mockResolvedValue(null);
    await expect(service.step(args, undefined, ref)).rejects.toMatchObject({
      status: 409,
    });
  });

  it('allows a verified course-only assessment without a KS release, but respects AI off', async () => {
    const { service, knowledge } = setup();
    const ref = { source: 'commerce' as const, key: 'catalogue' };
    const course = {
      id: release.courseId,
      aiTutorOnline: true,
      currentReleaseId: null,
    };
    knowledge.resolveLearnerTutor.mockResolvedValue(course);
    Object.assign(knowledge, {
      getPublishedApplication: jest.fn().mockResolvedValue({
        scenario: question,
        referenceAnswer: 'Published answer',
      }),
    });
    const args = {
      ...input,
      discipline: 'Science' as const,
      lessonId: 'lesson',
      courseVersionId: 'v1',
      contentLanguage: 'en-GB',
      attempt: 0,
      attemptId: 'a',
      accepted: [],
    };
    expect(await service.step(args, undefined, ref)).toMatchObject({
      releaseId: null,
      dimensions: [{ key: 'd1' }, { key: 'd2' }, { key: 'd3' }, { key: 'd4' }],
    });
    knowledge.resolveLearnerTutor.mockResolvedValue({
      ...course,
      currentReleaseId: release.id,
    });
    const result = await service.evaluate(
      { ...args, releaseId: null },
      undefined,
      ref,
    );
    expect(result.releaseId).toBeNull();
    const reply = await service.tutor(
      {
        ...args,
        releaseId: null,
        bindingId: result.bindingId,
        answer: '50%',
        discipline: 'Science',
        teachingVersion: 'teaching.v1',
        message: '',
      },
      ref,
    );
    expect(reply.state?.key).toBe('basis');
    expect(knowledge.getRelease).not.toHaveBeenCalled();
    knowledge.resolveLearnerTutor.mockResolvedValue({
      ...course,
      aiTutorOnline: false,
    });
    await expect(service.step(args, undefined, ref)).rejects.toMatchObject({
      status: 403,
    });
  });

  it.each([
    ['google/gemini-3.5-flash', 4096, { effort: 'minimal' }],
    ['deepseek/deepseek-v4.1-flash', 4096, { effort: 'low' }],
    ['deepseek/deepseek-r1-0528', 8192, undefined],
    ['openai/gpt-4o-mini', 2048, undefined],
    ['anthropic/claude-haiku-5.5', 4096, { effort: 'low' }],
    ['qwen/qwen3.6-flash', 4096, { enabled: false }],
    ['google/gemma-4-31b-it', 2048, { enabled: false }],
    ['nvidia/nemotron-3-super-120b-a12b', 4096, { effort: 'low' }],
    ['unknown/model', 2048, undefined],
  ] as const)(
    'sends the Socratic settings for %s in the structured Tutor request',
    async (model, limit, reasoning) => {
      const { service, completeStructured } = setup(
        undefined,
        undefined,
        model,
      );
      const provider = new OpenRouterProvider();
      completeStructured.mockImplementation((opts) =>
        provider.completeStructured(opts),
      );
      const fetchMock = jest.spyOn(globalThis, 'fetch').mockImplementation(() =>
        Promise.resolve(
          Response.json({
            choices: [{ finish_reason: 'length', message: { content: '' } }],
          }),
        ),
      );
      const log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
      try {
        await service.tutor({
          ...input,
          releaseId: release.id,
          message: 'I used the stated rate.',
          state: {
            key: 'basis',
            question: 'Why?',
            prompted: false,
            completed: [],
            returns: [],
          },
        });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const body = fetchMock.mock.calls[0][1]?.body;
        if (typeof body !== 'string') throw new Error('Expected JSON');
        const sent = JSON.parse(body) as Record<string, unknown>;
        expect(sent).toMatchObject({
          model,
          max_tokens: limit,
          response_format: { json_schema: { strict: true } },
        });
        expect(sent.reasoning).toEqual(reasoning);
        expect(sent.temperature).toBe(
          model === 'anthropic/claude-haiku-5.5' ? undefined : 0.55,
        );
        expect(log).toHaveBeenCalledWith(
          expect.stringContaining('"limit":' + limit),
        );
      } finally {
        fetchMock.mockRestore();
        log.mockRestore();
      }
    },
  );

  it.each([
    ['length', 'truncated'],
    [null, 'missing_finish_reason'],
    ['other', 'unexpected_finish_reason'],
  ] as const)(
    'classifies a structured tutor ending of %s without exposing the raw response',
    async (finishReason, reason) => {
      const { service, completeStructured } = setup();
      completeStructured.mockResolvedValue({
        finishReason,
        content: 'private provider response',
        usage: { outputTokens: 20 },
      });
      const spy = jest
        .spyOn(Logger.prototype, 'log')
        .mockImplementation(() => undefined);
      try {
        const reply = await service.tutor({
          ...input,
          releaseId: release.id,
          message: 'I used the stated rate.',
          state: {
            key: 'basis',
            question: 'Where did the proportion come from?',
            prompted: true,
            completed: [],
            returns: [],
          },
        });
        const trace = JSON.stringify(spy.mock.calls);
        expect(trace).toContain(reason);
        expect(trace).toContain('outputTokens');
        expect(trace).not.toContain('private provider response');
        expect(reply.state).toMatchObject({
          key: 'basis',
          recovery: 1,
          completed: [],
        });
        if (finishReason === 'length')
          expect(completeStructured).toHaveBeenCalledTimes(1);
      } finally {
        spy.mockRestore();
      }
    },
  );

  it('W01 W02 accepts semantic help in the existing judgement with no classifier call', async () => {
    const { service, completeStructured } = setup();
    completeStructured.mockResolvedValueOnce({
      finishReason: 'stop',
      content: JSON.stringify({
        verdict: 'insufficient',
        intent: 'confusion',
        additionalGoal: '',
        additionalQuote: '',
        hint: 'Which quantity describes the whole group?',
        prerequisite: 'no',
        resolved: 'no',
        learnerQuote: '',
      }),
    });
    const reply = await service.tutor({
      ...input,
      releaseId: release.id,
      dialogueVersion: 'socratic.v2',
      teachingVersion: 'teaching.v1',
      message: 'The jump to fractions has lost me.',
      state: {
        key: 'basis',
        question: 'How did you obtain that fraction?',
        prompted: false,
        completed: [],
        returns: [],
      },
    });
    expect(completeStructured).toHaveBeenCalledTimes(1);
    const schema = completeStructured.mock.calls[0][0].schema;
    expect(schema).toMatchObject({
      properties: {
        intent: { enum: learnerIntents },
        verdict: { enum: ['correct', 'incorrect', 'partial', 'insufficient'] },
      },
    });
    expect(reply.state?.prompted).toBe(true);
    expect(reply.text).toContain('Which quantity describes the whole group?');
    expect(reply.text).not.toMatch(/incorrect|wrong/i);
  });

  it('keeps a single tutor turn through two invalid verdicts', async () => {
    const { service, configs, completeStructured } = setup();
    const args = {
      ...input,
      releaseId: release.id,
      answer: '50%, 50%',
      message: 'hint',
      state: {
        question: 'How did you reach that conclusion?',
        key: 'basis',
        prompted: false,
        completed: [],
        returns: [],
      },
    };
    completeStructured
      .mockResolvedValueOnce({ finishReason: 'stop', content: '{' })
      .mockResolvedValueOnce({ finishReason: 'stop', content: '{}' });
    const reply = await service.tutor(args);
    expect(completeStructured).toHaveBeenCalledTimes(2);
    expect(reply.state).toMatchObject({ prompted: true, completed: [] });
    expect(configs.resolveTutorRun).toHaveBeenCalledTimes(1);
    expect(configs.resolveTutorRun).toHaveBeenCalledWith(
      expect.any(String),
      release.id,
      'SOCRATIC',
    );
    const rules = completeStructured.mock.calls[0][0].messages[0].content;
    expect(rules).toContain('Course baseline');
    expect(rules).toContain('Course Socratic template');
    expect(rules).toContain('Combine firstAttempt');
  });

  it.each([
    ['invalid_verdict', { verdict: 'insufficient' }],
    ['missing_explanation', { explanation: '  ' }],
    ['invalid_evidence_ids', { evidenceIds: ['R999'] }],
    ['unsafe_explanation', { explanation: 'The student needs a better hint.' }],
    ['invalid_json', null],
  ] as const)(
    'keeps the pending turn after repeated %s',
    async (issue, change) => {
      const { service, completeStructured } = setup();
      const state = {
        key: 'basis',
        question: 'What supports your conclusion?',
        prompted: true,
        firstAttempt: '50%',
        hint: 'Which event is described?',
        completed: [],
        returns: [],
      };
      const content = change
        ? JSON.stringify({
            verdict: 'partial',
            explanation: 'Unverified text.',
            evidenceIds: ['R1'],
            hint: 'private hint',
            prerequisite: 'no',
            resolved: 'no',
            learnerQuote: '',
            ...change,
          })
        : '{';
      completeStructured.mockResolvedValue({ finishReason: 'stop', content });
      const reply = await service.tutor({
        ...input,
        releaseId: release.id,
        locale: 'zh-CN',
        teachingVersion: 'teaching.v1',
        message: '我认为和概率有关',
        state,
      });
      expect(reply.status).toBe('active');
      expect(reply.state).toEqual({ ...state, recovery: 1 });
      expect(reply.text).toContain('这一步还没核实');
      expect(reply.text).not.toMatch(/private|Unverified|student|Original/);
      expect(completeStructured).toHaveBeenCalledTimes(2);
      expect(completeStructured.mock.calls[0][0].schema).toMatchObject({
        properties: { verdict: { enum: ['correct', 'incorrect', 'partial'] } },
      });
      if (issue === 'missing_explanation')
        expect(
          completeStructured.mock.calls[1][0].messages[0].content,
        ).toContain('A hint was already given');
    },
  );

  it('bypasses judgement after explicit help and preserves the explanation on a question outage', async () => {
    const { service, completeStructured, configs, knowledge } = setup();
    knowledge.getRelease.mockResolvedValue({
      ...release,
      pages: [
        {
          title: 'Application Q&A',
          contentMd: `Q1: ${question}\nA1: Justify a mixed equilibrium by comparing fitness.`,
        },
      ],
    });
    const args = {
      ...input,
      releaseId: release.id,
      discipline: 'Science' as const,
      teachingVersion: 'teaching.v1' as const,
      answer: '50%',
    };
    const result = (values: Record<string, unknown>) => ({
      finishReason: 'stop' as const,
      content: JSON.stringify({
        verdict: 'partial',
        hint: 'Which condition led you there?',
        explanation: '',
        prerequisite: 'no',
        resolved: 'no',
        learnerQuote: '',
        ...values,
      }),
    });
    completeStructured.mockResolvedValueOnce(
      result({ verdict: 'correct', learnerQuote: '50%', resolved: 'yes' }),
    );
    const first = await service.tutor({
      ...args,
      message: '50%',
      state: {
        key: 'basis',
        question: 'Why?',
        prompted: false,
        completed: [],
        returns: [],
      },
    });
    expect(first.state).toMatchObject({
      key: 'basis',
      prompted: true,
      firstAttempt: '50%',
      completed: [],
    });
    expect(first.text).toBe('Which condition led you there?');
    const explanation =
      'A percentage alone gives no justification for equilibrium.';
    completeStructured
      .mockResolvedValueOnce(result({ explanation, evidenceIds: ['R1'] }))
      .mockRejectedValueOnce(new OpenRouterHttpError(429, 'private detail'));
    const deltas: string[] = [];
    const next = await service.tutor(
      { ...args, message: 'hint', state: first.state },
      undefined,
      (s) => deltas.push(s),
    );
    expect(completeStructured).toHaveBeenCalledTimes(3);
    expect(completeStructured.mock.calls[1][0].schema).toMatchObject({
      required: ['explanation', 'evidenceIds'],
    });
    expect(configs.resolveTutorRun).toHaveBeenCalledTimes(2);
    expect(deltas).toEqual([explanation + '\n\n']);
    expect(next.text).toMatch(/\?$/);
    expect(next.text).not.toMatch(/private detail|Unsupported claim/);
    expect(next.state).toMatchObject({
      key: 'task',
      prompted: false,
      completed: [{ key: 'basis', outcome: 'explained' }],
    });
    expect(next).not.toHaveProperty('decision');
  });

  it.each([true, false])(
    'repairs an invalid evidence ID within two calls and recovers on failure (repaired=%s)',
    async (repaired) => {
      const { service, completeStructured, knowledge } = setup(
        undefined,
        undefined,
        undefined,
        DEFAULT_MAIN_PROMPT,
      );
      const reference = 'The phenotype depends on genotype and environment.';
      knowledge.getRelease.mockResolvedValue({
        ...release,
        pages: [
          {
            title: 'Application Q&A',
            contentMd:
              'Q1: ' +
              question +
              '\nA1: ' +
              reference +
              ' Therefore the final result is 42.',
          },
        ],
      });
      const explanation = '表型取决于基因型和环境。';
      const result = (ok: boolean) => ({
        finishReason: 'stop',
        content: JSON.stringify({
          explanation: ok ? explanation + '你能举例吗？' : 'Unverified text.',
          evidenceIds: [ok ? 'R1' : 'R2'],
        }),
      });
      completeStructured
        .mockResolvedValueOnce(result(false))
        .mockResolvedValueOnce(result(repaired));
      const deltas: string[] = [];
      const reply = await service.tutor(
        {
          ...input,
          releaseId: release.id,
          locale: 'zh-CN',
          teachingVersion: 'teaching.v1',
          message: '不知道',
          state: {
            key: 'task',
            question: '表型由什么决定？',
            firstAttempt: '我只考虑了基因型',
            hint: '环境对表型有什么影响？',
            prompted: true,
            recovery: 3,
            completed: [],
            returns: [],
          },
        },
        undefined,
        (text) => deltas.push(text),
      );
      expect(completeStructured).toHaveBeenCalledTimes(2);
      const [first, second] = completeStructured.mock.calls.map(
        ([options]) => options,
      );
      expect(first.messages[0].content).toContain('## 1. SCOPE');
      expect(first.messages[0].content).toContain('## 4. DISCLOSURE');
      expect(first.messages[0].content).not.toMatch(
        /Socratic template|Ask one open question|## 5\. LANGUAGE|## 7\. CITATION FORMAT/,
      );
      expect(first.messages[1].content).not.toContain('42');
      expect(JSON.parse(first.messages[1].content)).toMatchObject({
        original: input.answer,
        firstAttempt: '我只考虑了基因型',
        hint: '环境对表型有什么影响？',
        student: '不知道',
      });
      expect(first.schema).toMatchObject({
        properties: { evidenceIds: { type: 'array', items: { enum: ['R1'] } } },
      });
      expect(second.messages[0].content).toContain('Use only IDs');
      if (!repaired) {
        expect(reply.text).toContain('暂时无法核实译文');
        expect(reply.text).not.toContain(reference);
        expect(reply.state).toMatchObject({
          key: 'task',
          completed: [],
          recovery: 3,
        });
        expect(deltas).toHaveLength(0);
        expect(reply.presentationOnly).toBe(true);
        return;
      }
      expect(reply.text).toContain(explanation);
      expect(reply.text).not.toMatch(/Unverified|R1|R2|42|举例/);
      expect(deltas).toHaveLength(1);
      expect(reply.text.startsWith(deltas[0])).toBe(true);
      expect(reply.state?.completed).toContainEqual({
        key: 'task',
        outcome: 'explained',
      });
      expect(reply.state).not.toHaveProperty('recovery');
    },
  );

  it('publishes only the checked explanation before generating the next question', async () => {
    const { service, completeStructured, knowledge } = setup();
    knowledge.getRelease.mockResolvedValue({
      ...release,
      pages: [
        {
          title: 'Application Q&A',
          contentMd:
            'Q1: ' +
            question +
            '\nA1: A population share is the fraction of the whole group.',
        },
      ],
    });
    const parts: string[] = [];
    const explanation = 'A population share describes the whole group.';
    completeStructured
      .mockResolvedValueOnce({
        finishReason: 'stop',
        content: JSON.stringify({
          verdict: 'partial',
          explanation,
          evidenceIds: ['R1'],
          hint: 'private unused hint',
          prerequisite: 'no',
        }),
      })
      .mockImplementationOnce(() => {
        const question = parts.length ? 'What would you compare?' : 'Too late?';
        return Promise.resolve({
          finishReason: 'stop',
          content: JSON.stringify({ question }),
        });
      });
    const reply = await service.tutor(
      {
        ...input,
        releaseId: release.id,
        message: 'Still stuck',
        state: {
          question: 'Why?',
          key: 'basis',
          prompted: true,
          completed: [],
          returns: [],
        },
      },
      undefined,
      (text) => parts.push(text),
    );
    expect(parts).toEqual([explanation + '\n\n']);
    expect(reply.text).toBe(parts[0] + 'What would you compare?');
  });

  it('does not accept truncated rows or retry filtered output', async () => {
    const { service, completeStructured } = setup();
    const args = {
      ...input,
      attemptId: 'attempt',
      attempt: 1,
      accepted: [],
      releaseId: release.id,
    };
    completeStructured
      .mockResolvedValueOnce({ finishReason: 'length', content: '{' })
      .mockResolvedValueOnce({ finishReason: 'content_filter', content: '' });
    expect(await service.step(args)).toMatchObject({
      errors: ['length'],
      accepted: [],
      stop: false,
    });
    expect(
      await service.step({ ...args, attempt: 2, issues: ['length'] }),
    ).toMatchObject({ accepted: [], stop: true });
    expect(completeStructured).toHaveBeenCalledTimes(2);
  });

  it('keeps an unobserved optional ability separate from task completion in both graders', async () => {
    const { service, knowledge, completeStructured } = setup();
    const names = [
      'Conceptual Understanding',
      'Knowledge Recall',
      'Mathematical Modelling',
      'Mathematical Operations',
    ];
    const criteria = names
      .map((n) => '- [' + n + '] Check the evidence.')
      .join('\n');
    knowledge.getRelease.mockResolvedValue({
      ...release,
      pages: [
        {
          title: 'Application Assessment',
          contentMd:
            'Q1: ' +
            question +
            '\nA1: Compare payoff and fitness of the population.\nC1:\n' +
            criteria,
        },
      ],
    });
    const args = {
      ...input,
      releaseId: release.id,
      answer: 'Fitness changes sign around the mixed equilibrium.',
      teachingVersion: 'teaching.v1' as const,
      feedbackVersion: 'application_feedback.v4' as const,
      discipline: 'Science' as const,
    };
    const dimensions = names.map((name, i) => ({
      key: 'c' + (i + 1),
      name,
      process: i === 1 ? 'unknown' : 'correct',
      result: i === 1 ? 'unknown' : 'correct',
      reason: i === 1 ? 'Recall was not shown.' : 'Your argument is valid.',
      evidence: 'Directional reasoning.',
    }));
    const teaching = {
      answerCondition: 'correct',
      optionalKeys: ['c2'],
      gaps: [],
      demonstrated: [
        { key: 'c1', goal: 'stability', quote: 'Fitness changes sign' },
      ],
    };
    const diagnosis = 'Your argument supports your conclusion.';
    const semantic = {
      analysis: {
        intent: 'explain_reasoning',
        stance: 'assertion',
        certainty: 'asserted',
        answerForm: 'complete_reasoning',
        claim: args.answer,
        reasoning: args.answer,
        claimedCalculation: false,
        correctPart: args.answer,
        incorrectPart: '',
        missingPart: '',
        confusionTarget: '',
      },
      audit: dimensions.map(({ key }, i) => ({
        key,
        resultEvidence: i === 1 ? '' : args.answer,
        processEvidence: i === 1 ? '' : args.answer,
        propagatedFrom: '',
        disclosure: 'safe',
      })),
      summaryDisclosure: 'safe',
    };
    completeStructured.mockResolvedValueOnce({
      finishReason: 'stop',
      content: JSON.stringify({
        ...feedback,
        schemaVersion: args.feedbackVersion,
        ...semantic,
        dimensions,
        diagnosis,
        teaching,
      }),
    });
    const result = await service.evaluate(args);
    expect(result.feedback.overallBand).toBe('strong');
    expect(result.feedback.dimensions?.map((d) => d.name)).toEqual(names);
    expect(result.feedback).not.toHaveProperty('teaching');
    expect(result.feedback).not.toHaveProperty('analysis');
    expect(result.teaching?.answerForm).toBe('complete_reasoning');
    expect(result.teaching?.optionalKeys).toEqual(['c2']);
    const turn = await service.tutor({
      ...args,
      message: '',
      assessment: result.feedback,
      bindingId: result.bindingId,
      teaching: result.teaching,
    });
    expect(turn.status).toBe('completed');
    expect(completeStructured).toHaveBeenCalledTimes(1);
    const batch = {
      ...semantic,
      diagnosis,
      teaching,
      dimensions: Object.fromEntries(dimensions.map((d) => [d.key, d])),
    };
    completeStructured.mockResolvedValueOnce({
      finishReason: 'stop',
      content: JSON.stringify(batch),
    });
    const step = await service.step({
      ...args,
      attempt: 1,
      attemptId: 'step',
      accepted: [],
    });
    expect(step).toMatchObject({
      feedback: { overallBand: 'strong' },
      teaching: result.teaching,
    });
    for (const [call] of completeStructured.mock.calls) {
      expect(call.messages[0].content).toContain('Science only');
      expect(call.messages[0].content).not.toContain('philosophy');
      expect(call.schema).toHaveProperty('properties.teaching');
    }
    completeStructured.mockResolvedValueOnce({
      finishReason: 'stop',
      content: JSON.stringify({
        ...batch,
        teaching: { ...teaching, optionalKeys: [] },
      }),
    });
    expect(
      await service.step({
        ...args,
        attempt: 1,
        attemptId: 'required',
        accepted: [],
      }),
    ).toMatchObject({
      feedback: { overallBand: 'developing' },
      teaching: { answerCondition: 'partially_correct' },
    });
  });

  it.each(['Chinese Humanities', 'European Humanities'] as const)(
    'isolates %s guidance with a custom template',
    async (discipline) => {
      const { service, completeStructured } = setup(
        undefined,
        'Course guidance',
      );
      await service.evaluate({ ...input, discipline });
      const system = completeStructured.mock.calls[0][0].messages[0].content;
      expect(system).toContain('Course guidance');
      expect(system).toContain('philosophy');
      expect(system).not.toContain('Science only');
    },
  );

  it('prepares without a model and repairs only the failed key in a separate attempt', async () => {
    const { service, knowledge, completeStructured } = setup();
    knowledge.getRelease.mockResolvedValue({
      ...release,
      pages: [
        {
          title: 'Application Assessment',
          contentMd:
            'Q1: ' +
            question +
            '\nA1: Reference.\nC1: Explain the model\nCheck the result',
        },
      ],
    });
    const args = {
      ...input,
      attemptId: 'attempt',
      attempt: 0,
      accepted: [],
      releaseId: release.id,
    };
    const prepared = await service.step(args);
    expect(completeStructured).not.toHaveBeenCalled();
    expect(prepared).toMatchObject({
      dimensions: [{ key: 'c1' }, { key: 'c2' }],
    });
    const row = {
      process: 'correct',
      result: 'correct',
      reason: 'You used the correct condition.',
      evidence: 'Model explained.',
    };
    completeStructured.mockResolvedValueOnce({
      finishReason: 'stop',
      content: JSON.stringify({ dimensions: { c1: row } }),
    });
    const partial = await service.step({ ...args, attempt: 1 });
    if (!('accepted' in partial)) throw new Error('missing partial');
    expect(partial.errors).toEqual(['c2.missing']);
    completeStructured.mockResolvedValueOnce({
      finishReason: 'stop',
      content: JSON.stringify({ dimensions: { c2: row } }),
    });
    const done = await service.step({
      ...args,
      attempt: 2,
      accepted: partial.accepted,
      issues: partial.errors,
    });
    expect(done).toMatchObject({
      feedback: {
        schemaVersion: 'application_feedback.v4',
        overallBand: 'strong',
      },
    });
    expect(
      JSON.stringify(completeStructured.mock.calls[1][0].schema),
    ).not.toContain('c1');
    expect(completeStructured).toHaveBeenCalledTimes(2);
  });

  it('X01 X15 X21 X25 completes the real missing c4 from a single audited retry', async () => {
    const { service, knowledge, completeStructured } = setup('{}');
    const answer = '通过计算，应该是1/3的鹰和2/3的鸽子',
      claim = '1/3的鹰和2/3的鸽子';
    const question =
      'What mixed population of hawks and doves will be a stable equilibrium?';
    const names = [
      'Conceptual Understanding',
      'Knowledge Recall',
      'Mathematical Modelling',
      'Mathematical Operations',
    ];
    knowledge.getRelease.mockResolvedValue({
      ...release,
      pages: [
        {
          title: 'Application Assessment',
          contentMd:
            'Q1: ' +
            question +
            '\nA1: Hawks 2/3, doves 1/3.\nC1:\n' +
            names
              .map((n) => '- [' + n + '] Check submitted evidence.')
              .join('\n'),
        },
      ],
    });
    const prepared = await service.step({
      ...input,
      question,
      answer,
      discipline: 'Science',
      locale: 'zh-CN',
      evaluationId: '272ca1aa-aa87-484e-8bc4-f9e3a1cddaa6',
      attemptId: 'retry',
      attempt: 0,
      accepted: [],
      releaseId: release.id,
    });
    if (!('dimensions' in prepared)) throw Error('missing plan');
    expect(prepared.dimensions.map((d) => d.name)).toEqual(names);
    const accepted = prepared.dimensions.slice(0, 3).map(({ name }, i) => ({
      name,
      key: 'c' + (i + 1),
      process: 'unknown',
      result: 'unknown',
      reason: '没有展示依据。',
      evidence: '没有展示依据。',
    }));
    completeStructured.mockResolvedValueOnce({
      finishReason: 'stop',
      content: JSON.stringify({
        analysis: {
          intent: 'submit_answer',
          stance: 'assertion',
          certainty: 'tentative',
          answerForm: 'conclusion_only',
          claimedCalculation: true,
          claim,
          reasoning: '',
          correctPart: '',
          incorrectPart: claim,
          missingPart: 'method',
          confusionTarget: '',
        },
        audit: [
          {
            key: 'c4',
            resultEvidence: claim,
            processEvidence: '',
            propagatedFrom: '',
            disclosure: 'indirect',
          },
        ],
        summaryDisclosure: 'safe',
        dimensions: {
          c4: {
            process: 'unknown',
            result: 'incorrect',
            reason: '交换两个比例即可。',
            evidence: claim,
          },
        },
      }),
    });
    const step = await service.step({
      ...input,
      answer,
      question,
      discipline: 'Science',
      locale: 'zh-CN',
      evaluationId: '272ca1aa-aa87-484e-8bc4-f9e3a1cddaa6',
      attemptId: 'retry',
      attempt: 4,
      accepted,
      issues: ['c4.unsafeReason'],
      releaseId: release.id,
    });
    if (!('feedback' in step)) throw Error('missing marks');
    expect(step.accepted.slice(0, 3)).toEqual(accepted);
    expect(step.feedback?.dimensions).toHaveLength(4);
    expect(JSON.stringify(step.feedback)).not.toMatch(
      /交换|analysis|audit|1\/3/u,
    );
    expect(completeStructured).toHaveBeenCalledTimes(1);
    const call = completeStructured.mock.calls[0][0];
    expect(call.messages[0].content).toContain('Omit all values');
    expect(call.schema).toMatchObject({
      properties: { analysis: { type: 'object' }, audit: { type: 'array' } },
    });
  });
  it('reduces the target set after repeated malformed JSON', async () => {
    const { service, completeStructured } = setup('{');
    const args = {
      ...input,
      attemptId: 'bad-json',
      releaseId: release.id,
      issues: ['json'],
      accepted: [],
    };
    await service.step({ ...args, attempt: 2 });
    await service.step({ ...args, attempt: 3 });
    const sizes = completeStructured.mock.calls.map(([call]) => {
      const body = JSON.parse(call.messages[1].content) as {
        targets: unknown[];
      };
      return body.targets.length;
    });
    expect(sizes[1]).toBeLessThan(sizes[0]);
  });

  it('shares the validated v4 report and pinned question with the first tutor turn', async () => {
    const dimensions = Array.from({ length: 6 }, (_, i) => ({
      key: 'd' + (i + 1),
      name: 'Provisional',
      result: 'incorrect',
      process: 'incorrect',
      evidence: '50%',
      reason: 'You proposed 50%.',
    }));
    const { service, knowledge, completeStructured, configs } = setup(
      JSON.stringify({
        ...feedback,
        schemaVersion: 'application_feedback.v4',
        overallBand: 'needs_review',
        dimensions,
        diagnosis: 'x = 2/3',
      }),
    );
    knowledge.getRelease.mockResolvedValue({
      ...release,
      pages: [
        {
          title: 'Application Assessment',
          contentMd:
            'Q1: ' + question + '\nA1: Compare payoff and fitness. x = 2/3.',
        },
      ],
    });
    const data = {
      ...input,
      discipline: 'Science' as const,
      answer: '50%',
      releaseId: release.id,
    };
    const result = await service.evaluate({
      ...data,
      feedbackVersion: 'application_feedback.v4',
    });
    expect(completeStructured.mock.calls[0][0].schema).toMatchObject({
      properties: {
        ...APPLICATION_REPORT_SCHEMA.properties,
        analysis: { type: 'object' },
        audit: { type: 'array' },
      },
    });
    expect(result.feedback.dimensions?.[0]).toMatchObject({
      key: 'd1',
      process: 'unknown',
      result: 'unknown',
    });
    expect(result.feedback.diagnosis).not.toContain('2/3');
    expect(result.bindingId).toBeDefined();
    const reply = await service.tutor({
      ...data,
      bindingId: result.bindingId,
      assessment: result.feedback,
      message: '',
    });
    expect(reply.status).toBe('active');
    expect(reply.state?.key).toBe('basis');
    expect(reply.text.match(/\?/g)).toHaveLength(1);
    expect(reply.text).not.toContain('2/3');
    expect(completeStructured).toHaveBeenCalledTimes(3);
    expect(configs.resolveTutorRun).toHaveBeenLastCalledWith(
      expect.any(String),
      release.id,
      'SOCRATIC',
    );
    expect(completeStructured.mock.calls[1][0].messages[1].content).toContain(
      '"basisProbe":true',
    );
  });

  it('keeps a usable criterion when the reference is missing', () => {
    const page = {
      title: 'Application Assessment',
      contentMd: 'Q1: ' + question + '\nC1: Show the reasoning.',
    };
    expect(
      applicationReference({ ...release, pages: [page] }, question),
    ).toMatchObject({
      status: 'unavailable',
      assessmentCriteria: 'Show the reasoning.',
    });
  });

  it('separates the result and reasoning in v3 and checks the submission binding', async () => {
    const dimensions = [
      {
        name: 'Reasoning',
        result: 'correct',
        process: 'unknown',
        evidence: 'My original answer',
        reason: 'No justification was given.',
      },
    ];
    const { service, completeStructured } = setup(
      JSON.stringify({
        ...feedback,
        schemaVersion: 'application_feedback.v3',
        dimensions,
      }),
    );
    const result = await service.evaluate({
      ...input,
      feedbackVersion: 'application_feedback.v3',
      discipline: 'Science',
    });
    const { messages, schema } = completeStructured.mock.calls[0][0];
    expect(schema).toBe(APPLICATION_DIMENSION_SCHEMA);
    const system = messages[0].content;
    expect(system).toContain(DEFAULT_PROMPTS.ASSESSMENT.systemPrompt);
    expect(system).toContain('Rate result and process independently');
    expect(system).toContain('No authored criteria');
    expect(system).toContain('Science only');
    expect(system).toContain('application_feedback.v3');
    expect(system).not.toMatch(
      /philosophy|literature|application_feedback\.v2|selected_dialogue_window/i,
    );
    expect(result.feedback.dimensions).toEqual(dimensions);
    expect(result.bindingId).toMatch(/^[a-f0-9]{64}$/);
    expect(
      applicationReference(release, question, { bindingId: 'incorrect' })
        .status,
    ).toBe('unavailable');
  });

  it.each(['Chinese Humanities', 'European Humanities'] as const)(
    'uses the configured assessment guidance and isolates %s from Science',
    async (discipline) => {
      const { service, completeStructured, knowledge } = setup(
        JSON.stringify(feedback),
        'Focus on accurate use of the primary source.',
      );
      knowledge.getRelease.mockResolvedValue({
        ...release,
        pages: [
          {
            title: 'Application Assessment',
            contentMd:
              'Q1: ' + question + '\nA1: One reading.\nC1: Cite a source.',
          },
        ],
      });
      await service.evaluate({ ...input, discipline });
      const { messages, schema } = completeStructured.mock.calls[0][0];
      expect(schema).toBe(APPLICATION_FEEDBACK_SCHEMA);
      const system = messages[0].content;
      expect(system).toContain('Focus on accurate use of the primary source.');
      expect(system).toContain('Use only assessmentCriteria, in order.');
      expect(system).toContain(discipline);
      expect(system).toContain('philosophy');
      expect(system).toContain('application_feedback.v2');
      expect(system).not.toMatch(
        /Science only|probability|application_feedback\.v3|Cite a source/,
      );
      expect(messages[1].content).toContain('Cite a source.');
    },
  );

  it('keeps incompatible saved dialogue templates out of the grader', async () => {
    const { service, completeStructured } = setup(
      JSON.stringify(feedback),
      'humanities_conversation_window_assessment',
    );
    await service.evaluate(input);
    const system = completeStructured.mock.calls[0][0].messages[0].content;
    expect(system).toContain(DEFAULT_PROMPTS.ASSESSMENT.systemPrompt);
    expect(system).toContain('No discipline confirmed');
    expect(system).not.toContain('humanities_conversation_window_assessment');
  });

  it('returns original source only for a complete question match', () => {
    expect(applicationReference(release, question)).toEqual({
      status: 'available',
      contentMarkdown: String.raw`Original $x=\frac{2}{3}$.`,
      sourceTitle: 'Application Q&A',
    });
    expect(applicationReference(release, 'Another question?').status).toBe(
      'unavailable',
    );
  });

  it('keeps the matching criteria separate from the reference and preserves fenced Markdown', () => {
    const answer = [
      'Original answer.',
      '```text',
      'C1: code sample',
      '```',
    ].join('\n');
    const contentMd = [
      `Q1: ${question}`,
      `A1: ${answer}`,
      'C1:',
      '- Explain stability.',
      'Q2: Another question?',
      'A2: Another answer.',
      'C2: Other criteria.',
    ].join('\r\n');
    expect(
      applicationReference(
        { ...release, pages: [{ ...release.pages[0], contentMd }] },
        question,
      ),
    ).toEqual({
      status: 'available',
      contentMarkdown: answer,
      sourceTitle: release.pages[0].title,
      assessmentCriteria: '- Explain stability.',
    });
  });

  it.each(['C2: Wrong number.', 'C1: First.\nC1: Duplicate.'])(
    'fails closed for malformed criteria (%s)',
    (criteria) => {
      const page = {
        ...release.pages[0],
        contentMd: `${release.pages[0].contentMd}\n${criteria}`,
      };
      expect(
        applicationReference({ ...release, pages: [page] }, question).status,
      ).toBe('unavailable');
    },
  );

  it('uses the legacy reference shape when the criteria field is empty', () => {
    const page = {
      ...release.pages[0],
      contentMd: `${release.pages[0].contentMd}\nC1:   \n`,
    };
    expect(
      applicationReference({ ...release, pages: [page] }, question),
    ).toEqual(applicationReference(release, question));
  });
  it('rejects ambiguous matches and keeps neighbouring answers separate', () => {
    expect(
      applicationReference(
        { ...release, pages: [...release.pages, ...release.pages] },
        question,
      ).status,
    ).toBe('unavailable');
    const page = {
      ...release.pages[0],
      contentMd:
        release.pages[0].contentMd +
        '\n\nQ2: Another question?\nA2: Another answer.',
    };
    expect(
      applicationReference({ ...release, pages: [page] }, question)
        .contentMarkdown,
    ).not.toContain('Another answer');
  });
});
describe('application assessment orchestration', () => {
  it('excludes assessment pages from ordinary tutor context', async () => {
    const { knowledge } = setup();
    const snapshot = {
      ...release,
      pages: [
        ...release.pages,
        { title: ' Application Assessment ', contentMd: 'C1: rubric' },
      ],
    };
    knowledge.getRelease.mockResolvedValue(snapshot);

    const tutorRelease = await loadTutorRelease(
      knowledge as unknown as KnowledgeClient,
      release.courseId,
      release.id,
    );

    expect(tutorRelease.pages).toEqual(release.pages);
    expect(snapshot.pages).toHaveLength(2);
  });

  it.each([
    ['assessment page only', []],
    [
      'with other course pages',
      [{ title: 'Course notes', contentMd: 'Background concepts.' }],
    ],
  ])(
    'grades with only the matched criteria and returns only the authored reference (%s)',
    async (_label, pages) => {
      const { service, knowledge, completeStructured } = setup();
      const assessmentPage = {
        title: 'Application Assessment',
        contentMd: `Q1: ${question}\nA1: One reference.\nC1: Check stability.\nQ2: Other question.\nA2: Other answer.\nC2: Other criteria.`,
      };
      knowledge.getRelease.mockResolvedValue({
        ...release,
        pages: [assessmentPage, ...pages],
      });
      const result = await service.evaluate(input);
      const message = completeStructured.mock.calls[0][0].messages[1].content;
      expect(JSON.parse(message)).toEqual({
        locale: input.locale,
        question: input.question,
        studentAnswer: input.answer,
        courseKnowledge: pages.length
          ? (expect.stringContaining('Background concepts.') as unknown)
          : '',
        assessmentCriteria: 'Check stability.',
        referenceAnswer: 'One reference.',
      });
      expect(message).not.toContain('Other criteria.');
      expect(result.referenceAnswer).toEqual({
        status: 'available',
        contentMarkdown: 'One reference.',
        sourceTitle: assessmentPage.title,
      });
      expect(JSON.stringify(result)).not.toContain('Check stability.');
    },
  );

  it('uses the scoped learner course for both Release lookup and evaluation', async () => {
    const { service, knowledge, completeStructured } = setup();
    knowledge.getCourseByExternalId.mockResolvedValue(null);
    const moduleRef = await Test.createTestingModule({
      controllers: [ApplicationAssessmentController],
      providers: [{ provide: ApplicationAssessmentService, useValue: service }],
    }).compile();
    const app = moduleRef.createNestApplication({ logger: false });
    app.setGlobalPrefix('api');
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.init();
    try {
      const client = request(app.getHttpServer() as Server);
      const path = '/api/user/ai/application-assessment';
      const lookup = `${path}/release/${input.externalCourseId}`;
      const courseKey = 'a6fd0ad8-3a52-4b58-a31f-65dd9dc169fc';
      const scope = { source: 'commerce', courseKey };
      await client.get(lookup).expect(404);
      knowledge.getCourseByExternalId.mockClear();
      await client.get(lookup).query(scope).expect(200, { releaseId: 'live' });
      const body = {
        ...input,
        releaseId: 'live',
        evaluationId: '84969580-8001-4bf4-af59-5eb24c737869',
      };
      const result = await client
        .post(path)
        .query(scope)
        .send(body)
        .expect(201);
      expect(result.body).toMatchObject({ feedback, releaseId: 'live' });
      expect(knowledge.resolveLearnerTutor.mock.calls).toEqual([
        [{ source: 'commerce', key: courseKey, knowledgeCourseId: undefined }],
        [{ source: 'commerce', key: courseKey, knowledgeCourseId: undefined }],
      ]);
      expect(knowledge.getCourseByExternalId).not.toHaveBeenCalled();

      completeStructured.mockRejectedValueOnce(
        new OpenRouterHttpError(429, 'private provider detail'),
      );
      const throttled = await client
        .post(path)
        .query(scope)
        .send(body)
        .expect(502);
      expect(throttled.body).toMatchObject({
        error: {
          code: 'ASSESSMENT_MODEL_RATE_LIMITED',
          message: 'APPLICATION_EVALUATION_FAILED',
        },
      });
      expect(JSON.stringify(throttled.body)).not.toContain(
        'private provider detail',
      );

      const step = {
        ...body,
        feedbackVersion: 'application_feedback.v4',
        teachingVersion: 'teaching.v1',
        contentLanguage: 'en-GB',
        attempt: 0,
        attemptId: 'c7cebb84-a31c-46b4-a10a-5d5377488002',
        accepted: [],
        issues: [],
      };
      const prepared = await client
        .post(path + '/step')
        .query(scope)
        .send(step)
        .expect(201);
      expect(prepared.body).toMatchObject({
        attemptId: step.attemptId,
        releaseId: body.releaseId,
        accepted: [],
        errors: [],
      });
      await client
        .post(path + '/step')
        .query(scope)
        .send({ ...step, releaseId: null })
        .expect(400);
      Object.assign(knowledge, {
        getPublishedApplication: jest.fn().mockResolvedValue({
          scenario: question,
          referenceAnswer: 'Course source',
        }),
      });
      const published = await client
        .post(path + '/step')
        .query(scope)
        .send({
          ...step,
          lessonId: 'lesson',
          courseVersionId: 'version',
          releaseId: undefined,
        })
        .expect(201);
      expect(published.body).toMatchObject({
        releaseId: 'live',
        referenceAnswer: { contentMarkdown: 'Course source' },
      });
      await client
        .post(path + '/step')
        .query(scope)
        .send({ ...step, attempt: 5 })
        .expect(400);
      completeStructured.mockRejectedValueOnce(
        new OpenRouterHttpError(429, 'private provider detail', 12000),
      );
      const retry = await client
        .post(path + '/step')
        .query(scope)
        .send({ ...step, attempt: 1 })
        .expect(201);
      expect(retry.body).toMatchObject({
        errors: ['provider_429'],
        stop: false,
        retryAfterMs: 12000,
      });
      expect(JSON.stringify(retry.body)).not.toContain('private');
      const tutor = { ...body, message: '', answer: '50%' };
      const opening = await client
        .post(path + '/tutor')
        .query(scope)
        .send(tutor)
        .expect(201);
      const stream = await client
        .post(path + '/tutor/stream')
        .query(scope)
        .send(tutor)
        .buffer(true)
        .expect('Content-Type', /application\/x-ndjson/)
        .expect(201);
      const events: unknown[] = stream.text
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as unknown);
      expect(events).toEqual([
        { delta: expect.any(String) as string },
        { done: true, data: opening.body as unknown },
      ]);
      expect(completeStructured).toHaveBeenCalledTimes(3);
      const state = {
        key: 'basis',
        question: 'What supports your conclusion?',
        prompted: true,
        firstAttempt: '50%',
        completed: [],
        returns: [],
      };
      completeStructured.mockResolvedValue({
        finishReason: 'stop',
        content: '{invalid',
      });
      const recovered = await client
        .post(path + '/tutor/stream')
        .query(scope)
        .send({ ...tutor, state, message: 'I need a clue' })
        .buffer(true)
        .expect(201);
      expect(JSON.parse(recovered.text)).toMatchObject({
        done: true,
        data: {
          status: 'active',
          state,
          text: expect.stringContaining('still open') as string,
        },
      });
      expect(recovered.text).not.toContain('{invalid');
      expect(completeStructured).toHaveBeenCalledTimes(5);
      knowledge.resolveLearnerTutor.mockResolvedValue(null);
      await client.get(lookup).query(scope).expect(404);
      await client.post(path).query(scope).send(body).expect(404);
      expect(knowledge.getCourseByExternalId).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it.each([
    ['one character', '推', true],
    ['4,000 Chinese characters', '推'.repeat(4000), true],
    ['4,001 Chinese characters', '推'.repeat(4001), false],
    ['4,000 UTF-16 code units with emojis', '🦅'.repeat(2000), true],
    [
      '4,001 UTF-16 code units with a trailing newline',
      '🦅'.repeat(2000) + '\n',
      false,
    ],
  ])('validates a learner answer with %s', (_label, answer, valid) => {
    const request = Object.assign(new ApplicationAssessmentDto(), {
      ...input,
      answer,
      evaluationId: '84969580-8001-4bf4-af59-5eb24c737869',
    });
    expect(validateSync(request).length === 0).toBe(valid);
  });

  it('uses the existing live release, provider and original answer/reference', async () => {
    const { service, configs, limits, completeStructured } = setup();
    const result = await service.evaluate(input);
    expect(configs.resolveTutorRun.mock.calls[0]).toEqual([
      'course',
      'live',
      'ASSESSMENT',
    ]);
    expect(limits.assertAllowed).not.toHaveBeenCalled();
    expect(completeStructured).toHaveBeenCalledTimes(1);
    expect(
      JSON.parse(completeStructured.mock.calls[0][0].messages[1].content),
    ).not.toHaveProperty('assessmentCriteria');
    expect(result).toMatchObject({
      status: 'evaluated',
      yourAnswer: input.answer,
      releaseId: 'live',
      feedback,
      referenceAnswer: { status: 'available' },
    });
  });
  it('returns unavailable reference without inventing one', async () => {
    const { service } = setup();
    expect(
      (await service.evaluate({ ...input, question: 'A different question' }))
        .referenceAnswer.status,
    ).toBe('unavailable');
  });
  it.each([
    { content: '', finishReason: null },
    { content: '{"schemaVersion":', finishReason: 'length' },
    { content: 'not JSON', finishReason: 'stop' },
    {
      content: JSON.stringify({ ...feedback, overallBand: 'invalid' }),
      finishReason: 'stop',
    },
  ])('recovers from one unusable model response (%j)', async (completion) => {
    const { service, completeStructured, limits } = setup();
    completeStructured.mockResolvedValueOnce(completion);

    await expect(service.evaluate(input)).resolves.toMatchObject({
      status: 'evaluated',
      feedback,
      releaseId: 'live',
    });
    expect(completeStructured).toHaveBeenCalledTimes(2);
    expect(limits.assertAllowed).not.toHaveBeenCalled();
  });

  it('uses one retry budget across transport and feedback failures', async () => {
    const { service, completeStructured } = setup();
    completeStructured
      .mockRejectedValueOnce(
        new OpenRouterTransportError('response_headers', ['ECONNRESET']),
      )
      .mockResolvedValueOnce({ content: 'not JSON', finishReason: 'stop' });

    await expect(service.evaluate(input)).rejects.toMatchObject({
      response: { code: 'ASSESSMENT_FEEDBACK_INVALID' },
    });
    expect(completeStructured).toHaveBeenCalledTimes(2);
  });

  it('does not retry a filtered completion', async () => {
    const { service, completeStructured } = setup();
    completeStructured.mockResolvedValueOnce({
      content: '',
      finishReason: 'content_filter',
    });

    await expect(service.evaluate(input)).rejects.toMatchObject({
      response: { code: 'ASSESSMENT_FEEDBACK_INVALID' },
    });
    expect(completeStructured).toHaveBeenCalledTimes(1);
  });

  it.each([
    'not JSON',
    JSON.stringify({ ...feedback, referenceAnswer: 'invented' }),
    '{"schemaVersion":',
  ])(
    'rejects invalid or truncated model output after one retry',
    async (output) => {
      const { service, completeStructured } = setup(output);
      await expect(service.evaluate(input)).rejects.toMatchObject({
        response: { code: 'ASSESSMENT_FEEDBACK_INVALID' },
      });
      expect(completeStructured).toHaveBeenCalledTimes(2);
    },
  );
  it('rejects missing, offline and unpublished courses before a model call', async () => {
    for (const course of [
      null,
      { id: 'course', aiTutorOnline: false },
      { id: 'course', aiTutorOnline: true, currentReleaseId: null },
    ]) {
      const { service, knowledge, completeStructured } = setup();
      knowledge.getCourseByExternalId.mockResolvedValue(course);
      await expect(service.evaluate(input)).rejects.toThrow();
      expect(completeStructured).not.toHaveBeenCalled();
    }
  });
  it('propagates provider failure without returning feedback', async () => {
    const { service, completeStructured } = setup();
    completeStructured.mockRejectedValue(new Error('provider down'));
    await expect(service.evaluate(input)).rejects.toMatchObject({
      response: { code: 'ASSESSMENT_MODEL_UNAVAILABLE' },
    });
  });
  it('grades one sentence and logs schema errors without logging the submitted answer', async () => {
    const answer = 'Two-thirds are hawks, and one-third are doves.';
    const requestId = 'e7b8c604-889d-419c-baf5-a69324c3313d';
    const warning = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    try {
      const { service, completeStructured } = setup(
        JSON.stringify({
          ...feedback,
          overallBand: 'needs_review',
          needsReview: true,
          reviewReason: 'Stability was not explained.',
        }),
      );
      expect(
        (await service.evaluate({ ...input, answer }, requestId)).status,
      ).toBe('needs_review');
      expect(completeStructured).toHaveBeenCalledWith(
        expect.objectContaining({
          schema: APPLICATION_FEEDBACK_SCHEMA,
        }),
      );
      completeStructured.mockResolvedValue({
        content: JSON.stringify({
          ...feedback,
          overallBand: 'needs_review',
          needsReview: true,
        }),
        finishReason: 'stop',
      });
      await expect(
        service.evaluate({ ...input, answer }, requestId),
      ).rejects.toThrow('APPLICATION_EVALUATION_FAILED');
      expect(warning).toHaveBeenCalledWith(
        expect.stringContaining('"field":"reviewReason"'),
      );
      expect(warning).toHaveBeenCalledWith(expect.stringContaining(requestId));
      expect(warning).not.toHaveBeenCalledWith(expect.stringContaining(answer));
    } finally {
      warning.mockRestore();
    }
  });

  it('uses the bound Release after publication and rejects one belonging to another course', async () => {
    const { service, knowledge, configs } = setup();
    knowledge.getCourseByExternalId.mockResolvedValue({
      id: 'course',
      aiTutorOnline: true,
      currentReleaseId: 'new-live',
    });
    expect(await service.currentRelease(input.externalCourseId)).toEqual({
      releaseId: 'new-live',
    });
    expect(
      (await service.evaluate({ ...input, releaseId: 'live' })).releaseId,
    ).toBe('live');
    expect(configs.resolveTutorRun).toHaveBeenCalledWith(
      'course',
      'live',
      'ASSESSMENT',
    );
    knowledge.getRelease.mockResolvedValue({ ...release, courseId: 'foreign' });
    await expect(
      service.evaluate({ ...input, releaseId: 'live' }),
    ).rejects.toThrow();
  });

  it('retries a transient provider 503 once and stops on upstream throttling', async () => {
    const { service, completeStructured } = setup();
    completeStructured.mockRejectedValueOnce(new OpenRouterHttpError(503, ''));
    await expect(service.evaluate(input)).resolves.toMatchObject({
      status: 'evaluated',
    });
    expect(completeStructured).toHaveBeenCalledTimes(2);
    completeStructured
      .mockClear()
      .mockRejectedValue(new OpenRouterHttpError(429, ''));
    await expect(service.evaluate(input)).rejects.toThrow(
      'APPLICATION_EVALUATION_FAILED',
    );
    expect(completeStructured).toHaveBeenCalledTimes(1);
  });

  it.each([
    new OpenRouterTransportError('response_headers', ['ECONNRESET']),
    new LlmTimeoutError('stream', ['UND_ERR_BODY_TIMEOUT']),
  ])(
    'retries a provider transport failure within the assessment deadline',
    async (error) => {
      const { service, completeStructured } = setup();
      const warning = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      try {
        completeStructured.mockRejectedValueOnce(error);
        await expect(service.evaluate(input)).resolves.toMatchObject({
          status: 'evaluated',
        });
        expect(completeStructured).toHaveBeenCalledTimes(2);
        expect(warning).toHaveBeenCalledWith(
          expect.stringContaining('"event":"retrying"'),
        );
        expect(warning).toHaveBeenCalledWith(
          expect.stringContaining(
            `"upstreamCodes":${JSON.stringify(error.codes)}`,
          ),
        );

        completeStructured.mockClear().mockRejectedValue(error);
        await expect(service.evaluate(input)).rejects.toThrow(
          'APPLICATION_EVALUATION_FAILED',
        );
        expect(completeStructured).toHaveBeenCalledTimes(2);
      } finally {
        warning.mockRestore();
      }
    },
  );

  it('counts course preparation inside the deadline and skips generation after timeout', async () => {
    const controller = new AbortController();
    const timeout = jest
      .spyOn(AbortSignal, 'timeout')
      .mockReturnValueOnce(controller.signal);
    const { service, knowledge, completeStructured } = setup();
    knowledge.getRelease.mockImplementation(() => new Promise(() => undefined));
    try {
      const result = service.evaluate(input);
      controller.abort();
      await expect(result).rejects.toMatchObject({
        response: { code: 'ASSESSMENT_MODEL_TIMEOUT' },
      });
      expect(completeStructured).not.toHaveBeenCalled();
    } finally {
      timeout.mockRestore();
    }
  });
});
