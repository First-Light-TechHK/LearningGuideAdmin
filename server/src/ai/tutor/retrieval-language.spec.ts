import { retrievalQueries, translateSearchText } from './retrieval-language';

describe('English-first retrieval queries', () => {
  it('normalizes once, then picks a Chinese query for a Chinese-only release', async () => {
    const translate = jest.fn(async (text: string, language: 'en' | 'zh') => {
      await Promise.resolve();
      if (text === '¿Cómo se actualiza el estado?' && language === 'en')
        return 'How is the state updated?';
      if (language === 'zh') return '如何更新状态？';
    });
    const observe = jest.fn();
    const queries = retrievalQueries(translate, () => true, observe);
    const question = '¿Cómo se actualiza el estado?';
    expect(
      await Promise.all([queries.english(question), queries.english(question)]),
    ).toEqual(['How is the state updated?', 'How is the state updated?']);
    expect(await queries.fallback(question)).toBe('如何更新状态？');
    queries.usedFallback('如何更新状态？');
    expect(translate.mock.calls).toEqual([
      [question, 'en'],
      [question, 'zh'],
    ]);
    expect(observe).toHaveBeenLastCalledWith('zh', true);
  });

  it('retries once when a Chinese query gets an unusable first result', async () => {
    const stream = jest.fn();
    stream.mockImplementationOnce(async function* () {
      yield await Promise.resolve('invalid JSON');
    });
    stream.mockImplementationOnce(async function* () {
      yield await Promise.resolve(
        JSON.stringify({ text: 'What is a trajectory?' }),
      );
    });
    await expect(
      translateSearchText(
        { name: 'test', stream },
        { model: 'test', apiKey: '', baseUrl: '' },
        '什么是轨迹？',
        'en',
      ),
    ).resolves.toBe('What is a trajectory?');
    expect(stream).toHaveBeenCalledTimes(2);
  });

  it('preserves lesson identifiers, Fahrenheit, decimals and formulas in a translated query', async () => {
    const run = (translation: string) =>
      translateSearchText(
        {
          name: 'fixture',
          stream: () =>
            (async function* () {
              yield Promise.resolve(JSON.stringify({ text: translation }));
            })(),
        },
        { model: 'test', apiKey: '', baseUrl: '' },
        'L3-F14 中，不要把 30°F 或 $x+1$ 改掉。',
        'en',
      );
    expect(await run('In ⟪0⟫, do not change ⟪1⟫ or ⟪2⟫.')).toBe(
      'In L3-F14, do not change 30°F or $x+1$.',
    );
    expect(await run('In ⟪0⟫, do not change 30°C.')).toBeUndefined();
    expect(await run('In ⟪0⟫, change ⟪1⟫ and ⟪2⟫.')).toBeUndefined();
  });
});
