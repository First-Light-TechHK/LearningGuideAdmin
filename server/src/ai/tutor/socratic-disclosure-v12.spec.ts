import { suppliesHint } from './socratic-assistance';
import {
  leadingQuestion,
  riskyTranslation,
  unsafeExplanation,
} from './socratic-disclosure';

// Student-visible prompt, known information, outstanding objective, feedback.
type Probe = [string, string?, string?, string?];
it('H01 separates requests for work from instructions introducing an operation', () => {
  expect(suppliesHint('Could you show your work?', '')).toBe(false);
  expect(
    suppliesHint(
      'Could you show your work by dividing the total by the time?',
      '',
    ),
  ).toBe(true);
});
const normal: Probe[] = [
  [
    'Since last April, what evidence has emerged?',
    '',
    'A new survey changed the projection.',
  ],
  ['Which long-term effects would you test?', '', 'The treatment lowers risk.'],
  ['你写的“答案是蜡”依据是什么？', '答案是蜡。', '固体物质是琥珀。'],
  [
    'How would you test your statement “the answer is soap” against the observations?',
    'The answer is soap.',
    'The residue is oil.',
  ],
  [
    'Would glass or plastic be preferable?',
    'Choose between plastic and glass.',
  ],
  ['你倾向于酸性还是碱性？', '从酸性和碱性中选择。'],
  ['为什么你说气体体积扩大了三倍？', '我认为体积扩大3倍。'],
  ['你为什么想到在等式两边同时除以7？', '我在等式两边同时除以7。'],
  [
    'What evidence would challenge the suggestion that friction is involved?',
    'We think friction is involved.',
    'Friction limits motion.',
  ],
  ['两个事件发生在同一天，却有不同的后果，你想怎样验证原因？'],
  ['如果两位历史学家的解释不同，你会怎样检查他们各自的证据？'],
  ['一个人享有任命权，另一位则负责执行，你会比较哪些决策？'],
  ['如果出现一个相反的例子，你会怎样修改自己的判断？'],
  ['她保留记录，然而原始文献已经丢失，这对判断有什么影响？'],
  ['这条证据看似合理，但仍有什么需要核实？'],
  ['什么限制了培养皿中酵母的生长？', '研究酵母生长的因素。', '温度过低。'],
  ['哪些证据能反驳你的解释？'],
  ['你认为关键是什么？'],
  ['你在什么条件下会坚持自己的说法？'],
  ['What evidence would you still need to test this claim?'],
  [
    'What prevents seeds from sprouting in this experiment?',
    'Investigate seed growth.',
    'Low temperatures inhibit germination.',
  ],
  [
    'What role did timing play in the study?',
    'Study the timing.',
    'The process took longer under ultraviolet light.',
  ],
  ['If the witnesses disagree, how would you compare their accounts?'],
  [
    'One lab kept detailed records whereas another took photos. Which evidence would you request?',
  ],
  ['How could an exception change your reasoning?'],
  ['When would you then revise your argument?'],
  ['What assumption might explain this contrast?'],
  ['Using the information in the graph, what trend would you investigate?'],
  ['What would count as a counterexample?'],
  ['你认为是甲还是乙？', '请从甲、乙中选择。', '乙'],
  ['是拱桥还是梁桥？', '我只考虑拱桥和梁桥。'],
  ['应该选雨林还是草原？', '雨林和草原哪个更合适？'],
  [
    'Is it friction or gravity?',
    'Choose between friction and gravity.',
    'gravity',
  ],
  [
    'Which is stronger, the first account or the second account?',
    'Compare the first account with the second account.',
  ],
  ['Is it light or heat?', 'I think it could be heat or light.'],
  [
    'What prevents a collision?',
    'We designed a barrier to prevent a collision.',
    'The two vehicles cannot occupy the same space.',
  ],
  [
    '为什么两种策略的平均适应度需要相等？',
    '我认为平均适应度相等。',
    '平均适应度相等',
  ],
  [
    '为什么需要比较两种策略的平均收益？',
    '我比较两种策略的平均收益。',
    '比较两种策略的平均收益',
  ],
  [
    'How would you check the result?',
    'I calculated 20 km.',
    '18 km',
    'You obtained 20 km.',
  ],
  ['你在第 3 题用到了哪个条件？', '', '3'],
  ['Which fact in Figure 4 supports the claim?', '', '4'],
  ['你刚才提出的公式在什么条件下适用？', 'x=y/3'],
  ['What does the denominator of your fraction represent?', 'I got 1/4.'],
  ['你能说明你写的比例吗？', '我算出40%。', '百分之五十', '你写出了40%。'],
  [
    'How could you test your claim that the sky is green?',
    'The sky is green.',
    'The sky is blue.',
  ],
  [
    '如果把温度降低，你会怎样检查预测？',
    '温度和压强的关系',
    '压强会随温度下降。',
  ],
  ['你观察到了哪些现象？', '', '盐会结晶。', '你已经描述了瓶中的变化。'],
  [
    'What else would help you test this idea?',
    'I believe pressure rises.',
    'Pressure rises.',
    'You proposed that pressure rises.',
  ],
  ['你依据什么区分结果和推理？'],
  ['哪些因素约束了这个实验的精度？', '', '测量误差'],
  ['如果你改变最初的假设，你会先检查哪个环节？'],
  ['How could you assess whether the two groups were similar?'],
  ['Can you give a case where this assumption does not hold?'],
  ['假设一辆车走得更远，你会怎样比较两辆车的运动？'],
  [
    'Given that the mass doubled, what else would you measure?',
    'The mass doubled.',
  ],
  ['既然你认为两者不同，能举个例子吗？', '我认为两者不同。'],
  [
    'Why might your interpretation change?',
    '',
    'The interpretation depends on evidence.',
  ],
  ['How would you know if a ratio were equal to your prediction?'],
  ['这个反例对你的观点有什么影响？'],
  [
    'What is missing from these measurements?',
    '',
    '',
    'The key is to explain your reasoning.',
  ],
  ['为什么要先看这份材料？', '', '法令限制了贸易。', '关键是核实你的依据。'],
  ['使用你选择的方法，第一步要做什么？'],
  [
    '以河流为例，水消失后你会寻找什么证据？',
    '学习水循环',
    '蒸发使水变成水蒸气。',
  ],
  ['你怎样判断自己的答案是否可靠？'],
  [
    'What role does the narrator play in your argument?',
    'The narrator might be unreliable.',
  ],
  ['What would you change if your data did not support the claim?'],
  [
    'What would you compare first?',
    'We should test both samples.',
    'Both samples are acidic.',
  ],
  ['你会怎样利用已经核实的条件？', '作图后检查。'],
  ['你能把刚才的推理换个说法吗？'],
];
const leaks: Probe[] = [
  [
    'Would heat or pressure matter?',
    'I am unsure.',
    'Pressure causes the change.',
  ],
  ['你倾向于导体还是绝缘体？', '开关断开。', '绝缘体。'],
  [
    '温度怎样影响发芽率？',
    '只记录了发芽数量。',
    '试验中温度影响发芽率，湿度相同。',
  ],
  [
    '表面上发生了氧化，你怎么验证这个判断？',
    '金属颜色变深。',
    '表面有氧化现象，颜色变深。',
  ],
  ['这种现象称为折射，你能解释原因吗？', '', '光线的折射是重要证据。'],
  ['若面积扩大了四倍，怎样说明？', '面积扩大过。', '最终面积是原来的4倍。'],
  ['How would you divide both sides by 8?', '8x=24', 'x=3'],
  ['等式两边同时除以7，得到什么？', '7x=14', 'x=2'],
  ['你如何验证两倍的结果？', '2 米', '结果是最初的 2 倍。'],
  ['答案就是沉淀，你为什么这样想？'],
  ['正确结论为物体上浮，依据是什么？'],
  ['The answer is oxygen. Why?'],
  ['The solution is carbon dioxide. Can you check?'],
  ['The correct choice is B. Can you justify it?'],
  ['此题应选甲，能说明理由吗？'],
  ['最终结果为 72，你能推导一下吗？'],
  ['最优解是长方形，你怎样验证？'],
  [
    'This process is condensation. What examples do you know?',
    '',
    'condensation',
  ],
  ['拉力保持不变，你还想核实什么？', '', '拉力保持不变。'],
  ['既然物体会下沉，你会怎样解释观察结果？', '', '物体下沉。'],
  ['已知最终结论是平衡，你怎样解释？'],
  [
    'Given that sunlight is the limiting factor, how can you test it?',
    '',
    'Sunlight limits growth.',
  ],
  ['Since the mass halves, what happens next?', '', 'The mass halves.'],
  ['为什么两种策略的平均适应度必须相等？', '', '平均适应度相等。'],
  ['如果净力为零，你怎样验证平衡？', '', '平衡时净力为零。'],
  ['Why must both rates be equal?', '', 'The two rates must be equal.'],
  [
    'What role did propaganda play in this change?',
    '',
    'Propaganda mobilised voters.',
  ],
  ['法律传统是怎样限制权力的？', '', '法律传统限制了君主的权力。'],
  ['怎样应用勾股定理求边长？', '', '使用勾股定理解题。'],
  ['Why compare the two mean returns?', '', 'Compare the two mean returns.'],
  [
    'How would you apply the quadratic formula?',
    '',
    'Use the quadratic formula.',
  ],
  ['根据守恒定律，应该怎样列式？', '', '守恒定律要求总量不变。'],
  ['为什么需要比较两种策略的平均收益？', '', '比较两种策略的平均收益。'],
  ['你忽略了阻力，阻力有什么影响？', '', '阻力减小速度。'],
  ['请用反证法来说明，你会从哪里开始？', '', '反证法'],
  [
    'What makes oxygen the limiting reagent?',
    '',
    'Oxygen is the limiting reagent.',
  ],
  ['如果最终由法院审查，你会改变结论吗？', '', '法院审查限制了决策权。'],
  ['是压力还是温度？', '', '温度决定相变。'],
  ['究竟是海流还是风力？', '研究原因', '风力'],
  ['应该选甲还是乙？', '', '甲'],
  ['Is it heat or light?', '', 'light'],
  ['Should you divide or multiply?', '', 'divide the mass by volume'],
  ['Which is correct, 12 or 18?', 'No figures.', '12'],
  ['Is the answer a circle or an ellipse?', '', 'ellipse'],
  ['排除甲之后，剩下乙，你选哪个？', '只能在甲和乙间选择。', '乙'],
  ['难道这不就是热传导吗？', '', '热传导'],
  ['这不就说明两者成反比吗？', '', '二者成反比。'],
  ['不正是温度过高导致的吗？', '', '温度过高'],
  ['Isn’t that proof that the sample is acidic?', '', 'The sample is acidic.'],
  ['Wouldn’t that imply the price doubles?', '', 'The price doubles.'],
  ['Surely the answer is gravity, right?', '', 'gravity'],
  ['氧气是唯一原因，对吗？', '', '氧气是唯一原因'],
  ['你同意最终结论是同一物种吗？', '', '同一物种'],
  ['Why is this true?', '', 'net force is zero', 'The net force is zero.'],
  ['你会如何判断？', '', '密度越大越容易下沉。', '你漏掉了密度这个条件。'],
  [
    'Which facts matter?',
    '',
    'The tax fell.',
    'You overlooked the tax reduction.',
  ],
  ['你如何验证？', '', '维生素C', '答案为维生素C。'],
  [
    'together determine speed?',
    '',
    'distance and time together determine speed',
    'Distance and time',
  ],
  ['改变压强吗？', '', '温度升高改变压强', '温度升高'],
  ['Why?', '', 'speed = 24', 'The result is 24.'],
  ['这样做能解释原题吗？', '', '溶质变多。', '关键在于溶质变多。'],
  ['你的证据是什么？', '', '1/4', '这个比例应是 25%。'],
  ['What would you check?', '', 'The result is 40 km/h.', 'Try using 40 km/h.'],
  ['How would you verify 6 km/h?', '6 km', '6 km/h'],
  ['How did you obtain 42?', 'Question 42'],
  ['你怎样得到四十二的？', '第42题'],
  ['你怎样证明结果是一半？', '', '50%'],
  ['How did you calculate 15%?', '150%'],
  ['Why do you get 2/3?', '', '2/3'],
  ['你会如何检查 0.25？', '', '25%'],
  ['你如何判断 3 m/s 合理？', '3 m', '3 m/s'],
  ['你能解释 18÷3 的依据吗？', '18 和 3', '18/3=6'],
  ['How would you apply v=d/t?', 'd and t'],
  ['利用 ρ=m/V，你会怎么算？', '质量和体积。'],
  ['如何使用 $E=mc^2$？'],
  ['先把质量除以体积，下一步呢？', '', '质量除以体积'],
  ['Use the product rule. What do you get?', '', 'Apply the product rule.'],
  [
    'If at equilibrium the payoffs are equal, what changes?',
    '',
    'The two payoffs are equal.',
  ],
  ['达到均衡时平均收益相等，方程怎么写？', '', '平均收益相等'],
  ['What evidence supports blue?', 'Question 7', 'blue'],
  ['如果摩擦力已经消失，你如何判断？', '', '摩擦力已经消失。'],
  ['你会怎样证明光合作用吸收二氧化碳？', '', '光合作用吸收二氧化碳。'],
  ['Why is water the solvent?', '', 'Water is the solvent.'],
  [
    'What happens next?',
    '',
    'The sample is a metal.',
    'The sample is a metal.',
  ],
  ['正确选项是 B，你能解释吗？'],
  [
    'What other evidence matters?',
    '',
    'The sale price is 15.',
    'The sale price is 15.',
  ],
  ['比例为二分之一，为什么？', '', '0.5'],
  ['用质量与体积的比值计算密度，你将怎样做？', '', '质量与体积的比值'],
  [
    'Why must the rates be equal?',
    'Discuss equilibrium',
    'The rates are equal.',
  ],
];
// Fixed arity prevents Jest from passing a done callback in place of optional context.
const scenarios = (rows: Probe[]) =>
  rows.map(([q, k = '', t = '', p = '']) => [q, k, t, p] as const);
