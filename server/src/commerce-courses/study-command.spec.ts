import { randomUUID } from 'node:crypto';
import { studyCommand } from './study-command';

const body = {
  requestId: randomUUID(),
  language: 'en-GB',
  patch: { titleEn: 'title' },
};

describe('study command boundary', () => {
  it.each([undefined, '*', 'W/"r7"', '"r7", "r8"', '"r-1"', '"r2147483648"'])(
    'rejects a missing or invalid condition %p',
    (condition) => {
      expect(() => studyCommand(condition, body)).toThrow(
        expect.objectContaining({ status: condition ? 400 : 428 }),
      );
    },
  );

  it.each([
    null,
    {},
    { ...body, requestId: 'shared' },
    { ...body, actor: randomUUID() },
    { ...body, language: 'unknown' },
    { ...body, patch: {} },
    { ...body, patch: { titleEn: null } },
    { ...body, patch: { readings: [] } },
    { ...body, patch: { points: null } },
    { ...body, patch: { triggers: {} } },
    { ...body, patch: { unknown: 'x' } },
  ])('rejects malformed data %p before entering a transaction', (input) => {
    expect(() => studyCommand('"r0"', input)).toThrow(
      expect.objectContaining({ status: 400 }),
    );
  });

  it('normalizes object order, preserves row order, and distinguishes clearing from omission', () => {
    const fingerprint = (patch: object) =>
      studyCommand('"r0"', { ...body, patch }).fingerprint;
    const rows = [{ title: 'one' }, { title: 'two' }];
    expect(fingerprint({ titleEn: '', points: rows })).toEqual(
      fingerprint({ points: rows, titleEn: '' }),
    );
    expect(fingerprint({ points: rows })).not.toEqual(
      fingerprint({ points: rows, titleEn: '' }),
    );
    expect(fingerprint({ points: rows })).not.toEqual(
      fingerprint({ points: [...rows].reverse() }),
    );
  });
});
