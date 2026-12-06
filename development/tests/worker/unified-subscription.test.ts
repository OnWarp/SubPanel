import { env, exports } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import { markModuleReady } from '../../../worker/db/module-switch'
import { readCatalog, writeCatalog } from '../../../worker/catalog/repository'
import { createEntitlementTemplate, updateEntitlementTemplate } from '../../../worker/delivery/entitlement-templates'
import { mutateBinding, mutateBindingsByUser, readBindingRevision, readBindings } from '../../../worker/delivery/bindings'
import { aggregateBindings, resolveUserSubscription, uniqueConnections } from '../../../worker/delivery/aggregate'
import { readUserAccess, userSubscriptionPublicReady } from '../../../worker/delivery/user-access'
import { enforceUnifiedOutputLimit, loadUnifiedArtifact } from '../../../worker/delivery/unified-artifacts'
import { assignPlan, changeToken, createDefinition, updateDefinition } from '../../../worker/plans/service'
import { createToken } from '../../../worker/delivery/service'
import { createFixtureAccount, jsonRequest, login, setupContractedPlansAdmin, TEST_ORIGIN, withCookie } from './helpers'

const userId = 'usr_1'
const instant = Date.parse('2027-01-31T13:00:00.000Z')
const invoke = (path: string, init?: RequestInit) => exports.default.fetch(new URL(path, TEST_ORIGIN), init)
let cookie: string
let templateId: string
let nodeId: string
let otherNodeId: string
let groupId: string
let planGroupIds: string[]

const config = (nodeIds: string[], quotaBytes: number | null = null) => ({
  groupIds: [], nodeIds, duration: { unit: 'month' as const, value: 1 }, quotaBytes,
  resetPolicy: 'none' as const, limits: { speedLimitMbps: 0 },
})
const makeTemplate = (nodes: string[], quota?: number, owner?: string) => createEntitlementTemplate(env.DB, {
  name: 'Unified test fixture', description: '', allowRedemption: false, config: config(nodes, quota),
}, userId, 'enabled', owner)
const assign = (expectedRevision: number, startsAt: number, expiresAt: number | null) => ({
  mode: 'assign' as const, requestId: crypto.randomUUID(), expectedRevision, startsAt,
  expiry: expiresAt === null ? { type: 'permanent' as const } : { type: 'absolute' as const, expiresAt },
})
const resolve = async (now: number, id = userId) => resolveUserSubscription(env.DB, id, now, await readCatalog(env))

const createPlan = (nodeGroupIds = [planGroupIds[0]]) => createDefinition(env.DB, {
  name: 'Unified plan fixture', description: '', enabled: true, remark: null, durationSeconds: null, nodeGroupIds,
}, userId)
const grantPlan = (planId: string, startsAt: number, expiresAt: number | null) => assignPlan(env, userId, planId,
  expiresAt === null ? { durationMode: 'permanent', startsAt } : { durationMode: 'custom', startsAt, expiresAt }, userId)

beforeEach(async () => {
  await setupContractedPlansAdmin()
  cookie = await login()
  const create = async (path: string, body: unknown) => {
    const response = await invoke(path, withCookie(cookie, jsonRequest(body)))
    expect(response.status).toBe(201)
    return response.json() as Promise<Record<string, { id: string }>>
  }
  const userInfo = btoa(`aes-128-gcm:${crypto.randomUUID()}`)
  const { source } = await create('/api/admin/catalog/sources', {
    name: 'Unified test source', type: 'manual',
    content: `ss://${userInfo}@one.example:8388#One\nss://${userInfo}@two.example:8388#Two`,
  })
  const { group } = await create('/api/admin/catalog/groups', { name: 'Unified group', sourceIds: [source.id], includedNodeIds: [], excludedNodeIds: [], nodeOrder: [] })
  groupId = group.id
  ;[nodeId, otherNodeId] = (await readCatalog(env)).nodes.map(({ id }) => id)
  planGroupIds = []
  for (const id of [nodeId, otherNodeId]) {
    const { group: nodeGroup } = await create('/api/admin/catalog/groups', {
      name: `Single node ${id}`, sourceIds: [], includedNodeIds: [id], excludedNodeIds: [], nodeOrder: [],
    })
    planGroupIds.push(nodeGroup.id)
  }
  templateId = (await makeTemplate([nodeId])).id
})

