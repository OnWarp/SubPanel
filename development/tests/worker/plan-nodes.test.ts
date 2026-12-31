import { env, exports } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import {
  applyRenameRule, defaultInboundFilter, isFilteredNodeName, partitionFilteredNodes,
} from '../../../worker/catalog/node-rules'
import { deleteSource, replaceSourceContent } from '../../../worker/catalog/import-service'
import { isInformationName } from '../../../worker/catalog/regions'
import { assignPlan, createDefinition } from '../../../worker/plans/service'
import { addPlanMembers, jsonRequest, login, setupContractedPlansAdmin, TEST_ORIGIN, withCookie } from './helpers'

const fetchApi = (path: string, init: RequestInit = {}) => exports.default.fetch(`${TEST_ORIGIN}${path}`, init)
let cookie: string
beforeEach(async () => {
  await setupContractedPlansAdmin()
  cookie = await login()
})
const admin = (path: string, body: unknown, method = 'POST') =>
  fetchApi(path, withCookie(cookie, jsonRequest(body, { method })))
const adminGet = async (path: string) => {
  const response = await fetchApi(path, withCookie(cookie))
  expect(response.status).toBe(200)
  return response.json() as Promise<any>
}

const ss = (host: string, name: string) =>
  `ss://${btoa('aes-128-gcm:password')}@${host}:8388#${encodeURIComponent(name)}`

async function createSource(content: string, name = 'Source') {
  const response = await admin('/api/admin/catalog/sources', { type: 'manual', name, content })
  expect(response.status).toBe(201)
  return (await response.json() as any).source
}

async function catalog() {
  return adminGet('/api/admin/catalog')
}

async function downloadNames(client = 'mihomo'): Promise<string[]> {
  const response = await fetchApi('/api/user/subscription', withCookie(cookie))
  expect(response.status).toBe(200)
  const { subscriptionUrl } = await response.json() as { subscriptionUrl: string }
  const body = await fetchApi(`${new URL(subscriptionUrl).pathname}/${client}`)
  expect(body.status).toBe(200)
  return parseYaml(await body.text()).proxies.map((proxy: any) => proxy.name)
}

describe('node rules (pure)', () => {
  it('filters information nodes by default keywords and pattern', () => {
    const filter = defaultInboundFilter()
    for (const name of ['官网地址', '剩余流量：100GB', '订阅到期 2027-01-01', '套餐有效期', '客服群组', '公告']) {
      expect(isFilteredNodeName(name, filter), name).toBe(true)
    }
    for (const name of ['日本东京 01', '🇺🇸 US Los Angeles', '新加坡狮城']) {
      expect(isFilteredNodeName(name, filter), name).toBe(false)
    }
    expect(isFilteredNodeName('官网地址', { enabled: false, keywords: filter.keywords })).toBe(false)
    const { kept, filtered } = partitionFilteredNodes(
      [{ displayName: '日本 01' }, { displayName: '官网' }], filter)
    expect(kept).toHaveLength(1)
    expect(filtered).toHaveLength(1)
  })

  it('recognizes the expanded keywords and information patterns without filtering region and line names', () => {
    const filter = defaultInboundFilter()
    for (const keyword of ['提醒', '续费', '充值', '工单', '电报', '微信群', 'QQ群',
      '使用说明', '注意事项', '请及时', '过期']) {
      expect(isFilteredNodeName(`服务 | ${keyword}`, filter), keyword).toBe(true)
    }
    for (const name of ['资源 | http://example.com', '资源 | HTTPS://example.com',
      'Announcement', 'Reminder', 'Support', 'Telegram', 'Quota']) {
      expect(isInformationName(name), name).toBe(true)
    }
    for (const name of ['🇭🇰 香港 IEPL 01', 'JP Tokyo Premium', 'SG Supporter 02', 'US QuotaFree 03']) {
      expect(isFilteredNodeName(name, filter), name).toBe(false)
    }
  })

  it('applies rename layers: strip prefix, replacements, prefix template', () => {
    const rule = {
      stripPrefix: '[机场] ',
      replacements: [{ from: '东京', to: 'Tokyo' }],
      prefix: '{source} · ',
    }
    expect(applyRenameRule('[机场] 日本东京 01', rule, { source: 'qianlink' }))
      .toBe('qianlink · 日本Tokyo 01')
    expect(applyRenameRule('日本 01', { replacements: [], prefix: '{plan}-' }, { plan: 'AI订阅' }))
      .toBe('AI订阅-日本 01')
    expect(applyRenameRule('日本 01', undefined)).toBe('日本 01')
    // A rule cannot blank out a node name.
    expect(applyRenameRule('日本', { replacements: [{ from: '日本', to: '' }] })).toBe('日本')
  })
})

