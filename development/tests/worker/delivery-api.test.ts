import { env, exports } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import { assignPlan, createDefinition } from '../../../worker/plans/service'
import { bindFixtureTemplate, jsonRequest, login, setupContractedPlansAdmin, TEST_ORIGIN, withCookie } from './helpers'
import { installDeliverySchema } from './d1'

beforeEach(async () => {
  await setupContractedPlansAdmin()
  await installDeliverySchema()
})

async function fixture(content = `ss://${btoa('aes-128-gcm:fixture')}@delivery.example:8388#Delivery`) {
  const auth = withCookie(await login())
  const source = await exports.default.fetch(TEST_ORIGIN + '/api/admin/catalog/sources',
    jsonRequest({ type: 'manual', name: 'Delivery source', content }, auth))
  expect(source.status).toBe(201)
  const catalog = await exports.default.fetch(TEST_ORIGIN + '/api/admin/catalog', auth)
  const { nodes } = await catalog.json<{ nodes: { id: string }[] }>()
  await bindFixtureTemplate('usr_1', { name: 'Delivery authorization', nodeIds: nodes.map(node => node.id) })
  const group = await exports.default.fetch(TEST_ORIGIN + '/api/admin/catalog/groups',
    jsonRequest({ name: 'Delivery plan group', sourceIds: [], includedNodeIds: nodes.map(node => node.id), excludedNodeIds: [], nodeOrder: [] }, auth))
  expect(group.status).toBe(201)
  const { group: { id: groupId } } = await group.json<{ group: { id: string } }>()
  const plan = await createDefinition(env.DB, {
    name: 'Delivery plan', description: '', enabled: true, remark: null, durationSeconds: null, nodeGroupIds: [groupId],
  }, 'usr_1')
  await assignPlan(env, 'usr_1', plan.id, { durationMode: 'permanent' }, 'usr_1')
  const summary = await exports.default.fetch(TEST_ORIGIN + '/api/user/subscription', auth)
  expect(summary.status).toBe(200)
  const { subscriptionUrl } = await summary.json<{ subscriptionUrl: string }>()
  return { auth, nodes, path: new URL(subscriptionUrl).pathname }
}

it('renders live catalog data and handles conditional requests after a node edit', async () => {
  const { auth, nodes, path } = await fixture()
  const url = TEST_ORIGIN + path + '/mihomo'
  const initial = await exports.default.fetch(url)
  expect(initial.status).toBe(200)
  const etag = initial.headers.get('etag')!
  expect(parseYaml(await initial.text()).proxies).toMatchObject([{ name: 'Delivery', server: 'delivery.example' }])
  const conditional = { headers: { 'If-None-Match': etag } }
  expect((await exports.default.fetch(url, conditional)).status).toBe(304)
  const edited = await exports.default.fetch(TEST_ORIGIN + '/api/admin/catalog/nodes/' + nodes[0].id,
    jsonRequest({ displayName: 'Updated delivery' }, withCookie(new Headers(auth.headers).get('cookie')!, { method: 'PATCH' })))
  expect(edited.status).toBe(200)
  const changed = await exports.default.fetch(url, conditional)
  expect(changed.status).toBe(200)
  expect(changed.headers.get('etag')).not.toBe(etag)
  expect(parseYaml(await changed.text()).proxies).toMatchObject([{ name: 'Updated delivery' }])
})

