import type { Lesson } from '../../../contracts/course';
import { keepIfDirty, sameValue } from './merge';

export type UnderstandingQuestionDraft = { code: string; question: string; referenceAnswer: string };

/** 理解面板的全部本地草稿（知识测试 + 应用测试）。 */
export type UnderstandingDraft = {
  knowledgeEnabled: boolean;
  questions: UnderstandingQuestionDraft[];
  applicationEnabled: boolean;
  applicationScenario: string;
  applicationAnswer: string;
};

function questionCode(code: string | null | undefined, index: number): string {
  return code ?? `K-${String(index + 1).padStart(4, '0')}`;
}

/** 服务器快照 → 理解面板草稿。 */
export function understandingDraftOf(lesson: Lesson): UnderstandingDraft {
  return {
    knowledgeEnabled: true,
    questions: lesson.questions.map((question, index) => ({
      code: questionCode(question.code, index),
      question: question.question,
      referenceAnswer: question.referenceAnswer ?? '',
    })),
    applicationEnabled: Boolean(lesson.applicationTest),
    applicationScenario: lesson.applicationTest?.scenario ?? '',
    applicationAnswer: lesson.applicationTest?.referenceAnswer ?? '',
  };
}

// 导入会在已保存的题目后面追加行。本地修改、删除或新建的题目仍属于未保存草稿。
function mergeQuestions(current: UnderstandingQuestionDraft[], before: UnderstandingQuestionDraft[], fresh: UnderstandingQuestionDraft[]) {
  if (sameValue(current, before)) return fresh;
  const serverAppended = fresh.length > before.length && before.every((row, i) => sameValue(row, fresh[i]));
  return serverAppended ? [...current, ...fresh.slice(before.length)] : current;
}

export function mergeUnderstandingDraft(current: UnderstandingDraft, snapshot: UnderstandingDraft, server: UnderstandingDraft): UnderstandingDraft {
  return {
    knowledgeEnabled: keepIfDirty(current.knowledgeEnabled, snapshot.knowledgeEnabled, server.knowledgeEnabled),
    questions: mergeQuestions(current.questions, snapshot.questions, server.questions),
    applicationEnabled: keepIfDirty(current.applicationEnabled, snapshot.applicationEnabled, server.applicationEnabled),
    applicationScenario: keepIfDirty(current.applicationScenario, snapshot.applicationScenario, server.applicationScenario),
    applicationAnswer: keepIfDirty(current.applicationAnswer, snapshot.applicationAnswer, server.applicationAnswer),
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
  if (!Array.isArray(raw.questions)) return null;
  const questions: UnderstandingQuestionDraft[] = [];
  for (const row of raw.questions) {
    if (!isRecord(row) || !isString(row.code) || !isString(row.question) || !isString(row.referenceAnswer)) return null;
    questions.push({ code: row.code, question: row.question, referenceAnswer: row.referenceAnswer });
  }
  return {
    knowledgeEnabled: raw.knowledgeEnabled,
    questions,
    applicationEnabled: raw.applicationEnabled,
    applicationScenario: raw.applicationScenario,
    applicationAnswer: raw.applicationAnswer,
  };
}
