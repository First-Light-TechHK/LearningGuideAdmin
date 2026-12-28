import { courseText } from '../../lib/i18n/courseText';
import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { UploadProgress } from '../../components/UploadProgress';
import { boRequest } from '../../lib/api';
import { lessonVideoFailure } from './lessonVideoFailure';
import { attachLessonVideo, type LessonVideoListState, type LessonVideoSegment } from '../../lib/lessonVideoList';
import { cancelMediaUpload, formatBytes, uploadMediaInChunks } from '../../lib/upload';
import { buttonStyle, dangerBtn, fmtDuration, languageLabel } from './shared-utils';

type Upload = {
  id: string;
  file: File;
  phase: 'queued' | 'uploading' | 'processing' | 'saving' | 'failed' | 'cancelled' | 'done';
  pct: number;
  error?: string;
  resumeSessionId?: string;
  cancelSessionId?: string;
  checkingCancel?: boolean;
  assetId?: string;
  originalAssetId?: string;
  refreshBeforeRetry?: boolean;
  segmentId?: string;
  replaceId?: string;
};

// One volatile queue per lesson and language within this editor only.
// No browser storage, file serialization or automatic upload on return.
function createQueue() {
  let rows: Upload[] = [];
  const listeners = new Set<() => void>();
  return {
    get current() { return rows; },
    read: () => rows,
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
    replace(next: Upload[]) {
      // Keep completed positions only while an earlier item can be retried.
      rows = next.every(row => row.phase === 'done') ? [] : next;
      listeners.forEach(notify => notify());
    },
  };
}

type Queue = ReturnType<typeof createQueue>;
const UploadScope = createContext<((identity: string) => Queue) | null>(null);

export function VideoUploadScope({ children }: { children: ReactNode }) {
  const [lookup] = useState(() => {
    const queues = new Map<string, Queue>();
    return (key: string) => {
      const existing = queues.get(key);
      if (existing) return existing;
      const queue = createQueue();
      queues.set(key, queue);
      return queue;
    };
  });
  return <UploadScope.Provider value={lookup}>{children}</UploadScope.Provider>;
}

type VideoWrite = { acknowledge: (revision: number) => void; finish: (refreshed: boolean) => void };

