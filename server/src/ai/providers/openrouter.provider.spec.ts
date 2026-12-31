import {
  OpenRouterHttpError,
  OpenRouterProvider,
  OpenRouterTransportError,
} from './openrouter.provider';
import { LlmTimeoutError } from './llm-provider.interface';

function responseWith(data: string[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const line of data) controller.enqueue(encoder.encode(line));
        controller.close();
      },
    }),
    { status: 200 },
  );
}

function requestBody(request: RequestInit): unknown {
  if (typeof request.body !== 'string') throw new Error('expected JSON body');
  return JSON.parse(request.body) as unknown;
}

describe('OpenRouterProvider', () => {
  const originalFetch = globalThis.fetch;

  it.each([
    'data: {"error":{"message":"private provider detail"}}\n',
    'data: {"choices":[{"error":{"message":"private provider detail"}}]}\n',
    'data: {broken}\n',
    'data: {"choices":[{"finish_reason":"error"}]}\n',
    'data: {"choices":[{"finish_reason":"content_filter"}]}\n',
    'data: {"choices":[{"error":{"code":403}}]}\n',
    'data: {"choices":[{"delta":{"content":"partial"}}]}\n',
  ])('上游错误或缺少结束标记不伪装成功：%s', async (payload) => {
    globalThis.fetch = jest.fn().mockResolvedValue(responseWith([payload]));
    const read = async () => {
      for await (const event of new OpenRouterProvider().streamEvents({
        model: 'model',
        messages: [],
        apiKey: 'test-key',
        baseUrl: 'https://example.invalid',
      })) {
        void event;
      }
    };
    await expect(read()).rejects.toThrow(/LLM 上游/);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('上游拒绝只保留安全机器字段，不泄露错误正文', async () => {
    globalThis.fetch = jest.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            code: 403,
            message: 'private prompt and key',
            metadata: {
              limit_source: 'openrouter_workspace_budget',
              provider_name: 'Google',
              raw: 'private provider detail',
            },
          },
        }),
        { status: 403, headers: { 'Retry-After': '12' } },
      ),
    );
    let failure: unknown;
    try {
      await new OpenRouterProvider()
        .stream({
          model: 'google/gemini-3.5-flash',
          messages: [],
          apiKey: 'test-key',
          baseUrl: 'https://example.invalid',
        })
        .next();
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(OpenRouterHttpError);
    expect(failure).toMatchObject({
      upstreamStatus: 403,
      retryAfterMs: 12000,
      diagnostic:
        'code=403 limitSource=openrouter_workspace_budget provider=Google',
    });
    expect(String(failure)).not.toContain('private');
  });

  it('兼容旧 stream，并从 SSE 读取 usage 与 finish reason 事件', async () => {
    globalThis.fetch = jest
      .fn()
      .mockResolvedValue(
        responseWith([
          'data: {"choices":[{"delta":{"content":"hello"}}]}\n',
          'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n',
          'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":2,"completion_tokens_details":{"reasoning_tokens":1}}}\n',
          'data: [DONE]\n',
        ]),
      );
    const provider = new OpenRouterProvider();
    const events = [];
    for await (const event of provider.streamEvents({
      model: 'model',
      messages: [{ role: 'user', content: 'question' }],
      apiKey: 'test-key',
      baseUrl: 'https://example.invalid',
      temperature: 0.4,
      maxOutputTokens: 500,
      reasoningEffort: 'low',
    }))
      events.push(event);
    expect(events).toEqual([
      { type: 'delta', content: 'hello' },
      {
        type: 'usage',
        usage: { inputTokens: 10, outputTokens: 2, reasoningTokens: 1 },
      },
      { type: 'finish', reason: 'stop' },
    ]);
    const [, request] = (globalThis.fetch as jest.Mock).mock.calls[0] as [
      string,
      RequestInit,
    ];
    expect(requestBody(request)).toMatchObject({
      temperature: 0.4,
      max_tokens: 500,
      stream: true,
      usage: { include: true },
      reasoning: { effort: 'low' },
    });
  });

  it('旧 stream 仍只产出文本 delta', async () => {
    globalThis.fetch = jest
      .fn()
      .mockResolvedValue(
        responseWith([
          'data: {"choices":[{"delta":{"content":"A"}}]}\n',
          'data: {"choices":[{"delta":{"content":"B"},"finish_reason":"stop"}]}\n',
          'data: [DONE]\n',
        ]),
      );
    const provider = new OpenRouterProvider();
    const deltas: string[] = [];
    for await (const delta of provider.stream({
      model: 'model',
      messages: [],
      apiKey: 'test-key',
      baseUrl: 'https://example.invalid',
    }))
      deltas.push(delta);
    expect(deltas).toEqual(['A', 'B']);
    const [, request] = (globalThis.fetch as jest.Mock).mock.calls[0] as [
      string,
      RequestInit,
    ];
    expect(request.signal).toBeUndefined();
    expect(requestBody(request)).not.toHaveProperty('temperature');
  });

  it('解析没有末尾换行符的最后一个 SSE 事件', async () => {
    globalThis.fetch = jest
      .fn()
      .mockResolvedValue(
        responseWith([
          'data: {"choices":[{"delta":{"content":"tail"},"finish_reason":"stop"}]}',
        ]),
      );
    const deltas: string[] = [];
    for await (const delta of new OpenRouterProvider().stream({
      model: 'model',
      messages: [],
      apiKey: 'test-key',
      baseUrl: 'https://example.invalid',
    }))
      deltas.push(delta);
    expect(deltas).toEqual(['tail']);
  });

  it('将取消信号传递给 fetch，并在参数无效时不发起请求', async () => {
    globalThis.fetch = jest
      .fn()
      .mockResolvedValue(responseWith(['data: [DONE]\n']));
    const controller = new AbortController();
    const provider = new OpenRouterProvider();
    const output: string[] = [];
    for await (const delta of provider.stream({
      model: 'model',
      messages: [],
      apiKey: 'test-key',
      baseUrl: 'https://example.invalid',
      signal: controller.signal,
      timeoutMs: 1000,
    }))
      output.push(delta);
    const [, request] = (globalThis.fetch as jest.Mock).mock.calls[0] as [
      string,
      RequestInit,
    ];
    expect(request.signal).toBeInstanceOf(AbortSignal);
    expect(output).toEqual([]);
    await expect(
      provider
        .stream({
          model: 'model',
          messages: [],
          apiKey: 'test-key',
          baseUrl: 'https://example.invalid',
          maxOutputTokens: 0,
        })
        .next(),
    ).rejects.toThrow('invalid LLM stream options');
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it('fetch 失败仅保留有限的网络错误码', async () => {
    const cause = new AggregateError([
      Object.assign(new Error('private socket address'), {
        code: 'ECONNRESET',
      }),
      Object.assign(new Error('private URL'), { code: 'https://private.test' }),
      Object.assign(new Error('private socket address'), {
        code: 'UND_ERR_SOCKET',
      }),
    ]);
    globalThis.fetch = jest
      .fn()
      .mockRejectedValue(new TypeError('fetch failed', { cause }));
    const error = new OpenRouterProvider()
      .stream({
        model: 'model',
        messages: [],
        apiKey: 'test-key',
        baseUrl: 'https://example.invalid',
      })
      .next();

    await expect(error).rejects.toBeInstanceOf(OpenRouterTransportError);
    await expect(error).rejects.toMatchObject({
      message: 'LLM 上游连接中断',
      stage: 'response_headers',
      codes: ['ECONNRESET', 'UND_ERR_SOCKET'],
    });
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])(
    '识别连接超时，调用方同时取消时优先取消 (%s)',
    async (cancelled) => {
      const controller = new AbortController();
      const cause = Object.assign(new Error('private socket address'), {
        code: 'UND_ERR_CONNECT_TIMEOUT',
      });
      globalThis.fetch = jest.fn(() => {
        if (cancelled) controller.abort();
        return Promise.reject(new TypeError('fetch failed', { cause }));
      });
      const result = new OpenRouterProvider()
        .stream({
          model: 'model',
          messages: [],
          apiKey: 'test-key',
          baseUrl: 'https://example.invalid',
          signal: controller.signal,
        })
        .next();
      if (cancelled) {
        await expect(result).rejects.toBe(controller.signal.reason);
      } else {
        await expect(result).rejects.toBeInstanceOf(LlmTimeoutError);
        await expect(result).rejects.toMatchObject({
          stage: 'response_headers',
          codes: ['UND_ERR_CONNECT_TIMEOUT'],
        });
      }
    },
  );

  it('Provider deadline 到期时抛出可识别的 timeout 错误', async () => {
    globalThis.fetch = jest.fn(
      (_: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(new Error('request aborted')),
            { once: true },
          );
        }),
    );
    const provider = new OpenRouterProvider();

    await expect(
      provider
        .stream({
          model: 'model',
          messages: [],
          apiKey: 'test-key',
          baseUrl: 'https://example.invalid',
          timeoutMs: 1,
        })
        .next(),
    ).rejects.toBeInstanceOf(LlmTimeoutError);
  });

  it('通用 Dialogue 连接阶段超时独立于旧总超时', async () => {
    globalThis.fetch = jest.fn(
      (_: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(new Error('request aborted')),
            { once: true },
          );
        }),
    );
    await expect(
      new OpenRouterProvider()
        .stream({
          model: 'model',
          messages: [],
          apiKey: 'test-key',
          baseUrl: 'https://example.invalid',
          connectionTimeoutMs: 10,
        })
        .next(),
    ).rejects.toBeInstanceOf(LlmTimeoutError);
  });

  it('通用 Dialogue 首段及后续闲置分别超时', async () => {
    const openStream = (first: string) =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            if (first) controller.enqueue(new TextEncoder().encode(first));
          },
        }),
        { status: 200 },
      );
    globalThis.fetch = jest.fn().mockResolvedValue(openStream(''));
    const options = {
      model: 'model',
      messages: [],
      apiKey: 'test-key',
      baseUrl: 'https://example.invalid',
      firstTokenTimeoutMs: 10,
      idleTimeoutMs: 10,
    };
    await expect(
      new OpenRouterProvider().stream(options).next(),
    ).rejects.toBeInstanceOf(LlmTimeoutError);

    globalThis.fetch = jest
      .fn()
      .mockResolvedValue(
        openStream('data: {"choices":[{"delta":{"content":"first"}}]}\n'),
      );
    const stream = new OpenRouterProvider().stream(options);
    await expect(stream.next()).resolves.toEqual({
      value: 'first',
      done: false,
    });
    await expect(stream.next()).rejects.toBeInstanceOf(LlmTimeoutError);
  });
});

