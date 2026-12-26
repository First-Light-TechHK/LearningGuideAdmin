import './support/dom'

import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import type {
  CourseSummary,
  DiscoveryBanner,
  HomepageBanners,
  HomepageSlides,
  PopularCourseItem,
  PopularCourses,
} from '../src/backoffice/contracts/course'
import { OperationsPage } from '../src/backoffice/pages/OperationsPage'
import { deferred, installFakeServer, type FakeServer } from './support/helpdesk-fake'

let fake: FakeServer | null = null

afterEach(() => {
  cleanup()
  fake?.restore()
  fake = null
})

function course(id: string, overrides: Partial<CourseSummary> = {}): CourseSummary {
  return {
    id,
    code: id.toUpperCase(),
    slug: id,
    title: `Course ${id}`,
    subtitle: null,
    category: {
      id: 'cat-1',
      name: 'Category',
      localized: { 'en-GB': { name: 'Category' }, 'zh-CN': { name: '分类' } },
    },
    learningMode: 'TEXT_ONLY',
    learningLanguages: ['en-GB'],
    lessonCount: 1,
    lifecycleStatus: 'LIVE',
    liveStatus: 'ONLINE',
    liveVersionId: 'v1',
    hasDraft: false,
    trialEnabled: true,
    published: true,
    updatedAt: '2026-12-24T00:00:00.000Z',
    ...overrides,
  }
}

function popularItem(id: string, overrides: Partial<PopularCourseItem> = {}): PopularCourseItem {
  return {
    courseId: id,
    sortOrder: 0,
    code: id.toUpperCase(),
    title: `Course ${id}`,
    category: {
      id: 'cat-1',
      name: 'Category',
      localized: { 'en-GB': { name: 'Category' }, 'zh-CN': { name: '分类' } },
    },
    liveStatus: 'ONLINE',
    trialEnabled: true,
    coverUrl: null,
    invalid: false,
    ...overrides,
  }
}

function banner(overrides: Partial<DiscoveryBanner> = {}): DiscoveryBanner {
  return {
    enabled: false,
    courseId: null,
    localized: null,
    publishedAt: null,
    publishedBy: null,
    invalid: false,
    course: null,
    ...overrides,
  }
}

function emptySlides(): HomepageSlides {
  const empty = () => ({ title: '', text: '', cta: '', href: '' })
  return { 'en-GB': [empty(), empty(), empty()], 'zh-CN': [empty(), empty(), empty()] }
}

function homepageBanners(overrides: Partial<HomepageBanners> = {}): HomepageBanners {
  return {
    enabled: false,
    slides: emptySlides(),
    publishedAt: null,
    publishedBy: null,
    ...overrides,
  }
}

const HOMEPAGE_COPY: HomepageSlides = {
  'en-GB': [
    { title: 'English slide 1', text: 'English text 1', cta: 'English CTA 1', href: '/courses' },
    { title: 'English slide 2', text: 'English text 2', cta: 'English CTA 2', href: '/courses?tab=two' },
    { title: 'English slide 3', text: 'English text 3', cta: 'English CTA 3', href: 'https://example.com/join' },
  ],
  'zh-CN': [
    { title: '中文轮播 1', text: '中文正文 1', cta: '中文按钮 1', href: '/zh/courses' },
    { title: '中文轮播 2', text: '中文正文 2', cta: '中文按钮 2', href: '/zh/courses?tab=two' },
    { title: '中文轮播 3', text: '中文正文 3', cta: '中文按钮 3', href: 'https://example.com/zh-join' },
  ],
}

const BANNER_SERVER_COURSE = {
  id: 'course-101',
  code: 'C101',
  title: 'Course 101',
  liveStatus: 'ONLINE',
  trialEnabled: true,
  coverUrl: null,
}

type PublishHandler = (
  body: unknown,
) => Response | { status?: number; data?: unknown; error?: string }

