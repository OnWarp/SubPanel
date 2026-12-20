import { env, exports } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import { parse } from 'yaml'
import schema from '../../../migrations/0031_plan_schema.sql?raw'
import schemaDown from '../../../migrations/down/0031_plan_schema.down.sql?raw'
import groups from '../../../migrations/0032_group_metadata.sql?raw'
import backfill from '../../../migrations/0033_plan_backfill.sql?raw'
import { readCatalog, writeCatalog } from '../../../worker/catalog/repository'
import { DomainService, putDomainRestrictionEnabled } from '../../../worker/domains/domain-service'
import { readUserAccess } from '../../../worker/delivery/user-access'
import { createToken } from '../../../worker/delivery/service'
import { readPlanToken, revealPlanToken } from '../../../worker/plans/tokens'
import { hashToken, randomToken } from '../../../worker/platform/crypto'
import { EntitlementResolver, readPlanUser } from '../../../worker/plans/entitlements'
import { assignPlan, changeToken, createDefinition, mutateInstance, updateDefinition } from '../../../worker/plans/service'
import { installP5Schema, planFixtureReset, splitSqlStatements } from './d1'
import { createFixtureAccount, jsonRequest, login, setupContractedAdmin, TEST_ORIGIN, withCookie } from './helpers'

const db = env.DB
const actor = 'usr_1'
const other = 'usr_2'
const now = Date.now() - 10_000
let cookie: string
let groupIds: string[]
let nodeIds: string[]

const run = (sql: string) => db.batch(splitSqlStatements(sql).map(statement => db.prepare(statement)))
const call = (path: string, init?: RequestInit, origin = TEST_ORIGIN) => exports.default.fetch(new URL(path, origin), init)
const admin = (path: string, body: unknown) => call(`/api/admin${path}`, withCookie(cookie, jsonRequest(body)))
const def = (nodeGroupIds: string[]) => createDefinition(db, {
  nodeGroupIds, name: 'Test plan', description: '', enabled: true, remark: null, durationSeconds: 30 * 86400,
}, actor)
const grant = (planId: string, user = actor, expiresAt = now + 120_000) =>
  assignPlan(env, user, planId, { durationMode: 'custom', startsAt: now - 1000, expiresAt }, actor, now)
const publicLink = (token: string, format = 'clash') => call(`/s/${token}/${format}`)
const nodeNames = async (response: Response) => {
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  expect(response.headers.get('referrer-policy')).toBe('no-referrer')
  return (parse(await response.text()) as { proxies: { name: string }[] }).proxies.map(node => node.name)
}
async function resolve(userId = actor, instanceId: string | null = null, at = now) {
  const user = await readPlanUser(db, userId)
  const result = await new EntitlementResolver(db).resolve(user!, instanceId, at)
  return result.nodes.map(node => node.id)
}

beforeEach(async () => {
  await run(planFixtureReset(schemaDown))
  await setupContractedAdmin()
  await run(schema)
  await installP5Schema(db)
  await putDomainRestrictionEnabled(db, false)
  await db.prepare('DELETE FROM domain_bindings').run()
  await db.prepare('DELETE FROM domains').run()
  const columns = await db.prepare('PRAGMA table_info(groups)').all<{ name: string }>()
  if (!columns.results.some(column => column.name === 'enabled')) await run(groups)
  await createFixtureAccount('member', 'a synthetic test password')
  cookie = await login()
  const credentials = btoa('aes-128-gcm:fixture')
  const response = await admin('/catalog/sources', {
    name: 'Fixture source', type: 'manual',
    content: `ss://${credentials}@one.test:8388#Same\nss://${credentials}@two.test:8388#Second\nss://${credentials}@three.test:8388#Third`,
  })
  expect(response.status).toBe(201)
  const catalog = await readCatalog(env)
  nodeIds = catalog.nodes.map(node => node.id)
  groupIds = []
  for (const nodeId of nodeIds) {
    const res = await admin('/catalog/groups', {
      name: nodeId, sourceIds: [], includedNodeIds: [nodeId], excludedNodeIds: [], nodeOrder: [],
    })
    expect(res.status).toBe(201)
    groupIds.push((await res.json<{ group: { id: string } }>()).group.id)
  }
  const refreshed = await readCatalog(env)
  await writeCatalog(env, { ...refreshed, nodes: refreshed.nodes.map((node, index) =>
    index === 1 ? { ...node, displayName: 'Same' } : node) })
})

it('deduplicates shared paths by ID, applies exact windows and observes live group and definition changes', async () => {
  const [first, second] = await Promise.all([def(groupIds.slice(0, 2)), def(groupIds.slice(1))])
  const a = await grant(first.id, actor, now + 1)
  const b = await grant(second.id)
  expect(await resolve()).toEqual([...nodeIds].sort())
  expect(await resolve(actor, a.instance.id)).toEqual(nodeIds.slice(0, 2).sort())
  expect(await resolve(actor, null, now + 1)).toEqual(nodeIds.slice(1).sort())
  expect(await resolve(actor, a.instance.id, now + 1)).toEqual([])
  const disabled = await updateDefinition(db, second.id, 1, { enabled: false }, actor)
  expect(await resolve(actor, null, now + 1)).toEqual([])
  await expect(updateDefinition(db, second.id, 1, { nodeGroupIds: [] }, actor)).rejects.toMatchObject({ status: 409 })
  await updateDefinition(db, second.id, disabled.version, { enabled: true }, actor, true)
  expect(await resolve(actor, null, now + 1)).toEqual(nodeIds.slice(1).sort())
  await expect(grant(second.id)).rejects.toMatchObject({ code: 'PLAN_NOT_ASSIGNABLE' })
  await db.prepare('UPDATE groups SET enabled=0 WHERE id=?').bind(groupIds[1]).run()
  expect(await resolve()).toEqual([nodeIds[0], nodeIds[2]].sort())
  await expect(resolve(other, b.instance.id)).rejects.toThrow()
  await db.prepare('UPDATE plan_definitions SET owner_user_id=? WHERE id=?').bind(other, second.id).run()
  await expect(resolve(actor, b.instance.id)).rejects.toThrow()
  await expect(grant(second.id)).rejects.toMatchObject({ status: 404 })
  await db.prepare('UPDATE users SET enabled=0 WHERE id=?').bind(actor).run()
  await expect(resolve()).rejects.toThrow()
})

