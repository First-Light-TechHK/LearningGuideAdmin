import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cliPath = path.join(repoRoot, 'scripts/course-package.mjs');

test('export CLI defaults to the current live version accepted by Admin', async (t) => {
  const outputDirectory = await mkdtemp(path.join(os.tmpdir(), 'course-package-cli-'));
  const outputPath = path.join(outputDirectory, 'course.zip');
  const capturePath = path.join(outputDirectory, 'request.json');
  t.after(() => rm(outputDirectory, { recursive: true, force: true }));
  const fetchShimPath = path.join(repoRoot, 'scripts/course-package-test-fetch.mjs');
  const result = await new Promise((resolve) => {
    const child = spawn(process.execPath, [
      '--import',
      fetchShimPath,
      cliPath,
      'export',
      '--base',
      'https://admin-test.invalid',
      '--token',
      'test-token',
      '--course',
      'C001',
      '--out',
      outputPath,
    ], {
      cwd: repoRoot,
      env: { ...process.env, COURSE_PACKAGE_CAPTURE: capturePath },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });

  assert.equal(result.code, 0, `${result.stderr}\n${result.stdout}`);
  assert.deepEqual(JSON.parse(await readFile(capturePath, 'utf8')), { version: 'live' });
  assert.equal(await readFile(outputPath, 'utf8'), 'course-package');
});

test('export CLI accepts the explicit live selector', async (t) => {
  const outputDirectory = await mkdtemp(path.join(os.tmpdir(), 'course-package-live-'));
  const outputPath = path.join(outputDirectory, 'course.zip');
  const capturePath = path.join(outputDirectory, 'request.json');
  t.after(() => rm(outputDirectory, { recursive: true, force: true }));
  const fetchShimPath = path.join(repoRoot, 'scripts/course-package-test-fetch.mjs');
  const result = await new Promise((resolve) => {
    const child = spawn(process.execPath, [
      '--import', fetchShimPath, cliPath, 'export', '--base', 'https://admin-test.invalid',
      '--token', 'test-token', '--course', 'C001', '--version', 'live', '--out', outputPath,
    ], {
      cwd: repoRoot,
      env: { ...process.env, COURSE_PACKAGE_CAPTURE: capturePath },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });

  assert.equal(result.code, 0, `${result.stderr}\n${result.stdout}`);
  assert.deepEqual(JSON.parse(await readFile(capturePath, 'utf8')), { version: 'live' });
  assert.equal(await readFile(outputPath, 'utf8'), 'course-package');
});

test('export CLI rejects legacy version selectors without contacting Admin', async (t) => {
  const outputDirectory = await mkdtemp(path.join(os.tmpdir(), 'course-package-selector-'));
  const capturePath = path.join(outputDirectory, 'request.json');
  t.after(() => rm(outputDirectory, { recursive: true, force: true }));
  const fetchShimPath = path.join(repoRoot, 'scripts/course-package-test-fetch.mjs');
  const result = await new Promise((resolve) => {
    const child = spawn(process.execPath, [
      '--import', fetchShimPath, cliPath, 'export', '--base', 'https://admin-test.invalid',
      '--token', 'test-token', '--course', 'C001', '--version', 'working', '--out',
      path.join(outputDirectory, 'course.zip'),
    ], {
      cwd: repoRoot,
      env: { ...process.env, COURSE_PACKAGE_CAPTURE: capturePath },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });

  assert.equal(result.code, 1);
  assert.match(result.stderr, /only the current live version/);
  await assert.rejects(readFile(capturePath));
});

test('import dry-run uploads the package without confirming a draft import', async (t) => {
  const outputDirectory = await mkdtemp(path.join(os.tmpdir(), 'course-package-import-'));
  const packagePath = path.join(outputDirectory, 'course.zip');
  const uploadPath = path.join(outputDirectory, 'uploaded');
  await writeFile(packagePath, 'course-package');
  t.after(() => rm(outputDirectory, { recursive: true, force: true }));
  const fetchShimPath = path.join(repoRoot, 'scripts/course-package-test-fetch.mjs');
  const result = await new Promise((resolve) => {
    const child = spawn(process.execPath, [
      '--import', fetchShimPath, cliPath, 'import', '--base', 'https://admin-test.invalid',
      '--token', 'test-token', '--file', packagePath, '--dry-run',
    ], {
      cwd: repoRoot,
      env: { ...process.env, COURSE_PACKAGE_IMPORT_CAPTURE: uploadPath },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });

  assert.equal(result.code, 0, `${result.stderr}\n${result.stdout}`);
  assert.equal(await readFile(uploadPath, 'utf8'), 'upload');
  assert.match(result.stdout, /dry-run: not confirming/);
});
