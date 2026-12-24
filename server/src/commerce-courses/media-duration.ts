// Walk only sibling boxes. Frame and padding bytes may themselves contain "mvhd".
function movieBox(bytes: Buffer, name: 'moov' | 'mvhd'): Buffer | null {
  let offset = 0;
  while (offset + 8 <= bytes.length) {
    let size = bytes.readUInt32BE(offset);
    let header = 8;
    if (size === 1) {
      if (offset + 16 > bytes.length) return null;
      size = Number(bytes.readBigUInt64BE(offset + 8));
      header = 16;
    } else if (size === 0) size = bytes.length - offset;
    if (size < header || size > bytes.length - offset) return null;
    if (bytes.toString('latin1', offset + 4, offset + 8) === name) {
      return bytes.subarray(offset + header, offset + size);
    }
    offset += size;
  }
  return null;
}

// Older import probes also accept a standalone header, optionally prefixed by ftyp.
function bareHeader(bytes: Buffer): Buffer | null {
  const start =
    bytes.toString('latin1', 4, 8) === 'ftyp' ? bytes.readUInt32BE(0) : 0;
  if (bytes.toString('latin1', start, start + 4) === 'mvhd')
    return bytes.subarray(start + 4);
  if (
    start + 8 <= bytes.length &&
    bytes.toString('latin1', start + 4, start + 8) === 'mvhd'
  ) {
    return movieBox(bytes.subarray(start), 'mvhd');
  }
  return null;
}

export function mp4DurationSeconds(buf: Buffer): number | null {
  const moov = movieBox(buf, 'moov');
  const header = moov ? movieBox(moov, 'mvhd') : bareHeader(buf);
  if (!header || (header[0] !== 0 && header[0] !== 1)) return null;
  const extended = header[0] === 1;
  if (header.length < (extended ? 32 : 20)) return null;
  const timescale = header.readUInt32BE(extended ? 20 : 12);
  const duration = extended
    ? Number(header.readBigUInt64BE(24))
    : header.readUInt32BE(16);
  return timescale > 0 ? duration / timescale : null;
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
    let unknownSize = size === 0x7f >> (lengthSize - 1);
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
      if (id === 0x2ad7b1 && size > 0 && size <= 6)
        scale = bytes.readUIntBE(at, size);
      if (id === 0x4489 && size === 4) duration = bytes.readFloatBE(at);
      if (id === 0x4489 && size === 8) duration = bytes.readDoubleBE(at);
    }
    at += size;
  }
  const seconds = ((duration ?? 0) * scale) / 1_000_000_000;
  return seconds > 0 && Number.isFinite(seconds) ? seconds : null;
}

export function probeVideoDurationSeconds(
  extension: string,
  bytes: Buffer,
): number | null {
  const value =
    extension === 'webm'
      ? webmDurationSeconds(bytes)
      : extension === 'mp4' || extension === 'mov'
        ? mp4DurationSeconds(bytes)
        : null;
  return value !== null && value > 0 && Number.isFinite(value)
    ? Math.max(1, Math.round(value))
    : null;
}
