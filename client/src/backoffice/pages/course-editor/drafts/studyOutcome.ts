import type { ApiResult } from '../../../lib/api';
import { sameValue } from './merge';
import { needsRowIds } from './studyReadback';
import { settleStudy, type StudySave, type StudyResult } from './studySave';

export function nextStudyCommand(candidate: StudySave, previous?: StudySave, pendingRows?: StudySave | null) {
  // New database row IDs must be recovered before accepting a later edit.
  if (pendingRows) return pendingRows;
  if (!Object.keys(candidate.body.patch).length) return null;
  return previous && previous.courseId === candidate.courseId && previous.lessonId === candidate.lessonId
    && previous.body.language === candidate.body.language && previous.revision === candidate.revision
    && previous.body.expectedVersion === candidate.body.expectedVersion
    && sameValue(previous.body.patch, candidate.body.patch) ? previous : candidate;
}

export function studyOutcome(command: StudySave, revision: number, response: ApiResult<StudyResult>) {
  if (response.success) {
    const kind = settleStudy(command, revision, response.data);
    if (kind === 'apply' || kind === 'confirm') return { kind, receipt: response.data } as const;
    if (kind === 'ignore') return { kind } as const;
    return { kind: 'unconfirmed', awaitRows: needsRowIds(command) } as const;
  }
  if (response.status === 412 && response.code === 'COURSE_STALE') {
    const latest = response.details?.revision;
    if (typeof latest === 'number') {
      const kind = settleStudy(command, revision, { stale: latest });
      if (kind === 'refresh' || kind === 'recheck') return { kind, latest } as const;
    }
    return { kind: 'ignore' } as const;
  }
  if (!response.status || response.status >= 500)
    return { kind: 'unconfirmed', awaitRows: needsRowIds(command) } as const;
  return { kind: 'rejected', failure: response } as const;
}
