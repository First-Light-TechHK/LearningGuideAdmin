import { courseText } from '../lib/i18n/courseText';
import { courseCount } from '../lib/courseCount';
import type { CSSProperties } from 'react'
import { useEffect, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'

import type { PortalPreviewContent, PortalPreviewDetail } from '../contracts/course'
import { boRequest } from '../lib/api'
import { categoryLabel } from '../lib/categoryLabel'
import { languageLabel } from './course-editor/shared-utils'
import { PreviewRichText } from './PreviewRichText'
import './portalCoursePreview.css'

/**
 * 自建「Portal 风格」课程预览页（2026-11-01）。
 *
 * Back Office「在 Portal 中预览」生成的链接落在这里：员工会话 + 短时效 token
 * 读取草稿/指定版本投影，并按 Portal 课程详情页的版式重新开发渲染，
 * 不依赖 Portal 站点新增路由，也不暴露未发布内容给公开页面。
 */

const PAGE_BG = '#F9FAFB'
const HERO_BG = '#17233A'
const CARD: CSSProperties = {
  background: '#fff',
  borderRadius: 12,
  boxShadow: '0 1px 3px rgba(0,0,0,0.10), 0 1px 2px -1px rgba(0,0,0,0.10)',
  padding: 'clamp(16px, 5vw, 30px)',
}

const PROVIDE_ICON: Record<string, string> = {
  VIDEO_TEXT: '🎬',
  EXHIBITS: '🖼️',
  AI_ASSISTANT: '🤖',
  AI_GUIDED: '🧭',
  READINGS: '📚',
  BILINGUAL: '🌐',
}

function textEntries(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value
    .map((item) => {
      if (typeof item === 'string') return item
      if (!item || typeof item !== 'object') return ''
      const record = item as { title?: unknown; text?: unknown }
      return typeof record.title === 'string' ? record.title : typeof record.text === 'string' ? record.text : ''
    })
    .filter((entry): entry is string => Boolean(entry.trim()))
}

function provideEntries(value: unknown): Array<{ title: string; key: string | null }> {
  if (!Array.isArray(value)) return []
  return value
    .map((item) => {
      if (typeof item === 'string') return { title: item, key: null }
      if (!item || typeof item !== 'object') return { title: '', key: null }
      const record = item as { title?: unknown; text?: unknown; key?: unknown; type?: unknown }
      const title = typeof record.title === 'string' ? record.title : typeof record.text === 'string' ? record.text : ''
      const key =
        typeof record.key === 'string'
          ? record.key
          : typeof record.type === 'string'
            ? record.type.toUpperCase()
            : null
      return { title, key }
    })
    .filter((entry) => Boolean(entry.title.trim()))
}

function formatTimestamp(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds))
  const minutes = Math.floor(whole / 60)
  return `${minutes}:${String(whole % 60).padStart(2, '0')}`
}

function formatDuration(totalSeconds: number, locale: string): string {
  const minutes = Math.max(0, Math.round(totalSeconds / 60))
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (!hours) return `${rest}${courseText(locale, 'course.portalPreview.min')}`
  return `${hours}${courseText(locale, 'course.portalPreview.h')}${rest}${courseText(locale, 'course.portalPreview.min')}`
}

function formatPrice(amountMinor: number, currency: string, locale: string): string {
  try {
    return new Intl.NumberFormat(locale === 'zh-CN' ? 'zh-CN' : 'en-GB', {
      style: 'currency',
      currency: currency.toUpperCase(),
    }).format(amountMinor / 100)
  } catch {
    return `${(amountMinor / 100).toFixed(2)} ${currency.toUpperCase()}`
  }
}

// The projection repeats a segment's URL and triggers on its learning points.
// Older single-video lessons have no segment identity and only point rows.
function groupVideos(contents: PortalPreviewContent[]) {
  const groups = new Map<string, PortalPreviewContent[]>()
  for (const content of contents) {
    if (content.type !== 'video') continue
    const key = content.videoSegment?.id ?? ''
    const rows = groups.get(key)
    if (rows) rows.push(content)
    else groups.set(key, [content])
  }
  return Array.from(groups, ([id, rows]) => {
    const nodes = new Map(rows.flatMap(row => row.nodes ?? []).map(node => [node.id, node]))
    return {
      id,
      index: rows[0].videoSegment?.index ?? 0,
      url: rows.find(row => row.url)?.url,
      points: rows.filter(row => row.startSeconds != null),
      exhibits: Array.from(nodes.values()),
    }
  }).sort((a, b) => a.index - b.index)
}

