import { boRequest, type ApiFailure } from '../../lib/api';
import { courseErrorText, isStale } from '../../lib/courseErrors';
import { uploadFileWithProgress } from '../../lib/upload';

type UploadResult = { id: string; kind?: string; originalName?: string };

export type ExhibitUploadState = {
  index: number;
  total: number;
  fileName: string;
  pct: number;
} | null;

// Bind the entire batch to the lesson selected when the user dropped the files.
// Keep a single upload in flight and retain successes if another item fails.
export async function uploadExhibits(
  courseId: string, lessonId: string, list: readonly File[], locale: string,
  progress: (state: ExhibitUploadState) => void,
) {
  const failures: string[] = [];
  let singleFailure: ApiFailure | null = null;
  let hasStale = false;
  let uploadedCount = 0;
  for (let index = 0; index < list.length; index++) {
    const file = list[index];
    progress({ index: index + 1, total: list.length, fileName: file.name, pct: 0 });
    const uploaded = await uploadFileWithProgress<UploadResult>(
      `/api/backoffice/courses/${courseId}/media`,
      file,
      (pct) => progress({ index: index + 1, total: list.length, fileName: file.name, pct }),
    );
    if (!uploaded.success) {
      failures.push(`${file.name}（${uploaded.errorMessage ?? uploaded.error}）`);
      continue;
    }
    const type =
      uploaded.data.kind === 'VIDEO' ? 'VIDEO' : uploaded.data.kind === 'MODEL3D' ? 'MODEL3D' : 'IMAGE';
    const created = await boRequest(`/api/backoffice/courses/${courseId}/lessons/${lessonId}/exhibits`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        type,
        mediaAssetId: uploaded.data.id,
        ...(type === 'IMAGE' ? { thumbnailAssetId: uploaded.data.id } : {}),
        localized: {},
      }),
    });
    if (!created.success) {
      if (list.length === 1) singleFailure = created;
      // A later, unrelated error must not hide an earlier revision conflict.
      hasStale ||= isStale(created);
      failures.push(`${file.name}（${courseErrorText(locale, created)}）`);
      continue;
    }
    uploadedCount += 1;
  }
  return { uploadedCount, failures, singleFailure, hasStale };
}