function renderPage(options: {
  locale?: 'en-GB' | 'zh-CN'
  popular?: PopularCourses
  banner?: DiscoveryBanner
  home?: HomepageBanners
  courses?: CourseSummary[]
  coursesPages?: CourseSummary[][]
  coursesFail?: boolean | number[]
  publish?: PublishHandler
}) {
  fake = installFakeServer()
  const courses = options.courses ?? []
  fake.on('GET', '/api/backoffice/operations/popular-courses', {
    data: options.popular ?? { items: [], publishedAt: null, publishedBy: null },
  })
  fake.on('GET', '/api/backoffice/operations/discovery-banner', {
    data: options.banner ?? banner(),
  })
  fake.on('GET', '/api/backoffice/operations/homepage-banners', {
    data: options.home ?? homepageBanners(),
  })
  fake.on('GET', '/api/backoffice/courses', (call) => {
    const page = Number(call.query.get('page') ?? '1')
    if (options.coursesFail === true || (Array.isArray(options.coursesFail) && options.coursesFail.includes(page))) {
      return { status: 500, error: 'INTERNAL_ERROR' }
    }
    const pageList = options.coursesPages ?? [courses]
    const pageCourses = pageList[page - 1] ?? []
    const allCourses = pageList.flat()
    return {
      data: {
        courses: pageCourses,
        total: allCourses.length,
        page,
        pages: Math.max(1, pageList.length),
        counts: {
          total: allCourses.length,
          draft: 0,
          published: 0,
          online: allCourses.filter((item) => item.liveStatus === 'ONLINE').length,
          hidden: 0,
          offline: 0,
          notPublished: 0,
        },
      },
    }
  })
  fake.on('POST', '/api/backoffice/operations/publish', (call) => {
    if (options.publish) return options.publish(call.body)
    return { data: { publishedAt: '2026-12-25T00:00:00.000Z', section: 'popular' } }
  })

  render(
    <MemoryRouter initialEntries={[`/${options.locale ?? 'en-GB'}/operations`]}>
      <Routes>
        <Route path="/:locale/operations" element={<OperationsPage />} />
      </Routes>
    </MemoryRouter>,
  )
  return { fake }
}

const BANNER_COPY = {
  en: { headline: 'English headline', subheading: 'English subheading', buttonLabel: 'Start now' },
  zh: { headline: '中文标题', subheading: '中文副标题', buttonLabel: '开始' },
}

test('publishing an invalid configuration explains OPERATIONS_INVALID in Chinese instead of INTERNAL_ERROR', async () => {
  renderPage({
    locale: 'zh-CN',
    popular: {
      items: [popularItem('course-a')],
      publishedAt: null,
      publishedBy: null,
    },
    banner: banner(),
    courses: [course('course-a')],
    publish: () => new Response(
      JSON.stringify({
        success: false,
        data: null,
        error: { code: 'OPERATIONS_INVALID', message: 'Popular Courses must contain 1–6 courses before publishing.' },
      }),
      { status: 409, headers: { 'content-type': 'application/json' } },
    ),
  })

  await screen.findByTestId('popular-row-course-a')
  const publishButton = screen.getByRole('button', { name: '发布' })
  await waitFor(() => {
    assert.equal((publishButton as HTMLButtonElement).disabled, false)
  })
  fireEvent.click(publishButton)

  const dialog = await screen.findByRole('dialog')
  fireEvent.click(within(dialog).getByRole('button', { name: '确认发布' }))

  const status = await screen.findByRole('status')
  await waitFor(() => {
    assert.match(status.textContent ?? '', /^发布失败[:：]\s*运营位还不能发布/)
  })
  const notice = status.textContent ?? ''
  assert.match(notice, /OPERATIONS_INVALID/)
  assert.match(notice, /HTTP 409/)
  assert.doesNotMatch(notice, /INTERNAL_ERROR/)
  assert.doesNotMatch(notice, /Popular Courses must contain/)
  assert.match(status.style.background, /#FDECEC|rgb\(253,\s*236,\s*236\)/i)
})

test('publish requires confirmation and sends the current Popular Courses form', async () => {
  const { fake: server } = renderPage({
    popular: {
      items: [
        popularItem('course-b', { sortOrder: 0 }),
        popularItem('course-a', { sortOrder: 1 }),
      ],
      publishedAt: '2026-12-24T08:00:00.000Z',
      publishedBy: 'alice',
    },
    banner: banner(),
    courses: [course('course-a'), course('course-b')],
  })

  await screen.findByTestId('popular-row-course-b')
  assert.equal(screen.queryByRole('button', { name: 'Save' }), null)
  const publishedLine = screen.getByText(/Last published/)
  assert.match(publishedLine.textContent ?? '', /alice/)

  const publishButton = screen.getByRole('button', { name: 'Publish' })
  fireEvent.click(publishButton)
  let dialog = await screen.findByRole('dialog')
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
  await waitFor(() => {
    assert.equal(screen.queryByRole('dialog'), null)
  })
  assert.equal(server.callsTo('POST', '/api/backoffice/operations/publish').length, 0)

  fireEvent.click(publishButton)
  dialog = await screen.findByRole('dialog')
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm publish' }))
  await screen.findByRole('status')

  const calls = server.callsTo('POST', '/api/backoffice/operations/publish')
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].body, {
    section: 'popular',
    popular: {
      items: [
        { courseId: 'course-b', sortOrder: 0 },
        { courseId: 'course-a', sortOrder: 1 },
      ],
    },
  })
})

