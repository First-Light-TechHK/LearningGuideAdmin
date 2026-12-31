import { courseText } from '../lib/i18n/courseText';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';

import type {
  BannerLocalizedEntry,
  CourseList,
  CourseSummary,
  DiscoveryBanner,
  HomepageBanners,
  HomepageSlide,
  HomepageSlides,
  PopularCourseItem,
  PopularCourses,
} from '../contracts/course';
import { boRequest } from '../lib/api';
import { courseFailureNotice } from '../lib/courseErrors';
import { localizedName } from '../lib/i18n/localized';
import { useResizableColumns } from '../components/resizableColumns';
import { liveStatusLabel } from './course-editor/shared-utils';
import { Modal } from './course-editor/shared';
import { formatDateTime } from '../lib/i18n/format';

type BannerLanguage = 'en-GB' | 'zh-CN';
type BannerField = keyof BannerLocalizedEntry;
type OperationsTab = 'popular' | 'banner' | 'home';
type PublishSection = 'popular' | 'banner' | 'home-banner';
type OperationsForm = PopularCourses | DiscoveryBanner | HomepageBanners;
type HomepageSlideField = keyof HomepageSlide;

const BANNER_LANGUAGES: BannerLanguage[] = ['en-GB', 'zh-CN'];
const BANNER_FIELDS: BannerField[] = ['headline', 'subheading', 'buttonLabel'];
const BANNER_FIELD_LABELS: Record<BannerField, 'operations.ui.headline' | 'operations.ui.subheading' | 'operations.ui.buttonLabel'> = {
  headline: 'operations.ui.headline',
  subheading: 'operations.ui.subheading',
  buttonLabel: 'operations.ui.buttonLabel',
};
const BANNER_FIELD_LIMITS: Record<BannerLanguage, Record<BannerField, number>> = {
  'en-GB': { headline: 40, subheading: 90, buttonLabel: 20 },
  'zh-CN': { headline: 20, subheading: 45, buttonLabel: 10 },
};
const POPULAR_LIMIT = 6;
const HOMEPAGE_SLIDE_COUNT = 3;
const HOMEPAGE_SLIDE_FIELDS: HomepageSlideField[] = ['title', 'text', 'cta', 'href'];
const HOMEPAGE_FIELD_LABELS: Record<HomepageSlideField, 'operations.ui.title' | 'operations.ui.text' | 'operations.ui.buttonLabel' | 'operations.ui.link'> = {
  title: 'operations.ui.title',
  text: 'operations.ui.text',
  cta: 'operations.ui.buttonLabel',
  href: 'operations.ui.link',
};
const HOMEPAGE_FIELD_LIMITS: Record<BannerLanguage, Record<HomepageSlideField, number>> = {
  'en-GB': { title: 40, text: 90, cta: 20, href: 200 },
  'zh-CN': { title: 20, text: 45, cta: 10, href: 200 },
};
const HOMEPAGE_SLIDE_BACKGROUNDS = ['/portal/banner1.png', '/portal/banner2.png', '/portal/banner3.png'];
const EMPTY_SLIDE: HomepageSlide = { title: '', text: '', cta: '', href: '' };

const inputStyle: React.CSSProperties = { width: '100%', padding: 10, border: '1px solid #d9e0ea', borderRadius: 8, boxSizing: 'border-box', fontSize: 14 };
const invalidInputStyle: React.CSSProperties = { ...inputStyle, border: '1px solid #b42318', background: '#FFF5F5' };
const labelStyle: React.CSSProperties = { display: 'block', fontWeight: 600, margin: '12px 0 6px', color: '#25314C', fontSize: 13 };
const buttonStyle: React.CSSProperties = { padding: '8px 14px', border: '1px solid #d9e0ea', borderRadius: 8, background: '#fff', cursor: 'pointer', fontSize: 14 };
const primaryBtn: React.CSSProperties = { ...buttonStyle, background: '#2B58C8', color: '#fff', border: '1px solid #2B58C8' };
const card: React.CSSProperties = { border: '1px solid #E8EDF5', borderRadius: 14, padding: 20, background: '#fff', marginTop: 18 };
const tabStyle = (active: boolean): React.CSSProperties => ({
  ...buttonStyle,
  fontWeight: 600,
  borderColor: active ? '#2B58C8' : '#d9e0ea',
  color: active ? '#2B58C8' : '#25314C',
});

// Each edit replaces the form object. If it changed during POST or readback,
// only the publication details belong to the newer, still unpublished form.
function refreshedForm<T extends OperationsForm>(current: T | null, submitted: OperationsForm | null, saved: T): T {
  if (!current || current === submitted) return saved;
  return {
    ...current,
    publishedAt: saved.publishedAt,
    publishedBy: saved.publishedBy,
    // The selected ID and copy are editable. Eligibility and the published
    // switch come from the readback, even if typing continued during publish.
    ...('course' in saved && 'invalid' in saved ? {
      course: saved.course,
      invalid: saved.invalid,
      publishedEnabled: saved.publishedEnabled,
    } : {}),
  };
}