describe('OpenRouter structured completion', () => {
  const options = {
    model: 'fixture',
    apiKey: 'fixture',
    baseUrl: 'https://fixture.test',
    messages: [],
    schema: {},
  };

  it('classifies a reset before response headers without exposing socket details', async () => {
    const cause = Object.assign(new Error('private socket address'), {
      code: 'ECONNRESET',
    });
    const spy = jest
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new TypeError('fetch failed', { cause }));
    try {
      await expect(
        new OpenRouterProvider().completeStructured(options),
      ).rejects.toMatchObject({
        name: 'OpenRouterTransportError',
        message: 'LLM 上游连接中断',
        stage: 'response_headers',
        codes: ['ECONNRESET'],
      });
    } finally {
      spy.mockRestore();
    }
  });

  it('classifies a timeout while reading the response body', async () => {
    const cause = Object.assign(new Error('private response detail'), {
      code: 'UND_ERR_BODY_TIMEOUT',
    });
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new TypeError('terminated', { cause }));
      },
    });
    const spy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(stream));
    try {
      await expect(
        new OpenRouterProvider().completeStructured(options),
      ).rejects.toMatchObject({
        name: 'LlmTimeoutError',
        stage: 'stream',
        codes: ['UND_ERR_BODY_TIMEOUT'],
      });
    } finally {
      spy.mockRestore();
    }
  });

  it.each([
    [403, 'Not available in your region', {}, 'provider_region_unavailable'],
    [403, 'User location is not supported', {}, 'provider_region_unavailable'],
    [403, 'Not available in your country', {}, 'provider_region_unavailable'],
    [
      403,
      '',
      { limit_source: 'openrouter_workspace_budget' },
      'provider_budget',
    ],
    [403, '', { error_type: 'permission_denied' }, 'provider_auth'],
    [403, 'Unknown rejection', {}, 'provider_forbidden'],
    [403, 'Moderation flag', {}, 'provider_policy'],
    [403, 'Request violates our content policy', {}, 'provider_policy'],
    [403, 'Guardrail budget exceeded', {}, 'provider_budget'],
    [403, 'Guardrail blocked this request', {}, 'provider_policy'],
    [
      403,
      '',
      { raw: '{"error":{"code":"content_filter"}}' },
      'provider_policy',
    ],
    [403, '', { raw: 'an essay on safety policies' }, 'provider_forbidden'],
    [403, '', { raw: '{"error":{"message":"safety"}}' }, 'provider_forbidden'],
    [403, 'Region unavailable', { error_type: 'refusal' }, 'provider_policy'],
    [200, '', { error_type: 'content_policy_violation' }, 'provider_policy'],
    [200, 'Not available in your region', {}, 'provider_region_unavailable'],
  ] as const)(
    'classifies %i structured refusals as safe categories (%s, %j)',
    async (status, message, metadata, failureCategory) => {
      const error = {
        code: 403,
        message: message + ' private prompt',
        metadata: { raw: 'private detail', ...metadata },
      };
      const spy = jest
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(Response.json({ error }, { status }));
      try {
        const failure: unknown = await new OpenRouterProvider()
          .completeStructured(options)
          .catch((e: unknown) => e);
        expect(failure).toBeInstanceOf(OpenRouterHttpError);
        expect(failure).toMatchObject({ failureCategory });
        expect(JSON.stringify(failure)).not.toContain('private');
      } finally {
        spy.mockRestore();
      }
    },
  );

  it.each([
    { message: { refusal: 'private refusal' } },
    { native_finish_reason: 'SAFETY' },
  ])('identifies a refusal even on HTTP 200 and stop', async (choice) => {
    const spy = jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      Response.json({
        choices: [{ finish_reason: 'stop', ...choice }],
      }),
    );
    try {
      const result = await new OpenRouterProvider().completeStructured(options);
      expect(result).toMatchObject({
        finishReason: 'stop',
        providerRefusal: true,
      });
      expect(JSON.stringify(result)).not.toContain('private');
    } finally {
      spy.mockRestore();
    }
  });

  it('redacts a malformed provider response body', async () => {
    const spy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('private non-JSON response'));
    try {
      await expect(
        new OpenRouterProvider().completeStructured(options),
      ).rejects.toMatchObject({
        upstreamStatus: 200,
        diagnostic: 'invalid_json_response',
      });
    } finally {
      spy.mockRestore();
    }
  });

  it('requires schema support and exposes the completion reason', async () => {
    const schema = {
      type: 'object',
      properties: { value: { type: 'string' } },
    };
    const response = Response.json({
      choices: [{ finish_reason: 'length', message: { content: '{"value":' } }],
      usage: {
        prompt_tokens: 100,
        completion_tokens: 25,
        completion_tokens_details: { reasoning_tokens: 20 },
      },
    });
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(response);
    try {
      const provider = new OpenRouterProvider();
      await expect(
        provider.completeStructured({
          model: 'fixture',
          apiKey: 'fixture',
          baseUrl: 'https://fixture.test',
          messages: [],
          schema,
        }),
      ).resolves.toEqual({
        content: '{"value":',
        finishReason: 'length',
        usage: { inputTokens: 100, outputTokens: 25, reasoningTokens: 20 },
      });
      const body = fetchMock.mock.calls[0][1]?.body;
      if (typeof body !== 'string') throw new Error('Expected a JSON request');
      const requestBody: unknown = JSON.parse(body);
      expect(requestBody).toMatchObject({
        stream: false,
        provider: { require_parameters: true },
        response_format: {
          type: 'json_schema',
          json_schema: { strict: true, schema },
        },
      });
    } finally {
      fetchMock.mockRestore();
    }
  });
});
