import { courseCount } from '../lib/courseCount';
import { courseText, courseUiLocale } from '../lib/i18n/courseText';
import { useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';

import type { PortalPreviewLink, PreviewCourse } from '../contracts/course';
import { providerItems, strings } from '../contracts/course';
import { boRequest } from '../lib/api';
import { formatCourseIssue } from '../lib/courseIssues';
import { courseErrorText } from '../lib/courseErrors';
import { localizedName } from '../lib/i18n/localized';
import { languageLabel, learningModeLabel, localizeMissing } from './course-editor/shared-utils';


function fmtTotal(seconds: number, locale: string): string {
  if (!seconds) return '';
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.round((seconds % 3600) / 60);
  if (locale.startsWith('zh')) return hours > 0 ? `${hours}小时${minutes}分钟` : `${minutes}分钟`;
  return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
}

function fmtMMSS(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return '';
  const whole = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(whole / 60);
  return `${minutes}:${String(whole % 60).padStart(2, '0')}`;
}

function price(value: number, currency: string): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: currency.toUpperCase() }).format(value / 100);
}

/**
 * 学员视角预览（PRD §10/§15）：字段与 Portal 课程详情一致。
 * 只显示前台会显示的内容：未完成 Study 的 Lesson 不显示，未完成 Understanding 的测试不显示。
 */
export function CoursePreviewPage() {
  const { courseId = '', locale = 'en-GB' } = useParams();
  const [search] = useSearchParams();
  const versionId = search.get('versionId') ?? '';
  const contentLanguage = search.get('contentLanguage') ?? '';
  return <CoursePreview key={JSON.stringify([locale, courseId, versionId, contentLanguage])} locale={locale} courseId={courseId} versionId={versionId} contentLanguage={contentLanguage} />;
}

