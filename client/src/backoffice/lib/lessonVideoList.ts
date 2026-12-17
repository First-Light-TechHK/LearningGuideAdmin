export type LessonVideoSegment = {
  id: string;
  assetId: string;
  durationSeconds: number | null;
  originalName?: string | null;
};

export type LessonVideoListState = {
  segments: LessonVideoSegment[];
  videoRevision: string;
};

type SegmentRequest = { id?: string; assetId: string };

export function attachLessonVideo(
  current: Array<{ id: string; assetId: string }>,
  assetId: string,
  position: { replaceId?: string; beforeId?: string } = {},
): SegmentRequest[] {
  const parts: SegmentRequest[] = current.map(({ id, assetId }) => ({ id, assetId }));
  if (position.replaceId) {
    const index = parts.findIndex((part) => part.id === position.replaceId);
    if (index < 0) throw new Error('The video segment was removed.');
    parts[index] = { id: position.replaceId, assetId };
  } else {
    const index = position.beforeId ? parts.findIndex((part) => part.id === position.beforeId) : -1;
    parts.splice(index < 0 ? parts.length : index, 0, { assetId });
  }
  return parts;
}
