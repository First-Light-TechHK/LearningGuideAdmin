import { applicationCandidates } from './application-candidates';
import { applicationQuestionHash } from '../../ks/contract/application-link';
import type { SocraticMisunderstanding } from '../../ks/contract/socratic-package';
import { applicationReference } from '../application-reference';
import { applicationDialogue, subjectRules } from './application-dialogue';
import type { ApplicationDialogueState } from './application-dialogue';

const request = {
  userId: 'learner',
  evaluationId: 'attempt',
  question: 'How, exactly?',
  answer: '50%',
  locale: 'en-GB' as const,
  externalCourseId: 'course',
  discipline: 'Science' as const,
};

const cards: SocraticMisunderstanding[] = ['main', 'parent', 'root'].map(
  (id, i) => ({
    id,
    name: id,
    parentId: ['parent', 'root'][i],
    description: '',
    questions: [],
    definitions: [],
    answerMd: 'Correction',
  }),
);

it('uses the same confirmed misconception with or without a link and never diagnoses a bare number', async () => {
  const input = {
    ...request,
    courseVersionId: 'v1',
    lessonId: 'lesson',
    contentLanguage: 'en-GB',
    question: 'Compare the probability of winning.',
    answer: '胜率决定比例',
    message: '',
    teachingVersion: 'teaching.v1' as const,
  };
  const link = {
    courseId: 'c',
    language: 'en-GB',
    lessonId: 'lesson',
    questionHash: applicationQuestionHash(input.question),
  };
  for (const manual of [true, false]) {
    const available = [
      {
        ...cards[0],
        name: 'Probability',
        description: '胜率与比例混淆',
        applicationLinks: manual ? [link] : [],
      },
      {
        ...cards[1],
        name: 'unrelated',
        applicationLinks: [{ ...link, lessonId: 'different' }],
      },
    ];
    const candidates = applicationCandidates(
      input,
      'c',
      available,
      'Answer',
      undefined,
      [],
      [],
    );
    expect(candidates).toEqual(['main']);
    const ask = (answer: string, match: string) =>
      applicationDialogue(
        { ...input, answer },
        'Answer',
        undefined,
        available,
        candidates,
        () =>
          Promise.resolve({
            match,
            evidence: answer,
            summary: 'We can check that.',
            question: 'What is the event?',
          }),
      );
    expect((await ask(input.answer, 'main')).state?.key).toBe('main');
    expect((await ask('50%', 'main')).state?.key).toBe('basis');
    expect((await ask(input.answer, 'parent')).state?.key).not.toBe('parent');
    expect(
      applicationCandidates(
        {
          ...input,
          question: 'Other task',
          answer: '',
          message: '胜率决定比例',
        },
        'c',
        available,
        '',
        undefined,
        [],
        [],
      ),
    ).toContain('main');
  }
});

it('prioritises only the matching identity and keeps unique single-test links', () => {
  const link = {
    courseId: 'c',
    lessonId: 'l',
    language: 'en-GB',
    questionHash: applicationQuestionHash(request.question),
  };
  const options = [undefined, 'a', 'b'].map((assessmentId, i) => ({
    ...cards[i],
    applicationLinks: [{ ...link, assessmentId }],
  }));
  const select = (assessmentId?: string, unique = true) =>
    applicationCandidates(
      {
        ...request,
        message: '',
        courseVersionId: 'v',
        lessonId: 'l',
        contentLanguage: 'en-GB',
        assessmentId,
      },
      'c',
      options,
      '',
      undefined,
      [],
      [],
      unique,
    );
  expect(select()).toEqual(['main']);
  expect(select('default')).toEqual(['main']);
  expect(select('default', false)).toEqual([]);
  expect(select('a')).toEqual(['parent']);
  expect(select('b')).toEqual(['root']);
  expect(select('unknown')).toEqual([]);
});

const loss = {
  ...cards[0],
  id: 'loss',
  name: 'Missing the complementary loss probability',
  description: 'I counted the win but ignored the chance of losing.',
  parentId: undefined,
};
const chinese = '题目只写了赢的概率，没写输的概率，所以我只计算赢的收益。';
const english =
  'I ignored the chance of losing because only the win rate was given.';
const distractors = Array.from({ length: 10 }, (_, i) => ({
  ...cards[1],
  id: 'other-' + i,
  name: 'Population share and payoff matrix',
  description: 'Each cell gives a population share.',
}));

