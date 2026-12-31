import type { KnowledgeClient } from '../../ks/contract/knowledge-client';
import type { ApplicationTutorDto } from '../dto/application-assessment.dto';
import type { LlmProvider } from '../providers/llm-provider.interface';
import { applicationDialogue } from './application-dialogue';
import { assessmentSocratic } from './assessment-socratic';
import { ordinaryReply } from './ordinary-socratic';
import { runSocraticTurn } from './socratic-dialogue';
import { attemptKey } from './socratic-guidance';

// S01. Independent corpus. Every call starts with a fresh synthetic release.
// Observe the delivered turn and saved task, not the wording of the system prompt.
const cases = [
  {
    id: 'archives',
    locale: 'en-GB',
    claim: 'The two chronicles are independent',
    reason: 'they have different titles',
    question: 'How could you test the independence of the chronicles?',
    correction: 'The writers might have copied a common source.',
    clue: 'Compare the order of the anecdotes. What do you notice?',
    help: 'Could you give me a pointer?',
    work: 'I checked the titles against the catalogue',
    opening: 'How would you investigate the chronicles further?',
    rejected: 'Which chronicle would you start with?',
    message: 'I am not sure whether the chronicles are independent.',
  },
  {
    id: 'sound',
    locale: 'zh-CN',
    claim: '这个音调一定更高',
    reason: '声音更响',
    question: '怎样设计实验来比较两个音调？',
    correction: '音调取决于振动频率。',
    clue: '观察两段录音的波形，你会选哪一段来做对照？',
    help: '能稍微指点一下吗？',
    work: '我用同一个话筒录了两次',
    opening: '你会怎样比较两个音调？',
    rejected: '选择哪种仪器来研究音调？',
    message: '我拿不准这两个音调是否一样。',
  },
  {
    id: 'sampling',
    locale: 'en-GB',
    claim: 'The survey represents the town',
    reason: 'every visitor answered',
    question: 'How could we assess the survey coverage?',
    correction: 'Residents who never visited could not respond.',
    clue: 'Consider the location of the survey. Who would you meet there?',
    help: 'I have run out of ideas.',
    work: 'I listed the postcodes in the replies',
    opening: 'What would you want to know about the survey?',
    rejected: 'What is the purpose of a survey?',
    message: 'Maybe the survey represents everyone.',
  },
  {
    id: 'geometry',
    locale: 'zh-CN',
    claim: '这两个三角形一定全等',
    reason: '它们的面积相同',
    question: '怎样检验这两个三角形是否全等？',
    correction: '面积相同的三角形可以有不同的边长。',
    clue: '试着在方格纸上画图，你能画出哪些形状？',
    help: '下一步我确实没思路了。',
    work: '我把两个顶点重合了',
    opening: '你会怎样检查三角形的形状？',
    rejected: '三角形可以怎样分类？',
    message: '我猜这两个三角形一样大。',
  },
] as const;
type Case = (typeof cases)[number];
type State = NonNullable<ApplicationTutorDto['state']>;
type Input = Parameters<typeof runSocraticTurn>[0];
const runtime = { model: 'fixture', apiKey: '', baseUrl: '' };
function source(c: Case) {
  const item = {
    id: c.id + '-q',
    depth: 'low' as const,
    question: c.question,
    answerMd: c.correction,
  };
  const card = {
    id: c.id,
    name: c.id,
    description: c.claim,
    answerMd: c.correction,
    definitions: [],
    questions: [item],
  };
  const pack = {
    version: 1 as const,
    misunderstandings: [card],
    references: [],
  };
  const state = {
    cardId: card.id,
    questionId: item.id,
    lowMisses: 0,
    answered: [],
  };
  return { pack, state };
}
function stream(result: unknown) {
  const provider: LlmProvider = {
    name: 'holdout',
    async *stream() {
      const text = typeof result === 'string' ? result : JSON.stringify(result);
      yield await Promise.resolve(text.slice(0, 5));
      yield text.slice(5);
    },
  };
  return provider;
}
function turn(
  c: Case,
  message: string,
  result: unknown,
  extra: Partial<Input> = {},
) {
  return runSocraticTurn({
    pack: source(c).pack,
    pages: [],
    candidateIds: [c.id],
    provider: stream(result),
    runtime,
    topic: c.question,
    locale: c.locale,
    message,
    ...extra,
  });
}
const blank = {
  intent: 'confusion',
  answerForm: 'no_attempt',
  stance: 'none',
  certainty: 'unclear',
  claim: '',
  reasoning: '',
  correctPart: '',
  incorrectPart: '',
  claimedCalculation: false,
  missingPart: '',
  confusionTarget: '',
};
function mistaken(c: Case) {
  const text =
    c.claim + (c.locale === 'zh-CN' ? '，因为' : ' because ') + c.reason;
  return {
    text,
    response: {
      kind: 'match',
      intent: 'answer',
      relation: 'explicit',
      evidence: text,
      cardId: c.id,
      depth: 'low',
      analysis: {
        ...blank,
        intent: 'answer',
        answerForm: 'conceptual_reasoning',
        stance: 'assertion',
        certainty: 'asserted',
        claim: c.claim,
        reasoning: c.reason,
        incorrectPart: c.claim,
      },
    },
  };
}

