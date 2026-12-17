import { EventEmitter } from 'node:events';
import { BadGatewayException } from '@nestjs/common';
import type { Response } from 'express';
import { pipeSseWithAbort } from './sse-stream';

function responseEmitter() {
  const emitter = new EventEmitter();
  const methods = {
    status: jest.fn().mockReturnThis(),
    set: jest.fn().mockReturnThis(),
    flushHeaders: jest.fn(),
    write: jest.fn().mockReturnValue(true),
    end: jest.fn(),
  };
  const response = Object.assign(emitter, methods);
  return { emitter, response: response as unknown as Response, ...methods };
}

describe('pipeSseWithAbort', () => {
  it('首段前的上游错误保留 HTTP 状态，首段后的错误通过 SSE 返回', async () => {
    const early = responseEmitter();
    const error = new BadGatewayException({
      code: 'AI_TUTOR_UPSTREAM_UNAVAILABLE',
      message: 'Try again.',
    });
    await expect(
      pipeSseWithAbort(async function* () {
        yield await Promise.reject(error);
      }, early.response),
    ).rejects.toBe(error);
    expect(early.flushHeaders).not.toHaveBeenCalled();
    expect(early.write).not.toHaveBeenCalled();

    const partial = responseEmitter();
    await pipeSseWithAbort(async function* () {
      await Promise.resolve();
      yield 'partial';
      throw error;
    }, partial.response);
    expect(partial.status).toHaveBeenCalledWith(200);
    expect(partial.write).toHaveBeenCalledTimes(2);
    expect(partial.write).toHaveBeenLastCalledWith(
      'data: {"error":"Try again."}\n\n',
    );
  });

  it('aborts upstream work when the client closes during first response wait', async () => {
    const { emitter, response, end } = responseEmitter();
    let signal: AbortSignal | undefined;
    const generator = (requestSignal: AbortSignal) => {
      signal = requestSignal;
      return (async function* () {
        await new Promise<void>((resolve) => {
          requestSignal.addEventListener('abort', () => resolve(), {
            once: true,
          });
        });
        yield 'cancelled';
      })();
    };
    setImmediate(() => emitter.emit('close'));

    await pipeSseWithAbort(generator, response);

    expect(signal?.aborted).toBe(true);
    expect(end.mock.calls).toHaveLength(1);
    expect(emitter.listenerCount('close')).toBe(0);
  });

  it('removes the close listener after a normal completion', async () => {
    const { emitter, response, end } = responseEmitter();
    await pipeSseWithAbort(async function* () {
      await Promise.resolve();
      yield 'done';
    }, response);
    expect(emitter.listenerCount('close')).toBe(0);
    expect(end.mock.calls).toHaveLength(1);
  });
});
