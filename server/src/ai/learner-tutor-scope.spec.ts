import {
  ConflictException,
  GatewayTimeoutException,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Server } from 'node:http';
import request from 'supertest';
import { AllExceptionsFilter } from '../common/filters/all-exceptions.filter';
import type { PrismaService } from '../prisma/prisma.service';
import { PrismaKnowledgeClient } from '../ks/prisma-knowledge.client';
import { AiChatService } from './ai-chat.service';
import { AiConfigService } from './ai-config.service';
import { UserAiController } from './ai.controller';

it('correlates personal chat requests and sends safe failure codes after streaming starts', async () => {
  const ids: (string | undefined)[] = [];
  let timeout = true;
  const moduleRef = await Test.createTestingModule({
    controllers: [UserAiController],
    providers: [
      { provide: AiConfigService, useValue: {} },
      {
        provide: AiChatService,
        useValue: {
          async *streamLearnerChat(
            _dto: unknown,
            _signal: AbortSignal,
            _done: unknown,
            id?: string,
          ) {
            ids.push(id);
            yield await Promise.resolve('partial');
            if (timeout) throw new GatewayTimeoutException('internal details');
            throw new Error('internal details');
          },
        },
      },
    ],
  }).compile();
  const app = moduleRef.createNestApplication({ logger: false });
  await app.init();
  try {
    const send = (id: string, channel = 'portal') =>
      request(app.getHttpServer() as Server)
        .post('/user/ai/chat-stream')
        .set('X-Tutor-Request-Id', id)
        .send({ channel })
        .expect(200);
    const valid = '11acb2ff-4b33-43a0-aa3c-73a54a3cfbc6';
    const first = await send(valid);
    expect(first.headers['x-tutor-request-id']).toBe(valid);
    expect(ids[0]).toBe(valid);
    expect(first.text).toContain('AI_TUTOR_UPSTREAM_TIMEOUT');
    expect(first.text).not.toMatch(/internal details|"done"/);
    timeout = false;
    const fallback = await send('not-a-uuid');
    expect(ids[1]).toMatch(/^[a-f0-9-]{36}$/);
    expect(fallback.headers['x-tutor-request-id']).toBe(ids[1]);
    expect(fallback.text).toContain('KS_TUTOR_STREAM_ERROR');
    expect(fallback.text).not.toMatch(/internal details|"done"/);
    const group = await send(valid, 'study-group');
    expect(ids[2]).toBeUndefined();
    expect(group.headers['x-tutor-request-id']).toBeUndefined();
    expect(group.text).not.toContain('"code"');
  } finally {
    await app.close();
  }
});

const slug = 'modeling-life';
const commerceId = 'a6fd0ad8-3a52-4b58-a31f-65dd9dc169fc';
const legacyId = 'cd41c40b-b3cd-4aac-8549-ed690b562d87';
const legacy = {
  id: legacyId,
  title: 'Old knowledge library',
  externalId: slug,
  currentReleaseId: 'legacy-release',
  aiTestReleaseId: null,
  aiTutorOnline: true,
  retiredSource: null,
  commerceCourse: null,
};
const commerce = {
  ...legacy,
  id: 'commerce-library',
  externalId: commerceId,
  currentReleaseId: 'commerce-release',
  commerceCourse: { id: commerceId, slug, archivedAt: null as Date | null },
};

