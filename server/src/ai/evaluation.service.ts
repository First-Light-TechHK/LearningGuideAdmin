import { acceptingWork } from '../common/runtime-lifecycle';
import {
  KNOWLEDGE_CLIENT,
  type KnowledgeClient,
} from '../ks/contract/knowledge-client';
import {
  assertTutorReleaseReady,
  loadTutorRelease,
} from './tutor/course-context';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { EvaluationSessions } from './evaluation-sessions';
import { randomUUID } from 'node:crypto';
import type { Pool, QueryResultRow } from 'pg';
export interface EvaluationDatabase {
  pool: () => Pool;
  query: <T extends QueryResultRow>(
    sql: string,
    params?: readonly unknown[],
  ) => Promise<T[]>;
}
import { AiChatService } from './ai-chat.service';
import { AiConfigService } from './ai-config.service';
import {
  createResults,
  EvaluationKind,
  EvaluationLocale,
  EvaluationMode,
  EvaluationQuestion,
  EvaluationResult,
  stopResults,
  validateQuestions,
} from './evaluation-contract';
import { EvaluationSnapshot } from './evaluation-execution';
import {
  AI_CHAT,
  historicalRunningSolution,
  isRunningSolution,
  type RunningSolutionInput,
} from '../common/tutor-running-solution';

export interface EvaluationConfig {
  courseId: string;
  releaseId: string;
  model: string;
  runningSolution: RunningSolutionInput;
  locale?: EvaluationLocale;
  modes: EvaluationMode[];
  kind: EvaluationKind;
}
export interface EvaluationTask {
  id: string;
  name?: string;
  owner: string;
  status: 'queued' | 'running' | 'stopping' | 'stopped' | 'completed';
  config: EvaluationConfig;
  questions: EvaluationQuestion[];
  results: EvaluationResult[];
  snapshots: Partial<Record<EvaluationMode, EvaluationSnapshot>>;
  createdAt: string;
}
type Row = {
  id: string;
  owner: string;
  status: EvaluationTask['status'];
  payload: Omit<EvaluationTask, 'id' | 'owner' | 'status'>;
};
const unpack = (row: Row): EvaluationTask => ({
  ...row.payload,
  config: {
    ...row.payload.config,
    runningSolution: historicalRunningSolution(
      row.payload.config.runningSolution,
    ),
  },
  id: row.id,
  owner: row.owner,
  status: row.status,
});

