import type { Express, Request, Response } from 'express';
import type { ServerResponse } from 'node:http';
import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { closeSync, existsSync, openSync, readFileSync, readSync } from 'node:fs';
import { basename, join } from 'node:path';
import {
  readBuildVersion,
  registerVersionRoute,
  setNoStore,
  withBuildMeta,
} from './build-version';

/**
 * 单服务发布：只要构建产物里带着 client/dist，就由本服务直接提供 BackOffice 前端，
 * 不再需要 S3 + CloudFront 的静态站点，也没有第二个“前端服务器”。
 */
export function serveBackOfficeUi(
  app: NestExpressApplication,
  clientDir: string,
) {
  const indexFile = join(clientDir, 'index.html');
  if (!existsSync(indexFile)) {
    Logger.warn(`未找到前端构建产物：${clientDir}，仅提供 API`, 'Bootstrap');
    return;
  }
  const express: Express = app.getHttpAdapter().getInstance();
  const buildVersion = readBuildVersion(clientDir);
  const indexHtml = withBuildMeta(
    readFileSync(indexFile, 'utf8'),
    buildVersion,
  );
  const serveIndex = (_req: Request, res: Response) => {
    setNoStore(res);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(indexHtml);
  };

  // index: false 只关闭目录索引，显式请求仍会命中磁盘上的同名文件。
  registerVersionRoute(express, buildVersion);
  express.get(['/', '/index.html'], serveIndex);
  const currentBackground = '/portal/auth-library.png';
  const legacyBackground = '/portal/auth-library.jpg';
  if (existsSync(join(clientDir, currentBackground))) {
    // Previously built stylesheets can still request the original URL.
    express.get(legacyBackground, (_req, res) => {
      setNoStore(res);
      res.redirect(302, currentBackground);
    });
  } else {
    const mediaType = readLegacyImageType(join(clientDir, legacyBackground));
    if (mediaType) {
      express.get(currentBackground, (_req, res) => {
        setNoStore(res);
        res.type(mediaType);
        res.sendFile(legacyBackground.slice(1), {
          root: clientDir,
          cacheControl: false,
        });
      });
    }
  }
  app.useStaticAssets(clientDir, {
    index: false,
    maxAge: 31_536_000_000,
    immutable: true,
    setHeaders: (res: ServerResponse, filePath: string) => {
      if (basename(filePath) === 'index.html') setNoStore(res);
    },
  });
  // A retired Vite chunk or missing background is not an SPA navigation.
  express.get([/^\/assets\//, currentBackground, legacyBackground], (_req, res) => {
    setNoStore(res);
    res.status(404).end();
  });
  express.get(/^\/(?!api(?:\/|$)|health$).*/, serveIndex);
  Logger.log(
    `前端由本服务提供：${clientDir}（构建 ${buildVersion ?? 'unknown'}）`,
    'Bootstrap',
  );
}

function readLegacyImageType(filePath: string): 'image/png' | 'image/jpeg' | null {
  let file: number | undefined;
  try {
    file = openSync(filePath, 'r');
    const signature = Buffer.alloc(8);
    readSync(file, signature, 0, signature.length, 0);
    if (signature.equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
    if (signature[0] === 0xff && signature[1] === 0xd8 && signature[2] === 0xff)
      return 'image/jpeg';
  } catch {
    // A missing or unreadable asset falls through to the asset-specific 404.
  } finally {
    if (file !== undefined) closeSync(file);
  }
  return null;
}
