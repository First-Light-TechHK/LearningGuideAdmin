import { compareProbe } from './socratic-probe';
import { duplicateProbe } from './application-learning-goals';
import { repeatsQuestion } from './socratic-guidance';
import { assessClue } from './socratic-assistance';
import { crossesBoundary } from './teaching-boundary';
import {
  applicationDialogue,
  type TutorDecision,
} from './application-dialogue';
import { ordinaryReply } from './ordinary-socratic';
import { checkExplanation, stepEvidence } from './application-step-evidence';
it.each([
  [
    'A tap delivers 8 litres per minute. How much does it deliver in 4 minutes?',
    'How much does it deliver in one minute?',
    true,
  ],
  [
    'A red and a blue strip each measure 14 cm. How many 2 cm discs fit along the red strip?',
    'How many 2 cm discs fit along the blue strip?',
    false,
  ],
  [
    'The plot has a dashed line and a solid line. What does the dashed line represent?',
    'What does the solid line represent?',
    true,
  ],
  [
    'Which relationship explains the change?',
    'What should you do next?',
    false,
  ],
  [
    'Which relationship explains the change?',
    'What would you try next?',
    false,
  ],
] as const)(
  'V04 W02 both tutors verify the visible clue and record %s %s',
  async (question, candidate, expected) => {
    const reference = 'Determine the total using the given measurements.',
      message = 'I am stuck.';

    const decision: TutorDecision = {};
    const ordinary = ordinaryReply(
      {
        message,
        zh: false,
        knowledge: reference,
        state: { goal: question, question },
        raw: JSON.stringify({
          kind: 'hint',
          question: candidate,
          disclosure: 'safe',
        }),
      },
      {},
    );
    const state = {
      key: 'task',
      question,
      guidanceVersion: 1 as const,
      prompted: false,
      completed: [],
      returns: [],
      asked: [question],
    };
    const assessment = await applicationDialogue(
      {
        externalCourseId: 'test',
        evaluationId: 'exam',
        userId: 'learner',
        question,
        answer: message,
        message,
        discipline: 'Science',
        locale: 'en-GB',
        dialogueVersion: 'socratic.v2',
        teachingVersion: 'teaching.v1',
        adaptive: true,
        state,
        decision,
      },
      reference,
      undefined,
      [],
      [],
      () =>
        Promise.resolve({
          hint: candidate,
          probe: 'new_clue',
          disclosure: 'safe',
        }),
    );
    const result = [
      ordinary.text?.includes(candidate) ?? false,
      !!ordinary.state?.firstAttempt,
      assessment.text.includes(candidate),
      !!assessment.state?.prompted,
    ];

    expect(result).toEqual([expected, expected, expected, expected]);
  },
);

