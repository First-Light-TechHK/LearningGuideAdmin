import { createHash } from 'node:crypto';

export type ApplicationLink = {
  courseId: string;
  lessonId: string;
  language: string;
  questionHash: string;
};

export function applicationQuestionHash(question: string) {
  return createHash('sha256')
    .update(question.replace(/\r\n?/g, '\n').trim())
    .digest('hex');
}

export function applicationLinks(value: unknown): ApplicationLink[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown) => {
    if (!item || typeof item !== 'object') return [];
    const { courseId, lessonId, language, questionHash } =
      item as ApplicationLink;
    return [courseId, lessonId, language].every(
      (v) => typeof v === 'string' && v.trim() && v.length <= 100,
    ) &&
      typeof questionHash === 'string' &&
      /^[a-f0-9]{64}$/.test(questionHash)
      ? [{ courseId, lessonId, language, questionHash }]
      : [];
  });
}
