import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { SocraticState } from './socratic-dialogue';

export interface SocraticScope {
  owner: string;
  conversationId: string;
  courseId: string;
  releaseId: string;
  question: string;
  answer: string;
}

const localKey = randomBytes(32);
const MAX_PAYLOAD_LENGTH = 4096;

export function fitsSocraticTrace(state: SocraticState) {
  return (
    Math.ceil((Buffer.byteLength(JSON.stringify(state)) * 4) / 3) <=
    MAX_PAYLOAD_LENGTH
  );
}

function sign(payload: string, scope: SocraticScope) {
  const key =
    process.env.AUTH_TOKEN?.trim() ||
    process.env.SESSION_SECRET?.trim() ||
    localKey;
  return createHmac('sha256', key)
    .update(
      JSON.stringify([
        'socratic-state-v1',
        scope.owner,
        scope.conversationId,
        scope.courseId,
        scope.releaseId,
        scope.question.trim(),
        scope.answer.trim(),
        payload,
      ]),
    )
    .digest();
}

export function writeSocraticTrace(state: SocraticState, scope: SocraticScope) {
  const payload = Buffer.from(JSON.stringify(state)).toString('base64url');
  return payload + '.' + sign(payload, scope).toString('base64url');
}

export function readSocraticTrace(
  token: string | undefined,
  scope: SocraticScope,
): SocraticState | undefined {
  const match = token && /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (
    !match ||
    match[1].length > MAX_PAYLOAD_LENGTH ||
    !timingSafeEqual(Buffer.from(match[2], 'base64url'), sign(match[1], scope))
  )
    return;
  return JSON.parse(
    Buffer.from(match[1], 'base64url').toString('utf8'),
  ) as SocraticState;
}
