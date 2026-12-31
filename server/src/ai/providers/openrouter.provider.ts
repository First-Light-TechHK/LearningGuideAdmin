import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import {
  LlmMessage,
  LlmProvider,
  LlmStreamEvent,
  type LlmStreamFailureStage,
  LlmStreamOptions,
  LlmStructuredOptions,
  LlmStructuredResult,
  LlmTimeoutError,
} from './llm-provider.interface';
import {
  categoryForStatus,
  providerFailure,
  type ProviderFailureCategory,
} from './provider-failure';

export class OpenRouterHttpError extends HttpException {
  constructor(
    readonly upstreamStatus: number,
    readonly diagnostic: string,
    readonly retryAfterMs?: number,
    readonly effectiveStatus = upstreamStatus,
    readonly failureCategory: ProviderFailureCategory = upstreamStatus === 200
      ? 'provider_transient'
      : categoryForStatus(upstreamStatus),
  ) {
    super(`LLM 上游返回 ${upstreamStatus}`, HttpStatus.BAD_GATEWAY);
  }
}

export class OpenRouterTransportError extends Error {
  constructor(
    readonly stage: LlmStreamFailureStage,
    readonly codes: string[],
  ) {
    super('LLM 上游连接中断');
    this.name = 'OpenRouterTransportError';
  }
}

function transportError(
  error: unknown,
  stage: LlmStreamFailureStage,
): OpenRouterTransportError | LlmTimeoutError | undefined {
  // Undici uses these messages when a request or response body fails.
  if (
    !(error instanceof TypeError) ||
    (error.message !== 'fetch failed' && error.message !== 'terminated')
  ) {
    return undefined;
  }
  const cause: unknown = error.cause;
  const causes = [cause];
  if (cause instanceof AggregateError) {
    const nested: unknown[] = cause.errors;
    causes.push(...nested.slice(0, 3));
  }
  const codes = new Set<string>();
  for (const item of causes) {
    if (
      typeof item === 'object' &&
      item !== null &&
      'code' in item &&
      typeof item.code === 'string' &&
      /^[A-Z][A-Z0-9_]{1,47}$/.test(item.code)
    ) {
      codes.add(item.code);
    }
  }
  const diagnosticCodes = [...codes];
  return diagnosticCodes.some(
    (code) =>
      code === 'ETIMEDOUT' ||
      /^UND_ERR_(CONNECT|HEADERS|BODY)_TIMEOUT$/.test(code),
  )
    ? new LlmTimeoutError(stage, diagnosticCodes)
    : new OpenRouterTransportError(stage, diagnosticCodes);
}

function safeDiagnostic(value: unknown): string | undefined {
  return typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,80}$/.test(value)
    ? value
    : undefined;
}

async function openRouterError(res: Response): Promise<OpenRouterHttpError> {
  // 只保留上游机器字段；错误正文可能含用户输入或凭据，不写日志。
  let diagnostic = '';
  let failureCategory = categoryForStatus(res.status);
  try {
    const payload = (await res.json()) as {
      error?: {
        code?: unknown;
        type?: unknown;
        metadata?: Record<string, unknown>;
      };
    };
    failureCategory = providerFailure(
      res.status,
      payload.error,
    ).failureCategory;
    const code = payload.error?.code;
    const fields = {
      code: safeDiagnostic(
        typeof code === 'number' || typeof code === 'string'
          ? String(code)
          : undefined,
      ),
      type: safeDiagnostic(payload.error?.type),
      limitSource: safeDiagnostic(payload.error?.metadata?.limit_source),
      errorType: safeDiagnostic(payload.error?.metadata?.error_type),
      provider: safeDiagnostic(payload.error?.metadata?.provider_name),
    };
    diagnostic = Object.entries(fields)
      .filter((entry): entry is [string, string] => !!entry[1])
      .map(([name, value]) => `${name}=${value}`)
      .join(' ');
  } catch {
    // 非 JSON 错误仍保留 HTTP 状态，供日志区分。
  }
  const delay = res.headers?.get('retry-after')?.trim();
  const ms = delay
    ? /^\d+$/.test(delay)
      ? Number(delay) * 1000
      : Date.parse(delay) - Date.now()
    : undefined;
  return new OpenRouterHttpError(
    res.status,
    diagnostic,
    ms && ms > 0 && Number.isFinite(ms) ? ms : undefined,
    res.status,
    failureCategory,
  );
}

function generationSettings(opts: LlmStreamOptions) {
  const { reasoningEffort: effort, reasoningEnabled: enabled } = opts;
  return {
    temperature: opts.temperature,
    max_tokens: opts.maxOutputTokens,
    reasoning:
      effort === undefined && enabled === undefined
        ? undefined
        : { effort, enabled },
  };
}

async function readWithTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  timeoutMs: number,
  stage: LlmStreamFailureStage,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new LlmTimeoutError(stage)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * OpenRouter 适配器（§4.4.2 第 5 步；§12 事项 #2 拍板：OpenAI 兼容接口）。
 * 走 /chat/completions 流式协议（SSE），不依赖任何厂商 SDK。
 * 同一适配器亦兼容 OpenAI 官方/其他 OpenAI-compatible 端点（改 baseUrl 即可）。
 */