it('preserves lifecycle invariants and serializes versioned edits', async () => {
  const plan = await def([groupIds[0]])
  const { instance: row } = await grant(plan.id, actor, now + 1000)
  await expect(mutateInstance(db, row.id, { action: 'patch', expiresAt: row.starts_at }, actor))
    .rejects.toMatchObject({ code: 'INVALID_DURATION' })
  const paused = await mutateInstance(db, row.id, { action: 'pause' }, actor, 1, now)
  expect(paused).toMatchObject({ expires_at: row.expires_at, status: 'paused' })
  const extended = await mutateInstance(db, row.id, { action: 'renew', durationSeconds: 2 }, actor, 2, now)
  expect(extended).toMatchObject({ expires_at: now + 3000, status: 'paused' })
  const renewed = await mutateInstance(db, row.id, { action: 'renew', durationSeconds: 2 }, actor, 3, now + 5000)
  expect(renewed).toMatchObject({ expires_at: now + 7000, status: 'paused' })
  expect((await mutateInstance(db, row.id, { action: 'resume' }, actor, 4, now)).status).toBe('active')
  const edits = await Promise.allSettled(['one', 'two'].map(remark =>
    mutateInstance(db, row.id, { action: 'patch', remark }, actor, 5, now)))
  expect(edits.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  await mutateInstance(db, row.id, { action: 'revoke' }, actor, undefined, now)
  await expect(mutateInstance(db, row.id, { action: 'resume' }, actor)).rejects.toMatchObject({ code: 'PLAN_INSTANCE_REVOKED' })
  await expect(mutateInstance(db, row.id, { action: 'renew', durationSeconds: 60 }, actor)).rejects.toMatchObject({ code: 'PLAN_INSTANCE_REVOKED' })
  const permanent = await assignPlan(env, actor, plan.id, { durationMode: 'permanent' }, actor, now)
  await expect(mutateInstance(db, permanent.instance.id, { action: 'renew', durationSeconds: 60 }, actor))
    .rejects.toMatchObject({ code: 'INVALID_DURATION' })
})

it('isolates public scopes and resets, keeps aliases exact and returns parseable empty formats', async () => {
  const one = await def(groupIds.slice(0, 1))
  const two = await def(groupIds.slice(1))
  const a = await grant(one.id)
  const b = await grant(two.id)
  await grant(one.id, other)
  const { raw: aggregate } = await changeToken(env, actor, null, actor, 'copy')
  expect(await nodeNames(await publicLink(a.token))).toEqual(['Same'])
  expect(await nodeNames(await publicLink(b.token))).toEqual(['Same', 'Third'])
  expect(await nodeNames(await publicLink(aggregate))).toEqual(['Same', 'Same (2)', 'Third'])
  expect((await call(`/s/p/${aggregate}`)).status).toBe(404)
  const oldPackage = 'oldPackageAlias1'
  const oldAggregate = 'oldAggregatAlias'
  await db.batch([
    db.prepare("INSERT INTO legacy_subscription_routes VALUES (?,'package',?,NULL)").bind(await hashToken(oldPackage), a.instance.id),
    db.prepare("INSERT INTO legacy_subscription_routes VALUES (?,'aggregate',?,NULL)").bind(await hashToken(oldAggregate), actor),
  ])
  expect(await nodeNames(await call(`/sub/${oldPackage}/clash`))).toEqual(['Same'])
  expect(await nodeNames(await call(`/sub/${oldAggregate}/clash`))).toEqual(['Same', 'Same (2)', 'Third'])
  await db.prepare('INSERT INTO user_subscription_shares(id,user_id,token_hash,record_json) VALUES (?,?,?,?)')
    .bind('rename-share', actor, await hashToken('oldShareFixture'), '{}').run()
  const readTokens = () => db.prepare('SELECT * FROM subscription_tokens WHERE user_id=? ORDER BY id').bind(actor).all()
  const readShare = () => db.prepare('SELECT * FROM user_subscription_shares WHERE id=?').bind('rename-share').first()
  const [tokensBefore, shareBefore] = await Promise.all([readTokens(), readShare()])
  const permissionsPath = `/api/admin/users/${actor}/permissions`
  const state = await (await call(permissionsPath, withCookie(cookie))).json<{ version: number }>()
  const allowRename = () => call(permissionsPath, withCookie(cookie, jsonRequest({
    version: state.version, changes: { 'profile.change_username': 'allow' },
  }, { method: 'PATCH' })))
  expect((await allowRename()).status).toBe(200)
  expect((await allowRename()).status).toBe(409)
  expect(await db.prepare("SELECT count(*) AS n FROM audit_logs WHERE action='patch.users.permissions'").first('n')).toBe(1)
  const rename = await call('/api/account/profile', withCookie(cookie, jsonRequest({ username: 'renamed-admin' }, { method: 'PATCH' })))
  expect(rename.status).toBe(200)
  expect(await rename.json()).toMatchObject({ user: { id: actor, username: 'renamed-admin' } })
  expect((await readTokens()).results).toEqual(tokensBefore.results)
  expect(await readShare()).toEqual(shareBefore)
  expect(await nodeNames(await call(`/sub/${oldPackage}/clash`))).toEqual(['Same'])
  expect(await nodeNames(await call(`/sub/${oldAggregate}/clash`))).toEqual(['Same', 'Same (2)', 'Third'])
  expect(await nodeNames(await publicLink(a.token))).toEqual(['Same'])
  expect((await call(`/api/admin/users/${actor}`, withCookie(cookie, jsonRequest(
    { username: 'admin' }, { method: 'PATCH' },
  )))).status).toBe(200)
  expect((await call(`/sub/${a.token}`)).status).toBe(404)
  const replaced = await admin(`/user-plans/${a.instance.id}/reset-token`, {})
  expect(replaced.status).toBe(200)
  const { token: packageToken } = await replaced.json<{ token: string }>()
  expect((await publicLink(a.token)).status).toBe(404)
  expect((await call(`/sub/${oldPackage}`)).status).toBe(404)
  expect(await nodeNames(await publicLink(aggregate))).toHaveLength(3)
  const reset = await admin(`/users/${actor}/reset-aggregate-token`, {})
  expect(reset.status).toBe(200)
  const { token: aggregateToken } = await reset.json<{ token: string }>()
  expect((await publicLink(aggregate)).status).toBe(404)
  expect((await call(`/sub/${oldAggregate}`)).status).toBe(404)
  expect(await nodeNames(await publicLink(packageToken))).toHaveLength(1)
  await mutateInstance(db, a.instance.id, { action: 'patch', expiresAt: now }, actor)
  expect(await nodeNames(await publicLink(packageToken))).toEqual([])
  await mutateInstance(db, b.instance.id, { action: 'revoke' }, actor)
  expect((await publicLink(b.token)).status).toBe(404)
  expect(await nodeNames(await publicLink(aggregateToken))).toEqual([])
  const generic = await publicLink(aggregateToken, 'generic')
  expect(generic.status).toBe(200)
  expect(atob(await generic.text())).toBe('')
  await db.prepare('UPDATE users SET enabled=0 WHERE id=?').bind(actor).run()
  const denied = await publicLink(aggregateToken)
  const unknown = await publicLink('z'.repeat(43))
  expect(denied.status).toBe(404)
  expect(await denied.json()).toEqual(await unknown.json())
})

it('aligns the overview, list, nodes and delivery for two overlapping owned instances', async () => {
  const catalog = await readCatalog(env)
  await writeCatalog(env, { ...catalog, nodes: catalog.nodes.map((node, index) =>
    ({ ...node, displayName: `N${index + 1}` })) })
  const stamp = new Date().toISOString()
  await db.batch([
    db.prepare("INSERT INTO domains (id,hostname,verification_status,verified_at,created_at,updated_at) VALUES ('stage1','stage1.test','verified',?,?,?)")
      .bind(stamp, stamp, stamp),
    db.prepare("INSERT INTO domain_bindings (id,domain_id,purpose,enabled,is_primary,created_at,updated_at) VALUES ('stage1','stage1','subscription',1,1,?,?)")
      .bind(stamp, stamp),
  ])
  const get = (path: string, session = cookie) => call(path, withCookie(session))
  const copy = (instanceId: string | null, session = cookie) =>
    call('/api/me/subscriptions/copy', withCookie(session, jsonRequest({ instanceId })))
  const a = await grant((await def(groupIds.slice(0, 2))).id)
  const b = await grant((await def(groupIds.slice(1))).id)
  const oldAlias = 'stage1LegacyAlis' // 16 chars: /sub/ only accepts 16-char alnum aliases (tokenPattern)
  const oldPath = `/sub/${oldAlias}/clash`
  await db.prepare("INSERT INTO legacy_subscription_routes VALUES (?,'package',?,NULL)")
    .bind(await hashToken(oldAlias), a.instance.id).run()
  expect((await nodeNames(await call(oldPath))).sort()).toEqual(['N1', 'N2'])
  const credentials = async () => (await db.prepare('SELECT scope, user_plan_id, token_digest, revoked_at FROM subscription_tokens ORDER BY id').all()).results
  const before = await credentials()
  const list = await get('/api/me/subscriptions')
  expect(await list.json()).toMatchObject({
    plans: { active: 2 },
    aggregate: { nodeCount: 3, issued: false, subscriptionUrl: 'https://stage1.test/s/••••••••' },
    packages: expect.arrayContaining([
      expect.objectContaining({ instanceId: a.instance.id, nodeCount: 2, status: 'active' }),
      expect.objectContaining({ instanceId: b.instance.id, nodeCount: 2, status: 'active' }),
    ]),
  })
  expect(await credentials()).toEqual(before)
  const { raw: aggregate } = await changeToken(env, actor, null, actor, 'copy')
  const seeded = await credentials()
  const expectCopy = async (instanceId: string | null, raw: string, names: string[], downloadName: string) => {
    const response = await copy(instanceId)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    const { subscriptionUrl } = await response.json<{ subscriptionUrl: string }>()
    const url = new URL(subscriptionUrl)
    expect(url.origin).toBe('https://stage1.test')
    expect(url.pathname === `/s/${raw}`).toBe(true)
    const artifact = await call(`${url.pathname}/clash`)
    // 下发文件名：聚合订阅 = 品牌名.用户名，单个订阅 = 套餐名称.用户名。
    expect(artifact.headers.get('content-disposition'))
      .toBe(`attachment; filename="${downloadName}"; filename*=UTF-8''${encodeURIComponent(downloadName)}`)
    expect((await nodeNames(artifact)).sort()).toEqual(names)
  }
  const expectSummary = async (active: number, names: string[]) => {
    const overview = await get('/api/me/overview')
    expect(await overview.json()).toMatchObject({ plans: { active }, nodeCount: names.length })
    const nodes = await get('/api/user/subscription/nodes')
    expect(nodes.status).toBe(200)
    expect((await nodes.json<{ nodes: { name: string }[] }>()).nodes.map(node => node.name).sort()).toEqual(names)
  }
  await expectSummary(2, ['N1', 'N2', 'N3'])
  await expectCopy(null, aggregate, ['N1', 'N2', 'N3'], 'SubPanel.admin')
  await expectCopy(a.instance.id, a.token!, ['N1', 'N2'], 'Test plan.admin')
  await expectCopy(b.instance.id, b.token!, ['N2', 'N3'], 'Test plan.admin')
  const memberCookie = await login('member', 'a synthetic test password')
  expect((await copy(a.instance.id, memberCookie)).status).toBe(404)
  expect(await (await get('/api/me/subscriptions', memberCookie)).json()).toMatchObject({
    plans: { total: 0 }, aggregate: { nodeCount: 0, issued: false }, packages: [],
  })
  expect((await nodeNames(await call(oldPath))).sort()).toEqual(['N1', 'N2'])
  await mutateInstance(db, a.instance.id, { action: 'patch', expiresAt: now }, actor)
  await expectSummary(1, ['N2', 'N3'])
  await expectCopy(null, aggregate, ['N2', 'N3'], 'SubPanel.admin')
  await expectCopy(a.instance.id, a.token!, [], 'Test plan.admin')
  await expectCopy(b.instance.id, b.token!, ['N2', 'N3'], 'Test plan.admin')
  expect(await nodeNames(await call(oldPath))).toEqual([])
  expect(await credentials()).toEqual(seeded)
})

it('preserves the original migrated aggregate URL and direct nodes without a group grant', async () => {
  // Seed the pre-0033 source records so this test exercises the actual migration.
  const stamp = new Date(now).toISOString()
  const templateId = 'direct-only-backfill'
  const raw = randomToken()
  const { tokenHash, tokenPrefix, encryptedToken } = await createToken(env.DATA, raw)
  const config = {
    groupIds: [], nodeIds: [nodeIds[2]], duration: { unit: 'day', value: 30 },
    quotaBytes: null, resetPolicy: 'none', limits: { speedLimitMbps: 0 },
  }
  // The contracted test schema already creates the historical source tables.
  await db.batch([
    db.prepare(`INSERT INTO entitlement_templates
      (id,name,description,status,allow_redemption,revision,created_by,created_at,updated_at)
      VALUES (?,'Direct only','','enabled',0,1,?,?,?)`).bind(templateId, actor, stamp, stamp),
    db.prepare(`INSERT INTO entitlement_template_versions
      (id,template_id,version_no,schema_version,config_json,created_by,created_at)
      VALUES (?,?,1,1,?,?,?)`).bind(`${templateId}:v1`, templateId, JSON.stringify(config), actor, stamp),
    db.prepare(`INSERT INTO user_template_bindings
      (user_id,template_id,starts_at,expires_at,status,revision,created_at,updated_at)
      VALUES (?,?,?,NULL,'active',1,?,?)`).bind(actor, templateId, now, stamp, stamp),
    db.prepare(`INSERT INTO user_subscription_access
      (user_id,token_hash,token_prefix,encrypted_token,enabled,created_at,updated_at)
      VALUES (?,?,?,?,1,?,?)`).bind(actor, tokenHash, tokenPrefix, JSON.stringify(encryptedToken), stamp, stamp),
  ])
  expect((await publicLink(raw)).status).toBe(404)
  await run(backfill)
  expect(await readUserAccess(db, { tokenHash })).toMatchObject({ user_id: actor, token_hash: tokenHash })
  expect(await nodeNames(await publicLink(raw))).toEqual(['Third'])
  expect(await (await call('/api/me/overview', withCookie(cookie))).json()).toMatchObject({ nodeCount: 1 })
  const planId = `migration:template:${templateId}`
  const instanceId = `migration:binding:${JSON.stringify([actor, templateId])}`
  const { raw: independent } = await changeToken(env, actor, instanceId, actor, 'copy')
  expect(await nodeNames(await publicLink(independent))).toEqual(['Third'])
  expect(await nodeNames(await publicLink(raw))).toEqual(['Third'])
  await updateDefinition(db, planId, 1, { remark: 'Edited migration note' }, actor)
  expect(await nodeNames(await publicLink(independent))).toEqual(['Third'])
  const reconciliation = (column: string) => db.prepare(backfill.split('\n')
    .find(line => line.startsWith('-- SELECT') && line.includes(`AS ${column}`))!.slice(3)).all()
  expect((await reconciliation('missing_direct_node')).results).toEqual([])
  expect((await reconciliation('extra_direct_node')).results).toEqual([])
  const changeDirectNodes = (ids: string[]) => db.prepare('UPDATE plan_definitions SET remark=json_set(remark, ?, json(?)) WHERE id=?')
    .bind('$.direct_node_ids', JSON.stringify(ids), planId).run()
  await changeDirectNodes([])
  expect((await reconciliation('missing_direct_node')).results).toEqual([{ id: planId, missing_direct_node: nodeIds[2] }])
  await changeDirectNodes([nodeIds[2], 'missing-node'])
  expect((await reconciliation('extra_direct_node')).results).toEqual([{ id: planId, extra_direct_node: 'missing-node' }])
  expect((await reconciliation('direct_nodes_missing')).results).toEqual([{ direct_nodes_missing: 1 }])
  expect(await nodeNames(await publicLink(raw))).toEqual(['Third'])
  const reset = await call('/api/user/subscription/reset-token', withCookie(cookie, jsonRequest({})))
  expect(reset.status).toBe(200)
  expect((await publicLink(raw)).status).toBe(404)
  const newAccess = await readUserAccess(db, { userId: actor })
  const newToken = await readPlanToken(db, newAccess!.token_hash!)
  expect(await nodeNames(await publicLink((await revealPlanToken(env, newToken!))!))).toEqual(['Third'])
  expect(await nodeNames(await publicLink(independent))).toEqual(['Third'])
})

it('uses only the verified primary for copy and enforces the independent subscription allowlist', async () => {
  const stamp = new Date(now).toISOString()
  await db.prepare('DELETE FROM domains').run()
  for (const [key, host, purpose, enabled, primary] of [
    ['panel', new URL(TEST_ORIGIN).hostname, 'panel', 1, 1],
    ['first', 'primary.test', 'subscription', 1, 1],
    ['second', 'secondary.test', 'subscription', 1, 0],
    ['off', 'disabled.test', 'subscription', 0, 0],
  ] as const) {
    await db.batch([
      db.prepare(`INSERT INTO domains (id,hostname,verification_status,verified_at,created_at,updated_at)
        VALUES (?,?,'verified',?,?,?)`).bind(key, host, stamp, stamp, stamp),
      db.prepare(`INSERT INTO domain_bindings(id,domain_id,purpose,enabled,is_primary,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?)`).bind(key, key, purpose, enabled, primary, stamp, stamp),
    ])
  }
  await putDomainRestrictionEnabled(db, true)
  const copy = () => call('/api/me/subscriptions/copy', withCookie(cookie, jsonRequest({}, {
    headers: { host: 'forged.test', 'x-forwarded-host': 'forged.test' },
  })))
  const response = await copy()
  expect(response.status).toBe(200)
  const first = new URL((await response.json<{ subscriptionUrl: string }>()).subscriptionUrl)
  expect(first.hostname).toBe('primary.test')
  expect((await call(first.pathname, undefined, 'https://primary.test')).status).toBe(200)
  expect((await call(first.pathname, undefined, 'https://secondary.test')).status).toBe(200)
  const denied = await call(first.pathname, undefined, 'https://disabled.test')
  expect(denied.status).toBe(404)
  expect(denied.headers.get('cache-control')).toBe('private, no-store')
  expect((await call('/api/me/plans', withCookie(cookie), 'https://secondary.test')).status).toBe(404)
  await new DomainService(db).setPrimary('subscription', 'second')
  const second = new URL((await (await copy()).json<{ subscriptionUrl: string }>()).subscriptionUrl)
  expect(second.hostname).toBe('secondary.test')
  expect(second.pathname).toBe(first.pathname)
  const list = await call('/api/me/subscriptions', withCookie(cookie))
  expect(list.status).toBe(200)
  expect(await list.text()).not.toContain(first.pathname)
})

it('serves the new admin and user contracts with session-based permissions', async () => {
  const userCookie = await login('member', 'a synthetic test password')
  const adminCall = (path: string, method = 'GET', body?: unknown) =>
    call(`/api/admin${path}`, withCookie(cookie, body === undefined ? { method } : jsonRequest(body, { method })))
  expect((await call('/api/me/plans')).status).toBe(401)
  expect((await call('/api/admin/plan-definitions', withCookie(userCookie))).status).toBe(403)
  const created = await admin('/plan-definitions', {
    name: 'Managed fixture', nodeGroupIds: [groupIds[0]], durationSeconds: 30 * 86400,
  })
  expect(created.status).toBe(201)
  const { plan } = await created.json<{ plan: { id: string } }>()
  const path = `/plan-definitions/${plan.id}`
  const duplicate = await admin(`${path}/duplicate`, {})
  expect(duplicate.status).toBe(201)
  expect(await duplicate.json()).toMatchObject({ plan: { nodeGroupIds: [groupIds[0]], version: 1 } })
  const listed = await adminCall('/plan-definitions')
  expect(listed.status).toBe(200)
  expect(await listed.json()).toMatchObject({ plans: expect.arrayContaining([expect.objectContaining({ id: plan.id })]) })
  const assigned = await admin(`/users/${other}/plans`, { planId: plan.id, durationMode: 'inherit' })
  expect(assigned.status).toBe(201)
  const { instance: row, token } = await assigned.json<{ instance: { id: string; starts_at: number; expires_at: number }; token: string }>()
  expect(row.expires_at - row.starts_at).toBe(30 * 86400 * 1000)
  expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
  const wrongOwner = await call('/api/me/subscriptions/copy', withCookie(cookie, jsonRequest({ instanceId: row.id })))
  const missing = await call('/api/me/subscriptions/copy', withCookie(cookie, jsonRequest({ instanceId: 'missing' })))
  expect(wrongOwner.status).toBe(404)
  expect(await wrongOwner.json()).toEqual(await missing.json())
  const userPlans = await call('/api/me/plans?status=active&search=Managed', withCookie(userCookie))
  expect(await userPlans.json()).toMatchObject({
    items: [{ instanceId: row.id, id: row.id, source: 'admin', nodeGroupCount: 1, status: 'active', name: 'Managed fixture' }],
    summary: { total: 1, active: 1, accessStatus: 'active' },
  })
  const adminList = await adminCall(`${path}/users?status=active`)
  expect(await adminList.json()).toMatchObject({ instances: [{ id: row.id }] })
  const archived = await adminCall(path, 'DELETE', { version: 1 })
  expect(archived.status).toBe(204)
  expect(await nodeNames(await publicLink(token))).toEqual(['Same'])
  expect((await admin(`/users/${other}/plans`, { planId: plan.id, durationMode: 'inherit' })).status).toBe(409)
  const audit = await db.prepare("SELECT action, detail FROM audit_logs WHERE target_type IN ('user_plan','plan_definition')").all()
  expect(JSON.stringify(audit.results)).not.toContain(token)
})

it('honors group source eligibility, dynamic rules, exclusions and node disablement in D1', async () => {
  const catalog = await readCatalog(env)
  const [source] = catalog.sources
  const [group] = catalog.groups
  const updatedGroup: typeof group = {
    ...group, sourceIds: [source.id], includedNodeIds: [nodeIds[0]], excludedNodeIds: [nodeIds[1]],
    rules: { namePattern: '^Third$', protocols: ['shadowsocks'], tags: ['test-match'], region: 'CN' },
  }
  await writeCatalog(env, {
    ...catalog,
    groups: catalog.groups.map(item => item.id === group.id ? updatedGroup : item),
    nodes: catalog.nodes.map(node => node.id === nodeIds[2] ? { ...node, tags: ['test-match'], region: 'cn' } : node),
  })
  const plan = await def([group.id])
  await grant(plan.id)
  const expectOverviewCount = async (nodeCount: number) => {
    const response = await call('/api/me/overview', withCookie(cookie))
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ nodeCount })
  }
  expect(await resolve()).toEqual([nodeIds[0], nodeIds[2]].sort())
  await expectOverviewCount(2)
  const node = catalog.nodes.find(item => item.id === nodeIds[2])!
  await db.prepare('UPDATE sources SET enabled=0 WHERE id=?').bind(source.id).run()
  expect(await resolve()).toEqual([nodeIds[0]])
  await expectOverviewCount(1)
  await db.prepare('UPDATE nodes SET retained=1 WHERE id=?').bind(node.id).run()
  expect(await resolve()).toEqual([nodeIds[0], nodeIds[2]].sort())
  await expectOverviewCount(2)
  await db.prepare('UPDATE nodes SET enabled=0 WHERE id=?').bind(node.id).run()
  expect(await resolve()).toEqual([nodeIds[0]])
  await expectOverviewCount(1)
})

