import {
  asksForDefinition,
  chineseDefinitionTerm,
  englishDefinitionTerm,
  definitionFollowUp,
  partitionDefinitionRequests,
  stripDefinitionCourseContext,
} from './definition-request';

describe('Lecture definition requests', () => {
  it.each([
    '什么是 trajectory（轨迹）？',
    '什么是轨迹（trajectory）？',
    'What is a trajectory?',
    'What does trajectory mean?',
  ])('recognizes an explicit name in %s', (request) => {
    expect(asksForDefinition(request, 'Trajectory')).toBe(true);
  });

  it('recognizes scoped and quoted definition questions without swallowing an application', () => {
    const question = 'In this course, what exactly is a “state”?';
    expect(asksForDefinition(question, 'State')).toBe(true);
    expect(englishDefinitionTerm(question)).toBe('state');
    expect(
      asksForDefinition(
        'For this lesson, what exactly does "state" mean?',
        'State',
      ),
    ).toBe(true);
    expect(asksForDefinition('在这门课中，什么是“状态”？', '状态')).toBe(true);
    expect(chineseDefinitionTerm('在这门课中，什么是“状态”？')).toBe('状态');
    expect(
      asksForDefinition(
        'In this course, what exactly is a “state” used for?',
        'State',
      ),
    ).toBe(false);
  });

  it.each([
    'According this lesson, what is a vector?',
    'According to the lecture notes, what is a vector?',
    'Based on the material from this class, what exactly is a vector?',
    'As used in our module, what is a vector?',
    'Within this chapter: what is a vector?',
    'In the context of this lesson, what is a vector?',
    'What is a vector in this lesson?',
    'In this course what is a vector?',
  ])('recognizes the same definition intent in %s', (prompt) => {
    expect(asksForDefinition(prompt, 'Vector')).toBe(true);
    expect(englishDefinitionTerm(prompt)).toBe('vector');
  });

  it.each([
    'In a vector field, is the vector parallel to the path?',
    'In a non-Euclidean space described in this lesson, what is a vector?',
    'Compare state and state space, what is a state?',
    'In this course, please quote the lecture notes on vectors.',
    'According to this lesson, please give an example, what is a vector?',
  ])(
    'preserves an independent request or a substantive qualifier in %s',
    (prompt) => {
      expect(stripDefinitionCourseContext(prompt)).toBe(prompt);
      expect(asksForDefinition(prompt, 'Vector')).toBe(false);
    },
  );

  it('separates requested definitions from operational questions', () => {
    expect(
      partitionDefinitionRequests(
        '什么是 trajectory（轨迹）？能从形状判断速度吗？',
        [['Trajectory']],
      ),
    ).toEqual({
      covered: ['什么是 trajectory（轨迹）'],
      remaining: ['能从形状判断速度吗'],
    });
    expect(
      asksForDefinition('What is the speed along a trajectory?', 'Trajectory'),
    ).toBe(false);
    expect(
      partitionDefinitionRequests('什么是 trajectory（轨迹）？', [
        ['Trajectory'],
        ['轨迹'],
      ]).covered,
    ).toEqual([]);
  });

  it('classifies short continuations without claiming an explicitly named subject', () => {
    expect(definitionFollowUp('可以解释一下吗？')).toBe('explain');
    expect(definitionFollowUp('再举个例子呢？')).toBe('example');
    expect(definitionFollowUp('讲稿里是怎么说的？')).toBe('quotation');
    expect(definitionFollowUp('可以解释一下状态空间吗？')).toBeUndefined();
  });
});
