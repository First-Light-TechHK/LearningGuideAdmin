import { ConflictException } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { FeedbackController } from '../src/ai/feedback.controller';
import type { KnowledgeClient } from '../src/ks/contract/knowledge-client';
import { PrismaService } from '../src/prisma/prisma.service';

const postgres = process.env.TUTOR_FEEDBACK_PG_TEST === '1' ? test : test.skip;

postgres(
  'feedback PostgreSQL intake, list, detail and review preserve the snapshot',
  async () => {
    const url = new URL(process.env.DATABASE_URL!);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
      throw new Error('This test requires loopback PostgreSQL');
    const prisma = new PrismaService();
    const rollback = new Error('Rollback isolated feedback test transaction');
    try {
      await expect(
        prisma.$transaction(
          async (tx) => {
            const migration = readFileSync(
              'prisma/migrations/20261120000000_ai_tutor_feedback/migration.sql',
              'utf8',
            );
            for (const sql of migration
              .split(';')
              .map((value) => value.trim())
              .filter(Boolean)) {
              await tx.$executeRawUnsafe(
                sql.replace(/^CREATE TABLE /, 'CREATE TEMP TABLE '),
              );
            }
            const course = { id: 'mapped-course', title: 'Modeling Life' };
            const knowledge = {
              resolveLearnerTutor: () => Promise.resolve(course),
              getCourseByExternalId: () => Promise.resolve(course),
              listCourses: () => Promise.resolve([course]),
            } as unknown as KnowledgeClient;
            const controller = new FeedbackController(
              tx as unknown as PrismaService,
              knowledge,
            );
            const input = {
              reporterId: 'internal-test',
              conversationId: 'conversation',
              externalId: 'modeling-life',
              scope: 'range',
              reason: 'unclear',
              lesson: 'Lesson A',
              note: 'Initial explanation',
              turns: [
                {
                  id: 'first',
                  question: 'Question A',
                  answer: 'First answer',
                  mode: 'LECTURE',
                },
                {
                  id: 'second',
                  question: 'Question B',
                  answer: 'Second answer',
                  mode: 'SOCRATIC',
                  runtime: { releaseId: 'release', requestId: 'run' },
                },
              ],
            };
            const { id } = await controller.create(input);
            await expect(
              controller.create({
                ...input,
                note: 'Retry must not replace note',
              }),
            ).resolves.toEqual({ id });
            await expect(
              controller.list(course.id, 'Question B', 'New', 'SOCRATIC', '7'),
            ).resolves.toMatchObject({
              total: 1,
              items: [{ id, turnCount: 2 }],
              courses: [course],
            });
            await expect(controller.detail(id)).resolves.toMatchObject({
              feedback: input.note,
              answer: 'Second answer',
              turns: input.turns,
            });
            const actor = {
              employee: { employeeId: 'reviewer' },
            } as Parameters<FeedbackController['update']>[1];
            const draft = {
              issue: 'Knowledge gap',
              outcome: 'Classified only',
              status: 'Triaged',
            };
            await expect(
              controller.update(id, actor, { ...draft, revision: 0 }),
            ).resolves.toMatchObject({ revision: 1, status: 'Triaged' });
            await expect(
              controller.update(id, actor, { ...draft, revision: 0 }),
            ).rejects.toThrow(ConflictException);
            await expect(
              controller.update(id, actor, {
                ...draft,
                status: 'Applied',
                revision: 1,
                outcome: 'Knowledge updated',
                verification: 'Tested',
                change: 'New release',
              }),
            ).resolves.toMatchObject({
              revision: 2,
              status: 'Applied',
            });
            const mixed = {
              ...input,
              scope: 'selection',
              courseRef: { source: 'legacy', key: input.externalId },
              note: 'Non-contiguous turns',
              turns: input.turns.map((turn, index) => {
                const requestId = 'request-' + index;
                return {
                  ...turn,
                  turnNumber: index * 2 + 1,
                  runtime: {
                    requestId,
                    trace: {
                      version: 1,
                      run: { requestId, mode: turn.mode, courseId: course.id },
                      progress: [{ stage: 'ok', elapsedMs: 90 }],
                    },
                  },
                };
              }),
            };
            const receipt = await controller.create(mixed);
            await expect(
              controller.create({ ...mixed, note: 'Duplicate' }),
            ).resolves.toEqual(receipt);
            expect(receipt).toMatchObject({ note: mixed.note });
            for (const mode of ['LECTURE', 'SOCRATIC']) {
              const page = await controller.list(
                course.id,
                mixed.note,
                'New',
                mode,
              );
              expect(page).toMatchObject({
                total: 1,
                items: [{ id: receipt.id, modes: ['LECTURE', 'SOCRATIC'] }],
              });
              expect(page.items[0]).not.toHaveProperty('turns');
            }
            await expect(controller.detail(receipt.id)).resolves.toMatchObject({
              turns: mixed.turns,
            });
            await expect(
              controller.update(receipt.id, actor, { ...draft, revision: 0 }),
            ).rejects.toThrow(ConflictException);
            throw rollback;
          },
          { timeout: 10000 },
        ),
      ).rejects.toBe(rollback);
    } finally {
      await prisma.$disconnect();
    }
  },
);