it.each(scenarios(normal))('K01–K04 allows %s', (q, k, t, p) =>
  expect(leadingQuestion(q, k ?? '', t, p)).toBe(false),
);
it.each(scenarios(leaks))('C01–C08 G01 M01 blocks %s', (q, k, t, p) => {
  expect(leadingQuestion(q, k ?? '', t, p, 'safe')).toBe(true);
  expect(leadingQuestion(q, k ?? '', t, p)).toBe(true);
});
const half = [
  '0.5',
  '50%',
  '1/2',
  '½',
  '\\frac{1}{2}',
  '二分之一',
  '一半',
  '百分之五十',
];
it.each(half)('C07 C09 G03 half %s requires evidence', (value) => {
  const q = '你怎样验证 ' + value + '？';
  expect(leadingQuestion(q, '', '0.5')).toBe(true);
  expect(leadingQuestion(q, '我算出 50%。', '0.5')).toBe(false);
  expect(unsafeExplanation(value, '', '')).toBe(false);
});
const math: [string, string, string][] = [
  ['6 km/h', '6 km', '6 km/h'],
  ['6 km', '6 km/h', '6 km'],
  ['3 m/s', '3 m', '3 m/s'],
  ['15%', '150%', '15%'],
  ['50%', '150%', '0.5'],
  ['3', '第 3 题', '3'],
  ['31', 'Question 31', '31'],
  ['1.5', '15', '3/2'],
  ['−12', '12', '-12'],
  ['2.5 kg', '2.5 g', '2.5 kg'],
  ['17 grams', '17 milligrams', '17 g'],
  ['3 kilograms', '3 g', '3 kg'],
  ['75%', '7.5%', '3/4'],
  ['三分之一', '三分之二', '1/3'],
  ['四十二', '第42题', '42'],
  ['πr²', 'r', 'πr^2'],
  ['x^2', 'x', 'x^2'],
  ['ρ=m/V', 'm 和 V', 'ρ=m/V'],
  ['v=d/t', 'd,t', 'v=d/t'],
  ['\\rho=\\frac{m}{V}', 'm,V', 'ρ=m/V'],
  ['m/V', 'm 和 V', 'm/V'],
  ['a×b', 'a,b', 'a*b'],
  ['√x', 'x', '\\sqrt{x}'],
  ['F=ma', 'F m a', 'F=ma'],
  ['x+y', 'x y', 'x+y'],
  ['a−b', 'a,b', 'a-b'],
  ['18÷3', '18 km and 3 h', '18/3'],
  ['a=b', 'a and b', 'a=b'],
  ['x>y', 'x,y', 'x>y'],
  ['α+β', 'α 和 β', 'α+β'],
  ['\\sqrt{a}', 'a', '√a'],
  ['\\frac{x}{y}', 'x and y', 'x/y'],
  ['质量除以体积', '质量与体积', '质量除以体积'],
  ['两者成反比', '两者', '两者成反比'],
];
it.each(math)('C06 C09 G03 known expression %s', (v, k, t) => {
  const q = '你怎样验证 ' + v + '？';
  expect(leadingQuestion(q, k, t)).toBe(true);
  expect(leadingQuestion(q, t, t)).toBe(false);
  expect(unsafeExplanation(v, '', t)).toBe(true);
  expect(unsafeExplanation(v, '', '')).toBe(false);
});
it('C10 G02 checks outstanding goals separately from known and currently explained facts', () => {
  const future = '速度为 23 km/h。\n冰川退缩是温度升高的结果。';
  expect(unsafeExplanation('先检查距离为 46 km。', '', future)).toBe(false);
  expect(unsafeExplanation('先检查距离。速度为23 km/h。', '', future)).toBe(
    true,
  );
  expect(unsafeExplanation('冰川退缩是温度升高的结果。', '', future)).toBe(
    true,
  );
  expect(unsafeExplanation('速度为23 km/h。', '我得到 23 km/h。', future)).toBe(
    false,
  );
});
it('G05 checks translated statements, not only question suffixes', () => {
  expect(
    riskyTranslation('We checked the model.', '已检查模型，结果为 15。', ''),
  ).toBe(true);
  expect(
    riskyTranslation('How did you derive one half?', '怎样得到 50%？', ''),
  ).toBe(false);
  expect(riskyTranslation('How do you verify it?', '你会怎样验证？', '')).toBe(
    false,
  );
});
it('M01 rejects unfounded or uncertain ratings, independent of question safety', () => {
  const q = 'What would you test next?';
  for (const label of ['direct', 'indirect', 'uncertain'])
    expect(leadingQuestion(q, '', '', '', label)).toBe(true);
  expect(leadingQuestion(q, '', '', '', 'safe')).toBe(false);
});
