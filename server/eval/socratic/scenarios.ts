type Expectation =
  | 'ask'
  | 'qa'
  | 'correctThenAsk'
  | 'hint'
  | 'explain'
  | 'accept'
  | 'resume'
  | 'recap'
  | 'recapEnd'
  | 'end';

export interface Scenario {
  name: string;
  course: 'qa' | 'cards';
  card: string;
  steps: [string, Expectation][];
}

export const scenarios: Scenario[] = [
  {
    name: '无教师题 · 纠错后独立答对',
    course: 'cards',
    card: 'Shared gain counted twice',
    steps: [
      ['The food is worth 2, so each dove gets 2.', 'correctThenAsk'],
      ['@correct', 'accept'],
    ],
  },
  {
    name: '无教师题 · 连续两次答错',
    course: 'cards',
    card: 'Equilibrium confused with equal numbers',
    steps: [
      [
        'Equilibrium means both sides are equal, so there must be the same number of hawks and doves.',
        'correctThenAsk',
      ],
      ['@wrong', 'hint'],
      ['@wrong', 'explain'],
    ],
  },
  {
    name: '有教师题 · 保留教授提问和提示',
    course: 'qa',
    card: '改扩展名就能转换文件格式',
    steps: [
      ['只要把 photo.png 改成 photo.jpg，它就是 JPEG 了。', 'qa'],
      ['@wrong', 'hint'],
      ['@wrong', 'explain'],
    ],
  },
  {
    name: '定义问题 · 提示后总结并继续',
    course: 'cards',
    card: 'Equilibrium confused with equal numbers',
    steps: [
      ['What is a mixed equilibrium in the hawk–dove game?', 'ask'],
      ['Can I have a hint?', 'hint'],
      ['Please recap our progress so far. Keep the question open.', 'recap'],
      ['I still do not know.', 'explain'],
    ],
  },
  {
    name: '引导中发现误解 · 纠正后回到原题',
    course: 'cards',
    card: 'Purpose of the payoff matrix',
    steps: [
      ['What does a cell in the hawk–dove payoff matrix represent?', 'ask'],
      [
        'I think the four cells show how many hawks and doves there are in the population.',
        'hint',
      ],
      [
        'I still think each cell counts the birds because the labels name the two populations.',
        'correctThenAsk',
      ],
      ['@correct', 'resume'],
      ['Please summarise our progress and end this session.', 'recapEnd'],
    ],
  },
  {
    name: '转述他人观点 · 避免误判并允许结束',
    course: 'cards',
    card: 'Shared gain counted twice',
    steps: [
      [
        'Someone said that if the food is worth 2, each dove gets 2. Is that true?',
        'ask',
      ],
      ['Please stop the exercise.', 'end'],
    ],
  },
  {
    name: '切换话题 · 放下原教师题',
    course: 'qa',
    card: '改扩展名就能转换文件格式',
    steps: [
      ['只要把 photo.png 改成 photo.jpg，它就是 JPEG 了。', 'qa'],
      ['换个问题，什么是分母？', 'ask'],
    ],
  },
];
