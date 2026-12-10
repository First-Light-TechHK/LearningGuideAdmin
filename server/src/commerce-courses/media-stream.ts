import type { Response } from 'express';
import { pipeline } from 'node:stream/promises';

import { contentTypeFor } from './content-type';
import { CourseStorageService, isObjectNotFoundError } from './storage.service';

/** 单次 Range 响应最多读取多少字节。 */
const CHUNK_BYTES = 8 * 1024 * 1024;

export interface MediaTarget {
  storageKey: string;
  extension: string;
  size?: number | null;
}

/** Shared transport for authorized course media in the Portal and Backoffice. */
export async function sendMedia(
  res: Response,
  storage: CourseStorageService,
  target: MediaTarget,
): Promise<boolean> {
  const controller = new AbortController();
  const { signal } = controller;
  const onClose = () => {
    if (!res.writableFinished) controller.abort();
  };
  res.once('close', onClose);
  if (res.destroyed) onClose();

  try {
    const object = await storage.openMediaObject(target.storageKey, signal);
    if (!object) return signal.aborted;
    try {
      if (signal.aborted) return true;
      const { size } = object;
      const head = res.req.method === 'HEAD';
      const range =
        head || res.req.headers['if-range']
          ? null
          : parseRange(res.req.headers.range, size);

      // Open and validate the source before committing the HTTP response.
      const body =
        head || range === 'invalid' ? null : await object.open(range);
      if (signal.aborted) {
        body?.destroy();
        return true;
      }

      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.setHeader('Content-Type', contentTypeFor(target.extension));
      if (range === 'invalid') {
        res.status(416).setHeader('Content-Range', `bytes */${size}`);
        res.setHeader('Content-Length', '0');
      } else if (range) {
        res
          .status(206)
          .setHeader(
            'Content-Range',
            `bytes ${range.start}-${range.end}/${size}`,
          );
        res.setHeader('Content-Length', range.end - range.start + 1);
      } else {
        res.setHeader('Content-Length', size);
      }

      if (body) await pipeline(body, res, { signal });
      else res.end();
      return true;
    } finally {
      await object.close?.();
    }
  } catch (error) {
    if (signal.aborted) return true;
    if (!res.headersSent && !res.destroyed) {
      if (isObjectNotFoundError(error)) return false;
    }
    throw error;
  } finally {
    res.off('close', onClose);
  }
}

function parseRange(
  header: string | undefined,
  total: number,
): { start: number; end: number } | 'invalid' | null {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header?.trim() ?? '');
  if (!match) return null;
  const [, rawStart, rawEnd] = match;
  if (total === 0 || (!rawStart && !rawEnd)) return 'invalid';
  if (!rawStart) {
    const suffix = Number(rawEnd);
    if (suffix <= 0) return 'invalid';
    return {
      start: total - Math.min(suffix, CHUNK_BYTES, total),
      end: total - 1,
    };
  }
  const start = Number(rawStart);
  const end = rawEnd ? Number(rawEnd) : total - 1;
  if (start >= total || end < start) return 'invalid';
  return { start, end: Math.min(end, total - 1, start + CHUNK_BYTES - 1) };
}
