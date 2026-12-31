import type { LlmProvider } from '../providers/llm-provider.interface';
import { OpenRouterProvider } from '../providers/openrouter.provider';
import {
  assessProfessorAnswer,
  type LectureDecision,
} from './professor-qa-coverage';

const flash = 'deepseek/deepseek-v4.1-flash';
const none = '{"coverage":"none","missingRequirements":[]}';

function coverage(
  provider: LlmProvider,
  model = flash,
  ordered = true,
  signal?: AbortSignal,
) {
  const decision: LectureDecision = {
    status: 'not_configured',
    candidateIds: [],
    durationMs: 0,
  };
  const result = assessProfessorAnswer(
    provider,
    { model, apiKey: 'unused', baseUrl: 'https://example.invalid' },
    'What happened?',
    [{ cardId: 'a', question: 'Why?', answerMd: 'Unrelated.' }],
    'en',
    signal,
    undefined,
    (reason) => {
      decision.status = reason;
    },
    ordered ? { checkEquivalence: true, decision } : undefined,
  );
  return { result, decision };
}

function requestBody(init?: RequestInit) {
  if (typeof init?.body !== 'string') throw new Error('Expected JSON request');
  return JSON.parse(init.body) as { reasoning: unknown };
}

function streamResponse(content: string, reason: string) {
  const chunks = [
    { choices: [{ delta: { reasoning: 'private' } }] },
    { choices: [{ delta: { content }, finish_reason: reason }] },
    {
      choices: [],
      usage: {
        prompt_tokens: 220,
        completion_tokens: 1600,
        completion_tokens_details: { reasoning_tokens: 1600 },
      },
    },
  ];
  return new Response(
    chunks.map((chunk) => 'data: ' + JSON.stringify(chunk) + '\n').join('') +
      'data: [DONE]\n',
  );
}

describe('ordered Lecture coverage stream', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('records first nonblank content, zero usage and only safe metadata', async () => {
    const { result, decision } = coverage({
      name: 'fixture',
      async *stream(opts) {
        yield await Promise.resolve('  ');
        yield none;
        opts.onEvent?.({ type: 'usage', usage: { reasoningTokens: 0 } });
        opts.onEvent?.({ type: 'finish', reason: 'private value' });
      },
    });
    await result;
    expect(decision).toMatchObject({
      status: 'coverage_unconfirmed',
      modelCoverage: 'none',
      reasoningTokens: 0,
      finishReason: 'other',
      contentChars: none.length + 2,
    });
    expect(decision.firstContentMs).toBeGreaterThanOrEqual(0);
    expect(decision).not.toHaveProperty('failureReason');
    expect(decision).not.toHaveProperty('inputTokens');
    expect(JSON.stringify(decision)).not.toContain('private');
  });

  it('distinguishes the local character limit from provider truncation', async () => {
    const { result, decision } = coverage({
      name: 'fixture',
      async *stream() {
        yield await Promise.resolve('x'.repeat(12001));
      },
    });
    expect(await result).toBeUndefined();
    expect(decision.failureReason).toBe('output_too_long');
  });

  it('keeps a provider failure separate from a caller cancellation', async () => {
    const provider: LlmProvider = {
      name: 'fixture',
      async *stream() {
        yield await Promise.resolve(' ');
        throw new Error('private');
      },
    };
    const { result, decision } = coverage(provider);
    expect(await result).toBeUndefined();
    expect(decision).toMatchObject({
      status: 'decision_provider_error',
      failureReason: 'provider_error',
      failureStage: 'before_first_content',
    });
    expect(JSON.stringify(decision)).not.toContain('private');
    const cancel = new AbortController();
    const aborted = coverage(provider, flash, true, cancel.signal);
    cancel.abort();
    await expect(aborted.result).rejects.toMatchObject({ name: 'AbortError' });
    expect(aborted.decision).not.toHaveProperty('failureReason');
  });

  it('records an empty L07-style stream without claiming a negative match', async () => {
    const request = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(streamResponse('', 'length'));
    const { result, decision } = coverage(new OpenRouterProvider());
    expect(await result).toBeUndefined();
    expect(request).toHaveBeenCalledTimes(1);
    const body = requestBody(request.mock.calls[0][1]);
    expect(body).toMatchObject({
      model: flash,
      temperature: 0,
      max_tokens: 1600,
      stream: true,
    });
    expect(body.reasoning).toEqual({ enabled: false });
    expect(decision).toMatchObject({
      model: flash,
      reasoningEnabled: false,
      maxOutputTokens: 1600,
      timeoutMs: 10000,
      status: 'invalid_verdict',
      failureReason: 'empty_content',
      contentChars: 0,
      finishReason: 'length',
      inputTokens: 220,
      outputTokens: 1600,
      reasoningTokens: 1600,
    });
    expect(decision).not.toHaveProperty('firstContentMs');
    expect(decision.modelCoverage).toBeUndefined();
    expect(JSON.stringify(decision)).not.toMatch(/private|unused|Unrelated/);
  });

  it.each([
    { model: flash, ordered: false },
    { model: 'google/gemini-3.5-flash', ordered: true },
  ])(
    'preserves the prior policy on $model ordered=$ordered',
    async ({ model, ordered }) => {
      const request = jest
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(streamResponse(none, 'stop'));
      const { result, decision } = coverage(
        new OpenRouterProvider(),
        model,
        ordered,
      );
      await result;
      const body = requestBody(request.mock.calls[0][1]);
      expect(body.reasoning).toEqual({ effort: 'low' });
      expect(decision.status).toBe('coverage_unconfirmed');
    },
  );

  it.each([
    ['   ', 'stop', 'whitespace_only'],
    ['{"coverage":', 'length', 'output_truncated'],
    ['private', 'stop', 'malformed_json'],
    ['null', 'stop', 'invalid_schema'],
    ['{}', 'stop', 'invalid_schema'],
  ])('classifies %s on %s as %s', async (content, reason, failureReason) => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(streamResponse(content, reason));
    const { result, decision } = coverage(new OpenRouterProvider());
    expect(await result).toBeUndefined();
    expect(decision).toMatchObject({
      status: 'invalid_verdict',
      failureReason,
      contentChars: content.length,
    });
    expect(JSON.stringify(decision)).not.toContain('private');
  });

  it.each([
    ['', 'before_first_content'],
    ['{"cardId":', 'during_content'],
  ])('classifies a deadline after "%s" as %s', async (text, failureStage) => {
    const deadline = new AbortController();
    jest.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
    const { result, decision } = coverage({
      name: 'fixture',
      async *stream(opts) {
        if (text) yield await Promise.resolve(text);
        deadline.abort();
        opts.signal?.throwIfAborted();
      },
    });
    expect(await result).toBeUndefined();
    expect(decision).toMatchObject({
      status: 'decision_timeout',
      failureStage,
      contentChars: text.length,
    });
    expect('firstContentMs' in decision).toBe(!!text);
    expect(decision).not.toHaveProperty('reasoningTokens');
    expect(decision).not.toHaveProperty('finishReason');
  });
});
