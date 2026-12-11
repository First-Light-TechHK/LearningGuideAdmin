import { ConfigService } from '@nestjs/config';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, get, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express = require('express');
import { commerceConfig } from './commerce.config';
import { sendMedia } from './media-stream';
import { CourseStorageService } from './storage.service';

const TOTAL = 10 * 1024 * 1024;
const CAP = 8 * 1024 * 1024;

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
}

function close(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}

describe('course media over HTTP with the S3 storage driver', () => {
  const upstreamCalls: { method?: string; range?: string }[] = [];
  let signalFirstByte: () => void;
  let signalSourceClosed: () => void;
  let firstByteWritten: Promise<void>;
  let sourceClosed: Promise<void>;
  let upstream: Server;
  let media: Server;
  let base: string;
  const originalEnv = process.env;

  beforeEach(async () => {
    process.env = {
      ...originalEnv,
      AWS_ACCESS_KEY_ID: 'local-test-key',
      AWS_SECRET_ACCESS_KEY: 'local-test-secret',
    };
    upstreamCalls.length = 0;
    firstByteWritten = new Promise((resolve) => {
      signalFirstByte = resolve;
    });
    sourceClosed = new Promise((resolve) => {
      signalSourceClosed = resolve;
    });
    upstream = createServer((req, res) => {
      upstreamCalls.push({ method: req.method, range: req.headers.range });
      if (req.method === 'HEAD') {
        res.setHeader('Content-Length', TOTAL);
        res.setHeader('ETag', '"fixture"');
        res.end();
        return;
      }
      const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? '');
      if (range) {
        const [, rawStart, rawEnd] = range;
        const start = Number(rawStart),
          end = Number(rawEnd);
        const body = Buffer.alloc(end - start + 1, start % 251);
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${TOTAL}`,
          'Content-Length': body.length,
        });
        res.end(body);
        return;
      }
      res.once('close', signalSourceClosed);
      res.setHeader('Content-Length', TOTAL);
      res.write(Buffer.from('first'));
      signalFirstByte();
      // Deliberately hold the rest. A consumer that needs the whole object has
      // nothing to return until the storage connection is closed.
    });
    const endpoint = await listen(upstream);
    const storage = new CourseStorageService(
      commerceConfig(
        new ConfigService({
          COURSE_MEDIA_BUCKET: 'course-test',
          S3_ENDPOINT: endpoint,
          S3_FORCE_PATH_STYLE: 'true',
        }),
      ),
    );
    const app = express();
    app.use((_req, res) => {
      void sendMedia(res, storage, {
        storageKey: 'course-media/local.mp4',
        extension: 'mp4',
        size: TOTAL,
      }).then(
        (served) => {
          if (!served) res.writeHead(404).end();
        },
        (error: Error) => {
          if (!res.destroyed && !res.headersSent)
            res.writeHead(500).end(String(error));
          else if (!res.destroyed) res.destroy(error);
        },
      );
    });
    media = createServer(app);
    base = await listen(media);
  });

  afterEach(async () => {
    await close(media);
    await close(upstream);
    process.env = originalEnv;
  });

  function request(path: string, init: RequestInit) {
    return fetch(base + path, { ...init, signal: AbortSignal.timeout(1000) });
  }

  it('HEAD and a 416 never fetch an S3 response body', async () => {
    const head = await request('/', { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.headers.get('content-length')).toBe(String(TOTAL));
    expect(await head.text()).toBe('');
    const invalid = await request('/', {
      headers: { Range: `bytes=${TOTAL}-` },
    });
    expect(invalid.status).toBe(416);
    expect(invalid.headers.get('content-range')).toBe(`bytes */${TOTAL}`);
    expect(upstreamCalls).toEqual([{ method: 'HEAD' }, { method: 'HEAD' }]);
  });

  it('sends the first bytes with storage still open and cancels only the disconnected read', async () => {
    let client: ReturnType<typeof get> | undefined;
    const result = new Promise<string>((resolve) => {
      client = get(base, (res) => {
        res.once('data', (bytes: Buffer) => {
          resolve(bytes.toString());
          res.destroy();
        });
      });
      client.on('error', (error) => resolve(error.message));
    });
    try {
      await firstByteWritten;
      const partial = await request('/', { headers: { Range: 'bytes=25-29' } });
      if (partial.status !== 206) throw new Error(await partial.text());
      expect(Buffer.from(await partial.arrayBuffer())).toEqual(
        Buffer.alloc(5, 25),
      );
      expect(
        await Promise.race([
          result,
          new Promise((resolve) =>
            setTimeout(() => resolve('client received nothing'), 350),
          ),
        ]),
      ).toBe('first');
      await Promise.race([
        sourceClosed,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('S3 read still open')), 650),
        ),
      ]);
    } finally {
      client?.destroy();
    }
  });

  it('caps a large suffix at the real tail and returns the matching bytes', async () => {
    const suffix = await request('/', {
      headers: { Range: `bytes=-${TOTAL}` },
    });
    if (suffix.status !== 206) throw new Error(await suffix.text());
    const start = TOTAL - CAP;
    expect(suffix.headers.get('content-range')).toBe(
      `bytes ${start}-${TOTAL - 1}/${TOTAL}`,
    );
    expect(suffix.headers.get('content-length')).toBe(String(CAP));
    const tail = Buffer.from(await suffix.arrayBuffer());
    expect(tail.length).toBe(CAP);
    expect(tail.at(-1)).toBe(start % 251);
    expect(upstreamCalls.at(-1)?.range).toBe(`bytes=${start}-${TOTAL - 1}`);
  });
});

it('uses one local file size and opens the requested bytes after authorization', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'course-media-http-'));
  const app = express();
  const server = createServer(app);
  try {
    const storage = new CourseStorageService(
      commerceConfig(
        new ConfigService({
          COURSE_MEDIA_ROOT: root,
          COURSE_PACKAGE_ROOT: root,
          COURSE_MEDIA_BUCKET: '',
        }),
      ),
    );
    const storageKey = 'course-media/local.mp4';
    await storage.putMedia(storageKey, Buffer.from('local-fixture'));
    app.use((_req, res) => {
      void sendMedia(res, storage, { storageKey, extension: 'mp4', size: 999 })
        .then((served) => {
          if (!served) res.sendStatus(404);
        })
        .catch(() => {
          if (!res.destroyed) res.sendStatus(500);
        });
    });
    const base = await listen(server);
    const head = await fetch(base, {
      method: 'HEAD',
      headers: { Range: 'bytes=0-4' },
    });
    expect(head.status).toBe(200);
    expect(head.headers.get('content-length')).toBe('13');
    const slice = await fetch(base, { headers: { Range: 'bytes=-7' } });
    expect(slice.status).toBe(206);
    expect(slice.headers.get('content-range')).toBe('bytes 6-12/13');
    expect(await slice.text()).toBe('fixture');
    const full = await fetch(base, {
      headers: { Range: 'bytes=0-4', 'If-Range': '"older-object"' },
    });
    expect(full.status).toBe(200);
    expect(await full.text()).toBe('local-fixture');
  } finally {
    await close(server);
    await rm(root, { recursive: true, force: true });
  }
});
