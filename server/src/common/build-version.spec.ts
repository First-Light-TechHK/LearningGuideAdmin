import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { HealthController } from '../health/health.controller';
import { configureApp } from './app-setup';
import { serveBackOfficeUi } from './serve-back-office-ui';
import {
  BUILD_META_NAME,
  readBuildVersion,
  registerVersionRoute,
  setNoStore,
  withBuildMeta,
} from './build-version';

function fakeRes() {
  const headers: Record<string, string> = {};
  let body = '';
  return {
    headers,
    get body() {
      return body;
    },
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = value;
    },
    end(value: string) {
      body = value;
    },
  };
}

describe('build identity', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lg-build-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('changes with the entry document and is stable otherwise', () => {
    writeFileSync(
      join(dir, 'index.html'),
      '<html><script src="/assets/index-AAA.js"></script></html>',
    );
    const first = readBuildVersion(dir);
    expect(first).toMatch(/^[a-f0-9]{16}$/);
    expect(readBuildVersion(dir)).toBe(first);

    // A new build rewrites the hashed asset name, so the identity must move.
    writeFileSync(
      join(dir, 'index.html'),
      '<html><script src="/assets/index-BBB.js"></script></html>',
    );
    expect(readBuildVersion(dir)).not.toBe(first);
  });

  it('reports no identity instead of throwing when there is no front-end build', () => {
    expect(readBuildVersion(dir)).toBeNull();
  });
});

describe('GET /version.json', () => {
  it('is no-store and carries the identity', () => {
    let handler:
      ((req: unknown, res: ReturnType<typeof fakeRes>) => void) | undefined;
    const express = {
      get(path: string, fn: typeof handler) {
        expect(path).toBe('/version.json');
        handler = fn;
      },
    };
    registerVersionRoute(express, 'abcdef1234567890');
    const res = fakeRes();
    handler!(null, res);
    expect(res.headers['cache-control']).toBe(
      'no-store, no-cache, must-revalidate, proxy-revalidate',
    );
    expect(res.headers.pragma).toBe('no-cache');
    expect(res.headers.expires).toBe('0');
    expect(JSON.parse(res.body)).toEqual({ version: 'abcdef1234567890' });
  });

  it('still answers when the service has no front-end build', () => {
    let handler:
      ((req: unknown, res: ReturnType<typeof fakeRes>) => void) | undefined;
    registerVersionRoute({ get: (_p, fn) => void (handler = fn) }, null);
    const res = fakeRes();
    handler!(null, res);
    expect(JSON.parse(res.body)).toEqual({ version: null });
  });
});

describe('entry document build meta', () => {
  const html =
    '<!doctype html><html><head><title>x</title></head><body></body></html>';

  it('names the build the client is actually running', () => {
    const withMeta = withBuildMeta(html, 'abc123');
    expect(withMeta).toContain(
      `<meta name="${BUILD_META_NAME}" content="abc123"`,
    );
    // Injected before </head> so it is parsed before the module script runs.
    expect(withMeta.indexOf(BUILD_META_NAME)).toBeLessThan(
      withMeta.indexOf('</head>'),
    );
  });

  it('is idempotent and leaves a build-less document untouched', () => {
    const withMeta = withBuildMeta(html, 'abc123');
    expect(withBuildMeta(withMeta, 'abc123')).toBe(withMeta);
    expect(withBuildMeta(html, null)).toBe(html);
  });
});

describe('setNoStore', () => {
  it('applies the same headers every caller relies on', () => {
    const res = fakeRes();
    setNoStore(res);
    expect(res.headers['cache-control']).toBe(
      'no-store, no-cache, must-revalidate, proxy-revalidate',
    );
  });
});

async function startAdmin(clientDir: string) {
  const module = await Test.createTestingModule({
    controllers: [HealthController],
    providers: [ConfigService],
  }).compile();
  const app = module.createNestApplication<NestExpressApplication>({
    logger: false,
  });
  configureApp(app);
  serveBackOfficeUi(app, clientDir);
  await app.listen(0, '127.0.0.1');
  return app;
}

describe('route ordering against the SPA fallback', () => {
  const html = '<html><head></head><body><div id="root"></div></body></html>';
  const version = createHash('sha256').update(html).digest('hex').slice(0, 16);
  let dir: string;
  let app: NestExpressApplication;
  let base: string;
  let rootHtml: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'lg-route-'));
    writeFileSync(join(dir, 'index.html'), html);
    writeFileSync(join(dir, 'version.json'), '{"version":"stale"}');
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'assets/index-AAA.js'), 'app();');
    app = await startAdmin(dir);
    base = await app.getUrl();
    rootHtml = await (await fetch(base)).text();
  });

  afterAll(async () => {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('never returns a successful HTML document for missing static assets', async () => {
    for (const file of ['old.js', 'old.css', 'old.woff2']) {
      const response = await fetch(`${base}/assets/${file}`);
      expect(response.status).toBe(404);
      expect(response.headers.get('cache-control')).toContain('no-store');
      expect(await response.text()).toBe('');
    }
  });

  it('answers /version.json as JSON rather than with the SPA document', async () => {
    const response = await fetch(`${base}/version.json`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(response.headers.get('cache-control')).toContain('no-store');
    const body = (await response.json()) as { version: string };
    expect(body.version).toBe(readBuildVersion(dir));
    expect(body.version).toBe(version);
  });

  it.each([
    '/',
    '/index.html',
    '/index.html?reload=1',
    '/en-GB/sign-in',
    '/zh-CN/sign-in',
    '/en-GB/backoffice/sign-in',
    '/zh-CN/backoffice/sign-in',
  ])('serves the same versioned SPA document for GET %s', async (path) => {
    const response = await fetch(base + path);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
    expect(response.headers.get('cache-control')).toContain('no-store');
    const text = await response.text();
    expect(text).toContain('id="root"');
    expect(text).toContain(`<meta name="lg-build" content="${version}"`);
    expect(text.match(/name="lg-build"/g)).toHaveLength(1);
    expect(text).toBe(rootHtml);
  });

  it('returns no body and no-store for HEAD /index.html', async () => {
    const response = await fetch(base + '/index.html', { method: 'HEAD' });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(await response.text()).toBe('');
  });

  it('does not revalidate an old unversioned index.html with 304', async () => {
    const response = await fetch(base + '/index.html', {
      headers: {
        'If-Modified-Since': new Date().toUTCString(),
        'Cache-Control': 'max-age=0',
      },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(await response.text()).toContain(
      `name="lg-build" content="${version}"`,
    );
  });

  it('keeps hashed JavaScript immutable for a year', async () => {
    const response = await fetch(base + '/assets/index-AAA.js');
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('app();');
    expect(response.headers.get('cache-control')).toContain('max-age=31536000');
    expect(response.headers.get('cache-control')).toContain('immutable');
  });

  it('keeps the health controller reachable', async () => {
    const response = await fetch(base + '/api/health');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: 'ok' });
  });

  it.each(['/api', '/api/missing', '/health'])(
    'does not turn GET %s into an SPA success',
    async (path) => {
      const response = await fetch(base + path);
      expect(response.status).toBe(404);
      expect(response.headers.get('content-type')).toContain(
        'application/json',
      );
    },
  );

  it('keeps API-only mode when there is no entry document', async () => {
    const api = await startAdmin(join(dir, 'assets'));
    try {
      const url = await api.getUrl();
      expect((await fetch(url + '/api/health')).status).toBe(200);
      expect((await fetch(url + '/')).status).toBe(404);
      expect((await fetch(url + '/index-AAA.js')).status).toBe(404);
    } finally {
      await api.close();
    }
  });
});