it('replays the same request, upserts a single binding, and leaves its token stable', async () => {
  const first = { mode: 'assign', requestId: crypto.randomUUID(), expectedRevision: 0, expiry: { type: 'default' }, startsAt: instant } as const
  const [result, duplicate] = await Promise.all([
    mutateBinding(env, userId, templateId, first, userId, instant),
    mutateBinding(env, userId, templateId, first, userId, instant),
  ])
  expect(result).toEqual(duplicate)
  expect(result.changes[0].after.expires_at).toBe(instant + 30 * 86400_000)
  const tokenBefore = (await readUserAccess(env.DB, { userId }))!.token_hash
  const reassigned = await mutateBinding(env, userId, templateId, assign(result.revision, instant + 1, null), userId, instant + 1)
  const renewed = await mutateBinding(env, userId, templateId, {
    mode: 'renew', expectedRevision: reassigned.revision, requestId: crypto.randomUUID(), expiry: { type: 'default' },
  }, userId, instant)
  expect(renewed.changes[0].after.expires_at).toBeNull()
  expect(await readBindings(env.DB, userId)).toHaveLength(1)
  expect((await readUserAccess(env.DB, { userId }))!.token_hash).toBe(tokenBefore)
  expect(await env.DB.prepare('PRAGMA foreign_key_check').all()).toMatchObject({ results: [] })
})

it('measures redemption from the redemption instant even when a binding is still active', async () => {
  const existing = await mutateBinding(env, userId, templateId,
    assign(0, instant - 100, instant + 86400_000), userId, instant)
  const redeemed = await mutateBinding(env, userId, templateId, {
    mode: 'redeem', expectedRevision: existing.revision, requestId: crypto.randomUUID(),
    expiry: { type: 'duration', duration: { unit: 'month', value: 1 } },
  }, userId, instant)
  expect(redeemed.changes[0].after.expires_at).toBe(Date.parse('2027-02-28T13:00:00.000Z'))
})

it('reports administrative summary states and separates permanent and finite grants', async () => {
  const path = `/api/admin/users/${userId}/subscription/summary`
  const summary = async () => {
    const response = await invoke(path, withCookie(cookie))
    expect(response.status).toBe(200)
    return response.json()
  }
  expect(await summary()).toMatchObject({
    status: 'none', effectiveBindingCount: 0, latestExpiresAt: null, lastExpiredAt: null, permanent: false, nodes: [],
  })
  const now = Date.now()
  const expired = now - 1000
  const finite = now + 60_000
  const plan = await createPlan()
  await grantPlan(plan.id, now - 10_000, expired)
  expect(await summary()).toMatchObject({
    status: 'expired', effectiveBindingCount: 0, latestExpiresAt: null, lastExpiredAt: new Date(expired).toISOString(),
  })
  await grantPlan(plan.id, now - 100, finite)
  await grantPlan(plan.id, now - 100, null)
  expect(await summary()).toMatchObject({
    status: 'active', effectiveBindingCount: 2, latestExpiresAt: new Date(finite).toISOString(),
    expiresAt: null, permanent: true, nodes: [{ name: expect.any(String), protocol: expect.any(String) }],
  })
})

it('enforces private plan ownership and resolves concurrent replacement without partial writes', async () => {
  await createFixtureAccount('other', crypto.randomUUID())
  const privateTemplate = await makeTemplate([otherNodeId], undefined, userId)
  const base = await mutateBinding(env, userId, templateId, assign(0, instant, null), userId, instant)
  await expect(mutateBinding(env, 'usr_2', privateTemplate.id, assign(0, instant, null), userId, instant))
    .rejects.toMatchObject({ status: 404, code: 'SUBSCRIPTION_NOT_FOUND' })
  expect(await readBindings(env.DB, 'usr_2')).toEqual([])
  const next = await makeTemplate([otherNodeId])
  const [a, b] = await Promise.allSettled([
    mutateBinding(env, userId, next.id, {
      ...assign(base.revision, instant, null), mode: 'replaceAll', confirm: true, newTemplateId: next.id,
    }, userId, instant),
    mutateBinding(env, userId, templateId, {
      mode: 'pause', requestId: crypto.randomUUID(), expectedRevision: base.revision,
    }, userId, instant),
  ])
  expect([a, b].filter(result => result.status === 'fulfilled')).toHaveLength(1)
  const rows = (await readBindings(env.DB, userId)).map(row => [row.template_id, row.status])
  expect(rows).toEqual(a.status === 'fulfilled'
    ? [[templateId, 'revoked'], [next.id, 'active']].sort()
    : [[templateId, 'paused']])
})

