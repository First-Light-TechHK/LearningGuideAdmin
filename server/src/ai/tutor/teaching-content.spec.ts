import { teachingContent, type TeachingView } from './teaching-content';
import { teachingLanguage, languageRequest } from './teaching-language';
import { createCorrectionCheck } from './socratic-correction';
import type { KnowledgeRelease } from '../../ks/contract/knowledge-client';
import type { LlmStreamOptions } from '../providers/llm-provider.interface';

const answer =
  'The unknown is a proportion. Let $x$ be the fraction of all birds that are hawks. With only two types, the dove fraction is $1-x$. Under random mixing these fractions also give the probabilities of meeting the two opponent types. The absolute counts are unnecessary.';
const claim =
  'I understand the encounter rules, but I need to know the number of each bird before I can write the equation.';
const excerpt = answer.slice(82, 82 + 147);
const english = 'What is the probability of meeting a dove?';
const chinese = '遇到鸽子的概率是多少？';
const card = {
  id: 'shares',
  name: 'Translating the two population shares into variables',
  answerMd: answer,
  description: claim,
  definitions: [
    {
      id: 'd',
      name: 'Probability',
      answerMd: 'Probability quantifies uncertainty.',
    },
  ],
  questions: [
    {
      id: 'q',
      depth: 'low' as const,
      question: english,
      answerMd: 'The probability is $1-x$.',
    },
  ],
};
const release: KnowledgeRelease = {
  id: 'v1',
  versionTag: '1',
  courseId: 'course',
  pages: [],
  socraticPackage: { version: 1, misunderstandings: [card], references: [] },
};
function presenter(
  version: string,
  responses: string[],
  previous?: TeachingView,
  locale: 'zh-CN' | 'en-GB' = 'zh-CN',
  owner = 'student',
) {
  const stream = jest.fn(async function* (options: LlmStreamOptions) {
    options.signal?.throwIfAborted();
    yield await Promise.resolve(responses.shift() ?? '');
  });
  const delivery = teachingContent({
    release,
    version,
    previous,
    language: { locale },
    owner,
    reference: 'A dove shares the food. The final equilibrium is private.',
    connect: () =>
      Promise.resolve({
        provider: { name: 'fixture', stream },
        runtime: { apiKey: '', model: 'fixture', baseUrl: '' },
      }),
  });
  return { ...delivery, stream };
}

it('L01–06 retains explicit language across numbers, quotes and subsequent answers', () => {
  const en = { locale: 'en-GB' as const };
  const zh = teachingLanguage(
    '我是根据 ' + claim + ' 来确定的',
    en,
    'en-GB',
    claim,
  );
  expect(zh.locale).toBe('zh-CN');
  expect(
    teachingLanguage('I think both types have equal fitness.', zh, 'zh-CN'),
  ).toEqual(en);
  for (const input of [
    '50%',
    '1-x',
    '$f_H(x) = −0.5x + 2(1-x)$',
    'https://example.org/test',
    '“Please explain in English.”',
    'Fitness',
  ])
    expect(teachingLanguage(input, zh, 'en-GB')).toEqual(zh);
  const locked = teachingLanguage('Please explain in English.', zh, 'zh-CN');
  expect(teachingLanguage('我不知道', locked, 'zh-CN').locale).toBe('en-GB');
  expect(teachingLanguage('请继续用中文', locked, 'en-GB').locale).toBe(
    'zh-CN',
  );
  expect(languageRequest('查看刚才的英文原文。')).toBe('original');
  expect(languageRequest('Show the original question.')).toBe('original');
});

it('L07–14 L19–21 L34 reproduces both recorded English inserts without exposing the grading key', async () => {
  const first = presenter('first', [
    '未知量是一个比例。设 ⟪0⟫ 为鹰占全部鸟类的比例。只有两种鸟，鸽子的比例为 ⟪1⟫。随机混合时，这两个比例也是遇到两类对手的概率。无需知道绝对数量。',
  ]);
  const prompt = '请举例说明你会如何使用这两个比例？';
  const text = await first.message([answer, prompt].join('\n\n'));
  expect(text).toContain('鸽子的比例为 $1-x$');
  expect(text).not.toContain('The unknown');
  expect(
    await presenter('first', [], first.view).recall('查看原文', true),
  ).toBe(answer);
  expect(
    await presenter('other', [], first.view).recall('查看原文', true),
  ).not.toContain(answer);
  expect(
    await presenter('first', [], first.view, 'zh-CN', 'other').recall(
      '查看原文',
      true,
    ),
  ).not.toContain(answer);
  const second = presenter('second', [
    '只有两种鸟，鸽子的比例为 ⟪0⟫。随机混合时，这些比例也是遇到两类对手的概率。',
  ]);
  const next = await second.message(
    '这题答错了。\n\n' + excerpt + '\n\n你会怎样计算平均适应度？',
  );
  expect(next).not.toContain('With only');
  expect(next).toContain('$1-x$');
  expect(
    await presenter('second', [], second.view).recall('查看原文', true),
  ).toBe(excerpt);
  const question = presenter('qa', [chinese]);
  expect(await question.present([english])).toEqual([chinese]);
  const query = presenter('qa', [], question.view);
  expect(await query.recall('查看问题原文', true)).toBe(english);
  expect(await query.recall('查看答案原文', true)).not.toContain('1-x');
  expect(JSON.stringify(question.view)).not.toContain('1-x');
  expect(
    await presenter('qa', [], undefined, 'en-GB').present([answer]),
  ).toEqual([answer]);
  expect(
    await presenter(
      'reverse',
      ['What is the probability of meeting a dove?'],
      undefined,
      'en-GB',
    ).present([chinese]),
  ).toEqual([english]);
});

