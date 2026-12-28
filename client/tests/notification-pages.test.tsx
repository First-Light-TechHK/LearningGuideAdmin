import { NotificationPreview } from "../src/backoffice/pages/notification/NotificationPreview";
import './support/dom'

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { afterEach, test } from 'node:test'

import { NotificationConfigurationPage } from '../src/backoffice/pages/notification/NotificationConfigurationPage'
import { Link } from 'react-router-dom'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import type {
  NotificationBroadcast,
  NotificationTemplate,
} from '../src/backoffice/contracts/notifications'
import { EmployeeContext } from '../src/backoffice/employeeSession'
import { BroadcastsTab, BroadcastEditor } from '../src/backoffice/pages/notification/BroadcastsTab'
import { NotificationEditor, SystemNotificationsTab } from '../src/backoffice/pages/notification/SystemNotificationsTab'
import { SendLogTab } from '../src/backoffice/pages/notification/SendLogTab'
import { SoftBreak } from '../src/backoffice/pages/notification/SoftBreak'

const originalFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = originalFetch
  cleanup()
})

const employee = {
  employeeId: 'emp-1',
  loginEmail: 'jack@example.com',
  role: 'ADMIN' as const,
  displayName: 'Jack',
  accountStatus: 'ACTIVE' as const,
  emailVerification: 'VERIFIED' as const,
  displayStatus: 'Active' as const,
  isBootstrapAdmin: false,
}

/** The broadcast editor reads the signed-in operator (Send test to me). */
function BroadcastEditorAsAdmin(props: React.ComponentProps<typeof BroadcastEditor>) {
  return (
    <EmployeeContext.Provider value={employee}>
      <BroadcastEditor {...props} />
    </EmployeeContext.Provider>
  )
}