it('resolves scoped availability, welcome and chat consistently with same-slug, archived and ambiguous data', async () => {
  const selectedCourses: string[] = [];
  let managed = commerce;
  let localRows = [legacy];
  const prisma = {
    course: {
      findUnique: jest
        .fn()
        .mockImplementation(
          ({ where }: { where: { commerceCourseId: string } }) =>
            where.commerceCourseId === commerceId ? managed : null,
        ),
      findMany: jest.fn().mockImplementation(
        ({
          where,
          take,
        }: {
          where: {
            externalId: string;
            commerceCourseId: string | null;
            id?: string;
          };
          take: number;
        }) =>
          where.externalId === slug && where.commerceCourseId === null
            ? localRows
                .filter((row) => !where.id || row.id === where.id)
                .slice(0, take)
            : [],
      ),
    },
    courseAiConfig: {
      findUnique: jest
        .fn()
        .mockImplementation(
          ({
            where,
          }: {
            where: { courseId_releaseId: { releaseId: string } };
          }) => ({
            welcomeMsg: where.courseId_releaseId.releaseId,
          }),
        ),
    },
  } as unknown as PrismaService;
  const knowledge = new PrismaKnowledgeClient(prisma, {
    embedQuery: jest.fn(),
  });
  const moduleRef = await Test.createTestingModule({
    controllers: [UserAiController],
    providers: [
      {
        provide: AiConfigService,
        useValue: new AiConfigService(
          prisma,
          {} as never,
          {} as never,
          knowledge,
        ),
      },
      {
        provide: AiChatService,
        useFactory: (configs: AiConfigService) =>
          new AiChatService(
            knowledge,
            configs,
            {} as never,
            {
              assertAllowed: jest
                .fn()
                .mockImplementation((courseId: string) => {
                  selectedCourses.push(courseId);
                  throw new ConflictException('stopped before model');
                }),
            } as never,
            {
              writeProgress: jest.fn().mockResolvedValue(undefined),
              write: jest.fn().mockResolvedValue(undefined),
            } as never,
          ),
        inject: [AiConfigService],
      },
    ],
  }).compile();
  const app = moduleRef.createNestApplication({ logger: false });
  app.setGlobalPrefix('api');
  app.useGlobalFilters(new AllExceptionsFilter());
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.init();
  try {
    const client = request(app.getHttpServer() as Server);
    const availability = (
      source: string,
      key: string,
      knowledgeCourseId?: string,
    ) =>
      client
        .get('/api/user/ai-tutors')
        .query({ source, courseKey: key, knowledgeCourseId });
    const welcome = (source: string, key: string, knowledgeCourseId?: string) =>
      client
        .get(`/api/user/ai-tutors/${key}/welcome`)
        .query({ source, knowledgeCourseId });
    const chat = (source: string, key: string, knowledgeCourseId?: string) =>
      client.post('/api/user/ai/chat-stream').send({
        externalCourseId: slug,
        courseRef: { source, key, knowledgeCourseId },
        mode: 'LECTURE',
        locale: 'en-GB',
        message: 'What is a state space?',
      });

    for (const [source, key, row] of [
      ['legacy', slug, legacy],
      ['commerce', commerceId, commerce],
    ] as const) {
      await availability(source, key)
        .expect(200)
        .expect([
          {
            externalId: key,
            courseRef: { source, key },
            courseId: row.id,
            title: row.title,
            online: true,
            available: true,
          },
        ]);
      await welcome(source, key).expect(200, { welcome: row.currentReleaseId });
      await chat(source, key).expect(409);
    }
    expect(selectedCourses).toEqual([legacyId, 'commerce-library']);

    managed = {
      ...commerce,
      commerceCourse: { ...commerce.commerceCourse, archivedAt: new Date() },
    };
    await availability('commerce', commerceId).expect(200, []);
    await chat('commerce', commerceId).expect(404);
    await welcome('legacy', slug).expect(200, { welcome: 'legacy-release' });

    localRows = [legacy, { ...legacy, id: 'another-legacy-course' }];
    for (const call of [availability, welcome, chat]) {
      const result = await call('legacy', slug).expect(409);
      expect(result.body).toMatchObject({
        error: { code: 'TUTOR_COURSE_MAPPING_CONFLICT' },
      });
    }
    expect(selectedCourses).toHaveLength(2);
    const pinned = await availability('legacy', slug, legacyId).expect(200);
    expect(pinned.body).toMatchObject([
      { courseId: legacyId, available: true },
    ]);
    await welcome('legacy', slug, legacyId).expect(200, {
      welcome: 'legacy-release',
    });
    await chat('legacy', slug, legacyId).expect(409);
    expect(selectedCourses.at(-1)).toBe(legacyId);
  } finally {
    await app.close();
  }
});
