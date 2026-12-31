import { disclosureRules, leadingQuestion } from './socratic-disclosure';

describe('Tutor question disclosure across exploration and hints', () => {
  const claim = '我觉得绝对君主就是专制暴君，反正最后都是他说了算。';
  const target =
    '法律传统约束了君主。拥有最终决定权不能直接证明一位君主实施暴政。';

  it.each([
    ['C01', '答案是两者不同，你怎么看？'],
    [
      'C02',
      '如果绝对君主和专制暴君完全一样，那么在当时的欧洲法律传统中，是什么在约束着“绝对君主”，使他们不能像“专制暴君”那样为所欲为呢？',
    ],
    ['C02', '既然君主的权力受到约束，那两者有什么不同？'],
    ['C03', '法律传统在这里起到了什么约束作用？'],
    ['C04', '关键在于权力大小，还是权力的使用方式？'],
    ['C05', '难道拥有最高权力就一定意味着暴政吗？'],
    [
      'C05',
      '一位君主握有最终决定权，却始终依循法律传统、顾及臣民，你会仅凭“他说了算”就断定他是暴君吗？',
    ],
    ['C02', '他拥有决定权，却从不滥用权力，你如何评价他？'],
    ['C06', '根据平均适应度相等的公式，比例是多少？'],
    ['C06', '把 x=V/C 代入后，应该如何解释这个比例？'],
    ['C07', '如果最后的结果是 50%，你能解释原因吗？'],
    ['C07', '如果最后的结果是 ５０％，你能解释原因吗？'],
  ])(
    '%s rejects a leading candidate despite a safe self-rating: %s',
    (_, question) => {
      expect(leadingQuestion(question, claim, target, '', 'safe')).toBe(true);
    },
  );

  it.each([
    'What prevents the ruler from acting without limits?',
    'Given that the ruler was constrained by law, how would you describe the system?',
    'What role did legal tradition play in restraining power?',
    'Is it the amount of power or the exercise of power?',
    'Wouldn’t this make a difference?',
    'If the two payoffs are equal, what proportion do you get?',
    'How can you verify the result of 50%?',
  ])('E03 recognises leading English prompts: %s', (question) => {
    expect(
      leadingQuestion(
        question,
        'The ruler decides.',
        'Legal tradition limits power.',
      ),
    ).toBe(true);
  });

  it('C08 G05 checks a prefix and its combination with the question', () => {
    const question = '这种限制会如何影响你的判断？';
    expect(leadingQuestion(question, claim, target)).toBe(false);
    expect(
      leadingQuestion(question, claim, target, '你忽略了法律的约束。'),
    ).toBe(true);
    expect(
      leadingQuestion(
        '受到法律的限制吗？',
        claim,
        '权力受到法律的限制',
        '权力',
      ),
    ).toBe(true);
  });

  it('C09 G03 allows exact student data, including normalised notation, without accepting new results', () => {
    expect(
      leadingQuestion(
        '你如何验证 50%？',
        '我算出 50%。',
        '50%',
        '',
        'student_quote',
      ),
    ).toBe(false);
    expect(
      leadingQuestion('How did you derive $v = d/t$?', 'v=d/t', 'v=d/t'),
    ).toBe(false);
    expect(
      leadingQuestion('How did you get 1/2?', '$\\frac{1}{2}$', '1/2'),
    ).toBe(false);
    expect(
      leadingQuestion(
        'How did you get 50%?',
        '150%',
        '50%',
        '',
        'student_quote',
      ),
    ).toBe(true);
    expect(
      leadingQuestion('法律传统在这里有何作用？', '可能是法律传统。', target),
    ).toBe(false);
  });

  it('C10 G02 permits a closed-step explanation without giving a later result', () => {
    const work = 'You have shown a distance of 40 miles.';
    expect(
      leadingQuestion('How did you measure the time?', work, '20 mph', work),
    ).toBe(false);
    expect(
      leadingQuestion('How can you check 20 mph?', work, '20 mph', work),
    ).toBe(true);
    expect(
      leadingQuestion(
        'How did you measure the time?',
        work,
        '20 mph',
        work + ' The speed is 20 mph.',
      ),
    ).toBe(true);
  });

  it('C03 allows L2 to focus an observation without supplying an equation', () => {
    const q = 'What role did trade play in this change?';
    const answer = 'Trade grew after the new route opened.';
    expect(leadingQuestion(q, '', answer, '', undefined, 'L0')).toBe(true);
    expect(leadingQuestion(q, '', answer, '', undefined, 'L2')).toBe(false);
    expect(
      leadingQuestion('如果两种收益相等，怎样列式？', '', '', '', 'safe', 'L2'),
    ).toBe(true);
  });

  it('G01 checks semantic risk separately from known words and avoids rejecting fresh open questions', () => {
    const open = '仅凭这一点，你能对一位君主的统治作出哪些判断？';
    expect(
      leadingQuestion(
        open,
        claim,
        target,
        '你把“最后由谁说了算”作为判断依据。',
      ),
    ).toBe(false);
    expect(
      leadingQuestion(
        'What evidence would challenge your conclusion?',
        '',
        target,
      ),
    ).toBe(false);
    expect(
      leadingQuestion('如果比例改变，你会怎样验证刚才的猜想？', '', ''),
    ).toBe(false);
    for (const risk of ['direct', 'indirect', 'uncertain', 'unsupported']) {
      expect(leadingQuestion(open, claim, target, '', risk)).toBe(true);
    }
    expect(disclosureRules).toContain('disclosure');
    expect(disclosureRules).toContain('presuppose');
  });
});
