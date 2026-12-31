import { OpenRouterProvider } from './openrouter.provider';
import { samplingFixture } from './socratic-sampling.fixture';

const original = globalThis.fetch;
function jsonBody(body: RequestInit['body']) {
  if (typeof body !== 'string') throw new Error('expected JSON request');
  return body;
}
const baseUrl = 'https://openrouter.ai/api/v1';
const endpoint = baseUrl + '/chat/completions';
const schema = {
  type: 'object',
  properties: { kind: { type: 'string' } },
  required: ['kind'],
  additionalProperties: false,
};
const opts = {
  baseUrl,
  model: 'deepseek/deepseek-v4.1-flash',
  messages: [],
  apiKey: 'fixture',
  socraticSchema: schema,
};
const first = 'data: {"choices":[{"delta":{"content":"part"}}]}\n';
const last =
  'data: {"choices":[{"finish_reason":"stop"}],"usage":{"prompt_tokens":27,"completion_tokens":4}}\ndata: [DONE]\n';
const encode = (s: string) => new TextEncoder().encode(s);
const read = async (
  p: OpenRouterProvider,
  params: Parameters<typeof p.stream>[0] = opts,
) => {
  let text = '';
  for await (const chunk of p.stream(params)) text += chunk;
  return text;
};
afterEach(() => {
  globalThis.fetch = original;
  jest.restoreAllMocks();
});
describe('N05 R02–R04 stream isolation and serial sample budget', () => {
  it.each([
    ['confirmed', opts, true],
    ['lecture', { ...opts, socraticSchema: undefined }, false],
    ['other model', { ...opts, model: 'fixture' }, false],
    ['other provider', { ...opts, baseUrl: 'https://example.invalid' }, false],
    ['other route', { ...opts, baseUrl: baseUrl + '/custom' }, false],
    [
      'different model version',
      { ...opts, model: opts.model + '-other' },
      false,
    ],
  ] as const)('sends exactly one request for %s', async (_, params, strict) => {
    const send = jest
      .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockResolvedValue(new Response(first + last));
    globalThis.fetch = send;
    expect(await read(new OpenRouterProvider(), params)).toBe('part');
    expect(send).toHaveBeenCalledTimes(1);
    const body = JSON.parse(jsonBody(send.mock.calls[0][1]?.body)) as Record<
      string,
      unknown
    >;
    expect(body.stream).toBe(true);
    if (strict)
      expect(body).toMatchObject({
        provider: { require_parameters: true },
        response_format: {
          type: 'json_schema',
          json_schema: { strict: true, schema },
        },
      });
    else {
      expect(body).not.toHaveProperty('response_format');
      expect(body).not.toHaveProperty('provider');
    }
  });
  it('yields before the sender closes, without cloning or reading ahead', async () => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const response = new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          controller = c;
          c.enqueue(encode(first));
        },
      }),
    );
    const clone = jest.spyOn(response, 'clone');
    globalThis.fetch = jest.fn().mockResolvedValue(response);
    const p = new OpenRouterProvider(),
      sent = jest.fn(),
      metrics = jest.fn(),
      onEvent = jest.fn();
    const restore = samplingFixture(p, endpoint, 1, sent, metrics);
    const stream = p.stream({ ...opts, onEvent });
    expect(await stream.next()).toEqual({ value: 'part', done: false });
    expect(metrics).not.toHaveBeenCalled();
    expect(clone).not.toHaveBeenCalled();
    controller.enqueue(encode(last));
    controller.close();
    expect((await stream.next()).done).toBe(true);
    expect(onEvent).toHaveBeenCalledTimes(2);
    expect(metrics).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 1,
        finish: 'stop',
        usage: { inputTokens: 27, outputTokens: 4 },
      }),
    );
    expect(sent).toHaveBeenCalledTimes(1);
    restore();
  });
  it.each([1, 2, 3, 7, 40])(
    'charges a shared %i across structured, stream and failed requests',
    async (limit) => {
      const send = jest
        .fn()
        .mockRejectedValueOnce(new Error('offline'))
        .mockImplementation(async (_url: string, init: RequestInit) => {
          const body = JSON.parse(jsonBody(init.body)) as { stream?: boolean };
          return Promise.resolve(
            new Response(
              body.stream
                ? first + last
                : JSON.stringify({
                    choices: [
                      { message: { content: '{}' }, finish_reason: 'stop' },
                    ],
                  }),
            ),
          );
        });
      globalThis.fetch = send;
      const p = new OpenRouterProvider(),
        sent = jest.fn(),
        metrics = jest.fn();
      const restore = samplingFixture(p, endpoint, limit, sent, metrics);
      await expect(
        read(p, { ...opts, baseUrl: 'https://example.invalid' }),
      ).rejects.toThrow();
      await expect(read(p)).rejects.toThrow();
      for (let i = 1; i < limit; i++) {
        if (i % 2) await p.completeStructured({ ...opts, schema });
        else await read(p);
      }
      await expect(read(p)).rejects.toThrow();
      await expect(p.completeStructured({ ...opts, schema })).rejects.toThrow();
      expect(sent).toHaveBeenCalledTimes(limit);
      expect(send).toHaveBeenCalledTimes(limit);
      expect(metrics).toHaveBeenCalledTimes(limit);
      restore();
    },
  );
  it.each([0, -1, 41, 1.2, Infinity, NaN])('refuses invalid limit %s', (n) => {
    expect(() =>
      samplingFixture(
        new OpenRouterProvider(),
        endpoint,
        n,
        jest.fn(),
        jest.fn(),
      ),
    ).toThrow(RangeError);
    expect(globalThis.fetch).toBe(original);
  });
  it.each(['response_headers', 'first_token', 'stream'] as const)(
    'preserves %s deadline',
    async (stage) => {
      globalThis.fetch = jest
        .fn()
        .mockImplementation((_url: string, init: RequestInit) => {
          if (stage === 'response_headers')
            return new Promise((_resolve, reject) =>
              init.signal?.addEventListener('abort', () =>
                reject(new Error('aborted')),
              ),
            );
          return Promise.resolve(
            new Response(
              new ReadableStream<Uint8Array>({
                start(c) {
                  if (stage === 'stream') c.enqueue(encode(first));
                },
              }),
            ),
          );
        });
      const p = new OpenRouterProvider(),
        sample = jest.fn();
      const restore = samplingFixture(p, endpoint, 1, jest.fn(), sample);
      await expect(
        read(p, {
          ...opts,
          connectionTimeoutMs: 20,
          firstTokenTimeoutMs: 20,
          idleTimeoutMs: 20,
        }),
      ).rejects.toMatchObject({ stage });
      expect(sample).toHaveBeenCalledWith(
        expect.objectContaining({ id: 1, stage }),
      );
      restore();
    },
  );
  it.each([
    'data: {bad}\n',
    'data: {"error":{"message":"private"}}\n',
    'data: {"choices":[{"finish_reason":"error"}]}\n',
    '',
  ])(
    'aborts interrupted stream without logging partial content %s',
    async (suffix) => {
      globalThis.fetch = jest
        .fn()
        .mockResolvedValue(new Response(first + suffix));
      const p = new OpenRouterProvider(),
        metrics = jest.fn();
      const restore = samplingFixture(p, endpoint, 1, jest.fn(), metrics);
      await expect(read(p)).rejects.toThrow();
      expect(JSON.stringify(metrics.mock.calls)).not.toMatch(
        /part|private|fixture/u,
      );
      restore();
    },
  );
});