describe('source inbound pipeline', () => {
  it('filters information nodes at sync, records the count, labels regions', async () => {
    const source = await createSource([
      ss('jp.example.com', '日本东京 01'),
      ss('us.example.com', '美国洛杉矶 01'),
      ss('info1.example.com', '官网地址 example.com'),
      ss('info2.example.com', '剩余流量：88GB'),
      ss('info3.example.com', '订阅有效期至 2027-01-01'),
    ].join('\n'))
    expect(source.lastFilteredCount).toBe(3)
    expect(source.lastFilteredNames).toHaveLength(3)
    const { nodes, sources } = await catalog()
    expect(nodes.map((node: any) => node.displayName).sort())
      .toEqual(['日本东京 01', '美国洛杉矶 01'])
    expect(sources[0].lastFilteredCount).toBe(3)
    const labels = Object.fromEntries(nodes.map((node: any) => [node.displayName, node.regionLabel]))
    expect(labels).toEqual({ '日本东京 01': 'jp', '美国洛杉矶 01': 'us' })
  })

  it('cleans an existing information node when the same content is synced with the default filter', async () => {
    const real = ss('jp.example.com', '日本东京 01')
    const informationName = '请及时续费'
    const content = [real, ss('info.example.com', informationName)].join('\n')
    const source = await createSource(real)
    const inboundPath = `/api/admin/catalog/sources/${source.id}/inbound`
    const sourcePath = `/api/admin/catalog/sources/${source.id}`
    expect((await admin(inboundPath, { filter: { enabled: false, keywords: [] } }, 'PUT')).status).toBe(200)
    expect((await admin(sourcePath, { content }, 'PUT')).status).toBe(200)
    expect((await catalog()).nodes.map((node: any) => node.displayName)).toEqual(['日本东京 01', informationName])

    expect((await admin(inboundPath, { filter: null }, 'PUT')).status).toBe(200)
    expect((await admin(sourcePath, { content }, 'PUT')).status).toBe(200)
    const { nodes, sources } = await catalog()
    expect(nodes.map((node: any) => node.displayName)).toEqual(['日本东京 01'])
    expect(sources[0]).toMatchObject({ lastFilteredCount: 1, lastFilteredNames: [informationName] })
  })

  it('applies inbound rename on next sync and keeps the original name', async () => {
    const source = await createSource(ss('jp.example.com', '[机场] 日本东京 01'))
    const updated = await admin(`/api/admin/catalog/sources/${source.id}/inbound`, {
      rename: { stripPrefix: '[机场] ', replacements: [], prefix: '{source} · ' },
    }, 'PUT')
    expect(updated.status).toBe(200)
    const replaced = await admin(`/api/admin/catalog/sources/${source.id}`, {
      content: ss('jp.example.com', '[机场] 日本东京 01'),
    }, 'PUT')
    expect(replaced.status).toBe(200)
    const { nodes } = await catalog()
    expect(nodes).toHaveLength(1)
    expect(nodes[0].displayName).toBe('Source · 日本东京 01')
    expect(nodes[0].originalName).toBe('[机场] 日本东京 01')
    expect(nodes[0].regionLabel).toBe('jp')
  })

  it('manual region correction survives sync; clearing reclassifies', async () => {
    const source = await createSource(ss('jp.example.com', '日本东京 01'))
    const { nodes } = await catalog()
    const nodeId = nodes[0].id
    const corrected = await admin(`/api/admin/catalog/nodes/${nodeId}/region`,
      { regionLabel: 'sg' }, 'PUT')
    expect(await corrected.json()).toMatchObject({ regionLabel: 'sg', regionLabelManual: true })
    await admin(`/api/admin/catalog/sources/${source.id}`, {
      content: ss('jp.example.com', '日本东京 01'),
    }, 'PUT')
    expect((await catalog()).nodes[0].regionLabel).toBe('sg')
    const cleared = await admin(`/api/admin/catalog/nodes/${nodeId}/region`,
      { regionLabel: null }, 'PUT')
    expect(await cleared.json()).toMatchObject({ regionLabel: 'jp', regionLabelManual: false })
  })
})