@Injectable()
export class OpenRouterProvider implements LlmProvider {
  readonly name = 'openrouter';

  async completeStructured(
    opts: LlmStructuredOptions,
  ): Promise<LlmStructuredResult> {
    const response = await fetch(`${opts.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${opts.apiKey}`,
      },
      body: JSON.stringify({
        model: opts.model,
        messages: opts.messages,
        stream: false,
        ...generationSettings(opts),
        provider: { require_parameters: true },
        response_format: {
          type: 'json_schema',
          json_schema: {
            name: 'application_feedback',
            strict: true,
            schema: opts.schema,
          },
        },
      }),
      signal: opts.signal,
    }).catch((error: unknown) => {
      opts.signal?.throwIfAborted();
      throw transportError(error, 'response_headers') ?? error;
    });
    if (!response.ok) throw await openRouterError(response);
    const payload = (await response.json().catch((error: unknown) => {
      opts.signal?.throwIfAborted();
      throw (
        transportError(error, 'stream') ??
        new OpenRouterHttpError(response.status, 'invalid_json_response')
      );
    })) as {
      error?: unknown;
      usage?: {
        prompt_tokens?: unknown;
        completion_tokens?: unknown;
        completion_tokens_details?: { reasoning_tokens?: unknown };
      };
      choices?: Array<{
        error?: unknown;
        finish_reason?: unknown;
        native_finish_reason?: unknown;
        message?: { content?: unknown; refusal?: unknown };
      }>;
    } | null;
    const choice = payload?.choices?.[0];
    const refused =
      !!choice?.message?.refusal ||
      choice?.finish_reason === 'content_filter' ||
      /^(?:SAFETY|BLOCKLIST|PROHIBITED_CONTENT|RECITATION|SPII|IMAGE_SAFETY|CONTENT_FILTER)$/i.test(
        safeDiagnostic(choice?.native_finish_reason) ?? '',
      );
    if (payload?.error || choice?.error) {
      const failure = providerFailure(
        response.status,
        payload?.error || choice?.error,
      );
      throw new OpenRouterHttpError(
        response.status,
        'completion_error',
        undefined,
        failure.effectiveStatus,
        refused ? 'provider_policy' : failure.failureCategory,
      );
    }
    const count = (n: unknown) =>
      typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
        ? n
        : undefined;
    const usage = payload?.usage;
    return {
      ...(usage && {
        usage: {
          inputTokens: count(usage.prompt_tokens),
          outputTokens: count(usage.completion_tokens),
          reasoningTokens: count(
            usage.completion_tokens_details?.reasoning_tokens,
          ),
        },
      }),
      content:
        typeof choice?.message?.content === 'string'
          ? choice.message.content
          : '',
      finishReason: safeDiagnostic(choice?.finish_reason) ?? null,
      ...(refused && { providerRefusal: true as const }),
    };
  }

  async *stream(opts: LlmStreamOptions): AsyncGenerator<string> {
    for await (const event of this.streamEvents(opts)) {
      if (event.type === 'delta') yield event.content;
      else opts.onEvent?.(event);
    }
  }

  async *streamEvents(opts: LlmStreamOptions): AsyncGenerator<LlmStreamEvent> {
    if (
      (opts.temperature !== undefined && !Number.isFinite(opts.temperature)) ||
      (opts.maxOutputTokens !== undefined &&
        (!Number.isSafeInteger(opts.maxOutputTokens) ||
          opts.maxOutputTokens < 1)) ||
      (opts.timeoutMs !== undefined &&
        (!Number.isSafeInteger(opts.timeoutMs) || opts.timeoutMs < 1)) ||
      [
        opts.connectionTimeoutMs,
        opts.firstTokenTimeoutMs,
        opts.idleTimeoutMs,
      ].some(
        (value) =>
          value !== undefined && (!Number.isSafeInteger(value) || value < 1),
      )
    )
      throw new TypeError('invalid LLM stream options');
    const timeoutSignal = opts.timeoutMs
      ? AbortSignal.timeout(opts.timeoutMs)
      : undefined;
    const connectionController = opts.connectionTimeoutMs
      ? new AbortController()
      : undefined;
    const connectionTimer = connectionController
      ? setTimeout(() => connectionController.abort(), opts.connectionTimeoutMs)
      : undefined;
    const signal =
      [opts.signal, timeoutSignal, connectionController?.signal].filter(
        (item): item is AbortSignal => !!item,
      ).length > 1
        ? AbortSignal.any(
            [opts.signal, timeoutSignal, connectionController?.signal].filter(
              (item): item is AbortSignal => !!item,
            ),
          )
        : (opts.signal ?? timeoutSignal ?? connectionController?.signal);
    const body = {
      model: opts.model,
      messages: opts.messages satisfies LlmMessage[],
      stream: true,
      usage: { include: true },
      ...generationSettings(opts),
      // Use the same strict format as our existing structured channel only
      // for the verified endpoint/model. Never resend on protocol failure.
      ...(opts.socraticSchema &&
        opts.model === 'deepseek/deepseek-v4.1-flash' &&
        opts.baseUrl.replace(/\/+$/u, '') ===
          'https://openrouter.ai/api/v1' && {
          provider: { require_parameters: true },
          response_format: {
            type: 'json_schema',
            json_schema: {
              name: 'socratic_decision',
              strict: true,
              schema: opts.socraticSchema,
            },
          },
        }),
    };
    let res: Response;
    try {
      res = await fetch(`${opts.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${opts.apiKey}`,
        },
        body: JSON.stringify(body),
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      opts.signal?.throwIfAborted();
      if (timeoutSignal?.aborted || connectionController?.signal.aborted) {
        throw new LlmTimeoutError('response_headers');
      }
      throw transportError(error, 'response_headers') ?? error;
    } finally {
      if (connectionTimer) clearTimeout(connectionTimer);
    }

    if (!res.ok || !res.body) {
      throw await openRouterError(res);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let finishReason: string | null = null;
    let finishEmitted = false;
    let hasContent = false;
    const firstTokenDeadline = opts.firstTokenTimeoutMs
      ? Date.now() + opts.firstTokenTimeoutMs
      : undefined;

    try {
      while (true) {
        let read: ReadableStreamReadResult<Uint8Array>;
        const stage = hasContent ? 'stream' : 'first_token';
        try {
          const readTimeout = hasContent
            ? opts.idleTimeoutMs
            : firstTokenDeadline
              ? Math.max(1, firstTokenDeadline - Date.now())
              : undefined;
          read = readTimeout
            ? await readWithTimeout(reader, readTimeout, stage)
            : await reader.read();
        } catch (error) {
          opts.signal?.throwIfAborted();
          if (timeoutSignal?.aborted) throw new LlmTimeoutError(stage);
          throw transportError(error, stage) ?? error;
        }
        const { done, value } = read;
        if (done) {
          buffer += decoder.decode();
          if (!buffer.trim()) break;
          buffer += '\n';
        } else {
          buffer += decoder.decode(value, { stream: true });
        }
        // 按行解析 SSE：仅消费完整行，残段留在 buffer
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const payload = trimmed.slice(5).trim();
          if (payload === '[DONE]') {
            yield { type: 'finish', reason: finishReason };
            finishEmitted = true;
            return;
          }
          try {
            const parsed = JSON.parse(payload) as {
              error?: unknown;
              usage?: {
                prompt_tokens?: unknown;
                completion_tokens?: unknown;
                completion_tokens_details?: { reasoning_tokens?: unknown };
              };
              choices?: Array<{
                error?: unknown;
                delta?: { content?: string };
                finish_reason?: unknown;
              }>;
            };
            if (
              parsed.error ||
              parsed.choices?.some(
                (choice) =>
                  choice.error ||
                  choice.finish_reason === 'error' ||
                  choice.finish_reason === 'content_filter',
              )
            ) {
              throw new HttpException(
                'LLM 上游生成失败',
                HttpStatus.BAD_GATEWAY,
              );
            }
            const usage = parsed.usage;
            if (
              usage &&
              (usage.prompt_tokens !== undefined ||
                usage.completion_tokens !== undefined)
            ) {
              const inputTokens = usage.prompt_tokens;
              const outputTokens = usage.completion_tokens;
              const reasoningTokens =
                usage.completion_tokens_details?.reasoning_tokens;
              if (
                (inputTokens === undefined ||
                  (Number.isSafeInteger(inputTokens) &&
                    (inputTokens as number) >= 0)) &&
                (outputTokens === undefined ||
                  (Number.isSafeInteger(outputTokens) &&
                    (outputTokens as number) >= 0)) &&
                (reasoningTokens === undefined ||
                  (Number.isSafeInteger(reasoningTokens) &&
                    (reasoningTokens as number) >= 0))
              ) {
                yield {
                  type: 'usage',
                  usage: {
                    ...(inputTokens === undefined
                      ? {}
                      : { inputTokens: inputTokens as number }),
                    ...(outputTokens === undefined
                      ? {}
                      : { outputTokens: outputTokens as number }),
                    ...(reasoningTokens === undefined
                      ? {}
                      : { reasoningTokens: reasoningTokens as number }),
                  },
                };
              }
            }
            const choice = parsed.choices?.[0];
            if (typeof choice?.finish_reason === 'string')
              finishReason = choice.finish_reason;
            const delta = choice?.delta?.content;
            if (typeof delta === 'string' && delta) {
              hasContent = true;
              yield { type: 'delta', content: delta };
            }
          } catch (error) {
            if (error instanceof HttpException) throw error;
            throw new HttpException('LLM 上游生成失败', HttpStatus.BAD_GATEWAY);
          }
        }
        if (done) break;
      }
      if (!finishEmitted) {
        if (finishReason === null)
          throw new HttpException('LLM 上游连接中断', HttpStatus.BAD_GATEWAY);
        yield { type: 'finish', reason: finishReason };
      }
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }
}
