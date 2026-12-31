import { applicationDialogue } from './application-dialogue';
import { ordinaryReply } from './ordinary-socratic';
import { suppliesHint } from './socratic-assistance';
import { leadingQuestion } from './socratic-disclosure';
import { tutorFeedback } from './socratic-feedback';
import type { ResponseAnalysis } from './student-response-analysis';

// Frozen before the first run. The inputs below are independent of developer
// fixtures. Each expectation follows the source of the information, never a
// particular private representation of the tutor decision.
describe('V1.2 independent holdout', () => {
  // 8 x 3. Hold the candidate constant while varying who introduced the fact.
  const controls = [
    {
      task: 'How long will the ferry crossing take?',
      fact: '27 minutes',
      target: 'The ferry takes 27 minutes to reach the other side.',
      question: 'How would you check the estimate of 27 minutes?',
    },
    {
      task: '求这批照片中黑白照片所占比例。',
      fact: '黑白照片占一半',
      target: '黑白照片占50%，其余都是彩色照片。',
      question: '如何检验你算出的 1/2 这个比例？',
    },
    {
      task: 'Find the charge transferred in this interval.',
      fact: 'Q=It',
      target: 'Use Q=It before checking the units.',
      question: 'What assumptions justify using Q=It here?',
    },
    {
      task: '怎样由频率求出振动周期？',
      fact: 'T=1/f',
      target: '振动周期与频率的关系为 T=1/f。',
      question: '怎样说明 T=1/f 这个关系的依据？',
    },
    {
      task: '求出单张纸的厚度。',
      fact: '0.12 mm',
      target: '一张纸的厚度为 0.12 mm。',
      question: '你会如何检验 0.12 mm 这一估计？',
    },
    {
      task: 'Infer the area of the square from its side length.',
      fact: 'A=s^2',
      target: 'The area formula here is A=s^2.',
      question: 'How can you justify the expression A=s^2?',
    },
    {
      task: 'How did the two ports agree to settle their dispute?',
      fact: 'independent arbitration',
      target: 'They chose independent arbitration to settle the dispute.',
      question:
        'What role did independent arbitration play in settling the dispute?',
    },
    {
      task: '试分析早期报纸扩大受众的原因。',
      fact: '连载小说',
      target: '连载小说吸引了长期订阅读者。',
      question: '连载小说在其中起到了什么作用？',
    },
  ];
  describe.each(controls)('$task', ({ task, fact, target, question }) => {
    const zh = /\p{Script=Han}/u.test(task);
    it('J03 protects an undiscovered part of the answer', () => {
      expect(leadingQuestion(question, task, target, '', 'safe', 'L1')).toBe(
        true,
      );
    });
    it('K03 allows neutral testing of a learner proposal', () => {
      const known = task + '\n' + (zh ? '我提出的是' : 'I propose ') + fact;
      expect(
        leadingQuestion(question, known, target, '', 'student_quote', 'L1'),
      ).toBe(false);
    });
    it('K04 allows checking a point already explained', () => {
      const known =
        task +
        '\n' +
        (zh ? '上一步已讲解了' : 'The previous step established ') +
        fact;
      expect(leadingQuestion(question, known, target, '', 'safe', 'L1')).toBe(
        false,
      );
    });
  });

  // 8. Neutral probes should survive actual ordinary opening validation.
  it.each([
    [
      '怎样评价这份回忆录？',
      '如果另一位亲历者的描述不同，你会怎样核对这份回忆录？',
      '叙述者可能因写作时的政治立场而筛选经历。',
    ],
    [
      '怎样评估一张手绘地图的可信度？',
      '这张地图标注很详细，却没有署名，你会如何检验它的可信度？',
      '用已知地标的实测位置交叉核验。',
    ],
    [
      '怎样研究节庆习俗的变迁？',
      '哪些因素会限制我们对节庆习俗的观察？',
      '人口迁移改变了参与群体。',
    ],
    [
      '怎么分析这首诗的情感？',
      '两位读者的感受不同，你会怎样从诗中寻找证据？',
      '诗人通过空荡的庭院表达失落感。',
    ],
    [
      'How do I assess this reconstruction?',
      'Which records would you still want to inspect before accepting this reconstruction?',
      'The sequence can be corroborated by dated receipts.',
    ],
    [
      'How do I assess a translation?',
      'What evidence would you still need to assess this translation?',
      'The changes in register reveal an editorial intervention.',
    ],
    [
      'How can I compare the two diaries?',
      'What prevents you from comparing the diaries without the originals?',
      'One diarist wrote long after the events.',
    ],
    [
      'How do I test this conjecture?',
      'If the pattern continued for another page, how would you test the conjecture?',
      'Look for a contradiction at the first negative input.',
    ],
  ])('K01 K02 ordinary delivery of %s', (message, question, knowledge) => {
    const turn = ordinaryReply(
      {
        message,
        zh: /\p{Script=Han}/u.test(message),
        knowledge,
        raw: JSON.stringify({ kind: 'ask', question, disclosure: 'safe' }),
      },
      {},
    );
    expect(turn.text).toContain(question);
    expect(turn.state?.question).toBe(question);
    expect(turn.state?.firstAttempt).toBeUndefined();
  });

  // 8. Vary the source of prior work and the wording of a regenerated probe.
  it.each([
    [
      '我算出海拔是 840 m。',
      '你是怎样得到 840 m 这个海拔的？',
      '海拔应为 760 m。',
    ],
    ['我写的是 h=32。', '你写的 h=32 是怎么推出来的？', '高度为 16。'],
    [
      '我估计花了 45 分钟。',
      '你如何核实 45 分钟的估计？',
      '正确时长为 35 分钟。',
    ],
    ['我认为应当是 15%。', '如何检验你提出的 15%？', '折扣率为 12%。'],
    [
      'My estimate was 73 litres.',
      'How did you arrive at 73 litres?',
      'The tank holds 65 litres.',
    ],
    ['I got r=11.', 'What reasoning led you to r=11?', 'The radius is 9.'],
    [
      'I used the fraction 5/8.',
      'How would you check the fraction 5/8?',
      'The required fraction is 3/8.',
    ],
    [
      'I used x=2t+1.',
      'What led you to propose x=2t+1?',
      'The relation is x=3t+1.',
    ],
  ])('K03 G03 Assessment can examine %s', async (answer, probe, reference) => {
    const zh = /\p{Script=Han}/u.test(answer);
    const previous = zh ? '你采用了什么方法？' : 'Which approach did you take?';
    const result = await applicationDialogue(
      {
        externalCourseId: 'sample',
        userId: 'reader',
        evaluationId: 'entry',
        discipline: 'Science',
        locale: zh ? 'zh-CN' : 'en-GB',
        question: zh
          ? '请根据表中数据估算并说明依据。'
          : 'Estimate the quantity from the table and justify it.',
        answer,
        dialogueVersion: 'socratic.v2',
        adaptive: true,
        message: '',
        regenerate: previous,
        state: {
          key: 'basis',
          question: previous,
          completed: [],
          prompted: false,
          returns: [],
          guidanceVersion: 1,
        },
      },
      reference,
      undefined,
      [],
      [],
      () => Promise.resolve({ text: probe }),
    );
    expect(result.text).toBe(probe);
    expect(result.state?.question).toBe(probe);
    expect(result.state?.prompted).toBe(false);
    expect(result.state?.completed).toEqual([]);
  });

  // 8. A new clue and a request for the student's existing work differ even
  // when both carry the same model intent.
  it.each([
    ['我的结论是这幅画更早。', '你是根据什么作出这个判断的？', false],
    ['我认为两种方案都可行。', '怎样验证你原来的判断？', false],
    ['I chose the longer path.', 'How did you reach your decision?', false],
    ['I estimated the total.', 'Could you show the steps you used?', false],
    [
      '不知道怎么比较这两幅画。',
      '先观察两幅画的光源方向，你发现了什么？',
      true,
    ],
    [
      '我不知道怎么读这份账簿。',
      '注意每页末尾的结转栏，你能从中看出什么？',
      true,
    ],
    [
      'I cannot see how to compare the lenses.',
      'Look at the spacing of the grid lines. What changes?',
      true,
    ],
    [
      'I am stuck on this graph.',
      'Focus on where the curve crosses the horizontal axis. What do you notice?',
      true,
    ],
  ] as const)('D01 H01 actual help in %s', (known, question, assisted) => {
    expect(suppliesHint(question, known)).toBe(assisted);
  });

  // 4. Substantive overlap must not be praised even on a partial verdict.
  it.each([
    ['平行线相交于一点', '平行线相交于一点必然成立'],
    ['两次测量肯定无误', '两次测量肯定无误所以不必复核'],
    [
      'all contracts are identical',
      'all contracts are identical in every detail',
    ],
    ['the sample proves causation', 'the sample proves causation on its own'],
  ])('L01 conflicting evidence about %s', (part, claim) => {
    const analysis: ResponseAnalysis = {
      intent: 'partial_answer',
      answerForm: 'mixed_response',
      stance: 'assertion',
      certainty: 'asserted',
      claim,
      reasoning: '',
      correctPart: part,
      incorrectPart: claim,
      claimedCalculation: false,
      missingPart: '',
      confusionTarget: '',
    };
    const evidence = {
      message: claim,
      zh: /\p{Script=Han}/u.test(claim),
      analysis,
      verified: part,
      verdict: 'partial',
    };
    expect(tutorFeedback(evidence)).not.toMatch(
      /答对|正确|是对的|没错|\bright\b|\bcorrect\b/iu,
    );
  });

  // 4. A supplied verdict on an attributed or uncertain claim cannot close
  // a goal requiring independent reasons.
  it.each([
    ['同桌说冰面很厚', '冰面很厚', 'quotation', 'asserted'],
    ['我猜冰面很厚', '冰面很厚', 'assertion', 'tentative'],
    [
      'The guide says the ice is thick',
      'the ice is thick',
      'quotation',
      'asserted',
    ],
    ['I guess the ice is thick', 'the ice is thick', 'assertion', 'tentative'],
  ])(
    'L02 refuses unearned independent credit for %s',
    (message, claim, stance, certainty) => {
      const zh = /\p{Script=Han}/u.test(message);
      const goal = zh
        ? '判断冰层厚度并说明理由。'
        : 'Assess the thickness of the ice and justify your conclusion.';
      const question = zh
        ? '哪些观测能支持你的结论？'
        : 'Which observations support your conclusion?';
      const knowledge = zh
        ? '钻孔记录显示冰面很厚。'
        : 'The borehole records show that the ice is thick.';
      const turn = ordinaryReply(
        {
          state: { goal, question },
          message,
          zh,
          knowledge,
          raw: JSON.stringify({
            kind: 'correct',
            evidence: claim,
            resolved: true,
            goalStatus: 'met',
            explanation: knowledge,
            source: knowledge,
            analysis: {
              intent: certainty === 'tentative' ? 'uncertain_guess' : 'answer',
              answerForm: 'conclusion_only',
              stance,
              certainty,
              claim,
              reasoning: '',
              claimedCalculation: false,
              correctPart: claim,
              incorrectPart: '',
              missingPart: '',
              confusionTarget: '',
            },
          }),
        },
        {},
      );
      expect(turn.state?.goal).toBe(goal);
      expect(turn.log.outcome).not.toBe('independent');
      expect(turn.text).not.toMatch(/答对|正确|是对的|\bright\b|\bcorrect\b/iu);
    },
  );

  // 4. An exact, hitherto undisclosed result stays protected across ratings.
  it.each(['direct', 'safe', undefined, 'uncertain'])(
    'M01 hidden measurement under risk rating %s',
    (rating) => {
      expect(
        leadingQuestion(
          'How would you justify the mass of 83 grams?',
          'Find the mass of the sealed parcel.',
          'The parcel has a mass of 83 grams.',
          '',
          rating,
          'L2',
        ),
      ).toBe(true);
    },
  );
});
