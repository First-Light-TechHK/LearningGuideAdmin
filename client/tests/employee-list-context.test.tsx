import './support/dom'

import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'

import { LocaleSwitch } from '../src/backoffice/components/LocaleSwitch'
import type { EmployeeListItem } from '../src/backoffice/contracts/employee'
import { t } from '../src/backoffice/lib/i18n/messages'
import { useLocale } from '../src/backoffice/lib/navigation'
import { EmployeeAccountClient } from '../src/backoffice/pages/EmployeeAccountPage'
import { deferred, installFakeServer, type Reply } from './support/helpdesk-fake'

const path = '/api/admin/employees'
const pageSizeKey = 'lgbo_page_size.employee-list'
const locale = 'en-GB'

afterEach(() => {
  cleanup()
  window.localStorage.removeItem(pageSizeKey)
})

function row(email: string): EmployeeListItem {
  return {
    employeeId: email,
    loginEmail: email,
    role: 'FINANCE',
    accountStatus: 'ACTIVE',
    emailVerification: 'VERIFIED',
    displayStatus: 'Active',
    lastLoginAt: null,
    isBootstrapAdmin: false,
  }
}

function list(page: number, pageSize: number, total: number, email?: string): Reply {
  return { data: { items: email ? [row(email)] : [], page, pageSize, total } }
}

for (const late of [list(1, 10, 1, 'old@example.invalid'), { status: 503, error: 'INTERNAL_ERROR' }]) {
  test('切换角色筛选后忽略上一请求的' + ('error' in late ? '错误' : '名单'), async () => {
    const server = installFakeServer()
    const old = deferred<Reply>()
    server.on('GET', path, ({ query }) =>
      query.get('role') === 'FINANCE' ? list(1, 10, 1, 'finance@example.invalid') : old.promise
    )
    try {
      render(<EmployeeAccountClient locale={locale} />)
      await waitFor(() => assert.equal(server.callsTo('GET', path).length, 1))
      fireEvent.change(screen.getByRole('combobox', { name: t(locale, 'employees.allRoles') }), {
        target: { value: 'FINANCE' },
      })
      await screen.findByText('finance@example.invalid')
      await act(async () => { old.resolve(late) })
      assert.ok(screen.queryByText('finance@example.invalid'))
      assert.ok(!screen.queryByText('old@example.invalid'))
      assert.ok(!screen.queryByText(t(locale, 'errors.INTERNAL_ERROR')))
    } finally {
      old.resolve(late)
      server.restore()
    }
  })
}

function Workspace() {
  const locale = useLocale()
  const { pathname, search, hash } = useLocation()
  return (
    <>
      <LocaleSwitch persist />
      <output data-testid="workspace-url">{pathname + search + hash}</output>
      <EmployeeAccountClient locale={locale} />
    </>
  )
}

test('名单缩短时回到最后一页，切换语言保留页面上下文并可继续分页', async () => {
  const server = installFakeServer()
  server.on('GET', path, ({ query }) => {
    const page = Number(query.get('page'))
    const size = Number(query.get('pageSize'))
    if (page === 3) return list(3, 10, 12)
    if (page === 2) return list(2, 10, 12, 'last-page@example.invalid')
    return size === 20 ? list(1, 20, 12, 'resized@example.invalid')
      : list(1, 10, 21, 'first-page@example.invalid')
  })
  server.on('POST', '/api/preferences/locale', { data: { locale: 'zh-CN' } })
  try {
    render(
      <MemoryRouter initialEntries={['/en-GB/settings/employee-account?tab=staff#list']}>
        <Routes><Route path="/:locale/settings/employee-account" element={<Workspace />} /></Routes>
      </MemoryRouter>,
    )
    await screen.findByText('first-page@example.invalid')
    fireEvent.click(screen.getByRole('button', { name: t(locale, 'pagination.pageNumber', { page: 3 }) }))
    await screen.findByText('last-page@example.invalid')
    assert.equal(screen.getByRole('button', { current: 'page' }).textContent, '2')

    fireEvent.click(screen.getByRole('button', { name: t(locale, 'shell.switchLanguage') }))
    await waitFor(() => {
      assert.equal(screen.getByTestId('workspace-url').textContent, '/zh-CN/settings/employee-account?tab=staff#list')
    })
    assert.equal(screen.getByRole('button', { current: 'page' }).textContent, '2')
    assert.deepEqual(server.callsTo('POST', '/api/preferences/locale').map(call => call.body), [{ locale: 'zh-CN' }])
    fireEvent.change(screen.getByRole('combobox', { name: t('zh-CN', 'pagination.pageSizeLabel') }), {
      target: { value: '20' },
    })
    await screen.findByText('resized@example.invalid')
    assert.deepEqual(server.callsTo('GET', path).map(call => [call.query.get('page'), call.query.get('pageSize')]), [
      ['1', '10'], ['3', '10'], ['2', '10'], ['1', '20'],
    ])
  } finally {
    server.restore()
  }
})

test('员工操作的回执晚到后按当前筛选重读列表', async () => {
  const server = installFakeServer()
  const pending = deferred<Reply>()
  const startEmail = 'origin@example.invalid'
  const nextEmail = 'current@example.invalid'
  const action = path + '/' + startEmail + '/reset-password'
  server.on('GET', path, ({ query }) =>
    list(1, 10, 1, query.get('role') === 'FINANCE' ? nextEmail : startEmail)
  )
  server.on('POST', action, () => pending.promise)
  try {
    render(<EmployeeAccountClient locale={locale} />)
    await screen.findByText(startEmail)
    fireEvent.click(screen.getByRole('button', { name: 'Actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: t(locale, 'employees.actions.resetPassword') }))
    assert.equal(server.callsTo('POST', action).length, 1)

    fireEvent.change(screen.getByRole('combobox', { name: t(locale, 'employees.allRoles') }), {
      target: { value: 'FINANCE' },
    })
    await screen.findByText(nextEmail)
    await act(async () => { pending.resolve({ data: { delivery: 'SENT' } }) })
    await waitFor(() => {
      assert.deepEqual(server.callsTo('GET', path).map(call => call.query.get('role')), [null, 'FINANCE', 'FINANCE'])
      assert.ok(screen.queryByText(nextEmail))
    })
    assert.ok(!screen.queryByText(startEmail))
  } finally {
    pending.resolve({ data: { delivery: 'SENT' } })
    server.restore()
  }
})
