import { HttpException, HttpStatus } from '@nestjs/common';

type Phase = 'release' | 'teaching' | 'context' | 'generation';
const CHAT_DEADLINE_MS = 90_000;
type Activity = 'translation' | 'retrieval' | 'matching';
export type LearnerTiming = Partial<
  Record<Phase | Activity | 'firstDelta' | 'firstContent', number>
>;

// Phase durations are sequential. Activities can overlap those phases and one
// another. Parallel calls of the same kind count elapsed time only once.
export class LearnerChatBudget {
  private readonly start = Date.now();
  private phase: Phase = 'release';
  private phaseStart = this.start;
  private readonly timing: LearnerTiming = {};
  private readonly running = new Map<
    Activity,
    { start: number; count: number }
  >();
  private readonly deadline = new AbortController();
  readonly signal: AbortSignal;
  onInterrupted?: () => void;

  constructor(client?: AbortSignal) {
    this.signal = client
      ? AbortSignal.any([client, this.deadline.signal])
      : this.deadline.signal;
  }

  get expired() {
    return (
      this.deadline.signal.aborted &&
      this.signal.reason === this.deadline.signal.reason
    );
  }

  get remainingMs() {
    return Math.max(0, this.start + CHAT_DEADLINE_MS - Date.now());
  }

  enter(phase: Phase) {
    const now = Date.now();
    this.timing[this.phase] = now - this.phaseStart;
    this.phase = phase;
    this.phaseStart = now;
  }

  firstContent() {
    this.timing.firstContent ??= Date.now() - this.phaseStart;
  }

  timed<Args extends unknown[], T>(
    key: Activity,
    operation: (...args: Args) => Promise<T>,
  ) {
    return (...args: Args) => this.measure(key, () => operation(...args));
  }

  private async measure<T>(key: Activity, work: () => Promise<T>): Promise<T> {
    this.signal.throwIfAborted();
    const state = this.running.get(key) ?? { start: Date.now(), count: 0 };
    this.running.set(key, state);
    state.count++;
    try {
      return await work();
    } finally {
      if (--state.count === 0) {
        this.timing[key] = (this.timing[key] ?? 0) + (Date.now() - state.start);
        this.running.delete(key);
      }
    }
  }

  snapshot() {
    const now = Date.now();
    const timing: LearnerTiming = {
      ...this.timing,
      [this.phase]: now - this.phaseStart,
    };
    for (const [key, state] of this.running)
      timing[key] = (timing[key] ?? 0) + (now - state.start);
    return timing;
  }

  // Some storage and retrieval calls cannot be cancelled. Bound the wait for
  // each next() as well as signalling the provider, without blocking on return().
  async *guard(source: AsyncGenerator<string>) {
    const timer = setTimeout(() => {
      this.deadline.abort(
        new HttpException(
          {
            code: 'AI_TUTOR_UPSTREAM_TIMEOUT',
            message: 'AI 服务暂时不可用，请稍后重试',
          },
          HttpStatus.GATEWAY_TIMEOUT,
        ),
      );
    }, CHAT_DEADLINE_MS);
    let interrupt: ((reason: unknown) => void) | undefined;
    const abort = () => {
      interrupt?.(this.signal.reason);
      this.onInterrupted?.();
    };
    this.signal.addEventListener('abort', abort, { once: true });
    try {
      for (;;) {
        this.signal.throwIfAborted();
        const next = await new Promise<IteratorResult<string>>(
          (resolve, reject) => {
            interrupt = reject;
            source.next().then(resolve, reject);
          },
        );
        this.signal.throwIfAborted();
        if (next.done) return;
        this.timing.firstDelta ??= Date.now() - this.start;
        yield next.value;
      }
    } finally {
      clearTimeout(timer);
      this.signal.removeEventListener('abort', abort);
      this.onInterrupted = undefined;
      const closed = source.return(undefined);
      if (this.signal.aborted) void closed.catch(() => undefined);
      else await closed;
    }
  }
}
