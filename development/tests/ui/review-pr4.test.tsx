import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import type { AdminOverview } from '../../../shared/admin-overview'
import { DistributionSummary } from '../../../src/features/dashboard/DistributionSummary'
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
  it('renders four linked metrics and combines attention into the exception list', () => {
    const html = renderToStaticMarkup(<MemoryRouter>
      <DistributionSummary overview={overview} revision={0} />
    </MemoryRouter>)
    expect(html.match(/class="admin-overview-metric"/g)).toHaveLength(4)
    expect(html).toContain('aria-label="活跃用户 1"')
    expect(html).toContain('href="/users?status=enabled"')
    expect(html).toContain('href="/operations/providers"')
    expect(html).toContain('href="/plans"')
    expect(html.match(/待处理异常/g)).toHaveLength(1)
    expect(html).toContain('1 个来源刷新失败')
    expect(html).toContain('href="/operations/providers?status=error#subscription-sources"')
    expect(html).toContain('1 个套餐将在 24 小时内到期')
    expect(html).not.toContain(longError)
    expect(overviewStyles).toContain('overflow-wrap: anywhere')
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
