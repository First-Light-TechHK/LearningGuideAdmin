import { ConflictException } from '@nestjs/common';
import { FeedbackController } from './feedback.controller';
import type { PrismaService } from '../prisma/prisma.service';
import type { KnowledgeClient } from '../ks/contract/knowledge-client';

test('selected turns preserve gaps, both modes and only their own bounded public log fields', async () => {
  const query = jest
    .fn<Promise<{ id: string; reason: string; note: string }[]>, unknown[]>()
    .mockResolvedValue([
      { id: 'original', reason: 'unclear', note: 'first submission' },
    ]);
  const controller = new FeedbackController(
    { $queryRaw: query } as unknown as PrismaService,
    {
      resolveLearnerTutor: () => ({ id: 'course', title: 'Lesson' }),
    } as unknown as KnowledgeClient,
  );
  const input = {
    reporterId: 'student',
    conversationId: 'chat',
    externalId: 'course',
    courseRef: { source: 'legacy', key: 'course' },
    scope: 'selection',
    reason: 'incorrect',
    note: 'retry',
    turns: [1, 3].map((n) => {
      const mode = n === 1 ? 'LECTURE' : 'SOCRATIC';
      const requestId = 'r' + n;
      return {
        id: 'a' + n,
        turnNumber: n,
        answeredAt: '2026-12-01T00:00:00Z',
        mode,
        question: 'question ' + n,
        answer: 'a'.repeat(48000),
        runtime: {
          requestId,
          releaseId: 'release',
          lectureTrace: 'private',
          trace: {
            version: 1,
            run: {
              requestId,
              mode,
              releaseId: 'release',
              userId: 'private',
              answer: 'private',
              socratic: { action: 'matched', evidence: 'private' },
              evidence: {
                sources: Array.from({ length: 35 }, () => ({
                  heading: '章'.repeat(350),
                  text: 'private',
                })),
              },
              modelCalls: [
                {
                  purpose: 'generation',
                  model: 'test',
                  latencyMs: 30,
                  usage: { inputTokens: 2, content: 'private' },
                },
              ],
            },
            progress: [{ stage: 'ok', elapsedMs: 45, question: 'private' }],
          },
        },
      };
    }),
  };
  await expect(controller.create(input)).resolves.toEqual({
    id: 'original',
    reason: 'unclear',
    note: 'first submission',
  });
  const json = query.mock.calls[0][4] as string;
  expect(json).not.toContain('private');
  expect(JSON.parse(json)).toMatchObject({
    scope: 'selection',
    modes: ['LECTURE', 'SOCRATIC'],
    turnCount: 2,
    turns: [1, 3].map((n) => ({
      turnNumber: n,
      runtime: {
        trace: {
          partial: true,
          run: {
            requestId: 'r' + n,
            modelCalls: [{ usage: { inputTokens: 2 } }],
          },
          progress: [{ stage: 'ok', elapsedMs: 45 }],
        },
      },
    })),
  });
  await expect(
    controller.create({ ...input, turns: input.turns.slice().reverse() }),
  ).rejects.toThrow('order');
  await expect(
    controller.create({ ...input, conversationId: 'assessment-123' }),
  ).rejects.toThrow('source');
  input.turns[0].runtime.trace.run.requestId = 'r3';
  await controller.create(input);
  const saved = JSON.parse(query.mock.calls[1][4] as string) as {
    turns: { runtime: object }[];
  };
  expect(saved.turns[0].runtime).not.toHaveProperty('trace');
  expect(saved.turns[1].runtime).toHaveProperty('trace');
  Object.assign(input.turns[1].runtime.trace.run, {
    courseId: 'different-course',
  });
  await expect(controller.create(input)).rejects.toThrow(
    'Invalid feedback course',
  );
});

test('feedback intake maps the course, keeps the snapshot and supplies a stable deduplication key', async () => {
  const query = jest
    .fn<Promise<{ id: string }[]>, unknown[]>()
    .mockResolvedValue([{ id: 'receipt' }]);
  const knowledge = {
    getCourseByExternalId: jest
      .fn()
      .mockResolvedValue({ id: 'mapped', title: 'Modeling Life' }),
  };
  const controller = new FeedbackController(
    { $queryRaw: query } as unknown as PrismaService,
    knowledge as unknown as KnowledgeClient,
  );
  const input = {
    reporterId: 'learner',
    conversationId: 'conv',
    externalId: 'modeling-life',
    scope: 'range',
    reason: 'unclear',
    note: 'detail',
    turns: [
      { id: 'a', question: 'first', answer: 'First answer', mode: 'LECTURE' },
      {
        id: 'b',
        question: 'second',
        answer: 'Second answer',
        mode: 'SOCRATIC',
      },
    ],
  };
  await expect(controller.create(input)).resolves.toEqual({ id: 'receipt' });
  await expect(controller.create({ ...input, note: 'retry' })).resolves.toEqual(
    { id: 'receipt' },
  );
  await controller.create({
    ...input,
    conversationId: 'assessment-test',
    evaluationId: 'test',
  });
  expect(JSON.parse(query.mock.calls[2][4] as string)).toMatchObject({
    scenario: 'assessment',
    evaluationId: 'test',
    mode: 'SOCRATIC',
  });
  expect(knowledge.getCourseByExternalId).toHaveBeenCalledWith('modeling-life');
  expect(query.mock.calls[0][2]).toBe(query.mock.calls[1][2]);
  const record = JSON.parse(query.mock.calls[0][4] as string) as unknown;
  expect(record).toMatchObject({
    courseId: 'mapped',
    answer: 'Second answer',
    turns: input.turns,
    turnCount: 2,
  });
  await expect(
    controller.create({ ...input, turns: [input.turns[0], input.turns[0]] }),
  ).rejects.toThrow('Invalid feedback range');
});

test('staff changes append flat history, preserve the case, and enforce the revision', async () => {
  const id = '10000000-0000-4000-8000-000000000000';
  const record = { answer: 'Original answer' };
  let row = {
    id,
    record,
    review: null as Record<string, unknown> | null,
    revision: 0,
    submitted_at: new Date(),
  };
  const query = jest
    .fn()
    .mockImplementation((sql: TemplateStringsArray, ...values: unknown[]) => {
      if (sql[0].includes('SELECT')) return [row];
      row = {
        ...row,
        review: JSON.parse(values[0] as string) as Record<string, unknown>,
        revision: row.revision + 1,
      };
      return [row];
    });
  const controller = new FeedbackController(
    { $queryRaw: query } as unknown as PrismaService,
    {} as KnowledgeClient,
  );
  const actor = { employee: { employeeId: 'staff' } } as Parameters<
    FeedbackController['update']
  >[1];
  const expert = {
    action: 'expert',
    status: 'New',
    knowledgeUsage: 'Definition',
  };
  await controller.update(id, actor, {
    ...expert,
    revision: 0,
    suggestedAnswer: 'One',
  });
  await expect(
    controller.update(id, actor, { ...expert, revision: 0 }),
  ).rejects.toThrow(ConflictException);
  await controller.update(id, actor, {
    ...expert,
    revision: 1,
    suggestedAnswer: 'Two',
  });
  const result = await controller.detail(id);
  expect(result).toMatchObject({
    answer: 'Original answer',
    revision: 2,
    suggestedAnswer: 'Two',
  });
  const history = result.review?.history as { draft: object }[];
  expect(history).toHaveLength(2);
  for (const event of history)
    expect(event.draft).not.toHaveProperty('history');
  await expect(
    controller.update(id, actor, { status: 'Applied', revision: 2 }),
  ).rejects.toThrow('Invalid feedback transition');
});
