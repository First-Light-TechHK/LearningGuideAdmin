import { useEffect, useRef, useState } from 'react';
import { UploadProgress } from '../../components/UploadProgress';
import { boRequest } from '../../lib/api';
import { courseErrorText } from '../../lib/courseErrors';
import { attachLessonVideo, type LessonVideoListState, type LessonVideoSegment } from '../../lib/lessonVideoList';
import { formatBytes, uploadMediaInChunks } from '../../lib/upload';
import { L, buttonStyle, dangerBtn, fmtDuration } from './shared-utils';

type Upload = {
  id: string;
  file: File;
  phase: 'queued' | 'uploading' | 'saving' | 'failed' | 'cancelled' | 'done';
  pct: number;
  error?: string;
  assetId?: string;
  segmentId?: string;
  replaceId?: string;
};

export function LessonVideoList({ courseId, lessonId, language, locale, disabled, maxBytes, onChange, onReload }: {
  courseId: string;
  lessonId: string;
  language: string;
  locale: string;
  disabled: boolean;
  maxBytes?: number;
  onChange: (segments: LessonVideoSegment[]) => void;
  onReload: () => Promise<void>;
}) {
  const endpoint = `/api/backoffice/courses/${courseId}/lessons/${lessonId}/video-segments`;
  const accept = 'video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm';
  const [state, setState] = useState<LessonVideoListState | null>(null);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const list = useRef<LessonVideoListState | null>(null);
  const jobs = useRef<Upload[]>([]);
  const active = useRef<AbortController | null>(null);
  const handling = useRef(false);
  const mounted = useRef(true);

  function update(next: LessonVideoListState) {
    list.current = next;
    setState(next);
    onChange(next.segments);
  }

  async function load(signal?: AbortSignal) {
    const result = await boRequest<LessonVideoListState>(`${endpoint}?language=${encodeURIComponent(language)}`, { signal });
    if (!mounted.current || signal?.aborted) return;
    if (result.success) {
      update(result.data);
      setError('');
    } else setError(courseErrorText(locale, result));
  }

  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    void load(controller.signal);
    return () => {
      mounted.current = false;
      controller.abort();
      active.current?.abort();
    };
    // This component is keyed by course, lesson and language.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [endpoint, language]);

  function setJobs(next: Upload[]) {
    jobs.current = next;
    if (mounted.current) setUploads(next);
  }

  function mark(id: string, changes: Partial<Upload>) {
    setJobs(jobs.current.map((row) => row.id === id ? { ...row, ...changes } : row));
  }

  async function persist(segments: Array<{ id?: string; assetId: string }>) {
    const current = list.current;
    if (!current) throw new Error(L(locale, '视频列表尚未载入。', 'The video list has not loaded.'));
    const result = await boRequest<LessonVideoListState>(endpoint, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ language, expectedVideoRevision: current.videoRevision, segments }),
    });
    if (!result.success) {
      if (result.status === 409) await load();
      throw new Error(courseErrorText(locale, result));
    }
    if (mounted.current) update(result.data);
    return result.data;
  }

  async function run(targets: string[]) {
    if (handling.current) return;
    handling.current = true;
    setWorking(true);
    let saved = false;
    try {
      for (const id of targets) {
        if (!mounted.current) break;
        const row = jobs.current.find((entry) => entry.id === id);
        if (!row || row.phase !== 'queued') continue;
        try {
          if (maxBytes && row.file.size > maxBytes) {
            throw new Error(L(locale, `视频超过单文件上限 ${formatBytes(maxBytes)}。`, `Video exceeds the ${formatBytes(maxBytes)} per-file limit.`));
          }
          let assetId = row.assetId;
          if (!assetId) {
            mark(id, { phase: 'uploading' });
            const controller = new AbortController();
            active.current = controller;
            const response = await uploadMediaInChunks<{ id: string }>({
              courseId, file: row.file,
              callbacks: {
                signal: controller.signal,
                onProgress: ({ pct }) => mark(id, { pct }),
                onProcessing: () => mark(id, { pct: 100 }),
              },
            });
            active.current = null;
            if (!mounted.current) break;
            if (!response.success) {
              if (response.cancelled) { mark(id, { phase: 'cancelled' }); continue; }
              throw new Error(response.errorMessage || response.error);
            }
            assetId = response.data.id;
          }
          mark(id, { phase: 'saving', assetId, pct: 100 });
          const prior = list.current?.segments ?? [];
          const beforeId = jobs.current.slice(jobs.current.findIndex((entry) => entry.id === id) + 1)
            .find((entry) => entry.phase === 'done' && !entry.replaceId && entry.segmentId)?.segmentId;
          const updated = await persist(attachLessonVideo(prior, assetId, { beforeId, replaceId: row.replaceId }));
          const previousIds = new Set(prior.map((segment) => segment.id));
          const segmentId = row.replaceId ?? updated.segments.find((segment) => !previousIds.has(segment.id))?.id;
          mark(id, { phase: 'done', segmentId });
          saved = true;
        } catch (failure) {
          mark(id, { phase: 'failed', error: failure instanceof Error ? failure.message : String(failure) });
        }
      }
      if (saved && mounted.current) await onReload();
    } finally {
      handling.current = false;
      if (mounted.current) setWorking(false);
    }
  }

  function add(files: FileList | null, replaceId?: string) {
    if (!files?.length || handling.current) return;
    const items: Upload[] = Array.from(files, (file) => ({ id: crypto.randomUUID(), file, phase: 'queued', pct: 0, replaceId }));
    setJobs([...jobs.current, ...items]);
    void run(items.map(({ id }) => id));
  }

  async function modify(segments: LessonVideoSegment[]) {
    if (handling.current) return;
    handling.current = true;
    setWorking(true);
    setError('');
    try {
      await persist(segments.map(({ id, assetId }) => ({ id, assetId })));
      await onReload();
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      handling.current = false;
      if (mounted.current) setWorking(false);
    }
  }

  function move(from: number, to: number) {
    if (!state) return;
    const ordered = [...state.segments];
    const [segment] = ordered.splice(from, 1);
    ordered.splice(to, 0, segment);
    void modify(ordered);
  }

  const locked = disabled || working || !state;
  // Keep visually hidden inputs inside the lesson's scroll panel.
  const fileLabelStyle = { ...buttonStyle, position: 'relative' as const, opacity: locked ? 0.6 : 1 };
  const segments = state?.segments ?? [];
  return (
    <section data-testid="lesson-video-list" aria-label={L(locale, '课时视频', 'Lesson videos')}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <strong>{L(locale, '课时视频', 'Lesson videos')}</strong>
        <label data-testid="video-upload-trigger" tabIndex={0} onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            event.currentTarget.querySelector<HTMLInputElement>('input')?.click();
          }
        }} style={fileLabelStyle}>
          {L(locale, '添加视频', 'Add videos')}
          <input data-testid="add-lesson-videos" aria-label={L(locale, '添加视频', 'Add videos')} style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }} type="file" accept={accept} multiple disabled={locked} onChange={(event) => { add(event.currentTarget.files); event.currentTarget.value = ''; }} />
        </label>
      </div>
      {error && <p role="alert">{error} <button type="button" style={buttonStyle} onClick={() => void load()}>{L(locale, '刷新列表', 'Refresh list')}</button></p>}
      {state && !segments.length && <p>{L(locale, '尚未上传视频。', 'No videos yet.')}</p>}
      <ol style={{ margin: '8px 0', padding: 0, listStyle: 'none' }}>
        {segments.map((segment, index) => <li key={segment.id} data-testid="lesson-video-row" style={{ border: '1px solid #d9e0ea', borderRadius: 8, padding: 10, marginTop: 8 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span><strong>{index + 1}. {segment.originalName ?? L(locale, '视频文件', 'Video file')}</strong> · {fmtDuration(segment.durationSeconds)}</span>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button type="button" style={buttonStyle} onClick={() => setPreview((value) => value === segment.id ? null : segment.id)}>{preview === segment.id ? L(locale, '收起预览', 'Hide preview') : L(locale, '预览', 'Preview')}</button>
              <button type="button" style={buttonStyle} disabled={locked || index === 0} onClick={() => move(index, index - 1)}>{L(locale, '上移', 'Move up')}</button>
              <button type="button" style={buttonStyle} disabled={locked || index === segments.length - 1} onClick={() => move(index, index + 1)}>{L(locale, '下移', 'Move down')}</button>
              <label style={fileLabelStyle}>{L(locale, '替换', 'Replace')}<input aria-label={L(locale, '替换视频', 'Replace video')} type="file" accept={accept} disabled={locked} style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }} onChange={(event) => { add(event.currentTarget.files, segment.id); event.currentTarget.value = ''; }} /></label>
              <button type="button" style={dangerBtn} disabled={locked} onClick={() => void modify(segments.filter((entry) => entry.id !== segment.id))}>{L(locale, '删除', 'Remove')}</button>
            </div>
          </div>
          {preview === segment.id && <video controls preload="metadata" src={`/api/backoffice/courses/${courseId}/media/${segment.assetId}`} style={{ width: '100%', maxHeight: 320, marginTop: 8 }} />}
        </li>)}
      </ol>
      <p style={{ fontSize: 12, color: '#5A6577' }}>
        {L(locale, 'MP4 / MOV / WebM。', 'MP4 / MOV / WebM.')} {maxBytes ? L(locale, `每个文件最大 ${formatBytes(maxBytes)}。`, `Up to ${formatBytes(maxBytes)} per file.`) : null}
        {segments.length > 0 && L(locale, `课时时长 ${fmtDuration(segments.some((item) => item.durationSeconds === null) ? null : segments.reduce((sum, item) => sum + (item.durationSeconds ?? 0), 0))}。`, ` Lesson duration ${fmtDuration(segments.some((item) => item.durationSeconds === null) ? null : segments.reduce((sum, item) => sum + (item.durationSeconds ?? 0), 0))}.`)}
      </p>
      {uploads.filter((row) => row.phase !== 'done').map((row) => <div key={row.id} data-testid="lesson-video-upload">
        <UploadProgress tone={row.phase === 'failed' ? 'error' : row.phase === 'cancelled' ? 'muted' : 'active'}
          title={row.file.name} pct={row.pct} detail={row.error ?? (row.phase === 'saving' ? L(locale, '正在保存到课时…', 'Saving to lesson…') : row.phase === 'cancelled' ? L(locale, '已取消', 'Cancelled') : undefined)}
          onCancel={row.phase === 'uploading' ? () => active.current?.abort() : row.phase === 'queued' ? () => mark(row.id, { phase: 'cancelled' }) : undefined}
          cancelLabel={L(locale, '取消上传', 'Cancel upload')} />
        {(row.phase === 'failed' || row.phase === 'cancelled') && <button type="button" style={buttonStyle} disabled={locked} onClick={() => { mark(row.id, { phase: 'queued', pct: 0, error: undefined }); void run([row.id]); }}>{L(locale, '重试', 'Retry')}</button>}
      </div>)}
    </section>
  );
}
