import type { LectureReference } from './lecture-references';

export interface ImageRecoveryTrace {
  allowedIds: string[];
  recoveredIds: string[];
  missingIds: string[];
  failedIds: string[];
}

// Only restore complete captions from this turn's references. Never look up a
// model-supplied title in the course catalogue or accept a generated URL.
export async function* recoverLectureImages(
  chunks: AsyncIterable<string>,
  references: LectureReference[],
  exists: (asset: string) => Promise<boolean>,
  trace: ImageRecoveryTrace,
  signal?: AbortSignal,
) {
  const images = references.filter((ref) => ref.kind === 'image');
  const labels = new Map<string, LectureReference>();
  for (const ref of images) {
    trace.allowedIds.push(ref.id);
    if (
      ref.code &&
      ref.label.startsWith(ref.code + ' · ') &&
      ref.label.slice(ref.code.length + 3).trim() &&
      images.every(
        (other) =>
          other === ref ||
          (other.code !== ref.code && other.label !== ref.label),
      )
    )
      labels.set(ref.label, ref);
  }
  if (!labels.size) {
    yield* chunks;
    return;
  }

  const checked = new Set<string>();
  const limit =
    Math.max(32, ...Array.from(labels.keys(), (key) => key.length)) + 8;
  let line = '';
  let fence = '';
  let sources = false;

  async function marker() {
    const title = line.trim();
    if (fence) {
      if (title.startsWith(fence) && /^(`+|~+)$/.test(title)) fence = '';
      return '';
    }
    const opening = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (opening) fence = opening[1];
    if (
      /^(?:#{1,6}\s+)?(?:\*\*)?(?:Sources|来源|参考来源)(?:\*\*)?[:：]?$/i.test(
        title,
      )
    )
      sources = true;
    const ref = labels.get(title);
    if (
      line.length === limit ||
      !ref ||
      sources ||
      /^(?: {4}|\t)/.test(line) ||
      checked.has(ref.id)
    )
      return '';
    checked.add(ref.id);
    signal?.throwIfAborted();
    try {
      const available = await exists(ref.value);
      signal?.throwIfAborted();
      if (!available) {
        trace.missingIds.push(ref.id);
        return '';
      }
    } catch {
      signal?.throwIfAborted();
      trace.failedIds.push(ref.id);
      return '';
    }
    trace.recoveredIds.push(ref.id);
    return '[[ref:' + ref.id + ']]';
  }

  // Stream prose immediately. Inject the marker just before the newline so
  // the normal renderer owns placement, deduplication and history metadata.
  for await (const chunk of chunks) {
    signal?.throwIfAborted();
    let output = '';
    let start = 0;
    for (
      let end = chunk.indexOf('\n');
      end >= 0;
      end = chunk.indexOf('\n', start)
    ) {
      const part = chunk.slice(start, end);
      line += part.slice(0, limit - line.length);
      output += part + (await marker()) + '\n';
      line = '';
      start = end + 1;
    }
    const rest = chunk.slice(start);
    line += rest.slice(0, limit - line.length);
    if (output || rest) yield output + rest;
  }
  const tail = await marker();
  if (tail) yield tail;
}
