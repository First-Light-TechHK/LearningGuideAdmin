import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import { BadRequestException } from '@nestjs/common';
import JSZip from 'jszip';

export const COURSEWARE_MAX_BYTES = 8 * 1024 * 1024;
const MAX_EXPANDED_BYTES = 24 * 1024 * 1024;
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
};

export type CoursewareValue = string | number | boolean;
type Field = {
  type: 'number' | 'string' | 'boolean';
  label: string;
  meaning: string;
  unit?: string;
  min?: number;
  max?: number;
  integer?: boolean;
  default?: CoursewareValue;
};

export interface CoursewareManifest {
  protocol: 0 | 1;
  entry: string;
  title: string;
  teachingNotes: string;
  inputs: Record<string, Field>;
  outputs: Record<string, Field>;
  actions: Record<string, string>;
}

export interface CoursewarePlacement {
  id: string;
  versionId: string;
  scope: 'lesson' | 'course';
  position?: 'before' | 'after';
  recommend: boolean;
  guide: string;
  inputs: Record<string, CoursewareValue>;
}

export interface LessonCourseware {
  portalLessonId?: string;
  items?: CoursewarePlacement[];
}

export function invalidCourseware(message: string): never {
  throw new BadRequestException({ code: 'COURSEWARE_INVALID', message });
}

export function coursewareObject(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    invalidCourseware('Expected a JSON object.');
  }
  return value as Record<string, unknown>;
}

export function coursewareText(value: unknown, limit: number): string {
  if (typeof value !== 'string' || value.length > limit) {
    invalidCourseware(`Expected text up to ${limit} characters.`);
  }
  return value.trim();
}

export function coursewarePath(value: string): boolean {
  return (
    value.length <= 220 &&
    value
      .split('/')
      .every(
        (part) =>
          /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,90}$/.test(part) &&
          !part.endsWith('.'),
      )
  );
}

function fieldName(value: string): boolean {
  return (
    /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(value) &&
    !Object.hasOwn(Object.prototype, value)
  );
}

function fieldValue(field: Field, value: unknown): value is CoursewareValue {
  if (field.type === 'number') {
    return (
      typeof value === 'number' &&
      Number.isFinite(value) &&
      (!field.integer || Number.isInteger(value)) &&
      (field.min === undefined || value >= field.min) &&
      (field.max === undefined || value <= field.max)
    );
  }
  return field.type === 'boolean'
    ? typeof value === 'boolean'
    : typeof value === 'string' && value.length <= 240;
}

export function validateCoursewareInputs(
  manifest: CoursewareManifest,
  value: unknown,
) {
  const result: Record<string, CoursewareValue> = {};
  for (const [key, parameter] of Object.entries(coursewareObject(value))) {
    const field = Object.hasOwn(manifest.inputs, key)
      ? manifest.inputs[key]
      : undefined;
    if (!field || !fieldValue(field, parameter))
      invalidCourseware(`Invalid input: ${key}.`);
    result[key] = parameter;
  }
  return result;
}

function fields(value: unknown, allowDefaults: boolean) {
  const entries = Object.entries(coursewareObject(value ?? {}));
  if (entries.length > 16)
    invalidCourseware('A manifest supports up to 16 fields per group.');
  return Object.fromEntries(
    entries.map(([key, item]) => {
      const raw = coursewareObject(item);
      if (
        !fieldName(key) ||
        (raw.type !== 'number' &&
          raw.type !== 'string' &&
          raw.type !== 'boolean')
      ) {
        invalidCourseware(`Invalid field: ${key}.`);
      }
      const field: Field = {
        type: raw.type,
        label: coursewareText(raw.label, 80),
        meaning: coursewareText(raw.meaning, 300),
      };
      if (!field.label || !field.meaning)
        invalidCourseware(`A label and meaning are required for ${key}.`);
      if (raw.unit !== undefined) field.unit = coursewareText(raw.unit, 50);
      if (raw.type === 'number') {
        for (const bound of ['min', 'max'] as const) {
          if (raw[bound] === undefined) continue;
          if (typeof raw[bound] !== 'number' || !Number.isFinite(raw[bound]))
            invalidCourseware(`Invalid ${bound}: ${key}.`);
          field[bound] = raw[bound];
        }
        if (
          field.min !== undefined &&
          field.max !== undefined &&
          field.min > field.max
        )
          invalidCourseware(`Invalid range: ${key}.`);
        if (raw.integer === true) field.integer = true;
      }
      if (allowDefaults && raw.default !== undefined) {
        if (!fieldValue(field, raw.default))
          invalidCourseware(`Invalid default: ${key}.`);
        field.default = raw.default;
      }
      return [key, field];
    }),
  );
}

