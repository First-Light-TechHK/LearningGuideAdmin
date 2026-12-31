import { lectureSupplement, supplementEvidence } from './lecture-supplement';
import type { ApprovedPart } from './ordered-lecture';

const prior = 'Water boils at a lower temperature at altitude.';
async function collect(chunks: string[], signal?: AbortSignal) {
  async function* input() {
    for (const chunk of chunks) yield await Promise.resolve(chunk);
  }
  let result = '';
  for await (const delta of lectureSupplement(input(), prior, signal))
    result += delta;
  return result;
}

describe('Lecture supplementary stream', () => {
  it('keeps a bounded evidence packet, skips oversized items intact and ignores unrelated answers', () => {
    const part: ApprovedPart = {
      source: 'qa_retrieval',
      title: 'Boiling',
      question: 'Why?',
      text: prior,
      cardId: 'p',
      original: prior + ' Not selected.',
      references: [],
      coverage: 'partial',
      excerpts: [prior],
    };
    const result = supplementEvidence(
      [
        { ...part, coverage: 'full', excerpts: ['Do not resend.'] },
        { ...part, cardId: 'large', excerpts: ['x'.repeat(6001)] },
        part,
        {
          ...part,
          cardId: 'b',
          supporting: true,
          excerpts: ['Pressure falls with height.'],
        },
      ],
      [],
    );
    expect(result.omitted).toEqual(['large']);
    expect(result.selected.map((p) => p.cardId)).toEqual(['p', 'b']);
    expect(result.text).toContain('already_shown');
    expect(result.text).toContain('"support"');
    expect(result.text).not.toMatch(/Not selected|Do not resend|xxx/);
  });
  it('checks the final paragraph and never deletes changed conditions', async () => {
    expect(
      await collect([
        prior,
        '\n\n',
        prior + ' Only at lower pressures.',
        '\n\n',
        prior,
      ]),
    ).toBe(prior + ' Only at lower pressures.');
    expect(await collect([prior])).toBe('');
  });
  it('does not cut across a fenced example, a table or a formula', async () => {
    for (const sample of [
      '~~~\n\n' + prior + '\n\n~~~',
      '| a | b |\n|---|---|\n| a | b |',
      '$$\n\n' + prior + '\n\n$$',
    ]) {
      expect(await collect([sample])).toBe(sample);
    }
  });
  it('aborts before emitting buffered text and isolates a regeneration', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(collect(['pending'], controller.signal)).rejects.toThrow();
    expect(await collect(['pending'])).toBe('pending');
  });
});