function ok<T>(data: T) {
  return Promise.resolve(
    new Response(JSON.stringify({ success: true, data, error: null, message: 'OK' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  )
}

function template(overrides: Partial<NotificationTemplate> = {}): NotificationTemplate {
  return {
    id: 'SUB_RENEWAL_REMINDER',
    category: 'subscription',
    channels: ['in_app', 'email'],
    locked: true,
    enabled: true,
    triggerText: '5 days before the period ends',
    recipientText: 'The subscriber',
    sendsText: 'Once per billing period',
    buttonLink: '{{app_url}}/my-learning/subscription',
    en: {
      title: 'Your subscription renews soon',
      message: 'Your {{plan_name}} renews for {{renewal_amount}}.',
      buttonText: 'Manage subscription',
      subject: 'Renews soon',
      emailBody: 'Hi {{user_name}}',
      emailButtonText: 'Manage subscription',
    },
    zh: {
      title: '你的订阅即将续费',
      message: '你的{{plan_name}}将续费 {{renewal_amount}}。',
      buttonText: '管理订阅',
      subject: '即将续费',
      emailBody: '你好 {{user_name}}',
      emailButtonText: '管理订阅',
    },
    updatedAt: '2026-11-02T06:20:00.000Z',
    updatedBy: 'Jack',
    variables: ['plan_name', 'renewal_amount', 'renewal_date', 'user_name'],
    ...overrides,
  }
}

function broadcast(overrides: Partial<NotificationBroadcast> = {}): NotificationBroadcast {
  return {
    id: 'b1',
    titleEn: 'Scheduled maintenance on 15 Nov',
    bodyEn: 'Tonight',
    titleZh: '计划维护',
    bodyZh: '今晚',
    buttonText: null,
    buttonLink: null,
    audience: 'all',
    status: 'sent',
    createdBy: 'Jack',
    createdAt: '2026-10-30T02:00:00.000Z',
    sentAt: '2026-10-30T02:00:00.000Z',
    withdrawnAt: null,
    withdrawnBy: null,
    recipients: 12480,
    read: 5117,
    rate: 0.41,
    ...overrides,
  }
}

test('system notification list renders groups, language tags, locked and editable switches (B01)', () => {
  const templates: NotificationTemplate[] = [
    template(),
    template({
      id: 'SUB_RENEWAL_FAILED',
      en: { ...template().en, title: 'Renewal payment failed' },
      zh: { title: '续费支付失败' },
    }),
    template({
      id: 'HELPDESK_TICKET_REPLIED',
      category: 'support',
      locked: false,
      channels: ['in_app'],
      en: { title: 'New reply', message: 'Reply', buttonText: 'View' },
      zh: { title: '新回复', message: '回复', buttonText: '查看' },
      variables: ['ticket_subject', 'ticket_link'],
    }),
  ]
  const edited: string[] = []
  render(
    <MemoryRouter>
      <SystemNotificationsTab
        templates={templates}
        loading={false}
        errorMessage={null}
        onReload={() => {}}
        onEdit={(id) => edited.push(id)}
      />
    </MemoryRouter>,
  )

  assert.ok(screen.getByText('SUBSCRIPTION · 2'))
  assert.ok(screen.getByText('SUPPORT · 1'))
  const missing = screen.getAllByText('中文 missing')
  assert.equal(missing.length, 1)
  assert.ok(screen.getByTestId('language-tag-SUB_RENEWAL_FAILED'))

  const locked = screen.getAllByRole('switch')[0] as HTMLButtonElement
  assert.equal(locked.disabled, true)
  const editable = screen.getAllByRole('switch')[2] as HTMLButtonElement
  assert.equal(editable.disabled, false)

  fireEvent.click(screen.getByTestId('notification-edit-HELPDESK_TICKET_REPLIED'))
  assert.deepEqual(edited, ['HELPDESK_TICKET_REPLIED'])
})

test('turning an optional notification off asks for confirmation first (NTF-BO-005)', async () => {
  let writes = 0
  globalThis.fetch = (() => {
    writes += 1
    return ok({ ok: true, template: {} })
  }) as typeof fetch
  render(
    <MemoryRouter>
      <SystemNotificationsTab
        templates={[
          template({
            id: 'COURSE_NEW_LAUNCH',
            category: 'course',
            locked: false,
            channels: ['in_app'],
            en: { title: 'New course', message: 'A course', buttonText: 'View' },
            zh: { title: '新课程', message: '课程', buttonText: '查看' },
            variables: ['course_title', 'category_name'],
          }),
        ]}
        loading={false}
        errorMessage={null}
        onReload={() => {}}
        onEdit={() => {}}
      />
    </MemoryRouter>,
  )
  fireEvent.click(screen.getByRole('switch'))
  assert.ok(screen.getByText('Turn off this notification?'))
  assert.equal(writes, 0)
  fireEvent.click(screen.getByRole('button', { name: 'Turn off' }))
  await waitFor(() => assert.equal(writes, 1))
})

test('the optional email switch saves both languages and leaves the locked inbox alone', async () => {
  const item = template({ id: 'SUB_RENEWAL_SUCCESS', emailEnabled: false, zh: { subject: '更新', emailBody: '你好', emailButtonText: '查看' } })
  const writes: Record<string, unknown>[] = []
  globalThis.fetch = ((_url, init) => {
    const patch = JSON.parse(String(init?.body))
    writes.push(patch)
    return ok({ ok: true, template: { ...item, ...patch } })
  }) as typeof fetch
  render(
    <MemoryRouter>
      <EmployeeContext.Provider value={employee}>
        <NotificationEditor template={item} onBack={() => {}} onReload={() => {}} onSaved={() => {}} />
      </EmployeeContext.Provider>
    </MemoryRouter>,
  )
  assert.equal(screen.queryByRole('switch'), null)
  fireEvent.click(screen.getByRole('tab', { name: 'Email' }))
  const toggle = screen.getByRole('switch', { name: 'Send notification email' })
  assert.equal(toggle.getAttribute('aria-checked'), 'false')
  fireEvent.click(toggle)
  assert.equal(toggle.getAttribute('aria-checked'), 'true')
  fireEvent.change(screen.getByDisplayValue('Renews soon'), { target: { value: 'Renewed' } })
  assert.equal(writes.length, 0)
  fireEvent.click(screen.getByTestId('notification-save'))
  await waitFor(() => assert.equal(writes.length, 1))
  assert.deepEqual(writes[0], {
    emailEnabled: true, en: { ...item.en, subject: 'Renewed' }, zh: item.zh, expectedUpdatedAt: item.updatedAt,
  })
})

test('editor previews sample data and blocks an unknown variable before any request (B02/B03)', async () => {
  let calls = 0
  globalThis.fetch = (() => {
    calls += 1
    return ok({ ok: true })
  }) as typeof fetch
  render(
    <MemoryRouter>
      <EmployeeContext.Provider value={employee}>
        <NotificationEditor
          template={template()}
          onBack={() => {}}
          onReload={() => {}}
          onSaved={() => {}}
        />
      </EmployeeContext.Provider>
    </MemoryRouter>,
  )

  const preview = screen.getByTestId('notification-preview')
  assert.ok(within(preview).getAllByText(/Everything · 12 months/).length > 0)
  assert.ok(within(preview).getAllByText(/US\$149\.00/).length > 0)

  const message = screen.getByDisplayValue(template().en.message ?? '')
  fireEvent.change(message, { target: { value: 'Payment {{amount_due}} failed' } })
  fireEvent.click(screen.getByTestId('notification-save'))

  await waitFor(() =>
    assert.ok(screen.getByText(/Use \{\{renewal_amount\}\} instead/)),
  )
  assert.equal(calls, 0)
})

test('broadcast list shows status-specific actions and read rate (B04)', async () => {
  globalThis.fetch = (() =>
    ok({
      ok: true,
      broadcasts: [
        broadcast(),
        broadcast({ id: 'b2', titleEn: 'Help us improve', status: 'draft', sentAt: null, recipients: 0, read: 0, rate: 0 }),
        broadcast({
          id: 'b3',
          titleEn: 'Holiday support hours',
          status: 'withdrawn',
          withdrawnAt: '2026-10-01T02:15:00.000Z',
          withdrawnBy: 'Mia Chen',
        }),
      ],
      total: 3,
      page: 1,
      pageSize: 20,
    })) as typeof fetch
  render(
    <MemoryRouter>
      <BroadcastsTab refreshKey={0} onNew={() => {}} onEdit={() => {}} />
    </MemoryRouter>,
  )

  assert.ok(await screen.findByText('Scheduled maintenance on 15 Nov'))
  const sentRow = screen.getByTestId('broadcast-row-b1')
  assert.ok(within(sentRow).getByText('41% read'))
  assert.ok(within(sentRow).getByText('Withdraw'))
  const draftRow = screen.getByTestId('broadcast-row-b2')
  assert.ok(within(draftRow).getByText('Delete'))
  assert.equal(within(draftRow).queryByText('Withdraw'), null)
  const withdrawnRow = screen.getByTestId('broadcast-row-b3')
  assert.equal(within(withdrawnRow).queryByText('Withdraw'), null)
  // a withdrawn row shows who withdrew it, a dash for recipients, and no read rate or language line
  assert.ok(within(withdrawnRow).getByText(/Withdrawn .* by Mia Chen/))
  assert.ok(within(withdrawnRow).getByText('—'))
  assert.equal(within(withdrawnRow).queryByText(/read$/), null)
  assert.equal(within(withdrawnRow).queryByText(/EN · |EN only/), null)
})

test('system notification rows use the fixed catalogue name when the Portal sends one (B01)', () => {
  render(
    <MemoryRouter>
      <SystemNotificationsTab
        templates={[template({ name: 'Renewal reminder (D-5)' })]}
        loading={false}
        errorMessage={null}
        onReload={() => {}}
        onEdit={() => {}}
      />
    </MemoryRouter>,
  )
  const row = screen.getByTestId('notification-row-SUB_RENEWAL_REMINDER')
  assert.ok(within(row).getByText('Renewal reminder (D-5)'))
  assert.equal(within(row).queryByText('Your subscription renews soon'), null)
  // five columns, Edit lives in the status cell
  assert.equal(row.querySelectorAll('td').length, 5)
  assert.ok(row.querySelector('.notificationStatusCell [data-testid="notification-edit-SUB_RENEWAL_REMINDER"]'))
})

test('group headings follow the interface language (A-11)', () => {
  render(
    <MemoryRouter initialEntries={['/zh-CN/x']}>
      <Routes>
        <Route
          path="/:locale/x"
          element={
            <SystemNotificationsTab templates={[template()]} loading={false} errorMessage={null} onReload={() => {}} onEdit={() => {}} />
          }
        />
      </Routes>
    </MemoryRouter>,
  )
  assert.ok(screen.getByText('订阅 · 1'))
})

test('broadcast preview is literal and falls back as a whole without losing a Chinese draft', () => {
  const requests = recordFetch(() => okBody({ all: 2, paid: 1 }))
  const record = broadcast({
    status: 'draft', titleEn: 'Hello {{user_name}}', bodyEn: 'Plan {{plan_name}}',
    titleZh: '你好 {{user_name}}', bodyZh: null, buttonText: 'Open {{user_name}}', buttonLink: '/portal',
  })
  render(
    <MemoryRouter>
      <BroadcastEditorAsAdmin broadcast={record} onBack={() => {}} onSaved={() => {}} />
    </MemoryRouter>,
  )
  fireEvent.click(screen.getByRole('button', { name: /^中文/ }))
  const preview = within(screen.getByTestId('notification-preview'))
  assert.ok(screen.getByDisplayValue(record.titleZh!))
  assert.ok(preview.getByText(record.titleEn))
  assert.ok(preview.getByText(record.bodyEn))
  assert.ok(preview.getByText('Open {{user_name}} →'))
  assert.ok(preview.getByText('Just now'))
  fireEvent.change(screen.getByRole('textbox', { name: /^Message/ }), { target: { value: '公告 {{plan_name}}' } })
  assert.ok(preview.getByText(record.titleZh!))
  assert.ok(preview.getByText('公告 {{plan_name}}'))
  assert.ok(preview.getByText('刚刚'))
  assert.equal(requests.some(r => r.method !== 'GET'), false)
  cleanup()
  render(<NotificationPreview copy={{ title: 'Hello {{user_name}}' }} channel="in_app" locale="en-GB" />)
  assert.ok(screen.getByText('Hello Margaret'))
})

test('broadcast list loads once when opened, without prefetching on System Notifications', async () => {
  const requests = recordFetch(r => r.url.endsWith('/templates')
    ? okBody({ templates: [template({ id: 'SUB_RENEWAL_SUCCESS' })] })
    : okBody({ broadcasts: [broadcast()], total: 1, page: 1, pageSize: 20 }))
  render(
    <EmployeeContext.Provider value={employee}>
      <MemoryRouter initialEntries={['/en-GB/settings']}>
        <Routes>
          <Route path="/:locale/settings" element={<NotificationConfigurationPage />} />
        </Routes>
      </MemoryRouter>
    </EmployeeContext.Provider>,
  )
  await screen.findByTestId('notification-row-SUB_RENEWAL_SUCCESS')
  const lists = () => requests.filter(r => r.url.includes('/broadcasts?'))
  assert.equal(lists().length, 0)
  fireEvent.click(screen.getByRole('button', { name: 'Broadcasts' }))
  await screen.findByTestId('broadcast-row-b1')
  assert.equal(lists().length, 1)
})

test('the broadcast preview has no sample-values note, the system preview has one (B05)', () => {
  globalThis.fetch = (() => ok({ ok: true, all: 1, paid: 1 })) as typeof fetch
  const { unmount } = render(
    <MemoryRouter>
      <BroadcastEditorAsAdmin onBack={() => {}} onSaved={() => {}} />
    </MemoryRouter>,
  )
  const preview = screen.getByTestId('notification-preview')
  assert.equal(within(preview).queryByText(/Sample values/), null)
  assert.ok(within(preview).getByText('As learners will see it'))
  unmount()
  render(
    <MemoryRouter>
      <EmployeeContext.Provider value={employee}>
        <NotificationEditor template={template()} onBack={() => {}} onReload={() => {}} onSaved={() => {}} />
      </EmployeeContext.Provider>
    </MemoryRouter>,
  )
  assert.ok(within(screen.getByTestId('notification-preview')).getByText(/Sample values/))
})

test('new broadcast validates the button pair and shows an announcement preview (B05)', () => {
  globalThis.fetch = (() => ok({ ok: true, all: 12500, paid: 3200 })) as typeof fetch
  render(
    <MemoryRouter>
      <BroadcastEditorAsAdmin onBack={() => {}} onSaved={() => {}} />
    </MemoryRouter>,
  )
  fireEvent.change(screen.getByPlaceholderText('e.g. Learn more'), {
    target: { value: 'Details' },
  })
  fireEvent.click(screen.getByTestId('broadcast-send-now'))
  assert.ok(screen.getByText('Button text and button link must be provided together.'))
  assert.equal(screen.queryByText('Send this broadcast now?'), null)
})

test('send log renders statuses, failure reasons, Test tags and filters (B06)', async () => {
  let requested = ''
  globalThis.fetch = ((url: string) => {
    requested = String(url)
    return ok({
      ok: true,
      items: [
        {
          id: 'log-1',
          occurredAt: '2026-11-02T02:00:00.000Z',
          recipientEmail: 'margaret.h@gmail.com',
          recipientName: 'Margaret Hughes',
          notificationId: 'n1',
          templateId: 'SUB_RENEWAL_REMINDER',
          broadcastId: null,
          notificationName: 'Renewal reminder (D-5)',
          channel: 'in_app',
          status: 'delivered',
          failureReason: null,
          isTest: false,
          related: null,
        },
        {
          id: 'log-2',
          occurredAt: '2026-11-02T01:41:00.000Z',
          recipientEmail: 'd.lee@outlook.com',
          recipientName: 'David Lee',
          notificationId: 'n2',
          templateId: 'SUB_RENEWAL_FAILED',
          broadcastId: null,
          notificationName: 'Renewal payment failed',
          channel: 'in_app',
          status: 'failed',
          failureReason: 'Missing subscription data',
          isTest: true,
          related: 'subscription:s1',
        },
        {
          id: 'old-email',
          channel: 'email',
          status: 'failed',
          templateId: 'SUB_RENEWAL_FAILED',
          notificationName: 'Legacy email',
          occurredAt: '2026-11-02T01:41:00.000Z',
          recipientEmail: 'hidden@example.test',
          failureReason: 'SMTP rejected message',
        },
      ],
      total: 3,
      page: 1,
      pageSize: 20,
    })
  }) as typeof fetch
  render(
    <MemoryRouter>
      <SendLogTab
        templates={[template(), template({ id: 'EMAIL_ONLY', channels: ['email'] })]}
      />
    </MemoryRouter>,
  )

  assert.ok(await screen.findByText('margaret.h@gmail.com'))
  assert.ok(screen.getAllByText('Delivered').length > 0)
  // Delivered is neutral, only Read is green (A-07)
  const delivered = within(screen.getByTestId('send-log-row-log-1')).getByText('Delivered')
  assert.ok(delivered.className.includes('notificationStatusDelivered'))
  assert.ok(!delivered.className.includes('notificationStatusOk'))
  assert.ok(screen.getAllByText('Failed').length > 0)
  assert.ok(screen.getByText('Missing subscription data'))
  assert.ok(screen.getByText('Test'))
  // name and template ID are separate elements (NTF-LOG-002); the Test tag sits on the name line
  assert.ok(screen.getByRole('option', { name: 'Renewal reminder (D-5)' }))
  const nameLine = within(screen.getByTestId('send-log-row-log-1')).getByText('Renewal reminder (D-5)').parentElement as HTMLElement
  assert.equal(nameLine.querySelector('.smPill'), null)
  assert.equal(nameLine.nextElementSibling?.textContent, 'SUB_RENEWAL_REMINDER')
  const testLine = screen.getByText('Renewal payment failed').parentElement as HTMLElement
  assert.equal(within(testLine).getByText('Test').closest('div'), testLine)
  assert.match(requested, /send-log\?/)
  assert.match(requested, /category=subscription/)
  assert.match(requested, /channel=in_app/)
  assert.ok(!screen.queryByTestId('send-log-row-old-email'))
  assert.equal(screen.queryByText(/SMTP rejected message/), null)
  assert.equal(screen.queryByRole('combobox', { name: 'Channel' }), null)
  assert.equal(screen.queryByRole('option', { name: 'Sent' }), null)
  assert.ok(screen.getByRole('option', { name: 'Failed' }))
  assert.match(requested, /from=\d{4}-\d{2}-\d{2}/)
  assert.match(requested, /to=\d{4}-\d{2}-\d{2}/)
  const filter = screen.getByLabelText('Notification') as HTMLSelectElement
  assert.equal(filter.querySelector('option[value="broadcast:b1"]'), null)
  assert.ok(!filter.querySelector('option[value="template:EMAIL_ONLY"]'))
  assert.ok(filter.querySelector('option[value="template:SUB_RENEWAL_REMINDER"]'))
})

test('editor heading and breadcrumb keep the fixed name when the English title changes (A-02)', () => {
  globalThis.fetch = (() => ok({ ok: true })) as typeof fetch
  render(
    <MemoryRouter>
      <EmployeeContext.Provider value={employee}>
        <NotificationEditor
          template={template({ name: 'Renewal reminder (D-5)' })}
          onBack={() => {}}
          onReload={() => {}}
          onSaved={() => {}}
        />
      </EmployeeContext.Provider>
    </MemoryRouter>,
  )
  fireEvent.change(screen.getByDisplayValue('Your subscription renews soon'), { target: { value: 'Renews very soon' } })
  const heading = screen.getByRole('heading', { level: 1 })
  assert.equal(heading.textContent, 'Renewal reminder (D-5)')
  assert.ok(heading.closest('[data-testid="notification-editor"]')?.querySelector('.notificationBreadcrumb')?.textContent?.includes('Renewal reminder (D-5)'))
})

test('send log drawer translates the subscription category and separates details in both languages (A-03/R-01)', async () => {
  const entry = {
    id: 'log-1',
    occurredAt: '2026-11-02T02:00:00.000Z',
    recipientEmail: 'margaret.h@gmail.com',
    recipientName: 'Margaret Hughes',
    notificationId: 'n1',
    templateId: 'SUB_RENEWAL_REMINDER',
    broadcastId: null,
    notificationName: 'Renewal reminder (D-5)',
    channel: 'in_app',
    status: 'read',
    failureReason: null,
    isTest: false,
    related: null,
  }
  globalThis.fetch = ((url: string) =>
    String(url).includes('send-log/log-1')
      ? ok({
          ok: true,
          entry,
          message: {
            notificationId: 'n1',
            title: 'Renews soon',
            body: 'Body',
            buttonText: null,
            buttonLink: null,
            language: 'en',
            category: 'subscription',
            createdAt: '2026-11-02T02:00:00.000Z',
            readAt: '2026-11-02T03:00:00.000Z',
            withdrawnAt: null,
          },
          timeline: [
            { channel: 'in_app', status: 'failed', failureReason: 'Missing subscription data', occurredAt: entry.occurredAt },
            { channel: 'email', status: 'failed', failureReason: 'SMTP failure', occurredAt: entry.occurredAt },
          ],
          isTest: false,
        })
      : ok({ ok: true, items: [entry], total: 1, page: 1, pageSize: 20 })) as typeof fetch
  for (const [locale, view, panel, section, language] of [
    ['zh-CN', '查看', '发送日志详情', '详情', /^语言: 英文 · 订阅 · 已读于 [0-9]{4}年/],
    ['en-GB', 'View', 'Send log detail', 'Details', /^Language: English · Subscription · Read /],
  ] as const) {
    render(
      <MemoryRouter initialEntries={[`/${locale}/log`]}>
        <Routes>
          <Route path="/:locale/log" element={<SendLogTab templates={[template()]} />} />
        </Routes>
      </MemoryRouter>,
    )
    fireEvent.click(await screen.findByText(view))
    const drawer = await screen.findByRole('dialog', { name: panel })
    assert.ok(within(drawer).getByText(section))
    const name = locale === 'zh-CN' ? '续费提醒（提前 5 天）' : 'Renewal reminder (D-5)'
    assert.ok(screen.getByRole('option', { name }))
    assert.ok(within(drawer).getByText(name))
    assert.ok(within(drawer).getByText(locale === 'zh-CN' ? '缺少订阅数据' : 'Missing subscription data'))
    assert.ok(!within(drawer).queryByText('SMTP failure'))
    assert.ok(within(drawer).getByText(language))
    assert.equal(within(drawer).queryByText(locale === 'zh-CN' ? 'Details' : '详情'), null)
    assert.equal(within(drawer).queryByText(/notification\.categories/), null)
    cleanup()
  }
})

test('send log refuses broadcast or email details even when the list was in-app (R-01)', async () => {
  const entry = {
    id: 'log-b1',
    occurredAt: '2026-11-02T02:00:00.000Z',
    recipientEmail: 'margaret.h@gmail.com',
    recipientName: null,
    notificationId: 'n2',
    templateId: null,
    broadcastId: 'b1',
    notificationName: 'Scheduled maintenance',
    channel: 'in_app',
    status: 'delivered',
    failureReason: null,
    isTest: false,
    related: null,
  }
  const inbox = { ...entry, templateId: 'SUB_SUCCESS', broadcastId: null, notificationName: 'Subscription' }
  for (const [locale, view, expectedError] of [
    ['en-GB', 'View', 'Not found.'],
    ['zh-CN', '查看', '未找到。'],
  ] as const) {
    globalThis.fetch = ((url: string) =>
      String(url).includes('send-log/log-b1')
        ? ok({
            ok: true,
            entry: locale === 'zh-CN' ? { ...inbox, channel: 'email' } : entry,
            message: {
              notificationId: 'n2',
              title: 'Scheduled maintenance',
              body: 'Tonight',
              buttonText: null,
              buttonLink: null,
              language: 'en',
              category: locale === 'zh-CN' ? 'subscription' : 'announcement',
              createdAt: '2026-11-02T02:00:00.000Z',
              readAt: null,
              withdrawnAt: null,
            },
            timeline: [],
            isTest: false,
          })
        : ok({ ok: true, items: [inbox], total: 1, page: 1, pageSize: 20 })) as typeof fetch
    render(
      <MemoryRouter initialEntries={[`/${locale}/log`]}>
        <Routes>
          <Route path="/:locale/log" element={<SendLogTab templates={[]} />} />
        </Routes>
      </MemoryRouter>,
    )
    fireEvent.click(await screen.findByText(view))
    const alert = await screen.findByRole('alert')
    assert.ok(alert.textContent?.includes(expectedError))
    assert.ok(!screen.queryByRole('dialog'))
    assert.ok(!screen.queryByText('Tonight'))
    cleanup()
  }
})

test('send log localizes uncatalogued subscription rows and hides unidentified broadcasts (R2-05)', async () => {
  const entry = {
    id: 'log-t1',
    occurredAt: '2026-11-02T02:00:00.000Z',
    recipientEmail: 'margaret.h@gmail.com',
    recipientName: null,
    notificationId: null,
    templateId: null,
    broadcastId: null,
    notificationName: 'Broadcast',
    channel: 'in_app',
    status: 'delivered',
    failureReason: null,
    isTest: true,
    related: null,
  }
  globalThis.fetch = (() => ok({ ok: true, items: [{ ...entry, category: 'subscription' }, { ...entry, id: 'hidden-broadcast' }], total: 2, page: 1, pageSize: 20 })) as typeof fetch
  for (const [locale, name] of [
    ['en-GB', 'Subscription'],
    ['zh-CN', '订阅'],
  ] as const) {
    render(
      <MemoryRouter initialEntries={[`/${locale}/log`]}>
        <Routes>
          <Route path="/:locale/log" element={<SendLogTab templates={[]} />} />
        </Routes>
      </MemoryRouter>,
    )
    const row = await screen.findByTestId('send-log-row-log-t1')
    assert.ok(within(row).getByText(name))
    assert.ok(!within(row).queryByText(/Broadcast|广播/))
    assert.ok(!screen.queryByTestId('send-log-row-hidden-broadcast'))
    cleanup()
  }
})

test('the subscription note sits inside the scrolling list, after the last row (R2-02 earlier fix)', () => {
  render(
    <MemoryRouter>
      <SystemNotificationsTab templates={[template()]} loading={false} errorMessage={null} onReload={() => {}} onEdit={() => {}} />
    </MemoryRouter>,
  )
  const note = screen.getByRole('note')
  assert.ok(note.closest('.tableWrap'), 'the note must scroll with the list')
})

test('SoftBreak allows a line break only after @, _ and . (R-09)', () => {
  const { container } = render(<SoftBreak text="seed@example.test" />)
  assert.equal(container.textContent, 'seed@example.test')
  const parts = Array.from(container.childNodes).map((node) => (node.nodeName === 'WBR' ? '|' : node.textContent))
  assert.equal(parts.join(''), 'seed@|example.|test')
  cleanup()
  const code = render(<SoftBreak text="SUB_AUTORENEW_CANCELLED" />)
  assert.equal(code.container.querySelectorAll('wbr').length, 2)
  assert.equal(code.container.textContent, 'SUB_AUTORENEW_CANCELLED')
})

test('broadcast table keeps room for View and Withdraw, and long titles wrap inside the detail panel (R2-02, R2-03)', () => {
  globalThis.fetch = (() => ok({ ok: true, broadcasts: [], total: 0, page: 1, pageSize: 20 })) as typeof fetch
  render(
    <MemoryRouter>
      <BroadcastsTab refreshKey={0} onNew={() => {}} onEdit={() => {}} />
    </MemoryRouter>,
  )
  const widths = Array.from(screen.getByTestId('broadcast-table').querySelectorAll('col')).map((col) =>
    Number.parseFloat((col as HTMLElement).style.width),
  )
  assert.equal(widths.reduce((sum, value) => sum + value, 0), 100)
  assert.ok(widths[widths.length - 1] >= 16, 'actions column is at least 16%')

  const css = readFileSync(new URL('../src/backoffice/students.css', import.meta.url), 'utf8')
  assert.match(css, /\.smDrawerHead > div:first-child \{ min-width: 0; \}/)
  assert.match(css, /\.smDrawerTitle \{[^}]*overflow-wrap: anywhere/)
})

type Recorded ={ method: string; url: string; body: Record<string, unknown> | null }

function recordFetch(answer: (request: Recorded) => Response | Promise<Response>): Recorded[] {
  const requests: Recorded[] = []
  globalThis.fetch = ((url: string, init?: RequestInit) => {
    const request = {
      method: init?.method ?? 'GET',
      url: String(url),
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null,
    }
    requests.push(request)
    return Promise.resolve(answer(request))
  }) as typeof fetch
  return requests
}

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

const okBody = (data: unknown) => json(200, { success: true, data, error: null, message: 'OK' })

test('broadcast fields cap pasted text in both languages before saving', async () => {
  const requests = recordFetch((request) =>
    request.method === 'GET' ? okBody({ all: 1, paid: 1 }) : okBody({ ok: true, broadcast: { id: 'b1' } }),
  )
  const user = userEvent.setup()
  render(
    <MemoryRouter>
      <BroadcastEditorAsAdmin onBack={() => {}} onSaved={() => {}} />
    </MemoryRouter>,
  )

  const title = screen.getByRole<HTMLInputElement>('textbox', { name: /^Title/ })
  const message = screen.getByRole<HTMLTextAreaElement>('textbox', { name: /^Message/ })
  for (const [language, titleCharacter, bodyCharacter] of [
    [/^English/, 'A', 'B'],
    [/^中文/, '通', '告'],
  ] as const) {
    await user.click(screen.getByRole('button', { name: language }))
    await user.click(title)
    await user.paste(titleCharacter.repeat(61))
    await user.click(message)
    await user.paste(bodyCharacter.repeat(301))
    assert.equal(title.value, titleCharacter.repeat(60))
    assert.equal(message.value, bodyCharacter.repeat(300))
  }

  await user.click(screen.getByRole('button', { name: 'Save draft' }))
  const request = requests.find(({ method }) => method === 'POST')
  assert.match(String(request?.body?.creationId), uuid4)
  assert.deepEqual(request?.body, {
    creationId: request?.body?.creationId,
    titleEn: 'A'.repeat(60),
    bodyEn: 'B'.repeat(300),
    titleZh: '通'.repeat(60),
    bodyZh: '告'.repeat(300),
    buttonText: null,
    buttonLink: null,
    audience: 'all',
  })
})

async function confirmBroadcast() {
  fireEvent.click(screen.getByTestId('broadcast-send-now'))
  const dialog = await screen.findByRole('dialog')
  const send = within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Send now' })
  await waitFor(() => assert.equal(send.disabled, false))
  fireEvent.click(send)
}

const uuid4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const newCopy = { titleEn: 'Hello', bodyEn: 'World', titleZh: null, bodyZh: null, buttonText: null, buttonLink: null, audience: 'all' }
const editedCopy = { ...newCopy, titleEn: 'Edited maintenance notice', bodyEn: 'Tonight', titleZh: '计划维护', bodyZh: '今晚' }

function draftReceipt(id: string, copy: typeof newCopy) {
  return okBody({ ok: true, broadcast: { ...copy, id, status: 'draft' } })
}

function sentReceipt(id: string, recipients: number, copy: Record<string, unknown> = editedCopy) {
  return okBody({ ok: true, recipients, broadcast: { ...copy, id, status: 'sent', recipients } })
}

async function sendEditedDraft(onSaved: (message: string) => void = () => {}) {
  render(
    <MemoryRouter>
      <BroadcastEditorAsAdmin
        broadcast={broadcast({ id: 'b2', status: 'draft', sentAt: null })}
        onBack={() => {}}
        onSaved={onSaved}
      />
    </MemoryRouter>,
  )
  fireEvent.change(screen.getByDisplayValue('Scheduled maintenance on 15 Nov'), {
    target: { value: 'Edited maintenance notice' },
  })
  await confirmBroadcast()
}

test('Send now saves the edited draft first, then sends (REV-15)', async () => {
  const requests = recordFetch((request) =>
    request.method === 'GET' ? okBody({ all: 12500, paid: 3200 }) : sentReceipt('b2', 12500),
  )
  await sendEditedDraft()
  await waitFor(() => assert.equal(requests.filter((r) => r.method === 'PATCH').length, 2))
  const writes = requests.filter((r) => r.method === 'PATCH')
  assert.match(writes[0].url, /broadcasts\/b2$/)
  assert.equal(writes[0].body?.action, 'update')
  assert.equal(writes[0].body?.titleEn, 'Edited maintenance notice')
  assert.deepEqual(writes[1].body, { ...writes[0].body, action: 'send_confirmed' })
})

test('Send now does not send when saving the draft fails', async () => {
  const requests = recordFetch((request) =>
    request.method === 'GET'
      ? okBody({ all: 12500, paid: 3200 })
      : json(400, { success: false, data: null, error: { code: 'INVALID_INPUT', message: 'Title is too long.' } }),
  )
  await sendEditedDraft()
  assert.ok(await screen.findByText('Title is too long.'))
  assert.deepEqual(requests.filter((r) => r.method === 'PATCH').map(r => r.body?.action), ['update'])
  assert.equal(screen.queryByRole('dialog'), null)
})

test('Send now on a new broadcast creates the draft, then sends', async () => {
  const requests = recordFetch((request) => {
    if (request.method === 'GET') return okBody({ all: 12500, paid: 3200 })
    if (request.method === 'POST') return draftReceipt('new-1', newCopy)
    return sentReceipt('new-1', 12500, newCopy)
  })
  render(
    <MemoryRouter>
      <BroadcastEditorAsAdmin onBack={() => {}} onSaved={() => {}} />
    </MemoryRouter>,
  )
  const inputs = screen.getAllByRole('textbox')
  fireEvent.change(inputs[0], { target: { value: 'Hello' } })
  fireEvent.change(inputs[1], { target: { value: 'World' } })
  await confirmBroadcast()
  await waitFor(() => assert.equal(requests.filter((r) => r.method === 'PATCH').length, 1))
  const writes = requests.filter((r) => r.method !== 'GET')
  assert.deepEqual(writes.map((r) => r.method), ['POST', 'PATCH'])
  assert.match(writes[1].url, /broadcasts\/new-1$/)
  assert.match(String(writes[0].body?.creationId), uuid4)
  assert.deepEqual(writes[1].body, { ...newCopy, action: 'send_confirmed' })
})

test('Send now retains the same saved ID and seven fields on retry after a lost send response', async () => {
  let attempts = 0
  const saved: string[] = []
  const requests = recordFetch((request) => {
    if (request.method === 'GET') return okBody({ all: 99, paid: 3 })
    if (request.method === 'POST') return draftReceipt('same-id', { ...newCopy, audience: 'paid' })
    if (++attempts === 1) throw new TypeError('response lost after delivery')
    return sentReceipt('same-id', 0, { ...newCopy, audience: 'paid' })
  })
  render(
    <MemoryRouter>
      <BroadcastEditorAsAdmin onBack={() => {}} onSaved={message => saved.push(message)} />
    </MemoryRouter>,
  )
  const title = screen.getByRole<HTMLInputElement>('textbox', { name: /^Title/ })
  fireEvent.change(title, { target: { value: 'Hello' } })
  fireEvent.change(screen.getByRole('textbox', { name: /^Message/ }), { target: { value: 'World' } })
  fireEvent.click(screen.getByRole('button', { name: /Paid subscribers/ }))
  await confirmBroadcast()
  const alert = await screen.findByRole('alert')
  assert.match(alert.textContent ?? '', /retry/i)
  assert.deepEqual(saved, [])
  assert.equal(title.value, 'Hello')
  assert.equal(screen.getByRole<HTMLButtonElement>('button', { name: 'Save draft' }).disabled, true)
  fireEvent.change(title, { target: { value: 'Different' } })
  assert.equal(screen.getByTestId('broadcast-send-now').hasAttribute('disabled'), true)
  assert.match(alert.textContent ?? '', /copy/i)
  fireEvent.change(title, { target: { value: 'Hello' } })
  fireEvent.click(screen.getByRole('button', { name: /All registered users/ }))
  assert.equal(screen.getByTestId('broadcast-send-now').hasAttribute('disabled'), true)
  fireEvent.click(screen.getByRole('button', { name: /Paid subscribers/ }))
  assert.equal(requests.filter(r => r.method !== 'GET').length, 2)
  fireEvent.change(title, { target: { value: ' Hello ' } })
  assert.equal(screen.getByTestId('broadcast-send-now').hasAttribute('disabled'), false)
  await confirmBroadcast()
  await waitFor(() => assert.deepEqual(saved, ['Broadcast sent to 0 learners.']))
  const writes = requests.filter(r => r.method !== 'GET')
  assert.deepEqual(writes.map(r => r.method), ['POST', 'PATCH', 'PATCH'])
  assert.match(writes[1].url, /broadcasts\/same-id$/)
  assert.deepEqual(writes[1].body, {
    action: 'send_confirmed', titleEn: 'Hello', bodyEn: 'World', titleZh: null, bodyZh: null,
    buttonText: null, buttonLink: null, audience: 'paid',
  })
  assert.deepEqual(writes[2], writes[1])
})

test('Send now never overwrites a conflicting broadcast and leaves the editor input available to copy', async () => {
  const requests = recordFetch(r => {
    if (r.method === 'GET') return okBody({ all: 5, paid: 1 })
    if (r.body?.action === 'update') return okBody({ ok: true })
    return json(409, { success: false, error: { code: 'BROADCAST_CONFLICT', message: 'changed' } })
  })
  await sendEditedDraft()
  const alert = await screen.findByRole('alert')
  assert.match(alert.textContent ?? '', /copy.*broadcasts/i)
  const title = screen.getByDisplayValue('Edited maintenance notice')
  fireEvent.change(title, { target: { value: 'New local text' } })
  fireEvent.click(screen.getByTestId('broadcast-send-now'))
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }))
  assert.equal(screen.queryByRole('dialog'), null)
  assert.ok(screen.getByDisplayValue('New local text'))
  assert.deepEqual(requests.filter(r => r.method !== 'GET').map(r => r.body?.action), ['update', 'send_confirmed'])
})

