import { createHash } from 'node:crypto';

export type ApplicationLink = {
  courseId: string;
  lessonId: string;
  language: string;
  questionHash: string;
  assessmentId?: string;
};

export function applicationQuestionHash(question: string) {
  return createHash('sha256')
    .update(question.replace(/\r\n?/g, '\n').trim())
    .digest('hex');
}

export function isAssessmentId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value !== 'default' &&
    /^[A-Za-z0-9_-]{1,100}$/.test(value)
  );
}

export function applicationLinks(value: unknown): ApplicationLink[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown) => {
    if (!item || typeof item !== 'object') return [];
    const { courseId, lessonId, language, questionHash, assessmentId } =
      item as ApplicationLink;
    if (assessmentId !== undefined && !isAssessmentId(assessmentId)) return [];
    return [courseId, lessonId, language].every(
      (v) => typeof v === 'string' && v.trim() && v.length <= 100,
    ) &&
      typeof questionHash === 'string' &&
      /^[a-f0-9]{64}$/.test(questionHash)
      ? [
          {
            courseId,
            lessonId,
            language,
            questionHash,
            ...(assessmentId && { assessmentId }),
          },
        ]
      : [];
  });
}
