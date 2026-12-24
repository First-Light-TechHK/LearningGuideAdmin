import { courseText, courseUiLocale } from '../../lib/i18n/courseText';
import { useState } from 'react';

import type { Exhibit, Lesson } from '../../contracts/course';
import { EXHIBIT_COPY_LIMITS, invalidExhibitCopy } from '../../contracts/exhibitCopy';
import { boRequest, type ApiFailure } from '../../lib/api';
import { courseErrorText, failureNeedsReload, isStale } from '../../lib/courseErrors';
import { useReportFailure } from './feedback';
import { t } from '../../lib/i18n/messages';
import { formatBytes, uploadFileWithProgress } from '../../lib/upload';
import { useMediaLimits } from '../../lib/mediaLimits';
import { UploadProgress } from '../../components/UploadProgress';
import { Chip, Field, Modal } from './shared';
import { buttonStyle, dangerBtn, exhibitTypeLabel, inputStyle, languageLabel, primaryBtn } from './shared-utils';

type Asset = { id: string; kind?: string; originalName?: string; size?: number; mimeType?: string };

function copyError(locale: string, field: keyof typeof EXHIBIT_COPY_LIMITS, value: string, language?: string) {
  const limit = EXHIBIT_COPY_LIMITS[field];
  const reason = value.length > limit
    ? courseText(locale, 'course.issues.DELIVERY_TEXT_TOO_LONG', { detail: limit })
    : invalidExhibitCopy(value)
      ? courseText(locale, 'course.issues.DELIVERY_TEXT_INVALID') : '';
  if (!reason) return '';
  const label = courseText(locale, `course.exhibit.${field}`).replace(/\s*\*$/, '');
  return [language && languageLabel(locale, language), label, reason].filter(Boolean).join(' · ');
}