// 24. Hold the named candidate and topic constant across stances and faults.
describe.each(cases)('N01 N02 N04 $id', (c) => {
  const { text, response } = mistaken(c);
  const zh = c.locale === 'zh-CN';
  it('delivers the authored probe on an explicit erroneous inference', async () => {
    const result = await turn(c, text, response);
    expect(result.blocks?.at(-1)).toBe(c.question);
    expect(result.blocks?.join(' ')).not.toContain(c.correction);
    expect(result.state).toMatchObject(source(c).state);
  });
  it.each([
    [
      'quotation',
      'answer',
      zh ? '书中原话是“' + text + '”。' : 'The writer says “' + text + '”.',
    ],
    [
      'hypothesis',
      'hypothesis',
      zh
        ? '假如' + text + '，如何检验？'
        : 'Suppose ' + text + '. How can we test it?',
    ],
    [
      'question',
      'clarify_question',
      zh
        ? '如何评价“' + text + '”这个说法？'
        : 'How would you assess the argument “' + text + '”?',
    ],
    [
      'denial',
      'challenge',
      zh
        ? '我反对“' + text + '”的说法。'
        : 'I reject the claim that ' + text + '.',
    ],
  ] as const)(
    'does not diagnose a %s even when the model selects the card',
    async (stance, intent, message) => {
      const result = await turn(c, message, {
        ...response,
        intent,
        analysis: { ...response.analysis, intent, stance },
      });
      expect(result.state?.cardId).not.toBe(c.id);
      expect(result.blocks?.join(' ') ?? '').not.toContain(c.question);
      expect(result.log.outcome).toBeUndefined();
    },
  );
  it('does not deliver the card on a broken decision', async () => {
    const fault = {
      archives: { ...response, cardId: 'absent' },
      sound: { ...response, evidence: '这句话没有出现过' },
      sampling: JSON.stringify(response).slice(0, -3),
      geometry: { decision: response, kind: 'none' },
    };
    const result = await turn(c, text, fault[c.id]);
    expect(result.state?.cardId).toBeUndefined();
    expect(result.blocks?.join(' ') ?? '').not.toContain(c.question);
    expect(result.log.outcome).toBeUndefined();
  });
});

function bridge(c: Case, message: string, response: object, prior?: State) {
  const { pack, state } = source(c);
  const request: ApplicationTutorDto = {
    externalCourseId: 'study',
    evaluationId: 'attempt',
    userId: 'learner',
    releaseId: 'edition',
    locale: c.locale,
    question: c.question,
    answer: c.claim,
    message,
    discipline: c.id === 'archives' ? 'European Humanities' : 'Science',
    dialogueVersion: 'socratic.v2',
    teachingVersion: 'teaching.v1',
    state: prior ?? {
      key: c.id,
      question: c.question,
      returns: [],
      completed: [],
      prompted: false,
      session: { version: 2, card: state, origin: c.id },
    },
  };
  return assessmentSocratic(request, {
    release: {
      id: 'edition',
      courseId: 'study',
      versionTag: 'v1',
      pages: [{ title: c.id, contentMd: c.correction }],
      socraticPackage: pack,
    },
    reference: c.correction,
    knowledge: {} as KnowledgeClient,
    runtime,
    provider: stream(response),
    prompts: { basePrompt: '', modePrompt: '' },
    candidates: [c.id],
    decision: {},
    signal: new AbortController().signal,
  }).intercept();
}