it('resolves the union across future, permanent, disabled and exact expiry boundaries', async () => {
  const other = await makeTemplate([nodeId, otherNodeId])
  const first = await mutateBinding(env, userId, templateId, assign(0, instant, null), userId, instant)
  await mutateBinding(env, userId, other.id, assign(first.revision, instant + 10, instant + 20), userId, instant)
  expect((await resolve(instant - 1)).status).toBe('pending')
  expect(await resolve(instant)).toMatchObject({ permanent: true, nextTransitionAt: instant + 10, nodes: [{ id: nodeId }] })
  expect((await resolve(instant + 10)).nodes.map(node => node.id).sort()).toEqual([nodeId, otherNodeId].sort())
  const disabled = await updateEntitlementTemplate(env.DB, other.id, { status: 'disabled', expectedRevision: other.revision }, userId)
  expect((await resolve(instant + 10)).nodes.map(node => node.id)).toEqual([nodeId])
  await updateEntitlementTemplate(env.DB, other.id, { status: 'enabled', expectedRevision: disabled.revision }, userId)
  expect((await resolve(instant + 19)).nodes).toHaveLength(2)
  expect((await resolve(instant + 20)).nodes.map(node => node.id)).toEqual([nodeId])
  const [node] = (await readCatalog(env)).nodes
  expect(uniqueConnections([node, { ...node, id: 'node_777', displayName: 'Alias' },
    { ...node, id: 'node_778', credentials: { ...node.credentials, password: crypto.randomUUID() } },
    { ...node, id: 'node_779', tls: { enabled: true } },
    { ...node, id: 'node_780', transport: { type: 'ws' } }])).toHaveLength(4)
})

it('validates conditional GET, retains the migrated aggregate link and renders current plan and catalog data', async () => {
  const now = Date.now()
  const legacyToken = 'LegacyToken12345'
  const { tokenHash, encryptedToken } = await createToken(env.DATA, legacyToken)
  const path = `/s/${legacyToken}`
  expect((await invoke(path)).status).toBe(404)
  // Seed the credential in the shape produced by the plan backfill.
  await env.DB.prepare(`INSERT INTO subscription_tokens (id,scope,user_id,token_digest,token_ciphertext,created_at)
    VALUES (?,'aggregate',?,?,?,?)`)
    .bind(`migration:access:${userId}`, userId, tokenHash, JSON.stringify(encryptedToken), new Date(now).toISOString()).run()
  const plan = await createPlan()
  const { instance } = await grantPlan(plan.id, now - 100, null)
  await env.DB.prepare('DELETE FROM system_settings WHERE key=?').bind(userSubscriptionPublicReady).run()
  expect((await invoke('/api/user/subscription', withCookie(cookie))).status).toBe(404)
  expect((await invoke(path)).status).toBe(404)
  await markModuleReady(env.DB, userSubscriptionPublicReady)
  const summary = await invoke('/api/user/subscription', withCookie(cookie))
  expect(summary.status).toBe(200)
  const url = new URL((await summary.json() as { subscriptionUrl: string }).subscriptionUrl)
  expect(url.pathname).toBe(path)
  const response = await invoke(path)
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  const tag = response.headers.get('etag')!
  expect(tag).toBeTruthy()
  const conditional = { headers: { 'If-None-Match': tag } }
  expect((await invoke(path, conditional)).status).toBe(304)
  await updateDefinition(env.DB, plan.id, 1, { nodeGroupIds: [planGroupIds[1]] }, userId)
  const changed = await invoke(path, conditional)
  expect(changed.status).toBe(200)
  expect(changed.headers.get('etag')).not.toBe(tag)
  expect(await env.DB.prepare('SELECT starts_at FROM user_plans WHERE id=?').bind(instance.id)
    .first<number>('starts_at')).toBe(now - 100)
  const catalog = await readCatalog(env)
  await writeCatalog(env, { ...catalog, nodes: catalog.nodes.map(node => ({ ...node, displayName: 'Changed node' })) })
  const changedAgain = await invoke(path, { headers: { 'If-None-Match': changed.headers.get('etag')! } })
  expect(changedAgain.status).toBe(200)
  expect(changedAgain.headers.get('etag')).not.toBe(changed.headers.get('etag'))
  // 下发文件名按订阅名称规则：聚合订阅 = 品牌名.用户名，单个订阅 = 套餐名称.用户名。
  expect(response.headers.get('content-disposition'))
    .toBe(`attachment; filename="SubPanel.admin"; filename*=UTF-8''SubPanel.admin`)
  const { raw: packageToken } = await changeToken(env, userId, instance.id, userId, 'copy')
  const packageFetch = await invoke(`/s/${packageToken}`)
  expect(packageFetch.status).toBe(200)
  expect(packageFetch.headers.get('content-disposition'))
    .toBe(`attachment; filename="Unified plan fixture.admin"; filename*=UTF-8''${encodeURIComponent('Unified plan fixture.admin')}`)
  expect((await invoke('/api/user/subscription/reset-token', withCookie(cookie, jsonRequest({})))).status).toBe(200)
  expect((await invoke(path, conditional)).status).toBe(404)
  const current = new URL((await (await invoke('/api/user/subscription', withCookie(cookie))).json() as { subscriptionUrl: string }).subscriptionUrl)
  expect((await invoke(current.pathname)).status).toBe(200)
  await env.DB.prepare('UPDATE users SET enabled=0 WHERE id=?').bind(userId).run()
  expect((await invoke(current.pathname, conditional)).status).toBe(404)
})

