import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { AiChatLogger, type AiChatLogEntry } from '../../src/ai/ai-chat-logger';
import { AiChatService } from '../../src/ai/ai-chat.service';
import { AiConfigService } from '../../src/ai/ai-config.service';
import { CryptoService } from '../../src/ai/crypto.service';
import type { ChatHistoryItemDto } from '../../src/ai/dto/chat-stream.dto';
import { EmbeddingService } from '../../src/ai/embedding/embedding.service';
import type { LlmStreamOptions } from '../../src/ai/providers/llm-provider.interface';
import {
  OpenRouterHttpError,
  OpenRouterProvider,
} from '../../src/ai/providers/openrouter.provider';
import { ProviderRegistry } from '../../src/ai/providers/provider.registry';
import {
  MemoryRateLimitStore,
  RateLimitService,
} from '../../src/ai/rate-limit.service';
import { readSocraticTrace } from '../../src/ai/tutor/socratic-trace';
import { tutorModelPolicy } from '../../src/ai/tutor/model-policy';
import { AI_CHAT } from '../../src/common/tutor-running-solution';
import { PrismaKnowledgeClient } from '../../src/ks/prisma-knowledge.client';
import { PrismaService } from '../../src/prisma/prisma.service';
import { evaluate, report, type Result } from './acceptance';
import { scenarios } from './scenarios';
import { offlineData, offlineReply } from './offline';

class RunLog extends AiChatLogger {
  last?: AiChatLogEntry['socratic'];
  override write(entry: AiChatLogEntry) {
    this.last = entry.socratic;
    return Promise.resolve();
  }
  override writeProgress() {
    return Promise.resolve();
  }
}

class CountedProvider extends OpenRouterProvider {
  constructor(private readonly offline: boolean) {
    super();
  }
  calls = 0;
  error?: string;
  resetError() {
    this.error = undefined;
  }
  override async *streamEvents(opts: LlmStreamOptions) {
    if (this.offline) {
      yield { type: 'delta' as const, content: offlineReply(opts) };
      return;
    }
    if (this.calls >= 60) throw new Error('CALL_LIMIT');
    this.calls++;
    try {
      yield* super.streamEvents({
        ...opts,
        timeoutMs: opts.timeoutMs ?? 30000,
      });
    } catch (e) {
      this.error =
        e instanceof OpenRouterHttpError
          ? `HTTP ${e.upstreamStatus}`
          : e instanceof Error
            ? e.name
            : 'ProviderError';
      throw e;
    }
  }
}

function liveData() {
  const config = new ConfigService();
  const db = new PrismaService();
  const knowledge = new PrismaKnowledgeClient(db, new EmbeddingService(config));
  const configs = new AiConfigService(
    db,
    new CryptoService(config),
    config,
    knowledge,
  );
  return { db, knowledge, configs };
}

