import { resolveOrderedLecture, type LectureEntries } from './ordered-lecture';
import type { ProfessorAnswer } from './professor-qa-coverage';

const entries: LectureEntries = {
  qa: [
    ['old', 'What triggers evaporation?', 'Heat supplies energy.'],
    ['second', 'What happens to a liquid?', 'Particles move.'],
    [
      'new',
      'How does cooling affect pressure?',
      'Cooling lowers pressure by slowing the gas particles.',
    ],
  ].map(([cardId, question, answerMd]) => ({
    cardId,
    question,
    answerMd,
    similarQuestions: [],
    legacyQuestions: [],
  })),
  definitions: [],
  references: () => [],
  wikiReferences: () => [],
};

function resolve(
  question: string,
  decide: Parameters<typeof resolveOrderedLecture>[4],
  previous?: string,
) {
  const recall = jest.fn().mockResolvedValue({
    status: 'ready',
    cardIds: ['old', 'second', 'foreign'],
  });
  const result = resolveOrderedLecture(
    question,
    entries,
    () => entries,
    recall,
    decide,
    'course',
    'release',
    undefined,
    undefined,
    previous
      ? { previousQuestion: previous, cardIds: ['old', 'second'] }
      : undefined,
  );
  return { result, recall };
}

describe('ordered Lecture tasks', () => {
  it('does not translate an isolated gap from an English question', async () => {
    const query = 'Can you demonstrate that mechanism with a liquid?';
    const english = jest.fn((q: string) => Promise.resolve(q));
    const result = await resolveOrderedLecture(
      query,
      entries,
      () => entries,
      jest.fn().mockResolvedValue({ status: 'ready', cardIds: ['old'] }),
      () =>
        Promise.resolve({
          cardId: 'old',
          coverage: 'partial' as const,
          scope: 'a liquid',
          excerpts: [entries.qa[0].answerMd],
          missingRequirements: ['that mechanism'],
        }),
      'course',
      'release',
      undefined,
      { english, fallback: jest.fn(), usedFallback: jest.fn() },
    );
    expect(result.gaps).toEqual(['that mechanism']);
    expect(english.mock.calls).toEqual([[query]]);
  });
  it.each([
    '如果温度不变，为什么压力增加？请用一个具体例子解释。',
    'If the temperature is fixed, how does pressure vary with volume?',
    'Compare gases, liquids and solids. Who can move, and how does each behave?',
    'The wire is now under tension. Why does the length change?',
  ])('preserves the premise, subject and limits of %s', async (request) => {
    const decide = jest.fn().mockResolvedValue(undefined);
    const { result, recall } = resolve(request, decide);
    expect((await result).gaps).toEqual([request]);
    expect(recall).toHaveBeenCalledTimes(1);
    expect(decide).toHaveBeenCalledTimes(1);
    expect(decide).toHaveBeenCalledWith(
      request,
      expect.any(Array),
      false,
      request,
      expect.any(Function),
    );
  });

  it('keeps the original request available without resubmitting the authored task', async () => {
    const request = 'What triggers evaporation? Why does cooling matter?';
    const decide = jest.fn().mockResolvedValue(undefined);
    const { result, recall } = resolve(request, decide);
    const { approved, gaps } = await result;
    expect(approved.map((item) => item.cardId)).toEqual(['old']);
    expect(gaps).toEqual(['Why does cooling matter?']);
    expect(recall).toHaveBeenCalledTimes(1);
    expect(decide).toHaveBeenCalledWith(
      gaps[0],
      expect.any(Array),
      false,
      request,
      expect.any(Function),
    );
  });

  it('permits one verified old candidate and a new in-version source in a single window', async () => {
    const seen: string[] = [];
    const { result, recall } = resolve(
      'How does cooling affect those particles?',
      async (
        part,
        candidates: ProfessorAnswer[],
        _definition,
        _message,
        signal,
      ) => {
        seen.push(...candidates.map(({ cardId }) => cardId));
        signal('changed_conditions');
        const selections = candidates.map(({ cardId, answerMd }) => ({
          cardId,
          excerpts: [answerMd],
        }));
        return Promise.resolve({
          ...selections[0],
          selections,
          scope: part,
          coverage: 'full',
          missingRequirements: [],
        });
      },
      'What triggers evaporation?',
    );
    const answer = await result;
    expect(seen).toEqual(['old', 'new']);
    expect(recall).toHaveBeenCalledTimes(1);
    expect(answer.continuation).toBe('changed_conditions');
    expect(
      answer.approved.map(({ cardId, excerpts }) => [cardId, excerpts]),
    ).toEqual([
      ['old', [entries.qa[0].answerMd]],
      ['new', [entries.qa[2].answerMd]],
    ]);
  });

  it('retains the old state and clarifies rather than guessing at a competing referent', async () => {
    const request = 'What about that one?';
    const { result } = resolve(
      request,
      async (_part, _cards, _definition, _message, signal) => {
        signal('clarify');
        return Promise.resolve(undefined);
      },
      'Which two liquids evaporate?',
    );
    expect(await result).toMatchObject({
      continuation: 'clarify',
      approved: [],
      gaps: [],
      clarifications: [request],
    });
  });
});