test('Send now retries an edited draft without updating it again or treating an estimate as a receipt', async () => {
  let attempts = 0
  const requests = recordFetch(r => {
    if (r.method === 'GET') return okBody({ all: 5, paid: 1 })
    if (r.body?.action === 'update') return okBody({ ok: true })
    if (++attempts === 1) return okBody({ ok: true })
    return sentReceipt('b2', 2)
  })
  await sendEditedDraft()
  assert.match((await screen.findByRole('alert')).textContent ?? '', /retry/i)
  await confirmBroadcast()
  await waitFor(() => assert.ok(!screen.queryByRole('dialog')))
  const writes = requests.filter(r => r.method !== 'GET')
  assert.deepEqual(writes.map(r => r.body?.action), ['update', 'send_confirmed', 'send_confirmed'])
  assert.deepEqual(writes[1], writes[2])
})

test('Send now keeps the confirmed version fixed while the request is in progress', async () => {
  let release!: (r: Response) => void
  const hold = new Promise<Response>(resolve => { release = resolve })
  const requests = recordFetch(r => {
    if (r.method === 'GET') return okBody({ all: 5, paid: 1 })
    return r.body?.action === 'update' ? hold : sentReceipt('b2', 1)
  })
  await sendEditedDraft()
  try {
    assert.equal(screen.getByDisplayValue<HTMLInputElement>('Edited maintenance notice').disabled, true)
    assert.equal(screen.getByRole<HTMLButtonElement>('button', { name: /Paid subscribers/ }).disabled, true)
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Send now' }))
    assert.equal(requests.filter(r => r.method !== 'GET').length, 1)
  } finally {
    await act(async () => release(okBody({ ok: true })))
  }
  await waitFor(() => assert.ok(!screen.queryByRole('dialog')))
  assert.deepEqual(requests.filter(r => r.method !== 'GET').map(r => r.body?.action), ['update', 'send_confirmed'])
})