test('publishing Popular Courses keeps unsubmitted Discovery and Homepage Banner edits', async () => {
  const popular = { items: [popularItem('course-a')], publishedAt: null, publishedBy: null }
  renderPage({
    popular,
    courses: [course('course-a')],
    home: homepageBanners({ enabled: true, slides: HOMEPAGE_COPY }),
    publish: () => {
      Object.assign(popular, { publishedBy: 'alice', publishedAt: '2026-12-25T00:00:00.000Z' })
      return { data: { section: 'popular' } }
    },
  })
  await screen.findByTestId('popular-row-course-a')
  const openTab = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  openTab('Homepage Banner')
  const title = () => within(screen.getByTestId('home-slide-1')).getByLabelText('Title (English)') as HTMLInputElement
  fireEvent.change(title(), { target: { value: 'Unpublished slide' } })
  openTab('Discovery Banner')
  const headline = () => screen.getByLabelText('Headline (English)') as HTMLInputElement
  fireEvent.change(headline(), { target: { value: 'Unpublished headline' } })
  openTab('Popular Courses')
  fireEvent.click(screen.getByRole('button', { name: 'Publish' }))
  const dialog = await screen.findByRole('dialog')
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm publish' }))
  await screen.findByText(/alice/)
  openTab('Discovery Banner')
  const savedHeadline = headline().value
  openTab('Homepage Banner')
  assert.deepEqual([savedHeadline, title().value], ['Unpublished headline', 'Unpublished slide'])
})

const published = { publishedBy: 'alice', publishedAt: '2026-12-25T00:00:00.000Z' }

async function confirmCurrentPublish() {
  fireEvent.click(screen.getByRole('button', { name: 'Publish' }))
  const dialog = await screen.findByRole('dialog')
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm publish' }))
}

test('Discovery keeps edits typed during the publish request and updates its publication details', async () => {
  const { fake: server } = renderPage({ banner: banner() })
  fireEvent.click(screen.getByRole('button', { name: 'Discovery Banner' }))
  const headline = await screen.findByLabelText('Headline (English)') as HTMLInputElement
  const pending = deferred<{ data: { section: string } }>()
  server.on('POST', '/api/backoffice/operations/publish', () => pending.promise)
  server.on('GET', '/api/backoffice/operations/discovery-banner', {
    data: banner({ ...published, localized: { 'en-GB': { headline: 'Submitted' } } }),
  })
  fireEvent.change(headline, { target: { value: 'Submitted' } })
  await confirmCurrentPublish()
  fireEvent.change(headline, { target: { value: 'Next draft' } })
  pending.resolve({ data: { section: 'banner' } })
  await screen.findByText(/alice/)
  assert.equal(headline.value, 'Next draft')
})

test('Homepage keeps edits made during readback and leaves Popular Courses draggable', async () => {
  const { fake: server } = renderPage({
    popular: { items: [popularItem('course-a')], publishedAt: null, publishedBy: null },
    home: homepageBanners({ enabled: true, slides: HOMEPAGE_COPY }),
  })
  await screen.findByTestId('popular-row-course-a')
  const openTab = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  openTab('Homepage Banner')
  const title = () => within(screen.getByTestId('home-slide-1')).getByLabelText('Title (English)') as HTMLInputElement
  const pending = deferred<{ data: HomepageBanners }>()
  server.on('GET', '/api/backoffice/operations/homepage-banners', () => pending.promise)
  await confirmCurrentPublish()
  await screen.findByRole('status')
  fireEvent.change(title(), { target: { value: 'Next slide' } })
  openTab('Popular Courses')
  const canDrag = screen.getByTestId('popular-row-course-a').draggable
  openTab('Homepage Banner')
  pending.resolve({ data: homepageBanners({ ...published, enabled: true, slides: HOMEPAGE_COPY }) })
  await screen.findByText(/alice/)
  assert.deepEqual([title().value, canDrag], ['Next slide', true])
})

test('Popular Courses keeps the new drag order when the previous publication returns', async () => {
  const items = [popularItem('course-a'), popularItem('course-b', { sortOrder: 1 })]
  const { fake: server } = renderPage({ popular: { items, publishedAt: null, publishedBy: null } })
  const first = await screen.findByTestId('popular-row-course-a')
  const pending = deferred<{ data: PopularCourses }>()
  server.on('GET', '/api/backoffice/operations/popular-courses', () => pending.promise)
  await confirmCurrentPublish()
  await screen.findByRole('status')
  const second = screen.getByTestId('popular-row-course-b')
  const canDrag = second.draggable
  fireEvent.dragStart(second)
  fireEvent.dragOver(first)
  fireEvent.drop(first)
  pending.resolve({ data: { ...published, items } })
  await screen.findByText(/alice/)
  assert.equal(canDrag, true)
  assert.deepEqual(screen.getAllByTestId(/^popular-row-/).map(row => row.dataset.testid),
    ['popular-row-course-b', 'popular-row-course-a'])
})

