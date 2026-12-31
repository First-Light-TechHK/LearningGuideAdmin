import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { readFeedbackTrace } from './feedback-trace';
import { PrismaService } from '../prisma/prisma.service';
import type { Request } from 'express';
import {
  KNOWLEDGE_CLIENT,
  findLearnerTutor,
  parseTutorCourseRef,
  type KnowledgeClient,
} from '../ks/contract/knowledge-client';

type Obj = Record<string, unknown>;
type Row = {
  id: string;
  record: Obj;
  review: Obj | null;
  revision: number;
  submitted_at: Date;
};
const tags = [
  'Q&A',
  'Definition',
  'Misconception',
  'Teaching Sequence',
  'Assessment',
  'Other',
];
const issues = [
  'Knowledge gap',
  'Teaching strategy',
  'Retrieval issue',
  'Model or technical issue',
  'No issue',
  'Other',
];
const outcomes = [
  'Classified only',
  'Knowledge updated',
  'Prompt updated',
  'AI technical review',
  'No action needed',
];

function object(value: unknown): Obj {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new BadRequestException('Invalid feedback');
  return value as Obj;
}

function field(value: unknown, max: number, required = true): string {
  if (
    typeof value !== 'string' ||
    value.length > max ||
    (required && !value.trim())
  )
    throw new BadRequestException('Invalid feedback field');
  return value;
}

function choice(value: unknown, options: readonly string[]): string {
  const result = field(value, 100);
  if (!options.includes(result))
    throw new BadRequestException('Invalid feedback option');
  return result;
}

function view(row: Row) {
  return {
    ...row.record,
    id: row.id,
    submittedAt: row.submitted_at,
    status: row.review?.status ?? 'New',
    resolvedAt: row.review?.resolvedAt ?? null,
    suggestedAnswer: row.review?.suggestedAnswer ?? null,
    knowledgeUsage: row.review?.knowledgeUsage ?? null,
    revision: row.revision,
    review: row.review,
  };
}

