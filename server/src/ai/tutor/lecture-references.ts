import type { LectureReference } from '../../ks/contract/teaching-references';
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
) {
  const objects = new Map(
    references.map((reference) => [reference.id, reference]),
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
  let proseTail = '';
  let previousOutput = '';
  let mathOpen = false;
  let lastDollar = false;
  // An inline marker can come before the sentence punctuation. Place its image after the line.
  function writeProse(text: string, chunkOutput: string) {
    if (sourceNumbers)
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
    write(chunk: string) {
      let input = pending + chunk;
      pending = '';
      let output = '';
      while (input) {
        const start = input.search(/!|\[/);
        if (start < 0) {
          output += writeProse(input, output);
          break;
        }
        output += writeProse(input.slice(0, start), output);
        input = input.slice(start);
        if (input.startsWith('!')) {
          const inline = inlineImage.exec(input);
          const image = inline ?? referenceImage.exec(input);
          if (image) {
            if (inline && approvedImageUrls?.has(inline[1]))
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
          if (!sourceNumbers || mathOpen || input[match[0].length] === '(')
            output += match[0];
          else if (numbers.length) output += '[' + numbers.join(', ') + ']';
        } else {
          if (numbers.length) output += '[' + numbers.join(', ') + ']';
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
      previousOutput += output;
      return output;
    },
    requestedObjects,
    finish(selected: LectureReference[] = [], answer = '') {
      const tail = /ref:|^!\|?\[/i.test(pending) ? '' : pending;
      pending = '';
      const pendingObjects = new Map(requestedObjects);
      for (const ref of appendUnused ? [...references, ...selected] : selected)
        pendingObjects.set(ref.id, ref);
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
