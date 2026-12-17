import { BadRequestException, HttpException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { nullableText, parseLanguage } from './course-info';
import { optionalString, requireArray, requireId } from './input';
import { parseReadingList } from './reading-import';
import { parseTriggers, parseVideoPoints } from './study-points';

function invalid(field: string): never {
  throw new BadRequestException({
    code: 'VALIDATION_ERROR',
    message: 'Invalid study save request.',
    details: { field },
  });
}

function record(value: unknown, keys: string[], field: string) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !keys.includes(key))
  )
    invalid(field);
  return value as Record<string, unknown>;
}

export function withStudyField(error: unknown, field: string): never {
  if (error instanceof HttpException) {
    const body = error.getResponse();
    if (typeof body === 'object') {
      const details =
        'details' in body && typeof body.details === 'object'
          ? body.details
          : {};
      throw new HttpException(
        { ...body, details: { ...details, studyField: field } },
        error.getStatus(),
      );
    }
  }
  throw error;
}

function list<T>(
  value: unknown,
  field: string,
  parse: (rows: unknown[]) => T[],
) {
  if (value === undefined) return;
  try {
    return parse(requireArray(value, field));
  } catch (error) {
    withStudyField(error, field);
  }
}

export function studyCommand(ifMatch: string | undefined, body: unknown) {
  if (!ifMatch)
    throw new HttpException(
      { code: 'PRECONDITION_REQUIRED', message: 'If-Match is required.' },
      428,
    );
  const tag = /^"r(0|[1-9]\d*)"$/.exec(ifMatch.trim());
  if (!tag || Number(tag[1]) > 2147483647) invalid('If-Match');
  const base = Number(tag[1]);
  const input = record(
    body,
    ['requestId', 'language', 'expectedVersion', 'patch'],
    'body',
  );
  const requestId = requireId(input.requestId, 'requestId');
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(requestId))
    invalid('requestId');
  const language = parseLanguage(input.language, 'language');
  const raw = record(
    input.patch,
    [
      'titleEn',
      'titleZh',
      'descEn',
      'descZh',
      'textHtml',
      'points',
      'triggers',
      'readings',
    ],
    'patch',
  );
  if (!Object.keys(raw).length || raw.titleEn === null || raw.titleZh === null)
    invalid('patch');
  // Fixed field order and existing parsers give retries a stable canonical form.
  const patch = {
    titleEn: optionalString(raw.titleEn, 'titleEn'),
    titleZh: optionalString(raw.titleZh, 'titleZh'),
    descEn: nullableText(raw.descEn, 'descEn'),
    descZh: nullableText(raw.descZh, 'descZh'),
    textHtml: nullableText(raw.textHtml, 'textHtml'),
    points: list(raw.points, 'points', parseVideoPoints),
    triggers: list(raw.triggers, 'triggers', parseTriggers),
    readings: list(raw.readings, 'readings', parseReadingList),
  };
  const expectedVersion = patch.readings
    ? requireId(input.expectedVersion, 'expectedVersion')
    : undefined;
  if (!patch.readings && input.expectedVersion !== undefined)
    invalid('expectedVersion');
  const fingerprint = createHash('sha256')
    .update(JSON.stringify({ base, language, expectedVersion, patch }))
    .digest('hex');
  return { requestId, base, language, patch, expectedVersion, fingerprint };
}

export type StudyCommand = ReturnType<typeof studyCommand>;