test('Send now rejects mismatched, missing and invalid receipts and keeps one ID for each manual retry', async () => {
  const saved: string[] = []
  const reply = { ok: true, recipients: 1, broadcast: { ...editedCopy, id: 'b2', status: 'sent', recipients: 1 } }
  const bad = [
    { ok: true, recipients: 1 },
    { ...reply, broadcast: { ...reply.broadcast, titleEn: 'Other' } },
    { ...reply, broadcast: { ...reply.broadcast, audience: 'paid' } },
    { ...reply, broadcast: { ...reply.broadcast, id: 'other' } },
    { ...reply, broadcast: { ...reply.broadcast, status: 'draft' } },
    { ...reply, broadcast: { ...reply.broadcast, recipients: 2 } },
    { ...reply, recipients: -1, broadcast: { ...reply.broadcast, recipients: -1 } },
  ]
  let sends = 0
  const requests = recordFetch(r => {
    if (r.method === 'GET') return okBody({ all: 5, paid: 1 })
    if (r.body?.action === 'update') return okBody({ ok: true })
    return okBody(bad[sends++] ?? reply)
  })
  await sendEditedDraft(message => saved.push(message))
  for (let i = 0; i < bad.length; i++) {
    await waitFor(() => assert.ok(!screen.queryByRole('dialog')))
    assert.deepEqual(saved, [])
    assert.match(screen.getByRole('alert').textContent ?? '', /retry/i)
    await confirmBroadcast()
  }
  await waitFor(() => assert.deepEqual(saved, ['Broadcast sent to 1 learners.']))
  const writes = requests.filter(r => r.method !== 'GET')
  assert.equal(writes.filter(r => r.body?.action === 'update').length, 1)
  assert.equal(sends, bad.length + 1)
  for (const retry of writes.slice(2)) assert.deepEqual(retry, writes[1])
})