it('filters protected nodes from package and aggregate pulls, aliases and conditional requests', async () => {
  const { toBase64Url } = await import('../../../worker/platform/crypto')
  const { generateRedeemCodes, generateRedeemInput, redeemForUser } = await import('../../../worker/plans/redeem')
  const { activateInstance } = await import('../../../worker/plans/activation')
  const bindings = { ...env, P5_REDEMPTION_FINGERPRINT_KEY: toBase64Url(crypto.getRandomValues(new Uint8Array(32))),
    REDEMPTION_HMAC_KEYS: JSON.stringify({ active: 'v1', keys: { v1: toBase64Url(crypto.getRandomValues(new Uint8Array(32))) } }) }
  const ordinary = await def([groupIds[0]])
  const protectedPlan = await def([groupIds[2]])
  await grant(ordinary.id)
  const { raw: aggregate } = await changeToken(env, actor, null, actor, 'copy')
  const { codes } = await generateRedeemCodes(bindings, actor,
    generateRedeemInput.parse({ planId: protectedPlan.id, activationWindowSeconds: 3600 }))
  const result = await redeemForUser(bindings, actor, codes[0].code, crypto.randomUUID(), undefined, 0)
  const alias = 'pendingPlanAlias'
  await db.prepare("INSERT INTO legacy_subscription_routes VALUES (?,'package',?,NULL)")
    .bind(await hashToken(alias), result.instance.id).run()
  const aggregateBefore = await publicLink(aggregate)
  const staleEtag = aggregateBefore.headers.get('etag')!
  expect(staleEtag).toBeTruthy()
  expect(await nodeNames(aggregateBefore)).toEqual(['Same'])
  const pending = await call(`/sub/${alias}/clash`, { headers: { 'If-None-Match': staleEtag } })
  expect(pending.headers.get('etag')).toBeNull()
  expect(await nodeNames(pending)).toEqual([])
  const pendingList = await call('/api/me/subscriptions', withCookie(cookie))
  expect(await pendingList.json()).toMatchObject({ plans: { active: 1, pending: 1 },
    packages: expect.arrayContaining([expect.objectContaining({
      instanceId: result.instance.id, status: 'pending', nodeCount: 0, subscriptionUrl: null, copyable: false,
    })]),
  })
  expect((await call('/api/me/subscriptions/copy', withCookie(cookie,
    jsonRequest({ instanceId: result.instance.id })))).status).toBe(409)
  expect(await db.prepare('SELECT activated_at FROM p5_instance_activations WHERE instance_id=?')
    .bind(result.instance.id).first()).toEqual({ activated_at: null })
  await activateInstance(db, actor, result.instance.id, crypto.randomUUID())
  expect(await nodeNames(await call(`/sub/${alias}/clash`))).toEqual(['Third'])
  const aggregateAfter = await call(`/s/${aggregate}/clash`, { headers: { 'If-None-Match': staleEtag } })
  expect(aggregateAfter.headers.get('etag')).not.toBe(staleEtag)
  expect(await nodeNames(aggregateAfter)).toEqual(['Same', 'Third'])
})