function CoursePreview({ locale, courseId, versionId, contentLanguage }: { locale: string; courseId: string; versionId: string; contentLanguage: string }) {
  const [course, setCourse] = useState<PreviewCourse | null>(null);
  const [error, setError] = useState('');
  const [activeLessonId, setActiveLessonId] = useState('');
  const [previewSegmentId, setPreviewSegmentId] = useState('');
  const [portalOpening, setPortalOpening] = useState(false);
  const [portalError, setPortalError] = useState('');

  useEffect(() => {
    let current = true;
    const query = new URLSearchParams();
    if (versionId) query.set('versionId', versionId);
    if (contentLanguage) query.set('contentLanguage', contentLanguage);
    const suffix = query.size ? `?${query.toString()}` : '';
    boRequest<PreviewCourse>(`/api/backoffice/courses/${courseId}/preview${suffix}`).then((result) => {
      if (!current) return;
      if (result.success) {
        setCourse(result.data);
        setActiveLessonId(result.data.lessons[0]?.id ?? '');
      } else {
        setError(courseText(locale, 'course.preview.loadFailed') + courseErrorText(locale, result));
      }
    });
    return () => { current = false; };
  }, [courseId, locale, versionId, contentLanguage]);

  async function openPortalPreview() {
    setPortalOpening(true);
    setPortalError('');
    const popup = window.open('about:blank', '_blank');
    const query = new URLSearchParams({ locale });
    if (versionId) query.set('versionId', versionId);
    if (contentLanguage) query.set('contentLanguage', contentLanguage);
    const result = await boRequest<PortalPreviewLink>(
      `/api/backoffice/courses/${courseId}/portal-preview?${query.toString()}`,
    );
    setPortalOpening(false);
    if (!result.success) {
      popup?.close();
      setPortalError(courseErrorText(locale, result));
      return;
    }
    if (popup) {
      popup.opener = null;
      popup.location.href = result.data.url;
      return;
    }
    window.open(result.data.url, '_blank', 'noopener,noreferrer');
  }

  const activeLesson = useMemo(
    () => course?.lessons.find((lesson) => lesson.id === activeLessonId) ?? course?.lessons[0] ?? null,
    [course, activeLessonId],
  );
  const pendingLessons = useMemo(
    () => (course?.completeness.steps.content.lessons ?? []).filter((lesson) => !lesson.studyComplete),
    [course],
  );

  const previewSegments = activeLesson?.videoSegments ?? [];
  const previewSegment = previewSegments.find((segment) => segment.id === previewSegmentId) ?? previewSegments[0];
  const previewAssetId = previewSegment?.assetId ?? activeLesson?.videoAssetId;
  const nextPreviewSegment = previewSegments[previewSegments.findIndex((segment) => segment.id === previewSegment?.id) + 1];

  if (error) return <section className="card cardGrow"><p>{error}</p></section>;
  if (!course) return <section className="card cardGrow"><p>{courseText(locale, 'course.preview.loading')}</p></section>;

  const mediaUrl = (assetId: string) => `/api/backoffice/courses/${courseId}/media/${assetId}`;

  return (
    <section className="card cardGrow" style={{ overflow: 'auto', maxWidth: 1120, margin: '0 auto', padding: '24px 32px' }}>
      <nav style={{ fontSize: 13, opacity: 0.65, marginBottom: 16, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <Link to={`/${locale}/course/${courseId}`}>{courseText(locale, 'course.preview.backEditor')}</Link>
        <span>·</span>
        <span>{course.versionLabel ? `${courseText(locale, 'course.preview.version')} ${course.versionLabel}（${courseText(locale, 'course.preview.readOnly')}）` : courseText(locale, 'course.preview.learnerViewPreviewDraft')}</span>
        <button
          type="button"
          onClick={openPortalPreview}
          disabled={portalOpening}
          style={{ marginLeft: 'auto', padding: '4px 10px', borderRadius: 8, border: '1px solid #2B58C8', background: '#fff', color: '#2B58C8', cursor: portalOpening ? 'wait' : 'pointer', opacity: portalOpening ? 0.6 : 1 }}
        >
          {portalOpening ? courseText(locale, 'course.preview.creatingLink') : courseText(locale, 'course.preview.previewInPortal')}
        </button>
      </nav>
      {portalError && (
        <p style={{ background: '#FDECEC', color: '#A32020', borderRadius: 8, padding: '8px 12px', fontSize: 13 }}>
          {portalError}
        </p>
      )}

      {course.versionLabel && (
        <p style={{ background: '#FFF6E5', color: '#9A6B00', borderRadius: 8, padding: '8px 12px', fontSize: 13 }}>
          {courseText(locale, 'course.preview.viewingReadOnlySnapshotVersion', { version: String(course.versionLabel) })}
        </p>
      )}

      {course.coverUrl && <img src={course.coverUrl} alt={courseText(locale, 'course.preview.courseCover')} style={{ width: '100%', maxHeight: 320, objectFit: 'cover', borderRadius: 16 }} />}

      {course.category && (
        <div style={{ marginTop: 20 }}>
          <span style={{ background: '#EEF3FF', color: '#2B58C8', borderRadius: 999, padding: '2px 10px', fontSize: 12 }}>{localizedName(locale, course.category)}</span>
        </div>
      )}
      <h1 style={{ margin: '12px 0 8px', fontSize: 30 }}>{course.title}</h1>
      {course.shortDescription && <p style={{ fontSize: 16, opacity: 0.8, margin: 0 }}>{course.shortDescription}</p>}
      <div style={{ marginTop: 10, opacity: 0.7, fontSize: 14 }}>
        {courseCount(locale, 'lessons', course.lessonCount)}
        {course.totalDurationSeconds ? ` · ${fmtTotal(course.totalDurationSeconds, locale)}` : ''} · {learningModeLabel(locale, course.learningMode)} · {course.learningLanguages.map((language) => languageLabel(locale, language)).join(', ')}
        {course.trial.enabled ? ` · ${courseText(locale, 'course.preview.trial')} ${course.trial.available ? '✓' : courseText(locale, 'course.preview.incomplete')}` : ` · ${courseText(locale, 'course.preview.noTrial')}`}
      </div>

      {course.overview && (
        <div style={{ marginTop: 28 }}>
          <h2 style={{ fontSize: 20 }}>{courseText(locale, 'course.preview.overview')}</h2>
          <p style={{ whiteSpace: 'pre-wrap', lineHeight: 1.7 }}>{course.overview}</p>
        </div>
      )}

      {strings(course.whatYouLearn).length > 0 && (
        <div style={{ marginTop: 24 }}>
          <h2 style={{ fontSize: 20 }}>{courseText(locale, 'course.preview.whatYoullLearn')}</h2>
          <ul style={{ lineHeight: 1.9 }}>{strings(course.whatYouLearn).map((item, index) => <li key={index}>{item}</li>)}</ul>
        </div>
      )}

      <div style={{ marginTop: 28, borderTop: '1px solid #E8EDF5', paddingTop: 20 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 8 }}>
          <h2 style={{ fontSize: 20, margin: 0 }}>{courseText(locale, 'course.preview.courseOutline')}</h2>
          <span style={{ opacity: 0.7, fontSize: 14 }}>{courseCount(locale, 'lessons', course.lessonCount)}</span>
        </div>
        <div style={{ display: 'grid', gap: 10, marginTop: 14 }}>
          {course.lessons.map((lesson) => {
            const active = lesson.id === activeLesson?.id;
            return (
              <button
                key={lesson.id}
                onClick={() => setActiveLessonId(lesson.id)}
                style={{ textAlign: 'left', padding: '14px 16px', borderRadius: 12, border: active ? '1px solid #2B58C8' : '1px solid #E8EDF5', background: active ? '#F5F8FF' : '#fff', cursor: 'pointer' }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
                  <strong>{courseText(locale, 'course.preview.lesson')} {lesson.lessonNumber ?? lesson.index}　{lesson.title}</strong>
                  <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    {lesson.trial && <span style={{ fontSize: 12, color: '#2B58C8' }}>{courseText(locale, 'course.preview.trial')}</span>}
                    <span style={{ opacity: 0.7, fontSize: 13 }}>{fmtMMSS(lesson.videoDurationSeconds)}</span>
                  </span>
                </div>
                {lesson.description && <div style={{ opacity: 0.75, fontSize: 14, marginTop: 4 }}>{lesson.description}</div>}
              </button>
            );
          })}
          {course.lessons.length === 0 && (
            <div style={{ borderRadius: 12, border: '1px dashed #E0C48A', background: '#FFFBF0', padding: '12px 14px' }}>
              {pendingLessons.length === 0 ? (
                <>
                  <p style={{ margin: 0, opacity: 0.75 }}>
                    {courseText(locale, 'course.preview.successfulSaveDoesNotMean')}
                  </p>
                  <p style={{ margin: '6px 0 0', fontSize: 13 }}>
                    <Link to={`/${locale}/course/${courseId}`}>{courseText(locale, 'course.preview.openEditorAddLessons')}</Link>
                  </p>
                </>
              ) : (
                <>
                  <strong style={{ fontSize: 14 }}>
                    {courseText(locale, 'course.preview.learnerOutlineOnlyListsLessons')}
                  </strong>
                  <ul style={{ margin: '8px 0 0', paddingLeft: 18, fontSize: 13, lineHeight: 1.9 }}>
                    {pendingLessons.map((lesson) => {
                      const formatted = lesson.issues && lesson.issues.length > 0
                        ? [...new Set(lesson.issues.map((issue) => formatCourseIssue(locale, issue, { omitLesson: true })))]
                        : [...new Set(lesson.missing.map((item) => localizeMissing(locale, item)))];
                      const shown = formatted.slice(0, 6);
                      const rest = formatted.length - shown.length;
                      return (
                        <li key={lesson.lessonId}>
                          <strong>{lesson.code}</strong>{' — '}
                          {shown.join(locale.startsWith('zh') ? '；' : '; ')}
                          {rest > 0 ? courseText(locale, 'course.preview.moreUnits', { count: courseUiLocale(locale) === 'zh-CN' ? formatted.length : rest }) : ''}
                        </li>
                      );
                    })}
                  </ul>
                  <p style={{ margin: '8px 0 0', fontSize: 13 }}>
                    <Link to={`/${locale}/course/${courseId}`}>{courseText(locale, 'course.preview.backEditorFinishSave')}</Link>
                  </p>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {(course.licensor?.trim() || course.professorName?.trim() || providerItems(course.provides).length > 0) && (
        <div style={{ marginTop: 28 }}>
          <h2 style={{ fontSize: 20 }}>{courseText(locale, 'course.preview.courseProvides')}</h2>
          <ul style={{ lineHeight: 1.9, overflowWrap: 'anywhere' }}>
            {course.licensor?.trim() && <li>{courseText(locale, 'course.info.licensor')} {course.licensor}</li>}
            {course.professorName?.trim() && <li>{courseText(locale, 'course.info.professor')} {course.professorName}</li>}
            {providerItems(course.provides).map((item, index) => <li key={index}>{item.title}</li>)}</ul>
        </div>
      )}

      {course.plans.length > 0 && (
        <div style={{ marginTop: 28 }}>
          <h2 style={{ fontSize: 20 }}>{courseText(locale, 'course.preview.pricing')}</h2>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            {course.plans.map((plan) => (
              <div key={plan.id} style={{ border: '1px solid #E8EDF5', borderRadius: 12, padding: 16, minWidth: 180 }}>
                <strong>{plan.name}</strong>
                <div style={{ fontSize: 22, marginTop: 6 }}>{price(plan.amountMinor, plan.currency)}</div>
                <div style={{ fontSize: 12, opacity: 0.7 }}>{plan.termMonths} {courseText(locale, 'course.preview.months')}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {activeLesson && (
        <div style={{ marginTop: 32, borderTop: '1px solid #E8EDF5', paddingTop: 24 }}>
          <h2 style={{ fontSize: 22 }}>{courseText(locale, 'course.preview.lesson')} {activeLesson.lessonNumber ?? activeLesson.index}　{activeLesson.title}</h2>
          {activeLesson.trial && (
            <p style={{ fontSize: 13, color: '#2B58C8' }}>
              {courseText(locale, 'course.preview.trialRangePrefix')}
              {activeLesson.trial.videoCutoffSeconds !== null && <>
                {courseText(locale, 'course.preview.video')} {fmtMMSS(activeLesson.trial.videoCutoffSeconds)}
              </>}
              {activeLesson.trial.textCutoffLearningPointId && <>
                {activeLesson.trial.videoCutoffSeconds !== null && ' · '}
                {courseText(locale, 'course.preview.textLearningPoint')} {activeLesson.trial.textCutoffLearningPointId}
              </>}
            </p>
          )}
          {previewSegments.length > 1 && <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
            {previewSegments.map((segment, index) => (
              <button key={segment.id} type="button" aria-pressed={segment.id === previewSegment?.id}
                onClick={() => setPreviewSegmentId(segment.id)}>
                {courseText(locale, 'course.preview.video')} {index + 1} · {fmtMMSS(segment.durationSeconds)}
              </button>
            ))}
          </div>}
          {previewAssetId && (
            <video key={previewAssetId} controls autoPlay={Boolean(previewSegmentId && previewSegmentId === previewSegment?.id)}
              style={{ width: '100%', maxHeight: 460, background: '#000', borderRadius: 10, marginTop: 12 }}
              src={mediaUrl(previewAssetId)} onEnded={() => { if (nextPreviewSegment) setPreviewSegmentId(nextPreviewSegment.id); }} />
          )}
          {activeLesson.textHtml && (
            <div style={{ marginTop: 16, lineHeight: 1.8 }} dangerouslySetInnerHTML={{ __html: activeLesson.textHtml }} />
          )}
          {activeLesson.learningPoints.length > 0 && (
            <div style={{ marginTop: 20 }}>
              <h3>{courseText(locale, 'course.preview.learningPoints')}</h3>
              <ul>{activeLesson.learningPoints.filter((lp) => !lp.videoSegmentId || lp.videoSegmentId === previewSegment?.id).map((lp) => <li key={`${lp.source}-${lp.code}`}>{lp.code} · {lp.title}{lp.timeSeconds != null ? ` · ${fmtMMSS(lp.timeSeconds)}` : ''}</li>)}</ul>
            </div>
          )}
          {activeLesson.exhibits.length > 0 && (
            <div style={{ marginTop: 20 }}>
              <h3>{courseText(locale, 'course.preview.exhibits')}</h3>
              <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
                {activeLesson.exhibits.map((exhibit) => (
                  <figure key={exhibit.code} style={{ width: 240, margin: 0 }}>
                    {exhibit.mediaAssetId && <img src={mediaUrl(exhibit.mediaAssetId)} alt={exhibit.title} style={{ width: '100%', borderRadius: 10 }} />}
                    <figcaption style={{ fontSize: 13, marginTop: 6 }}><strong>{exhibit.title}</strong>{exhibit.description ? ` — ${exhibit.description}` : ''}</figcaption>
                  </figure>
                ))}
              </div>
            </div>
          )}
          {activeLesson.readings.length > 0 && (
            <div style={{ marginTop: 20 }}>
              <h3>{courseText(locale, 'course.preview.recommendedReading')}</h3>
              <ul>{activeLesson.readings.map((reading, index) => <li key={index}>{reading.title}{reading.author ? ` — ${reading.author}` : ''}</li>)}</ul>
            </div>
          )}
          {activeLesson.knowledgeTest.enabled && (
            <div style={{ marginTop: 20 }}>
              <h3>{courseText(locale, 'course.preview.knowledgeTest')}（{activeLesson.knowledgeTest.questions.length}）</h3>
              <ol>{activeLesson.knowledgeTest.questions.map((question) => <li key={question.code} style={{ marginBottom: 8 }}>{question.question}</li>)}</ol>
            </div>
          )}
          {activeLesson.applicationTest && (
            <div style={{ marginTop: 20 }}>
              <h3>{courseText(locale, 'course.preview.applicationTest')}</h3>
              {(activeLesson.applicationTest.questions ?? [{ id: 'legacy', question: activeLesson.applicationTest.scenario }]).map(q => <p key={q.id} style={{ whiteSpace: 'pre-wrap' }}>{q.question}</p>)}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