function shortlist(
  answer: string,
  available: SocraticMisunderstanding[],
  state?: ApplicationDialogueState,
  message = '',
) {
  return applicationCandidates(
    {
      ...request,
      answer,
      message,
      state,
      teachingVersion: 'teaching.v1',
      question: 'Calculate the population share and payoff matrix.',
    },
    'course',
    available,
    '',
    undefined,
    [],
    [],
  );
}

it('recalls across languages beyond the lexical shortlist without relying on the UI locale', () => {
  const available = [...distractors, loss];
  const results = shortlist(chinese, available);
  expect(results.slice(0, 8)).toEqual(shortlist('50%', available));
  expect(shortlist('我不清楚', available)).not.toContain(loss.id);
  expect(shortlist('请给我提示', available)).not.toContain(loss.id);
  expect(results).toContain(loss.id);
  expect(
    shortlist(english, [
      { ...loss, name: '遗漏失败概率', description: chinese },
    ]),
  ).toEqual([loss.id]);
  expect(shortlist(chinese, [])).toEqual([]);
  const many = Array.from({ length: 80 }, (_, i) => ({
    ...distractors[0],
    id: String(i),
  }));
  expect(shortlist(chinese, many)).toHaveLength(32);
});

it('matches a translated concept only with verbatim student evidence across turns', async () => {
  const available = [...distractors, loss];
  const pending: ApplicationDialogueState = {
    key: 'task',
    question: '怎样求两只鹰相遇时的期望收益？',
    prompted: false,
    completed: [],
    returns: [],
    asked: [],
  };
  function reply(
    state: ApplicationDialogueState,
    message: string,
    evidence: string,
  ) {
    const links = shortlist('10%', available, state, message);
    return applicationDialogue(
      {
        ...request,
        answer: '10%',
        teachingVersion: 'teaching.v1',
        message,
        state,
      },
      'Both outcomes matter.',
      undefined,
      available,
      links,
      (_rules, data, fields, validate) => {
        if (fields.includes('match')) {
          expect(data).toHaveProperty(
            'candidates',
            expect.arrayContaining([expect.objectContaining({ id: loss.id })]),
          );
        }
        const result = {
          verdict: 'incorrect',
          hint: 'What other outcome is possible?',
          explanation: 'Include both outcomes.',
          evidenceIds: ['R1'],
          match: loss.id,
          evidence,
          question: 'How could you find the missing probability?',
        };
        if (validate) expect(validate(result)).toBe(true);
        return Promise.resolve(result);
      },
    );
  }
  const hint = await reply(pending, chinese, chinese);
  expect(hint.state).toMatchObject({
    key: 'task',
    prompted: true,
    firstAttempt: chinese,
  });
  const again = 'Same reason as before.';
  const next = await reply(hint.state!, again, chinese);
  expect(next.state?.key).toBe(loss.id);
  const unsupported = await reply(pending, chinese, english);
  const invented = await reply(unsupported.state!, again, english);
  expect(invented.state?.key).not.toBe(loss.id);
});

function turn(
  state?: ApplicationDialogueState,
  message = '',
  verdict = 'partial',
) {
  return applicationDialogue(
    {
      ...request,
      answer: 'The change must be positive because of the gain.',
      state,
      message,
    },
    'The reference',
    undefined,
    cards,
    ['main'],
    (_instructions, data, fields) => {
      const response: Record<string, string> = {
        match: '',
        evidence: '',
        solved: 'no',
        summary: 'You gave a ratio.',
        question:
          'Explain ' + JSON.stringify(data).length + ' ' + message + '?',
        verdict,
        hint: 'Which condition matters here?',
        explanation: 'Current answer only.',
        prerequisite: 'yes',
      };
      return Promise.resolve(
        Object.fromEntries(fields.map((key) => [key, response[key]])),
      );
    },
  );
}

it('counts hints per question and returns through two prerequisite levels', async () => {
  const start = await turn();
  expect(start.text).not.toContain('Correction');
  const hint = await turn(start.state, 'hint', 'correct');
  expect(hint.text).toBe('Which condition matters here?');
  const parent = await turn(hint.state, 'I don’t know');
  expect(parent.text).toContain(cards[0].answerMd);
  expect(parent.text).not.toContain('Current answer only.');
  expect(parent.state).toMatchObject({ key: 'parent', prompted: false });
  const retry = await turn(parent.state, 'Maybe');
  const root = await turn(retry.state, 'Unsure');
  expect(root.state?.returns).toEqual(['main', 'parent']);
  const review = await turn(root.state, 'Because...', 'correct');
  expect(review.state?.key).toBe('review:parent');
  const original = await turn(review.state, 'I see', 'correct');
  expect(original.state?.key).toBe('review:main');
  const final = await turn(original.state, 'Model', 'correct');
  expect(final.state?.key).toBe('synthesis');
  const done = await turn(final.state, 'Justification', 'correct');
  expect(done.state).toBeUndefined();
  expect(done.text).toContain('Walkthrough');
});