it('shares gated plan nodes only after activation and while the instance remains effective', async () => {
  const { toBase64Url } = await import('../../../worker/platform/crypto')
  const { generateRedeemCodes, generateRedeemInput, redeemForUser } = await import('../../../worker/plans/redeem')
  const { activateInstance } = await import('../../../worker/plans/activation')
  const { createShare } = await import('../../../worker/shares/service')
  const { SHARES_D1_READY_KEY, markModuleReady } = await import('../../../worker/db/module-switch')
  await markModuleReady(db, SHARES_D1_READY_KEY)
  const bindings = { ...env, P5_REDEMPTION_FINGERPRINT_KEY: toBase64Url(crypto.getRandomValues(new Uint8Array(32))),
    REDEMPTION_HMAC_KEYS: JSON.stringify({ active: 'v1', keys: { v1: toBase64Url(crypto.getRandomValues(new Uint8Array(32))) } }) }
  const plan = await def([groupIds[0]])
  const { codes } = await generateRedeemCodes(bindings, actor,
    generateRedeemInput.parse({ planId: plan.id, activationWindowSeconds: 3600 }))
  const result = await redeemForUser(bindings, actor, codes[0].code, crypto.randomUUID(), undefined, 0)
  const create = () => createShare(env, actor, { scope: { type: 'unified' }, showNodeNames: true }, new Date(), 'admin')
  await expect(create()).rejects.toMatchObject({ code: 'SHARE_NOT_FOUND' })
  await activateInstance(db, actor, result.instance.id, crypto.randomUUID())
  const created = await admin('/shares', { userId: actor, scope: { type: 'template', templateId: plan.id }, showNodeNames: true })
  expect(created.status).toBe(201)
  const { token: adminToken } = await created.json<{ token: string }>()
  const adminMeta = await call(`/api/shares/${adminToken}/meta`, withCookie(cookie))
  expect(adminMeta.status).toBe(200)
  expect(await adminMeta.json()).toMatchObject({ meta: { nodeCount: 1, nodeNames: ['Same'] } })
  const { token } = await create()
  const path = `/api/shares/${token}/meta`
  const meta = await call(path, withCookie(cookie))
  expect(meta.status).toBe(200)
  expect(await meta.json()).toMatchObject({ meta: { nodeCount: 1, nodeNames: ['Same'] } })
  await mutateInstance(db, result.instance.id, { action: 'pause' }, actor)
  expect((await call(path, withCookie(cookie))).status).toBe(404)
})

