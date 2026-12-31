import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { check } from './check-architecture.mjs';

// A10: inspect synthetic projects. Nothing from the examples is imported/executed.
function audit(t, modules) {
  const root = mkdtempSync(join(tmpdir(), 'admin-architecture-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'tsconfig.build.json'), JSON.stringify({
    include: ['src'],
    compilerOptions: {
      baseUrl: '.', paths: { '@app/*': ['src/*'] },
      module: 'nodenext', moduleResolution: 'nodenext', target: 'ES2023',
      experimentalDecorators: true, emitDecoratorMetadata: true,
    },
  }));
  for (const [name, source] of Object.entries(modules)) {
    const path = join(root, 'src', name + '.ts');
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, source);
  }
  return check(root).errors;
}

test('A01/A02/A05 resolve aliases, directory barrels and JS extensions to the implementation', t => {
  const errors = audit(t, {
    'ai/run': "import { action } from '@app/common'; action();",
    'common/index': "export { action } from '../pages/load.js';",
    'pages/load': "export function action() {}",
    'backoffice/run': "export * from '../ai/run';",
    'courses/run': "import '../backoffice/run';",
  });
  assert.deepEqual(errors, [
    'A01 backoffice/run.ts -> ai/run.ts',
    'A01 courses/run.ts -> backoffice/run.ts',
    'A02 ai/run.ts -> common/index.ts -> pages/load.ts',
  ]);
});

test('A03/A04 include literal lazy edges and require, reject opaque loads', t => {
  const errors = audit(t, {
    'ai/a': "export const read = () => import('./b');",
    'ai/b': "const svc = require('./a'); export const load = (id: string) => require(id);",
    'ks/action': "export const act = () => import('../ai/b');",
  });
  assert.ok(errors.some(e => /^A03 .*ai\/.* -> ai\/.* -> ai\//.test(e)));
  assert.ok(errors.includes('A01 ks/action.ts -> ai/b.ts'));
  assert.ok(errors.includes('A04 ai/b.ts -> non-literal module load'));
});

test('A06/A10 type-only edges, composition, contracts and async IO are legal', t => {
  const errors = audit(t, {
    'ai/reply': "import type { K } from '../ks/store'; export { api } from '../ks/contract/api'; export type R = K;",
    'ks/contract/api': "export const api = 1;",
    'ks/store': "import { type R } from '../ai/reply'; export type K = { reply: R };",
    'commerce-courses/worker': "export { work } from '../backoffice/lib/work';",
    'backoffice/lib/work': "import { readFile } from 'node:fs/promises'; export const work = () => readFile('x');",
    'app.module': "import './ai/reply'; import './ks/store'; import './backoffice/lib/work';",
    'ai/test.spec': "import '../backoffice/lib/work';",
    'backoffice/tests/mock': "import '../../ai/reply';",
    'scripts/seed': "import { PrismaClient } from '@prisma/client'; new PrismaClient();",
  });
  assert.deepEqual(errors, []);
});

test('A07 creating another pool or Prisma owner fails, even through renamed imports', t => {
  const errors = audit(t, {
    'prisma/prisma.service': "import { PrismaClient } from '@prisma/client'; export class PrismaService extends PrismaClient {}",
    'prisma/prisma.module': "import { PrismaService } from './prisma.service'; export const factory = () => new PrismaService();",
    'pages/copy': "import { PrismaService as DB } from '../prisma/prisma.service'; export const db = new DB();",
    'backoffice/lib/db': "import { Pool } from 'pg'; export const pool = new Pool();",
    'commerce-courses/sandbox-write-lock': "import pg from 'pg'; export const pool = new pg.Pool();",
    'courses/read': "import { Pool as P } from 'pg'; export const pool = new P();",
    'ai/stack': "import * as db from '@prisma/client'; export class Other extends db.PrismaClient {}",
    'ai/more': "const { Pool: Native } = require('pg'); new Native();",
  });
  assert.deepEqual(errors, [
    'A07 ai/more.ts -> pg.Pool',
    'A07 ai/stack.ts -> @prisma/client.PrismaClient',
    'A07 courses/read.ts -> pg.Pool',
    'A07 pages/copy.ts -> prisma/prisma.service.ts.PrismaService',
  ]);
});

test('A08 synchronous dependencies of handlers fail while asynchronous alternatives pass', t => {
  const errors = audit(t, {
    'common/files': "import {readFileSync as read} from 'node:fs'; export function get() { return read('x'); }",
    'common/safe': "import {readFile} from 'node:fs/promises'; export const get = () => readFile('x');",
    'pages/report.controller': "export {get} from '../common/files';",
    'pages/safe.controller': "export {get} from '../common/safe';",
    'pages/slow.guard': "const cp = require('node:child_process'); cp.execSync('unused');",
    'tools/init': "import { readFileSync } from 'fs'; readFileSync('startup');",
  });
  assert.equal(errors.length, 2);
  assert.ok(errors.some(e => e.startsWith('A08 pages/report.controller.ts -> common/files.ts')));
  assert.ok(errors.some(e => e.startsWith('A08 pages/slow.guard.ts')));
});

test('A09 contracts cannot re-export implementation through a helper', t => {
  const errors = audit(t, {
    'contracts/public': "export * from '../common/bridge';",
    'common/bridge': "export * from '@app/ai/secret';",
    'ai/secret': 'export const x = 1;',
    'ks/contract/surface': "export * from '../../courses/live';",
    'courses/live': 'export const y = 2;',
  });
  assert.deepEqual(errors, [
    'A09 contracts/public.ts -> common/bridge.ts -> ai/secret.ts',
    'A09 ks/contract/surface.ts -> courses/live.ts',
  ]);
});

test('A02 course numbering can import only appEnvName through the KS snapshot dependency', t => {
  const sample = {
    'ks/published': "export * from '../commerce-courses/lesson-numbering';",
    'backoffice/lib/env': "export const appEnvName = () => 'test'; export const other = () => 1;",
  };
  const file = 'commerce-courses/lesson-numbering';
  const select = "import { appEnvName as current } from '../backoffice/lib/env'; export const name = current();";
  assert.deepEqual(audit(t, { ...sample, [file]: select }), []);
  for (const source of [
    select + "export { other } from '../backoffice/lib/env';",
    "import { other as appEnvName } from '../backoffice/lib/env'; export const name = appEnvName();",
    select + "require('../backoffice/lib/env');",
  ]) {
    const errors = audit(t, { ...sample, [file]: source });
    assert.deepEqual(errors, ['A02 ks/published.ts -> commerce-courses/lesson-numbering.ts -> backoffice/lib/env.ts']);
  }
});