it('L11–16 translates only a disclosed reference range, definition and professor answer', async () => {
  const result = presenter('range', [
    '鸽子分享食物。',
    '概率用于量化不确定性。',
    '概率是 ⟪0⟫。',
  ]);
  expect(
    await result.message(
      '参考答案中与这一步有关的原文是：A dove shares the food.',
    ),
  ).toBe('鸽子分享食物。');
  expect(
    await presenter('range', [], result.view).recall('查看原文', true),
  ).toBe('A dove shares the food.');
  expect(
    await result.present([
      card.definitions[0].answerMd,
      card.questions[0].answerMd,
    ]),
  ).toEqual(['概率用于量化不确定性。', '概率是 $1-x$。']);
});

it('L17 L22–26 fails closed on lost formula or inverted claim and reuses only verified translations', async () => {
  const broken = presenter('broken', ['省略公式。', '仍然缺失公式。']);
  expect(await broken.present([answer])).toBeUndefined();
  expect(broken.stream).toHaveBeenCalledTimes(2);
  const inverted = presenter('broken', [
    '未知量是 ⟪0⟫，其余是 ⟪1⟫。必须知道绝对数量，才能计算出正确的结果和遇到不同对手的概率。',
  ]);
  expect(await inverted.present([answer])).toBeUndefined();
  const cached = presenter('valid', [chinese]);
  expect(await cached.message(english)).toBe(chinese);
  const hit = presenter('valid', []);
  expect(await hit.message(english)).toBe(chinese);
  expect(hit.stream).not.toHaveBeenCalled();
  const changed = presenter('changed', [chinese]);
  await changed.message(english);
  expect(changed.stream).toHaveBeenCalledTimes(1);
});

it('L16 L19 L24–25 keeps raw image ranges across rendering, reuses pending work and honours retranslation', async () => {
  const original = 'See the graph.\n\n![graph](/api/files/images/course/1.png)';
  const connect = jest.fn(async () =>
    Promise.resolve({
      provider: {
        name: 'fixture',
        async *stream() {
          yield await Promise.resolve('请参见图表。\n\n⟪0⟫');
        },
      },
      runtime: { apiKey: '', baseUrl: '', model: 'fixture' },
    }),
  );
  const opts = {
    release: { ...release, pages: [{ title: 'Graph', contentMd: original }] },
    version: 'graph',
    owner: 'user',
    externalId: 'slug',
    language: { locale: 'zh-CN' as const },
    connect,
  };
  const result = teachingContent(opts);
  const first = result.message(original);
  const second = teachingContent(opts).message(original);
  const text = await first;
  expect(text).toBe('请参见图表。\n\n![graph](/api/files/images/course/1.png)');
  expect(await second).toBe(text);
  expect(connect).toHaveBeenCalledTimes(1);
  expect(result.render(text!)).toContain('/api/user/courses/slug/images/1.png');
  const next = teachingContent({ ...opts, previous: result.view });
  expect(await next.recall('查看原文', true)).toBe(original);
  expect(await next.recall('重新翻译', false)).toBe(text);
  expect(connect).toHaveBeenCalledTimes(2);
});

it('L28 rejects the recorded request to repeat the supplied complement', async () => {
  const outputs = [
    {
      question: '如果老鹰占全体鸟类的比例为 x，那么遇到鸽子的概率是多少？',
      source: 0,
      evidence: excerpt,
    },
    { supported: true, answer: '1-x', evidence: excerpt },
  ];
  const check = await createCorrectionCheck(
    card,
    { claim },
    'zh-CN',
    [],
    [],
    () => Promise.resolve(outputs.shift()),
  );
  expect(check.source).toBe('contrast');
});