it('flags unverified quotas across unified bindings', async () => {
  const limited = await makeTemplate([nodeId], 1)
  const first = await mutateBinding(env, userId, templateId, assign(0, instant - 1000, null), userId, instant)
  await mutateBinding(env, userId, limited.id, assign(first.revision, instant - 1000, null), userId, instant)
  expect(await resolve(instant)).toMatchObject({
    diagnostics: [], unverifiedQuota: true, nodes: [{ id: nodeId }],
  })
})

it('uses built-in conversion and keeps user artifacts isolated', async () => {
  const now = Date.now()
  const other = await makeTemplate([otherNodeId])
  await createFixtureAccount('other', crypto.randomUUID())
  await mutateBinding(env, userId, templateId, assign(0, now - 100, null), userId, now)
  await mutateBinding(env, 'usr_2', other.id, assign(0, now - 100, null), userId, now)
  const emptyPlan = await createPlan([])
  await grantPlan(emptyPlan.id, now - 100, null)
  await markModuleReady(env.DB, userSubscriptionPublicReady)
  await Promise.all([userId, 'usr_2'].map(id => changeToken(env, id, null, id, 'copy')))
  const [one, two] = await Promise.all([userId, 'usr_2'].map(async id => (await readUserAccess(env.DB, { userId: id }))!))
  const a = await loadUnifiedArtifact(env, userId, one.token_hash!, 'mihomo')
  const b = await loadUnifiedArtifact(env, 'usr_2', two.token_hash!, 'mihomo')
  expect(a.body).toContain('one.example')
  expect(a.body).not.toContain('two.example')
  expect(b.body).toContain('two.example')
  expect(b.body).not.toContain('one.example')
  await expect(loadUnifiedArtifact(env, 'usr_2', one.token_hash!, 'mihomo')).rejects.toMatchObject({ status: 404 })

  expect(a.conversionVersion).toBe(b.conversionVersion)
  expect((await invoke('/api/admin/system/subscription-templates', withCookie(cookie))).status).toBe(404)
})

it('uses per-user batch transactions and limits artifact lifetime to the next authorization transition', async () => {
  const now = Date.now()
  const other = await makeTemplate([otherNodeId])
  await createFixtureAccount('other', crypto.randomUUID())
  const input = assign(0, now - 100, now + 50_000)
  const batch = [
    { userId, templateId, input },
    { userId: 'usr_2', templateId: other.id, input: { ...input, expectedRevision: 3 } },
  ]
  const results = await mutateBindingsByUser(env, batch, userId)
  expect(results.map(result => result.status)).toEqual(['fulfilled', 'rejected'])
  expect(await mutateBindingsByUser(env, [batch[0]], userId)).toEqual([results[0]])
  expect(await readBindings(env.DB, 'usr_2')).toHaveLength(0)

  const bindingRevision = await readBindingRevision(env.DB, userId)
  await mutateBinding(env, userId, other.id, assign(bindingRevision, now + 20_000, null), userId, now)
  await changeToken(env, userId, null, userId, 'copy')
  const access = (await readUserAccess(env.DB, { userId }))!
  await markModuleReady(env.DB, userSubscriptionPublicReady)
  const artifact = await loadUnifiedArtifact(env, userId, access.token_hash!, 'generic')
  expect(artifact.validUntil).toBe(now + 20_000)
})

