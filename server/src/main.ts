import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { resolve } from 'node:path';
import { createAppModule } from './app.module';
import { learnerApiOpenWarning, parseAppRoles } from './app-roles';
import { configureApp } from './common/app-setup';
import {
  admitRequest,
  beginStartup,
  installDrain,
  markReady,
} from './common/runtime-lifecycle';
import { accessLog } from './common/access-log';
import { serveBackOfficeUi } from './common/serve-back-office-ui';

async function bootstrap() {
  beginStartup();
  // 同一镜像按 APP_ROLES 只起需要的部分（admin / agent / ks），不设时全部启动
  const roles = parseAppRoles(process.env.APP_ROLES);
  const app = await NestFactory.create<NestExpressApplication>(
    createAppModule(roles),
  );
  Logger.log(`启动角色：${roles.join(', ')}`, 'Bootstrap');
  // 发布时的 SIGTERM：先跑各模块的停机钩子（写完 Helpdesk 推荐的事件日志、关连接池）再退出
  app.enableShutdownHooks();
  installDrain(app.getHttpServer());
  // 不改行为、不阻止启动：只把漏配醒目地写进日志，便于上线检查发现
  const openLearnerApi = learnerApiOpenWarning(process.env, roles);
  if (openLearnerApi) Logger.error(openLearnerApi, 'Bootstrap');
  // 2026-10-28 复盘 A4：成功的请求也要留痕，否则跨服务调用无法取证。
  app.use(accessLog);
  app.use(admitRequest);
  // App Runner 前有一层代理：只信任最近一跳的 X-Forwarded-For，限流与审计用的 IP 不可被客户端伪造
  app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS ?? 1));
  // /api 全局前缀 + 输入校验（§5.1、§9.3），与 e2e 共用同一设置
  configureApp(app);
  if (roles.includes('admin')) {
    const clientDir =
      process.env.CLIENT_DIST_DIR?.trim() ||
      resolve(__dirname, '../../client/dist');
    serveBackOfficeUi(app, clientDir);
  }
  // PORT 经 ConfigService 读取，缺省 3000（开发文档 §7 Phase 2 第 6 项、§8）
  const configService = app.get(ConfigService);
  const port = Number(configService.get<string>('PORT') ?? 3000);
  const server = await app.listen(port);
  // 大文件上传（课程包/原始素材可达数百 MB）放宽 Node HTTP 超时，
  // 避免慢速上传被默认 requestTimeout/headersTimeout 提前中断（表现为浏览器 “Error: aborted”）。
  if (server && typeof server === 'object') {
    const httpServer = server as unknown as {
      requestTimeout?: number;
      headersTimeout?: number;
      keepAliveTimeout?: number;
      timeout?: number;
    };
    httpServer.requestTimeout = 0;
    httpServer.headersTimeout = 120_000;
    httpServer.keepAliveTimeout = 120_000;
    httpServer.timeout = 0;
  }
  markReady();
}

// 启动失败（如 DATABASE_URL 缺失）时明确报错并退出进程
bootstrap().catch((err: unknown) => {
  Logger.error(
    `服务启动失败: ${err instanceof Error ? err.message : String(err)}`,
  );
  process.exit(1);
});