test('Banner renders EN and Chinese side by side, marks missing fields, and only warns on suggested length', async () => {
  const { fake: server } = renderPage({
    popular: { items: [popularItem('course-a')], publishedAt: null, publishedBy: null },
    banner: banner({ enabled: true, courseId: null, localized: null }),
    courses: [
      course('course-a'),
      course('course-b'),
      course('course-hidden', { liveStatus: 'HIDDEN' }),
      course('course-no-trial', { trialEnabled: false }),
    ],
  })

  fireEvent.click(screen.getByRole('button', { name: 'Discovery Banner' }))
  await screen.findByLabelText('Featured course (Online + Trial)')

  const publishButton = screen.getByRole('button', { name: 'Publish' }) as HTMLButtonElement
  const courseSelect = screen.getByLabelText('Featured course (Online + Trial)') as HTMLSelectElement
  const fieldLabels = [
    'Headline (English)',
    'Subheading (English)',
    'Button label (English)',
    'Headline (Chinese)',
    'Subheading (Chinese)',
    'Button label (Chinese)',
  ]
  const fields = fieldLabels.map((label) => screen.getByLabelText(label) as HTMLInputElement)

  assert.equal(publishButton.disabled, true)
  assert.equal(courseSelect.getAttribute('aria-invalid'), 'true')
  for (const field of fields) assert.equal(field.getAttribute('aria-invalid'), 'true')
  assert.ok(screen.getAllByText('Required').length >= 7)

  const optionValues = Array.from(courseSelect.querySelectorAll('option')).map((option) => option.value)
  assert.deepEqual(optionValues, ['', 'course-a', 'course-b'])

  fireEvent.change(courseSelect, { target: { value: 'course-a' } })
  const values = [BANNER_COPY.en, BANNER_COPY.zh]
  for (const [index, field] of fields.entries()) {
    const languageIndex = index < 3 ? 0 : 1
    const fieldIndex = index % 3
    const fieldName = ['headline', 'subheading', 'buttonLabel'][fieldIndex] as keyof typeof BANNER_COPY.en
    fireEvent.change(field, { target: { value: values[languageIndex][fieldName] } })
  }
  await waitFor(() => {
    assert.equal(publishButton.disabled, false)
  })
  assert.equal(courseSelect.getAttribute('aria-invalid'), null)
  for (const field of fields) assert.equal(field.getAttribute('aria-invalid'), null)

  const headlineEn = screen.getByLabelText('Headline (English)') as HTMLInputElement
  fireEvent.change(headlineEn, { target: { value: 'a'.repeat(40) } })
  assert.equal(screen.queryByText(/Exceeds recommended length/), null)
  assert.equal(publishButton.disabled, false)

  fireEvent.change(headlineEn, { target: { value: 'a'.repeat(41) } })
  assert.match(screen.getByText('41/40 Exceeds recommended length').textContent ?? '', /41\/40/)
  assert.equal(publishButton.disabled, false)

  fireEvent.click(screen.getByRole('button', { name: 'Chinese' }))
  assert.ok(screen.getByText('中文标题'))
  assert.ok(screen.getByText('中文副标题'))

  fireEvent.click(publishButton)
  const dialog = await screen.findByRole('dialog')
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm publish' }))
  await screen.findByRole('status')

  const calls = server.callsTo('POST', '/api/backoffice/operations/publish')
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].body, {
    section: 'banner',
    banner: {
      enabled: true,
      courseId: 'course-a',
      localized: {
        'en-GB': {
          ...BANNER_COPY.en,
          headline: 'a'.repeat(41),
        },
        'zh-CN': BANNER_COPY.zh,
      },
    },
  })
})

test('Banner publish is available when hidden and sends the current Banner form after confirmation', async () => {
  const { fake: server } = renderPage({
    popular: { items: [], publishedAt: null, publishedBy: null },
    banner: banner({
      enabled: false,
      courseId: null,
      localized: null,
      publishedAt: '2026-12-24T08:00:00.000Z',
      publishedBy: 'carol',
    }),
    courses: [course('course-a')],
  })

  fireEvent.click(screen.getByRole('button', { name: 'Discovery Banner' }))
  const publishButton = await screen.findByRole('button', { name: 'Publish' })
  await waitFor(() => {
    assert.equal((publishButton as HTMLButtonElement).disabled, false)
  })
  assert.match(screen.getByText(/Last published/).textContent ?? '', /carol/)

  fireEvent.click(publishButton)
  const dialog = await screen.findByRole('dialog')
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm publish' }))
  await screen.findByRole('status')

  const calls = server.callsTo('POST', '/api/backoffice/operations/publish')
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].body, {
    section: 'banner',
    banner: { enabled: false, courseId: null, localized: null },
  })
})

