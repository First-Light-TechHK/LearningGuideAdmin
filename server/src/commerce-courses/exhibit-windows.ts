/** One lesson and language at a time. Bounds use local playback seconds, [start, end). */
type Trigger = {
  segment?: string | null;
  exhibit?: string | null;
  start?: number | null;
  end?: number | null;
  duration?: number | null;
  // Historical point-only configurations could have nearby or simultaneous triggers.
  legacy: boolean;
  oldEditor?: boolean;
};

export function exhibitWindowIssues(triggers: Trigger[], draft = false) {
  const issues: Array<{
    index: number;
    field: 'timeSeconds' | 'endTimeSeconds';
    code: 'INVALID_TRIGGER_WINDOW' | 'TRIGGER_END_WITHOUT_START' | 'OVERLAPPING_TRIGGER_WINDOWS';
    message: string;
  }> = [];
  const windows: Array<Trigger & { start: number; end: number }> = [];
  for (const [index, trigger] of triggers.entries()) {
    const { start, end, duration, exhibit, segment, legacy } = trigger;
    if (start == null) {
      if (end != null) issues.push({
        index, field: 'endTimeSeconds', code: 'TRIGGER_END_WITHOUT_START',
        message: 'Enter a start time before the end time.',
      });
      continue;
    }
    if (!Number.isSafeInteger(start) || start < 0 || (duration != null && start >= duration)) {
      // Old editors saved incomplete drafts. Always recheck their bounds before publication.
      if (!draft || !trigger.oldEditor) issues.push({
        index, field: 'timeSeconds', code: 'INVALID_TRIGGER_WINDOW',
        message: 'Start must be within the video and before it ends.',
      });
      continue;
    }
    const until = end ?? Math.min(start + 15, duration ?? Infinity);
    if (!Number.isSafeInteger(until) || until <= start || (duration != null && until > duration)) {
      issues.push({
        index, field: 'endTimeSeconds', code: 'INVALID_TRIGGER_WINDOW',
        message: 'The end must follow the start and stay within the video.',
      });
      continue;
    }
    if (!exhibit) continue;
    if (windows.some(w => w.segment === segment && (!legacy || !w.legacy) &&
        w.exhibit !== exhibit && start < w.end && w.start < until)) {
      issues.push({
        index, field: 'timeSeconds', code: 'OVERLAPPING_TRIGGER_WINDOWS',
        message: 'Different exhibits cannot have overlapping trigger windows.',
      });
    }
    windows.push({ ...trigger, start, end: until });
  }
  return issues;
}