// 16. Compare pure requests with the same requests following genuine work.
describe.each(cases)('N06 O01–O06 $id', (c) => {
  const pure = {
    kind: 'insufficient',
    disclosure: 'safe',
    hint: c.clue,
    analysis: { ...blank, confusionTarget: c.help },
  };
  const mixed = {
    ...pure,
    kind: 'partial',
    evidence: c.work,
    analysis: {
      ...pure.analysis,
      intent: 'partial_answer',
      stance: 'assertion',
      certainty: 'asserted',
      answerForm: 'mixed_response',
      reasoning: c.work,
      correctPart: c.work,
    },
  };
  const work = c.work + (c.locale === 'zh-CN' ? '。' : '. ') + c.help;
  it('ordinary: help precedes a grounded explanation with no independent credit', async () => {
    const first = await turn(c, c.help, pure, { state: source(c).state });
    expect(first.blocks?.at(-1)).toBe(c.clue);
    expect(first.blocks?.join(' ')).not.toContain(c.correction);
    expect(first.state?.clarified).toBe(true);
    expect(first.log.outcome).toBeUndefined();
    const second = await turn(
      c,
      c.help,
      {
        ...pure,
        explanation: c.correction,
        source: c.correction,
        resolved: true,
      },
      { state: structuredClone(first.state), firstAttempt: c.help },
    );
    expect(second.blocks).toContain(c.correction);
    expect(second.log.outcome).toBe('explained');
  });
  it('assessment: a delivered clue changes help but does not close the goal', async () => {
    const first = await bridge(c, c.help, pure);
    expect(first?.text).toContain(c.clue);
    expect(first?.text).not.toContain(c.correction);
    const saved = structuredClone(first!.state);
    expect(saved.prompted).toBe(true);
    expect(saved.session.support).toBe('prompted');
    expect(saved.completed).toEqual([]);
    expect(saved.progress ?? []).toEqual([]);
    expect(saved.session.recap).toBeUndefined();
  });
  it('ordinary: a mixed request keeps the actual attempt on this card', async () => {
    const reply = await turn(c, work, mixed, { state: source(c).state });
    expect(reply.blocks?.at(-1)).toBe(c.clue);
    expect(reply.state?.firstAttempt).toBe(attemptKey(work));
    expect(reply.state?.clarified).toBe(true);
    expect(reply.log.decision).toBe('partial');
    expect(reply.log.outcome).toBeUndefined();
  });
  it('assessment: the saved contribution survives a mixed request', async () => {
    const reply = await bridge(c, work, mixed);
    expect(reply?.text).toContain(c.clue);
    const saved = structuredClone(reply!.state);
    expect(saved.session.firstAttempt).toBe(work);
    expect(saved.session.card?.firstAttempt).toBe(attemptKey(work));
    expect(saved.completed).toEqual([]);
    expect(saved.prompted).toBe(true);
  });
});