test('Popular Courses add panel searches online courses only and keeps added courses disabled', async () => {
  renderPage({
    popular: {
      items: [popularItem('course-a', { sortOrder: 0 })],
      publishedAt: null,
      publishedBy: null,
    },
    banner: banner(),
    courses: [
      course('course-a'),
      course('course-b'),
      course('course-c'),
      course('course-hidden', { liveStatus: 'HIDDEN' }),
      course('course-offline', { liveStatus: 'OFFLINE' }),
    ],
  })

  await screen.findByTestId('popular-row-course-a')
  const addButton = screen.getByRole('button', { name: '+ Add course' })
  fireEvent.click(addButton)

  const search = screen.getByPlaceholderText('Search by course code or title')
  assert.equal(screen.queryByRole('button', { name: /COURSE-HIDDEN/ }), null)
  assert.equal(screen.queryByRole('button', { name: /COURSE-OFFLINE/ }), null)
  const addedA = screen.getByRole('button', { name: /COURSE-A/ }) as HTMLButtonElement
  assert.equal(addedA.disabled, true)
  assert.match(addedA.textContent ?? '', /Added/)

  fireEvent.change(search, { target: { value: 'course-b' } })
  const candidateB = screen.getByRole('button', { name: /COURSE-B/ }) as HTMLButtonElement
  assert.equal(candidateB.disabled, false)
  assert.equal(screen.queryByRole('button', { name: /COURSE-C/ }), null)

  fireEvent.change(search, { target: { value: 'zzz' } })
  assert.ok(screen.getByText('No matching courses.'))

  fireEvent.change(search, { target: { value: 'COURSE-B' } })
  fireEvent.click(screen.getByRole('button', { name: /COURSE-B/ }))
  assert.equal(screen.queryByPlaceholderText('Search by course code or title'), null)
  const addedRow = await screen.findByTestId('popular-row-course-b')
  assert.match(addedRow.textContent ?? '', /Course course-b/)
})

test('Popular Courses disables adding at 6 courses but still allows publishing a full valid list', async () => {
  const items = Array.from({ length: 6 }, (_, index) =>
    popularItem(`course-${index}`, { sortOrder: index }),
  )
  renderPage({
    popular: { items, publishedAt: null, publishedBy: null },
    banner: banner(),
    courses: items.map((item) => course(item.courseId)),
  })

  await screen.findByTestId('popular-row-course-0')
  const addButton = screen.getByRole('button', { name: '+ Add course' }) as HTMLButtonElement
  assert.equal(addButton.disabled, true)
  const publishButton = screen.getByRole('button', { name: 'Publish' }) as HTMLButtonElement
  assert.equal(publishButton.disabled, false)
})

test('invalid Popular Courses row can be replaced in place and blocks Publish until replaced', async () => {
  renderPage({
    popular: {
      items: [
        popularItem('course-hidden', {
          sortOrder: 0,
          code: 'HIDDEN',
          title: 'Hidden course',
          liveStatus: 'HIDDEN',
          invalid: true,
        }),
        popularItem('course-a', { sortOrder: 1 }),
      ],
      publishedAt: null,
      publishedBy: null,
    },
    banner: banner(),
    courses: [course('course-a'), course('course-b'), course('course-c')],
  })

  await screen.findByTestId('popular-row-course-hidden')
  const publishButton = screen.getByRole('button', { name: 'Publish' }) as HTMLButtonElement
  assert.equal(publishButton.disabled, true)

  const replace = screen.getByLabelText('Replace course') as HTMLSelectElement
  assert.deepEqual(
    Array.from(replace.querySelectorAll('option')).map((option) => option.value),
    ['', 'course-b', 'course-c'],
  )

  fireEvent.change(replace, { target: { value: 'course-b' } })
  await screen.findByTestId('popular-row-course-b')
  assert.equal(screen.queryByTestId('popular-row-course-hidden'), null)
  assert.equal(screen.queryByLabelText('Replace course'), null)

  const rows = screen.getAllByTestId(/^popular-row-/)
  assert.deepEqual(
    rows.map((row) => row.getAttribute('data-testid')),
    ['popular-row-course-b', 'popular-row-course-a'],
  )
  assert.match(rows[0].textContent ?? '', /Course course-b/)
  assert.equal(publishButton.disabled, false)
})

test('Popular Courses rows reorder by drag events and by the accessible move buttons', async () => {
  renderPage({
    popular: {
      items: [
        popularItem('course-a', { sortOrder: 0 }),
        popularItem('course-b', { sortOrder: 1 }),
        popularItem('course-c', { sortOrder: 2 }),
      ],
      publishedAt: null,
      publishedBy: null,
    },
    banner: banner(),
    courses: [course('course-a'), course('course-b'), course('course-c')],
  })

  await screen.findByTestId('popular-row-course-a')
  const handles = screen.getAllByTestId('popular-drag-handle')
  fireEvent.dragStart(handles[2])
  const rowA = screen.getByTestId('popular-row-course-a')
  fireEvent.dragOver(rowA)
  fireEvent.drop(rowA)

  await waitFor(() => {
    const order = screen
      .getAllByTestId(/^popular-row-/)
      .map((row) => row.getAttribute('data-testid'))
    assert.deepEqual(order, [
      'popular-row-course-c',
      'popular-row-course-a',
      'popular-row-course-b',
    ])
  })

  const moveUpButtons = screen.getAllByLabelText('Move up')
  fireEvent.click(moveUpButtons[2])
  await waitFor(() => {
    const order = screen
      .getAllByTestId(/^popular-row-/)
      .map((row) => row.getAttribute('data-testid'))
    assert.deepEqual(order, [
      'popular-row-course-c',
      'popular-row-course-b',
      'popular-row-course-a',
    ])
  })
})