export function ExhibitDrawer({
  locale,
  courseId,
  lesson,
  exhibit,
  learningLanguages,
  busy,
  setBusy,
  onClose,
  onSaved,
  onNotice,
}: {
  locale: string;
  courseId: string;
  lesson: Lesson;
  exhibit?: Exhibit;
  learningLanguages: string[];
  busy: boolean;
  setBusy: (value: boolean) => void;
  onClose: () => void;
  onSaved: () => Promise<void>;
  onNotice: (message: string) => void;
}) {
  const [type, setType] = useState(exhibit?.type ?? 'IMAGE');
  const [media, setMedia] = useState<Asset | null>(exhibit?.media ?? null);
  const [thumbnail, setThumbnail] = useState<Asset | null>(
    exhibit?.thumbnail ?? (exhibit?.type === 'IMAGE' ? exhibit.media ?? null : null),
  );
  const [source, setSource] = useState(exhibit?.sourceText ?? '');
  const [localized, setLocalized] = useState<Record<string, { title: string; description: string }>>(() => {
    const base: Record<string, { title: string; description: string }> = {};
    for (const language of learningLanguages) {
      base[language] = {
        title: exhibit?.localized?.[language]?.title ?? '',
        description: exhibit?.localized?.[language]?.description ?? '',
      };
    }
    return base;
  });
  const [previewLanguage, setPreviewLanguage] = useState(learningLanguages[0] ?? 'en-GB');
  const [preview, setPreview] = useState(false);
  const [error, setError] = useState('');
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const mediaLimits = useMediaLimits();
  const reportFailure = useReportFailure();

  /** 失败写在抽屉里；课程已被别人保存或展品/课时已不存在时，同时让页面显示"重新载入"。 */
  function showFailure(action: string, failure: ApiFailure) {
    setError(courseErrorText(locale, failure));
    if (isStale(failure) || failureNeedsReload(failure)) reportFailure(action, failure);
  }

  function kindToType(kind?: string) {
    if (kind === 'VIDEO') return 'VIDEO';
    if (kind === 'MODEL3D') return 'MODEL3D';
    return 'IMAGE';
  }

  async function upload(file: File, thumbnailOnly = false) {
    const limitBytes = thumbnailOnly
      ? mediaLimits?.imageBytes
      : type === 'VIDEO'
        ? mediaLimits?.videoBytes
        : type === 'MODEL3D'
          ? mediaLimits?.modelBytes
          : mediaLimits?.imageBytes;
    if (limitBytes && file.size > limitBytes) {
      setError(
        courseText(locale, 'course.exhibit.exhibitFileTooLarge', { fileLimit: String(formatBytes(limitBytes)), fileSize: String(formatBytes(file.size)) }),
      );
      return;
    }
    setBusy(true);
    setError('');
    setUploadPct(0);
    const uploaded = await uploadFileWithProgress<Asset>(
      `/api/backoffice/courses/${courseId}/media`,
      file,
      setUploadPct,
    );
    setUploadPct(null);
    setBusy(false);
    if (!uploaded.success) {
      setError(uploaded.errorMessage ?? courseText(locale, 'course.exhibit.fileUploadFailed'));
      return;
    }
    if (thumbnailOnly) setThumbnail(uploaded.data);
    else {
      const nextType = kindToType(uploaded.data.kind);
      setMedia(uploaded.data);
      setType(nextType);
      if (nextType === 'IMAGE' && !thumbnail) setThumbnail(uploaded.data);
    }
  }

  async function save() {
    const missing = learningLanguages.find((language) => !localized[language]?.title?.trim() || !localized[language]?.description?.trim());
    if (!media) {
      setError(courseText(locale, 'course.exhibit.uploadFile'));
      return;
    }
    if (missing) {
      setError(courseText(locale, 'course.exhibit.completeTitleDescriptionMissinglanguages', { missingLanguages: String(missing) }));
      return;
    }
    for (const language of learningLanguages) {
      for (const field of ['title', 'description'] as const) {
        const problem = copyError(locale, field, localized[language][field], language);
        if (problem) { setError(problem); return; }
      }
    }
    const invalidSource = copyError(locale, 'source', source.trim());
    if (invalidSource) { setError(invalidSource); return; }
    setBusy(true);
    setError('');
    const payload = {
      type,
      mediaAssetId: media.id,
      thumbnailAssetId: thumbnail?.id ?? (type === 'IMAGE' ? media.id : null),
      sourceText: source.trim() || null,
      localized,
    };
    const result = exhibit
      ? await boRequest(`/api/backoffice/courses/${courseId}/lessons/${lesson.id}/exhibits/${exhibit.id}`, {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        })
      : await boRequest(`/api/backoffice/courses/${courseId}/lessons/${lesson.id}/exhibits`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        });
    setBusy(false);
    if (result.success) {
      onNotice(exhibit ? courseText(locale, 'course.exhibit.exhibitUpdated') : courseText(locale, 'course.exhibit.exhibitAdded'));
      await onSaved();
      onClose();
    } else {
      showFailure(t(courseUiLocale(locale), 'course.ui.exhibitSaveFailed'), result);
    }
  }

  async function remove() {
    if (!exhibit) return;
    if (!window.confirm(courseText(locale, 'course.exhibit.deleteExhibitReferencedExhibitsCannot'))) return;
    setBusy(true);
    const result = await boRequest(`/api/backoffice/courses/${courseId}/lessons/${lesson.id}/exhibits/${exhibit.id}`, { method: 'DELETE' });
    setBusy(false);
    if (result.success) {
      onNotice(courseText(locale, 'course.exhibit.exhibitDeleted'));
      await onSaved();
      onClose();
    } else {
      showFailure(t(courseUiLocale(locale), 'course.ui.exhibitDeleteFailed'), result);
    }
  }

  const exhibitIndex = lesson.exhibits.findIndex((row) => row.id === exhibit?.id);
  const previewText = localized[previewLanguage] ?? localized[learningLanguages[0]] ?? { title: '', description: '' };

  return (
    <>
      <Modal title={exhibit ? courseText(locale, 'course.exhibit.editExhibit') : courseText(locale, 'course.exhibit.addExhibit')} onClose={onClose} width={680}>
        <p style={{ margin: '0 0 12px', fontSize: 12, opacity: 0.65 }}>{courseText(locale, 'course.exhibit.lesson')} {lesson.sortOrder} · {lesson.localizations[0]?.title ?? lesson.code}</p>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
          {exhibitIndex >= 0 && (
            <Field label={courseText(locale, 'course.exhibit.position')}>
              <strong data-testid="exhibit-current-position">{exhibitIndex + 1}</strong>
            </Field>
          )}
          <Field label={courseText(locale, 'course.exhibit.exhibitId')} hint={courseText(locale, 'course.exhibit.referenceHint')}>
            <input readOnly value={exhibit?.code ?? courseText(locale, 'course.exhibit.generatedOnSave')} style={{ ...inputStyle, background: '#F5F7FA' }} />
          </Field>
          <Field label={courseText(locale, 'course.exhibit.mediaType')}>
            <select value={type} onChange={(event) => setType(event.target.value)} style={inputStyle}>
              <option value="IMAGE">{exhibitTypeLabel(locale, 'IMAGE')}</option>
              <option value="VIDEO">{exhibitTypeLabel(locale, 'VIDEO')}</option>
              <option value="MODEL3D">{exhibitTypeLabel(locale, 'MODEL3D')}</option>
            </select>
          </Field>
        </div>

        <Field
          label={courseText(locale, 'course.exhibit.file')}
          hint={
            type === 'VIDEO'
              ? courseText(locale, 'course.exhibit.mp4H264Up1080p', { fileLimit: String(mediaLimits ? formatBytes(mediaLimits.videoBytes) : '500 MB') })
              : type === 'MODEL3D'
                ? courseText(locale, 'course.exhibit.glbFileLimit', { fileLimit: String(mediaLimits ? formatBytes(mediaLimits.modelBytes) : '25 MB') })
                : courseText(locale, 'course.exhibit.imageFileGuidance', { fileLimit: String(mediaLimits ? formatBytes(mediaLimits.imageBytes) : '20 MB') })
          }
        >
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <span style={{ flex: 1, fontSize: 13 }}>{media ? `${media.originalName ?? media.id}${media.size ? ` · ${(media.size / 1024 / 1024).toFixed(1)} MB` : ''}` : courseText(locale, 'course.exhibit.noFileYet')}</span>
            <label style={{ ...buttonStyle, cursor: busy ? 'not-allowed' : 'pointer' }}>
              {media ? courseText(locale, 'course.exhibit.replace') : courseText(locale, 'course.exhibit.upload')}
              <input type="file" disabled={busy} style={{ display: 'none' }} onChange={(event) => { const file = event.target.files?.[0]; if (file) void upload(file); event.currentTarget.value = ''; }} />
            </label>
          </div>
        </Field>

        <Field label={courseText(locale, 'course.exhibit.thumbnailSquare')} hint={courseText(locale, 'course.exhibit.requiredVideo3dImageCan')}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            {thumbnail ? <img src={`/api/backoffice/courses/${courseId}/media/${thumbnail.id}`} alt="" style={{ width: 64, height: 64, objectFit: 'cover', borderRadius: 8, border: '1px solid #E8EDF5' }} /> : null}
            <span style={{ flex: 1, fontSize: 13 }}>{thumbnail?.originalName ?? courseText(locale, 'course.exhibit.noThumbnail')}</span>
            <label style={{ ...buttonStyle, cursor: busy ? 'not-allowed' : 'pointer' }}>
              {courseText(locale, 'course.exhibit.uploadThumbnail')}
              <input type="file" accept="image/*" disabled={busy} style={{ display: 'none' }} onChange={(event) => { const file = event.target.files?.[0]; if (file) void upload(file, true); event.currentTarget.value = ''; }} />
            </label>
          </div>
        </Field>

        {learningLanguages.map((language) => (
          <div key={language} style={{ borderTop: '1px solid #EEF1F6', marginTop: 12, paddingTop: 4 }}>
            <div style={{ fontSize: 13, fontWeight: 700, marginTop: 8 }}>{languageLabel(locale, language)}</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
              <Field label={courseText(locale, 'course.exhibit.title')}>
                <input aria-label={`${languageLabel(locale, language)} · ${courseText(locale, 'course.exhibit.title')}`} value={localized[language]?.title ?? ''} onChange={(event) => setLocalized((current) => ({ ...current, [language]: { ...current[language], title: event.target.value } }))} style={inputStyle} />
              </Field>
              <Field label={courseText(locale, 'course.exhibit.description')}>
                <input aria-label={`${languageLabel(locale, language)} · ${courseText(locale, 'course.exhibit.description')}`} value={localized[language]?.description ?? ''} onChange={(event) => setLocalized((current) => ({ ...current, [language]: { ...current[language], description: event.target.value } }))} style={inputStyle} />
              </Field>
            </div>
          </div>
        ))}

        <Field label={courseText(locale, 'course.exhibit.source')}>
          <input aria-label={courseText(locale, 'course.exhibit.source')} value={source} onChange={(event) => setSource(event.target.value)} placeholder={courseText(locale, 'course.exhibit.optionalEGWikimediaCommons')} style={inputStyle} />
        </Field>

        {uploadPct !== null && (
          <UploadProgress
            tone="active"
            title={courseText(locale, 'course.exhibit.uploadingFile')}
            pct={uploadPct}
          />
        )}
        {error && <p role="alert" data-testid="exhibit-error" style={{ color: '#b42318', background: '#FDECEC', padding: '8px 12px', borderRadius: 8, fontSize: 13 }}>{error}</p>}

        <div style={{ display: 'flex', gap: 8, marginTop: 18, flexWrap: 'wrap' }}>
          <button type="button" style={primaryBtn} disabled={busy} onClick={() => void save()}>{courseText(locale, 'course.exhibit.saveExhibit')}</button>
          <button type="button" style={buttonStyle} disabled={!media} onClick={() => setPreview(true)}>{courseText(locale, 'course.exhibit.previewAsLearner')}</button>
          {exhibit && <button type="button" style={dangerBtn} disabled={busy} onClick={() => void remove()}>{courseText(locale, 'course.exhibit.deleteExhibit')}</button>}
          <button type="button" style={buttonStyle} onClick={onClose}>{courseText(locale, 'course.exhibit.cancel')}</button>
        </div>
      </Modal>

      {preview && media && (
        <Modal title={previewText.title || courseText(locale, 'course.exhibit.exhibitPreview')} onClose={() => setPreview(false)} width={760}>
          <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
            <Chip tone="blue">{courseText(locale, 'course.exhibit.backOfficePreviewNotVisible')}</Chip>
            {learningLanguages.map((language) => (
              <button key={language} type="button" style={{ ...buttonStyle, borderColor: previewLanguage === language ? '#2B58C8' : '#d9e0ea' }} onClick={() => setPreviewLanguage(language)}>
                {languageLabel(locale, language)}
              </button>
            ))}
          </div>
          <div style={{ background: '#0F172A', borderRadius: 10, minHeight: 320, display: 'grid', placeItems: 'center', overflow: 'hidden' }}>
            {type === 'VIDEO' ? (
              <video src={`/api/backoffice/courses/${courseId}/media/${media.id}`} controls style={{ maxWidth: '100%', maxHeight: 480 }} />
            ) : type === 'IMAGE' ? (
              <img src={`/api/backoffice/courses/${courseId}/media/${media.id}`} alt="" style={{ maxWidth: '100%', maxHeight: 480, objectFit: 'contain' }} />
            ) : (
              <div style={{ color: '#fff', padding: 24, textAlign: 'center' }}>
                <div style={{ fontSize: 18, fontWeight: 700 }}>{media.originalName ?? courseText(locale, 'course.exhibit.value3dModel')}</div>
                <div style={{ fontSize: 12, opacity: 0.7, marginTop: 8 }}>{courseText(locale, 'course.exhibit.learnerViewerRenders3dModels')}</div>
              </div>
            )}
          </div>
          <p style={{ marginTop: 12, fontSize: 13 }}>{previewText.description}</p>
          {source && <p style={{ fontSize: 12, opacity: 0.65 }}>{courseText(locale, 'course.exhibit.source')}: {source}</p>}
        </Modal>
      )}
    </>
  );
}