it('returns an empty plan view before a grant and exposes only display nodes', async () => {
  await markModuleReady(env.DB, userSubscriptionPublicReady)
  const path = '/api/user/subscription'
  const summary = async () => (await invoke(path, withCookie(cookie))).json<{ subscriptionUrl: string | null }>()
  const now = Date.now()
  expect(await summary()).toMatchObject({
    source: 'plans', status: 'none', nodeCount: 0, hasAvailableNodes: false, subscriptionUrl: null, packages: [],
  })
  const plan = await createPlan()
  await grantPlan(plan.id, now - 100, null)
  const active = await summary()
  expect(active).toMatchObject({ status: 'active', nodeCount: 1, hasAvailableNodes: true })
  expect(new URL(active.subscriptionUrl!).pathname).toMatch(/^\/s\/[A-Za-z0-9_-]{43}$/u)
  expect((await summary()).subscriptionUrl).toBe(active.subscriptionUrl)
  const nodes = await invoke(`${path}/nodes`, withCookie(cookie))
  expect(nodes.status).toBe(200)
  expect(nodes.headers.get('cache-control')).toContain('no-store')
  expect(await nodes.json()).toEqual({ nodes: [{ name: expect.any(String), protocol: expect.any(String) }] })
  const preview = await invoke(`/api/admin/users/${userId}/subscription/preview?client=mihomo`, withCookie(cookie))
  expect(preview.status).toBe(200)
  expect(await preview.json()).toMatchObject({ status: 'active', nodeCount: 1, outputNodes: 1, permanent: true, diagnostics: [] })
})

it('returns a binding conflict when a reviewed revision is stale', async () => {
  const path = `/api/admin/users/${userId}/template-bindings/${templateId}`
  const now = Date.now()
  const input = assign(0, now - 100, null)
  const preview = await invoke(`${path}/preview?expectedRevision=0&expiry=permanent`, withCookie(cookie))
  expect(preview.status).toBe(200)
  await mutateBinding(env, userId, templateId, input, userId, now)
  const stale = await invoke(path, withCookie(cookie, jsonRequest({ ...input, requestId: crypto.randomUUID() }, { method: 'PUT' })))
  expect(stale.status).toBe(409)
})

it('bounds a synthetic 32-binding aggregate, rejects the next binding and node, and rejects oversized output', async () => {
  const current = await readCatalog(env)
  const template = await createEntitlementTemplate(env.DB, {
    name: 'Load fixture', description: '', allowRedemption: false,
    config: { ...config([]), groupIds: [groupId] },
  }, userId)
  const now = Date.now()
  await mutateBinding(env, userId, template.id, assign(0, now - 1000, null), userId, now)
  const [base] = await readBindings(env.DB, userId)
  const access = await readUserAccess(env.DB, { userId })
  const bindings = Array.from({ length: 32 }, (_, index) => ({ ...base, template_id: `synthetic-${index}` }))
  const nodes = Array.from({ length: 2001 }, (_, index) => ({
    ...current.nodes[0], id: `node_${index + 1}`, server: `node-${index + 1}.example.test`, order: index,
  }))
  const start = performance.now()
  const result = aggregateBindings(access, bindings, now, { ...current, nodes: nodes.slice(0, 2000) })
  const duration = performance.now() - start
  expect(result.nodes).toHaveLength(2000)
  console.info(JSON.stringify({ event: 'pr5_aggregate_load', bindings: bindings.length, nodes: result.nodes.length, wallMs: duration }))
  expect(() => aggregateBindings(access, [...bindings, base], now, { ...current, nodes }))
    .toThrow('授权资源数量超出限制')
  expect(() => aggregateBindings(access, bindings, now, { ...current, nodes }))
    .toThrow('授权资源数量超出限制')
  expect(() => enforceUnifiedOutputLimit('x'.repeat(2 * 1024 * 1024))).not.toThrow()
  expect(() => enforceUnifiedOutputLimit('x'.repeat(2 * 1024 * 1024) + '界')).toThrow('订阅输出过大')
})