it('gates sharing on the snapshot and authorizes only the named member and the owner instance', async () => {
  const plan = await def([groupIds[0]])
  const { instance } = await grant(plan.id)
  const password = 'a synthetic test password'
  const memberCookie = await login('member', password)
  const key = () => ({ idempotencyKey: crypto.randomUUID() })
  const invitePath = `/api/me/plans/${instance.id}/members`
  const post = (path: string, session: string, body: unknown, method = 'POST') =>
    call(path, withCookie(session, jsonRequest(body, { method })))
  const send = (memberUserId: string, request = key()) => post(invitePath,cookie,{ memberUserId, ...request })
  const action = (id: string, name: string, session: string, request = key()) =>
    post(`/api/me/shared-plans/${id}/${name}`,session,request)
  expect(await (await send(other)).json()).toMatchObject({ error: { code: 'SHARING_DISABLED' } })
  expect((await call(invitePath, withCookie(memberCookie))).status).toBe(404)
  const snapshotId = crypto.randomUUID()
  await db.prepare(`INSERT INTO p5_plan_snapshots(id,plan_id,definition_version,config_json,created_at,sharing_allowed)
    VALUES (?,?,1,?,?,1)`).bind(snapshotId,plan.id,JSON.stringify({
    name: 'Fixed sharing', groupIds: [groupIds[0]], nodeIds: [], duration: null, quotaKind: 'unknown', quotaBytes: null,
    templateId: null, templateVersionId: null,
  }),Date.now()).run()
  await db.prepare('UPDATE user_plans SET p5_snapshot_id=? WHERE id=?').bind(snapshotId,instance.id).run()
  const stamp = new Date().toISOString()
  await db.batch([
    db.prepare(`INSERT INTO domains (id,hostname,verification_status,verified_at,created_at,updated_at)
      VALUES ('member-origin','subs.test','verified',?,?,?)`).bind(stamp,stamp,stamp),
    db.prepare(`INSERT INTO domain_bindings(id,domain_id,purpose,enabled,is_primary,created_at,updated_at)
      VALUES ('member-origin','member-origin','subscription',1,1,?,?)`).bind(stamp,stamp),
  ])
  await grant((await def([groupIds[1]])).id, other)
  const inviteKey = key()
  const invited = await send(other, inviteKey)
  expect(invited.status).toBe(201)
  const first = await invited.json<{ membershipId: string; invitedAt: number; inviteExpiresAt: number }>()
  expect(first.inviteExpiresAt - first.invitedAt).toBe(7 * 86400_000)
  const replay = await send(other, inviteKey)
  expect(replay.status).toBe(200)
  expect(await replay.json()).toEqual(first)
  expect((await action(first.membershipId,'accept',cookie)).status).toBe(404)
  expect(await (await action(first.membershipId,'decline',memberCookie)).json()).toMatchObject({ status: 'declined' })
  const next = await (await send(other)).json<{ membershipId: string }>()
  const acceptance = key()
  expect(await (await action(next.membershipId,'accept',memberCookie,acceptance)).json()).toMatchObject({ status: 'active' })
  expect(await (await action(next.membershipId,'accept',memberCookie,acceptance)).json()).toMatchObject({ status: 'active' })
  const issued = await action(next.membershipId,'subscription-link',memberCookie)
  expect(issued.headers.get('cache-control')).toBe('private, no-store')
  const { subscriptionUrl } = await issued.json<{ subscriptionUrl: string }>()
  const path = `${new URL(subscriptionUrl).pathname}/clash`
  const fetched = await call(path)
  const etag = fetched.headers.get('etag')!
  expect(await nodeNames(fetched)).toEqual(['Same'])
  expect(await resolve(other)).toEqual([nodeIds[1]])
  expect(new URL(subscriptionUrl).origin).toBe('https://subs.test')
  expect(new URL(subscriptionUrl).pathname.startsWith('/sub/')).toBe(true)
  const nodesPath = `/api/me/shared-plans/${next.membershipId}/nodes`
  expect(await (await call(nodesPath, withCookie(memberCookie))).json()).toMatchObject({
    nodes: [{ displayName: 'Same' }],
  })
  expect((await call(nodesPath, withCookie(cookie))).status).toBe(404)
  expect((await action(next.membershipId, 'subscription-link', cookie)).status).toBe(404)
  expect((await post('/api/me/subscriptions/copy', memberCookie, { instanceId: next.membershipId })).status).toBe(404)
  expect(await (await call('/api/me/subscriptions', withCookie(memberCookie))).json()).toMatchObject({
    plans: { active: 1 }, aggregate: { nodeCount: 1 },
  })
  const conditional = () => call(path, { headers: { 'If-None-Match': etag } })
  expect((await conditional()).status).toBe(304)
  await mutateInstance(db,instance.id,{ action: 'pause' },actor)
  expect((await conditional()).status).toBe(404)
  await mutateInstance(db,instance.id,{ action: 'resume' },actor)
  expect((await conditional()).status).toBe(304)
  expect(await (await action(next.membershipId,'leave',memberCookie)).json()).toMatchObject({ status: 'removed' })
  expect((await conditional()).status).toBe(404)
  const third = await (await send(other)).json<{ membershipId: string }>()
  expect((await action(third.membershipId,'accept',memberCookie)).status).toBe(200)
  const tokenFor = async (membership: string) => (await (await action(membership,'subscription-link',memberCookie))
    .json<{ subscriptionUrl: string }>()).subscriptionUrl
  const thirdUrl = await tokenFor(third.membershipId)
  expect(thirdUrl).not.toBe(subscriptionUrl)
  expect((await post(`${invitePath}/${third.membershipId}`,cookie,key(),'DELETE')).status).toBe(200)
  expect((await call(new URL(thirdUrl).pathname)).status).toBe(404)
  const fourth = await (await send(other)).json<{ membershipId: string }>()
  expect((await action(fourth.membershipId,'accept',memberCookie)).status).toBe(200)
  const fourthUrl = await tokenFor(fourth.membershipId)
  await mutateInstance(db,instance.id,{ action: 'patch', expiresAt: Date.now() - 1 },actor)
  expect((await call(new URL(fourthUrl).pathname)).status).toBe(404)
  await mutateInstance(db,instance.id,{ action: 'revoke' },actor)
  expect((await call(new URL(fourthUrl).pathname)).status).toBe(404)
  expect(await db.prepare('SELECT revoked_at FROM p5_membership_tokens WHERE membership_id=?').bind(fourth.membershipId).first('revoked_at')).toBeTypeOf('number')
})

