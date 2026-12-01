import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import type { AdminOverview } from '../../../shared/admin-overview'
import { OverviewSummary } from '../../../src/features/dashboard/DashboardPage'
import { RowActions } from '../../../src/ui/RowActions'
import { StatusMessage } from '../../../src/ui/StatusMessage'

const collectedAt = '2026-12-01T10:00:00.000Z'
const overviewStyles = readFileSync(new URL('../../../src/features/dashboard/overview.css', import.meta.url), 'utf8')
const longDomain = `${'a'.repeat(60)}.${'b'.repeat(60)}.example.test`
const longError = 'SOURCE_REFRESH_'.repeat(12)
const longName = '长期订阅套餐中文名称'.repeat(8)
const overview: AdminOverview = {
  generatedAt: collectedAt,
  availability: 'available',
  metrics: { collectedAt, availability: 'available', enabledNodes: 1, enabledSources: 1, enabledUsers: 1, expiringPlans: 1 },
  nodeRefresh: { collectedAt, availability: 'available', data: null },
  attentionItems: { collectedAt, availability: 'available', sourceFailures: 1, expiringPlans: 1 },
  systemStatuses: [{ id: 'sources', state: 'error', availability: 'available', collectedAt, reason: longError, sourceId: longDomain }],
  subscriptionAccess: { collectedAt, availability: 'no_data' },
}

describe('PR 4 page layout', () => {
  it.each([false, true])('prioritizes the appropriate summary (active: %s)', active => {
    const html = renderToStaticMarkup(<MemoryRouter>
      <OverviewSummary overview={overview} refreshing={false} onRetry={() => {}} active={active}
        refreshSummary={<h2>上次全局节点拉取</h2>} />
    </MemoryRouter>)
    const attention = html.indexOf('待处理事项')
    const metrics = html.indexOf('关键指标')
    expect(active ? attention : metrics).toBeLessThan(active ? metrics : attention)
    expect(html.indexOf('来源刷新失败')).toBeLessThan(html.indexOf('个套餐将在 24 小时内到期'))
    expect(html).toContain(longError)
    expect(html).toContain(longDomain)
    expect(html).toContain('最近结果：')
    expect(overviewStyles).toContain('overflow-wrap: anywhere')
    expect(overviewStyles).toContain('.admin-overview-recent { grid-column: 1 / -1; }')
  })

  it('wires the native keyboard popover for an instance with a long name', () => {
    const html = renderToStaticMarkup(<RowActions label={`${longName} 的操作`} actions={[
      { label: '暂停', onClick: () => {} }, { label: '撤销', danger: true, onClick: () => {} },
    ]} />)
    const target = html.match(/popoverTarget="([^"]+)"/i)?.[1]
    expect(target).toBeTruthy()
    expect(html).toContain(`id="${target}" popover="auto"`)
    expect(html).toContain(`aria-label="${longName} 的操作"`)
    expect(html).toContain('role="group" aria-label="行操作"')
  })

  it('exposes asynchronous success and failure to assistive technology', () => {
    expect(renderToStaticMarkup(<StatusMessage tone="success">链接已复制</StatusMessage>))
      .toContain('role="status">链接已复制')
    expect(renderToStaticMarkup(<StatusMessage tone="error">保存失败</StatusMessage>))
      .toContain('role="alert">保存失败')
  })
})
