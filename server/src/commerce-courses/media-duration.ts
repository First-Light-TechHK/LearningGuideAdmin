/**
 * 从 MP4 文件字节中解析时长（秒）。仅读取 moov/mvhd 头部，无需 ffprobe。
 * 找不到 mvhd 或解析失败时返回 null。
 */
export function mp4DurationSeconds(buf: Buffer): number | null {
  try {
    const idx = buf.indexOf('mvhd');
    if (idx < 0 || idx + 4 > buf.length) return null;
    const p = idx + 4; // payload 起点（version 字节）
    const version = buf[p];
    if (version === 1) {
      if (p + 32 > buf.length) return null;
      const timescale = buf.readUInt32BE(p + 20);
      const duration = Number(buf.readBigUInt64BE(p + 24));
      return timescale > 0 ? duration / timescale : null;
    }
    if (p + 20 > buf.length) return null;
    const timescale = buf.readUInt32BE(p + 12);
    const duration = buf.readUInt32BE(p + 16);
    return timescale > 0 ? duration / timescale : null;
  } catch {
    return null;
  }
}

/** Read only EBML Segment/Info so frame bytes cannot masquerade as duration. */
function webmDurationSeconds(bytes: Buffer): number | null {
  if (bytes.length < 4 || bytes.readUInt32BE(0) !== 0x1a45dfa3) return null;
  let at = 0;
  let end = bytes.length;
  let insideInfo = false;
  let scale = 1_000_000; // Matroska default, nanoseconds per tick.
  let duration: number | null = null;
  while (at < end) {
    const idSize = Math.clz32(bytes[at]) - 23;
    if (idSize < 1 || idSize > 4 || at + idSize >= end) return null;
    const id = bytes.readUIntBE(at, idSize);
    at += idSize;
    const lengthSize = Math.clz32(bytes[at]) - 23;
    if (lengthSize < 1 || lengthSize > 8 || at + lengthSize > end) return null;
    let size = bytes[at] & (0x7f >> (lengthSize - 1));
    let unknownSize = size === (0x7f >> (lengthSize - 1));
    for (let i = 1; i < lengthSize; i++) {
      const byte = bytes[at + i];
      size = size * 256 + byte;
      unknownSize &&= byte === 255;
    }
    at += lengthSize;
    if (unknownSize && id === 0x18538067 && !insideInfo) continue;
    if (size > end - at || !Number.isSafeInteger(size)) return null;
    if (!insideInfo && id === 0x18538067) {
      end = at + size;
      continue;
    }
    if (!insideInfo && id === 0x1549a966) {
      insideInfo = true;
      end = at + size;
      continue;
    }
    if (insideInfo) {
      if (id === 0x2ad7b1 && size > 0 && size <= 6) scale = bytes.readUIntBE(at, size);
      if (id === 0x4489 && size === 4) duration = bytes.readFloatBE(at);
      if (id === 0x4489 && size === 8) duration = bytes.readDoubleBE(at);
    }
    at += size;
  }
  const seconds = (duration ?? 0) * scale / 1_000_000_000;
  return seconds > 0 && Number.isFinite(seconds) ? seconds : null;
}

export function probeVideoDurationSeconds(extension: string, bytes: Buffer): number | null {
  const value = extension === 'webm' ? webmDurationSeconds(bytes)
    : extension === 'mp4' || extension === 'mov' ? mp4DurationSeconds(bytes) : null;
  return value !== null && value > 0 && Number.isFinite(value) ? Math.max(1, Math.round(value)) : null;
}