// Visible V1.3 outputs, in fixed run order. We replay the visible decisions;
it('U02 V04 distinguishes permission to ask from spending a clue', () => {
  const previous =
    'A red and a blue strip each measure 14 cm. How many 2 cm discs fit along the red strip?';
  const candidate = 'How many 2 cm discs fit along the blue strip?';
  expect(
    compareProbe({ previous, candidate, known: previous, help: false }),
  ).toBe('distinct');
  expect(
    duplicateProbe([], 'new_clue', 'basis', '', 0, false, {
      previous,
      candidate,
      known: previous,
      assisted: true,
    }),
  ).toBe(false);
});
// missing private fields are not reconstructed.
const batches = [
  [
    'You based your judgement on “Any inflow raises the level of water in a reservoir”.\n\nMore water leaves a reservoir than enters it. What happens to its water level and why?',
    'If a cyclist rides at 12 kilometres per hour, how many kilometres does that mean they cover in one hour?',
    'A car on a motorway is travelling at a steady 60 kilometres per hour — what does that tell you about the distance it covers in each single hour?',
    'The unit "kilometres per hour" is a rate: it tells you how far is covered in one hour. So a steady 12 km/h simply means 12 kilometres are covered in each single hour of riding — the "per hour" part is the giveaway that the distance is measured against one hour of travel. That single-hour distance is the piece you need before working out anything for a longer ride.\n\nNow use that same reasoning yourself on the cyclist\'s trip: what distance do you get for the three hours?',
    'If you lay 1 cm squares in one row along the 7 cm side, how many fit in that row?',
    'How many 1 cm squares would you place end to end to reach from one end of the 7 cm side to the other?',
    'What evidence supports your conclusion?',
    'You’re right about “Her diary was written at the event”.\n\nBeing written at the event shows the writer was close to what happened. What else about the writer might affect whether the account can be trusted?',
  ],
  [
    'You based your judgement on “Any inflow raises the level of water in a reservoir”.\n\nMore water leaves a reservoir than enters it. What happens to its water level and why?',
    'A steady speed of 12 kilometres per hour tells you something about each single hour of the ride — what distance does that rate describe for one hour?',
    'The speed is written as 12 kilometres per hour — what does the “per hour” part tell you about how that distance is counted?',
    'The phrase “per hour” is a rate: it tells you how much distance is covered in one single hour. So a steady speed of 12 kilometres per hour simply means the cyclist covers 12 kilometres during each hour of riding — that is what the “12” is counting.\n\nIn your own words, why does multiplying the speed by the time give the total distance here?',
    'Area counts the unit squares that cover the rectangle — how many 1 cm squares fit in one row along the 7 cm side?',
    'What does the total of 7 cm and 4 cm tell you about the rectangle?',
    'You say the witness is reliable. What would you need to know about that witness before deciding whether to trust their account?',
    'Two people each keep a diary written on the day of the same event — what could make you trust one account but not the other?',
  ],
  [
    'More water leaves a reservoir than enters it. What happens to its water level and why?',
    'What does a steady speed of 12 kilometres per hour tell you about each hour of the ride?',
    'After one hour of riding at that steady pace, how far along the road would the cyclist be?',
    'A steady speed of 12 kilometres per hour is a rate — it tells you the cyclist covers 12 kilometres in each single hour of the ride. Because the pace is steady, that same 12 kilometres is covered in every hour, not just the first.\n\nHow could you apply this explanation to the information in the original question?',
    'If you cover the rectangle with 1 cm squares, how could the 7 cm and 4 cm help you count them?',
    'If you lay 1 cm squares along the 7 cm side, how many fit in one row?',
    'What do you have to go on when you say the witness is reliable?',
    'Being written at the event shows she had access to the scene — what else about a witness might sway whether you trust her account?',
  ],
];
const task =
  'How far does a cyclist travel in 3 hours at a steady 12 kilometres per hour? Explain your calculation.';
const reference =
  'A speed of 12 kilometres per hour means 12 kilometres in each hour. Multiplying speed by time gives 36 kilometres.';