test('broadcast confirmation does not invent zero recipients while an estimate is pending', async () => {
  let finish!: (r: Response) => void
  const pending = new Promise<Response>(resolve => { finish = resolve })
  const requests = recordFetch(() => pending)
  render(<MemoryRouter>
    <BroadcastEditorAsAdmin broadcast={broadcast({ status: 'draft' })} onBack={() => {}} onSaved={() => {}} />
  </MemoryRouter>)
  fireEvent.click(screen.getByTestId('broadcast-send-now'))
  const dialog = screen.getByRole('dialog')
  const send = within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Send now' })
  assert.doesNotMatch(dialog.textContent ?? '', /about 0/i)
  fireEvent.click(send)
  assert.deepEqual(requests.map(r => r.method), ['GET'])
  assert.equal(send.disabled, true)
  assert.match(dialog.textContent ?? '', /loading/i)
  await act(async () => finish(okBody({ ok: true, all: 0, paid: 0 })))
  assert.match(dialog.textContent ?? '', /about 0/i)
  assert.equal(send.disabled, false)
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
  fireEvent.click(screen.getByTestId('broadcast-send-now'))
  assert.match(screen.getByRole('dialog').textContent ?? '', /about 0/i)
  assert.deepEqual(requests.map(r => r.method), ['GET'])
})

