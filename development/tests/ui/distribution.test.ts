import { describe, expect, it } from 'vitest'
import { labels, parseExceptions, parseOverview } from '../../../src/features/dashboard/distribution'
import { slotCost } from '../../../src/features/providers/supply'
import { providerSelection, targetUrl } from '../../../src/features/providers/provider-links'

describe('分发运营台', () => {
  const overview = {
    onSalePlans: 3, activeInstances: 2, pools: { total: 1, fillRate: 0.6, freeSlots: 2 },
    balanceMinor: null, monthCostMinor: 123, monthRevenueMinor: null, exceptions: { pool_full: 1 },
  }
  it('保留后端口径和空金额，未就绪为真实零值，拒绝残缺数据', () => {
    expect(parseOverview(overview)).toEqual(overview)
    expect(parseOverview({ ...overview, dataReady: false })).toEqual({ ...overview, dataReady: false })
    expect(parseOverview({ ...overview, pools: {} })).toBeNull()
    expect(parseExceptions({ error: '404' })).toBeNull()
    expect(parseExceptions([])).toEqual([])
  })
  it('按严重程度稳定排序并提供中文标签', () => {
    const rows = ['info', 'critical', 'warning', 'error'].map(severity => ({
      severity, title: '供应池', detail: '无空槽', actionLabel: '查看', type: 'pool_full', target: { kind: 'pool', id: '1' },
    }))
    expect(parseExceptions(rows)).toEqual([rows[1], rows[3], rows[2], rows[0]])
    expect(Object.values(labels)).toEqual(['开通失败', '额度将满', '低余额', '到期将至', '池满', '金钥失效'])
  })
  it('按每池槽数与套餐时长分摊成本，缺少报价时不猜测', () => {
    expect(slotCost(500, 3, 7 * 86400)).toBe(39)
    expect(slotCost(500, 4, null)).toBe(125)
    expect(slotCost(500, 4, 90 * 86400)).toBe(375)
    expect(slotCost(undefined, 4)).toBeNull()
    expect(slotCost(0, 4)).toBeNull()
    expect(slotCost(500, 0)).toBeNull()
  })
  it('兼容原有上游定位参数', () => {
    const id = 'a&b +1'
    for (const [kind, tab] of [['pool', '供应池'], ['slot', '槽位'], ['account', '账户']] as const) {
      const url = new URL(targetUrl({ kind, id }), 'https://local.test')
      expect(url.pathname).toBe('/operations/providers')
      expect(url.searchParams.get('view')).toBe('mitce')
      expect(providerSelection(url.searchParams)).toEqual({ tab, focus: id })
    }
    expect(targetUrl({ kind: 'user', id: 'a/b' })).toBe('/users/a%2Fb')
    expect(providerSelection(new URLSearchParams('tab=unknown&focus=1'))).toEqual({ tab: '账户', focus: undefined })
  })
})
