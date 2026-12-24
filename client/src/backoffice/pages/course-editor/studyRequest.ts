import { boRequest, type ApiResult } from '../../lib/api';
import { readDraft, removeDraft, writeDraft, type DraftIdentity } from '../../lib/editorDraftStore';
import { parseLessonDraft, SHARED_LESSON_DRAFT_KEYS, type LessonDraft } from './drafts/lessonDraft';
import { isDirty } from './drafts/merge';
import { acknowledgeStudy, type StudyResult, type StudySave } from './drafts/studySave';

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function matchesRows(
  value: unknown,
  sent: { id?: string }[],
  valid: (row: Record<string, unknown>) => boolean,
): boolean {
  if (!Array.isArray(value) || value.length !== sent.length) return false;
  const ids = new Set<string>();
  return value.every((row, index) => {
    if (!record(row) || !identifier(row.id) || ids.has(row.id) ||
        (sent[index].id !== undefined && sent[index].id !== row.id) || !valid(row)) return false;
    ids.add(row.id);
    return true;
  });
}

function timedRow(row: Record<string, unknown>): boolean {
  return (row.videoSegmentId === undefined || identifier(row.videoSegmentId)) &&
    (row.timeSeconds === null || (typeof row.timeSeconds === 'number' &&
      Number.isSafeInteger(row.timeSeconds) && row.timeSeconds >= 0));
}

function validStudyReceipt(command: StudySave, value: unknown): value is StudyResult {
  if (!record(value) || value.requestId !== command.body.requestId ||
      value.revision !== command.revision + 1 || !record(value.accepted)) return false;
  const { patch } = command.body;
  const { accepted, readingVersion } = value;
  const fields = Object.keys(patch);
  if (Object.keys(accepted).length !== fields.length || fields.some(key => !Object.hasOwn(accepted, key))) return false;
  if ((patch.readings || readingVersion !== undefined) && !identifier(readingVersion)) return false;
  if (patch.points && !matchesRows(accepted.points, patch.points, row =>
    identifier(row.code) && typeof row.title === 'string' && timedRow(row))) return false;
  if (patch.readings && !matchesRows(accepted.readings, patch.readings, row =>
    identifier(row.type) && typeof row.title === 'string' &&
    typeof row.author === 'string' && typeof row.whyRecommended === 'string')) return false;
  if (patch.triggers && (!Array.isArray(accepted.triggers) ||
      accepted.triggers.length !== patch.triggers.length ||
      !accepted.triggers.every(row => record(row) &&
        (row.exhibitId === null || identifier(row.exhibitId)) && timedRow(row)))) return false;
  return fields.every(key =>
    key === 'points' || key === 'readings' || key === 'triggers' || typeof accepted[key] === 'string');
}

export async function submitStudy(command: StudySave): Promise<ApiResult<StudyResult>> {
  const { courseId, lessonId, revision, body } = command;
  const result = await boRequest<unknown>(`/api/backoffice/courses/${courseId}/lessons/${lessonId}/study`, {
    method: 'PUT',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', 'If-Match': `"r${revision}"` },
  });
  if (result.success && validStudyReceipt(command, result.data)) {
    return { ...result, data: result.data };
  }
  if (!result.success && (result.status === undefined || result.status < 200 || result.status >= 300)) return result;
  // A successful HTTP status without a usable receipt does not establish whether
  // the command committed. Retry its exact ID and payload to recover row IDs.
  return { success: false, data: null, error: 'INTERNAL_ERROR', code: 'INVALID_RESPONSE' };
}

export function syncStudyDrafts(command: StudySave, languages: string[], patch: Partial<LessonDraft>) {
  const { courseId, lessonId, body, sent } = command;
  for (const language of languages) {
    const identity: DraftIdentity = { courseId, step: 'study', lessonId, language };
    const stored = readDraft(identity, parseLessonDraft);
    if (!stored) continue;
    const next = acknowledgeStudy(stored, sent, patch, language !== body.language, true);
    const conflicts = stored.conflicts?.filter(
      (key) =>
        !Object.hasOwn(patch, key) ||
        (language !== body.language && !SHARED_LESSON_DRAFT_KEYS.some((field) => field === key)),
    );
    if (!isDirty(next.draft, next.base)) removeDraft(identity);
    else writeDraft(identity, { ...next, conflicts });
  }
}

// A shared field has a single resolution across the lesson's language drafts.
// Language-specific conflicts and edits remain owned by their respective tabs.
export function syncSharedChoice(
  target: DraftIdentity,
  languages: string[],
  field: keyof LessonDraft,
  draft: LessonDraft,
  base: LessonDraft,
) {
  for (const language of languages) {
    if (language === target.language) continue;
    const identity = { ...target, language };
    const stored = readDraft(identity, parseLessonDraft);
    if (!stored) continue;
    const next = {
      base: { ...stored.base, [field]: base[field] },
      draft: { ...stored.draft, [field]: draft[field] },
      conflicts: stored.conflicts?.filter((key) => key !== field),
    };
    if (isDirty(next.draft, next.base)) writeDraft(identity, next);
    else removeDraft(identity);
  }
}