test('broadcast confirmation can cancel while loading and uses the selected count when it arrives (NTF-BC-010,015)', async () => {
  let finish!: (r: Response) => void
  const pending = new Promise<Response>(resolve => { finish = resolve })
  const requests = recordFetch(() => pending)
  render(<MemoryRouter>
    <BroadcastEditorAsAdmin broadcast={broadcast({ status: 'draft' })} onBack={() => {}} onSaved={() => {}} />
  </MemoryRouter>)
  fireEvent.change(screen.getByDisplayValue('Scheduled maintenance on 15 Nov'), { target: { value: 'My edit' } })
  fireEvent.click(screen.getByTestId('broadcast-send-now'))
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }))
  assert.equal(screen.queryByRole('dialog'), null)
  assert.ok(screen.getByDisplayValue('My edit'))
  fireEvent.click(screen.getByRole('button', { name: /Paid subscribers/ }))
  fireEvent.click(screen.getByTestId('broadcast-send-now'))
  const dialog = screen.getByRole('dialog')
  await act(async () => finish(okBody({ ok: true, all: 1200, paid: 37 })))
  assert.match(dialog.textContent ?? '', /Send to about 37 learners now/)
  assert.ok(screen.getByRole('button', { name: /All registered users.*About 1,200/ }))
  assert.ok(screen.getByRole('button', { name: /Paid subscribers.*About 37/ }))
  assert.deepEqual(requests.map(r => r.method), ['GET'])
})

test('broadcast estimate failures only retry the count and require explicit confirmation even for zero', async () => {
  const saved: string[] = []
  const paid = { ...editedCopy, audience: 'paid' }
  const responses = [
    json(503, { success: false }),
    okBody({ ok: true, all: 19 }),
    okBody({ ok: true, all: 19, paid: -1 }),
    okBody({ ok: true, all: 19, paid: 0.5 }),
    okBody({ ok: true, all: 19, paid: 0 }),
  ]
  const requests = recordFetch(r => {
    if (r.method === 'GET') return responses.shift()!
    if (r.body?.action === 'update') return okBody({ ok: true })
    return sentReceipt('b1', 3, paid)
  })
  render(<MemoryRouter>
    <BroadcastEditorAsAdmin broadcast={broadcast({ status: 'draft', audience: 'paid' })}
      onBack={() => {}} onSaved={message => saved.push(message)} />
  </MemoryRouter>)
  fireEvent.change(screen.getByDisplayValue('Scheduled maintenance on 15 Nov'), { target: { value: paid.titleEn } })
  fireEvent.click(screen.getByTestId('broadcast-send-now'))
  const dialog = screen.getByRole('dialog')
  const send = within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Send now' })
  for (let i = 1; i <= 4; i++) {
    const retry = await within(dialog).findByRole('button', { name: 'Try again' })
    assert.match(dialog.textContent ?? '', /unavailable/i)
    assert.equal(send.disabled, true)
    assert.deepEqual(requests.map(r => r.method), Array(i).fill('GET'))
    fireEvent.click(retry)
  }
  await waitFor(() => assert.match(dialog.textContent ?? '', /Send to about 0 learners now/))
  assert.equal(send.disabled, false)
  assert.deepEqual(requests.map(r => r.method), Array(5).fill('GET'))
  assert.ok(screen.getByDisplayValue(paid.titleEn))
  fireEvent.click(send)
  await waitFor(() => assert.deepEqual(saved, ['Broadcast sent to 3 learners.']))
  assert.deepEqual(requests.filter(r => r.method !== 'GET').map(r => r.body), [
    { ...paid, action: 'update' }, { ...paid, action: 'send_confirmed' },
  ])
})

test('broadcast creation retries keep one key, while two intentionally identical announcements use different keys', async () => {
  let attempts = 0
  const requests = recordFetch(r => {
    if (r.method === 'GET') return okBody({ all: 2, paid: 1 })
    if (r.method === 'PATCH') return sentReceipt('new-1', 1, newCopy)
    if (++attempts === 1) throw new TypeError('lost draft receipt')
    return draftReceipt('new-1', newCopy)
  })
  const saved: string[] = []
  function open() {
    render(<MemoryRouter><BroadcastEditorAsAdmin onBack={() => {}} onSaved={s => saved.push(s)} /></MemoryRouter>)
    const inputs = screen.getAllByRole('textbox')
    fireEvent.change(inputs[0], { target: { value: 'Hello' } })
    fireEvent.change(inputs[1], { target: { value: 'World' } })
  }
  open()
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }))
  await screen.findByRole('alert')
  assert.equal(requests.some(r => r.method === 'PATCH'), false)
  await confirmBroadcast()
  await waitFor(() => assert.equal(saved.length, 1))
  cleanup()
  open()
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }))
  await waitFor(() => assert.equal(saved.length, 2))
  const creates = requests.filter(r => r.method === 'POST')
  assert.equal(creates.length, 3)
  const keys = creates.map(r => r.body?.creationId)
  keys.forEach(key => assert.match(String(key), uuid4))
  assert.equal(keys[0], keys[1])
  assert.notEqual(keys[1], keys[2])
  assert.deepEqual(requests.filter(r => r.method === 'PATCH').map(r => r.body), [{ ...newCopy, action: 'send_confirmed' }])
})

test('broadcast creation conflict stops confirmation without replacing the edited draft', async () => {
  const requests = recordFetch(r => r.method === 'GET' ? okBody({ all: 1, paid: 1 }) :
    json(409, { success: false, error: { code: 'BROADCAST_CONFLICT', message: 'changed' } }))
  render(<MemoryRouter><BroadcastEditorAsAdmin onBack={() => {}} onSaved={() => {}} /></MemoryRouter>)
  const inputs = screen.getAllByRole('textbox')
  fireEvent.change(inputs[0], { target: { value: 'Mine' } })
  fireEvent.change(inputs[1], { target: { value: 'Text' } })
  await confirmBroadcast()
  assert.match((await screen.findByRole('alert')).textContent ?? '', /copy.*broadcasts/i)
  assert.ok(screen.getByDisplayValue('Mine'))
  assert.ok(screen.getByTestId('broadcast-send-now').hasAttribute('disabled'))
  assert.equal(requests.filter(r => r.method !== 'GET').length, 1)
})