it('caps invitations at five and frees expired invitation slots', async () => {
  const { inviteMember, changeMembership, listMembers } = await import('../../../worker/plans/memberships')
  const plan = await def([])
  const { instance } = await grant(plan.id)
  const snapshot = crypto.randomUUID()
  await db.prepare(`INSERT INTO p5_plan_snapshots(id,plan_id,definition_version,config_json,created_at,sharing_allowed)
    VALUES (?,?,1,?,?,1)`).bind(snapshot,plan.id,JSON.stringify({
    name: 'Shared', groupIds: [], nodeIds: [], duration: null, quotaKind: 'unknown', quotaBytes: null,
    templateId: null, templateVersionId: null,
  }),Date.now()).run()
  await db.prepare('UPDATE user_plans SET p5_snapshot_id=? WHERE id=?').bind(snapshot,instance.id).run()
  const ids = [other]
  for (let index = 1; index <= 5; index++) {
    const { user } = await (await createFixtureAccount(`extra-member-${index}`, 'a synthetic test password')).json<{ user: { id: string } }>()
    ids.push(user.id)
  }
  const change = (user: string) => ({ actor: user, key: crypto.randomUUID(), requestId: crypto.randomUUID() })
  const first = await inviteMember(db,instance.id,other,change(actor))
  for (const id of ids.slice(1,5)) await inviteMember(db,instance.id,id,change(actor))
  await expect(inviteMember(db,instance.id,ids[5],change(actor))).rejects.toMatchObject({ status: 409, code: 'MEMBER_LIMIT' })
  await expect(inviteMember(db,instance.id,other,change(actor))).rejects.toMatchObject({ status: 409, code: 'MEMBER_ALREADY_INVITED' })
  const end = Date.now() - 1
  await db.prepare('UPDATE p5_subscription_memberships SET invited_at=?,invite_expires_at=? WHERE id=?')
    .bind(end-7*86400_000,end,first.result.membershipId).run()
  await expect(changeMembership(env,first.result.membershipId,'accept',change(other))).rejects.toMatchObject({ status: 409, code: 'INVITATION_EXPIRED' })
  const sixth = await inviteMember(db,instance.id,ids[5],change(actor))
  expect((await listMembers(db,instance.id,actor)).members.filter(row => row.status === 'invited')).toHaveLength(5)
  const removal = await call(`/api/admin/user-plans/${instance.id}/members/${sixth.result.membershipId}`,
    withCookie(cookie,jsonRequest({ reason: 'Fixture emergency removal', idempotencyKey: crypto.randomUUID() }, { method: 'DELETE' })))
  expect(removal.status).toBe(200)
  expect(await removal.json()).toMatchObject({ status: 'removed' })
  expect((await listMembers(db,instance.id,null)).audit).toEqual(expect.arrayContaining([
    expect.objectContaining({ action: 'plan.membership.admin_remove', target_id: sixth.result.membershipId }),
  ]))
})

