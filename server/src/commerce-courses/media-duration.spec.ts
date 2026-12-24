import { probeVideoDurationSeconds } from './media-duration';

function box(type: string, body: Buffer, extended = false) {
  const header = Buffer.alloc(extended ? 16 : 8);
  const size = header.length + body.length;
  header.writeUInt32BE(extended ? 1 : size);
  header.write(type, 4, 'ascii');
  if (extended) header.writeBigUInt64BE(BigInt(size), 8);
  return Buffer.concat([header, body]);
}

function movieHeader(version: 0 | 1) {
  const body = Buffer.alloc(version ? 112 : 100);
  body[0] = version;
  body.writeUInt32BE(1000, version ? 20 : 12);
  if (version) body.writeBigUInt64BE(3000n, 24);
  else body.writeUInt32BE(3000, 16);
  return box('mvhd', body, version === 1);
}

describe('ISO movie duration', () => {
  const ftyp = box('ftyp', Buffer.from('isom0000isom'));
  const decoy = Buffer.concat([Buffer.from('mvhd'), Buffer.alloc(32)]);
  it.each([0, 1] as const)(
    'reads the movie header v%i past padding and frame data',
    (version) => {
      const bytes = Buffer.concat([
        ftyp,
        box('free', decoy),
        box('mdat', decoy, true),
        box('moov', Buffer.concat([box('free', decoy), movieHeader(version)])),
      ]);
      expect(probeVideoDurationSeconds('mp4', bytes)).toBe(3);
      expect(probeVideoDurationSeconds('mov', bytes)).toBe(3);
    },
  );
  it('never invents a duration from video frames or a truncated moov', () => {
    const frames = box('mdat', movieHeader(0));
    const movie = box('moov', movieHeader(0));
    expect(
      probeVideoDurationSeconds('mp4', Buffer.concat([ftyp, frames])),
    ).toBeNull();
    expect(probeVideoDurationSeconds('mp4', movie.subarray(0, -1))).toBeNull();
  });
});