it('uses the published answer for the exact active card, follow-up or prerequisite', async () => {
  const followUp = {
    id: 'f1',
    depth: 'low' as const,
    question: 'Which observation matters here?',
    answerMd: 'Follow-up answer.',
  };
  const published = [
    { ...cards[0], answerMd: 'Main correction.', questions: [followUp] },
    {
      ...cards[1],
      answerMd: 'Prerequisite correction.',
      questions: [{ ...followUp, id: 'other' }],
    },
  ];
  const pending = {
    key: 'main',
    question: 'Why?',
    prompted: true,
    completed: [],
    returns: [],
  };
  const turnFor = (state?: ApplicationDialogueState, prerequisite = 'no') =>
    applicationDialogue(
      {
        ...request,
        answer: 'Because the gain is positive.',
        state,
        message: state ? 'Unsure' : '',
      },
      'Unrelated reference.',
      undefined,
      published,
      ['main'],
      (_rules, data, fields) => {
        if (fields.includes('verdict')) {
          expect(fields).not.toContain('explanation');
          expect(data).not.toHaveProperty('reference', 'Unrelated reference.');
        }
        return Promise.resolve({
          summary: 'You mentioned the gain.',
          question: 'Which assumption did you use?',
          verdict: 'partial',
          prerequisite,
          explanation: 'Invented text.',
        });
      },
    );
  const opening = await turnFor();
  expect(opening.state).toMatchObject({
    followUpId: 'f1',
    question: followUp.question,
  });
  expect(opening.text).not.toContain('answer.');
  const follow = await turnFor({ ...opening.state!, prompted: true });
  expect(follow.text.split('\n\n')[0]).toBe(followUp.answerMd);
  const main = await turnFor(pending, 'yes');
  expect(main.text.split('\n\n')[0]).toBe('Main correction.');
  expect(main.state?.key).toBe('parent');
  expect(main.state?.followUpId).toBeUndefined();
  const parent = await turnFor({ ...main.state!, prompted: true });
  expect(parent.text.split('\n\n')[0]).toBe('Prerequisite correction.');
  expect(parent.state?.key).toBe('review:main');
  const stale = await turnFor({ ...pending, followUpId: 'other' });
  expect(stale.state?.key).toBe('main');
  expect(stale.text).not.toMatch(
    /Invented|correction|reference|Follow-up answer/,
  );
  followUp.question = 'The answer is 2/3. Why?';
  const rejected = await turnFor();
  expect(rejected.state?.followUpId).toBeUndefined();
  expect(rejected.state?.usedFollowUps).toBeUndefined();
  expect(rejected.text).not.toContain('2/3');
});

it('asks a fixed basis question for a bare result without diagnosing a candidate', async () => {
  const generate = jest.fn();
  const reply = await applicationDialogue(
    {
      ...request,
      message: '',
      locale: 'zh-CN',
      teachingVersion: 'teaching.v1',
      question: 'Which mixed population of hawks and doves is stable?',
    },
    'Compare payoff and fitness.',
    undefined,
    cards,
    ['main'],
    generate,
  );
  expect(generate).not.toHaveBeenCalled();
  expect(reply.state?.key).toBe('basis');
  expect(reply.text).toContain('依据');
  expect(reply.safeFallback).toBe(false);
});

it('uses the dedicated page, preserving links after renumbering and punctuation spacing', () => {
  const page = {
    title: 'Application Assessment',
    contentMd: 'Q8: How , exactly?\nA8: Author answer.\nC8: Evidence.',
    sectionTags: { 'application:stable': ['How, exactly?', 'main'] },
  };
  const release = {
    id: 'release',
    courseId: 'course',
    versionTag: 'v1',
    pages: [page, { ...page, title: 'Introduction' }],
  };
  expect(applicationReference(release, request.question)).toMatchObject({
    status: 'available',
    cardIds: ['main'],
    assessmentCriteria: 'Evidence.',
  });
  expect(
    applicationReference({ ...release, pages: [page, page] }, request.question)
      .status,
  ).toBe('unavailable');
  expect(applicationReference(release, 'HOW, exactly?').status).toBe(
    'unavailable',
  );
});

it('keeps discipline-specific checks separate', () => {
  expect(subjectRules('Science')).not.toContain('philosophy');
  expect(subjectRules('Chinese Humanities')).not.toContain('probability');
  expect(subjectRules('European Humanities')).toContain('history');
  expect(subjectRules(undefined)).not.toContain('Science');
});