it('projects owned packages without issuing credentials and copies the requested delivery scope', async () => {
  const a = await grant((await def(groupIds.slice(0, 2))).id)
  const b = await grant((await def(groupIds.slice(1))).id)
  const stamp = new Date().toISOString()
  await db.batch([
    db.prepare(`INSERT INTO domains (id,hostname,verification_status,verified_at,created_at,updated_at)
      VALUES ('stage2-origin','sub-stage2.test','verified',?,?,?)`).bind(stamp, stamp, stamp),
    db.prepare(`INSERT INTO domain_bindings(id,domain_id,purpose,enabled,is_primary,created_at,updated_at)
      VALUES ('stage2-origin','stage2-origin','subscription',1,1,?,?)`).bind(stamp, stamp),
  ])
  const tokens = () => db.prepare('SELECT count(*) AS count FROM subscription_tokens WHERE user_id=?').bind(actor).first('count')
  const countBefore = await tokens()
  const presentation = await call('/api/user/subscription/presentation', withCookie(cookie))
  expect(await presentation.json()).toMatchObject({ ownsInstances: true })
  const read = async () => {
    const response = await call('/api/me/subscriptions?view=account', withCookie(cookie))
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    return response.json()
  }
  expect(await read()).toMatchObject({
    aggregate: { issued: false, nodeCount: 3, activeCount: 2, subscriptionUrl: 'https://sub-stage2.test/s/••••••••' },
    packages: expect.arrayContaining([
      expect.objectContaining({ instanceId: a.instance.id, issued: true, nodeCount: 2 }),
      expect.objectContaining({ instanceId: b.instance.id, issued: true, nodeCount: 2 }),
    ]),
  })
  expect(await tokens()).toBe(countBefore)
  async function copy(instanceId: string | null) {
    const response = await call('/api/me/subscriptions/copy', withCookie(cookie, jsonRequest({ instanceId })))
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    return new URL((await response.json<{ subscriptionUrl: string }>()).subscriptionUrl).pathname
  }
  const fetchNames = (path: string) => call(`${path}/clash`).then(nodeNames)
  const aggregate = await copy(null)
  const aLink = await copy(a.instance.id)
  const bLink = await copy(b.instance.id)
  expect(await fetchNames(aggregate)).toEqual(['Same', 'Same (2)', 'Third'])
  expect(await fetchNames(aLink)).toEqual(['Same', 'Same (2)'])
  expect(await fetchNames(bLink)).toEqual(['Same', 'Third'])
  await mutateInstance(db, a.instance.id, { action: 'patch', expiresAt: now }, actor)
  expect(await read()).toMatchObject({ aggregate: { activeCount: 1, nodeCount: 2 } })
  expect(await fetchNames(aggregate)).toEqual(['Same', 'Third'])
  expect(await fetchNames(bLink)).toEqual(['Same', 'Third'])
})

