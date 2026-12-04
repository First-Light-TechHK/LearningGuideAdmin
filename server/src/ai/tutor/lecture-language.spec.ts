import type { LlmProvider } from '../providers/llm-provider.interface';
import { lectureLanguage, translateLectureText } from './lecture-language';

describe('Lecture answer language', () => {
  it('keeps interface locale separate and honors an explicit choice', () => {
    expect(lectureLanguage('¿Qué es una variable?', '', 'en-GB')).toBe('es');
    expect(
      lectureLanguage('什么是向量？Please answer in English.', '', 'zh-CN'),
    ).toBe('en-GB');
    expect(lectureLanguage('ベクトルとは何ですか？', '', 'zh-CN')).toBe('auto');
    expect(lectureLanguage('L1-F01', '什么是向量？', 'en-GB')).toBe('zh-CN');
  });

  it('restores the supplied formula and rejects altered references', async () => {
    const translate = (result: string) => {
      const provider: LlmProvider = {
        name: 'fixture',
        stream: () =>
          (async function* () {
            yield Promise.resolve(result);
          })(),
      };
      return translateLectureText(
        provider,
        { model: 'test', baseUrl: '', apiKey: '' },
        'See [Figure](refobj:fig) and $x$.',
        '¿Qué significa?',
        'es',
      );
    };
    await expect(translate('Véase ⟪0⟫ y ⟪1⟫.')).resolves.toBe(
      'Véase [Figure](refobj:fig) y $x$.',
    );
    await expect(
      translate('Véase [otro](refobj:unknown).'),
    ).resolves.toBeUndefined();
    await expect(translate('Véase ⟪0⟫.')).resolves.toBeUndefined();
  });

  it('keeps all paragraph boundaries, numbers and formulas or rejects a partial translation', async () => {
    const source =
      'The path takes 5 years.\n\nThe update is $x+1$ after 10 years.';
    const translate = (result: string) =>
      translateLectureText(
        {
          name: 'fixture',
          stream: () =>
            (async function* () {
              yield Promise.resolve(result);
            })(),
        },
        { model: 'test', baseUrl: '', apiKey: '' },
        source,
        '请用中文解释。',
        'zh-CN',
      );
    await expect(
      translate('这条路径需要 ⟪0⟫ 年。⟪1⟫经过 ⟪3⟫ 年后按 ⟪2⟫ 更新。'),
    ).resolves.toBeUndefined();
    await expect(
      translate('这条路径需要 ⟪0⟫ 年。⟪1⟫更新为 ⟪2⟫，经过 ⟪3⟫ 年。'),
    ).resolves.toBe('这条路径需要 5 年。\n\n更新为 $x+1$，经过 10 年。');
    await expect(translate('这条路径需要 ⟪0⟫ 年。')).resolves.toBeUndefined();
  });
});