function fillHomepage(cards: HTMLElement[], slides: HomepageSlides) {
  const enLabels = ['Title (English)', 'Text (English)', 'Button label (English)', 'Link (English)']
  const zhLabels = ['Title (Chinese)', 'Text (Chinese)', 'Button label (Chinese)', 'Link (Chinese)']
  const fields = ['title', 'text', 'cta', 'href'] as const
  cards.forEach((cardElement, slideIndex) => {
    enLabels.forEach((label, fieldIndex) => {
      fireEvent.change(within(cardElement).getByLabelText(label), {
        target: { value: slides['en-GB'][slideIndex][fields[fieldIndex]] },
      })
    })
    zhLabels.forEach((label, fieldIndex) => {
      fireEvent.change(within(cardElement).getByLabelText(label), {
        target: { value: slides['zh-CN'][slideIndex][fields[fieldIndex]] },
      })
    })
  })
}

test('Popular Courses loads every course page and Replace and Add can use a second-page course', async () => {
  const secondPageCourse = course('course-101', { code: 'C101', title: 'Course 101' })
  const { fake: server } = renderPage({
    popular: {
      items: [
        popularItem('course-hidden', {
          sortOrder: 0,
          code: 'HIDDEN',
          title: 'Hidden course',
          liveStatus: 'HIDDEN',
          invalid: true,
        }),
        popularItem('course-a', { sortOrder: 1 }),
      ],
      publishedAt: null,
      publishedBy: null,
    },
    banner: banner(),
    coursesPages: [[course('course-a')], [course('course-b'), secondPageCourse]],
  })

  await screen.findByTestId('popular-row-course-hidden')
  const courseCalls = server.callsTo('GET', '/api/backoffice/courses')
  assert.deepEqual(
    courseCalls.map((call) => call.query.get('page')),
    ['1', '2'],
  )
  assert.ok(courseCalls.every((call) => call.query.get('pageSize') === '100' && call.path === '/api/backoffice/courses'))

  const replace = screen.getByLabelText('Replace course') as HTMLSelectElement
  assert.deepEqual(
    Array.from(replace.querySelectorAll('option')).map((option) => option.value),
    ['', 'course-b', 'course-101'],
  )

  fireEvent.click(screen.getByRole('button', { name: '+ Add course' }))
  fireEvent.change(screen.getByPlaceholderText('Search by course code or title'), {
    target: { value: '101' },
  })
  assert.equal((screen.getByRole('button', { name: /C101 · Course 101/ }) as HTMLButtonElement).disabled, false)
  fireEvent.click(screen.getByRole('button', { name: '+ Add course' }))

  fireEvent.change(screen.getByLabelText('Replace course'), { target: { value: 'course-101' } })
  const replacementRow = await screen.findByTestId('popular-row-course-101')
  assert.match(replacementRow.textContent ?? '', /Course 101/)
  assert.equal(screen.queryByTestId('popular-row-course-hidden'), null)
})

test('Banner with a saved course outside the loaded course list still validates against server banner.course', async () => {
  const { fake: server } = renderPage({
    banner: banner({
      enabled: true,
      courseId: 'course-101',
      localized: {
        'en-GB': BANNER_COPY.en,
        'zh-CN': BANNER_COPY.zh,
      },
      invalid: false,
      course: BANNER_SERVER_COURSE,
    }),
    coursesPages: [[course('course-a')], [course('course-b')]],
  })

  await screen.findByText('Popular Courses (1–6)')
  assert.deepEqual(
    server.callsTo('GET', '/api/backoffice/courses').map((call) => call.query.get('page')),
    ['1', '2'],
  )
  fireEvent.click(screen.getByRole('button', { name: 'Discovery Banner' }))
  const publishButton = (await screen.findByRole('button', { name: 'Publish' })) as HTMLButtonElement
  const courseSelect = screen.getByLabelText('Featured course (Online + Trial)') as HTMLSelectElement
  await waitFor(() => {
    assert.equal(publishButton.disabled, false)
  })
  assert.equal(courseSelect.value, 'course-101')
  const synthetic = courseSelect.querySelector('option[value="course-101"]')
  assert.equal(synthetic?.textContent, 'C101 · Course 101')
  assert.equal(courseSelect.getAttribute('aria-invalid'), null)
})

