import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { get, type IncomingMessage } from 'node:http';
import { createInterface } from 'node:readline';
import { HealthController } from '../health/health.controller';
import { acceptingWork, beginStartup, markReady } from './runtime-lifecycle';

it('withholds health and job intake until startup completes', () => {
  const health = new HealthController({ get: () => 'DEV' } as never);
  beginStartup();
  expect(acceptingWork()).toBe(false);
  expect(() => health.check()).toThrow();
  markReady();
  expect(health.check().status).toBe('ok');
});

it('stops admission before Nest destruction and disconnects after the active response', async () => {
  // A separate process exercises real OS signals and the framework's own
  // HTTP disposal. Only the database transport is a double.
  const child = spawn(
    process.execPath,
    [
      '--require', 'ts-node/register/transpile-only', '-e',
      `
      const { Module } = require('@nestjs/common');
      const { NestFactory } = require('@nestjs/core');
      const { PrismaService } = require('./src/prisma/prisma.service');
      const runtime = require('./src/common/runtime-lifecycle');
      const provider = Object.create(PrismaService.prototype);
      provider.$connect = async () => {};
      provider.$disconnect = async () => console.info('disconnected');
      class Fixture {}
      Module({ providers: [{provide: PrismaService, useValue: provider}] })(Fixture);
      async function start() {
        runtime.beginStartup();
        const app = await NestFactory.create(Fixture, {logger: false});
        app.enableShutdownHooks();
        runtime.installDrain(app.getHttpServer());
        app.use(runtime.admitRequest);
        app.use((req, res) => {
          res.once('finish', () => console.info('finished'));
          res.write('accepted');
          process.stdin.once('data', () => res.end('done'));
        });
        const server = await app.listen(0, '127.0.0.1');
        server.keepAliveTimeout = 120000;
        runtime.markReady();
        console.info(String(server.address().port));
        process.once('SIGTERM', () => console.info(runtime.acceptingWork() ? 'open' : 'stopped'));
      }
      start();
      `,
    ],
    { stdio: ['pipe', 'pipe', 'inherit'] },
  );
  try {
    const exit = once(child, 'close');
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const port = Number((await lines.next()).value);
    function request() {
      return new Promise<IncomingMessage>((resolve, reject) => {
        get({ host: '127.0.0.1', port }, resolve).on('error', reject);
      });
    }
    const old = await request();
    child.kill('SIGTERM');
    expect((await lines.next()).value).toBe('stopped');
    await expect(request()).rejects.toMatchObject({
      code: expect.stringMatching(/^ECONN(REFUSED|RESET)$/),
    });
    child.stdin.write('release');
    let body = '';
    for await (const chunk of old) body += String(chunk);
    expect(body).toBe('accepteddone');
    expect((await lines.next()).value).toBe('finished');
    expect((await lines.next()).value).toBe('disconnected');
    expect(await exit).toEqual([null, 'SIGTERM']);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
}, 15000);