it('browses deduplicated nodes and instance matches with stable, scoped cursors and distinct empty states', async () => {
  const path = '/api/user/subscription/node-browser'
  const browse = async (query: Record<string, string> = {}) => {
    const response = await call(`${path}?${new URLSearchParams(query)}`, withCookie(cookie))
    expect(response.status).toBe(200)
    return response.json<ReturnType<typeof import('../../../worker/plans/node-browser').projectNodeBrowser>>()
  }
  expect(await browse()).toMatchObject({ hasActiveSubscription: false, total: 0, nodes: [] })
  const empty = await grant((await def([])).id)
  expect(await browse()).toMatchObject({ hasActiveSubscription: true, total: 0, nodes: [] })
  const a = await grant((await def(groupIds.slice(0, 2))).id)
  const b = await grant((await def(groupIds.slice(1))).id)
  const all = await browse()
  expect(all.total).toBe(3)
  expect(all.nodes.map(node => node.id).sort()).toEqual([...nodeIds].sort())
  expect(all.nodes.find(node => node.id === nodeIds[1])?.subscriptions.map(plan => plan.id).sort())
    .toEqual([a.instance.id, b.instance.id].sort())
  const grouped = await browse({ view: 'subscriptions' })
  expect(grouped.nodes).toEqual([])
  expect(grouped.groups).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: a.instance.id, count: 2 }),
    expect.objectContaining({ id: b.instance.id, count: 2 }),
    expect.objectContaining({ id: empty.instance.id, count: 0 }),
  ]))
  const aRows = await browse({ view: 'subscriptions', instance: a.instance.id })
  expect(aRows.nodes.map(node => node.id).sort()).toEqual(nodeIds.slice(0, 2).sort())
  const bRows = await browse({ view: 'subscriptions', instance: b.instance.id })
  expect(bRows.nodes.map(node => node.id).sort()).toEqual(nodeIds.slice(1).sort())
  const first = await browse({ q: 'sAmE', limit: '1' })
  expect(first).toMatchObject({ total: 3, matched: 2 })
  expect(first.nextCursor).toBeTruthy()
  const next = await browse({ q: 'sAmE', limit: '1', cursor: first.nextCursor! })
  expect(next.nextCursor).toBeNull()
  expect([...first.nodes, ...next.nodes].map(node => node.id).sort()).toEqual(nodeIds.slice(0, 2).sort())
  expect(await browse({ q: 'missing' })).toMatchObject({ hasActiveSubscription: true, total: 3, matched: 0, nodes: [] })
  const searchGroups = await browse({ view: 'subscriptions', q: 'Third' })
  expect(searchGroups.groups.find(group => group.id === a.instance.id)?.count).toBe(0)
  expect(searchGroups.groups.find(group => group.id === b.instance.id)?.count).toBe(1)
  const foreign = await grant((await def([groupIds[0]])).id, other)
  expect((await call(`${path}?view=subscriptions&instance=${foreign.instance.id}`, withCookie(cookie))).status).toBe(404)
  expect((await call(`${path}?cursor=invalid`, withCookie(cookie))).status).toBe(400)
})
