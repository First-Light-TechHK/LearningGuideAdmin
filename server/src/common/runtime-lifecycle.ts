import type { IncomingMessage, Server, ServerResponse } from 'node:http';

// Standalone consumers have no HTTP bootstrap. The serving process closes
// admission before Nest initializes its providers and opens it after listen.
let phase: 'starting' | 'ready' | 'draining' = 'ready';

export function acceptingWork(): boolean {
  return phase === 'ready';
}

export function beginStartup(): void {
  phase = 'starting';
}

const starters = new Set<() => void>();
export function whenReady(start: () => void): () => void {
  if (acceptingWork()) start();
  else if (phase === 'starting') starters.add(start);
  return () => starters.delete(start);
}

export function markReady(): void {
  if (phase !== 'starting') return;
  phase = 'ready';
  for (const start of starters) start();
  starters.clear();
}

export function admitRequest(
  _request: IncomingMessage,
  response: ServerResponse,
  next: () => void,
): void {
  if (acceptingWork()) return next();
  response.writeHead(503, { Connection: 'close', 'Cache-Control': 'no-store' });
  response.end();
}

export function installDrain(server: Server): void {
  server.on('request', (_request, response) => {
    response.once('finish', () => {
      if (phase === 'draining') setImmediate(() => server.closeIdleConnections());
    });
  });
  function stop() {
    if (phase === 'draining') return;
    phase = 'draining';
    starters.clear();
    // Nest awaits its destroy hooks before closing the listener. Stop new
    // connections immediately and let those hooks finish with live pools.
    setTimeout(() => {
      console.error('Admin shutdown deadline exceeded');
      process.exit(1);
    }, 10_000).unref();
    server.close();
  }
  // Nest re-raises the original signal after disposal.
  process.prependOnceListener('SIGTERM', stop);
  process.prependOnceListener('SIGINT', stop);
}
