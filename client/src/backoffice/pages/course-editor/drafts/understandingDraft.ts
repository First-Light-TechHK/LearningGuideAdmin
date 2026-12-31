import type { ApplicationQuestion, Lesson } from '../../../contracts/course';
import { keepIfDirty, mergeOrderedDraftRows, sameValue } from './merge';

export type UnderstandingQuestionDraft = { id?: string; code: string; question: string; referenceAnswer: string };

/** 理解面板的全部本地草稿（知识测试 + 应用测试）。 */
export type UnderstandingDraft = {
  knowledgeEnabled: boolean;
  questions: UnderstandingQuestionDraft[];
  applicationEnabled: boolean;
  applicationQuestions: ApplicationQuestion[];
};

function questionCode(code: string | null | undefined, index: number): string {
  return code ?? `K-${String(index + 1).padStart(4, '0')}`;
}

// 旧版共享标准只在读取时按原题展开，避免清空后又被旧字段回填。
function applicationRows(rows: ApplicationQuestion[], shared?: string | null): ApplicationQuestion[] {
  return rows.map(({ id, question, referenceAnswer, assessmentCriteria, gradingPolicy }) => {
    const value = assessmentCriteria?.trim() ? assessmentCriteria : gradingPolicy ? undefined : shared;
    return { id, question, referenceAnswer, ...(value?.trim() && { assessmentCriteria: value }) };
  });
}

/** 服务器快照 → 理解面板草稿。 */
export function understandingDraftOf(lesson: Lesson): UnderstandingDraft {
  const test = lesson.applicationTest;
  return {
    knowledgeEnabled: true,
    questions: lesson.questions.map((question, index) => ({
      ...(question.id ? { id: question.id } : {}),
      code: questionCode(question.code, index),
      question: question.question,
      referenceAnswer: question.referenceAnswer ?? '',
    })),
    applicationEnabled: Boolean(lesson.applicationTest && lesson.applicationTest.enabled !== false),
    applicationQuestions: test ? applicationRows(test.questions ?? [
      { id: 'legacy', question: test.scenario, referenceAnswer: test.referenceAnswer ?? '' },
    ], test.assessmentCriteria) : [],
  };
}

export function mergeUnderstandingDraft(current: UnderstandingDraft, snapshot: UnderstandingDraft, server: UnderstandingDraft, onConflict?: () => void): UnderstandingDraft {
  const ids = (rows: ApplicationQuestion[]) => rows.map(row => row.id);
  const mine = ids(current.applicationQuestions);
  const before = ids(snapshot.applicationQuestions);
  const fresh = ids(server.applicationQuestions);
  const merged = mergeOrderedDraftRows(current.applicationQuestions, snapshot.applicationQuestions, server.applicationQuestions,
    { fields: ['question', 'referenceAnswer', 'assessmentCriteria'], onConflict });
  // 被远端删除的本地编辑行作为新题保留，不能以失效 ID 写回。
  const rows = merged.map(row => row.id ? row : { ...row, id: crypto.randomUUID() });
  if (sameValue(mine, before)) {
    const position = new Map(fresh.map((id, index) => [id, index]));
    rows.sort((a, b) => (position.get(a.id) ?? fresh.length) - (position.get(b.id) ?? fresh.length));
  } else if (!sameValue(before, fresh) && !sameValue(mine, fresh)) onConflict?.();
  return {
    knowledgeEnabled: keepIfDirty(current.knowledgeEnabled, snapshot.knowledgeEnabled, server.knowledgeEnabled),
    questions: mergeOrderedDraftRows(current.questions, snapshot.questions, server.questions, { legacyKey: row => row.code, fields: ['question', 'referenceAnswer'], onConflict }),
    applicationQuestions: rows,
    applicationEnabled: keepIfDirty(current.applicationEnabled, snapshot.applicationEnabled, server.applicationEnabled),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

/** 存储里的理解草稿：外部输入在边界解析一次；形状不符 → 整条按损坏处理。 */
export function parseUnderstandingDraft(raw: unknown): UnderstandingDraft | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.knowledgeEnabled !== 'boolean' || typeof raw.applicationEnabled !== 'boolean') return null;
  if (raw.applicationQuestions === undefined && (!isString(raw.applicationScenario) || !isString(raw.applicationAnswer))) return null;
  if (raw.applicationCriteria !== undefined && !isString(raw.applicationCriteria)) return null;
  if (raw.applicationQuestions !== undefined && (!Array.isArray(raw.applicationQuestions) ||
    !raw.applicationQuestions.every(row => isRecord(row) && isString(row.id) && isString(row.question) &&
      isString(row.referenceAnswer) && (row.assessmentCriteria === undefined || isString(row.assessmentCriteria))))) return null;
  if (!Array.isArray(raw.questions)) return null;
  const questions: UnderstandingQuestionDraft[] = [];
  for (const row of raw.questions) {
    if (!isRecord(row) || (row.id !== undefined && !isString(row.id)) || !isString(row.code) || !isString(row.question) || !isString(row.referenceAnswer)) return null;
    questions.push({ ...(typeof row.id === 'string' ? { id: row.id } : {}), code: row.code, question: row.question, referenceAnswer: row.referenceAnswer });
  }
  return {
    knowledgeEnabled: raw.knowledgeEnabled,
    questions,
    applicationEnabled: raw.applicationEnabled,
    applicationQuestions: applicationRows(
      Array.isArray(raw.applicationQuestions) && (raw.applicationQuestions.length || !raw.applicationCriteria)
        ? raw.applicationQuestions as UnderstandingDraft['applicationQuestions']
        : raw.applicationScenario || raw.applicationAnswer || raw.applicationCriteria
          ? [{ id: 'legacy', question: isString(raw.applicationScenario) ? raw.applicationScenario : '', referenceAnswer: isString(raw.applicationAnswer) ? raw.applicationAnswer : '' }] : [],
      isString(raw.applicationCriteria) ? raw.applicationCriteria : undefined,
    ),
  };
}