it('uses built-in formats, rejects the retired public path, and serves the restored administrator list', async () => {
  const { auth, path } = await fixture()
  const generic = await exports.default.fetch(TEST_ORIGIN + path, { headers: { 'User-Agent': 'custom-test-client' } })
  expect(generic.status).toBe(200)
  expect(generic.headers.get('x-subscription-client')).toBe('generic')
  expect(atob(await generic.text())).toContain('delivery.example')
  for (const client of ['clash', 'sing-box', 'surge', 'loon', 'quantumult-x', 'v2rayng', 'neko-box', 'shadowrocket']) {
    const response = await exports.default.fetch(TEST_ORIGIN + path + '/' + client)
    expect(response.status, client).toBe(200)
    const body = await response.text()
    expect(body.includes('delivery.example') ? body : atob(body), client).toContain('delivery.example')
  }
  expect((await exports.default.fetch(TEST_ORIGIN + path.replace('/s/', '/sub/'))).status).toBe(404)
  const adminSubscriptions = await exports.default.fetch(TEST_ORIGIN + '/api/admin/subscriptions', auth)
  expect(adminSubscriptions.status).toBe(200)
  // assignPlan does not write delivery_subscriptions (legacy store), so the
  // restored list is empty here; populated lists are covered by
  // admin-subscriptions.test.ts.
  expect(await adminSubscriptions.json()).toEqual({ subscriptions: [] })
})

it('renders the share page for an unknown token document and keeps the JSON 404', async () => {
  const unknown = 'unknowntoken0001'
  const html = await exports.default.fetch(TEST_ORIGIN + '/s/' + unknown, { headers: { accept: 'text/html' } })
  expect(html.status).toBe(200)
  expect(html.headers.get('content-type')).toContain('text/html')
  expect(html.headers.get('cache-control')).toContain('private, no-store')
  expect(await html.text()).toContain('spa-shell-test-fixture')

  const malformed = await exports.default.fetch(TEST_ORIGIN + '/s/doesnotexist1234567890', { headers: { accept: 'text/html' } })
  expect(malformed.status).toBe(200)
  expect(malformed.headers.get('content-type')).toContain('text/html')

  const json = await exports.default.fetch(TEST_ORIGIN + '/s/' + unknown, { headers: { accept: 'application/json' } })
  expect(json.status).toBe(404)
  expect(await json.json()).toMatchObject({ error: { code: 'SUBSCRIPTION_NOT_FOUND', message: '订阅不存在' } })

  const omitted = await exports.default.fetch(TEST_ORIGIN + '/s/' + unknown)
  expect(omitted.status).toBe(404)
  expect(await omitted.json()).toMatchObject({ error: { code: 'SUBSCRIPTION_NOT_FOUND' } })

  const clientPath = await exports.default.fetch(TEST_ORIGIN + '/s/' + unknown + '/mihomo', { headers: { accept: 'text/html' } })
  expect(clientPath.status).toBe(404)
  expect(await clientPath.json()).toMatchObject({ error: { code: 'SUBSCRIPTION_NOT_FOUND' } })

  const legacy = await exports.default.fetch(TEST_ORIGIN + '/sub/' + unknown, { headers: { accept: 'text/html' } })
  expect(legacy.status).toBe(404)
  expect(await legacy.json()).toMatchObject({ error: { code: 'NOT_FOUND' } })

  const { path } = await fixture()
  const live = await exports.default.fetch(TEST_ORIGIN + path, {
    headers: { accept: 'text/html', 'user-agent': 'custom-test-client' },
  })
  expect(live.status).toBe(200)
  expect(live.headers.get('x-subscription-client')).toBe('generic')
  expect(live.headers.get('content-type') ?? '').not.toContain('text/html')
  expect(atob(await live.text())).toContain('delivery.example')
})

it('renders an imported Hysteria2 PEM certificate as a Mihomo fingerprint', async () => {
  const certificate = '-----BEGIN CERTIFICATE-----\nAQID\n-----END CERTIFICATE-----'
  const { path } = await fixture(`hysteria2://password@hy2.example.com:443?cert=${encodeURIComponent(certificate)}#HY2`)
  const response = await exports.default.fetch(TEST_ORIGIN + path + '/mihomo')
  expect(response.status).toBe(200)
  const [proxy] = parseYaml(await response.text()).proxies
  expect(proxy).toMatchObject({
    type: 'hysteria2',
    fingerprint: '03:90:58:C6:F2:C0:CB:49:2C:53:3B:0A:4D:14:EF:77:CC:0F:78:AB:CC:CE:D5:28:7D:84:A1:A2:01:1C:FB:81',
  })
  expect(proxy).not.toHaveProperty('certificate')
})
