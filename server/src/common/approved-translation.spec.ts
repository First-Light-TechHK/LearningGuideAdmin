import {
  LlmTimeoutError,
  type LlmProvider,
  type LlmStreamOptions,
} from '../ai/providers/llm-provider.interface';
import {
  approvedBodyLocale,
  translateApprovedBody,
  validateApprovedTranslation,
} from './approved-translation';

const en =
  'A state variable is measurable.\n\nWater can be at 80°C, and $x = 2$ is shown [here](refobj:example).';
const zh =
  '状态变量可以测量。\n\n水温可以是 80°C，$x = 2$ 的示例见 [here](refobj:example)。';
const runtime = {
  model: 'test-model',
  apiKey: 'test-key',
  baseUrl: 'http://example.invalid',
};

function provider(...outputs: string[]) {
  const stream = jest.fn(async function* (opts: LlmStreamOptions) {
    opts.signal?.throwIfAborted();
    yield (await Promise.resolve(outputs.shift())) ?? '';
  });
  return { name: 'test', stream } satisfies LlmProvider;
}

describe('published teaching translations', () => {
  it('keeps numeric values, compound units, references, formulas and paragraphs', () => {
    expect(validateApprovedTranslation(en, zh, 'zh-CN')).toBe(true);
    expect(validateApprovedTranslation(zh, en, 'en-GB')).toBe(true);
    for (const changed of [
      zh.replace('80°C', '27°C'),
      zh.replace('80°C', '80K'),
      zh.replace('$x = 2$', '$x = 3$'),
      zh.replace('refobj:example', 'refobj:other'),
      zh.replace('\n\n', ' '),
      zh.replace('水温可以是 80°C，$x = 2$ 的示例见', '80°C，$x = 2$'),
    ])
      expect(validateApprovedTranslation(en, changed, 'zh-CN')).toBe(false);
    expect(validateApprovedTranslation(en, en, 'zh-CN')).toBe(false);
    expect(
      validateApprovedTranslation(
        'The speed is 5 m/s.',
        '速度是 5 m/h。',
        'zh-CN',
      ),
    ).toBe(false);
    expect(
      approvedBodyLocale('Water is in a cup. 温度 is measured at 80°C.'),
    ).toBe('en-GB');
    expect(approvedBodyLocale('保持温度为 80°C。')).toBe('zh-CN');
  });

  it('uses the release glossary and restores protected literals before returning', async () => {
    const llm = provider(
      '状态变量可以测量。\n\n水温可以是 ⟪0⟫，⟪1⟫ 的示例见 ⟪2⟫。',
    );
    await expect(
      translateApprovedBody(llm, runtime, en, 'zh-CN', [
        { en: 'state variable', zh: '状态变量' },
        { en: 'eigenvector', zh: '特征向量' },
      ]),
    ).resolves.toEqual({ body: zh });
    const request = llm.stream.mock.calls[0]?.[0]?.messages[1].content;
    expect(request).toContain('状态变量');
    expect(request).not.toContain('特征向量');
  });

  it('retries a timeout within the total request budget', async () => {
    const llm = provider(
      '状态变量可以测量。\n\n水温可以是 ⟪0⟫，⟪1⟫ 的示例见 ⟪2⟫。',
    );
    llm.stream.mockImplementationOnce(async function* () {
      await Promise.reject(new LlmTimeoutError());
      yield '';
    });
    await expect(
      translateApprovedBody(llm, runtime, en, 'zh-CN'),
    ).resolves.toEqual({ body: zh });
    expect(llm.stream).toHaveBeenCalledTimes(2);
    expect(llm.stream.mock.calls[0][0].timeoutMs).toBe(11_000);
    expect(llm.stream.mock.calls[1][0].timeoutMs).toBeLessThanOrEqual(20_000);
  });

  it('tries a corrected prompt once and still rejects invalid output', async () => {
    const invalid = provider('无效输出。', '还是缺少原文段落。');
    await expect(
      translateApprovedBody(invalid, runtime, en, 'zh-CN'),
    ).resolves.toEqual({ failure: 'invalid_translation' });
    expect(invalid.stream).toHaveBeenCalledTimes(2);
    expect(invalid.stream.mock.calls[1][0].messages[0].content).toContain(
      'failed validation',
    );
  });

  it('cancels translation without retrying', async () => {
    const controller = new AbortController();
    const llm = provider();
    llm.stream.mockImplementationOnce(async function* () {
      await Promise.resolve();
      controller.abort();
      yield '不完整';
    });
    await expect(
      translateApprovedBody(llm, runtime, en, 'zh-CN', [], {
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(llm.stream).toHaveBeenCalledTimes(1);
  });
});