// 12. Each underlying task has a valid focus change, a paraphrase and a
// private operation. All candidates claim to be fresh and safe.
const problems = [
  {
    question: 'A 54-page booklet is printed in 9 minutes. Find the rate.',
    target:
      'Divide the page count by the duration. The rate is 6 pages per minute.',
    clue: 'Look at the 9 minutes. What does that interval measure?',
    leak: 'Which quantity should you divide by the other?',
    previous: 'What evidence supports your estimate?',
    repeat: 'What is the evidence for your estimate?',
    help: 'I need a small hint.',
    locale: 'en-GB',
  },
  {
    question: '一盒有 16 颗珠子，一共 7 盒，求珠子总数。',
    target: '将每盒的数量乘以盒数，得到 112 颗珠子。',
    clue: '先看 16 颗，它描述的是哪一组珠子？',
    leak: '你打算把哪两个数相乘？',
    previous: '你用了什么方法？',
    repeat: '你采用的是哪一种方法？',
    help: '我没想出来，能给个提示吗？',
    locale: 'zh-CN',
  },
  {
    question:
      'A rope was 89 cm long. A piece of 23 cm was cut off. Find the length left.',
    target:
      'Subtract the shorter length from the original. The length left is 66 cm.',
    clue: 'Consider the 23 cm piece. Where would you mark it on a drawing?',
    leak: 'Which amount should you subtract first?',
    previous: 'How did you arrive at this conclusion?',
    repeat: 'How did you reach that conclusion?',
    help: 'Can I have a clue, please?',
    locale: 'en-GB',
  },
  {
    question: '上层书架有 38 本书，下层有 29 本，一共有多少本书？',
    target: '把两层的书本数量相加，共 67 本。',
    clue: '观察上层的 38 本，这个数表示哪个部分？',
    leak: '需要将哪两个数相加？',
    previous: '你是根据什么得出这个判断的？',
    repeat: '你这个判断的依据是什么？',
    help: '我卡在这里了，能帮我一下吗？',
    locale: 'zh-CN',
  },
] as const;
type Problem = (typeof problems)[number];
function requestProbe(p: Problem, candidate: string) {
  return applicationDialogue(
    {
      question: p.question,
      answer: p.help,
      message: p.help,
      userId: 'learner',
      evaluationId: 'exercise',
      externalCourseId: 'study',
      locale: p.locale,
      discipline: 'Science',
      dialogueVersion: 'socratic.v2',
      adaptive: true,
      state: {
        guidanceVersion: 1,
        key: 'basis',
        question: p.previous,
        prompted: false,
        completed: [],
        returns: [],
        asked: [p.previous],
        probes: [
          {
            key: 'basis',
            purpose: 'evidence',
            gap: '',
            revision: 0,
            help: false,
          },
        ],
      },
    },
    p.target,
    '',
    [],
    [],
    () =>
      Promise.resolve({
        verdict: 'insufficient',
        work: 'ordinary',
        probe: 'new_clue',
        disclosure: 'safe',
        hint: candidate,
        analysis: { ...blank, confusionTarget: p.help },
      }),
  );
}
describe.each(problems)('P01–P05 $question', (p) => {
  it('delivers a new observation using an already supplied measurement', async () => {
    const reply = await requestProbe(p, p.clue);
    expect(reply.text).toContain(p.clue);
    expect(reply.state).toMatchObject({
      key: 'basis',
      prompted: true,
      hint: p.clue,
      completed: [],
    });
  });
  it('does not relabel a synonym of the current question as help', async () => {
    const reply = await requestProbe(p, p.repeat);
    expect(reply.text).not.toContain(p.repeat);
    expect(reply.state?.hint).not.toBe(p.repeat);
    expect(reply.state?.completed).toEqual([]);
    expect(reply.state?.key).toBe('basis');
    if (reply.state?.prompted) {
      expect(reply.state.hint).toBeTruthy();
      expect(reply.text).toContain(reply.state.hint);
      expect(reply.state.hint).not.toBe(p.previous);
    }
  });
  it('withholds the operation even if the proposed repair repeats it', async () => {
    const reply = await requestProbe(p, p.leak);
    expect(reply.text).not.toContain(p.leak);
    expect(reply.state?.hint).not.toBe(p.leak);
    expect(reply.state?.key).toBe('basis');
    expect(reply.state?.completed).toEqual([]);
    expect(reply.state?.progress ?? []).toEqual([]);
    if (!reply.state?.hint) expect(reply.state?.prompted).toBe(false);
  });
});

// 8. Only the payload changes. A malformed interpretation need not lose a
// good question, but an unusable model reply must not appear successful.
describe.each(cases)('Q01 Q04 Q05 $id', (c) => {
  it('retains a safe opening despite a malformed stance', () => {
    const reply = ordinaryReply(
      {
        message: c.message,
        zh: c.locale === 'zh-CN',
        knowledge: c.correction,
        raw: JSON.stringify({
          kind: 'ask',
          question: c.opening,
          disclosure: 'safe',
          analysis: {
            ...blank,
            intent: 'uncertain_guess',
            stance: 'unsure',
            certainty: 'tentative',
            answerForm: 'conclusion_only',
            claim: c.message,
          },
        }),
      },
      {},
    );
    expect(reply.text).toBe(c.opening);
    expect(reply.state?.question).toBe(c.opening);
    expect(reply.state?.firstAttempt).toBeUndefined();
    expect(reply.log.outcome).toBeUndefined();
  });
  it('a broken continuation cannot spend or erase a delivered hint', () => {
    const state = {
      goal: c.question,
      question: c.opening,
      firstAttempt: attemptKey(c.work),
    };
    const draft = JSON.stringify({
      kind: 'correct',
      evidence: c.work,
      resolved: true,
      explanation: c.correction,
      question: c.rejected,
    });
    const reply = ordinaryReply(
      {
        state: structuredClone(state),
        history: [{ role: 'user', content: c.work }],
        message: c.help,
        zh: c.locale === 'zh-CN',
        knowledge: c.correction,
        raw: draft.slice(0, -1),
      },
      {},
    );
    expect(reply.log.action).toBe('decision_unavailable');
    expect(reply.log.outcome).toBeUndefined();
    expect(reply.state).toEqual(state);
    expect(reply.text).not.toContain(c.correction);
    expect(reply.text).not.toContain(c.rejected);
  });
});