test('Banner Publish stays available when the course list request fails', async () => {
  renderPage({
    banner: banner({
      enabled: true,
      courseId: 'course-101',
      localized: {
        'en-GB': BANNER_COPY.en,
        'zh-CN': BANNER_COPY.zh,
      },
      invalid: false,
      course: BANNER_SERVER_COURSE,
    }),
    coursesFail: true,
  })

  await screen.findByText('Popular Courses (1–6)')
  assert.match(screen.getByRole('alert').textContent ?? '', /Some courses could not be loaded/)
  fireEvent.click(screen.getByRole('button', { name: 'Discovery Banner' }))
  const publishButton = (await screen.findByRole('button', { name: 'Publish' })) as HTMLButtonElement
  const courseSelect = screen.getByLabelText('Featured course (Online + Trial)') as HTMLSelectElement
  await waitFor(() => {
    assert.equal(publishButton.disabled, false)
  })
  assert.equal(courseSelect.value, 'course-101')
  assert.equal(courseSelect.querySelector('option[value="course-101"]')?.textContent, 'C101 · Course 101')
})

test('Discovery distinguishes an enabled draft from the hidden published banner after course recovery', async () => {
  const { fake: server } = renderPage({
    banner: banner({ ...published, publishedEnabled: false, enabled: true, courseId: 'course-a',
      localized: { 'en-GB': BANNER_COPY.en, 'zh-CN': BANNER_COPY.zh } }),
    courses: [course('course-a', { trialEnabled: true })],
  })
  fireEvent.click(screen.getByRole('button', { name: 'Discovery Banner' }))
  await screen.findByLabelText('Show banner')
  const hidden = /hidden from learners/
  assert.ok(screen.getByText(hidden))
  server.on('POST', '/api/backoffice/operations/publish', { data: { section: 'banner' } })
  server.on('GET', '/api/backoffice/operations/discovery-banner', {
    data: banner({ ...published, publishedEnabled: true, enabled: true, courseId: 'course-a',
      localized: { 'en-GB': BANNER_COPY.en, 'zh-CN': BANNER_COPY.zh } }),
  })
  await confirmCurrentPublish()
  await waitFor(() => assert.equal(screen.queryAllByText(hidden).length, 0))
})

test('publishing a replacement while editing removes the previous course warning', async () => {
  const { fake: server } = renderPage({
    banner: banner({
      enabled: true, courseId: 'course-a', invalid: true, publishedEnabled: false,
      course: { ...BANNER_SERVER_COURSE, id: 'course-a', trialEnabled: false },
      localized: { 'en-GB': BANNER_COPY.en, 'zh-CN': BANNER_COPY.zh },
    }),
    courses: [course('course-b')],
  })
  const pending = deferred<{ data: { section: string } }>()
  fireEvent.click(screen.getByRole('button', { name: 'Discovery Banner' }))
  const select = await screen.findByLabelText('Featured course (Online + Trial)')
  assert.ok(screen.getByText(/currently hidden/))
  fireEvent.change(select, { target: { value: 'course-b' } })
  server.on('POST', '/api/backoffice/operations/publish', () => pending.promise)
  server.on('GET', '/api/backoffice/operations/discovery-banner', {
    data: banner({ ...published, publishedEnabled: true, enabled: true, courseId: 'course-b',
      course: { ...BANNER_SERVER_COURSE, id: 'course-b' } }),
  })
  await confirmCurrentPublish()
  const headline = screen.getByLabelText('Headline (English)') as HTMLInputElement
  fireEvent.change(headline, { target: { value: 'New draft' } })
  pending.resolve({ data: { section: 'banner' } })
  await screen.findByText(/alice/)
  assert.equal(headline.value, 'New draft')
  assert.equal(screen.queryAllByText(/currently hidden|hidden from learners/).length, 0)
})

test('Banner invalid warning is only rendered while Show banner is enabled', async () => {
  renderPage({
    banner: banner({
      enabled: false,
      courseId: 'course-a',
      invalid: true,
      course: {
        id: 'course-a',
        code: 'COURSE-A',
        title: 'Course course-a',
        liveStatus: 'ONLINE',
        trialEnabled: false,
        coverUrl: null,
      },
    }),
    courses: [course('course-a', { trialEnabled: false })],
  })

  await screen.findByText('Popular Courses (1–6)')
  fireEvent.click(screen.getByRole('button', { name: 'Discovery Banner' }))
  await screen.findByLabelText('Featured course (Online + Trial)')
  assert.equal(screen.queryByText(/currently hidden/), null)

  fireEvent.click(screen.getByLabelText('Show banner'))
  assert.ok(screen.getByText(/currently hidden/))
})