for (const [status, code] of [[409, 'BROADCAST_NOT_DRAFT'], [404, 'NOT_FOUND']] as const) {
  test(`broadcast no longer available (${code}) stops subsequent sends and keeps input`, async () => {
    const requests = recordFetch(r => {
      if (r.method === 'GET') return okBody({ all: 2, paid: 1 })
      if (r.body?.action === 'update') return okBody({ ok: true })
      return json(status, { success: false, error: { code, message: 'gone' } })
    })
    await sendEditedDraft()
    const text = (await screen.findByRole('alert')).textContent ?? ''
    assert.match(text, /copy.*broadcasts/i)
    assert.doesNotMatch(text, /retry/i)
    assert.ok(screen.getByTestId('broadcast-send-now').hasAttribute('disabled'))
    assert.ok(screen.getByRole('button', { name: 'Save draft' }).hasAttribute('disabled'))
    assert.ok(screen.getByDisplayValue('Edited maintenance notice'))
    assert.equal(requests.filter(r => r.method !== 'GET').length, 2)
  })
}

test('Send now frees the buttons when the saved draft comes back without an id (A-13)', async () => {
  const requests = recordFetch((request) =>
    request.method === 'GET' ? okBody({ all: 12500, paid: 3200 }) : okBody({ ok: true }),
  )
  render(
    <MemoryRouter>
      <BroadcastEditorAsAdmin onBack={() => {}} onSaved={() => {}} />
    </MemoryRouter>,
  )
  const inputs = screen.getAllByRole('textbox')
  fireEvent.change(inputs[0], { target: { value: 'Hello' } })
  fireEvent.change(inputs[1], { target: { value: 'World' } })
  await confirmBroadcast()
  await waitFor(() => assert.ok(screen.queryByRole('dialog') === null))
  assert.equal(requests.filter((r) => r.method === 'PATCH').length, 0)
  assert.equal((screen.getByTestId('broadcast-send-now') as HTMLButtonElement).disabled, false)
})