export function validateCoursewareManifest(
  value: unknown,
  files: Record<string, string>,
): CoursewareManifest {
  const raw = coursewareObject(value);
  const protocol = raw.protocol ?? 0;
  const entry = coursewareText(raw.entry, 220);
  const title = coursewareText(raw.title, 160);
  const teachingNotes = coursewareText(raw.teachingNotes ?? '', 2500);
  if (
    (protocol !== 0 && protocol !== 1) ||
    !title ||
    !coursewarePath(entry) ||
    !Object.hasOwn(files, entry) ||
    !files[entry].startsWith('text/html')
  ) {
    invalidCourseware(
      'Provide a title, a supported protocol and an HTML entry in the package.',
    );
  }
  const inputs = fields(raw.inputs, true);
  const outputs = fields(raw.outputs, false);
  const actions = Object.entries(coursewareObject(raw.actions ?? {}));
  if (actions.length > 16 || actions.some(([key]) => !fieldName(key)))
    invalidCourseware('Invalid action definitions.');
  return {
    protocol,
    entry,
    title,
    teachingNotes,
    inputs,
    outputs,
    actions: Object.fromEntries(
      actions.map(([key, explanation]) => [
        key,
        coursewareText(explanation, 240),
      ]),
    ),
  };
}

export function parseCoursewareJson(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    invalidCourseware('Invalid manifest JSON.');
  }
}

export async function inspectCourseware(
  name: string,
  bytes: Buffer,
  manifestText?: string,
) {
  const extension = extname(name).toLowerCase();
  if (
    !bytes.length ||
    bytes.length > COURSEWARE_MAX_BYTES ||
    !['.html', '.zip'].includes(extension)
  ) {
    invalidCourseware('Upload an HTML or ZIP file up to 8 MB.');
  }
  const contents = new Map<string, Buffer>();
  const files: Record<string, string> = {};
  let embedded: unknown;
  if (extension === '.html') {
    const html = bytes.toString('utf8');
    const manifest = html.match(
      /<script\s+id=["']courseware-manifest["']\s+type=["']application\/json["']\s*>([\s\S]*?)<\/script\s*>/i,
    );
    embedded = manifest
      ? parseCoursewareJson(manifest[1])
      : { title: name.slice(0, -5), entry: 'index.html' };
    contents.set('index.html', bytes);
    files['index.html'] = MIME['.html'];
  } else {
    const zip = await JSZip.loadAsync(bytes).catch(() =>
      invalidCourseware('Invalid ZIP package.'),
    );
    const entries = Object.values(zip.files).filter((entry) => !entry.dir);
    if (
      entries.length > 64 ||
      !entries.some((entry) => entry.name === 'manifest.json')
    ) {
      invalidCourseware(
        'A ZIP package needs manifest.json and may contain up to 64 files.',
      );
    }
    let total = 0;
    const seen = new Set<string>();
    for (const entry of entries) {
      const name = entry.name;
      const original = (
        entry as JSZip.JSZipObject & { unsafeOriginalName?: string }
      ).unsafeOriginalName;
      const type = MIME[extname(name).toLowerCase()];
      const canonical = name.toLowerCase();
      if (
        !coursewarePath(name) ||
        (original && original !== name) ||
        !type ||
        seen.has(canonical)
      )
        invalidCourseware('Unsupported path or file in ZIP.');
      seen.add(canonical);
      const content = await new Promise<Buffer>((resolve, reject) => {
        const stream = entry.nodeStream('nodebuffer');
        const chunks: Buffer[] = [];
        stream.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > MAX_EXPANDED_BYTES) {
            stream.pause();
            reject(
              new BadRequestException('The extracted package exceeds 24 MB.'),
            );
            return;
          }
          chunks.push(chunk);
        });
        stream.on('error', () =>
          reject(new BadRequestException('ZIP extraction failed.')),
        );
        stream.on('end', () => resolve(Buffer.concat(chunks)));
      });
      if (name === 'manifest.json') {
        if (content.length > 32 * 1024)
          invalidCourseware('The manifest exceeds 32 KB.');
        embedded = parseCoursewareJson(content.toString('utf8'));
      } else {
        files[name] = type;
        contents.set(name, content);
      }
    }
  }
  if (manifestText && manifestText.length > 32 * 1024)
    invalidCourseware('The manifest exceeds 32 KB.');
  const manifest = validateCoursewareManifest(
    manifestText ? parseCoursewareJson(manifestText) : embedded,
    files,
  );
  if (
    [...contents.keys()].some(
      (name) => files[name].startsWith('text/html') && name !== manifest.entry,
    )
  ) {
    invalidCourseware('The package must have a single HTML entry.');
  }
  const html = contents.get(manifest.entry)!.toString('utf8');
  if (
    !/<(?:!doctype\s+html|html(?:\s|>)|head(?:\s|>)|body(?:\s|>))/i.test(html)
  ) {
    invalidCourseware('The HTML entry must be a complete document.');
  }
  return {
    manifest,
    files,
    contents,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}