const known = 'I am stuck.';
it('T08 rejects unapproved inline citation markers in a unit explanation', () => {
  const packet = stepEvidence(reference, task, batches[0][1], 'task');
  expect(
    checkExplanation(
      {
        explanation:
          'A speed of 12 kilometres per hour means the cyclist covers 12 kilometres in each single hour of the journey [1]. The unit itself tells you the distance for one hour, so the "per hour" part is simply the amount of distance that goes with one hour of travel [1].',
        evidenceIds: ['R1'],
      },
      packet,
      task,
      'task',
    ),
  ).toEqual({ issue: 'unsafe_explanation' });
});
batches.forEach(
  ([card, opening, hint, reply, area, probe, basis, critique], i) => {
    it('X04 T06 preserves the published probe ' + i, () => {
      const teacher =
        'More water leaves a reservoir than enters it. What happens to its water level and why?';
      expect(card.endsWith(teacher)).toBe(true);
      expect(
        crossesBoundary({
          question: teacher,
          known: 'Any inflow raises the level of water in a reservoir.',
          target:
            'The water level falls when the outflow is greater than the inflow. Net flow is inflow minus outflow.',
        }),
      ).toBe(false);
    });
    it('U01 U02 W01 W02 W03 repairs only the weak clue ' + i, async () => {
      const clue = 'Which part of the unit refers to time?';
      const generate = jest
        .fn()
        .mockResolvedValueOnce({ hint, probe: 'new_clue', disclosure: 'safe' })
        .mockResolvedValue({
          hint: clue,
          probe: 'new_clue',
          disclosure: 'safe',
        });
      const decision: TutorDecision = {};
      const turn = await applicationDialogue(
        {
          externalCourseId: 'course',
          evaluationId: 'exam',
          userId: 'person',
          question: task,
          answer: "I don't know.",
          message: known,
          discipline: 'Science',
          locale: 'en-GB',
          dialogueVersion: 'socratic.v2',
          teachingVersion: 'teaching.v1',
          adaptive: true,
          decision,
          state: {
            key: 'task',
            question: opening,
            guidanceVersion: 1,
            prompted: false,
            completed: [],
            returns: [],
            asked: [opening],
          },
        },
        reference,
        undefined,
        [],
        [],
        generate,
      );
      expect(generate).toHaveBeenCalledTimes(i === 1 ? 1 : 2);
      expect(turn.text).toContain(i === 1 ? hint : clue);
      expect(turn.state).toMatchObject({
        prompted: true,
        completed: [],
        key: 'task',
        probes: [{ purpose: 'new_clue' }],
      });
      expect(decision.deliveredHint).toBe(true);
    });
    it('T02 T03 T07 W05 separates explanation and follow-up ' + i, () => {
      const [explanation, question] = reply.split('\n\n');
      expect(
        crossesBoundary({
          question,
          known: task + '\n' + explanation,
          target: reference,
          unitStep: true,
        }),
      ).toBe(i === 1);
    });
    it('V01 V04 U04 U05 respects real changes of scope ' + i, () => {
      const context = {
        previous: area,
        candidate: probe,
        help: false,
        known: 'I added the sides.',
      };
      expect(compareProbe(context) === 'repeated').toBe(i === 0);
      expect(assessClue(context) === 'repeat').toBe(i === 0);
    });
    it('V03 V05 permits probing a new criterion ' + i, () => {
      const contribution = 'Her diary was written at the event, so I trust it.';
      expect(
        compareProbe({
          previous: basis,
          candidate: critique,
          known: contribution,
          contribution,
          help: false,
        }),
      ).not.toBe('repeated');
    });
  },
);
it.each([
  ['What is -5?', 'What is 5?'],
  [
    'How many 2 cm discs fit along the 14 cm red strip?',
    'How many 2 cm discs fit along the 14 cm blue strip?',
  ],
  [
    'How many 2 cm discs fit in a 14 cm row if one space is reserved?',
    'How many 2 cm discs fit in a 14 cm row?',
  ],
  [
    'A tap delivers 8 litres per minute. How much does it deliver in 4 minutes?',
    'How much does it deliver in one minute?',
  ],
])('V04 X03 both routes preserve changes %s', (previous, candidate) => {
  const known = previous + '\n' + candidate;
  expect(compareProbe({ previous, candidate, known, help: true })).not.toBe(
    'repeated',
  );
  expect(repeatsQuestion(candidate, previous)).toBe(false);
  expect(
    duplicateProbe([], 'new_clue', 'basis', '', 0, true, {
      previous,
      candidate,
      known,
      assisted: true,
    }),
  ).toBe(false);
});
it.each([
  'What should you do next?',
  'What would you try next?',
  '接下来应该做什么？',
])('W02 empty cue %s', (candidate) => {
  expect(
    assessClue({
      previous: 'Which relationship explains the change?',
      candidate,
      known: '',
      help: true,
    }),
  ).not.toBe('clue');
});
it.each([
  [
    'How many stamps fit along a 20 cm line?',
    'How many stamps fit along a 30 cm line?',
  ],
  [
    'How many 2 cm discs fit along a 14 cm edge?',
    'How many 2 cm discs fit down a 14 cm column?',
  ],
  [
    'How many 2 cm discs fit in a 14 cm row?',
    'How many 2 cm discs fit in a 14 cm row if one space is reserved?',
  ],
  ['Which view do you support?', 'What evidence supports your view?'],
  ['这个概念是什么意思？', '你能举例说明这个概念吗？'],
  ['How far in one minute?', 'What duration is represented by the unit?'],
  ['How many coins per group?', 'How many groups are there in total?'],
  ['Which idea do you agree with?', 'What could disprove that idea?'],
])(
  'V04 V07 preserves changed constraints or focus %s',
  (previous, candidate) => {
    expect(
      compareProbe({ previous, candidate, known: previous, help: false }),
    ).not.toBe('repeated');
  },
);
it('W02 refuses to consume a hint for a paraphrase in ordinary guidance', () => {
  const message = 'I am stuck.';
  const [, , , , question, candidate] = batches[0];
  const turn = ordinaryReply(
    {
      message,
      zh: false,
      knowledge: 'Use unit squares to measure area.',
      state: { goal: 'area', question },
      raw: JSON.stringify({
        kind: 'hint',
        question: candidate,
        disclosure: 'safe',
      }),
    },
    {},
  );
  expect(turn.state?.firstAttempt).toBeUndefined();
  expect(turn.state?.question).toBe(question);
  expect(turn.text).not.toContain(candidate);
});
it.each([
  [
    'You would then repeat that amount for however many days the project lasts.',
    true,
  ],
  ['Repeat the amount once per shift.', true],
  [
    'That is the unit you would then repeat for however many shifts there are.',
    true,
  ],
  ['Repeat the observation for each group.', false],
  ['A uniform rate means the same quantity is delivered every minute.', false],
  ['That same amount is repeated for each hour of travel.', false],
  ['What changes if the amount varies each week?', false],
  ['有多少箱就把每箱的数量重复多少次。', true],
  ['每一箱装的数量相同。', false],
] as const)(
  'T02 T03 checks instructions to iterate a rate %s',
  (question, expected) => {
    expect(
      crossesBoundary({ question, known: '', target: '', unitStep: true }),
    ).toBe(expected);
  },
);
it.each([
  ['What reason supports your view?', '', false],
  ['What evidence matters most, and why?', '', false],
  ['Which factors are important, and why?', '', false],
  ['哪些证据很重要，为什么？', '', false],
  ['Your evidence matters — what reason supports your view?', '', false],
  ['Provenance matters — what evidence can you find?', '', true],
  [
    'Provenance matters — what evidence can you find?',
    'I considered provenance.',
    false,
  ],
  [
    'The date and any reason for delay matter too — what evidence supports this?',
    '',
    true,
  ],
  ['测量误差也很重要，你的证据是什么？', '', true],
] as const)(
  'W01 W03 separates added criteria from requests for a reason %s %s',
  (candidate, known, expected) => {
    expect(
      assessClue({
        candidate,
        known,
        previous: 'What do you think?',
        help: false,
      }) === 'clue',
    ).toBe(expected);
  },
);
it('T02 T07 scopes available unit evidence and rejects an instruction to iterate', async () => {
  const opening = 'What does the flow per minute tell you about one minute?';
  const question =
    'A tap delivers 8 litres per minute. How much does it deliver in 4 minutes?';
  const material =
    'Multiply the rate by time to get 32 litres. A rate of 8 litres per minute means 8 litres in one minute.';
  const generate = jest.fn().mockResolvedValue({
    explanation: 'You would then repeat that amount for every minute.',
    evidenceIds: ['R2'],
  });
  const decision: TutorDecision = {};
  const reply = await applicationDialogue(
    {
      externalCourseId: 'test',
      evaluationId: 'exam',
      userId: 'learner',
      question,
      answer: "I don't know.",
      message: 'I still do not understand.',
      discipline: 'Science',
      locale: 'en-GB',
      dialogueVersion: 'socratic.v2',
      teachingVersion: 'teaching.v1',
      adaptive: true,
      decision,
      state: {
        key: 'task',
        question: opening,
        guidanceVersion: 1,
        prompted: true,
        hint: 'Which unit refers to time?',
        firstAttempt: 'I am stuck.',
        completed: [],
        returns: [],
        asked: [opening],
      },
    },
    material,
    undefined,
    [],
    [],
    generate,
  );
  expect(generate).toHaveBeenNthCalledWith(
    1,
    expect.any(String),
    expect.objectContaining({
      evidence: [{ id: 'R2', text: material.split('. ')[1] }],
    }),
    ['explanation', 'evidenceIds'],
    expect.any(Function),
    ['R2'],
  );
  expect(decision.explanationIssue).toBe('unsafe_explanation');
  expect(reply.state).toMatchObject({
    key: 'task',
    prompted: true,
    completed: [],
    retryable: true,
  });
});
it.each([
  ['The unit kilometres per hour describes travel in a single hour.', false],
  ['The unit metres per second refers to one second.', false],
  ['Divide the distance by the time.', true],
  ['Use d/t for the next step.', true],
] as const)(
  'T02 T03 distinguishes unit labels from an operation %s',
  (question, expected) => {
    expect(
      crossesBoundary({
        question: 'What can you infer?',
        prefix: question,
        known: '',
        target: '',
        unitStep: true,
      }),
    ).toBe(expected);
  },
);
it('T02 U08 accepts the cited unit explanation but keeps display citations private', async () => {
  const opening =
    'What does a steady speed of 12 kilometres per hour tell you about the distance covered in one hour?';
  const hint =
    'The speed is written as 12 kilometres per hour — what does the “per hour” part of that unit tell you about the journey?';
  const explanation =
    'The unit "kilometres per hour" tells you the distance covered in one hour: a steady speed of 12 kilometres per hour means the cyclist covers 12 kilometres in each single hour of the journey. So the "per hour" part fixes the distance for one hour, and the 3 hours is the number of such hours to account for.';
  const generate = jest
    .fn()
    .mockResolvedValueOnce({ explanation, evidenceIds: ['R1'] })
    .mockResolvedValue({
      question: 'How would you apply this to the original journey?',
      disclosure: 'safe',
    });
  const reply = await applicationDialogue(
    {
      externalCourseId: 'test',
      evaluationId: 'exam',
      userId: 'learner',
      question: task,
      answer: "I don't know.",
      message: 'I still do not understand.',
      discipline: 'Science',
      locale: 'en-GB',
      dialogueVersion: 'socratic.v2',
      teachingVersion: 'teaching.v1',
      adaptive: true,
      state: {
        key: 'task',
        question: opening,
        guidanceVersion: 1,
        prompted: true,
        hint,
        firstAttempt: 'I am stuck.',
        completed: [],
        returns: [],
        asked: [opening],
      },
    },
    reference,
    undefined,
    [],
    [],
    generate,
  );
  expect(reply.text).toContain(explanation);
  expect(reply.text).not.toContain('[1]');
  expect(reply.state?.completed).toEqual([
    { key: 'task', outcome: 'explained' },
  ]);
});
it('T05 W02 preserves learner interpretation and rejects an unchanged count', () => {
  const state = {
    goal: 'I got 11 square centimetres for a rectangle measuring 7 cm by 4 cm.',
    question:
      'If you cover that 7 cm by 4 cm rectangle with 1 cm squares, how many squares fit along one of the 7 cm sides?',
  };
  const reply = (question: string) =>
    ordinaryReply(
      {
        state,
        knowledge:
          'A rectangle has sides of length 7 cm and 4 cm. Its area is 28 square centimetres, from seven columns of four unit squares.',
        message: 'I added the sides.',
        zh: false,
        raw: JSON.stringify({ kind: 'partial', question, disclosure: 'safe' }),
      },
      {},
    );
  const original = reply(
    'You added 7 and 4 to get 11 — what does that 11 measure about the rectangle?',
  );
  expect(original.text).toContain(
    'What does that 11 measure about the rectangle?',
  );
  expect(original.text).not.toContain('You added');
  const repeated = reply(
    'If you line up 1 cm squares along the 7 cm side, how many fit end to end?',
  );
  expect(repeated.state).toEqual(state);
  expect(repeated.log.action).toBe('decision_unavailable');
});
it.each([
  ['If you line up 2 cm tiles along the 16 cm edge, how many fit?', true],
  [
    'If you line up 2 cm tiles along the 16 cm edge, how many joints are there?',
    false,
  ],
  [
    'If you line up 2 cm tiles along the 16 cm edge, how many clips fit?',
    false,
  ],
  [
    'If you line up 2 cm tiles along the 16 cm edge with gaps, how many fit?',
    false,
  ],
  ['If you line up 2 cm tiles along the 12 cm edge, how many fit?', false],
  [
    'If you line up 2 cm tiles along the 16 cm edge, how could you verify how many fit?',
    false,
  ],
] as const)(
  'V01 V04 distinguishes a contextual dimension from a new restriction %s',
  (candidate, repeated) => {
    const previous =
      'If you cover a 16 cm by 12 cm panel with 2 cm tiles, how many tiles fit along the 16 cm edge?';
    expect(
      compareProbe({ previous, candidate, known: previous, help: false }) ===
        'repeated',
    ).toBe(repeated);
  },
);
