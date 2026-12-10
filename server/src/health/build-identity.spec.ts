import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

describe('build-time identity artifact', () => {
  it('writes the supplied full SHA, rejects malformed input, and uses null when absent', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lg-build-stamp-'));
    const script = resolve('scripts/write-build-info.cjs');
    const run = (commit: string) =>
      spawnSync(process.execPath, [script], {
        cwd: dir,
        env: { ...process.env, BUILD_COMMIT: commit },
      });
    try {
      const missingEntrypoint = run('a'.repeat(40));
      expect(missingEntrypoint.status).not.toBe(0);
      expect(missingEntrypoint.stderr.toString()).toContain(
        'Missing server entrypoint dist/main.js',
      );

      mkdirSync(join(dir, 'dist'));
      writeFileSync(join(dir, 'dist', 'main.js'), '');
      expect(run('a'.repeat(40)).status).toBe(0);
      expect(
        JSON.parse(readFileSync(join(dir, 'dist/build-info.json'), 'utf8')),
      ).toEqual({ buildCommit: 'a'.repeat(40), sourceDigest: expect.stringMatching(/^[a-f0-9]{64}$/) });
      expect(run('abcdef').status).not.toBe(0);
      expect(run('').status).toBe(0);
      expect(
        JSON.parse(readFileSync(join(dir, 'dist/build-info.json'), 'utf8')),
      ).toEqual({ buildCommit: null, sourceDigest: expect.stringMatching(/^[a-f0-9]{64}$/) });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('attests source-archive contents independently of Git and build output', () => {
    const root = mkdtempSync(join(tmpdir(), 'lg-build-source-'));
    const server = join(root, 'server');
    const script = resolve('scripts/write-build-info.cjs');
    const capture = () => {
      const result = spawnSync(process.execPath, [script], {
        cwd: server,
        env: { ...process.env, BUILD_COMMIT: '' },
      });
      expect(result.stderr.toString()).toBe('');
      expect(result.status).toBe(0);
      return JSON.parse(readFileSync(join(server, 'dist/build-info.json'), 'utf8'));
    };
    try {
      for (const dir of ['server/dist', 'server/src', 'client/src']) {
        mkdirSync(join(root, dir), { recursive: true });
      }
      writeFileSync(join(server, 'dist/main.js'), 'compiled server');
      writeFileSync(join(server, 'src/main.ts'), 'server source');
      writeFileSync(join(root, 'client/src/main.ts'), 'client source');
      const baseline = capture();
      expect(baseline).toEqual({ buildCommit: null, sourceDigest: expect.stringMatching(/^[a-f0-9]{64}$/) });

      writeFileSync(join(server, 'dist/main.js'), 'different build output');
      expect(capture()).toEqual(baseline);

      writeFileSync(join(root, 'client/src/main.ts'), 'different client source');
      const changed = capture();
      expect(changed.sourceDigest).not.toBe(baseline.sourceDigest);

      writeFileSync(join(server, 'src/main.ts'), 'different server source');
      expect(capture().sourceDigest).not.toBe(changed.sourceDigest);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
