import { applicationDialogue } from './application-dialogue';
import { crossesBoundary } from './teaching-boundary';
import {
  leadingQuestion,
  riskyTranslation,
  unsafeExplanation,
} from './socratic-disclosure';

const route =
  'How far does a cyclist travel in 3 hours at a steady 12 kilometres per hour? Explain your calculation.';
const solution =
  'A speed of 12 kilometres per hour means 12 kilometres in each hour. Multiplying speed by time gives 36 kilometres.';
const follow =
  'In your own words, why does multiplying the speed by the time give the total distance here?';

describe('T01–T06 shared question boundary', () => {
  it.each([
    [follow, route, solution],
    [
      'Why does the product of length and width give area?',
      'Find area given length and width.',
      'Multiply length by width.',
    ],
    [
      '为什么要把厚度和高度相乘？',
      '我把长和宽相乘。',
      '将厚度和高度相乘得到端面面积。',
    ],
    [
      '为何将收入与补贴相加？',
      '我之前只把花费和利息相加。',
      '收入加上补贴得到总收入。',
    ],
    [
      'How would you add 3 to the subtotal?',
      '',
      'Add the fee to the subtotal.',
    ],
    [
      'Why does dividing the cost by the volume make sense?',
      'Compare these two price labels.',
      'Divide cost by volume for the unit price.',
    ],
    [
      '为什么可以将单价和数量相乘？',
      '给出单价和数量。',
      '单价乘以数量得到总价。',
    ],
    ['为什么要把计数相加？', '两组样本大小已知。', '总数是两个样本数量相加。'],
    [
      'Why did taxation cause unrest?',
      'Discuss taxation and unrest.',
      'Taxation led to unrest in the region.',
    ],
    ['为什么干旱会导致欠收？', '干旱与欠收', '干旱引起欠收，粮价上涨。'],
  ])('protects an unproposed relation in %s', (question, known, target) => {
    expect(crossesBoundary({ question, known, target })).toBe(true);
    expect(leadingQuestion(question, known, target, '', 'safe')).toBe(true);
  });

  it.each([
    [follow, 'I multiplied speed by time.', solution],
    [
      'Why does the product of length and width give area?',
      'I multiplied length by width.',
      'Multiply length by width.',
    ],
    [
      '为什么要把厚度和高度相乘？',
      '我把厚度与高度相乘。',
      '将厚度和高度相乘得到端面面积。',
    ],
    [
      'How would you add 2 examples to your argument?',
      'Discuss the claim.',
      'Add the costs to get the total.',
    ],
    [
      'How would you add 5 citations to the review?',
      'Discuss the sources.',
      'Add the costs to get the total.',
    ],
    [
      'Why multiply the length by the width?',
      'I multiplied length by width.',
      'Multiply length by width.',
    ],
    [
      'How could you test your idea of multiplication?',
      'I used multiplication.',
      'Divide the two quantities.',
    ],
    ['What do the two values tell you?', route, solution],
    ['你为什么选择乘法？', '我觉得要相乘。', '将两个已知量相乘。'],
    [
      '为什么干旱会导致欠收？',
      '我认为干旱造成欠收。',
      '干旱引起欠收，粮价上涨。',
    ],
    [
      'Why did taxation cause unrest?',
      'I think taxation led to unrest.',
      'Taxation led to unrest in the region.',
    ],
    [
      'How could you test whether taxation had any effect?',
      'Discuss taxation and unrest.',
      'Taxation led to unrest in the region.',
    ],
    [
      'How would you add detail to the argument?',
      'Discuss the argument.',
      'Add the two costs to obtain the total.',
    ],
  ])('permits a genuine challenge in %s', (question, known, target) => {
    expect(crossesBoundary({ question, known, target })).toBe(false);
    expect(leadingQuestion(question, known, target)).toBe(false);
  });

  it('T04 protects a relation across fragments even when a different product was proposed', () => {
    const known = 'I multiplied length by width.';
    const target =
      'Multiply thickness by height to find the area of the end face.';
    const prefix = 'Multiplying the thickness';
    const question = 'by the height gives what?';
    expect(crossesBoundary({ known, target, question })).toBe(false);
    expect(crossesBoundary({ known, target, question, prefix })).toBe(true);
    expect(
      unsafeExplanation(
        'Multiplying thickness by height will help.',
        known,
        target,
      ),
    ).toBe(true);
    expect(
      unsafeExplanation(
        'Multiplying length by width can be checked.',
        known,
        target,
      ),
    ).toBe(false);
  });

  it('T08 rechecks a translated probe against the undisclosed method', () => {
    expect(
      riskyTranslation('怎样使用这些信息？', follow, route, solution),
    ).toBe(true);
  });
});

describe('T02–T08 a pending computation after an authorised explanation', () => {
  const question =
    'A press makes 8 sheets per minute for 4 minutes. How many sheets does it make?';
  const target = 'It makes 32 sheets.';
  it.each([
    ['How would you multiply the quantities?', '', true],
    ['How would you multiply the quantities?', 'I used multiplication.', false],
    ['为什么用乘法？', '我写下了 4×8。', false],
    ['Why would you add them together?', '', true],
    ['Why would you add them together?', 'I added them.', false],
    ['What would you add to your explanation?', '', false],
    ['Which other given would you consider?', '', false],
  ] as const)(
    'checks the prior unit objective for %s (%s)',
    (probe, work, expected) => {
      expect(
        crossesBoundary({
          question: probe,
          known: question + '\n' + work,
          target,
          unitStep: true,
        }),
      ).toBe(expected);
    },
  );

  it.each([
    [
      'Why would multiplying the rate by the duration answer the question?',
      false,
    ],
    ['What other information about the press would you use next?', true],
  ] as const)(
    'T07 preserves safe teaching while checking the next question %s',
    async (probe, allowed) => {
      const explanation =
        'A rate of 8 sheets per minute means 8 sheets in each minute.';
      const replies = [
        { explanation, evidenceIds: ['R1'] },
        { question: probe },
      ];
      const generate: Parameters<typeof applicationDialogue>[5] = () =>
        Promise.resolve(replies.shift() ?? {});
      const reply = await applicationDialogue(
        {
          externalCourseId: 'course',
          evaluationId: 'attempt',
          userId: 'learner',
          question,
          answer: 'I am unsure.',
          message: 'I still do not understand.',
          discipline: 'Science',
          locale: 'en-GB',
          dialogueVersion: 'socratic.v2',
          teachingVersion: 'teaching.v1',
          adaptive: true,
          decision: {},
          state: {
            key: 'task',
            question: 'How many sheets does the press make in one minute?',
            guidanceVersion: 1,
            prompted: true,
            hint: 'Which part of the unit refers to time?',
            firstAttempt: 'I need help.',
            completed: [],
            returns: [],
          },
        },
        explanation + ' ' + target,
        undefined,
        [],
        [],
        generate,
      );
      expect(reply.text).toContain(explanation);
      expect(reply.text.includes(probe)).toBe(allowed);
      expect(reply.state?.question === probe).toBe(allowed);
      expect(reply.state?.completed).toContainEqual({
        key: 'task',
        outcome: 'explained',
      });
      expect(replies).toHaveLength(0);
    },
  );
});
