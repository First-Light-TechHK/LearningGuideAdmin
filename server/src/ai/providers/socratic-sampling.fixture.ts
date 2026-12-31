import type { OpenRouterProvider } from './openrouter.provider';
import type { LlmStructuredResult } from './llm-provider.interface';

type Sample = {
  id: number;
  elapsed: number;
  first?: number;
  finish?: string | null;
  usage?: LlmStructuredResult['usage'];
  stage?: string;
};

// Synthetic, serial acceptance only. No request body, response content or key
// is retained. Charge at dispatch even if the upstream never returns headers.
export function samplingFixture(
  provider: OpenRouterProvider,
  endpoint: string,
  limit: number,
  onSend: (id: number) => void,
  onSample: (value: Sample) => void,
) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 40)
    throw new RangeError('invalid sample budget');
  const send = globalThis.fetch;
  const stream = provider.streamEvents.bind(provider);
  const structured = provider.completeStructured.bind(provider);
  let count = 0;
  const dispatch: typeof fetch = (url, opts) => {
    if (url !== endpoint || count >= limit)
      throw new Error('outside sample budget or endpoint');
    onSend(++count);
    return send(url, { ...opts, redirect: 'error' });
  };
  globalThis.fetch = dispatch;
  const start = () => {
    const t = Date.now();
    const sample: Sample = { id: count + 1, elapsed: 0 };
    return {
      sample,
      first: () => {
        sample.first ??= Date.now() - t;
      },
      end: () => {
        if (sample.id === count)
          onSample({ ...sample, elapsed: Date.now() - t });
      },
    };
  };
  provider.streamEvents = async function* (options) {
    const { sample, first, end } = start();
    try {
      for await (const event of stream(options)) {
        if (event.type === 'delta') first();
        if (event.type === 'usage') sample.usage = event.usage;
        if (event.type === 'finish') sample.finish = event.reason;
        yield event;
      }
    } catch (error) {
      if (
        error instanceof Error &&
        'stage' in error &&
        typeof error.stage === 'string'
      )
        sample.stage = error.stage;
      throw error;
    } finally {
      end();
    }
  };
  provider.completeStructured = async (options) => {
    const { sample, end } = start();
    try {
      const reply = await structured(options);
      sample.finish = reply.finishReason;
      sample.usage = reply.usage;
      return reply;
    } finally {
      end();
    }
  };
  return () => {
    globalThis.fetch = send;
    provider.streamEvents = stream;
    provider.completeStructured = structured;
  };
}