function contentBadges(contents: PortalPreviewContent[], locale: string): string[] {
  const types = new Set(contents.map((content) => content.type))
  const badges: string[] = []
  if (types.has('video')) badges.push(courseText(locale, 'course.portalPreview.video'))
  if (types.has('text') || types.has('pdf')) badges.push(courseText(locale, 'course.portalPreview.text'))
  return badges
}

export function PortalCoursePreviewPage() {
  const { locale = 'en-GB', courseId = '' } = useParams()
  const [searchParams] = useSearchParams()
  const token = searchParams.get('token') ?? ''
  const requestedLanguage = searchParams.get('contentLanguage') ?? locale
  const [detail, setDetail] = useState<PortalPreviewDetail | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    async function load() {
      if (!courseId || !token) {
        setError(courseText(locale, 'course.portalPreview.previewLinkMissingCourseToken'))
        setLoading(false)
        return
      }
      setLoading(true)
      const result = await boRequest<PortalPreviewDetail>(
        `/api/backoffice/courses/${courseId}/portal-preview/content?token=${encodeURIComponent(token)}`,
      )
      if (cancelled) return
      setLoading(false)
      if (result.success) {
        setDetail(result.data)
        setError('')
        return
      }
      if (result.status === 403) setError(courseText(locale, 'course.portalPreview.forbidden'))
      else if (!result.status || result.status >= 500 || result.status === 429)
        setError(courseText(locale, 'course.portalPreview.unavailable'))
      else setError(courseText(locale, 'course.portalPreview.previewLinkInvalidHasExpired'))
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [courseId, token, locale])

  const backHref = `/${locale}/course/${courseId}`
  const noticeBody = (
    <div style={{ minHeight: '100vh', background: PAGE_BG, display: 'grid', placeItems: 'center', padding: 24 }}>
      <div style={{ ...CARD, maxWidth: 520, textAlign: 'center' }}>
        <h1 style={{ margin: 0, fontSize: 22 }}>
          {loading ? courseText(locale, 'course.portalPreview.loading') : courseText(locale, 'course.portalPreview.previewUnavailable')}
        </h1>
        <p style={{ color: '#5A6577' }}>{loading ? '' : error}</p>
        {!loading && (
          <Link to={backHref} style={{ color: '#2B58C8', fontWeight: 600 }}>
            {courseText(locale, 'course.portalPreview.backCourseEditor')}
          </Link>
        )}
      </div>
    </div>
  )

  if (loading || error || !detail) return noticeBody

  const learningLanguage = detail.learningLanguages.includes(requestedLanguage)
    ? requestedLanguage
    : detail.defaultContentLanguage || detail.learningLanguages[0] || locale
  const localized = detail.detailByLanguage?.[requestedLanguage]
  const title = detail.titlesByLanguage?.[requestedLanguage] || detail.title
  const titleLanguage = detail.titlesByLanguage?.[requestedLanguage] ? requestedLanguage : detail.defaultContentLanguage || locale
  const detailLanguage = localized ? requestedLanguage : detail.defaultContentLanguage || locale
  const outcomes = textEntries(localized ? localized.whatYouLearn : detail.whatYouLearn)
  const licensor = localized?.licensor?.trim()
  const professorName = localized?.professorName?.trim()
  const provides = provideEntries(localized ? localized.provides : detail.provides)
  const lessons = detail.sections.flatMap((section) => section.lessons)
  const duration = learningLanguage === detail.defaultContentLanguage
    ? detail.totalDurationSeconds
    : lessons.reduce((total, lesson) => total + (lesson.mediaByLanguage?.[learningLanguage]?.durationSeconds ?? 0), 0)
  const bannerText =
    detail.preview.source === 'version'
      ? `${courseText(locale, 'course.portalPreview.versionPreview')} ${detail.preview.versionLabel ?? ''}`
      : courseText(locale, 'course.portalPreview.draftPreviewNotPublished')
  const previewMediaUrl = (url: string) => {
    const match = /^\/api\/portal\/v1\/media\/[^/]+\/assets\/(.+)$/.exec(url)
    if (!match) return url
    return `/api/backoffice/courses/${detail.id}/portal-preview/media/${match[1]}?token=${encodeURIComponent(token)}`
  }
  const coverSrc = detail.coverUrl
    ? `/api/backoffice/courses/${detail.id}/portal-preview/cover?token=${encodeURIComponent(token)}`
    : null

  return (
    <div style={{ minHeight: '100vh', background: PAGE_BG, color: '#0A0A0A' }} data-portal-preview>
      <div
        data-preview-banner
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: 14,
          padding: '10px var(--preview-gutter)',
          background: '#FFF7E6',
          borderBottom: '1px solid #F5D58F',
          color: '#8A5A00',
          fontSize: 13,
        }}
      >
        <strong>{courseText(locale, 'course.portalPreview.coursePreview')}</strong>
        <span>{bannerText}</span>
        <span>{courseText(locale, 'course.previewLabels.previewOnly')}</span>
        <Link to={backHref} style={{ marginLeft: 'auto', color: '#8A5A00', fontWeight: 600 }}>
          {courseText(locale, 'course.portalPreview.backCourseEditor')}
        </Link>
      </div>

      <header style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12, padding: '14px var(--preview-gutter)', background: '#fff', borderBottom: '1px solid #E5E7EB' }}>
        <span style={{ fontWeight: 700, fontSize: 18, color: '#155DFC' }}>{courseText(locale, 'course.portalPreview.learningGuide')}</span>
        <span style={{ color: '#5A6577', fontSize: 13 }}>{detail.code}</span>
      </header>

      <nav style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, padding: '16px var(--preview-gutter)', background: '#fff', borderBottom: '1px solid #E5E7EB', fontSize: 14, color: '#5A6577' }}>
        <Link to={`/${locale}/course`} style={{ color: 'inherit' }}>{courseText(locale, 'course.portalPreview.courses')}</Link>
        <span>›</span>
        {detail.category && <><span>{categoryLabel(locale, detail.category)}</span><span>›</span></>}
        <span style={{ color: '#0A0A0A' }} lang={titleLanguage}>{title}</span>
      </nav>

      <section style={{ position: 'relative', minHeight: 'clamp(260px, 44cqi, 420px)', background: HERO_BG, color: '#fff', overflow: 'hidden' }}>
        {coverSrc && (
          <>
            <img src={coverSrc} alt="" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }} />
            <div style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.45)' }} />
          </>
        )}
        <div style={{ position: 'relative', width: 'min(1200px, calc(100% - 2 * var(--preview-gutter)))', margin: '0 auto', padding: 'clamp(24px, 6cqi, 56px) 0' }}>
          {detail.category && (
            <span style={{ display: 'inline-flex', alignItems: 'center', minHeight: 30, padding: '4px 12px', background: '#246BFD', borderRadius: 6, fontSize: 14 }}>{categoryLabel(locale, detail.category)}</span>
          )}
          <h1 style={{ margin: '26px 0 20px', fontSize: 'clamp(30px, 6cqi, 46px)', fontWeight: 600, lineHeight: 1.2 }} lang={titleLanguage}>{title}</h1>
          <p style={{ maxWidth: 811, margin: 0, fontSize: 16, lineHeight: 1.4, color: 'rgba(255,255,255,0.72)' }} lang={detailLanguage}>{(localized ? localized.shortDescription : detail.shortDescription) ?? ''}</p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, marginTop: 44, color: '#D1D5DC', fontSize: 15 }}>
            <span>{courseCount(locale, 'lessons', detail.lessonCount)}</span>
            <span style={{ borderLeft: '1px solid rgba(209,213,220,0.5)', paddingLeft: 20 }}>{formatDuration(duration, locale)}</span>
          </div>
        </div>
      </section>

      <div className="coursePreviewLayout">
        <div>
          <section style={CARD}>
            <h2 style={{ margin: 0, fontSize: 22 }}>{courseText(locale, 'course.portalPreview.overview')}</h2>
            <p style={{ margin: '12px 0 0', fontSize: 14, lineHeight: 1.6, color: 'rgba(0,0,0,0.6)', whiteSpace: 'pre-line' }} lang={detailLanguage}>{(localized ? localized.overview : detail.description) ?? ''}</p>
            {outcomes.length > 0 && (
              <div style={{ marginTop: 24 }}>
                <h3 style={{ margin: '0 0 8px', fontSize: 17, color: '#155DFC' }}>{courseText(locale, 'course.portalPreview.whatYoullLearn')}</h3>
                <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'grid', gap: '8px 24px', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))', color: '#3C4B66', fontSize: 13 }}>
                  {outcomes.map((outcome) => (
                    <li key={outcome} lang={detailLanguage}>✓ {outcome}</li>
                  ))}
                </ul>
              </div>
            )}
          </section>

          <section style={CARD}>
            <h2 style={{ margin: 0, fontSize: 22 }}>{courseText(locale, 'course.portalPreview.curriculum')}</h2>
            {learningLanguage !== requestedLanguage && (
              <p style={{ fontSize: 13 }}>{courseText(locale, 'course.portalPreview.learningLanguage')} · {languageLabel(locale, learningLanguage)}</p>
            )}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 24, margin: '10px 0 16px', color: '#5A6577', fontSize: 14 }}>
              <span>{courseCount(locale, 'lessons', detail.lessonCount)}</span>
              <span>{formatDuration(duration, locale)}</span>
            </div>
            {lessons.length === 0 ? (
              <p style={{ color: '#5A6577', fontSize: 13 }}>{courseText(locale, 'course.portalPreview.courseHasNoLessonsYet')}</p>
            ) : (
              <div style={{ display: 'grid', gap: 12 }}>
                {lessons.map((lesson, index) => {
                  const localizedMedia = lesson.mediaByLanguage?.[learningLanguage]
                  const useLegacyMedia = !lesson.mediaByLanguage || learningLanguage === detail.defaultContentLanguage
                  const contents = localizedMedia?.contents ?? (useLegacyMedia ? lesson.contents : [])
                  const lessonTitle = lesson.titlesByLanguage?.[learningLanguage] || lesson.title
                  const lessonDuration = localizedMedia ? localizedMedia.durationSeconds : useLegacyMedia ? lesson.durationSeconds : null
                  const lessonSummary = localizedMedia ? localizedMedia.summary : useLegacyMedia ? lesson.summary : null
                  const trialCutoff = localizedMedia ? localizedMedia.videoCutoffSeconds : useLegacyMedia ? lesson.trial?.videoCutoffSeconds : null
                  const badges = contentBadges(contents, locale)
                  const videos = groupVideos(contents)
                  const textContents = contents.filter((content) => content.type === 'text' && content.html)
                  return (
                    <article key={lesson.id}>
                      <div className="coursePreviewLessonHeading">
                        <div>
                          <h3 style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 14px', alignItems: 'baseline', margin: '0 0 8px', fontSize: 16, fontWeight: 500, color: '#596478' }}>
                            <span>{courseText(locale, 'course.portalPreview.lesson')} {index + 1}</span>
                            <span lang={lesson.titlesByLanguage?.[learningLanguage] ? learningLanguage : detail.defaultContentLanguage || locale}>{lessonTitle}</span>
                            {lesson.isPublic && <span style={{ fontSize: 11, color: '#155DFC' }}>{courseText(locale, 'course.portalPreview.trial')}</span>}
                          </h3>
                          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 16, color: '#5A6577', fontSize: 13 }}>
                            <time style={{ flex: '0 0 64px', borderRight: '1px solid rgba(0,0,0,0.1)', minHeight: 30 }}>
                              {lessonDuration ? formatDuration(lessonDuration, locale) : '—'}
                            </time>
                            <span style={{ overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' } as CSSProperties} lang={learningLanguage}>{lessonSummary ?? ''}</span>
                          </div>
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                          {badges.map((badge) => (
                            <span key={badge} style={{ padding: '4px 10px', borderRadius: 999, background: '#EEF4FF', color: '#155DFC', fontSize: 12 }}>{badge}</span>
                          ))}
                        </div>
                      </div>
                      {trialCutoff ? (
                        <p style={{ margin: 0, fontSize: 12, color: '#155DFC' }}>
                          {courseText(locale, 'course.portalPreview.trialRange')}：{formatDuration(trialCutoff, locale)}
                        </p>
                      ) : null}
                      {videos.map(({ id, url, points, exhibits }, position) => {
                        const label = `${courseText(locale, 'course.portalPreview.video')} ${position + 1}`
                        return (
                          <section className="coursePreviewVideo" key={id} aria-label={label}>
                            {videos.length > 1 && <h4>{label}</h4>}
                            {url && (
                              <video lang={learningLanguage} aria-label={label} controls preload="metadata" src={previewMediaUrl(url)} />
                            )}
                            {points.length > 0 && (
                              <div>
                                <strong>{courseText(locale, 'course.preview.learningPoints')}</strong>
                                <ul lang={learningLanguage}>
                                  {points.map(point => (
                                    <li key={point.id}>{point.title || lessonTitle} · {formatTimestamp(point.startSeconds!)}</li>
                                  ))}
                                </ul>
                              </div>
                            )}
                            {exhibits.length > 0 && (
                              <div>
                                <strong>{courseText(locale, 'course.preview.exhibits')}</strong>
                                <ul lang={learningLanguage}>
                                  {exhibits.map(node => (
                                    <li key={node.id}>
                                      {node.title}
                                      {node.triggerTime != null ? ` · ${formatTimestamp(node.triggerTime)}` : ''}
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            )}
                          </section>
                        )
                      })}
                      {textContents.map((content) => (
                        <PreviewRichText key={content.id} content={content} language={learningLanguage} courseId={detail.id} token={token} />
                      ))}
                    </article>
                  )
                })}
              </div>
            )}
            <p style={{ margin: '16px 0 0', color: '#5A6577', fontSize: 12 }}>
              {courseText(locale, 'course.portalPreview.previewUsesSameCourseProjection')}
            </p>
          </section>
        </div>

        <aside>
          <section style={CARD}>
            <h2 style={{ margin: 0, fontSize: 22 }}>{courseText(locale, 'course.portalPreview.courseProvides')}</h2>
            <ul style={{ margin: '20px 0 0', padding: 0, listStyle: 'none', display: 'grid', gap: 14 }}>
              {licensor && <li style={{ overflowWrap: 'anywhere' }}><span style={{ display: 'block', color: '#5A6577' }}>{courseText(locale, 'course.info.licensor')}</span>{licensor}</li>}
              {professorName && <li style={{ overflowWrap: 'anywhere' }}><span style={{ display: 'block', color: '#5A6577' }}>{courseText(locale, 'course.info.professor')}</span>{professorName}</li>}
              {(provides.length ? provides : []).map((item, index) => (
                <li key={`${item.title}-${index}`} style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 14 }}>
                  <span aria-hidden="true">{PROVIDE_ICON[item.key ?? ''] ?? '•'}</span>
                  <span>{item.title}</span>
                </li>
              ))}
              {!licensor && !professorName && provides.length === 0 && <li style={{ color: '#5A6577', fontSize: 13 }}>{courseText(locale, 'course.portalPreview.notProvidedYet')}</li>}
            </ul>
          </section>

          {detail.plans.length > 0 && (
            <section style={{ ...CARD, padding: '20px 24px 24px', background: '#F0F7FF', border: '1px solid #D6E3F7', boxShadow: 'none' }}>
              <h2 style={{ margin: '0 0 12px', fontSize: 16, color: '#135BC7' }}>{courseText(locale, 'course.previewLabels.plans')}</h2>
              {detail.plans.map((plan) => (
                <p key={plan.id} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: 8, margin: '0 0 10px', color: '#0E1C33' }}>
                  <strong style={{ fontSize: 26 }}>{formatPrice(plan.amountMinor, plan.currency, locale)}</strong>
                  <span style={{ fontSize: 13 }}>/ {plan.termMonths} {courseText(locale, 'course.previewLabels.months')}</span>
                  <span style={{ fontSize: 13, color: '#5A6577' }}>{plan.name}</span>
                </p>
              ))}
            </section>
          )}

          <section style={{ ...CARD, padding: '20px 24px' }}>
            <h2 style={{ margin: '0 0 12px', fontSize: 16 }}>{courseText(locale, 'course.portalPreview.courseInformation')}</h2>
            <dl style={{ margin: 0, display: 'grid', gap: 8, fontSize: 13, color: '#5A6577' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                <dt>{courseText(locale, 'course.portalPreview.learningMode')}</dt>
                <dd style={{ margin: 0, color: '#0A0A0A' }}>{detail.learningMode ?? '—'}</dd>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                <dt>{courseText(locale, 'course.portalPreview.learningLanguages')}</dt>
                <dd style={{ margin: 0, color: '#0A0A0A' }}>
                  {detail.learningLanguages.map((language) => languageLabel(locale, language)).join(' / ')}
                </dd>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                <dt>{courseText(locale, 'course.portalPreview.courseCode')}</dt>
                <dd style={{ margin: 0, color: '#0A0A0A' }}>{detail.code}</dd>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                <dt>{courseText(locale, 'course.portalPreview.slug')}</dt>
                <dd style={{ margin: 0, color: '#0A0A0A' }}>{detail.slug}</dd>
              </div>
            </dl>
          </section>
        </aside>
      </div>

      <footer style={{ padding: '24px var(--preview-gutter)', background: '#fff', borderTop: '1px solid #E5E7EB', color: '#5A6577', fontSize: 12 }}>
        © 2026 Learning Guide · {courseText(locale, 'course.portalPreview.previewModeUnpublishedContentStays')}
      </footer>
    </div>
  )
}