it.each(['yes', 'no'])(
  'keeps the first hawk question open and never renders a supplied solution (%s)',
  async (solved) => {
    const reply = await applicationDialogue(
      {
        ...request,
        message: '',
        question: 'Which mixed population of hawks and doves is stable?',
        answer: '我认为老鹰是50%,鸽子是50%',
      },
      'Hawk payoff matrix. Equilibrium x = 2/3.',
      undefined,
      [],
      [],
      () =>
        Promise.resolve({
          solved,
          summary: 'Calculated x = 2/3.',
          match: '',
          evidence: '',
          question: 'The answer is 2/3. Why?',
        }),
    );
    expect(reply.state?.prompted).toBe(false);
    expect(reply.text).not.toContain('2/3');
    expect(reply.text.match(/[?？]/g)).toHaveLength(1);
  },
);
it('checks unreliable or contradictory assessments and filters generated summaries and options', async () => {
  const assessment = {
    schemaVersion: 'application_feedback.v4' as const,
    overallBand: 'strong' as const,
    needsReview: false,
    reviewReason: null,
    whatYouDidWell: [],
    areasToImprove: [],
    dimensions: [
      {
        key: 'd1',
        name: 'Process',
        process: 'unknown',
        result: 'correct',
        reason: 'Not shown',
        evidence: 'Incomplete',
      },
    ],
  };
  const input = {
    ...request,
    answer: 'The two populations should balance because they compete.',
    message: '',
    assessment,
  };
  const generate = () =>
    Promise.resolve({
      summary: 'The answer is 2/3.',
      question: 'A. One B. Two?',
      match: '',
      evidence: '',
    });
  const start = await applicationDialogue(
    input,
    'x = 2/3',
    undefined,
    [],
    [],
    generate,
  );
  expect(start.status).toBe('active');
  expect(start.text).not.toMatch(/2\/3|A\./);
  assessment.dimensions[0].process = 'correct';
  const incomplete = await applicationDialogue(
    input,
    'x = 2/3',
    undefined,
    [],
    [],
    generate,
  );
  expect(incomplete.status).toBe('active');
  for (const key of ['d2', 'd3', 'd4'])
    assessment.dimensions.push({ ...assessment.dimensions[0], key });
  const done = await applicationDialogue(
    input,
    'x = 2/3',
    undefined,
    [],
    [],
    generate,
  );
  expect(done).toMatchObject({
    status: 'completed',
    completion: 'demonstrated',
  });
  assessment.needsReview = true;
  const check = await applicationDialogue(
    input,
    'x = 2/3',
    undefined,
    [],
    [],
    generate,
  );
  expect(check.status).toBe('active');
});

it('keeps each no-card probe open for a hint and moves to payoffs after explanation', async () => {
  const input = {
    ...request,
    question: 'What population of hawks is stable?',
    message: '',
  };
  const generate = () =>
    Promise.resolve({
      verdict: 'incorrect',
      hint: 'x = 2/3',
      explanation: 'The answer is 2/3.',
      prerequisite: 'no',
      question: 'x = 2/3?',
    });
  const first = await applicationDialogue(
    input,
    'Compare payoff and fitness',
    undefined,
    [],
    [],
    generate,
  );
  expect(first.state?.key).toBe('basis');
  const hint = await applicationDialogue(
    { ...input, state: first.state, message: 'hint' },
    'Compare payoff and fitness',
    undefined,
    [],
    [],
    generate,
  );
  expect(hint.text).not.toContain('2/3');
  expect(hint.state?.prompted).toBe(true);
  const unsafe = await applicationDialogue(
    { ...input, state: hint.state, message: "I don't know" },
    'Compare payoff and fitness',
    undefined,
    [],
    [],
    generate,
  );
  expect(unsafe.state).toEqual({ ...hint.state, recovery: 1 });
  expect(unsafe.text).not.toContain('2/3');
  const next = await applicationDialogue(
    { ...input, state: hint.state, message: "I don't know" },
    'Compare payoff and fitness',
    undefined,
    [],
    [],
    async () => ({
      ...(await generate()),
      explanation: 'Compare fitness across the two groups.',
      evidenceIds: ['R1'],
    }),
  );
  expect(next.state).toMatchObject({
    key: 'task',
    prompted: false,
    completed: [{ key: 'basis', outcome: 'explained' }],
  });
  expect(next.text).toContain('expected payoff');
  expect(next.text).not.toContain('2/3');
});