describe('plan node membership', () => {
  async function fixture() {
    const source = await createSource([
      ss('jp.example.com', '日本东京 01'),
      ss('sg.example.com', '新加坡 01'),
      ss('us.example.com', '美国洛杉矶 01'),
    ].join('\n'))
    const { nodes } = await catalog()
    const byName = Object.fromEntries(nodes.map((node: any) => [node.displayName, node.id]))
    const plan = await createDefinition(env.DB, {
      name: 'AI订阅', description: '', enabled: true, remark: null,
      durationSeconds: null,
    }, 'usr_1')
    await addPlanMembers(plan.id, [byName['日本东京 01'], byName['新加坡 01']])
    await assignPlan(env, 'usr_1', plan.id, { durationMode: 'permanent' }, 'usr_1')
    return { source, byName, plan }
  }

  it('members are the only node path for the plan', async () => {
    const { byName, plan } = await fixture()
    expect((await downloadNames()).sort()).toEqual(['新加坡 01', '日本东京 01'])
    const view = await adminGet(`/api/admin/plan-definitions/${plan.id}/nodes`)
    expect(view).not.toHaveProperty('mode')
    expect(view).not.toHaveProperty('legacyGroupIds')
    expect(view.members.map((member: any) => member.nodeId).sort())
      .toEqual([byName['日本东京 01'], byName['新加坡 01']].sort())
  })

  it('member exclusion and outbound rename shape the subscription', async () => {
    const { byName, plan } = await fixture()
    const excluded = await admin(`/api/admin/plan-definitions/${plan.id}/nodes`, {
      excludedNodeIds: [byName['新加坡 01']],
      includedNodeIds: [byName['美国洛杉矶 01']],
    }, 'PUT')
    expect(excluded.status).toBe(200)
    expect((await downloadNames()).sort()).toEqual(['日本东京 01', '美国洛杉矶 01'])

    const renamed = await admin(`/api/admin/plan-definitions/${plan.id}/outbound-rename`, {
      rename: { replacements: [{ from: '01', to: 'A' }], prefix: '{plan} · ' },
    }, 'PUT')
    expect(renamed.status).toBe(200)
    expect((await downloadNames()).sort()).toEqual(['AI订阅 · 日本东京 A', 'AI订阅 · 美国洛杉矶 A'])
    // Stored names are untouched by the outbound layer.
    const { nodes } = await catalog()
    expect(nodes.map((node: any) => node.displayName)).toContain('日本东京 01')
  })

  it('D1 regression rolls back rules when membership fails', async () => {
    const { source, plan } = await fixture()
    await env.DB.prepare(`CREATE TRIGGER reject_auto BEFORE INSERT ON plan_node_members
      WHEN NEW.origin='auto' BEGIN SELECT RAISE(ABORT,'member failure'); END`).run()
    try {
      const result = await admin(`/api/admin/plan-definitions/${plan.id}/source-rules`, {
        rules: [{ sourceId: source.id, autoInclude: true }],
      }, 'PUT')
      expect(result.ok).toBe(false)
      expect(await env.DB.prepare('SELECT 1 FROM plan_source_rules WHERE plan_id=?').bind(plan.id).first()).toBeNull()
    } finally {
      await env.DB.prepare('DROP TRIGGER reject_auto').run()
    }
  })

  it('source auto-include adds synced nodes, exclusion blocks it', async () => {
    const { source, byName, plan } = await fixture()
    const rules = await admin(`/api/admin/plan-definitions/${plan.id}/source-rules`, {
      rules: [{ sourceId: source.id, autoInclude: true, regions: ['jp', 'sg', 'us'] }],
    }, 'PUT')
    expect(rules.status).toBe(200)
    let view = await adminGet(`/api/admin/plan-definitions/${plan.id}/nodes`)
    expect(view.members.filter((m: any) => m.relation === 'included')).toHaveLength(3)

    await admin(`/api/admin/plan-definitions/${plan.id}/nodes`, {
      excludedNodeIds: [byName['美国洛杉矶 01']],
    }, 'PUT')
    // A new node from the source joins automatically on sync; the excluded
    // node stays out.
    const replaced = await admin(`/api/admin/catalog/sources/${source.id}`, {
      content: [
        ss('jp.example.com', '日本东京 01'),
        ss('sg.example.com', '新加坡 01'),
        ss('us.example.com', '美国洛杉矶 01'),
        ss('tw.example.com', '台湾台北 01'),
      ].join('\n'),
    }, 'PUT')
    expect(replaced.status).toBe(200)
    view = await adminGet(`/api/admin/plan-definitions/${plan.id}/nodes`)
    const includedNames = view.members
      .filter((m: any) => m.relation === 'included')
      .map((m: any) => m.displayName)
    // tw is outside the rule regions, us is excluded.
    expect(includedNames.sort()).toEqual(['新加坡 01', '日本东京 01'])
    expect((await downloadNames()).sort()).toEqual(['新加坡 01', '日本东京 01'])
  })

  it('keeps surviving selections, adds auto members and cleans up deleted nodes and source rules', async () => {
    const { source, byName, plan } = await fixture()
    const jp = byName['日本东京 01']
    const sg = byName['新加坡 01']
    expect((await admin(`/api/admin/plan-definitions/${plan.id}/source-rules`, {
      rules: [{ sourceId: source.id, autoInclude: true }],
    }, 'PUT')).status).toBe(200)
    // The contracted plan fixture retains selections under the legacy archive.
    await env.DB.prepare(`INSERT INTO legacy_subscriptions_archive
      (id,name,token_hash,token_prefix,encrypted_token,enabled,default_client,revision,created_at,updated_at)
      VALUES ('sub_99','fixture','fixture','fixture','{}',1,'mihomo',1,datetime('now'),datetime('now'))`).run()
    await env.DB.prepare(`INSERT INTO subscription_nodes VALUES ('sub_99',?,0),('sub_99',?,1)`).bind(jp, sg).run()
    await replaceSourceContent(env, source.id, [
      ss('jp.example.com', '日本东京 01'), ss('tw.example.com', '台湾台北 01'),
    ].join('\n'))
    const selections = () => env.DB.prepare('SELECT node_id FROM subscription_nodes WHERE subscription_id=?').bind('sub_99').all()
    expect((await selections()).results).toEqual([{ node_id: jp }])
    expect((await downloadNames()).sort()).toEqual(['台湾台北 01', '日本东京 01'])
    await deleteSource(env, source.id)
    expect((await selections()).results).toEqual([])
    for (const table of ['plan_node_members', 'plan_source_rules']) {
      expect(await env.DB.prepare(`SELECT 1 FROM ${table} WHERE plan_id=?`).bind(plan.id).first()).toBeNull()
    }
  })

  it('member mode drives plan counts and the user node list', async () => {
    const { byName, plan } = await fixture()
    await admin(`/api/admin/plan-definitions/${plan.id}/nodes`, {
      excludedNodeIds: [byName['新加坡 01']],
    }, 'PUT')
    const detail = await adminGet(`/api/admin/plan-definitions/${plan.id}`)
    expect(detail.plan.nodeCount).toBe(1)
    const mine = await fetchApi('/api/me/plans', withCookie(cookie))
    expect(mine.status).toBe(200)
    const mineBody = await mine.json() as any
    expect(mineBody.items[0]).toMatchObject({ name: 'AI订阅', nodeCount: 1 })
    expect(mineBody.items[0]).not.toHaveProperty('nodeGroupCount')
    const userNodes = await fetchApi('/api/user/nodes?page=1&pageSize=20', withCookie(cookie))
    expect(userNodes.status).toBe(200)
    const userBody = await userNodes.json() as any
    expect(userBody.nodes.map((node: any) => node.name)).toEqual(['日本东京 01'])
    expect(userBody.nodes[0].regionLabel).toBe('jp')
    expect(userBody.regionOptions).toEqual([{ id: 'jp', name: '日本' }])
    expect(userBody).not.toHaveProperty('groupOptions')
  })

  it('candidates filter by region and source with current relation', async () => {
    const { source, plan } = await fixture()
    const jp = await adminGet(`/api/admin/plan-definitions/${plan.id}/node-candidates?region=jp`)
    expect(jp.candidates).toHaveLength(1)
    expect(jp.candidates[0]).toMatchObject({ displayName: '日本东京 01', relation: 'included' })
    const bySource = await adminGet(
      `/api/admin/plan-definitions/${plan.id}/node-candidates?sourceId=${source.id}`)
    expect(bySource.candidates).toHaveLength(3)
    expect(bySource.candidates.find((c: any) => c.displayName === '美国洛杉矶 01').relation).toBeNull()
  })
})
