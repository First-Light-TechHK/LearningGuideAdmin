import {
  attemptKey,
  guidedReply,
  guidanceRules,
  studentAttempt,
  type GuidanceState,
} from './socratic-guidance';
import { readSocraticTrace, writeSocraticTrace } from './socratic-trace';

const goal = '什么是状态空间？';
const question = '你会记录哪些可能的温度？';
const state = { goal, question };
const source = '状态空间包含系统的所有可能状态。';
const knowledge = source + '温度读数可以改变。';
const scope = {
  owner: 'u',
  conversationId: 'c',
  courseId: 'biology',
  releaseId: 'r',
  question: goal,
  answer: question,
};
const first = '有当前状态';
const prompted = { ...state, firstAttempt: attemptKey(first) };
function reply(
  data: object,
  progress?: GuidanceState,
  message = '还要考虑其他所有可能状态',
) {
  return guidedReply({
    raw: JSON.stringify(data),
    knowledge,
    message,
    state: progress,
    zh: true,
  });
}

it('checks the two contributions together and lets a complete second attempt conclude immediately', () => {
  const history = [
    { role: 'user', content: first },
    { role: 'user', content: '无关回答' },
  ];
  const previous = studentAttempt(prompted.firstAttempt, history);
  expect(guidanceRules(prompted, previous)).toContain(first);
  const decision = {
    kind: 'correct',
    evidence: '所有可能状态',
    resolved: true,
    source,
    explanation: source,
  };
  expect(reply(decision, prompted)).toMatchObject({
    text: '答对了。\n\n' + source,
    log: { action: 'conclude', outcome: 'prompted' },
  });
  expect(reply(decision, state).log.outcome).toBe('independent');
  expect(reply({ ...decision, evidence: '伪造' }, state).state).toBe(state);
});
it('keeps the same pending task across hints, summaries and retry, then resets for a new step', () => {
  const hint = reply(
    { kind: 'incorrect', question: '还可以记录什么？', explanation: source },
    state,
    first,
  );
  expect(hint.state).toEqual(prompted);
  expect(hint.text).not.toContain(source);
  expect(
    reply({ kind: 'summary', points: [source] }, hint.state).state,
  ).toEqual(prompted);
  expect(reply({ kind: 'summary_stop' }, hint.state).state).toBeUndefined();
  expect(reply({ kind: 'unavailable' }, hint.state).state).toEqual(prompted);
  expect(reply({ kind: 'stop' }, hint.state).text).not.toContain(source);
  const next = reply(
    {
      kind: 'insufficient',
      source: '温度读数可以改变。',
      explanation: '温度读数可以改变。',
      question: '如何概括所有读数？',
      resolved: false,
    },
    prompted,
  );
  expect(next.log.outcome).toBe('explained');
  expect(next.text).not.toContain(source);
  expect(next.state?.firstAttempt).toBeUndefined();
  expect(next.state?.goal).toBe(goal);
  expect(
    reply({ kind: 'new_topic', question }, prompted, '轨迹是什么？').state,
  ).toEqual({ goal: '轨迹是什么？', question });
});
it('never uses unsupported explanations or leaks course answers through the opening question', () => {
  for (const q of [
    source + question,
    '答案是 7，对吗？',
    '<courseware>123</courseware>？',
    '选哪个？为什么？',
  ]) {
    expect(
      reply({ kind: 'ask', question: q }, undefined, goal).text,
    ).not.toContain(q);
  }
  expect(
    reply(
      { kind: 'direct', explanation: source, source: '不存在', resolved: true },
      prompted,
    ),
  ).toMatchObject({ state: prompted, log: { action: 'decision_unavailable' } });
});
it('keeps controls out of hints and permits a known experiment only after conclusion', () => {
  const courseware = { referenceId: 'lab', inputs: { n: 10 } };
  const input = {
    message: first,
    zh: true,
    knowledge,
    coursewareContext: JSON.stringify({
      candidates: [
        {
          referenceId: 'lab',
          title: 'Lab',
          teachingNotes: 'other',
          guide: 'Adjust n',
          inputs: {
            n: {
              type: 'number',
              label: 'n',
              meaning: 'Count',
              min: 1,
              max: 10,
            },
          },
        },
      ],
    }),
  };
  const raw = JSON.stringify({
    kind: 'hint',
    question,
    explanation: source,
    source,
    resolved: true,
    courseware,
  });
  expect(guidedReply({ ...input, state, raw }).text).toBe(
    '我们把这一步拆小一点。\n\n' + question,
  );
  expect(guidedReply({ ...input, state: prompted, raw }).text).toBe(
    source + '<courseware>' + JSON.stringify(courseware) + '</courseware>',
  );
  for (const invalid of [
    { ...courseware, inputs: { n: 11 } },
    { ...courseware, inputs: { invalid: 2 } },
    { ...courseware, targetInstanceId: 'lab' },
    { targetInstanceId: 'lab', inputs: { n: 1 } },
  ]) {
    const unsafe = JSON.stringify({
      ...(JSON.parse(raw) as Record<string, unknown>),
      courseware: invalid,
    });
    expect(guidedReply({ ...input, state: prompted, raw: unsafe }).text).toBe(
      source,
    );
  }
  expect(
    guidedReply({ ...input, state: prompted, raw: raw.replace('lab', 'other') })
      .text,
  ).toBe(source);
});

it('recaps only previously delivered conclusions, never arbitrary model claims', () => {
  const prior = '读数可以改变。';
  const result = guidedReply({
    raw: JSON.stringify({ kind: 'summary', points: [prior, source] }),
    message: '回顾一下',
    state,
    knowledge,
    zh: true,
    history: [{ role: 'assistant', content: prior }],
  });
  expect(result.text).toContain(prior);
  expect(result.text).not.toContain(source);
  expect(result.state).toEqual(state);
});

it('V06 V11 V12 refuses to reopen a spent question or advance without the current answer', () => {
  const grade = {
    kind: 'correct',
    evidence: '所有可能状态',
    resolved: false,
    question: '换个说法，' + question,
  };
  for (const attempt of [grade, { ...grade, source, explanation: source }]) {
    expect(reply(attempt, prompted)).toMatchObject({
      state: prompted,
      log: { action: 'decision_unavailable' },
    });
  }
  const finished = reply(
    { ...grade, source, explanation: source, question: '状态空间有哪些应用？' },
    prompted,
  );
  expect(finished.text).toContain(source);
  expect(finished.state?.firstAttempt).toBeUndefined();
});

it('separates ordinary and card signatures and never signs an oversized payload', () => {
  const token = writeSocraticTrace(prompted, scope);
  expect(readSocraticTrace(token, scope, true)).toEqual(prompted);
  expect(readSocraticTrace(token, scope)).toBeUndefined();
  expect(
    readSocraticTrace(token, { ...scope, owner: 'v' }, true),
  ).toBeUndefined();
  expect(
    writeSocraticTrace({ ...prompted, goal: '测'.repeat(2000) }, scope),
  ).toBeUndefined();
});
