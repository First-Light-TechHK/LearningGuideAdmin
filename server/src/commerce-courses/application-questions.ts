export type ApplicationQuestionRow = { id: string; question: string; referenceAnswer: string };

export function applicationQuestions(test: {
  questions?: unknown; scenario?: string | null; referenceAnswer?: string | null; id?: string;
} | null | undefined): ApplicationQuestionRow[] {
  if (!test) return [];
  if (Array.isArray(test.questions)) return test.questions.flatMap((row: unknown) => {
    if (!row || typeof row !== 'object') return [];
    const q = row as Partial<ApplicationQuestionRow>;
    return [{ id: typeof q.id === 'string' ? q.id : '', question: typeof q.question === 'string' ? q.question : '', referenceAnswer: typeof q.referenceAnswer === 'string' ? q.referenceAnswer : '' }];
  });
  return test.scenario || test.referenceAnswer
    ? [{ id: test.id ?? 'legacy', question: test.scenario ?? '', referenceAnswer: test.referenceAnswer ?? '' }]
    : [];
}

export function validApplicationQuestionId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(id);
}
