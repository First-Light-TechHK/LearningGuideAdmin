import { UnauthorizedException } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { sessionSecret } from '../backoffice/lib/env';

function sign(value: string) {
  return createHmac('sha256', sessionSecret())
    .update(`courseware-preview-v1:${value}`)
    .digest('base64url');
}

export function coursewarePreviewToken(versionId: string) {
  const claim = `${versionId}.${Date.now() + 5 * 60_000}`;
  return `${claim}.${sign(claim)}`;
}

export function previewVersionId(token: string) {
  const match = /^([0-9a-f-]{36})\.(\d{13})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (
    !match ||
    Number(match[2]) <= Date.now() ||
    !timingSafeEqual(
      Buffer.from(match[3]),
      Buffer.from(sign(`${match[1]}.${match[2]}`)),
    )
  ) {
    throw new UnauthorizedException(
      'Courseware preview link is invalid or expired.',
    );
  }
  return match[1];
}