@Injectable()
export class EvaluationService implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setTimeout>;
  private closed = false;
  private running?: Promise<void>;
  private active?: AbortController;
  readonly sessions: EvaluationSessions;
  private readonly logger = new Logger(EvaluationService.name);
  constructor(
    @Inject('EVALUATION_DB') private readonly db: EvaluationDatabase,
    private readonly chat: AiChatService,
    private readonly configs: AiConfigService,
    @Inject(KNOWLEDGE_CLIENT) private readonly knowledge: KnowledgeClient,
  ) {
    this.sessions = new EvaluationSessions(db);
  }

  onModuleInit() {
    this.schedule();
  }
  async onModuleDestroy() {
    this.closed = true;
    clearTimeout(this.timer);
    this.active?.abort();
    await this.running;
  }
  private schedule() {
    if (this.closed) return;
    this.timer = setTimeout(() => {
      this.running = this.tick()
        .catch((e: unknown) =>
          this.logger.error(
            e instanceof Error ? e.message : 'Evaluation worker failed',
          ),
        )
        .finally(() => this.schedule());
    }, 2000);
    this.timer.unref();
  }
  async list(owner: string) {
    const rows = await this.db.query<Row>(
      `SELECT id,owner,status,(payload - 'snapshots' - 'questions' - 'results') || '{"results":[]}'::jsonb AS payload FROM ai_evaluation_tasks WHERE owner=$1 ORDER BY created_at DESC LIMIT 50`,
      [owner],
    );
    return rows.map(unpack);
  }
  async get(owner: string, id: string) {
    const rows = await this.db.query<Row>(
      'SELECT id,owner,status,payload FROM ai_evaluation_tasks WHERE owner=$1 AND id=$2',
      [owner, id],
    );
    if (!rows[0]) throw new NotFoundException('TASK_NOT_FOUND');
    return unpack(rows[0]);
  }

  async rename(owner: string, id: string, value: unknown) {
    const name = typeof value === 'string' ? value.trim() : '';
    if (
      !name ||
      name.length > 80 ||
      [...name].some((char) => {
        const code = char.charCodeAt(0);
        return code < 32 || code === 127;
      })
    ) {
      throw new BadRequestException(
        '任务名称须为 1–80 个字符，且不能包含控制字符',
      );
    }
    const rows = await this.db.query<{ id: string }>(
      "UPDATE ai_evaluation_tasks SET payload=payload || jsonb_build_object('name', $1::text) WHERE id=$2 AND owner=$3 RETURNING id",
      [name, id, owner],
    );
    if (!rows.length) throw new NotFoundException('TASK_NOT_FOUND');
    return { id, name };
  }
  async create(
    owner: string,
    config: EvaluationConfig,
    questions: EvaluationQuestion[],
    source?: Buffer,
    restart?: EvaluationTask,
    submissionKey: string = randomUUID(),
  ) {
    if (
      !config ||
      !isRunningSolution(config.runningSolution) ||
      (config.locale !== undefined &&
        !['zh-CN', 'en-GB'].includes(config.locale)) ||
      !Array.isArray(config.modes) ||
      !Array.isArray(questions)
    )
      throw new BadRequestException('INVALID_CONFIG');
    if (!restart && config.modes.length !== 1)
      throw new BadRequestException('INVALID_MODES');
    const errors = validateQuestions(questions, config.modes, config.kind);
    if (errors.length) throw new BadRequestException(errors.join('; '));
    const release = await loadTutorRelease(
      this.knowledge,
      config.courseId,
      config.releaseId,
    );
    if (
      release.teachingPackage === undefined ||
      config.modes.includes('SOCRATIC')
    )
      assertTutorReleaseReady(release, 'wiki');
    config = { ...config, runningSolution: AI_CHAT };
    if (!this.configs.availableModels().includes(config.model))
      throw new BadRequestException('MODEL_UNAVAILABLE');
    const snapshots = restart?.snapshots ?? (await this.snapshot(config));
    const task: EvaluationTask = {
      id: randomUUID(),
      owner,
      status: 'queued',
      config,
      questions,
      snapshots,
      results: createResults(questions, config.modes),
      createdAt: new Date().toISOString(),
    };
    const { id, status, owner: taskOwner, ...payload } = task;
    const inserted = await this.db.query<{ id: string }>(
      'INSERT INTO ai_evaluation_tasks(id,owner,status,payload,source,submission_key) VALUES($1,$2,$3,$4::jsonb,$5,$6) ON CONFLICT(owner,submission_key) DO NOTHING RETURNING id',
      [
        id,
        taskOwner,
        status,
        JSON.stringify(payload),
        source ?? null,
        submissionKey,
      ],
    );
    if (!inserted.length) {
      const existing = await this.db.query<{ id: string }>(
        'SELECT id FROM ai_evaluation_tasks WHERE owner=$1 AND submission_key=$2',
        [owner, submissionKey],
      );
      return this.get(owner, existing[0].id);
    }
    return task;
  }
  async snapshot(config: EvaluationConfig) {
    await loadTutorRelease(this.knowledge, config.courseId, config.releaseId);
    if (!this.configs.availableModels().includes(config.model))
      throw new BadRequestException('MODEL_UNAVAILABLE');
    const snapshots: EvaluationTask['snapshots'] = {};
    for (const mode of config.modes) {
      const run = await this.configs.resolveTutorRun(
        config.courseId,
        config.releaseId,
        mode,
      );
      const { apiKey: omitted, ...runtime } = run.runtime;
      void omitted;
      snapshots[mode] = {
        ...run,
        runtime: { ...runtime, model: config.model },
        prompts: {
          ...run.prompts,
          systemPrompt: run.prompts.systemPrompt,
        },
        dialoguePrompts: {
          ...run.dialoguePrompts,
          modePrompt: run.dialoguePrompts.modePrompt,
        },
      };
    }
    return snapshots;
  }
  async stop(owner: string, id: string) {
    await this.get(owner, id);
    await this.db.query(
      "UPDATE ai_evaluation_tasks SET status=CASE WHEN status='queued' THEN 'stopped' ELSE 'stopping' END WHERE id=$1 AND owner=$2 AND status IN ('queued','running')",
      [id, owner],
    );
    const task = await this.get(owner, id);
    if (task.status === 'stopped') {
      task.results = stopResults(task.results);
      await this.save(task, 'stopped');
    }
    return task;
  }
  async restart(owner: string, id: string, submissionKey?: unknown) {
    if (
      submissionKey !== undefined &&
      (typeof submissionKey !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          submissionKey,
        ))
    )
      throw new BadRequestException('INVALID_SUBMISSION_KEY');
    const task = await this.get(owner, id);
    if (task.status !== 'stopped' && task.status !== 'completed')
      throw new ConflictException('TASK_STILL_RUNNING');
    return this.create(
      owner,
      task.config,
      task.questions,
      undefined,
      task,
      submissionKey === undefined
        ? undefined
        : `restart:${id}:${submissionKey}`,
    );
  }
  async remove(owner: string, id: string, sourceOnly = false) {
    const task = await this.get(owner, id);
    if (sourceOnly) {
      await this.db.query(
        'UPDATE ai_evaluation_tasks SET source=NULL WHERE id=$1 AND owner=$2',
        [id, owner],
      );
      return;
    }
    if (['running', 'stopping', 'queued'].includes(task.status))
      throw new ConflictException('STOP_TASK_FIRST');
    await this.db.query(
      'DELETE FROM ai_evaluation_tasks WHERE id=$1 AND owner=$2',
      [id, owner],
    );
  }
  private async save(task: EvaluationTask, expected: EvaluationTask['status']) {
    const { id, owner, status, ...payload } = task;
    const rows = await this.db.query(
      // 保留 worker 读到任务后，由用户写入的最新名称。
      "UPDATE ai_evaluation_tasks SET payload=payload || ($1::jsonb - 'name'),status=$2 WHERE id=$3 AND owner=$4 AND status=$5 RETURNING id",
      [JSON.stringify(payload), status, id, owner, expected],
    );
    return rows.length > 0;
  }
  private async tick() {
    const stopping = () => this.closed || !acceptingWork();
    if (stopping()) return;
    const connection = await this.db.pool().connect();
    let locked = false;
    let disconnected = false;
    const lost = () => {
      disconnected = true;
      this.active?.abort();
    };
    connection.on('error', lost);
    try {
      if (stopping()) return;
      const lock = await connection.query<{ locked: boolean }>(
        'SELECT pg_try_advisory_lock(731002001) AS locked',
      );
      locked = lock.rows[0].locked;
      if (!locked || stopping()) return;
      await this.db.query(
        "DELETE FROM ai_evaluation_tasks WHERE created_at < now()-interval '30 days' AND status NOT IN ('running','stopping')",
      );
      if (stopping()) return;
      const rows = await this.db.query<Row>(
        "SELECT id,owner,status,payload FROM ai_evaluation_tasks WHERE status IN ('queued','running','stopping') ORDER BY created_at LIMIT 1",
      );
      if (!rows[0] || stopping()) return;
      const task = unpack(rows[0]);
      const expected = task.status;
      if (expected === 'stopping') {
        task.results = stopResults(task.results);
        task.status = 'stopped';
        await this.save(task, expected);
        return;
      }
      if (expected === 'running') {
        task.results = task.results.map((r) =>
          r.status === 'running'
            ? { ...r, status: 'failed', error: 'EXECUTION_INTERRUPTED' }
            : r,
        );
      }
      task.status = 'running';
      if (!(await this.save(task, expected))) return;
      let lastDispatch = 0;
      for (const result of task.results) {
        const waitMs = 3100 - (Date.now() - lastDispatch);
        if (waitMs > 0)
          await new Promise((resolve) => setTimeout(resolve, waitMs));
        if (stopping() || disconnected) return;
        if ((await this.get(task.owner, task.id)).status !== 'running') break;
        if (stopping() || disconnected) return;
        if (result.status !== 'pending') continue;
        const previous = task.results.filter(
          (r) =>
            r.mode === result.mode &&
            r.conversationId === result.conversationId &&
            r.turn < result.turn,
        );
        if (previous.some((r) => r.status !== 'success')) {
          result.status = 'failed';
          result.error = 'PREVIOUS_TURN_FAILED';
          await this.save(task, 'running');
          continue;
        }
        result.status = 'running';
        if (!(await this.save(task, 'running'))) break;
        if (stopping() || disconnected) {
          // The provider was never called. Avoid marking the pending turn
          // as interrupted on takeover. Never write after losing the lock.
          if (!disconnected) {
            result.status = 'pending';
            await this.save(task, 'running');
          }
          return;
        }
        lastDispatch = Date.now();
        const controller = new AbortController();
        this.active = controller;
        const started = Date.now();
        let polling = false;
        const watcher = setInterval(() => {
          if (polling) return;
          polling = true;
          void this.get(task.owner, task.id)
            .then((current) => {
              if (current.status !== 'running') controller.abort();
            })
            .catch(() => controller.abort())
            .finally(() => {
              polling = false;
            });
        }, 500);
        try {
          for await (const delta of this.chat.streamDialogueTest(
            {
              ...task.config,
              useKnowledge: true,
              mode: result.mode,
              ...(result.mode === 'SOCRATIC' && {
                conversationId: `${task.id}:${result.conversationId}`,
              }),
              message: result.question,
              history: previous.flatMap((r) => [
                { role: 'user' as const, content: r.question },
                {
                  role: 'assistant' as const,
                  content: r.answer,
                  ...(r.lectureTrace ? { lectureTrace: r.lectureTrace } : {}),
                  ...(r.socraticTrace
                    ? { socraticTrace: r.socraticTrace }
                    : {}),
                },
              ]),
            },
            controller.signal,
            {
              batch: true,
              locale: task.config.locale,
              snapshot: task.snapshots[result.mode]!,
            },
            (runtime) => {
              result.lectureTrace = runtime.lectureTrace;
              if (runtime.socraticTrace)
                result.socraticTrace = runtime.socraticTrace;
            },
            task.owner,
          )) {
            result.answer += delta;
          }
          if (controller.signal.aborted)
            throw new Error('EXECUTION_INTERRUPTED');
          if (!result.answer.trim()) throw new Error('EMPTY_ANSWER');
          result.status = 'success';
        } catch (error) {
          result.status = 'failed';
          result.error =
            error instanceof Error ? error.message : 'GENERATION_FAILED';
        } finally {
          clearInterval(watcher);
          this.active = undefined;
          result.latencyMs = Date.now() - started;
        }
        const current = await this.get(task.owner, task.id);
        if (current.status === 'stopping') {
          result.status = 'running';
          task.results = stopResults(task.results);
          task.status = 'stopped';
          await this.save(task, 'stopping');
          return;
        }
        if (!(await this.save(task, 'running'))) {
          if ((await this.get(task.owner, task.id)).status === 'stopping') {
            result.status = 'running';
            task.results = stopResults(task.results);
            task.status = 'stopped';
            await this.save(task, 'stopping');
          }
          return;
        }
      }
      const current = await this.get(task.owner, task.id);
      task.status = current.status === 'stopping' ? 'stopped' : 'completed';
      if (task.status === 'stopped') task.results = stopResults(task.results);
      await this.save(task, current.status);
    } finally {
      try {
        if (locked && !disconnected)
          await connection.query('SELECT pg_advisory_unlock(731002001)');
      } finally {
        connection.off('error', lost);
        connection.release(disconnected);
      }
    }
  }
}
