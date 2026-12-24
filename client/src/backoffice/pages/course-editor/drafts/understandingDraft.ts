import type { ApplicationQuestion, Lesson } from '../../../contracts/course';
import { keepIfDirty, mergeOrderedDraftRows } from './merge';

export type UnderstandingQuestionDraft = { id?: string; code: string; question: string; referenceAnswer: string };

/** 理解面板的全部本地草稿（知识测试 + 应用测试）。 */
export type UnderstandingDraft = {
  knowledgeEnabled: boolean;
  questions: UnderstandingQuestionDraft[];
  applicationEnabled: boolean;
  applicationQuestions?: ApplicationQuestion[];
  applicationScenario: string;
  applicationAnswer: string;
  applicationCriteria: string;
};

function questionCode(code: string | null | undefined, index: number): string {
  return code ?? `K-${String(index + 1).padStart(4, '0')}`;
}

/** 服务器快照 → 理解面板草稿。 */
export function understandingDraftOf(lesson: Lesson): UnderstandingDraft {
  return {
    knowledgeEnabled: true,
    questions: lesson.questions.map((question, index) => ({
      ...(question.id ? { id: question.id } : {}),
      code: questionCode(question.code, index),
      question: question.question,
      referenceAnswer: question.referenceAnswer ?? '',
    })),
    applicationEnabled: Boolean(lesson.applicationTest && lesson.applicationTest.enabled !== false),
    applicationQuestions: lesson.applicationTest?.questions ?? (lesson.applicationTest
      ? [{ id: 'legacy', question: lesson.applicationTest.scenario, referenceAnswer: lesson.applicationTest.referenceAnswer ?? '' }] : []),
    applicationScenario: lesson.applicationTest?.scenario ?? '',
    applicationAnswer: lesson.applicationTest?.referenceAnswer ?? '',
    applicationCriteria: lesson.applicationTest?.assessmentCriteria ?? '',
  };
}

function applicationRows(draft: UnderstandingDraft): NonNullable<UnderstandingDraft['applicationQuestions']> {
  return draft.applicationQuestions ?? (draft.applicationScenario || draft.applicationAnswer
    ? [{ id: 'legacy', question: draft.applicationScenario, referenceAnswer: draft.applicationAnswer }] : []);
}

export function mergeUnderstandingDraft(current: UnderstandingDraft, snapshot: UnderstandingDraft, server: UnderstandingDraft, onConflict?: () => void): UnderstandingDraft {
  return {
    knowledgeEnabled: keepIfDirty(current.knowledgeEnabled, snapshot.knowledgeEnabled, server.knowledgeEnabled),
    questions: mergeOrderedDraftRows(current.questions, snapshot.questions, server.questions, { legacyKey: row => row.code, fields: ['question', 'referenceAnswer'], onConflict }),
    applicationQuestions: mergeOrderedDraftRows(applicationRows(current), applicationRows(snapshot), applicationRows(server), { legacyKey: row => row.id, fields: ['question', 'referenceAnswer', 'assessmentCriteria'], onConflict }),
    applicationEnabled: keepIfDirty(current.applicationEnabled, snapshot.applicationEnabled, server.applicationEnabled),
    applicationScenario: keepIfDirty(current.applicationScenario, snapshot.applicationScenario, server.applicationScenario),
    applicationAnswer: keepIfDirty(current.applicationAnswer, snapshot.applicationAnswer, server.applicationAnswer),
    applicationCriteria: keepIfDirty(current.applicationCriteria, snapshot.applicationCriteria, server.applicationCriteria),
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
  if (!isString(raw.applicationScenario) || !isString(raw.applicationAnswer)) return null;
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
    applicationQuestions: Array.isArray(raw.applicationQuestions)
      ? raw.applicationQuestions as UnderstandingDraft['applicationQuestions']
      : raw.applicationScenario || raw.applicationAnswer ? [{ id: 'legacy', question: raw.applicationScenario, referenceAnswer: raw.applicationAnswer }] : [],
    applicationScenario: raw.applicationScenario,
    applicationAnswer: raw.applicationAnswer,
    applicationCriteria: raw.applicationCriteria ?? '',
  };
}