test('Homepage Banner tab loads 3 fixed slides, validates fields and link, and publishes the form', async () => {
  const { fake: server } = renderPage({ home: homepageBanners() })

  await screen.findByText('Popular Courses (1–6)')
  assert.equal(server.callsTo('GET', '/api/backoffice/operations/homepage-banners').length, 1)
  fireEvent.click(screen.getByRole('button', { name: 'Homepage Banner' }))

  const cards = await screen.findAllByTestId(/^home-slide-[123]$/)
  assert.equal(cards.length, 3)
  const toggle = screen.getByLabelText('Show homepage banner') as HTMLInputElement
  const publishButton = screen.getByRole('button', { name: 'Publish' }) as HTMLButtonElement
  assert.equal(toggle.checked, false)
  assert.equal(publishButton.disabled, false)
  for (const cardElement of cards) {
    const inputs = within(cardElement).getAllByRole('textbox')
    assert.equal(inputs.length, 8)
    for (const input of inputs) assert.equal(input.getAttribute('aria-invalid'), null)
  }

  fireEvent.click(toggle)
  assert.equal(publishButton.disabled, true)
  for (const cardElement of cards) {
    for (const input of within(cardElement).getAllByRole('textbox')) {
      assert.equal(input.getAttribute('aria-invalid'), 'true')
    }
  }
  assert.ok(screen.getAllByText('Required').length >= 24)

  fillHomepage(cards, HOMEPAGE_COPY)
  await waitFor(() => {
    assert.equal(publishButton.disabled, false)
  })
  for (const cardElement of cards) {
    for (const input of within(cardElement).getAllByRole('textbox')) {
      assert.equal(input.getAttribute('aria-invalid'), null)
    }
  }

  const firstEnLink = within(cards[0]).getByLabelText('Link (English)') as HTMLInputElement
  fireEvent.change(firstEnLink, { target: { value: 'example.com' } })
  assert.equal(firstEnLink.getAttribute('aria-invalid'), 'true')
  assert.ok(screen.getByText('Link must start with / or https://'))
  assert.equal(publishButton.disabled, true)
  fireEvent.change(firstEnLink, { target: { value: '/courses' } })
  await waitFor(() => {
    assert.equal(publishButton.disabled, false)
  })
  assert.equal(screen.queryByText('Link must start with / or https://'), null)

  fireEvent.click(publishButton)
  const dialog = await screen.findByRole('dialog')
  assert.match(dialog.textContent ?? '', /Homepage Banner/)
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm publish' }))
  await screen.findByRole('status')

  const calls = server.callsTo('POST', '/api/backoffice/operations/publish')
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].body, {
    section: 'home-banner',
    homeBanner: { enabled: true, slides: HOMEPAGE_COPY },
  })
})

test('Homepage Banner preview switches language and slide with fixed background images and placeholders', async () => {
  const slides: HomepageSlides = {
    'en-GB': HOMEPAGE_COPY['en-GB'].map((slide, index) =>
      index === 2 ? { title: '', text: '', cta: '', href: '' } : slide,
    ),
    'zh-CN': HOMEPAGE_COPY['zh-CN'].map((slide, index) =>
      index === 2 ? { title: '', text: '', cta: '', href: '' } : slide,
    ),
  }
  renderPage({
    home: homepageBanners({
      enabled: true,
      slides,
      publishedAt: '2026-12-24T08:00:00.000Z',
      publishedBy: 'carol',
    }),
  })

  await screen.findByText('Popular Courses (1–6)')
  fireEvent.click(screen.getByRole('button', { name: 'Homepage Banner' }))
  const preview = await screen.findByTestId('home-banner-preview')
  assert.match(preview.style.backgroundImage, /\/portal\/banner1\.png/)
  assert.ok(within(preview).getByText('English slide 1'))
  assert.ok(within(preview).getByText('English text 1'))
  assert.ok(within(preview).getByText('English CTA 1'))
  assert.match(screen.getByText(/Last published/).textContent ?? '', /carol/)

  fireEvent.click(screen.getByRole('button', { name: 'Chinese' }))
  assert.ok(within(preview).getByText('中文轮播 1'))
  assert.ok(within(preview).getByText('中文正文 1'))
  assert.ok(within(preview).getByText('中文按钮 1'))

  fireEvent.click(screen.getByRole('button', { name: 'Slide 2' }))
  assert.match(preview.style.backgroundImage, /\/portal\/banner2\.png/)
  assert.ok(within(preview).getByText('中文轮播 2'))
  assert.ok(within(preview).getByText('中文正文 2'))
  assert.ok(within(preview).getByText('中文按钮 2'))

  fireEvent.click(screen.getByRole('button', { name: 'Slide 3' }))
  assert.match(preview.style.backgroundImage, /\/portal\/banner3\.png/)
  assert.ok(within(preview).getByText('Title'))
  assert.ok(within(preview).getByText('Text'))
  assert.ok(within(preview).getByText('Button label'))
})

test('Homepage Banner can be published while hidden with normalized empty slides', async () => {
  const { fake: server } = renderPage({ home: homepageBanners() })

  await screen.findByText('Popular Courses (1–6)')
  fireEvent.click(screen.getByRole('button', { name: 'Homepage Banner' }))
  const publishButton = (await screen.findByRole('button', { name: 'Publish' })) as HTMLButtonElement
  assert.equal(publishButton.disabled, false)
  fireEvent.click(publishButton)
  const dialog = await screen.findByRole('dialog')
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm publish' }))
  await screen.findByRole('status')

  const calls = server.callsTo('POST', '/api/backoffice/operations/publish')
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].body, {
    section: 'home-banner',
    homeBanner: { enabled: false, slides: emptySlides() },
  })
})
