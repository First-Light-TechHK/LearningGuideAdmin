import { validateSync } from 'class-validator';
import { ApplicationAssessmentDto } from './dto/application-assessment.dto';
import { Logger, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Server } from 'node:http';
import request from 'supertest';
import { APPLICATION_FEEDBACK_SCHEMA } from '../contracts/application-assessment';
import { LlmTimeoutError } from './providers/llm-provider.interface';
import {
  OpenRouterHttpError,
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

function setup(output = JSON.stringify(feedback)) {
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
    resolveRuntime: jest.fn().mockResolvedValue({
      provider: 'fixture',
      model: 'fixture',
      apiKey: 'test',
      baseUrl: 'https://provider.example.test',
    }),
  };
  const completeStructured = jest
    .fn()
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
  it('uses the scoped learner course for both Release lookup and evaluation', async () => {
    const { service, knowledge, completeStructured } = setup();
    knowledge.getCourseByExternalId.mockResolvedValue(null);
    const moduleRef = await Test.createTestingModule({
      controllers: [ApplicationAssessmentController],
      providers: [{ provide: ApplicationAssessmentService, useValue: service }],
    }).compile();
    const app = moduleRef.createNestApplication({ logger: false });
    app.setGlobalPrefix('api');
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

      knowledge.resolveLearnerTutor.mockResolvedValue(null);
      await client.get(lookup).query(scope).expect(404);
      await client.post(path).query(scope).send(body).expect(404);
      expect(knowledge.getCourseByExternalId).not.toHaveBeenCalled();
      expect(completeStructured).toHaveBeenCalledTimes(1);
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
    expect(configs.resolveRuntime.mock.calls[0]).toEqual([
      'course',
      'live',
      'ASSESSMENT',
    ]);
    expect(limits.assertAllowed.mock.calls[0]).toEqual([
      'course',
      'portal',
      'user',
    ]);
    expect(completeStructured).toHaveBeenCalledTimes(1);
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
    'not JSON',
    JSON.stringify({ ...feedback, referenceAnswer: 'invented' }),
    '{"schemaVersion":',
  ])('rejects invalid or truncated model output', async (output) => {
    await expect(setup(output).service.evaluate(input)).rejects.toThrow(
      'APPLICATION_EVALUATION_FAILED',
    );
  });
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
    await expect(service.evaluate(input)).rejects.toThrow(
      'APPLICATION_EVALUATION_FAILED',
    );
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
      completeStructured.mockResolvedValueOnce({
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
    expect(configs.resolveRuntime).toHaveBeenCalledWith(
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
      await expect(result).rejects.toThrow('APPLICATION_EVALUATION_FAILED');
      expect(completeStructured).not.toHaveBeenCalled();
    } finally {
      timeout.mockRestore();
    }
  });
});