function normalizeHomepageSlides(slides: unknown): HomepageSlides {
  const record = typeof slides === 'object' && slides !== null ? (slides as Record<string, unknown>) : {};
  const normalizeSlide = (value: unknown): HomepageSlide => {
    const slide = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
    const text = (field: HomepageSlideField) =>
      typeof slide[field] === 'string' ? (slide[field] as string) : '';
    return { title: text('title'), text: text('text'), cta: text('cta'), href: text('href') };
  };
  const languageSlides = (language: BannerLanguage) => {
    const list = Array.isArray(record[language]) ? record[language] : [];
    return Array.from({ length: HOMEPAGE_SLIDE_COUNT }, (_, index) => normalizeSlide(list[index]));
  };
  return { 'en-GB': languageSlides('en-GB'), 'zh-CN': languageSlides('zh-CN') };
}

function validHomepageHref(value: string): boolean {
  const href = value.trim();
  return href.startsWith('/') || href.startsWith('https://');
}

async function fetchAllCourses(): Promise<{ success: boolean; courses: CourseSummary[] }> {
  try {
    const first = await boRequest<CourseList>('/api/backoffice/courses?page=1&pageSize=100');
    if (!first.success) return { success: false, courses: [] };
    const pages = Math.max(1, first.data.pages ?? 1);
    const rest = pages > 1
      ? await Promise.all(
          Array.from({ length: pages - 1 }, (_, index) =>
            boRequest<CourseList>(`/api/backoffice/courses?page=${index + 2}&pageSize=100`),
          ),
        )
      : [];
    let success = true;
    const merged: CourseSummary[] = [...first.data.courses];
    for (const result of rest) {
      if (result.success) merged.push(...result.data.courses);
      else success = false;
    }
    const seen = new Set<string>();
    const courses = merged.filter((course) => {
      if (seen.has(course.id)) return false;
      seen.add(course.id);
      return true;
    });
    return { success, courses };
  } catch {
    return { success: false, courses: [] };
  }
}

function toPopularItem(course: CourseSummary, sortOrder: number): PopularCourseItem {
  return {
    courseId: course.id,
    sortOrder,
    code: course.code,
    title: course.title,
    category: course.category ?? null,
    liveStatus: course.liveStatus,
    trialEnabled: course.trialEnabled,
    coverUrl: `/api/backoffice/courses/${course.id}/cover`,
    invalid: false,
  };
}

function PublishedMeta({
  locale,
  publishedAt,
  publishedBy,
}: {
  locale: string;
  publishedAt: string | null;
  publishedBy: string | null;
}) {
  return (
    <p style={{ fontSize: 12, opacity: 0.65, marginTop: 12 }}>
      {courseText(locale, 'operations.ui.lastPublished')}: {formatDateTime(locale, publishedAt)}
      {publishedAt ? ` · ${courseText(locale, 'operations.ui.operator')}: ${publishedBy ?? '—'}` : ''}
    </p>
  );
}

/**
 * Operations（PRD §19）：Popular Courses + Discovery Banner + Homepage Banner。
 * 修改后 Publish 确认后立即在本环境网站生效，不生成课程版本；Save 不再单独存在。
 */