export function LessonVideoList({ courseId, lessonId, lessonCode, language, locale, disabled, maxBytes, onChange, onReload, beginWrite, courseRevision }: {
  courseId: string;
  lessonId: string;
  lessonCode: string;
  language: string;
  locale: string;
  disabled: boolean;
  maxBytes?: number;
  onChange: (segments: LessonVideoSegment[]) => void;
  onReload: () => Promise<boolean>;
  beginWrite?: () => VideoWrite;
  courseRevision?: number;
}) {
  const endpoint = `/api/backoffice/courses/${courseId}/lessons/${lessonId}/video-segments`;
  const target = { lesson: lessonCode, language: languageLabel(locale, language) };
  const accept = 'video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm';
  const [state, setState] = useState<LessonVideoListState | null>(null);
  const lookup = useContext(UploadScope);
  const [jobs] = useState(() => lookup?.(JSON.stringify([courseId, lessonId, language])) ?? createQueue());
  const uploads = useSyncExternalStore(jobs.subscribe, jobs.read);
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [refreshFailed, setRefreshFailed] = useState(false);
  // A successful page-level Reload also clears the local readback error.
  useEffect(() => { setRefreshFailed(false); }, [courseRevision]);
  const [working, setWorking] = useState(false);
  const list = useRef<LessonVideoListState | null>(null);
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
      return result.data;
    }
    setError(lessonVideoFailure(locale, 'load', target, result));
  }

  // A committed video must never be resubmitted because a later detail read failed.
  async function refreshCourse() {
    const refreshed = await onReload().catch(() => false);
    if (mounted.current) setRefreshFailed(!refreshed);
    return refreshed;
  }

  async function retryRefresh() {
    const write = beginWrite?.();
    const refreshed = await refreshCourse();
    write?.finish(refreshed);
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
    jobs.replace(next);
  }

  function mark(id: string, changes: Partial<Upload>) {
    setJobs(jobs.current.map((row) => row.id === id ? { ...row, ...changes } : row));
  }

  function trackCancellation(id: string, sessionId: string, confirmation: Promise<boolean>) {
    mark(id, { phase: 'cancelled', cancelSessionId: sessionId, checkingCancel: true });
    void confirmation.catch(() => false).then((confirmed) => {
      // A delayed DELETE must not replace the status of a new upload.
      if (jobs.current.find(row => row.id === id)?.cancelSessionId !== sessionId) return;
      mark(id, { cancelSessionId: confirmed ? undefined : sessionId, checkingCancel: false });
    });
  }

  async function persist(segments: Array<{ id?: string; assetId: string }>, write?: VideoWrite, jobId?: string) {
    const current = list.current;
    if (!current) throw new Error(courseText(locale, 'course.lessonVideo.videoListHasNotLoaded'));
    const result = await boRequest<LessonVideoListState & { courseId: string; revision: number }>(endpoint, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ language, expectedVideoRevision: current.videoRevision, segments }),
    });
    if (!result.success) {
      if (result.code === 'COURSE_STALE' && jobId) mark(jobId, { refreshBeforeRetry: true });
      else if (result.status === 409) await load();
      throw new Error(lessonVideoFailure(locale, 'bind', target, result));
    }
    if (write) {
      if (result.data.courseId !== courseId || !Number.isSafeInteger(result.data.revision)) {
        throw new Error(courseText(locale, 'course.lessonVideo.listChanged'));
      }
      write.acknowledge(result.data.revision);
    }
    if (mounted.current) update(result.data);
    return result.data;
  }

  async function run(targets: string[]) {
    if (handling.current) return;
    handling.current = true;
    setWorking(true);
    let saved = false;
    // Uploading bytes alone cannot change a lesson. Hold the editor guard
    // from the first binding attempt through the final course readback.
    let write: VideoWrite | undefined;
    let refreshed = false;
    try {
      for (const id of targets) {
        if (!mounted.current) break;
        const row = jobs.current.find((entry) => entry.id === id);
        if (!row || row.phase !== 'queued') continue;
        try {
          if (maxBytes && row.file.size > maxBytes) {
            throw new Error(courseText(locale, 'course.lessonVideo.videoFileTooLarge', { fileLimit: String(formatBytes(maxBytes)) }));
          }
          let assetId = row.assetId;
          if (assetId) {
            write ??= beginWrite?.();
            // A prior PUT may have committed before its response was lost.
            // Reconcile the same lesson and language before any second write.
            mark(id, { phase: 'saving' });
            if (row.refreshBeforeRetry) {
              const fresh = await onReload().catch(() => false);
              if (!mounted.current) break;
              if (!fresh) throw new Error(courseText(locale, 'course.lessonVideo.listChanged'));
            }
            const latest = await load();
            if (!mounted.current) break;
            if (!latest) throw new Error(courseText(locale, 'course.lessonVideo.videoListHasNotLoaded'));
            const linked = latest.segments.find((part) => part.assetId === assetId && (!row.replaceId || part.id === row.replaceId));
            if (linked) {
              mark(id, { phase: 'done', segmentId: linked.id });
              saved = true;
              continue;
            }
          } else {
            mark(id, { phase: 'uploading' });
            const controller = new AbortController();
            active.current = controller;
            const response = await uploadMediaInChunks<{ id: string }>({
              courseId, file: row.file, resumeSessionId: row.resumeSessionId,
              callbacks: {
                signal: controller.signal,
                onProgress: ({ pct }) => mark(id, { pct }),
                onProcessing: () => mark(id, { phase: 'processing' }),
              },
            });
            active.current = null;
            if (!response.success) {
              if (response.cancelled) {
                trackCancellation(id, response.sessionId, response.confirmation);
                continue;
              }
              mark(id, { resumeSessionId: response.resumeSessionId });
              throw new Error(lessonVideoFailure(locale, response.stage, target, response.failure));
            }
            assetId = response.data.id;
          }
          mark(id, { phase: 'saving', assetId, resumeSessionId: undefined });
          // A delayed completion can offer a retry in its own context only.
          if (!mounted.current) break;
          const prior = list.current?.segments ?? [];
          if (row.replaceId && prior.find((part) => part.id === row.replaceId)?.assetId !== row.originalAssetId) {
            throw new Error(courseText(locale, 'course.lessonVideo.listChanged'));
          }
          const beforeId = jobs.current.slice(jobs.current.findIndex((entry) => entry.id === id) + 1)
            .find((entry) => entry.phase === 'done' && !entry.replaceId && entry.segmentId)?.segmentId;
          write ??= beginWrite?.();
          const updated = await persist(attachLessonVideo(prior, assetId, { beforeId, replaceId: row.replaceId }), write, id);
          const previousIds = new Set(prior.map((segment) => segment.id));
          const segmentId = row.replaceId ?? updated.segments.find((segment) => !previousIds.has(segment.id))?.id;
          mark(id, { phase: 'done', segmentId });
          saved = true;
        } catch (failure) {
          mark(id, { phase: 'failed', error: failure instanceof Error ? failure.message : String(failure) });
        }
      }
      if (saved && mounted.current) refreshed = await refreshCourse();
    } finally {
      if (!mounted.current) {
        setJobs(jobs.current.map(row => {
          if (!targets.includes(row.id)) return row;
          if (row.phase === 'queued') return { ...row, phase: 'cancelled' };
          if (row.phase === 'saving') return {
            ...row, phase: 'failed', refreshBeforeRetry: true,
            error: courseText(locale, 'course.lessonVideo.reviewLink'),
          };
          return row;
        }));
      }
      write?.finish(refreshed && !jobs.current.some(row => row.assetId && row.phase === 'failed'));
      handling.current = false;
      if (mounted.current) setWorking(false);
    }
  }

  function add(files: FileList | null, replaceId?: string) {
    if (!files?.length || handling.current) return;
    const originalAssetId = list.current?.segments.find((part) => part.id === replaceId)?.assetId;
    const items: Upload[] = Array.from(files, (file) => ({ id: crypto.randomUUID(), file, phase: 'queued', pct: 0, replaceId, originalAssetId }));
    setJobs([...jobs.current, ...items]);
    void run(items.map(({ id }) => id));
  }

  async function modify(segments: LessonVideoSegment[]) {
    if (handling.current) return;
    handling.current = true;
    setWorking(true);
    setError('');
    const write = beginWrite?.();
    let refreshed = false;
    try {
      await persist(segments.map(({ id, assetId }) => ({ id, assetId })), write);
      if (mounted.current) refreshed = await refreshCourse();
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      write?.finish(refreshed);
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

  const locked = disabled || working || !state ||
    uploads.some(row => row.phase === 'uploading' || row.phase === 'processing' || row.phase === 'saving');
  // Keep visually hidden inputs inside the lesson's scroll panel.
  const fileLabelStyle = { ...buttonStyle, position: 'relative' as const, opacity: locked ? 0.6 : 1 };
  const segments = state?.segments ?? [];
  return (
    <section data-testid="lesson-video-list" aria-label={courseText(locale, 'course.lessonVideo.lessonVideos')}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <strong>{courseText(locale, 'course.lessonVideo.lessonVideos')}</strong>
        <label data-testid="video-upload-trigger" tabIndex={0} onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            event.currentTarget.querySelector<HTMLInputElement>('input')?.click();
          }
        }} style={fileLabelStyle}>
          {courseText(locale, 'course.lessonVideo.addVideos')}
          <input data-testid="add-lesson-videos" aria-label={courseText(locale, 'course.lessonVideo.addVideos')} style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }} type="file" accept={accept} multiple disabled={locked} onChange={(event) => { add(event.currentTarget.files); event.currentTarget.value = ''; }} />
        </label>
      </div>
      {refreshFailed && <p role="alert">
        {courseText(locale, 'course.lessonVideo.refreshFailed', { lesson: lessonCode, language: target.language })}{' '}
        <button type="button" style={buttonStyle} disabled={working} onClick={() => void retryRefresh()}>{courseText(locale, 'course.lessonVideo.refreshCourse')}</button>
      </p>}
      {error && <p role="alert">{error} <button type="button" style={buttonStyle} disabled={working} onClick={() => void load()}>{courseText(locale, 'course.lessonVideo.refreshList')}</button></p>}
      {state && !segments.length && <p>{courseText(locale, 'course.lessonVideo.noVideosYet')}</p>}
      <ol style={{ margin: '8px 0', padding: 0, listStyle: 'none' }}>
        {segments.map((segment, index) => <li key={segment.id} data-testid="lesson-video-row" style={{ border: '1px solid #d9e0ea', borderRadius: 8, padding: 10, marginTop: 8 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span><strong>{index + 1}. {segment.originalName ?? courseText(locale, 'course.lessonVideo.videoFile')}</strong> · {fmtDuration(segment.durationSeconds)}</span>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button type="button" style={buttonStyle} onClick={() => setPreview((value) => value === segment.id ? null : segment.id)}>{preview === segment.id ? courseText(locale, 'course.lessonVideo.hidePreview') : courseText(locale, 'course.lessonVideo.preview')}</button>
              <button type="button" style={buttonStyle} disabled={locked || index === 0} onClick={() => move(index, index - 1)}>{courseText(locale, 'course.lessonVideo.moveUp')}</button>
              <button type="button" style={buttonStyle} disabled={locked || index === segments.length - 1} onClick={() => move(index, index + 1)}>{courseText(locale, 'course.lessonVideo.moveDown')}</button>
              <label style={fileLabelStyle}>{courseText(locale, 'course.lessonVideo.replace')}<input aria-label={courseText(locale, 'course.lessonVideo.replaceVideo')} type="file" accept={accept} disabled={locked} style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }} onChange={(event) => { add(event.currentTarget.files, segment.id); event.currentTarget.value = ''; }} /></label>
              <button type="button" style={dangerBtn} disabled={locked} onClick={() => void modify(segments.filter((entry) => entry.id !== segment.id))}>{courseText(locale, 'course.lessonVideo.remove')}</button>
            </div>
          </div>
          {preview === segment.id && <video controls preload="metadata" src={`/api/backoffice/courses/${courseId}/media/${segment.assetId}`} style={{ width: '100%', maxHeight: 320, marginTop: 8 }} />}
        </li>)}
      </ol>
      <p style={{ fontSize: 12, color: '#5A6577' }}>
        {courseText(locale, 'course.lessonVideo.mp4MovWebm')} {maxBytes ? courseText(locale, 'course.lessonVideo.videoFileLimit', { fileLimit: String(formatBytes(maxBytes)) }) : null}
        {segments.length > 0 && courseText(locale, 'course.lessonVideo.lessonDurationDuration', { duration: String(fmtDuration(segments.some((item) => item.durationSeconds === null) ? null : segments.reduce((sum, item) => sum + (item.durationSeconds ?? 0), 0))) })}
      </p>
      {uploads.filter((row) => row.phase !== 'done').map((row) => <div key={row.id} data-testid="lesson-video-upload">
        <UploadProgress tone={row.phase === 'failed' || (row.cancelSessionId && !row.checkingCancel) ? 'error' : row.phase === 'cancelled' ? 'muted' : 'active'}
          title={row.file.name} pct={row.phase === 'uploading' ? row.pct : undefined}
          detail={row.error ?? (row.phase === 'processing' ? courseText(locale, 'course.lessonVideo.processing')
            : row.phase === 'saving' ? courseText(locale, 'course.lessonVideo.savingLesson')
            : row.checkingCancel ? courseText(locale, 'course.lessonVideo.cancelChecking')
            : row.cancelSessionId ? courseText(locale, 'course.lessonVideo.cancelUnknown')
            : row.phase === 'cancelled' ? courseText(locale, 'course.lessonVideo.cancelled') : undefined)}
          onCancel={row.phase === 'uploading' ? () => active.current?.abort() : row.phase === 'queued' ? () => mark(row.id, { phase: 'cancelled' }) : undefined}
          cancelLabel={courseText(locale, 'course.lessonVideo.cancelUpload')} />
        {row.cancelSessionId && !row.checkingCancel && <button type="button" style={buttonStyle} disabled={locked} onClick={() => {
          const session = row.cancelSessionId;
          if (session) trackCancellation(row.id, session, cancelMediaUpload(courseId, session));
        }}>{courseText(locale, 'course.lessonVideo.retryCancel')}</button>}
        {(row.phase === 'failed' || row.phase === 'cancelled') && <button type="button" style={buttonStyle} disabled={locked} onClick={() => { mark(row.id, { phase: 'queued', pct: 0, error: undefined, cancelSessionId: undefined, checkingCancel: false }); void run([row.id]); }}>
          {courseText(locale, row.cancelSessionId ? 'course.lessonVideo.startAgain' : row.assetId ? 'course.lessonVideo.retryLink' : row.resumeSessionId ? 'course.lessonVideo.retryConfirm' : 'course.lessonVideo.retry')}
        </button>}
      </div>)}
    </section>
  );
}
