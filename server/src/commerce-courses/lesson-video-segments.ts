import { exhibitWindowIssues } from './exhibit-windows';
import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';

export interface LessonVideoSegment {
  id: string;
  assetId: string;
  durationSeconds: number | null;
}

interface LessonVideoLocalization {
  videoAssetId?: string | null;
  videoDurationSeconds?: number | null;
  videoSegments?: readonly LessonVideoSegment[];
}

interface VideoReference {
  segmentId?: string | null;
  timeSeconds: number | null;
  endTimeSeconds?: number | null;
}

export function readLessonVideoSegments(
  lessonId: string,
  language: string,
  localization?: LessonVideoLocalization | null,
): readonly LessonVideoSegment[] {
  if (localization?.videoSegments?.length) return localization.videoSegments;
  if (!localization?.videoAssetId) return [];
  return [{
    id: `legacy:${lessonId}:${language}`,
    assetId: localization.videoAssetId,
    durationSeconds: localization.videoDurationSeconds ?? null,
  }];
}

export function planLessonVideoSegments(
  current: readonly LessonVideoSegment[],
  segments: readonly LessonVideoSegment[],
  references: readonly VideoReference[],
) {
  const currentById = new Map(current.map((segment) => [segment.id, segment]));
  const next = new Map(segments.map((segment) => [segment.id, segment]));
  if (next.size !== segments.length) {
    throw new BadRequestException({
      code: 'DUPLICATE_VIDEO_SEGMENT',
      message: 'Duplicate video segment id.',
    });
  }

  const legacySegmentId = current[0]?.id ?? segments[0]?.id ?? null;
  for (const reference of references) {
    if (reference.segmentId && !currentById.has(reference.segmentId)) {
      throw new BadRequestException({
        code: 'VIDEO_SEGMENT_NOT_IN_LESSON',
        message: 'This video segment does not belong to the lesson and language.',
      });
    }
    const id = reference.segmentId ?? legacySegmentId;
    if (!id) continue;
    const segment = next.get(id);
    if (!segment) {
      throw new BadRequestException({
        code: 'VIDEO_SEGMENT_IN_USE',
        message: 'This video segment is referenced by a learning point or exhibit trigger.',
      });
    }
    const previous = currentById.get(id);
    const unchanged = previous?.assetId === segment.assetId &&
      previous.durationSeconds === segment.durationSeconds;
    if (!unchanged && reference.timeSeconds !== null &&
      (segment.durationSeconds === null || reference.timeSeconds > segment.durationSeconds ||
        ('endTimeSeconds' in reference && reference.timeSeconds >= segment.durationSeconds) ||
        (reference.endTimeSeconds != null && reference.endTimeSeconds > segment.durationSeconds))) {
      throw new BadRequestException({
        code: 'VIDEO_SEGMENT_TIME_OUT_OF_RANGE',
        message: 'A learning point or exhibit trigger exceeds the video segment duration.',
      });
    }
  }
  return { segments, legacySegmentId };
}

export function lessonVideoRevision(segments: readonly LessonVideoSegment[]): string {
  return createHash('sha256')
    .update(JSON.stringify(segments.map(({ id, assetId, durationSeconds }) => [id, assetId, durationSeconds])))
    .digest('hex');
}

export function parseVideoSegmentRequests(input: unknown): Array<{ id?: string; assetId: string }> {
  if (!Array.isArray(input)) {
    throw new BadRequestException({ code: 'INVALID_VIDEO_SEGMENTS', message: 'Provide a list of video segments.' });
  }
  return input.map((value: unknown) => {
    const row = value as { id?: unknown; assetId?: unknown } | null;
    if (!row || typeof row.assetId !== 'string' || !row.assetId.trim() ||
      (row.id !== undefined && (typeof row.id !== 'string' || !row.id.trim()))) {
      throw new BadRequestException({ code: 'INVALID_VIDEO_SEGMENTS', message: 'Invalid video segment identity or media asset.' });
    }
    return { assetId: row.assetId, ...(typeof row.id === 'string' ? { id: row.id } : {}) };
  });
}

/** Validate newly authored clip-local windows. Legacy windows are interpreted at read time. */
export function validateTriggerWindows(
  rows: readonly { unchangedDefault?: boolean; exhibitId: string | null; timeSeconds: number | null; endTimeSeconds?: number | null; videoSegmentId?: string | null }[],
  segments: readonly LessonVideoSegment[],
): void {
  const byId = new Map(segments.map(segment => [segment.id, segment]));
  const [issue] = exhibitWindowIssues(rows.map(row => {
    const clip = row.videoSegmentId ? byId.get(row.videoSegmentId) : segments[0];
    return {
      segment: clip?.id ?? row.videoSegmentId, duration: clip?.durationSeconds,
      exhibit: row.exhibitId, start: row.timeSeconds, end: row.endTimeSeconds,
      legacy: row.unchangedDefault === true,
      oldEditor: !('endTimeSeconds' in row),
    };
  }), true);
  if (issue) throw new BadRequestException({
    code: issue.code, message: issue.message, details: { row: issue.index + 1, field: issue.field },
  });
}

export function validateVideoReference(
  segments: readonly LessonVideoSegment[],
  reference: { videoSegmentId?: string | null; timeSeconds: number | null },
): void {
  if (!reference.videoSegmentId && segments.length < 2) return;
  const segment = segments.find((item) => item.id === reference.videoSegmentId);
  if (!segment) {
    throw new BadRequestException({
      code: 'VIDEO_SEGMENT_NOT_IN_LESSON',
      message: 'Choose a video segment from this lesson and language.',
    });
  }
  if (reference.timeSeconds !== null &&
    (segment.durationSeconds === null || reference.timeSeconds > segment.durationSeconds)) {
    throw new BadRequestException({
      code: 'VIDEO_SEGMENT_TIME_OUT_OF_RANGE',
      message: 'The time exceeds the video segment duration.',
    });
  }
}


export function lessonVideoDuration(
  lessonId: string,
  language: string,
  localization?: LessonVideoLocalization | null,
): number | null {
  if (!localization?.videoSegments?.length) return localization?.videoDurationSeconds ?? null;
  const segments = readLessonVideoSegments(lessonId, language, localization);
  if (!segments.length || segments.some((segment) => !segment.durationSeconds)) return null;
  return segments.reduce((sum, segment) => sum + (segment.durationSeconds ?? 0), 0);
}
