import { recoverLectureImages } from './lecture-image-recovery';
import {
  createLectureReferenceStream,
  type LectureReference,
} from './lecture-references';

const history: LectureReference = {
  kind: 'image',
  id: 'via-regia',
  code: 'L5_E03',
  label: 'L5_E03 · The Via Regia',
  value: '11111111-1111-4111-8111-111111111111.png',
  requires: [],
};
const vectors: LectureReference = {
  kind: 'image',
  id: 'vector-addition',
  code: 'Exhibit 1.11',
  label: 'Exhibit 1.11 · Vector addition',
  value: '22222222-2222-4222-8222-222222222222.png',
  requires: [],
};

async function* stream(chunks: string[]) {
  for (const chunk of chunks) yield await Promise.resolve(chunk);
}

async function render(
  chunks: string[],
  refs: LectureReference[],
  exists = jest.fn<Promise<boolean>, [string]>().mockResolvedValue(true),
) {
  const trace = {
    allowedIds: [] as string[],
    recoveredIds: [] as string[],
    missingIds: [] as string[],
    failedIds: [] as string[],
  };
  const renderer = createLectureReferenceStream(
    refs,
    'course',
    'slug',
    false,
    'release',
    new Set([1]),
  );
  let raw = '';
  let answer = '';
  for await (const chunk of recoverLectureImages(
    stream(chunks),
    refs,
    exists,
    trace,
  )) {
    raw += chunk;
    answer += renderer.write(chunk);
  }
  answer += renderer.finish([], answer);
  return { answer, raw, trace, exists, ids: [...renderer.objectIds] };
}

describe('automatic lecture image recovery', () => {
  it.each([history, vectors])(
    'places $code after its caption and before the next paragraph, regardless of chunking',
    async (ref) => {
      const text = `Intro [1].\r\n\r\n${ref.label}\r\n\r\nNext paragraph.`;
      for (const chunks of [[text], [...text]]) {
        const { answer, trace, ids, exists } = await render(chunks, [ref]);
        const image = `![${ref.label}][exhibit:release:${ref.id}]`;
        expect(answer).toContain('Intro [1].');
        expect(answer).toContain('Next paragraph.');
        expect(answer.split(image)).toHaveLength(2);
        expect(answer.indexOf(image)).toBeGreaterThan(answer.indexOf('Intro'));
        expect(answer.indexOf(image)).toBeLessThan(answer.indexOf('Next'));
        expect(answer).toContain(`/api/user/courses/slug/images/${ref.value}`);
        expect(exists).toHaveBeenCalledWith(ref.value);
        expect(trace.recoveredIds).toEqual([ref.id]);
        expect(ids).toEqual([ref.id]);
      }
    },
  );

  it('flushes the final caption without a newline and preserves order', async () => {
    const result = await render(
      [...`${vectors.label}\n\nAnother example.\n\n${history.label}`],
      [history, vectors],
    );
    expect(result.ids).toEqual([vectors.id, history.id]);
    expect(result.answer.match(/!\[/g)).toHaveLength(2);
  });

  it('leaves explicit markers intact and does not duplicate a recovered image', async () => {
    const marker = `[[ref:${history.id}]]`;
    const explicit = await render([...marker], [history]);
    expect(explicit.raw).toBe(marker);
    expect(explicit.trace.recoveredIds).toEqual([]);
    expect(explicit.ids).toEqual([history.id]);
    const mixed = await render(
      [...`${history.label}\n\n${marker}\n\n${history.label}`],
      [history],
    );
    expect(mixed.answer.match(/!\[/g)).toHaveLength(1);
    expect(mixed.exists).toHaveBeenCalledTimes(1);
  });

  it('ignores inline mentions, incorrect names, fenced code and sources', async () => {
    const text = [
      `See ${history.label} for details.`,
      'L5_E03 · A different interpretation',
      'L5_E03',
      history.label + ' '.repeat(50) + 'in context',
      '```text',
      history.label,
      '```',
      'Sources',
      history.label,
    ].join('\n');
    const result = await render([...text], [history]);
    expect(result.raw).toBe(text);
    expect(result.ids).toEqual([]);
    expect(result.exists).not.toHaveBeenCalled();
  });

  it('requires an allowed image with an unambiguous code', async () => {
    const ambiguous = {
      ...history,
      id: 'other',
      label: 'L5_E03 · Another title',
    };
    const formula: LectureReference = { ...history, kind: 'latex', value: 'x' };
    for (const refs of [[], [vectors], [formula], [history, ambiguous]]) {
      const result = await render([history.label], refs);
      expect(result.answer).toBe(history.label);
      expect(result.exists).not.toHaveBeenCalled();
    }
  });

  it('does not resume rendering after cancellation during a storage lookup', async () => {
    const controller = new AbortController();
    const trace = {
      allowedIds: [],
      recoveredIds: [],
      missingIds: [],
      failedIds: [],
    };
    const reply = recoverLectureImages(
      stream([history.label + '\n']),
      [history],
      () => {
        controller.abort(new Error('cancelled'));
        return Promise.resolve(true);
      },
      trace,
      controller.signal,
    );
    await expect(reply.next()).rejects.toThrow('cancelled');
    expect(trace.recoveredIds).toEqual([]);
  });

  it('keeps plain text when the asset is missing or storage fails', async () => {
    const exists = jest.fn((asset: string) =>
      asset === vectors.value
        ? Promise.reject(new Error('Storage unavailable'))
        : Promise.resolve(false),
    );
    const text = `${history.label}\n\n${vectors.label}\n\nStill readable.`;
    const result = await render([text], [history, vectors], exists);
    expect(result.answer).toBe(text);
    expect(result.ids).toEqual([]);
    expect(result.trace.missingIds).toEqual([history.id]);
    expect(result.trace.failedIds).toEqual([vectors.id]);
  });
});