export async function run(argv: string[]) {
  const { values: args } = parseArgs({
    args: argv,
    options: {
      cards: { type: 'string' },
      qa: { type: 'string' },
      out: { type: 'string' },
      model: { type: 'string' },
      reviewer: { type: 'string', default: 'openai/gpt-4o-mini' },
      live: { type: 'boolean' },
      offline: { type: 'boolean' },
      case: { type: 'string', multiple: true },
    },
  });
  if (args.offline) {
    if (args.live || args.model || args.cards || args.qa)
      throw new Error('OFFLINE_ARGUMENTS');
    args.cards = 'cards';
    args.qa = 'qa';
    args.reviewer = 'simulator';
  }
  if (!args.cards || !args.qa || !args.out?.endsWith('.md'))
    throw new Error('ARGUMENTS');
  const execute = args.live || args.offline;
  if (execute && existsSync(args.out)) throw new Error('REPORT_EXISTS');
  const dependencies = args.offline ? offlineData() : liveData();
  const { knowledge, configs } = dependencies;
  const provider = new CountedProvider(!!args.offline);
  const log = new RunLog();
  const chat = new AiChatService(
    knowledge,
    configs,
    new ProviderRegistry(provider),
    new RateLimitService(new MemoryRateLimitStore()),
    log,
  );
  const owner = randomUUID();
  const results: Result[] = [];
  try {
    const releases = {
      cards: await knowledge.getRelease(args.cards),
      qa: await knowledge.getRelease(args.qa),
    };
    const selected = scenarios.filter(
      (_, i) => !args.case || args.case.includes(String(i + 1)),
    );
    if (!selected.length || (args.case && selected.length !== args.case.length))
      throw new Error('CASE');
    const cases = selected.map((scenario) => {
      const release = releases[scenario.course];
      const card = release?.socraticPackage?.misunderstandings.find(
        (c) => c.name === scenario.card,
      );
      if (
        !release ||
        !card ||
        !!card.questions.length !== (scenario.course === 'qa')
      )
        throw new Error('RELEASE_CARD');
      return { release, card, scenario };
    });
    const models = new Set(configs.availableModels());
    const sources = new Set<string>();
    for (const { release, card, scenario } of cases) {
      const { courseId, id: releaseId } = release;
      const { prompts, dialoguePrompts, runtime } =
        await configs.resolveTutorRun(courseId, releaseId, 'SOCRATIC');
      const model = args.model ?? runtime.model;
      if (
        !models.has(model) ||
        !models.has(args.reviewer) ||
        model === args.reviewer ||
        runtime.provider !== 'openrouter'
      )
        throw new Error('MODEL');
      sources.add(`${release.versionTag}（${model}）`);
      console.log(scenario.name, release.versionTag, model);
      if (!execute) continue;
      const conversationId = randomUUID();
      const history: ChatHistoryItemDto[] = [];
      const locale = scenario.course === 'qa' ? 'zh-CN' : 'en-GB';
      provider.resetError();
      const result = await evaluate(scenario, card, {
        offline: args.offline,
        async tutor(message) {
          log.last = undefined;
          let answer = '';
          let trace: string | undefined;
          const scope = {
            owner: 'test:' + owner,
            conversationId,
            courseId,
            releaseId,
          };
          for await (const part of chat.streamDialogueTest(
            {
              courseId,
              releaseId,
              conversationId,
              history,
              message,
              mode: 'SOCRATIC',
              model,
              useKnowledge: true,
              runningSolution: AI_CHAT,
            },
            AbortSignal.timeout(60000),
            {
              batch: true,
              locale,
              snapshot: {
                prompts,
                dialoguePrompts,
                runtime: {
                  provider: runtime.provider,
                  baseUrl: runtime.baseUrl,
                  model,
                },
              },
            },
            (meta) => {
              trace = meta.socraticTrace;
            },
            owner,
          ))
            answer += part;
          history.push(
            { role: 'user', content: message },
            { role: 'assistant', content: answer, socraticTrace: trace },
          );
          const context = { ...scope, question: message, answer };
          const state = readSocraticTrace(trace, context);
          const guidance = readSocraticTrace(trace, context, true);
          if (!log.last || (trace && !state && !guidance))
            throw new Error('TRACE');
          return {
            answer,
            log: log.last,
            pending: state?.questionId ?? guidance?.question,
            prompted: state?.clarified ?? !!guidance?.firstAttempt,
            check: state?.correctionCheck?.source,
            returnQuestion: state?.returnTo?.question,
          };
        },
        async generate(instruction, data) {
          const policy = tutorModelPolicy(args.reviewer, 'SOCRATIC');
          let text = '';
          for await (const delta of provider.stream({
            ...runtime,
            ...policy,
            model: args.reviewer,
            temperature: 0,
            maxOutputTokens: 768,
            messages: [
              { role: 'system', content: instruction },
              { role: 'user', content: JSON.stringify(data) },
            ],
          }))
            text += delta;
          return text;
        },
      });
      if (provider.error) {
        if (result.status === '通过') result.status = '未判定';
        result.review += `（调用异常 ${provider.error}）`;
      }
      results.push(result);
      console.log(
        result.status,
        result.turns.map((t) => t.action),
        provider.error ?? '',
        provider.calls,
      );
    }
    if (execute) {
      await writeFile(
        args.out,
        report(
          results,
          args.offline
            ? '本地样例课程与预设模型输出，未调用外部模型。仅验证程序流程，不评估真实模型的理解、生成和判分质量。'
            : `${[...sources].join('、')}。学生模拟和教学复核使用 ${args.reviewer}，本次共发起 ${provider.calls} 次对话模型请求。`,
          args.offline,
        ),
        { flag: 'wx' },
      );
    }
    return results;
  } finally {
    await dependencies.db?.$disconnect();
  }
}

if (require.main === module)
  void run(process.argv.slice(2))
    .then((results) => {
      if (results.some((r) => r.status !== '通过')) process.exitCode = 1;
    })
    .catch((error: unknown) => {
      console.error(
        'Socratic evaluation:',
        error instanceof Error && /^[A-Z_]+$/.test(error.message)
          ? error.message
          : error instanceof Error
            ? error.name
            : 'ERROR',
      );
      process.exitCode = 2;
    });
