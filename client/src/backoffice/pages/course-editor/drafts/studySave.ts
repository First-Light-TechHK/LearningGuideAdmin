import { readingsBody, triggersBody, videoPointsBody } from '../../../lib/courseRequests';
import { fmtTimeInput } from '../shared-utils';
import { mergeLessonDraft, SHARED_LESSON_DRAFT_KEYS, type LessonDraft } from './lessonDraft';
import { dirtyFields, sameValue } from './merge';

export type StudyField = keyof LessonDraft;
const shared = new Set<StudyField>(SHARED_LESSON_DRAFT_KEYS);
export type StudySnapshot = { draft: LessonDraft; base: LessonDraft; conflicts?: readonly string[] };

// Repeated refreshes cannot resolve an overlap. Reading lists merge by row and
// field first so independent insertions and edits do not conflict.
export function refreshStudy(state: StudySnapshot, remote: LessonDraft) {
  let readingOverlap = false;
  const draft = mergeLessonDraft(state.draft, state.base, remote, () => {
    readingOverlap = true;
  });
  // The general list merger shows remote edits to locally deleted rows. Here
  // the remote list is already shown separately in the conflict UI. Preserve
  // the deletion on the local side until the author explicitly picks a side.
  if (readingOverlap) {
    const removed = new Set(state.base.readingRows.map((row) => row.id).filter(Boolean));
    for (const row of state.draft.readingRows) removed.delete(row.id);
    draft.readingRows = draft.readingRows.filter((row) => !removed.has(row.id));
  }
  const conflicts = (dirtyFields(draft, remote) as StudyField[]).filter(
    (key) =>
      state.conflicts?.includes(key) ||
      (key === 'readingRows' ? readingOverlap : !sameValue(state.base[key], remote[key])),
  );
  return { draft, conflicts };
}

export function resolveStudy(
  state: StudySnapshot,
  revision: number,
  expected: number,
  key: StudyField,
  choice: 'local' | 'remote',
) {
  if (revision !== expected || !state.conflicts?.includes(key) || !['local', 'remote'].includes(choice))
    return null;
  return {
    draft: choice === 'local' ? state.draft : { ...state.draft, [key]: state.base[key] },
    conflicts: state.conflicts.filter((item) => item !== key) as StudyField[],
  };
}

type StudyTarget = {
  courseId: string;
  lessonId: string;
  language: string;
  revision: number;
  readingVersion?: string;
  hasText: boolean;
  hasVideo: boolean;
  defaultSegment?: string;
};

export function startStudySave(target: StudyTarget, state: StudySnapshot, requestId: string) {
  const { draft, base } = state;
  const { courseId, lessonId, language, revision, readingVersion, defaultSegment } = target;
  const fields = dirtyFields(draft, base);
  const send = (key: StudyField) => fields.includes(key);
  const segment = <T extends { videoSegmentId?: string }>(row: T) =>
    defaultSegment && !row.videoSegmentId ? { ...row, videoSegmentId: defaultSegment } : row;
  const patch = {
    ...(send('titleEn') && { titleEn: draft.titleEn }),
    ...(send('titleZh') && { titleZh: draft.titleZh }),
    ...(send('descEn') && { descEn: draft.descEn }),
    ...(send('descZh') && { descZh: draft.descZh }),
    ...(target.hasText && send('textHtml') && { textHtml: draft.textHtml }),
    ...(target.hasVideo &&
      send('videoLps') && { points: videoPointsBody(language, draft.videoLps.map(segment)).points }),
    ...(target.hasVideo &&
      send('triggerRows') && { triggers: triggersBody(language, draft.triggerRows.map(segment)).triggers }),
    ...(fields.includes('readingRows') && readingsBody(draft.readingRows)),
  };
  return structuredClone({
    courseId,
    lessonId,
    revision,
    sent: draft,
    body: { requestId, language, patch, ...(patch.readings && { expectedVersion: readingVersion }) },
  });
}

export type StudySave = ReturnType<typeof startStudySave>;
export type StudyResult = {
  revision: number;
  requestId: string;
  readingVersion?: string;
  accepted: StudySave['body']['patch'];
};

export function acceptedDraft({ accepted }: StudyResult): Partial<LessonDraft> {
  const { points, triggers, readings, ...strings } = accepted;
  return {
    ...strings,
    ...(points && {
      videoLps: points.map((row) => ({
        id: row.id,
        code: row.code,
        title: row.title,
        ...(row.videoSegmentId && { videoSegmentId: row.videoSegmentId }),
        timeText: fmtTimeInput(Number.isInteger(row.timeSeconds) ? Number(row.timeSeconds) : null),
      })),
    }),
    ...(triggers && {
      triggerRows: triggers.map((row) => ({
        exhibitId: row.exhibitId ?? '',
        ...(row.videoSegmentId && { videoSegmentId: row.videoSegmentId }),
        timeText: fmtTimeInput(Number.isInteger(row.timeSeconds) ? Number(row.timeSeconds) : null),
        endTimeText: fmtTimeInput(Number.isInteger(row.endTimeSeconds) ? Number(row.endTimeSeconds) : null),
      })),
    }),
    ...(readings && {
      readingRows: readings.map((row) => ({
        id: row.id,
        type: row.type,
        title: row.title,
        author: row.author,
        whyRecommended: row.whyRecommended,
      })),
    }),
  };
}

function alignRows<T extends { id?: string; clientId?: string; code?: string }>(
  current: T[],
  sent: T[],
  saved: T[],
) {
  return current.map((row) => {
    const index = sent.findIndex((old) =>
      row.id ? row.id === old.id : row.clientId && row.clientId === old.clientId,
    );
    if (index < 0 || !saved[index]) return row;
    if (sameValue(sent[index], row)) return saved[index];
    const { clientId: _clientId, ...edited } = row;
    return { ...edited, id: saved[index].id, ...(saved[index].code && { code: saved[index].code }) };
  });
}

// An acknowledgement updates the baseline. Only fields still equal to what
// was sent adopt server normalisation. New rows follow clientId, never position.
export function acknowledgeStudy(
  state: StudySnapshot,
  sent: LessonDraft,
  accepted: Partial<LessonDraft>,
  sharedOnly: boolean,
  stored = false,
) {
  const base = { ...state.base };
  const draft = { ...state.draft };
  for (const key of Object.keys(accepted) as StudyField[]) {
    if (sharedOnly && !shared.has(key)) continue;
    Object.assign(base, { [key]: accepted[key] });
    if (sameValue(draft[key], sent[key]) || (stored && sharedOnly && sameValue(draft[key], state.base[key]))) {
      Object.assign(draft, { [key]: accepted[key] });
    } else if (key === 'readingRows' && accepted.readingRows) {
      draft.readingRows = alignRows(draft.readingRows, sent.readingRows, accepted.readingRows);
    } else if (key === 'videoLps' && accepted.videoLps) {
      draft.videoLps = alignRows(draft.videoLps, sent.videoLps, accepted.videoLps);
    }
  }
  return { base, draft };
}

export function settleStudy(command: StudySave, revision: number, result: StudyResult | { stale: number }) {
  if ('stale' in result) {
    if (!Number.isSafeInteger(result.stale) || result.stale < 0) return 'ignore';
    if (result.stale > revision) return 'refresh';
    if (result.stale < revision && revision === command.revision) return 'recheck';
    return 'ignore';
  }
  if (result.requestId !== command.body.requestId || result.revision !== command.revision + 1) return 'invalid';
  if (result.revision === revision) return 'confirm';
  return result.revision < revision ? 'ignore' : 'apply';
}
