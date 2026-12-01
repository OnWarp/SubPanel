import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { restoreFocus } from '../../../src/ui/focus-field'
import { DetailExample } from '../../../src/ui/patterns/__examples__/DetailExample'
import { ListExample } from '../../../src/ui/patterns/__examples__/ListExample'
import { SettingsExample } from '../../../src/ui/patterns/__examples__/SettingsExample'
import { ListResults } from '../../../src/ui/patterns/ListPage'

function render(element: React.ReactElement) {
  return renderToStaticMarkup(<MemoryRouter>{element}</MemoryRouter>)
}

afterEach(() => vi.unstubAllGlobals())

describe('page patterns', () => {
  it('announces initial loading, an empty directory and a retryable read failure', () => {
    const loading = render(<ListExample scenario="loading" />)
    expect(loading).toContain('aria-busy="true"')
    expect(loading).toContain('正在加载通知规则')
    expect(loading).not.toContain('Weekly-operations')
    const empty = render(<ListExample scenario="empty" />)
    expect(empty).toContain('暂无通知规则')
    expect(empty).toContain('aria-label="下一页" disabled=""')
    const failure = render(<ListExample scenario="error" />)
    expect(failure).toContain('role="alert"')
    expect(failure).toContain('加载通知规则失败')
    expect(failure).toContain('>重试</button>')
    expect(failure).not.toContain('<table')
  })

  it('retains long row names and pagination during a refresh', () => {
    const name = 'organization-wide-notification-rule-name'.repeat(4)
    const html = render(<ListResults state={{ kind: 'refreshing', label: '正在更新' }} filters={<input aria-label="筛选" />}
      table={{
        rows: [{ name }], rowKey: row => row.name, columns: [{ key: 'name', header: '名称' }],
        pagination: { page: 1, pageCount: 2, onPageChange: vi.fn() },
      }} />)
    expect(html).toContain('aria-busy="true"')
    expect(html).toContain('正在更新')
    expect(html).toContain(name)
    expect(html).toContain('aria-label="下一页"')
    expect(html.indexOf('aria-label="筛选"')).toBeLessThan(html.indexOf('<table'))
  })

  it('renders grouped fields before a disabled save for unchanged and read-only settings', () => {
    const unchanged = render(<SettingsExample />)
    expect(unchanged).toContain('<h1>通知设置</h1>')
    expect(unchanged).toContain('<h2')
    expect(unchanged).toContain('收件地址')
    expect(unchanged).not.toContain('readOnly=""')
    expect(unchanged).toMatch(/<button[^>]*disabled="">保存设置<\/button>/)
    const readOnly = render(<SettingsExample scenario="readonly" />)
    expect(readOnly).toContain('readOnly=""')
    expect(readOnly).toContain('你只有查看权限')
    expect(readOnly).toMatch(/<button[^>]*disabled="">保存设置<\/button>/)
  })

  it('renders expired details with a long heading, empty attributes and an unavailable action', () => {
    const html = render(<DetailExample scenario="expired" />)
    expect(html).toMatch(/<h1>Weekly-operations[^<]+<\/h1>/)
    expect(html).toContain('已过期')
    expect(html).toContain('暂无属性')
    expect(html).not.toContain('<dl')
    expect(html).toMatch(/aria-disabled="true"[^>]*>撤销规则<\/button>/)
  })

  it('restores focus to the explicit trigger and falls back when that trigger is disconnected', () => {
    const document = { activeElement: null as object | null }
    const makeTarget = (isConnected: boolean) => {
      const target = { isConnected, closest: () => null, focus: vi.fn(() => { document.activeElement = target }) }
      return target
    }
    const trigger = makeTarget(true)
    const explicit = makeTarget(true)
    vi.stubGlobal('document', document)
    restoreFocus(trigger as unknown as HTMLElement, explicit as unknown as HTMLElement)
    expect(explicit.focus).toHaveBeenCalledWith({ preventScroll: true })
    expect(trigger.focus).not.toHaveBeenCalled()
    const disconnected = makeTarget(false)
    restoreFocus(trigger as unknown as HTMLElement, disconnected as unknown as HTMLElement)
    expect(disconnected.focus).not.toHaveBeenCalled()
    expect(trigger.focus).toHaveBeenCalledWith({ preventScroll: true })
  })
})