test('"Send test to me" sends the on-screen content without saving, and says who got it (NTF-BC-014)', async () => {
  const requests = recordFetch((request) =>
    request.method === 'GET' ? okBody({ all: 12500, paid: 3200 }) : okBody({ ok: true }),
  )
  render(
    <MemoryRouter>
      <BroadcastEditorAsAdmin
        broadcast={broadcast({ id: 'b2', status: 'draft', sentAt: null })}
        onBack={() => {}}
        onSaved={() => {}}
      />
    </MemoryRouter>,
  )
  fireEvent.change(screen.getByDisplayValue('Scheduled maintenance on 15 Nov'), {
    target: { value: 'Unsaved wording' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Send test to me' }))
  assert.ok(await screen.findByText(/jack@example\.com/))
  const writes = requests.filter((r) => r.method !== 'GET')
  assert.equal(writes.length, 1)
  assert.equal(writes[0].method, 'POST')
  assert.match(writes[0].url, /broadcasts\/test$/)
  assert.equal(writes[0].body?.titleEn, 'Unsaved wording')
  assert.equal(writes[0].body?.language, 'en')
  assert.equal('operatorEmail' in (writes[0].body ?? {}), false)
})

test('"Send test to me" does not send invalid content (NTF-BC-014)', async () => {
  const requests = recordFetch(() => okBody({ all: 1, paid: 1 }))
  render(
    <MemoryRouter>
      <BroadcastEditorAsAdmin onBack={() => {}} onSaved={() => {}} />
    </MemoryRouter>,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Send test to me' }))
  assert.ok(await screen.findByRole('alert'))
  assert.equal(requests.filter((r) => r.method !== 'GET').length, 0)
})


test('notification email preview localises the footer in the message language', () => {
  const view = render(<NotificationPreview copy={{ emailBody: '中文邮件内容' }} channel="email" locale="en-GB" messageLocale="zh-CN" />)
  assert.ok(screen.getByText(/因为你订阅了 Learning Guide/))
  assert.match(view.container.textContent ?? '', /隐私政策/)
  view.rerender(<NotificationPreview copy={{ emailBody: 'English message body' }} channel="email" locale="zh-CN" messageLocale="en-GB" />)
  assert.ok(screen.getByText(/have a Learning Guide subscription/))
})

test('a delayed template response from the previous locale cannot replace a newer list', async () => {
  let resolveOld!: (reply: Response) => void
  const previous = new Promise<Response>(resolve => { resolveOld = resolve })
  let calls = 0
  globalThis.fetch = async input => {
    if (String(input).endsWith('/templates')) {
      calls++
      if (calls === 1) return previous
      return ok({ templates: [template({ id: 'SUB_RENEWAL_SUCCESS', name: 'Renewal successful' })] })
    }
    return ok({ broadcasts: [], total: 0 })
  }
  render(
    <EmployeeContext.Provider value={employee}>
      <MemoryRouter initialEntries={['/en-GB/settings']}>
        <Routes>
          <Route path="/:locale/settings" element={<>
            <Link to="/zh-CN/settings">Switch language</Link>
            <NotificationConfigurationPage />
          </>} />
        </Routes>
      </MemoryRouter>
    </EmployeeContext.Provider>,
  )
  await waitFor(() => assert.equal(calls, 1))
  fireEvent.click(screen.getByText('Switch language'))
  await screen.findByTestId('notification-row-SUB_RENEWAL_SUCCESS')
  await act(async () => {
    resolveOld(await ok({ templates: [template({ name: 'Previous locale' })] }))
    await previous
  })
  assert.equal(calls, 2)
  assert.ok(screen.getByText('续费成功'))
  assert.equal(screen.queryByTestId('notification-row-SUB_RENEWAL_REMINDER'), null)
  assert.equal(screen.queryByText('Previous locale'), null)
})

test('email preview localises subscription variables by the message language, not the operator locale', () => {
  const copy = { subject: '{{new_scope_name}}', emailBody: '{{plan_name}} · {{new_valid_to}}' }
  const view = render(<NotificationPreview copy={copy} channel="email" locale="en-GB" messageLocale="zh-CN" />)
  assert.ok(screen.getByText('全部课程 · 12 个月 · 2027年11月16日'))
  view.rerender(<NotificationPreview copy={copy} channel="email" locale="zh-CN" messageLocale="en-GB" />)
  assert.ok(screen.getByText('Everything · 12 months · 16 Nov 2027'))
})

test('system rules follow the operator while preview and unsaved copy follow the selected language', () => {
  const item = template({ id: 'SUB_RENEWAL_SUCCESS', name: 'Renewal successful', triggerText: 'Old server text' })
  render(
    <EmployeeContext.Provider value={employee}>
      <MemoryRouter initialEntries={['/zh-CN/settings']}>
        <Routes>
          <Route path="/:locale/settings" element={<>
            <Link to="/en-GB/settings">EN UI</Link>
            <Link to="/zh-CN/settings">ZH UI</Link>
            <NotificationEditor template={item} onBack={() => {}} onReload={() => {}} onSaved={() => {}} />
          </>} />
        </Routes>
      </MemoryRouter>
    </EmployeeContext.Provider>,
  )
  const heading = () => screen.getByRole('heading', { level: 1 }).textContent
  const preview = () => within(screen.getByTestId('notification-preview'))
  assert.equal(heading(), '续费成功')
  assert.equal(screen.getAllByText('续费成功').length, 2)
  assert.ok(screen.getByText('订阅学员'))
  assert.ok(screen.getByText('每个计费周期一次'))
  assert.ok(screen.getByText(/续费扣款成功后立即发送/))
  assert.equal(screen.queryByText('Old server text'), null)
  assert.ok(preview().getByText('你的订阅即将续费'))
  fireEvent.click(screen.getByText('EN UI'))
  assert.equal(heading(), 'Renewal successful')
  assert.ok(preview().getByText('Your subscription renews soon'))
  fireEvent.click(screen.getByText('ZH UI'))
  fireEvent.click(screen.getByRole('button', { name: 'English' }))
  fireEvent.change(screen.getByDisplayValue('Your subscription renews soon'), { target: { value: 'Unsaved title' } })
  assert.ok(preview().getByText('Unsaved title'))
  assert.ok(preview().getByText('Just now'))
  assert.equal(heading(), '续费成功')
  fireEvent.click(screen.getByText('EN UI'))
  fireEvent.click(screen.getByText('ZH UI'))
  assert.ok(preview().getByText('Unsaved title'))
  assert.equal(heading(), '续费成功')
})

test('broadcast list and read-only preview use a complete language pair and preserve the original', async () => {
  for (const chinese of [true, false]) {
    const record = broadcast({ bodyZh: chinese ? '今晚' : null, buttonText: 'Go {{user_name}}', buttonLink: '/portal' })
    globalThis.fetch = async () => ok({
      broadcasts: [record], total: 1, page: 1, pageSize: 20,
      broadcast: record, timeline: [], readRate: { recipients: 1, read: 0, rate: 0 },
    })
    render(
      <MemoryRouter initialEntries={['/zh-CN/broadcasts']}>
        <Routes>
          <Route path="/:locale/broadcasts" element={<BroadcastsTab refreshKey={0} onNew={() => {}} onEdit={() => {}} />} />
        </Routes>
      </MemoryRouter>,
    )
    const row = within(await screen.findByTestId('broadcast-row-b1'))
    const title = chinese ? '计划维护' : record.titleEn
    assert.ok(row.getByText(title))
    fireEvent.click(row.getByRole('button', { name: '查看' }))
    const drawer = within(await screen.findByRole('dialog'))
    assert.ok(drawer.getByRole('heading', { name: title }))
    const preview = within(drawer.getByTestId('notification-preview'))
    assert.ok(preview.getByText(title))
    assert.ok(preview.getByText(chinese ? '今晚' : 'Tonight'))
    assert.ok(preview.getByText('Go {{user_name}} →'))
    assert.ok(preview.getByText(chinese ? '刚刚' : 'Just now'))
    cleanup()
  }
})

/** Drive the actual page so locale changes really fetch a fresh template list. */
async function openVersionedEditor(initial: NotificationTemplate) {
  const writes: Record<string, unknown>[] = []
  let persisted = initial
  let readFailure = false
  let reads = 0
  globalThis.fetch = async (input, init) => {
    if (init?.method === 'PUT') {
      const patch = JSON.parse(String(init.body))
      writes.push(patch)
      if (patch.expectedUpdatedAt !== (persisted.updatedAt ?? null)) {
        return new Response(JSON.stringify({ success: false, error: { code: 'TEMPLATE_CONFLICT' } }), { status: 409 })
      }
      persisted = { ...persisted, ...patch, updatedAt: '2026-12-20T01:00:00.000Z' }
      return ok({ template: persisted })
    }
    if (String(input).endsWith('/templates')) {
      reads++
      if (readFailure) return new Response('', { status: 503 })
      return ok({ templates: [persisted] })
    }
    return ok({ broadcasts: [], total: 0 })
  }
  render(
    <EmployeeContext.Provider value={employee}>
      <MemoryRouter initialEntries={['/en-GB/settings']}>
        <Routes>
          <Route path="/:locale/settings" element={<>
            <Link to="/zh-CN/settings">ZH settings</Link>
            <Link to="/en-GB/settings">EN settings</Link>
            <NotificationConfigurationPage />
          </>} />
        </Routes>
      </MemoryRouter>
    </EmployeeContext.Provider>,
  )
  const open = async () => fireEvent.click(await screen.findByTestId('notification-edit-' + initial.id))
  await open()
  fireEvent.click(screen.getByRole('tab', { name: 'Email' }))
  fireEvent.click(screen.getByRole('button', { name: 'English' }))
  return {
    writes, open,
    reads: () => reads,
    update: (next: NotificationTemplate) => { persisted = next },
    failReads: (fail: boolean) => { readFailure = fail },
    save: () => fireEvent.click(screen.getByTestId('notification-save')),
    toggle: () => screen.getByRole('switch'),
    reload: () => fireEvent.click(within(screen.getByTestId('notification-conflict')).getByRole('button')),
  }
}

function renewalVersion(enabled: boolean, subject: string, updatedAt: string | null) {
  return template({
    id: 'SUB_RENEWAL_SUCCESS',
    emailEnabled: enabled,
    en: { ...template().en, subject },
    updatedAt,
    updatedBy: 'Operator ' + subject,
  })
}

test('clean editor refresh cannot re-enable mail or put old copy under a new version', async () => {
  const page = await openVersionedEditor(renewalVersion(true, 'Old', '2026-12-18T01:00:00Z'))
  const current = renewalVersion(false, 'Current', '2026-12-19T01:00:00Z')
  page.update(current)
  fireEvent.click(screen.getByText('ZH settings'))
  await screen.findByText(/Operator Current/)
  page.save()
  await waitFor(() => assert.equal(page.writes.length, 1))
  assert.deepEqual(page.writes[0], {
    en: current.en, zh: current.zh, emailEnabled: false, expectedUpdatedAt: current.updatedAt,
  })
})

test('dirty editor keeps its original draft through a locale refresh and reloads only on request', async t => {
  t.mock.method(window, 'confirm', () => true)
  const initial = renewalVersion(true, 'Original', '2026-12-18T01:00:00Z')
  const page = await openVersionedEditor(initial)
  fireEvent.change(screen.getByDisplayValue('Original'), { target: { value: 'Unsaved' } })
  page.update(renewalVersion(false, 'Modified elsewhere', '2026-12-19T01:00:00Z'))
  fireEvent.click(screen.getByText('ZH settings'))
  await screen.findByTestId('notification-conflict')
  assert.ok(screen.getByDisplayValue('Unsaved'))
  assert.equal(page.toggle().getAttribute('aria-checked'), 'true')
  page.save()
  assert.equal(page.writes.length, 0)

  page.failReads(true)
  page.reload()
  await waitFor(() => {
    assert.equal(page.reads(), 3)
    assert.equal(within(screen.getByTestId('notification-conflict')).getByRole('button').hasAttribute('disabled'), false)
  })
  assert.ok(screen.getByDisplayValue('Unsaved'))
  assert.ok(screen.getByTestId('notification-conflict'))
  page.failReads(false)
  const latest = renewalVersion(false, 'Newest', '2026-12-19T02:00:00Z')
  page.update(latest)
  page.reload()
  await screen.findByDisplayValue('Newest')
  assert.equal(screen.queryByTestId('notification-conflict'), null)
  assert.equal(page.toggle().getAttribute('aria-checked'), 'false')
  assert.ok(screen.getByRole('heading', { name: '续费成功' }))
  fireEvent.change(screen.getByDisplayValue('Newest'), { target: { value: 'Updated safely' } })
  page.save()
  await waitFor(() => assert.equal(page.writes.length, 1))
  assert.deepEqual(page.writes[0], {
    en: { ...latest.en, subject: 'Updated safely' }, zh: latest.zh,
    emailEnabled: false, expectedUpdatedAt: latest.updatedAt,
  })
})

test('legacy editor sends an explicit null revision and preserves an intentional email opt-out on reopen', async t => {
  t.mock.method(window, 'confirm', () => true)
  const initial = renewalVersion(true, 'Legacy', null)
  Reflect.deleteProperty(initial, 'updatedAt')
  const page = await openVersionedEditor(initial)
  fireEvent.click(page.toggle())
  fireEvent.click(screen.getByText('ZH settings'))
  await waitFor(() => {
    assert.equal(page.reads(), 2)
    assert.equal(screen.getByTestId('notification-save').hasAttribute('disabled'), false)
  })
  assert.equal(screen.queryByTestId('notification-conflict'), null)
  assert.equal(page.toggle().getAttribute('aria-checked'), 'false')
  page.save()
  await waitFor(() => assert.equal(page.writes.length, 1))
  assert.equal(page.writes[0].expectedUpdatedAt, null)
  assert.equal(page.writes[0].emailEnabled, false)
  await page.open()
  fireEvent.click(screen.getByRole('tab', { name: '邮件' }))
  assert.equal(page.toggle().getAttribute('aria-checked'), 'false')
})

test('legacy snapshots with equal null timestamps still detect different copy and block stale save', async t => {
  t.mock.method(window, 'confirm', () => true)
  const page = await openVersionedEditor(renewalVersion(true, 'Legacy', null))
  fireEvent.click(page.toggle())
  page.update(renewalVersion(true, 'Other', null))
  fireEvent.click(screen.getByText('ZH settings'))
  await screen.findByTestId('notification-conflict')
  assert.ok(screen.getByDisplayValue('Legacy'))
  assert.equal(page.toggle().getAttribute('aria-checked'), 'false')
  page.save()
  assert.equal(page.writes.length, 0)
})

test('server conflict keeps the edited copy until a successful reload fetches the newer decision', async () => {
  const original = renewalVersion(true, 'Original', '2026-12-18T01:00:00Z')
  const page = await openVersionedEditor(original)
  fireEvent.change(screen.getByDisplayValue('Original'), { target: { value: 'Local draft' } })
  page.update(renewalVersion(false, 'Latest subject', '2026-12-19T01:00:00Z'))
  page.save()
  await screen.findByTestId('notification-conflict')
  assert.equal(page.writes[0].expectedUpdatedAt, original.updatedAt)
  assert.ok(screen.getByDisplayValue('Local draft'))
  page.save()
  assert.equal(page.writes.length, 1)
  page.reload()
  await screen.findByDisplayValue('Latest subject')
  assert.equal(screen.queryByTestId('notification-conflict'), null)
  assert.equal(page.toggle().getAttribute('aria-checked'), 'false')
})
