import { retrievalQueries, translateSearchText } from './retrieval-language';
import type { LlmStreamOptions } from '../providers/llm-provider.interface';

describe('English-first retrieval queries', () => {
  async function translate(
    input: string,
    output: string,
    ordinary = true,
    language: 'en' | 'zh' = 'en',
  ) {
    const prompts: string[] = [];
    const result = await translateSearchText(
      {
        name: 'fixture',
        async *stream(options) {
          prompts.push(options.messages[0].content);
          yield await Promise.resolve(JSON.stringify({ text: output }));
        },
      },
      { model: 'test', apiKey: '', baseUrl: '' },
      input,
      language,
      undefined,
      ordinary,
    );
    return { result, prompts };
  }

  it.each([
    ['这是不是一个例子？', 'Is this an example?'],
    ['能不能讲一下？', 'Could you explain?'],
    ['物体会不会移动？', 'Will the object move?'],
    ['有没有其他解法？', 'Are there other solutions?'],
    ['可不可以换一个单位？', 'Can we use another unit?'],
    ['应不应该考虑摩擦？', 'Should we consider friction?'],
    ['要不要比较两者？', 'Should we compare them?'],
    [
      '能不能说说它是不是稳定？',
      'Can you tell me whether or not it is stable?',
    ],
  ])(
    'translates neutral ordinary questions on the first try: %s',
    async (input, output) => {
      const { result, prompts } = await translate(input, output);
      expect(result).toBe(output);
      expect(prompts).toHaveLength(1);
      expect(prompts[0]).toContain('neutral yes/no questions');
      expect(prompts[0]).not.toContain('Preserve each negation explicitly');
    },
  );

  it.each([
    ['这是不是不能发生？', 'Is it true that this cannot happen?'],
    ['能不能不要省略步骤？', 'Could you not skip steps?'],
    [
      '我不是很明白，能不能再讲？',
      'I do not understand. Can you explain again?',
    ],
    ['他说的不是不是这个意思吗？', 'Did he not mean something different?'],
    [
      '没有温差时会不会传热？',
      'Will heat transfer without a temperature difference?',
    ],
  ])(
    'preserves a separate negative in an ordinary question: %s',
    async (input, output) => {
      const { result, prompts } = await translate(input, output);
      expect(result).toBe(output);
      expect(prompts[0]).toContain('Preserve each negation explicitly');
      const dropped = await translate(input, 'Does this apply?');
      expect(dropped.result).toBeUndefined();
      expect(dropped.prompts).toHaveLength(2);
    },
  );

  it('does not use a neutral pair as evidence for an English negative', async () => {
    const input = 'Can this not happen?';
    const response = '这是不是会发生？';
    expect(
      (await translate(input, response, true, 'zh')).result,
    ).toBeUndefined();
    expect((await translate(input, response, false, 'zh')).result).toBe(
      response,
    );
    const legacy = await translate(
      '有没有其他解法？',
      'Are there other solutions?',
      false,
    );
    expect(legacy.result).toBeUndefined();
    expect(legacy.prompts[0]).not.toContain('neutral yes/no questions');
  });

  it('does not turn a neutral question into a negative or discard a separate negative', async () => {
    expect(
      (await translate('能不能解释？', 'Can you not explain?')).result,
    ).toBeUndefined();
    expect(
      (
        await translate(
          '这是不是不会变化？',
          'Tell me whether or not this changes.',
        )
      ).result,
    ).toBeUndefined();
  });

  it('still requires every protected literal once and in order', async () => {
    const input = 'L3-F14 中，30°F 是不是满足 $x+1$？';
    expect(
      (await translate(input, 'In ⟪0⟫, does ⟪1⟫ satisfy ⟪2⟫?')).result,
    ).toBe('In L3-F14, does 30°F satisfy $x+1$?');
    for (const output of [
      'Does ⟪1⟫ satisfy ⟪2⟫?',
      'Does ⟪0⟫ satisfy ⟪2⟫ in ⟪1⟫?',
      'In ⟪0⟫, does ⟪1⟫ satisfy ⟪1⟫?',
    ]) {
      expect((await translate(input, output)).result).toBeUndefined();
    }
  });

  it('keeps the original validity checks and only opts ordinary short translations into structured settings', async () => {
    const stream = jest
      .fn<AsyncGenerator<string>, [LlmStreamOptions]>()
      .mockImplementation(async function* () {
        yield await Promise.resolve(
          '{"text":"I do not understand heat transfer."}',
        );
      });
    const runtime = {
      model: 'deepseek/deepseek-v4.1-flash',
      apiKey: '',
      baseUrl: '',
    };
    for (const ordinary of [false, true]) {
      await expect(
        translateSearchText(
          { name: 'test', stream },
          runtime,
          '我不是很理解传热。',
          'en',
          undefined,
          ordinary,
        ),
      ).resolves.toBe('I do not understand heat transfer.');
    }
    expect(stream.mock.calls[0][0]).not.toHaveProperty('reasoningEnabled');
    expect(stream.mock.calls[1][0]).toMatchObject({ reasoningEnabled: false });
    expect(stream.mock.calls[1][0]).not.toHaveProperty('reasoningEffort');
    stream.mockImplementation(async function* () {
      yield await Promise.resolve('{"text":"I understand heat transfer."}');
    });
    await expect(
      translateSearchText(
        { name: 'test', stream },
        runtime,
        '我不是很理解传热。',
        'en',
        undefined,
        true,
      ),
    ).resolves.toBeUndefined();
  });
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
