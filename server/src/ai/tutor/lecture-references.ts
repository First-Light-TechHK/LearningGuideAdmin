import type { LectureReference } from '../../ks/contract/teaching-references';
import type { LectureCitations } from './lecture-citations';
export {
  readLectureReferences,
  type LectureReference,
} from '../../ks/contract/teaching-references';

import { readTable, cellText } from '../../ks/contract/reference-table';

function tableMarkdown(object: LectureReference) {
  const { headers, rows } = readTable(object.value);
  const line = (cells: string[]) =>
    '| ' +
    cells
      .map((cell) =>
        cell
          .replace(/\r?\n/g, ' ')
          .split(/(\$[^$\n]+\$)/g)
          .map((part, i) =>
            i % 2 && !/[|<>]/.test(part) ? part : literalMarkdown(part),
          )
          .join(''),
      )
      .join(' | ') +
    ' |';
  return (
    '\n\n' +
    literalMarkdown(object.label) +
    '\n\n' +
    [
      line(headers),
      line(headers.map(() => '---')),
      ...rows.map((row) => line(row.map(cellText))),
    ].join('\n') +
    '\n\n'
  );
}
export function literalMarkdown(value: string) {
  return value.replace(
    /[\\`*_{}[\]<>#+!|~$&［］【】]/g,
    (character) => '&#' + character.charCodeAt(0) + ';',
  );
}

function bookMarkdown(object: LectureReference) {
  const title = literalMarkdown(object.title ?? object.label);
  const author = literalMarkdown(object.author ?? '');
  const reason = object.value
    .split(/\r?\n/)
    .map(
      (line) =>
        '> ' +
        literalMarkdown(line).replace(
          /^(\s*)([-+]|\d+[.)])(?=\s)/,
          (_match, indent: string, marker: string) =>
            indent +
            marker.replace(
              /[.()+-]/g,
              (character) => '&#' + character.charCodeAt(0) + ';',
            ),
        ),
    )
    .join('\n');
  const url = object.sourceUrl ? new URL(object.sourceUrl) : undefined;
  return [
    '**' + title + '** · ' + author,
    reason,
    url && '[' + literalMarkdown(url.hostname) + '](<' + url.href + '>)',
  ]
    .filter(Boolean)
    .join('\n\n');
}

function imageUrl(
  object: LectureReference,
  courseId: string,
  externalCourseId?: string,
) {
  const base = externalCourseId
    ? `/api/user/courses/${encodeURIComponent(externalCourseId)}/images/`
    : `/api/files/images/${encodeURIComponent(courseId)}/`;
  return base + object.value;
}

/** Direct, non-streamed course answers may also contain Markdown images. */
export function suppressLectureImages(text: string) {
  return text
    .replace(/^([^\r\n]+)\r?\n\r?\n(?=!\[\1\][[(])/gm, '')
    .replace(/!\|?\[[^\]\r\n]*\](?:\([^)\r\n]*\)|\[[^\]\r\n]*\])/g, '')
    .replace(/^\[exhibit:[\w-]+:[\w-]+\]: \/api\/[^\r\n]*/gm, '');
}

export type ExhibitDisplay = 'auto' | 'words' | 'no-image' | 'image';

export function canDisplayReference(
  ref: LectureReference,
  display: ExhibitDisplay,
) {
  return (
    display === 'auto' ||
    (display === 'image' && ref.kind === 'image') ||
    (display === 'no-image' && ref.kind !== 'image')
  );
}

export function lectureReferenceMarkdown(
  object: LectureReference,
  courseId: string,
  externalCourseId?: string,
  releaseId?: string,
  precedingText = '',
) {
  if (object.kind === 'table') return tableMarkdown(object);
  if (object.kind === 'book') return bookMarkdown(object);
  let caption = object.code ? object.label + '\n\n' : '';
  if (caption && object.kind === 'image' && precedingText) {
    const before = precedingText.trimEnd();
    const lastLine = before.slice(before.lastIndexOf('\n') + 1).trim();
    if (lastLine === object.label)
      caption = precedingText.endsWith('\n') ? '' : '\n\n';
  }
  if (object.kind === 'latex') {
    const block = object.value.includes('\n')
      ? `$$\n${object.value}\n$$`
      : `$$${object.value}$$`;
    return caption + block + formulaIdentity(object, releaseId);
  }
  const url = imageUrl(object, courseId, externalCourseId);
  if (releaseId) {
    const key = `exhibit:${releaseId}:${object.id}`;
    return caption + `![${object.label}][${key}]\n\n[${key}]: ${url}\n\n`;
  }
  return caption + `![${object.label}](${url})`;
}

function formulaIdentity(ref: LectureReference, releaseId?: string) {
  return releaseId && ref.code
    ? `\n\n[exhibit:${releaseId}:${ref.id}]: #formula\n\n`
    : '';
}

function containsFormula(answer: string, latex: string) {
  const compact = (value: string) => value.replace(/\s+/g, '');
  const source = compact(latex);
  const matrix =
    /^(?:[a-zA-Z]\(t\)=)?(\\begin\{[bp]?matrix\}[^&=]+?\\end\{[bp]?matrix\})$/;
  const matrixBody = (value: string) =>
    matrix.exec(value)?.[1].replace(/\{[bp]?matrix\}/g, '{matrix}');
  const squares = (value: string) =>
    /\\sqrt\{(\(?-?\d+(?:\.\d+)?\)?\^2)\+(\(?-?\d+(?:\.\d+)?\)?\^2)\}/
      .exec(value)
      ?.slice(1)
      .sort()
      .join('+');
  const sourceMatrix = matrixBody(source);
  const sourceSquares = /^\|[^=]+\|=\\sqrt\{[^}]+\}(?:\\approx[\d.]+)?$/.test(
    source,
  )
    ? squares(source)
    : undefined;
  return [
    ...answer.matchAll(
      /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\((.+?)\\\)|\$([^$\n]+)\$/g,
    ),
  ].some((match) => {
    const body = compact(match.slice(1).find(Boolean) ?? '');
    return (
      body === source ||
      (!!sourceMatrix &&
        !body.includes('=') &&
        matrixBody(body) === sourceMatrix) ||
      (!!sourceSquares && squares(body) === sourceSquares)
    );
  });
}

export function createLectureReferenceStream(
  references: LectureReference[],
  courseId: string,
  externalCourseId?: string,
  appendUnused = true,
  releaseId?: string,
  sourceNumbers?: ReadonlySet<number>,
  approvedImageUrls?: ReadonlySet<string>,
  display: ExhibitDisplay = 'auto',
  citations?: LectureCitations,
) {
  const objects = new Map(
    references
      .filter((ref) => canDisplayReference(ref, display))
      .map((reference) => [reference.id, reference]),
  );
  const objectIds = new Set<string>();
  const requestedObjects = new Map<string, LectureReference>();
  // Models sometimes put an exhibit marker in the same brackets as numbered sources.
  const id = '[a-z0-9-]{1,80}';
  const marker = `(?:\\[\\[ref:${id}\\]\\]|\\[ref:${id}\\]|ref:${id})`;
  const token = `(?:S?\\d+|${marker})`;
  const citation = new RegExp(
    `^\\[[ \\t]*(${token}(?:[ \\t]*[,，][ \\t]*${token})*)[ \\t]*\\]`,
    'i',
  );
  const partial = new RegExp(
    `^\\[[ \\t]*(?:${token}[ \\t]*[,，][ \\t]*)*(?:S?\\d*[ \\t]*|\\[{0,2}(?:r|re|ref(?::[a-z0-9-]{0,80}\\]{0,2})?)?)$`,
    'i',
  );
  const inlineImage = /^!\|?\[[^\]\r\n]*\]\(([^)\r\n]*)\)/;
  const referenceImage = /^!\|?\[[^\]\r\n]*\]\[[^\]\r\n]*\]/;
  const partialImage =
    /^!\|?(?:\[[^\]\r\n]*(?:\](?:\([^)\r\n]*|\[[^\]\r\n]*)?)?)?$/;
  let pending = '';
  let citationSpace = '';
  let proseTail = '';
  let previousOutput = '';
  let mathOpen = false;
  let lastDollar = false;
  let code = '';
  let mathEnd = '';
  // An inline marker can come before the sentence punctuation. Place its image after the line.
  function writeProse(text: string, chunkOutput: string) {
    if (/[^\t ]/u.test(text)) citations?.separate();
    if (sourceNumbers && !code)
      for (const char of text) {
        if (char === '$' && !lastDollar) mathOpen = !mathOpen;
        lastDollar = char === '$';
      }
    if (text) proseTail = (proseTail + text.slice(-16)).slice(-16);
    const newline = text.indexOf('\n');
    if (newline < 0 || !requestedObjects.size) return text;
    const images = [...requestedObjects.values()].filter(
      (ref) => ref.kind === 'image',
    );
    if (!images.length) return text;
    for (const image of images) {
      objectIds.add(image.id);
      requestedObjects.delete(image.id);
    }
    const figures = images.map((ref, index) =>
      lectureReferenceMarkdown(
        ref,
        courseId,
        externalCourseId,
        releaseId,
        index === 0
          ? previousOutput + chunkOutput + text.slice(0, newline) + '\n\n'
          : '',
      ),
    );
    return (
      text.slice(0, newline) +
      '\n\n' +
      figures.join('\n\n') +
      text.slice(newline)
    );
  }
  return {
    objectIds,
    write(chunk: string, final = false) {
      let input = pending + chunk;
      pending = '';
      let output = citationSpace;
      citationSpace = '';
      while (input) {
        const start = input.search(citations ? /[![\\\x60~]/ : /!|\[/);
        if (start < 0) {
          output += writeProse(input, output);
          break;
        }
        output += writeProse(input.slice(0, start), output);
        input = input.slice(start);
        if (citations) {
          const ticks = /^(\x60+|~{3,})/.exec(input)?.[0];
          if (!final && (input === '\\' || /^(\x60+|~+)$/u.test(input))) {
            pending = input;
            break;
          }
          if (ticks) {
            if (!code) code = ticks;
            else if (code === ticks) code = '';
            output += writeProse(ticks, output);
            input = input.slice(ticks.length);
            continue;
          }
          if (input.startsWith('\\')) {
            const pair = input.slice(0, 2);
            if (!code) {
              if (pair === '\\(') mathEnd = '\\)';
              if (pair === '\\[') mathEnd = '\\]';
              if (pair === mathEnd) mathEnd = '';
            }
            output += writeProse(pair, output);
            input = input.slice(pair.length);
            continue;
          }
          if (code || mathEnd || input.startsWith('~')) {
            output += writeProse(input[0], output);
            input = input.slice(1);
            continue;
          }
        }
        if (input.startsWith('!')) {
          const inline = inlineImage.exec(input);
          const image = inline ?? referenceImage.exec(input);
          if (image) {
            if (
              display === 'auto' &&
              inline &&
              approvedImageUrls?.has(inline[1])
            )
              output += writeProse(inline[0], output);
            input = input.slice(image[0].length);
            continue;
          }
          if (partialImage.test(input)) {
            pending = input;
            break;
          }
          output += writeProse('!', output);
          input = input.slice(1);
          continue;
        }
        const match = citation.exec(input);
        if (!match) {
          if (input.length <= 512 && partial.test(input)) {
            pending = input;
            break;
          }
          output += '[';
          input = input.slice(1);
          continue;
        }
        if (
          citations &&
          !final &&
          input === match[0] &&
          !/ref:/i.test(match[1])
        ) {
          // A link target can start in the next provider delta.
          pending = input;
          break;
        }
        const numbers = match[1]
          .split(/[,，]/)
          .map((value) => value.trim())
          .filter(
            (value) =>
              /^S?\d+$/i.test(value) &&
              (!sourceNumbers ||
                sourceNumbers.has(Number(value.replace(/^s/i, '')))),
          );
        if (!/ref:/i.test(match[1])) {
          if (citations && !mathOpen && input[match[0].length] !== '(')
            citations.attempted = true;
          if (!sourceNumbers || mathOpen || input[match[0].length] === '(')
            output += match[0];
          else if (citations) {
            const marker = citations.inline(numbers);
            if (marker) output += marker;
            else if (
              /^(?:$|[\s.,!?，。！？])/u.test(input.slice(match[0].length))
            )
              output = output.replace(/[ \t]+$/u, '');
          } else if (numbers.length) output += '[' + numbers.join(', ') + ']';
        } else {
          if (numbers.length)
            output +=
              citations?.inline(numbers) ?? '[' + numbers.join(', ') + ']';
          for (const ref of match[1].matchAll(/ref:([a-z0-9-]+)/gi)) {
            const object = objects.get(ref[1]);
            if (
              !numbers.length &&
              object?.kind === 'image' &&
              object.code &&
              releaseId &&
              /(?:\bis[ \t]+|是[ \t]*)$/i.test(proseTail)
            ) {
              output += object.code;
              proseTail = '';
            }
            if (!object || objectIds.has(object.id)) continue;
            if ((object.code && releaseId) || object.kind === 'book')
              requestedObjects.set(object.id, object);
            else {
              objectIds.add(object.id);
              output += lectureReferenceMarkdown(
                object,
                courseId,
                externalCourseId,
                releaseId,
                previousOutput + output,
              );
            }
          }
        }
        proseTail = '';
        lastDollar = false;
        input = input.slice(match[0].length);
      }
      // Preserve a gap across stream boundaries until a duplicate marker can be dropped.
      if (citations && !final && !code && !mathEnd && !mathOpen) {
        citationSpace = /[ \t]+$/u.exec(output)?.[0] ?? '';
        if (citationSpace) output = output.slice(0, -citationSpace.length);
      }
      previousOutput += output;
      return output;
    },
    requestedObjects,
    finish(selected: LectureReference[] = [], answer = '') {
      const tail = /ref:|^!\|?\[/i.test(pending) ? '' : pending;
      pending = '';
      const pendingObjects = new Map(requestedObjects);
      // Selection never grants access to an object outside this turn's approved set.
      for (const ref of appendUnused ? objects.values() : selected) {
        const approved = objects.get(ref.id);
        if (approved) pendingObjects.set(ref.id, approved);
      }
      const unused = [...pendingObjects.values()].filter(
        (ref) => !objectIds.has(ref.id),
      );
      for (const object of unused) objectIds.add(object.id);
      return (
        tail +
        (unused.length
          ? '\n\n' +
            unused
              .map((object, index) => {
                if (
                  object.kind === 'latex' &&
                  containsFormula(answer, object.value)
                )
                  return (
                    (object.code && releaseId && !answer.includes(object.code)
                      ? object.label
                      : '') + formulaIdentity(object, releaseId)
                  ).trim();
                if (
                  object.kind === 'image' &&
                  releaseId &&
                  [
                    ...answer.matchAll(/!\[[^\]\n]*\]\((\/api\/[^)\s]+)\)/g),
                  ].some(
                    (match) =>
                      match[1] === imageUrl(object, courseId, externalCourseId),
                  )
                )
                  return `[exhibit:${releaseId}:${object.id}]: #focus`;
                return lectureReferenceMarkdown(
                  object,
                  courseId,
                  externalCourseId,
                  releaseId,
                  index === 0 ? (answer || previousOutput) + tail + '\n\n' : '',
                );
              })
              .join('\n\n')
          : '')
      );
    },
  };
}
