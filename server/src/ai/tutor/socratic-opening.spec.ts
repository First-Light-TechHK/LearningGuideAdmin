import { withSocraticOpening } from './socratic-opening';
import { guidedReply, guidanceRules } from './socratic-guidance';

const question = '你是根据题目中的哪个条件确定这个比例的？';
const route = ['task', 'reasoning', 'equilibrium', 'stability', 'synthesis'];
it('A01–A10 previews the saved route without exposing the answer or changing the question', () => {
  const text = withSocraticOpening(question, true, {
    start: 'basis',
    ratio: true,
    route,
    conclusionOnly: true,
  });
  const [preview, first] = text.split('\n\n');
  expect(first).toBe(question);
  expect(preview).toMatch(
    /^你已经给出了结论.*依据.*相遇.*适应度.*平衡比例.*稳定/u,
  );
  expect(preview).not.toMatch(/\d|basis|task|synthesis|[？?]/u);
  expect(preview.length).toBeLessThanOrEqual(120);
  expect(route).toHaveLength(5);
});
it('A02 A03 A04 only previews unverified learning goals, with a natural start for help', () => {
  const starter = withSocraticOpening(question, true, {
    condition: 'no_attempt',
    start: 'task',
    route,
    ratio: true,
  });
  expect(starter).toContain('拆成几个小问题');
  expect(starter).not.toContain('答错');
  const partial = withSocraticOpening(question, true, {
    start: 'reasoning',
    route,
    ratio: true,
    condition: 'partially_correct',
    demonstrated: ['task'],
  });
  expect(partial).toMatch(/完成了部分推理.*平均适应度/u);
  expect(partial).not.toContain('相遇');
  expect(
    withSocraticOpening(question, true, {
      start: 'stability',
      route: ['stability', 'synthesis'],
      ratio: true,
    }),
  ).toBe('接下来我们检验平衡是否稳定。\n\n' + question);
});
it.each(['card', 'correction'])(
  'A05 A06 A12 A16 keeps teacher blocks without a generic preview on %s',
  (start) => {
    const body = 'What is the meaning of the term?';
    const output = withSocraticOpening(body, false, {
      start,
      route: ['secret_card', 'synthesis'],
      focus: 'private answer',
    });
    expect(output).not.toMatch(/secret|private|synthesis/);
    expect(output).toBe(body);
  },
);
it('A11 A13 C08 uses the existing decision and no free-form generated preview', () => {
  const ask = (focus: string) =>
    guidedReply({
      message: 'Compare these two accounts and explain their differences.',
      knowledge: 'A historical account.',
      zh: false,
      raw: JSON.stringify({
        kind: 'ask',
        question: 'What evidence do you have?',
        openingFocus: focus,
        preview: true,
      }),
    });
  expect(guidanceRules()).toContain('openingFocus');
  const history = ask('history');
  expect(withSocraticOpening(history.text, false, history.opening!)).toMatch(
    /historical context.*sources/,
  );
  const bad = ask('The answer is 123');
  expect(withSocraticOpening(bad.text, false, bad.opening!)).not.toContain(
    '123',
  );
  const reply = guidedReply({
    message: 'I need help',
    knowledge: 'A historical account.',
    zh: false,
    state: history.state,
    raw: JSON.stringify({
      kind: 'hint',
      question: 'Which source is relevant?',
    }),
  });
  expect(reply.opening).toBeUndefined();
  expect(reply.state?.firstAttempt).toBeTruthy();
});
it('A14 preserves the original question when a preview would exceed the reply limit', () => {
  const text = 'x'.repeat(15999) + '?';
  expect(withSocraticOpening(text, true, { start: 'card' })).toBe(text);
  expect(withSocraticOpening('', false, {})).toBe('');
});
