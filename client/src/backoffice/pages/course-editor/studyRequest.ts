import { boRequest } from '../../lib/api';
import { readDraft, removeDraft, writeDraft, type DraftIdentity } from '../../lib/editorDraftStore';
import { parseLessonDraft, type LessonDraft } from './drafts/lessonDraft';
import { isDirty } from './drafts/merge';
import { acknowledgeStudy, type StudyResult, type StudySave } from './drafts/studySave';

export function submitStudy(command: StudySave) {
  const { courseId, lessonId, revision, body } = command;
  return boRequest<StudyResult>(`/api/backoffice/courses/${courseId}/lessons/${lessonId}/study`, {
    method: 'PUT',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', 'If-Match': `"r${revision}"` },
  });
}

export function syncStudyDrafts(command: StudySave, languages: string[], patch: Partial<LessonDraft>) {
  const { courseId, lessonId, body, sent } = command;
  for (const language of languages) {
    const identity: DraftIdentity = { courseId, step: 'study', lessonId, language };
    const stored = readDraft(identity, parseLessonDraft);
    if (!stored) continue;
    const next = acknowledgeStudy(stored, sent, patch, language !== body.language);
    const conflicts = stored.conflicts?.filter(
      (key) =>
        !Object.hasOwn(patch, key) ||
        (language !== body.language && !['titleEn', 'titleZh', 'descEn', 'descZh', 'readingRows'].includes(key)),
    );
    if (!isDirty(next.draft, next.base)) removeDraft(identity);
    else writeDraft(identity, { ...next, conflicts });
  }
}
