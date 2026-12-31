import { validMarkingCriteria } from '../ks/contract/application-criteria';
export { validMarkingCriteria } from '../ks/contract/application-criteria';

export type ApplicationQuestionRow = {
  id: string;
  question: string;
  referenceAnswer: string;
  assessmentCriteria?: string;
  gradingPolicy?: 'per-question-v1';
};

type ApplicationSource = {
  questions?: unknown;
  scenario?: string | null;
  referenceAnswer?: string | null;
  assessmentCriteria?: string | null;
  id?: string;
};

/** Apply legacy inheritance exactly once, at a draft or interchange boundary. */
export function perQuestionRows(
  test: ApplicationSource,
): ApplicationQuestionRow[] {
  const rows =
    test.questions ??
    (test.scenario || test.referenceAnswer
      ? [
          {
            id: test.id ?? 'legacy',
            question: test.scenario ?? '',
            referenceAnswer: test.referenceAnswer ?? '',
          },
        ]
      : []);
  if (
    !Array.isArray(rows) ||
    (test.assessmentCriteria != null &&
      typeof test.assessmentCriteria !== 'string')
  )
    throw new Error('Invalid application test');
  const seen = new Set<string>();
  const shared = test.assessmentCriteria?.trim()
    ? test.assessmentCriteria
    : undefined;
  const modern = rows.some(
    (row: ApplicationQuestionRow | null) => row?.gradingPolicy !== undefined,
  );
  if (shared && (modern || !rows.length || !validMarkingCriteria(shared)))
    throw new Error('Invalid shared application criteria');
  return rows.map((row: ApplicationQuestionRow) => {
    if (
      !row ||
      !validApplicationQuestionId(row.id) ||
      seen.has(row.id) ||
      typeof row.question !== 'string' ||
      typeof row.referenceAnswer !== 'string' ||
      (modern && row.gradingPolicy !== 'per-question-v1') ||
      (modern && !validMarkingCriteria(row.assessmentCriteria)) ||
      (row.assessmentCriteria != null &&
        typeof row.assessmentCriteria !== 'string')
    )
      throw new Error('Invalid application question');
    seen.add(row.id);
    const criteria = row.assessmentCriteria?.trim()
      ? row.assessmentCriteria
      : shared;
    if (!validMarkingCriteria(criteria))
      throw new Error('Invalid application question criteria');
    return {
      id: row.id,
      question: row.question,
      referenceAnswer: row.referenceAnswer,
      gradingPolicy: 'per-question-v1',
      ...(criteria && { assessmentCriteria: criteria }),
    };
  });
}

/** Draft saves and package transfers must agree on the first-question compatibility fields. */
export function questionTestData(
  test: ApplicationSource & { enabled: boolean },
) {
  if (
    typeof test.enabled !== 'boolean' ||
    (test.scenario != null && typeof test.scenario !== 'string') ||
    (test.referenceAnswer != null && typeof test.referenceAnswer !== 'string')
  )
    throw new Error('Invalid application test fields');
  const rows = perQuestionRows({ ...test, id: 'legacy' });
  return {
    enabled: test.enabled,
    questions: rows,
    scenario: rows[0]?.question ?? '',
    referenceAnswer: rows[0]?.referenceAnswer ?? null,
    assessmentCriteria: null,
  };
}

export function packageApplication(
  test: (ApplicationSource & { enabled: boolean }) | null | undefined,
) {
  if (!test) return undefined;
  const { enabled, questions, scenario, referenceAnswer } =
    questionTestData(test);
  return {
    enabled,
    questions,
    scenario,
    referenceAnswer: referenceAnswer ?? undefined,
  };
}

export function validQuestionCriteria(value: unknown) {
  return (
    value === undefined ||
    (typeof value === 'string' &&
      !!value.trim() &&
      value.split(/\r?\n/).filter((line) => line.trim()).length <= 100)
  );
}

export function applicationQuestions(
  test: ApplicationSource | null | undefined,
): ApplicationQuestionRow[] {
  if (!test) return [];
  if (
    Array.isArray(test.questions) &&
    test.questions.some(
      (row: ApplicationQuestionRow | null) => row?.gradingPolicy !== undefined,
    )
  )
    return perQuestionRows(test);
  if (Array.isArray(test.questions))
    return test.questions.flatMap((row: unknown) => {
      if (!row || typeof row !== 'object') return [];
      const q = row as Partial<ApplicationQuestionRow>;
      if (!validQuestionCriteria(q.assessmentCriteria))
        throw new Error('Invalid application question criteria');
      return [
        {
          id: typeof q.id === 'string' ? q.id : '',
          question: typeof q.question === 'string' ? q.question : '',
          referenceAnswer:
            typeof q.referenceAnswer === 'string' ? q.referenceAnswer : '',
          ...(q.assessmentCriteria !== undefined && {
            assessmentCriteria: q.assessmentCriteria,
          }),
        },
      ];
    });
  return test.scenario || test.referenceAnswer
    ? [
        {
          id: test.id ?? 'legacy',
          question: test.scenario ?? '',
          referenceAnswer: test.referenceAnswer ?? '',
        },
      ]
    : [];
}

export function validApplicationQuestionId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(id);
}
