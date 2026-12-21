import { describe, expect, it } from 'vitest'
import { classifyCatalogName } from '../../../worker/catalog/regions.js'
import { resolveGroupCandidates } from '../../../worker/catalog/groups.js'

describe('source-scoped region matching', () => {
  it.each([
    ['东京 01', 'jp'], ['大阪', 'jp'], ['node_SG_01', 'sg'], ['🇺🇸 A', 'us'],
    ['圣何塞', 'us'], ['Los Angeles', 'us'], ['TW-01', 'tw'], ['🇭🇰 1', 'hk'],
    ['Frankfurt', 'eu'], ['悉尼 IEPL', 'apac'], ['VenUS ASGuard', 'other'],
    ['官网：节点信息', undefined], ['剩余流量 100GB', undefined], ['套餐: JP', undefined],
    ['🔄 周期 | 整期总流量', undefined], ['🔔 更新提醒 | 请及时更新订阅', undefined],
    ['捷克（轮换家庭）X1', 'eu'], ['乌克兰（轮换家庭）X1', 'eu'], ['土耳其（轮换家庭）X1', 'eu'],
    ['斯里兰卡WiFicall（机房）X1', 'apac'], ['缅甸（家庭）X1', 'apac'],
  ])('classifies %s', (name, region) => {
    expect(classifyCatalogName(name)).toBe(region)
  })

  it('updates membership with the current name and skips unrelated or disabled sources', () => {
    const node = { id: 'node_1', protocol: 'ss' as const, displayName: 'SG 01', sourceIds: ['src_22' as const], retained: false }
    const group = {
      sourceIds: [], includedNodeIds: [], excludedNodeIds: [],
      rules: { sourceRegions: [{ sourceId: 'src_22' as const, regions: ['sg' as const] }] },
    }
    const snapshot = { sources: [{ id: 'src_22' as const, enabled: true }], nodes: [node] }
    expect(resolveGroupCandidates(snapshot, group)).toEqual([node])
    node.displayName = 'Tokyo 01'
    expect(resolveGroupCandidates(snapshot, group)).toEqual([])
    node.displayName = 'SG 套餐：'
    expect(resolveGroupCandidates(snapshot, group)).toEqual([])
    node.displayName = 'Singapore 02'
    snapshot.sources[0].enabled = false
    expect(resolveGroupCandidates(snapshot, group)).toEqual([])
    snapshot.sources[0].enabled = true
    expect(resolveGroupCandidates({ ...snapshot, nodes: [{ ...node, sourceIds: ['src_99'] }] }, group)).toEqual([])
  })
})