@Controller()
export class FeedbackController {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(KNOWLEDGE_CLIENT) private readonly knowledge: KnowledgeClient,
  ) {}

  @Post('integration/ai-tutor/feedback')
  async create(@Body() raw: unknown) {
    const input = object(raw);
    const reporterId = field(input.reporterId, 100);
    const conversationId = field(input.conversationId, 100);
    const externalId = field(input.externalId, 150);
    const scope = choice(input.scope, ['answer', 'range', 'selection']);
    const selected = scope === 'selection';
    if (
      selected &&
      (input.evaluationId != null || conversationId.startsWith('assessment-'))
    )
      throw new BadRequestException('Invalid feedback source');
    const reason = choice(input.reason, [
      'incorrect',
      'irrelevant',
      'unclear',
      'sources',
      'other',
    ]);
    if (
      !Array.isArray(input.turns) ||
      input.turns.length < 1 ||
      input.turns.length > 10
    )
      throw new BadRequestException('Invalid feedback range');
    let previousNumber = 0;
    const turns = input.turns.map((value: unknown) => {
      const turn = object(value);
      const runtime = turn.runtime == null ? null : object(turn.runtime);
      const mode = choice(turn.mode, ['LECTURE', 'SOCRATIC']);
      const run = runtime && {
        releaseId: field(runtime.releaseId ?? '', 100, false),
        requestId: field(runtime.requestId ?? '', 100, false),
        model: field(runtime.model ?? '', 150, false),
        promptHash: field(runtime.promptHash ?? '', 100, false),
      };
      const turnNumber = selected ? turn.turnNumber : undefined;
      if (turnNumber !== undefined) {
        if (
          typeof turnNumber !== 'number' ||
          !Number.isSafeInteger(turnNumber) ||
          turnNumber <= previousNumber
        )
          throw new BadRequestException('Invalid feedback order');
        previousNumber = turnNumber;
      }
      const answeredAt =
        selected && turn.answeredAt != null
          ? field(turn.answeredAt, 40)
          : undefined;
      if (answeredAt && !Number.isFinite(Date.parse(answeredAt)))
        throw new BadRequestException('Invalid answer time');
      const trace =
        selected && run
          ? readFeedbackTrace(
              runtime?.trace,
              run.requestId,
              mode,
              run.releaseId,
            )
          : undefined;
      return {
        id: field(turn.id, 100),
        question: field(turn.question, 4000),
        answer: field(turn.answer, 60000),
        mode,
        ...(turnNumber !== undefined && { turnNumber }),
        ...(answeredAt && { answeredAt }),
        runtime: run && { ...run, trace },
      };
    });
    const content = selected
      ? turns.map(({ id, question, answer, mode }) => ({
          id,
          question,
          answer,
          mode,
        }))
      : turns;
    if (
      JSON.stringify(content).length > 100000 ||
      new Set(turns.map((turn) => turn.id)).size !== turns.length
    )
      throw new BadRequestException('Invalid feedback range');
    const target = turns[turns.length - 1];
    const key = createHash('sha256')
      .update(
        JSON.stringify([
          reporterId,
          conversationId,
          scope,
          turns.map((turn) => turn.id),
        ]),
      )
      .digest('hex');
    const ref =
      selected && input.courseRef != null ? object(input.courseRef) : undefined;
    const course = await findLearnerTutor(
      this.knowledge,
      externalId,
      parseTutorCourseRef(ref?.source, ref?.key, ref?.knowledgeCourseId),
    );
    if (!course) throw new BadRequestException('Course is not mapped');
    if (
      turns.some(
        ({ runtime }) =>
          runtime?.trace?.run.courseId &&
          runtime.trace.run.courseId !== course.id,
      )
    )
      throw new BadRequestException('Invalid feedback course');
    const record = {
      type: 'Student',
      ...(input.evaluationId &&
      conversationId === 'assessment-' + field(input.evaluationId, 64)
        ? { scenario: 'assessment', evaluationId: input.evaluationId }
        : {}),
      courseId: course.id,
      course: course.title,
      lesson: field(input.lesson ?? '', 250, false) || null,
      reportedBy: `Learner ${createHash('sha256').update(reporterId).digest('hex').slice(0, 10)}`,
      mode: target.mode,
      ...(selected && { modes: [...new Set(turns.map((turn) => turn.mode))] }),
      question: target.question,
      answer: target.answer,
      scope,
      turns,
      turnCount: turns.length,
      reason,
      feedback: field(input.note ?? '', 2000, false),
      context: null,
    };
    const json = JSON.stringify(record);
    const [row] = await this.prisma.$queryRaw<
      { id: string; reason: string; note: string }[]
    >`
      INSERT INTO ai_tutor_feedback (id, dedupe_key, course_id, record)
      VALUES (${randomUUID()}::uuid, ${key}, ${course.id}, ${json}::jsonb)
      ON CONFLICT (dedupe_key) DO UPDATE SET dedupe_key = EXCLUDED.dedupe_key
      RETURNING id, record->>'reason' AS reason, record->>'feedback' AS note
    `;
    return selected
      ? { id: row.id, reason: row.reason, note: row.note }
      : { id: row.id };
  }

  @Get('ai/feedback')
  async list(
    @Query('courseId') courseId = '',
    @Query('search') search = '',
    @Query('status') status = '',
    @Query('mode') mode = '',
    @Query('days') days = '0',
    @Query('page') rawPage = '1',
  ) {
    const page = Number(rawPage);
    if (!Number.isSafeInteger(page) || page < 1 || page > 100000)
      throw new BadRequestException('Invalid page');
    const term = field(search, 200, false).trim();
    const cutoff = Number(days);
    if (![0, 7, 30].includes(cutoff))
      throw new BadRequestException('Invalid period');
    const course = field(courseId, 100, false);
    const modeFilter = field(mode, 20, false);
    const statusFilter = field(status, 20, false);
    const where = this.prisma.$queryRaw<Array<Row & { total: number }>>`
      SELECT id, record - 'turns' - 'answer' - 'question' AS record, review - 'history' AS review, revision, submitted_at, COUNT(*) OVER()::int AS total
      FROM ai_tutor_feedback
      WHERE (${course} = '' OR course_id = ${course})
        AND (${statusFilter} = '' OR COALESCE(review->>'status', 'New') = ${statusFilter})
        AND (${modeFilter} = '' OR ((record->>'mode' = ${modeFilter} OR jsonb_exists(record->'modes', ${modeFilter})) AND record->>'scenario' IS DISTINCT FROM 'assessment') OR (${modeFilter} = 'ASSESSMENT' AND record->>'scenario'='assessment'))
        AND (${cutoff}::int = 0 OR submitted_at >= now() - make_interval(days => ${cutoff}::int))
        AND (${term} = '' OR strpos(lower(concat_ws(' ', id::text, record->>'question', record->>'answer', record->>'feedback', record->>'reason', record->>'reportedBy', record->>'course', record->>'lesson', review->>'suggestedAnswer')), lower(${term})) > 0)
      ORDER BY submitted_at DESC, id DESC OFFSET ${(page - 1) * 5} LIMIT 5
    `;
    const [rows, courses] = await Promise.all([
      where,
      this.knowledge.listCourses({ mappedOnly: true }),
    ]);
    return {
      items: rows.map(view),
      total: rows[0]?.total ?? 0,
      courses: courses.map(({ id, title }) => ({ id, title })),
    };
  }

  private async find(id: string): Promise<Row> {
    if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id))
      throw new NotFoundException('Feedback not found');
    const [row] = await this.prisma.$queryRaw<
      Row[]
    >`SELECT * FROM ai_tutor_feedback WHERE id = ${id}::uuid`;
    if (!row) throw new NotFoundException('Feedback not found');
    return row;
  }

  @Get('ai/feedback/:id')
  async detail(@Param('id') id: string) {
    return view(await this.find(id));
  }

  @Patch('ai/feedback/:id')
  async update(
    @Param('id') id: string,
    @Req() request: Request & { employee?: { employeeId: string } },
    @Body() raw: unknown,
  ) {
    const input = object(raw);
    const row = await this.find(id);
    if (row.record.scope === 'selection')
      throw new ConflictException('Selected conversations are read-only.');
    if (input.revision !== row.revision)
      throw new ConflictException('Feedback changed. Reload and try again.');
    const draft = {
      issue: field(input.issue ?? '', 100, false),
      outcome: field(input.outcome ?? '', 100, false),
      note: field(input.note ?? '', 5000, false).trim(),
      change: field(input.change ?? '', 5000, false).trim(),
      verification: field(input.verification ?? '', 5000, false).trim(),
      expertNote: field(input.expertNote ?? '', 5000, false).trim(),
      suggestedAnswer: field(input.suggestedAnswer ?? '', 12000, false).trim(),
      knowledgeUsage: input.knowledgeUsage
        ? choice(input.knowledgeUsage, tags)
        : null,
    };
    const from =
      typeof row.review?.status === 'string' ? row.review.status : 'New';
    const to = choice(input.status, ['Triaged', 'Applied', 'Dismissed', 'New']);
    const closed = from === 'Applied' || from === 'Dismissed';
    const expertOnly = input.action === 'expert';
    if (
      expertOnly
        ? to !== from
        : closed
          ? to !== 'Triaged' || !draft.note
          : to === 'New' ||
            !issues.includes(draft.issue) ||
            !outcomes.includes(draft.outcome) ||
            (to === 'Triaged' && draft.outcome === 'No action needed') ||
            (to === 'Dismissed' &&
              (!draft.note || draft.outcome !== 'No action needed')) ||
            (to === 'Applied' &&
              (from !== 'Triaged' ||
                !draft.change ||
                !draft.verification ||
                !['Knowledge updated', 'Prompt updated'].includes(
                  draft.outcome,
                )))
    ) {
      throw new BadRequestException('Invalid feedback transition');
    }
    const at = new Date().toISOString();
    const effective = expertOnly
      ? {
          issue: row.review?.issue ?? '',
          outcome: row.review?.outcome ?? '',
          note: row.review?.note ?? '',
          change: row.review?.change ?? '',
          verification: row.review?.verification ?? '',
          expertNote: draft.expertNote,
          suggestedAnswer: draft.suggestedAnswer,
          knowledgeUsage: draft.knowledgeUsage,
        }
      : draft;
    const history: unknown[] = Array.isArray(row.review?.history)
      ? row.review.history
      : [];
    const actor = request.employee?.employeeId;
    const review = {
      ...effective,
      status: to,
      resolvedAt: expertOnly
        ? (row.review?.resolvedAt ?? null)
        : to === 'Applied' || to === 'Dismissed'
          ? at
          : null,
      history: [...history, { from, to, actor, at, draft: effective }],
    };
    const [next] = await this.prisma.$queryRaw<Row[]>`
      UPDATE ai_tutor_feedback SET review = ${JSON.stringify(review)}::jsonb, revision = revision + 1
      WHERE id = ${id}::uuid AND revision = ${row.revision} RETURNING *
    `;
    if (!next)
      throw new ConflictException('Feedback changed. Reload and try again.');
    return view(next);
  }
}
