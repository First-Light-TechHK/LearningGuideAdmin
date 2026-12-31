import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { EmbeddingQueryClient } from './contract/embedding-client';

// The service instance owns one immutable endpoint. Only its key survives
// across requests. No query, vector or turn identifier is stored globally.
const keys = new WeakMap<EmbeddingQueryClient, Buffer>();
const dimensions = 1536;
const lifetimeMs = 120_000;

export interface RemoteTurn {
  id: string;
  token?: string;
}

// Agent and KS can run in separate processes. The Agent holds an opaque
// value between reads. Another KS replica simply computes its own vector.
function transfer(
  source: EmbeddingQueryClient,
  turn: RemoteTurn,
  queryKey: string,
) {
  let secret = keys.get(source);
  if (!secret) {
    secret = randomBytes(32);
    keys.set(source, secret);
  }
  const key = secret;
  const aad = Buffer.from(JSON.stringify([turn.id, queryKey]));
  return {
    read() {
      if (!turn.token || turn.token.length > 17000) return;
      const data = Buffer.from(turn.token, 'base64url');
      if (data.length !== 12 + 16 + 8 + dimensions * 8) return;
      try {
        const cipher = createDecipheriv(
          'aes-256-gcm',
          key,
          data.subarray(0, 12),
        );
        cipher.setAAD(aad);
        cipher.setAuthTag(data.subarray(12, 28));
        const bytes = Buffer.concat([
          cipher.update(data.subarray(28)),
          cipher.final(),
        ]);
        if (bytes.readDoubleLE(0) <= Date.now()) return;
        return Array.from({ length: dimensions }, (_, i) =>
          bytes.readDoubleLE(8 + 8 * i),
        );
      } catch {
        // Expired, foreign or damaged hints never supply evidence.
        return;
      }
    },
    write(vector: number[]) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, nonce);
      cipher.setAAD(aad);
      const bytes = Buffer.alloc(8 + dimensions * 8);
      bytes.writeDoubleLE(Date.now() + lifetimeMs);
      vector.forEach((value, i) => bytes.writeDoubleLE(value, 8 + 8 * i));
      const body = Buffer.concat([cipher.update(bytes), cipher.final()]);
      return Buffer.concat([nonce, cipher.getAuthTag(), body]).toString(
        'base64url',
      );
    },
  };
}

export class TurnEmbeddings {
  private readonly completed = new Map<string, number[]>();
  private readonly pending = new Map<string, Promise<number[]>>();
  token?: string;

  constructor(
    private readonly source: EmbeddingQueryClient,
    private readonly remote?: RemoteTurn,
  ) {}

  client(releaseId: string): EmbeddingQueryClient {
    const model = this.source.model;
    return {
      model,
      embedQuery: async (text, timeoutMs) => {
        const key = JSON.stringify([releaseId, model, text]);
        const saved = this.completed.get(key);
        if (saved) return saved;
        // Never make a 4s QA request wait on the Wiki retry budget.
        const pendingKey = JSON.stringify([key, timeoutMs]);
        const running = this.pending.get(pendingKey);
        if (running) return running;
        const hint = this.remote && transfer(this.source, this.remote, key);
        const restored = hint?.read();
        if (restored) return restored;
        const request = this.source.embedQuery(text, timeoutMs);
        this.pending.set(pendingKey, request);
        try {
          const vector = await request;
          if (vector.length === dimensions && vector.every(Number.isFinite)) {
            this.completed.set(key, vector);
            if (hint) this.token = hint.write(vector);
          }
          return vector;
        } finally {
          this.pending.delete(pendingKey);
        }
      },
    };
  }
}