export function OperationsPage() {
  const { locale = 'en-GB' } = useParams();
  const navigate = useNavigate();
  const [tab, setTab] = useState<OperationsTab>('popular');
  const [popular, setPopular] = useState<PopularCourses | null>(null);
  const [banner, setBanner] = useState<DiscoveryBanner | null>(null);
  const [home, setHome] = useState<HomepageBanners | null>(null);
  const [courses, setCourses] = useState<CourseSummary[]>([]);
  const [coursesLoadFailed, setCoursesLoadFailed] = useState(false);
  const [addPanelOpen, setAddPanelOpen] = useState(false);
  const [courseQuery, setCourseQuery] = useState('');
  const [previewLanguage, setPreviewLanguage] = useState<BannerLanguage>('en-GB');
  const [homePreviewLanguage, setHomePreviewLanguage] = useState<BannerLanguage>('en-GB');
  const [homePreviewSlide, setHomePreviewSlide] = useState(0);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [confirmSection, setConfirmSection] = useState<PublishSection | null>(null);
  const [busy, setBusy] = useState(true);
  const [notice, setNotice] = useState('');
  const popularTable = useResizableColumns({
    storageKey: 'operations-popular-courses',
    defaultWidths: [60, 320, 150, 120, 270],
  });

  // The three forms are independent. Refreshing one must not reset unsent edits in another.
  const fetchLoad = useCallback((section: PublishSection | 'courses' | 'all', submitted: OperationsForm | null = null) => {
    return Promise.all([
      section === 'all' || section === 'popular' ? boRequest<PopularCourses>('/api/backoffice/operations/popular-courses') : null,
      section === 'all' || section === 'banner' ? boRequest<DiscoveryBanner>('/api/backoffice/operations/discovery-banner') : null,
      section === 'all' || section === 'home-banner' ? boRequest<HomepageBanners>('/api/backoffice/operations/homepage-banners') : null,
      section === 'all' || section === 'courses' ? fetchAllCourses() : null,
    ]).then(([popularResult, bannerResult, homeResult, coursesResult]) => {
      setBusy(false);
      if (popularResult?.success) setPopular(current => refreshedForm(current, submitted, popularResult.data));
      if (bannerResult?.success) setBanner(current => refreshedForm(current, submitted, bannerResult.data));
      if (homeResult?.success) {
        setHome(current => refreshedForm(current, submitted, {
          ...homeResult.data,
          slides: normalizeHomepageSlides(homeResult.data.slides),
        }));
      }
      if (coursesResult) {
        setCourses(coursesResult.courses);
        setCoursesLoadFailed(!coursesResult.success);
      }
    });
  }, []);

  const retryCourses = useCallback(() => {
    setBusy(true);
    return fetchLoad('courses');
  }, [fetchLoad]);

  useEffect(() => {
    void fetchLoad('all');
  }, [fetchLoad]);

  const onlineCourses = useMemo(() => courses.filter((course) => course.liveStatus === 'ONLINE'), [courses]);
  const serverBannerCourse = banner?.course ?? null;
  const serverBannerCourseEligible = Boolean(
    banner &&
    banner.courseId &&
    serverBannerCourse &&
    banner.courseId === serverBannerCourse.id &&
    serverBannerCourse.liveStatus === 'ONLINE' &&
    serverBannerCourse.trialEnabled &&
    !banner.invalid,
  );
  const selectedBannerCourse = useMemo(
    () => (banner?.courseId ? onlineCourses.find((course) => course.id === banner.courseId) ?? null : null),
    [banner, onlineCourses],
  );
  const bannerCourseOptions = useMemo(() => {
    const options = onlineCourses
      .filter((course) => course.trialEnabled)
      .map((course) => ({ id: course.id, code: course.code, title: course.title }));
    if (
      serverBannerCourseEligible &&
      serverBannerCourse &&
      !options.some((option) => option.id === serverBannerCourse.id)
    ) {
      options.unshift({
        id: serverBannerCourse.id,
        code: serverBannerCourse.code,
        title: serverBannerCourse.title,
      });
    }
    return options;
  }, [onlineCourses, serverBannerCourseEligible, serverBannerCourse]);
  const addedCourseIds = useMemo(
    () => new Set((popular?.items ?? []).map((item) => item.courseId)),
    [popular],
  );
  const unusedCourses = useMemo(
    () => onlineCourses.filter((course) => !addedCourseIds.has(course.id)),
    [onlineCourses, addedCourseIds],
  );
  const filteredAddCourses = useMemo(() => {
    const query = courseQuery.trim().toLowerCase();
    if (!query) return onlineCourses;
    return onlineCourses.filter(
      (course) =>
        course.code.toLowerCase().includes(query) || course.title.toLowerCase().includes(query),
    );
  }, [onlineCourses, courseQuery]);

  function setItems(items: PopularCourseItem[]) {
    setPopular((current) => current ? { ...current, items: items.map((item, index) => ({ ...item, sortOrder: index })) } : current);
  }

  function addCourse(course: CourseSummary) {
    if (!popular || popular.items.length >= POPULAR_LIMIT) return;
    if (popular.items.some((item) => item.courseId === course.id)) return;
    setItems([...popular.items, toPopularItem(course, popular.items.length)]);
    setAddPanelOpen(false);
    setCourseQuery('');
  }

  function replaceItem(index: number, course: CourseSummary) {
    if (!popular) return;
    if (popular.items.some((item, itemIndex) => itemIndex !== index && item.courseId === course.id)) return;
    setItems(popular.items.map((item, itemIndex) => (
      itemIndex === index ? toPopularItem(course, itemIndex) : item
    )));
  }

  function reorder(from: number, to: number) {
    if (!popular) return;
    const length = popular.items.length;
    if (from === to || from < 0 || to < 0 || from >= length || to >= length) return;
    const next = [...popular.items];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    setItems(next);
  }

  function move(index: number, direction: -1 | 1) {
    reorder(index, index + direction);
  }

  function dropOn(event: React.DragEvent, targetIndex: number) {
    event.preventDefault();
    const from = dragFrom;
    setDragFrom(null);
    if (from !== null) reorder(from, targetIndex);
  }

  async function publish(section: PublishSection) {
    const body = section === 'popular'
      ? (popular ? {
          section,
          popular: {
            items: popular.items.map((item, index) => ({ courseId: item.courseId, sortOrder: index })),
          },
        } : null)
      : section === 'banner'
        ? (banner ? {
            section,
            banner: {
              enabled: banner.enabled,
              courseId: banner.courseId,
              localized: banner.localized,
            },
          } : null)
        : (home ? {
            section,
            homeBanner: {
              enabled: home.enabled,
              slides: normalizeHomepageSlides(home.slides),
            },
          } : null);
    if (!body) return;
    setBusy(true);
    const result = await boRequest('/api/backoffice/operations/publish', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (result.success) {
      setNotice(courseText(locale, 'operations.ui.publishedEffectiveImmediatelyInEnvironment'));
      await fetchLoad(section, section === 'popular' ? popular : section === 'banner' ? banner : home);
    } else {
      setBusy(false);
      setNotice(courseFailureNotice(locale, courseText(locale, 'operations.ui.publishFailed'), result));
    }
  }

  async function confirmPublish() {
    const section = confirmSection;
    if (!section) return;
    setConfirmSection(null);
    await publish(section);
  }

  function updateLocalized(language: BannerLanguage, field: BannerField, value: string) {
    setBanner((current) => {
      if (!current) return current;
      const localized = { ...(current.localized ?? {}) };
      localized[language] = { ...(localized[language] ?? {}), [field]: value };
      return { ...current, localized };
    });
  }

  function updateHomeSlide(
    language: BannerLanguage,
    slideIndex: number,
    field: HomepageSlideField,
    value: string,
  ) {
    setHome((current) => {
      if (!current) return current;
      const slides = normalizeHomepageSlides(current.slides);
      slides[language] = slides[language].map((slide, index) =>
        index === slideIndex ? { ...slide, [field]: value } : slide,
      );
      return { ...current, slides };
    });
  }

  const localized = banner?.localized ?? {};
  const bannerRequired = Boolean(banner?.enabled);
  const matchesServerBannerCourse = Boolean(
    banner?.courseId &&
    serverBannerCourse &&
    banner.courseId === serverBannerCourse.id,
  );
  const bannerCourseEligible = Boolean(
    banner?.courseId &&
    (matchesServerBannerCourse
      ? serverBannerCourseEligible
      : selectedBannerCourse &&
        selectedBannerCourse.liveStatus === 'ONLINE' &&
        selectedBannerCourse.trialEnabled),
  );
  const bannerCourseMissing = bannerRequired && !bannerCourseEligible;
  const bannerFieldMissing = (language: BannerLanguage, field: BannerField) =>
    bannerRequired && !(localized[language]?.[field] ?? '').trim();
  const bannerCopyComplete = BANNER_LANGUAGES.every((language) =>
    BANNER_FIELDS.every((field) => Boolean((localized[language]?.[field] ?? '').trim())),
  );
  const bannerPublishDisabled = busy || !banner || (banner.enabled && (!bannerCourseEligible || !bannerCopyComplete));
  const popularPublishDisabled = busy || !popular || popular.items.length === 0 || popular.items.length > POPULAR_LIMIT || popular.items.some((item) => item.invalid);
  const featureCourse = banner?.courseId
    ? serverBannerCourse && serverBannerCourse.id === banner.courseId
      ? serverBannerCourse
      : selectedBannerCourse
    : null;
  const previewEntry = localized[previewLanguage] ?? {};
  const homeSlides = useMemo(() => normalizeHomepageSlides(home?.slides), [home?.slides]);
  const homeEnabled = Boolean(home?.enabled);
  const homeSlideIssue = (
    language: BannerLanguage,
    slideIndex: number,
    field: HomepageSlideField,
  ): 'required' | 'link' | null => {
    if (!homeEnabled) return null;
    const value = homeSlides[language]?.[slideIndex]?.[field] ?? '';
    if (!value.trim()) return 'required';
    if (field === 'href' && !validHomepageHref(value)) return 'link';
    return null;
  };
  const homeSlidesValid = BANNER_LANGUAGES.every((language) =>
    homeSlides[language].every((slide) =>
      HOMEPAGE_SLIDE_FIELDS.every((field) => {
        const value = slide[field] ?? '';
        if (!value.trim()) return false;
        return field !== 'href' || validHomepageHref(value);
      }),
    ),
  );
  const homePublishDisabled = busy || !home || (home.enabled && !homeSlidesValid);
  const previewHomeSlide = homeSlides[homePreviewLanguage][homePreviewSlide] ?? EMPTY_SLIDE;

  return (
    <section className="card cardGrow" style={{ overflow: 'auto' }}>
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <button type="button" style={buttonStyle} onClick={() => navigate(`/${locale}/course`)}>← {courseText(locale, 'operations.ui.courseOverview')}</button>
          <h1 style={{ margin: '10px 0 0', fontSize: 24 }}>{courseText(locale, 'operations.ui.operations')}</h1>
          <p style={{ margin: '6px 0 0', opacity: 0.7, fontSize: 13 }}>
            {courseText(locale, 'operations.ui.operationsHasNoDraftPublish')}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" style={tabStyle(tab === 'popular')} onClick={() => setTab('popular')}>{courseText(locale, 'operations.ui.popularCourses')}</button>
          <button type="button" style={tabStyle(tab === 'banner')} onClick={() => setTab('banner')}>{courseText(locale, 'operations.ui.discoveryBanner')}</button>
          <button type="button" style={tabStyle(tab === 'home')} onClick={() => setTab('home')}>{courseText(locale, 'operations.ui.homepageBanners')}</button>
        </div>
      </header>

      {notice && <p role="status" style={{ padding: 10, background: /fail|error|invalid|失败|错误/i.test(notice) ? '#FDECEC' : '#F3F7FF', borderRadius: 8, marginTop: 14 }}>{notice}</p>}

      {coursesLoadFailed && (
        <div role="alert" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', padding: 10, background: '#FDECEC', color: '#b42318', borderRadius: 8, marginTop: 12, fontSize: 13 }}>
          <span>{courseText(locale, 'operations.ui.coursesLoadFailed')}</span>
          <button type="button" style={buttonStyle} disabled={busy} onClick={() => void retryCourses()}>{courseText(locale, 'common.retry')}</button>
        </div>
      )}

      {tab === 'popular' && popular && (
        <div style={card}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <div>
              <h2 style={{ margin: 0, fontSize: 18 }}>{courseText(locale, 'operations.ui.popularCourses16')}</h2>
              <p style={{ margin: '6px 0 0', fontSize: 12, opacity: 0.65 }}>
                {courseText(locale, 'operations.ui.onlyOnlineCoursesCanBe')}
              </p>
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <button
                type="button"
                style={buttonStyle}
                aria-expanded={addPanelOpen}
                disabled={coursesLoadFailed || popular.items.length >= POPULAR_LIMIT}
                onClick={() => {
                  setAddPanelOpen((open) => !open);
                  setCourseQuery('');
                }}
              >
                {courseText(locale, 'operations.ui.addCourse')}
              </button>
              <button
                type="button"
                style={primaryBtn}
                disabled={popularPublishDisabled}
                onClick={() => setConfirmSection('popular')}
              >
                {courseText(locale, 'operations.ui.publish')}
              </button>
            </div>
          </div>

          {addPanelOpen && (
            <div style={{ border: '1px solid #E8EDF5', borderRadius: 10, padding: 12, marginTop: 12, background: '#FAFBFD' }}>
              {coursesLoadFailed && (
                <p style={{ margin: '0 0 8px', fontSize: 13, color: '#b42318' }}>
                  {courseText(locale, 'operations.ui.coursesUnavailable')}
                </p>
              )}
              <input
                value={courseQuery}
                onChange={(event) => setCourseQuery(event.target.value)}
                placeholder={courseText(locale, 'operations.ui.searchCoursesPlaceholder')}
                aria-label={courseText(locale, 'operations.ui.searchCoursesPlaceholder')}
                disabled={coursesLoadFailed}
                style={{ ...inputStyle, marginBottom: 8 }}
              />
              {!coursesLoadFailed && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 260, overflow: 'auto' }}>
                  {filteredAddCourses.map((course) => {
                    const added = addedCourseIds.has(course.id);
                    const disabled = added || popular.items.length >= POPULAR_LIMIT;
                    return (
                      <button
                        key={course.id}
                        type="button"
                        disabled={disabled}
                        onClick={() => addCourse(course)}
                        style={{
                          ...buttonStyle,
                          textAlign: 'left',
                          display: 'flex',
                          justifyContent: 'space-between',
                          gap: 8,
                          opacity: disabled ? 0.55 : 1,
                          cursor: disabled ? 'not-allowed' : 'pointer',
                          background: added ? '#EEF1F6' : '#fff',
                        }}
                      >
                        <span>{course.code} · {course.title}</span>
                        {added && <span style={{ fontSize: 12, color: '#5A6577' }}>{courseText(locale, 'operations.ui.added')}</span>}
                      </button>
                    );
                  })}
                  {filteredAddCourses.length === 0 && (
                    <p style={{ margin: 0, fontSize: 13, opacity: 0.7 }}>{courseText(locale, 'operations.ui.noMatchingCourses')}</p>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="tableScroll" style={{ marginTop: 14 }}>
            <table className="table" style={popularTable.tableStyle}>
              {popularTable.colGroup}
              <thead><tr><th>#{popularTable.resizeHandle(0)}</th><th>{courseText(locale, 'operations.ui.course')}{popularTable.resizeHandle(1)}</th><th>{courseText(locale, 'operations.ui.category')}{popularTable.resizeHandle(2)}</th><th>{courseText(locale, 'operations.ui.status')}{popularTable.resizeHandle(3)}</th><th>{popularTable.resizeHandle(4)}</th></tr></thead>
            <tbody>
              {popular.items.map((item, index) => (
                <tr
                  key={item.courseId}
                  data-testid={`popular-row-${item.courseId}`}
                  draggable
                  onDragStart={(event) => {
                    event.dataTransfer?.setData('text/plain', String(index));
                    setDragFrom(index);
                  }}
                  onDragEnd={() => setDragFrom(null)}
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={(event) => dropOn(event, index)}
                  style={item.invalid ? { background: '#FFF7F7' } : undefined}
                >
                  <td>
                    <span
                      data-testid="popular-drag-handle"
                      aria-label={courseText(locale, 'operations.ui.dragToReorder')}
                      title={courseText(locale, 'operations.ui.dragToReorder')}
                      style={{ cursor: 'grab', marginRight: 6, color: '#5A6577', userSelect: 'none' }}
                    >⋮⋮</span>
                    {index + 1}
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                      {item.coverUrl ? <img src={item.coverUrl} alt="" style={{ width: 56, height: 38, objectFit: 'cover', borderRadius: 6, border: '1px solid #E8EDF5' }} /> : <div style={{ width: 56, height: 38, borderRadius: 6, background: '#EEF1F6' }} />}
                      <div>
                        <strong>{item.title}</strong>
                        <div style={{ fontSize: 12, opacity: 0.7 }}>{item.code}</div>
                      </div>
                    </div>
                  </td>
                  <td>{item.category ? localizedName(locale, item.category) : '—'}</td>
                  <td style={{ color: item.invalid ? '#b42318' : '#1E7A3C', fontWeight: 600 }}>
                    {liveStatusLabel(locale, item.liveStatus)}{item.invalid ? ` · ${courseText(locale, 'operations.ui.replace')}` : ''}
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                      <button type="button" style={buttonStyle} aria-label={courseText(locale, 'operations.ui.moveUp')} disabled={index === 0} onClick={() => move(index, -1)}>↑</button>
                      <button type="button" style={buttonStyle} aria-label={courseText(locale, 'operations.ui.moveDown')} disabled={index === popular.items.length - 1} onClick={() => move(index, 1)}>↓</button>
                      <button type="button" style={{ ...buttonStyle, color: '#b42318' }} onClick={() => setItems(popular.items.filter((entry) => entry.courseId !== item.courseId))}>{courseText(locale, 'operations.ui.remove')}</button>
                      {item.invalid && (
                        coursesLoadFailed ? (
                          <span style={{ fontSize: 12, color: '#b42318' }}>{courseText(locale, 'operations.ui.coursesUnavailable')}</span>
                        ) : (
                          <select
                            aria-label={courseText(locale, 'operations.ui.replaceCourse')}
                            value=""
                            onChange={(event) => {
                              const replacement = unusedCourses.find((course) => course.id === event.target.value);
                              if (replacement) replaceItem(index, replacement);
                            }}
                            style={{ ...inputStyle, width: 'auto', minWidth: 170, padding: 6, fontSize: 12 }}
                          >
                            <option value="">{courseText(locale, 'operations.ui.replaceCoursePlaceholder')}</option>
                            {unusedCourses.map((course) => <option key={course.id} value={course.id}>{course.code} · {course.title}</option>)}
                          </select>
                        )
                      )}
                    </div>
                  </td>
                </tr>
              ))}
              {popular.items.length === 0 && <tr><td colSpan={5} style={{ textAlign: 'center', padding: 20, opacity: 0.7 }}>{courseText(locale, 'operations.ui.nothingConfiguredYet')}</td></tr>}
            </tbody>
            </table>
          </div>
          <PublishedMeta locale={locale} publishedAt={popular.publishedAt} publishedBy={popular.publishedBy} />
        </div>
      )}

      {tab === 'banner' && banner && (
        <div style={card}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <div>
              <h2 style={{ margin: 0, fontSize: 18 }}>{courseText(locale, 'operations.ui.discoveryBanner')}</h2>
              <p style={{ margin: '6px 0 0', fontSize: 12, opacity: 0.65 }}>
                {courseText(locale, 'operations.ui.singleInstanceNoCarouselFeatured')}
              </p>
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <label style={{ fontSize: 14 }}><input type="checkbox" checked={banner.enabled} onChange={(event) => setBanner({ ...banner, enabled: event.target.checked })} /> {courseText(locale, 'operations.ui.showBanner')}</label>
              <button
                type="button"
                style={primaryBtn}
                disabled={bannerPublishDisabled}
                onClick={() => setConfirmSection('banner')}
              >
                {courseText(locale, 'operations.ui.publish')}
              </button>
            </div>
          </div>
          {banner.enabled && (banner.invalid || banner.publishedEnabled === false) && (
            <p style={{ color: '#b42318', background: '#FDECEC', padding: '8px 12px', borderRadius: 8, fontSize: 13 }}>
              {banner.invalid && matchesServerBannerCourse
                ? courseText(locale, 'operations.ui.bannerCurrentlyHiddenCourseNot')
                : courseText(locale, 'operations.ui.bannerPublishRequired')}
            </p>
          )}

          <div style={{ marginTop: 14 }}>
            <label htmlFor="banner-course" style={{ ...labelStyle, marginTop: 0 }}>{courseText(locale, 'operations.ui.featuredCourseOnlineTrial')}</label>
            <select
              id="banner-course"
              value={banner.courseId ?? ''}
              onChange={(event) => setBanner({ ...banner, courseId: event.target.value || null })}
              style={{ ...(bannerCourseMissing ? invalidInputStyle : inputStyle), maxWidth: 520 }}
              aria-invalid={bannerCourseMissing ? 'true' : undefined}
            >
              <option value="">—</option>
              {bannerCourseOptions.map((course) => <option key={course.id} value={course.id}>{course.code} · {course.title}</option>)}
            </select>
            {bannerCourseMissing && (
              <div style={{ color: '#b42318', fontSize: 12, marginTop: 4 }}>{courseText(locale, 'operations.ui.required')}</div>
            )}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, marginTop: 8 }}>
            {BANNER_LANGUAGES.map((language) => (
              <div key={language}>
                <h3 style={{ margin: '8px 0 0', fontSize: 15 }}>
                  {courseText(locale, language === 'en-GB' ? 'operations.ui.english' : 'operations.ui.chinese')}
                </h3>
                {BANNER_FIELDS.map((field) => {
                  const value = localized[language]?.[field] ?? '';
                  const missing = bannerFieldMissing(language, field);
                  const limit = BANNER_FIELD_LIMITS[language][field];
                  const overLimit = value.length > limit;
                  const inputId = `banner-${language}-${field}`;
                  return (
                    <div key={field} style={{ marginTop: 12 }}>
                      <label htmlFor={inputId} style={{ ...labelStyle, marginTop: 0 }}>
                        {courseText(locale, BANNER_FIELD_LABELS[field])} ({courseText(locale, language === 'en-GB' ? 'operations.ui.english' : 'operations.ui.chinese')})
                      </label>
                      <input
                        id={inputId}
                        value={value}
                        onChange={(event) => updateLocalized(language, field, event.target.value)}
                        style={missing ? invalidInputStyle : inputStyle}
                        aria-invalid={missing ? 'true' : undefined}
                      />
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginTop: 4, fontSize: 12 }}>
                        <span style={{ color: '#b42318' }}>{missing ? courseText(locale, 'operations.ui.required') : ''}</span>
                        <span style={{ color: overLimit ? '#b42318' : '#5A6577' }}>
                          {value.length}/{limit}
                          {overLimit ? ` ${courseText(locale, 'operations.ui.overSuggestedLength')}` : ''}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>

          <div style={{ marginTop: 20 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
              <h3 style={{ margin: 0, fontSize: 15 }}>{courseText(locale, 'operations.ui.bannerPreview')}</h3>
              <button type="button" style={{ ...buttonStyle, fontWeight: previewLanguage === 'en-GB' ? 700 : 400 }} onClick={() => setPreviewLanguage('en-GB')}>EN</button>
              <button type="button" style={{ ...buttonStyle, fontWeight: previewLanguage === 'zh-CN' ? 700 : 400 }} onClick={() => setPreviewLanguage('zh-CN')}>{courseText(locale, 'operations.ui.chinese')}</button>
            </div>
            <div
              style={{
                borderRadius: 16,
                padding: 24,
                color: '#fff',
                minHeight: 220,
                background: 'linear-gradient(135deg, #1D2B50, #2B58C8)',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'flex-end',
                gap: 10,
              }}
            >
              <div style={{ fontSize: 26, fontWeight: 700 }}>{previewEntry.headline || courseText(locale, 'operations.ui.headline')}</div>
              <div style={{ fontSize: 15, opacity: 0.9 }}>{previewEntry.subheading || courseText(locale, 'operations.ui.subheading')}</div>
              <div style={{ alignSelf: 'flex-start', marginTop: 6, padding: '8px 16px', borderRadius: 999, background: '#fff', color: '#1D2B50', fontWeight: 700, fontSize: 13 }}>
                {previewEntry.buttonLabel || courseText(locale, 'operations.ui.startTrial')}
              </div>
              {featureCourse && <div style={{ fontSize: 12, opacity: 0.8 }}>{featureCourse.code} · {featureCourse.title}</div>}
            </div>
          </div>

          <PublishedMeta locale={locale} publishedAt={banner.publishedAt} publishedBy={banner.publishedBy} />
        </div>
      )}

      {tab === 'home' && home && (
        <div style={card}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <div>
              <h2 style={{ margin: 0, fontSize: 18 }}>{courseText(locale, 'operations.ui.homepageBanner')}</h2>
              <p style={{ margin: '6px 0 0', fontSize: 12, opacity: 0.65 }}>
                {courseText(locale, 'operations.ui.homepageBannerDescription')}
              </p>
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <label style={{ fontSize: 14 }}>
                <input
                  type="checkbox"
                  checked={home.enabled}
                  onChange={(event) => setHome({ ...home, enabled: event.target.checked })}
                />{' '}
                {courseText(locale, 'operations.ui.showHomepageBanner')}
              </label>
              <button
                type="button"
                style={primaryBtn}
                disabled={homePublishDisabled}
                onClick={() => setConfirmSection('home-banner')}
              >
                {courseText(locale, 'operations.ui.publish')}
              </button>
            </div>
          </div>
          <p style={{ margin: '10px 0 0', fontSize: 12, opacity: 0.65 }}>
            {courseText(locale, 'operations.ui.homepageBannerImagesNote')}
          </p>

          {Array.from({ length: HOMEPAGE_SLIDE_COUNT }, (_, slideIndex) => {
            const slideLabel = courseText(locale, 'operations.ui.slide', { index: slideIndex + 1 });
            return (
              <section
                key={slideIndex}
                data-testid={`home-slide-${slideIndex + 1}`}
                aria-label={slideLabel}
                style={{ border: '1px solid #E8EDF5', borderRadius: 12, padding: 16, marginTop: 16 }}
              >
                <h3 style={{ margin: 0, fontSize: 15 }}>{slideLabel}</h3>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
                  {BANNER_LANGUAGES.map((language) => (
                    <div key={language}>
                      <h4 style={{ margin: '8px 0 0', fontSize: 14 }}>
                        {courseText(locale, language === 'en-GB' ? 'operations.ui.english' : 'operations.ui.chinese')}
                      </h4>
                      {HOMEPAGE_SLIDE_FIELDS.map((field) => {
                        const value = homeSlides[language][slideIndex]?.[field] ?? '';
                        const issue = homeSlideIssue(language, slideIndex, field);
                        const limit = HOMEPAGE_FIELD_LIMITS[language][field];
                        const overLimit = value.length > limit;
                        const inputId = `home-slide-${slideIndex}-${language}-${field}`;
                        return (
                          <div key={field} style={{ marginTop: 10 }}>
                            <label htmlFor={inputId} style={{ ...labelStyle, marginTop: 0 }}>
                              {courseText(locale, HOMEPAGE_FIELD_LABELS[field])} ({courseText(locale, language === 'en-GB' ? 'operations.ui.english' : 'operations.ui.chinese')})
                            </label>
                            <input
                              id={inputId}
                              value={value}
                              onChange={(event) => updateHomeSlide(language, slideIndex, field, event.target.value)}
                              style={issue ? invalidInputStyle : inputStyle}
                              aria-invalid={issue ? 'true' : undefined}
                            />
                            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginTop: 4, fontSize: 12 }}>
                              <span style={{ color: '#b42318' }}>
                                {issue === 'required'
                                  ? courseText(locale, 'operations.ui.required')
                                  : issue === 'link'
                                    ? courseText(locale, 'operations.ui.linkInvalid')
                                    : ''}
                              </span>
                              <span style={{ color: overLimit ? '#b42318' : '#5A6577' }}>
                                {value.length}/{limit}
                                {overLimit ? ` ${courseText(locale, 'operations.ui.overSuggestedLength')}` : ''}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>
              </section>
            );
          })}

          <div style={{ marginTop: 20 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
              <h3 style={{ margin: 0, fontSize: 15 }}>{courseText(locale, 'operations.ui.homepageBannerPreview')}</h3>
              {BANNER_LANGUAGES.map((language) => (
                <button
                  key={language}
                  type="button"
                  style={{ ...buttonStyle, fontWeight: homePreviewLanguage === language ? 700 : 400 }}
                  onClick={() => setHomePreviewLanguage(language)}
                >
                  {language === 'en-GB' ? 'EN' : courseText(locale, 'operations.ui.chinese')}
                </button>
              ))}
              {Array.from({ length: HOMEPAGE_SLIDE_COUNT }, (_, index) => (
                <button
                  key={index}
                  type="button"
                  style={{ ...buttonStyle, fontWeight: homePreviewSlide === index ? 700 : 400 }}
                  onClick={() => setHomePreviewSlide(index)}
                >
                  {courseText(locale, 'operations.ui.slide', { index: index + 1 })}
                </button>
              ))}
            </div>
            <div
              data-testid="home-banner-preview"
              data-slide={homePreviewSlide + 1}
              data-language={homePreviewLanguage}
              style={{
                borderRadius: 16,
                padding: 24,
                color: '#fff',
                minHeight: 220,
                backgroundImage: `linear-gradient(135deg, rgba(29, 43, 80, 0.72), rgba(43, 88, 200, 0.55)), url(${HOMEPAGE_SLIDE_BACKGROUNDS[homePreviewSlide]})`,
                backgroundSize: 'cover',
                backgroundPosition: 'center',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'flex-end',
                gap: 10,
              }}
            >
              <div style={{ fontSize: 26, fontWeight: 700 }}>{previewHomeSlide.title || courseText(locale, 'operations.ui.title')}</div>
              <div style={{ fontSize: 15, opacity: 0.9 }}>{previewHomeSlide.text || courseText(locale, 'operations.ui.text')}</div>
              <div style={{ alignSelf: 'flex-start', marginTop: 6, padding: '8px 16px', borderRadius: 999, background: '#fff', color: '#1D2B50', fontWeight: 700, fontSize: 13 }}>
                {previewHomeSlide.cta || courseText(locale, 'operations.ui.buttonLabel')}
              </div>
            </div>
          </div>

          <PublishedMeta locale={locale} publishedAt={home.publishedAt} publishedBy={home.publishedBy} />
        </div>
      )}

      {confirmSection && (
        <Modal
          title={courseText(locale, 'operations.ui.confirmPublishTitle')}
          onClose={() => {
            if (!busy) setConfirmSection(null);
          }}
        >
          <p style={{ margin: '0 0 16px', fontSize: 14, color: '#25314C' }}>
            {confirmSection === 'popular'
              ? courseText(locale, 'operations.ui.confirmPublishPopular')
              : confirmSection === 'banner'
                ? courseText(locale, 'operations.ui.confirmPublishBanner')
                : courseText(locale, 'operations.ui.confirmPublishHomepageBanner')}
          </p>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" style={buttonStyle} disabled={busy} onClick={() => setConfirmSection(null)}>
              {courseText(locale, 'common.cancel')}
            </button>
            <button type="button" style={primaryBtn} disabled={busy} onClick={() => void confirmPublish()}>
              {courseText(locale, 'operations.ui.confirmPublish')}
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
