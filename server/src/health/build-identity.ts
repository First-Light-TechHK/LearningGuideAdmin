import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Read build-time identity only; runtime environment variables are not evidence. */
export function readBuildIdentity(file = join(__dirname, '..', 'build-info.json')): {
  buildCommit: string | null;
  sourceDigest: string | null;
} {
  try {
    const data = JSON.parse(readFileSync(file, 'utf8')) as {
      buildCommit?: unknown;
      sourceDigest?: unknown;
    };
    return {
      buildCommit: typeof data.buildCommit === 'string' && /^[0-9a-f]{40}$/.test(data.buildCommit)
        ? data.buildCommit
        : null,
      sourceDigest: typeof data.sourceDigest === 'string' && /^[0-9a-f]{64}$/.test(data.sourceDigest)
        ? data.sourceDigest
        : null,
    };
  } catch {
    return { buildCommit: null, sourceDigest: null };
  }
}
